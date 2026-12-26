// Failed-edit tracking, crash recovery copies, conditional retries, and inline/new record creation for useDataStore.
// Zero db/* imports: all IndexedDB & RecoveryCopies persistence flows through structural callbacks from stores/data.ts.
import { computed, shallowReactive, shallowRef, type ComputedRef, type Ref } from 'vue'
import { isSystemPageKind, type Id, type Page, type Rec, type Section } from '~/domain/types'
import { remapRecord, stampOf, type CloudMeta, type Gone, type SyncKind } from '~/domain/bucket'
import { neededSchema, pageEdit, type Retained } from '~/domain/importUndo'
import { migratePage, migrateRecord } from '~/domain/migrate'
import { recordDepth } from '~/domain/tree'
import {
  clonePlain, into, same,
  type BatchTouched, type EntityMap, type Publication, type RunBatch, type Save, type SyncChange, type SyncEntity, type UndoMarks
} from './helpers'

export interface RefusedCopy {
  kind: 'records' | 'pages'
  base: number | null
  value: Page | Rec
  conflict?: boolean
}

export interface RecoveryCopy extends RefusedCopy {
  key: string
  raw: string
}

export interface RecoveryStorage {
  save: (key: string, copy: RefusedCopy) => boolean
  hasOwn: (key: string) => boolean
  remove: (key: string) => void
  load: () => RecoveryCopy[]
  current: (copy: RecoveryCopy) => boolean
  discard: (copy: RecoveryCopy) => void
}

export interface RecordPath {
  dataset: string | undefined
  pageId: Id
  parentId: Id | null
  host: Page | undefined
  group: Section | '' | null | undefined
  parents: Map<Id, Rec>
}

// A failed edit keeps its last committed stamp for a conditional retry. The actual text stays in the editor's
// object, also used for JSON export. Subsequent failed edits keep the original base.
// An inline addition has no committed stamp. Keep its original path in case another tab undoes an import.
export type Edit = { kind: 'records' | 'pages', id: Id, conflict?: boolean, create?: boolean }
  & ({ base: number, path?: never } | { base?: never, path: RecordPath })

export interface RecoveryActionsContext {
  pages: Ref<Record<Id, Page>>
  records: Ref<Record<Id, Rec>>
  sections: Ref<Record<Id, Section>>
  storedRecords: ComputedRef<Record<Id, Rec>>
  holding: Ref<Id | null>
  waiting: Ref<Record<Id, Rec | null>>
  cloud: Ref<CloudMeta | null>
  gone: Ref<Gone>
  hasStorage: () => boolean
  getDatasetId: () => string | undefined
  isReplacing: () => boolean
  getSeq: () => number
  getTouched: (key: string) => number
  bumpTouch: (key: string) => number
  beginTouchScope: (start?: number) => () => void
  getCopies: () => RecoveryStorage
  matchesBase: (copy: RefusedCopy, stored: Page | Rec | undefined, gone?: Gone) => boolean
  hasDestination: (row: Rec, host?: Page, parent?: Rec, stored?: Page | Rec) => boolean
  getMany: <K extends 'pages' | 'records'>(kind: K, ids: Id[]) => Promise<(EntityMap[K] | undefined)[]>
  runBatch: RunBatch
  routePage: (id: Id) => Page | undefined
  saveMany: (kind: SyncKind, values: SyncEntity[], mode?: Save | Publication) => void
  take: (kind: SyncKind, id: Id, value: SyncEntity | undefined) => void
  takeWaiting: (id: Id) => void
  tell: (kind: SyncKind | 'meta', ids: Id[], remote?: boolean) => void
  see: (at: number | undefined) => void
  stamp: () => number
  changed: () => void
  receive: (change: SyncChange) => Promise<void>
}

export function createRecoveryActions(ctx: RecoveryActionsContext) {
  const {
    pages, records, sections, storedRecords, holding, waiting, cloud, gone,
    hasStorage, getDatasetId, isReplacing, getSeq, getTouched, bumpTouch, beginTouchScope,
    getCopies, matchesBase, hasDestination, getMany, runBatch, routePage,
    saveMany, take, takeWaiting, tell, see, stamp, changed, receive
  } = ctx

  const edits = shallowReactive(new Map<string, Edit>())
  const unsaved = computed(() => edits.size > 0)
  const unprotected = shallowReactive(new Set<string>())
  const noBackup = computed(() => unprotected.size > 0)

  function remember(key: string, edit: Edit) {
    edits.set(key, edit)
    const value = (edit.kind === 'pages' ? pages.value : records.value)[edit.id]
    // Keep an inline or refused-create row with base: null, never its in-memory path.
    if (value && getCopies().save(key, { kind: edit.kind, base: edit.create ? null : (edit.base ?? null), value, conflict: edit.conflict })) {
      unprotected.delete(key)
    } else unprotected.add(key)
  }

  function forget(key: string) {
    if (edits.delete(key)) getCopies().remove(key)
    unprotected.delete(key)
  }

  // Previous sessions stay separate from the editor, sync and ordinary exports until explicitly restored.
  const pendingCopies = shallowRef<RecoveryCopy[]>([])
  const recovery = computed(() => {
    // A row can become eligible after restoring its parent or its page's missing fields.
    const available = pendingCopies.value.find((copy) => {
      const { kind, value } = copy
      const stored = kind === 'pages' ? pages.value[value.id] : storedRecords.value[value.id]
      if (copy.conflict || !matchesBase(copy, stored, gone.value)) return false
      if (!('pageId' in value)) return true
      const targetPageId = pages.value[value.pageId] ? value.pageId : (cloud.value?.system?.[value.pageId] ?? value.pageId)
      const candidate = targetPageId === value.pageId ? value : remapRecord(value, new Map([[value.pageId, targetPageId]]))
      return hasDestination(candidate, pages.value[candidate.pageId], candidate.parentId ? storedRecords.value[candidate.parentId] : undefined, stored)
    })
    const copy = available ?? pendingCopies.value[0]
    return copy ? { ...copy, conflict: !available, more: pendingCopies.value.length - 1 } : null
  })

  // A successful retry elsewhere retires its proposal here. Never offer new edits from a live peer.
  function refreshRecovery() {
    if (pendingCopies.value.length) pendingCopies.value = pendingCopies.value.filter(copy => getCopies().current(copy))
  }

  function loadPendingCopies() {
    const copies = getCopies()
    pendingCopies.value = copies.load().filter((copy) => {
      const stored = copy.kind === 'pages' ? pages.value[copy.value.id] : records.value[copy.value.id]
      if (stored && same(copy.value, stored, true)) {
        copies.discard(copy)
        return false
      }
      return true
    })
  }

  function discardRecovery(copy: RecoveryCopy) {
    getCopies().discard(copy)
    refreshRecovery()
  }

  async function discardConflictedEdits() {
    const conflicted = [...edits.entries()].filter(([, edit]) => edit.conflict)
    if (!conflicted.length) return
    const dataset = getDatasetId()
    const pageIds: Id[] = []
    const recIds: Id[] = []
    for (const [key, edit] of conflicted) {
      forget(key)
      if (edit.kind === 'records' && edit.id in waiting.value) {
        takeWaiting(edit.id)
      } else if (edit.kind === 'pages') {
        pageIds.push(edit.id)
      } else {
        recIds.push(edit.id)
      }
    }
    if (!hasStorage()) {
      for (const [, edit] of conflicted) {
        if (edit.kind === 'records' && edit.path) into(records.value, edit.id, undefined)
      }
      return
    }
    const start = getSeq()
    const endScope = beginTouchScope(start)
    try {
      const [savedPages, savedRecs] = await Promise.all([
        pageIds.length ? getMany('pages', pageIds) : [],
        recIds.length ? getMany('records', recIds) : []
      ])
      if (getDatasetId() !== dataset || isReplacing()) return
      pageIds.forEach((id, i) => {
        if (getTouched(`pages:${id}`) <= start && !edits.has(`pages:${id}`)) {
          const p = savedPages[i]
          into(pages.value, id, p ? migratePage(p).page : undefined)
        }
      })
      recIds.forEach((id, i) => {
        if (getTouched(`records:${id}`) <= start && !edits.has(`records:${id}`)) {
          const r = savedRecs[i]
          delete waiting.value[id]
          into(records.value, id, r ? migrateRecord(r).rec : undefined)
        }
      })
    } finally {
      endScope()
    }
  }

  // Name the first edit the notice can retry. Once only conflicts remain, offer their local copy.
  const firstEdit = computed(() => {
    const pending = [...edits.values()]
    return pending.find(edit => !edit.conflict) ?? pending[0]
  })
  const editConflict = computed(() => !!firstEdit.value?.conflict)
  const unsavedEdit = computed(() => {
    if (!firstEdit.value) return null
    const { kind, id } = firstEdit.value
    const title = kind === 'pages' ? pages.value[id]?.title : records.value[id]?.text
    return { kind, title: title?.trim() || 'Без названия', more: edits.size - 1 }
  })
  let retrying = false

  async function restoreRecovery() {
    const copy = recovery.value
    if (!hasStorage() || !copy || copy.conflict || isReplacing() || retrying || unsaved.value) return
    const { kind, value } = copy
    const key = `${kind}:${value.id}`
    const dataset = getDatasetId()
    const start = getSeq()
    const endScope = beginTouchScope(start)
    const current = () => !isReplacing() && getDatasetId() === dataset && getTouched(key) <= start && getCopies().current(copy)
    const publish: (() => void)[] = []
    retrying = true
    try {
      const result = await runBatch(async (writer, getMeta, getAll) => {
        if (await getMeta('datasetId') !== dataset) return 'replaced'
        const [stored] = await getAll(kind, value.id)
        const deleted = copy.base === null ? await getMeta('gone') as Gone | undefined : undefined
        if (!matchesBase(copy, stored, deleted)) return 'conflict'
        let nextValue: Page | Rec = value
        if ('pageId' in value) {
          let nextRec: Rec = value
          let [host] = await getAll('pages', value.pageId)
          if (!host) {
            const connection = await getMeta('cloud') as CloudMeta | undefined
            const target = connection?.system?.[value.pageId]
            if (target) {
              const [switchedHost] = await getAll('pages', target)
              if (switchedHost && !switchedHost.deletedAt) {
                host = switchedHost
                nextRec = remapRecord(value, new Map([[value.pageId, target]]))
              }
            }
          }
          const [parent] = nextRec.parentId ? await getAll('records', nextRec.parentId) : []
          if (!hasDestination(nextRec, host, parent, stored)) return 'conflict'
          nextValue = nextRec
        }
        if (!current()) return 'changed'
        saveMany(kind, [{ ...nextValue }], {
          writer, publish, start,
          publishHeld: (row) => {
            delete waiting.value[row.id]
            into(records.value, row.id, row)
          }
        })
        return 'saved'
      }, current)
      if (dataset !== getDatasetId()) return
      if (result === 'replaced') return await receive({ all: true })
      if (result === 'conflict') {
        refreshRecovery()
        pendingCopies.value = pendingCopies.value.map(item => item.key === copy.key ? { ...item, conflict: true } : item)
      } else if (result === 'saved') {
        for (const update of publish) update()
        changed()
        discardRecovery(copy)
      } else refreshRecovery()
    } catch {
      // An aborted transaction must leave the original copy available for another attempt.
      refreshRecovery()
      return false
    } finally {
      retrying = false
      endScope()
    }
  }

  function hasUnsavedRecords(ids: Id[]) {
    return ids.some(id => edits.has(`records:${id}`))
  }

  function systemPagesOf(rec: Rec) {
    const system = new Map<Id, Page['kind']>()
    for (const id of [rec.pageId, ...(rec.links ?? []), ...(rec.mentions ?? []), ...(rec.guesses ?? [])]) {
      const page = routePage(id)
      if (page && isSystemPageKind(page.kind)) system.set(id, page.kind)
    }
    return system
  }

  // First connect may already have renamed the host or a link before this tab hears about it.
  // Follow only committed pairs whose original page is no longer present, including on retry.
  async function committedSwitch(
    system: Map<Id, Page['kind']>, getMeta: (key: string) => Promise<unknown>,
    getAll: (kind: 'pages', id: Id) => Promise<Page[]>
  ) {
    const replaced = new Map<Id, Id>()
    let connection: CloudMeta | undefined
    for (const [from, kind] of system) {
      if ((await getAll('pages', from)).length) continue
      connection ??= await getMeta('cloud') as CloudMeta | undefined
      const to = connection?.system?.[from]
      if (!to) return null
      const [current] = await getAll('pages', to)
      if (!current || current.deletedAt || current.kind !== kind) return null
      replaced.set(from, to)
    }
    return replaced
  }

  // Both an explicit retry and further edits must compare against the last committed version.
  async function writeEdits(keys: string[]) {
    const dataset = getDatasetId()
    // Retry pages before records and parent records before subitems so create-destination checks see newly staged parents.
    const ordered = [...keys].sort((a, b) => {
      const ea = edits.get(a)
      const eb = edits.get(b)
      if (ea?.kind !== eb?.kind) return ea?.kind === 'pages' ? -1 : 1
      if (ea?.kind === 'records' && eb?.kind === 'records') return recordDepth(records.value, ea.id) - recordDepth(records.value, eb.id)
      return 0
    })
    try {
      const saved = await runBatch(async (writer, getMeta, getAll) => {
        if (await getMeta('datasetId') !== dataset) return null
        const written: [string, Edit, number, Map<Id, Id>?][] = []
        const stagedPages = new Map<Id, Page>()
        const stagedRecords = new Map<Id, Rec>()
        let deleted: Gone | undefined
        for (const key of ordered) {
          const edit = edits.get(key)
          if (!edit || edit.conflict || edit.path) continue
          const { kind, id } = edit
          const [stored] = await getAll(kind, id)
          if (edits.get(key) !== edit) continue
          let value = (kind === 'pages' ? pages.value : records.value)[id]
          if (!value) continue
          if (edit.create) {
            deleted ??= await getMeta('gone') as Gone | undefined
            if (edits.get(key) !== edit) continue
            if (stored || deleted?.[kind][id]) {
              if (stored) take(kind, id, stored)
              else remember(key, { ...edit, conflict: true })
              continue
            }
          } else if (!stored || stampOf(stored) !== edit.base) {
            take(kind, id, stored)
            continue
          }
          let remapped: Map<Id, Id> | undefined
          if (kind === 'records') {
            let row = clonePlain(value as Rec)
            const replaced = await committedSwitch(systemPagesOf(row), getMeta, getAll)
            if (edits.get(key) !== edit) continue
            if (!replaced) {
              remember(key, { ...edit, conflict: true })
              continue
            }
            if (replaced.size) {
              row = remapRecord(row, replaced)
              value = row
              remapped = replaced
            }
            if (edit.create) {
              const host = stagedPages.get(row.pageId) ?? (await getAll('pages', row.pageId))[0]
              const parent = row.parentId ? (stagedRecords.get(row.parentId) ?? (await getAll('records', row.parentId))[0]) : undefined
              if (edits.get(key) !== edit) continue
              if (!hasDestination(row, host, parent)) {
                remember(key, { ...edit, conflict: true })
                continue
              }
            }
          }
          writer.putMany(kind, [value])
          if (kind === 'pages') stagedPages.set(id, clonePlain(value as Page))
          else stagedRecords.set(id, clonePlain(value as Rec))
          written.push([key, edit, stampOf(value), remapped])
        }
        return written
      })
      if (!saved) {
        if (getDatasetId() === dataset) await receive({ all: true })
        return
      }
      for (const [key, edit, base, remapped] of saved) {
        if (edits.get(key) !== edit) continue
        const value = (edit.kind === 'pages' ? pages.value : records.value)[edit.id]
        if (edit.kind === 'records' && value && remapped?.size) {
          Object.assign(value, remapRecord(clonePlain(value as Rec), remapped))
        }
        // A correction queued while the put was in flight now has a newer base.
        if (value && stampOf(value) !== base) remember(key, { kind: edit.kind, id: edit.id, base })
        else forget(key)
        tell(edit.kind, [edit.id])
      }
      if (saved.length) changed()
    } catch {
      // Storage reports the refusal. Keep the edits available for another attempt.
    }
  }

  const restoredImport = shallowRef<Retained>()
  const creating = new Map<Id, RecordPath | null>()
  class DestinationConflict extends Error {}

  /** An undo in another tab can commit while this new record waits. Capture only the path still
   * visible here. Its contents never go into the undo markers or the bucket's tombstones. */
  function recordPath(rec: Rec): RecordPath {
    const page = pages.value[rec.pageId]
    const section = page?.sectionId && sections.value[page.sectionId]
    const parents = new Map<Id, Rec>()
    let parent = rec.parentId
    while (parent && !parents.has(parent)) {
      const row = records.value[parent]
      if (!row) break
      parents.set(parent, clonePlain(row))
      parent = row.parentId
    }
    const host = page && clonePlain(page)
    const group = section && clonePlain(section)
    return { dataset: getDatasetId(), pageId: rec.pageId, parentId: rec.parentId, host, group, parents }
  }

  async function writeNewRecord(rec: Rec, path = recordPath(rec), retry = false) {
    const start = getSeq()
    const endScope = beginTouchScope(start)
    try {
      const { dataset, host, group, parents } = path
      const publish: (() => void)[] = []
      const kept: Retained = { pages: 0, records: 0, sections: 0, words: 0, edits: [] }
      let child = clonePlain(rec)
      let remapped: Map<Id, Id> | undefined
      await runBatch(async (writer, getMeta, getAll) => {
        const [id, [initialSavedPage], rows, [savedSection], [existing]] = await Promise.all([
          getMeta('datasetId'), getAll('pages', child.pageId),
          Promise.all([...parents.keys()].map(key => getAll('records', key))),
          host?.sectionId ? getAll('sections', host.sectionId) : [],
          retry ? getAll('records', child.id) : []
        ])
        if (existing || id !== dataset) throw new DestinationConflict('Data replaced before creation')
        let savedPage = initialSavedPage
        if (!savedPage && host && host.kind !== 'page') {
          const system = systemPagesOf(child)
          system.set(child.pageId, host.kind)
          const replaced = await committedSwitch(system, getMeta, getAll)
          const nextPageId = replaced?.get(child.pageId)
          if (replaced && nextPageId) {
            child = remapRecord(child, replaced)
            remapped = replaced
            ;[savedPage] = await getAll('pages', nextPageId)
          }
        }
        const missing: { kind: 'pages' | 'records' | 'sections', value: Page | Rec | Section }[] = []
        const current = savedPage ?? host
        if (!current || current.deletedAt) throw new DestinationConflict('Missing destination')
        if (!savedPage) missing.push({ kind: 'pages', value: current })
        if (current.sectionId && current.sectionId === host?.sectionId && !savedSection) {
          if (!group) throw new DestinationConflict('Missing section')
          missing.push({ kind: 'sections', value: group })
        }
        // A surviving parent already has its own path, possibly moved since the snapshot.
        const restored = [child]
        let ancestor = child.parentId
        for (const [saved] of rows) {
          if (saved) {
            if (saved.deletedAt || saved.pageId !== child.pageId) throw new DestinationConflict('Parent removed or moved')
            ancestor = null
            break
          }
          const value = parents.get(ancestor!)!
          missing.push({ kind: 'records', value })
          restored.push(value)
          ancestor = value.parentId
        }
        if (ancestor) throw new DestinationConflict('Missing parent')
        const schema = savedPage && host && savedPage.updatedAt !== host.updatedAt && neededSchema(savedPage, host, restored)
        if (missing.length || schema) {
          kept.destination = (rows[0]?.[0] ?? restored[1])?.text || current.title
          const marks = (await getMeta('importUndo') as UndoMarks | undefined) ?? {}
          const deleted = missing.length ? await getMeta('gone') as Gone | undefined : undefined
          for (const { kind, value } of missing) {
            const key = `${kind}:${value.id}`
            const mark = marks[key]
            if (!mark || mark[0] !== value.updatedAt || mark[1] !== deleted?.[kind][value.id]) throw new DestinationConflict('Destination was removed')
            see(mark[1])
            // Stamping the original would invalidate its undo marker if this transaction later fails.
            saveMany(kind, [{ ...value }], { writer, publish, start })
            kept[kind]++
            delete marks[key]
          }
          // A later manual change to the page ends recovery, even if an old tab still has the choice.
          const mark = marks[`schema:${child.pageId}`]
          if (savedPage && schema && mark && mark[0] === host.updatedAt && mark[1] === schema.updatedAt) {
            see(mark[1])
            saveMany('pages', [schema], { writer, publish, start })
            mark[1] = schema.updatedAt!
            kept.edits.push(pageEdit(savedPage, schema))
          } else if (retry && schema) throw new DestinationConflict('Page properties changed')
          if (publish.length) writer.setMeta('importUndo', marks)
        }
        writer.putMany('records', [child])
      }, undefined, { kinds: ['records'], ids: [child.id] })
      if (remapped?.size && getDatasetId() === dataset) {
        const live = records.value[child.id]
        if (live) Object.assign(live, remapRecord(clonePlain(live), remapped))
      }
      if (publish.length && getDatasetId() === dataset) {
        for (const update of publish) update()
        restoredImport.value = kept
        changed()
      }
    } finally {
      endScope()
    }
  }

  async function writeInline(row: Rec) {
    const key = `records:${row.id}`
    const edit = edits.get(key)
    const base = stampOf(row)
    const old = edit?.path
    const path = old && old.pageId === row.pageId && old.parentId === row.parentId ? old : recordPath(row)
    // A parent still waiting for its first save has no row on disk or import undo marker.
    const parent = row.parentId ? edits.get(`records:${row.parentId}`) : undefined
    if (parent?.path) {
      remember(key, { kind: 'records', id: row.id, path, conflict: parent.conflict })
      return
    }
    creating.set(row.id, path)
    try {
      await writeNewRecord(row, path, !!edit)
      if (edits.get(key) !== edit || !records.value[row.id]) return
      if (edit && stampOf(row) !== base) remember(key, { kind: 'records', id: row.id, base })
      else forget(key)
      tell('records', [row.id])
      changed()
    } catch (e) {
      if (e instanceof DestinationConflict && edit && edits.get(key) === edit) remember(key, { ...edit, conflict: true })
    } finally {
      creating.delete(row.id)
    }
  }

  function trackCreate(rec: Rec) {
    creating.set(rec.id, null)
    const done = () => creating.delete(rec.id)
    void writeNewRecord(rec).then(done, done)
  }

  async function retryEdits() {
    if (!hasStorage() || !unsaved.value || retrying || isReplacing()) return
    retrying = true
    const dataset = getDatasetId()
    try {
      for (const edit of edits.values()) {
        if (!edit.path || edit.conflict) continue
        const row = records.value[edit.id]
        if (row && getDatasetId() === dataset) await writeInline(row)
      }
      const keys = [...edits].filter(([, edit]) => !edit.path && !edit.conflict).map(([key]) => key)
      if (keys.length && getDatasetId() === dataset) await writeEdits(keys)
    } finally {
      retrying = false
    }
  }

  function interceptPendingEdits(kind: 'records' | 'pages', values: SyncEntity[]): SyncEntity[] {
    if (!edits.size) return values
    const retry: string[] = []
    const rest = values.filter((row) => {
      const key = `${kind}:${row.id}`
      const edit = edits.get(key)
      if (!edit) return true
      row.updatedAt = stamp()
      bumpTouch(key)
      remember(key, edit)
      if (!edit.path && !edit.conflict) retry.push(key)
      return false
    })
    if (retry.length) void writeEdits(retry)
    return rest
  }

  function onRecordFailure(e: unknown, what: BatchTouched) {
    if (!what.kinds.includes('records')) return
    for (const id of what.ids) {
      const key = `records:${id}`
      const row = records.value[id]
      if (!row || edits.has(key)) continue
      const path = creating.get(id) ?? (e instanceof DestinationConflict && row.parentId ? recordPath(row) : undefined)
      if (path) {
        // A child queued before the parent's first put failed can retry once the parent is saved.
        const parent = path.parentId ? edits.get(`records:${path.parentId}`) : undefined
        remember(key, { kind: 'records', id, path, conflict: parent?.path ? parent.conflict : e instanceof DestinationConflict })
      }
    }
  }

  function reconcileIncoming(kind: SyncKind, id: Id, value: SyncEntity | undefined): boolean {
    const key = `${kind}:${id}`
    const edit = edits.get(key)
    if (!edit) return false
    const conflict = edit.create ? !!value : (!value || stampOf(value) !== edit.base)
    if (conflict) {
      if (getCopies().hasOwn(key)) remember(key, { ...edit, conflict: true })
      else edits.set(key, { ...edit, conflict: true })
      // A refused edit can keep its pending refresh even after the card closes.
      if (kind === 'records' && (id === holding.value || id in waiting.value)) waiting.value[id] = value as Rec ?? null
    }
    return true
  }

  function reset() {
    edits.clear()
    unprotected.clear()
    pendingCopies.value = []
  }

  return {
    unsaved,
    unsavedEdit,
    hasUnsavedRecords,
    editConflict,
    retryEdits,
    discardConflictedEdits,
    noBackup,
    recovery,
    restoreRecovery,
    discardRecovery,
    restoredImport,
    // Internal store hooks
    hasEdit: (key: string) => edits.has(key),
    getEdit: (key: string) => edits.get(key),
    remember,
    forget,
    interceptPendingEdits,
    writeInline,
    trackCreate,
    hasCreating: () => creating.size > 0,
    isCreating: (id: Id) => creating.has(id),
    systemPagesOf,
    committedSwitch,
    onRecordFailure,
    reconcileIncoming,
    refreshRecovery,
    loadPendingCopies,
    reset
  }
}
