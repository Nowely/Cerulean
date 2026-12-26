// Core write pipeline (save, saveMany, savePageWithRecords, drop, saveMeta) for useDataStore.
// Zero db/* imports: all storage I/O flows through structural callbacks supplied by stores/data.ts.
import type { Ref } from 'vue'
import { recordContentAt, type Id, type Page, type Rec } from '~/domain/types'
import { remapRecord, stampOf, type Gone, type SyncKind } from '~/domain/bucket'
import {
  clonePlain, into,
  type BatchWriter, type Publication, type ReadAll, type ReadMeta, type RunBatch, type Save, type Staged, type SyncChange, type SyncEntity, type SystemEditEntry
} from './helpers'
import type { Edit } from './recovery'

export interface WriteActionsContext {
  pages: Ref<Record<Id, Page>>
  records: Ref<Record<Id, Rec>>
  holding: Ref<Id | null>
  waiting: Ref<Record<Id, Rec | null>>
  gone: Ref<Gone>
  hasStorage: () => boolean
  getWriter: () => BatchWriter | null
  putMany: (kind: SyncKind, values: SyncEntity[], settled?: (ok: boolean) => void) => void
  runBatch: RunBatch
  postSync: (change: SyncChange) => void
  getDatasetId: () => string | undefined
  stamp: () => number
  getTouched: (key: string) => number
  bumpTouch: (key: string) => number
  touchMany: (kind: SyncKind, ids: Id[]) => number
  tell: (kind: SyncKind | 'meta', ids: Id[], remote?: boolean) => void
  take: (kind: SyncKind, id: Id, value: SyncEntity | undefined) => void
  changed: () => void
  interceptPendingEdits: (kind: 'records' | 'pages', values: SyncEntity[]) => SyncEntity[]
  hasEdit: (key: string) => boolean
  getEdit: (key: string) => Edit | undefined
  remember: (key: string, edit: Edit) => void
  forget: (key: string) => void
  writeInline: (row: Rec) => Promise<void>
  trackCreate: (rec: Rec) => void
  isCreating: (id: Id) => boolean
  committedSwitch: (system: Map<Id, Page['kind']>, getMeta: ReadMeta, getAll: ReadAll) => Promise<Map<Id, Id> | null>
}

export function createWriteActions(ctx: WriteActionsContext) {
  const {
    pages, records, holding, waiting, gone, hasStorage, getWriter, putMany, runBatch,
    postSync, getDatasetId, stamp, getTouched, bumpTouch, touchMany, tell, take, changed,
    interceptPendingEdits, hasEdit, getEdit, remember, forget, writeInline, trackCreate,
    isCreating, committedSwitch
  } = ctx

  function save(kind: SyncKind, value: SyncEntity, mode: Save = 'edit') {
    saveMany(kind, [value], mode)
  }

  function saveMany(
    kind: SyncKind, values: SyncEntity[], mode: Save | Publication = 'edit',
    systemEdit?: SystemEditEntry | Map<Id, SystemEditEntry>
  ) {
    const db = hasStorage()
    // A plain put would bypass the checks for refused edits and inline additions.
    const editing = mode === 'edit' || mode === 'personal' || mode === 'enableSubitems'
    // A refused edit is stamped and queued by interceptPendingEdits, so classify it before that boundary.
    if (kind === 'records') {
      for (const v of values) {
        if (!('parentId' in v)) continue
        if (mode === 'personal') {
          v.contentUpdatedAt = recordContentAt(v)
          v.personalUpdatedAt = stamp()
        } else delete v.contentUpdatedAt
      }
    }
    if (db && editing && (kind === 'records' || kind === 'pages')) {
      values = interceptPendingEdits(kind, values)
    }
    if (!values.length) return
    const bases = values.map(stampOf)
    if (mode !== 'visit') {
      for (const v of values) v.updatedAt = mode === 'personal' && 'parentId' in v ? v.personalUpdatedAt : stamp()
    }
    const ids = values.map(v => v.id)
    if (typeof mode !== 'string') {
      mode.writer.putMany(kind, values)
      mode.publish.push(() => {
        for (const v of values) {
          if (mode.start !== undefined && getTouched(`${kind}:${v.id}`) > mode.start) continue
          // A local property change already has current data. Legacy migration can re-enable disabled stock.
          if (kind === 'pages' && mode.localPage) into(pages.value, v.id, v as Page)
          else if (kind === 'records' && v.id === holding.value && mode.publishHeld) mode.publishHeld(v as Rec)
          else take(kind, v.id, v)
        }
        tell(kind, ids)
      })
      return
    }
    if (kind === 'records') for (const id of ids) delete waiting.value[id]
    const trackable = editing || mode === 'create'
    const settled = (ok: boolean, conflict = false) => {
      if (!trackable || (kind !== 'pages' && kind !== 'records')) return
      ids.forEach((id, i) => {
        const key = `${kind}:${id}`
        if (ok) forget(key)
        else if ((kind === 'pages' ? pages.value : records.value)[id] && !hasEdit(key)) {
          remember(key, { kind, id, base: bases[i]!, conflict, ...(mode === 'create' ? { create: true } : {}) })
        }
      })
    }
    const systemEdits = systemEdit instanceof Map
      ? (systemEdit.size ? systemEdit : undefined)
      : systemEdit && values.length === 1
        ? new Map([[values[0]!.id, systemEdit]])
        : undefined
    if (db && (mode === 'visit' || mode === 'enableSubitems')) {
      // Neither a visit nor automatically enabling subitems can revive or overwrite a stale page.
      const { id, seenAt, openedAt, updatedAt } = values[0] as Page
      const dataset = getDatasetId()
      void runBatch(async (writer, getMeta, getAll) => {
        const [saved, [page]] = await Promise.all([getMeta('datasetId'), getAll('pages', id)])
        if (saved !== dataset || !page) return false
        if (mode === 'enableSubitems' && (page.deletedAt || stampOf(page) !== bases[0])) return false
        writer.putMany('pages', [mode === 'visit' ? { ...page, seenAt, openedAt } : { ...page, hasSubitems: true, updatedAt }])
        return true
      }, undefined, { kinds: ['pages'], ids }, undefined, mode === 'visit' ? 'quiet' : 'local').then((written) => {
        if (mode === 'enableSubitems') {
          settled(written, !written)
          if (written) {
            tell('pages', ids)
            changed()
          }
          return
        }
        // Only dates changed. Do not invalidate an import or restoration queued after this visit.
        if (written) postSync({ pages: ids })
      }, () => settled(false))
      return
    } else if (db && kind === 'records' && mode === 'inline') {
      const row = values[0] as Rec
      bumpTouch(`records:${row.id}`)
      void writeInline(row)
      return
    } else if (db && kind === 'records' && mode === 'create' && values.length === 1) {
      trackCreate(values[0] as Rec)
    } else if (db && kind === 'records' && (systemEdits || ids.some(id => isCreating(id)))) {
      // Filling a template or linking words can queue more writes before the initial put settles.
      const pending = ids.filter(id => isCreating(id))
      const copy = clonePlain(values as Rec[])
      const dataset = getDatasetId()
      touchMany(kind, ids)
      void runBatch(async (writer, getMeta, getAll) => {
        if (await getMeta('datasetId') !== dataset) throw new Error('Data replaced before edit')
        for (const id of pending) if (!(await getAll('records', id)).length) throw new Error('Creation was refused')
        let replaced: Map<Id, Id> | undefined
        if (systemEdits) {
          const allSystem = new Map<Id, Page['kind']>()
          for (const spec of systemEdits.values()) {
            for (const [pageId, pageKind] of spec.pages) allSystem.set(pageId, pageKind)
          }
          const switchedIds = await committedSwitch(allSystem, getMeta, getAll)
          if (!switchedIds) return { ok: false as const }
          if (switchedIds.size) {
            const conflicts: [Id, Rec | null][] = []
            for (let i = 0; i < copy.length; i++) {
              const row = copy[i]!
              const spec = systemEdits.get(row.id)
              if (!spec || ![...spec.pages.keys()].some(pid => switchedIds.has(pid))) continue
              const [saved] = await getAll('records', row.id)
              if (!saved || (saved.deletedAt && row.deletedAt !== null) || stampOf(saved) !== bases[i]) {
                conflicts.push([row.id, saved ?? null])
                continue
              }
              if (saved.pageId !== (switchedIds.get(row.pageId) ?? row.pageId)) {
                conflicts.push([row.id, saved])
                continue
              }
              const fields = Object.fromEntries(spec.fields.map(k => [k, row[k]]))
              copy[i] = remapRecord({ ...saved, ...fields, updatedAt: row.updatedAt }, switchedIds)
            }
            if (conflicts.length) return { ok: false as const, conflicts }
            replaced = switchedIds
          }
        }
        writer.putMany(kind, copy)
        return { ok: true as const, replaced }
      }, undefined, { kinds: [kind], ids }, (ok, res) => {
        const written = ok && !!res?.ok
        settled(written, res?.ok === false)
        if (written) {
          if (res?.replaced?.size && systemEdits) {
            for (const id of systemEdits.keys()) {
              const row = records.value[id]
              if (row) Object.assign(row, remapRecord(clonePlain(row), res.replaced))
            }
          }
          postSync({ [kind]: ids })
          if (mode !== 'visit') changed()
        } else if (res?.ok === false && res.conflicts?.length) {
          for (const [id, saved] of res.conflicts) {
            if (id === holding.value || id in waiting.value) waiting.value[id] = saved
          }
        }
      }).catch(() => {})
      return
    } else if (db) {
      putMany(kind, values, settled)
    }
    tell(kind, ids)
    if (mode !== 'visit') changed()
  }

  /** Atomically writes a page and its starter records in one IDB transaction, tracking every item on refusal (even a 1-record template). */
  function savePageWithRecords(page: Page, created: Rec[], pageMode: 'create' | 'edit') {
    if (!created.length) {
      save('pages', page, pageMode)
      return
    }
    const pageKey = `pages:${page.id}`
    const existingEdit = pageMode === 'edit' ? getEdit(pageKey) : undefined
    const pageBase = stampOf(page)
    const recBases = created.map(stampOf)
    page.updatedAt = stamp()
    for (const r of created) {
      r.updatedAt = stamp()
      delete waiting.value[r.id]
    }
    const recIds = created.map(r => r.id)
    const settled = (ok: boolean, conflict = false) => {
      if (ok) {
        forget(pageKey)
        for (const id of recIds) forget(`records:${id}`)
      } else {
        if (pages.value[page.id]) {
          if (existingEdit) remember(pageKey, conflict ? { ...existingEdit, conflict: true } : existingEdit)
          else if (!hasEdit(pageKey)) {
            remember(pageKey, { kind: 'pages', id: page.id, base: pageBase, conflict, ...(pageMode === 'create' ? { create: true } : {}) })
          }
        }
        recIds.forEach((id, i) => {
          const key = `records:${id}`
          if (records.value[id] && !hasEdit(key)) {
            remember(key, { kind: 'records', id, base: recBases[i]!, conflict, create: true })
          }
        })
      }
    }
    if (hasStorage()) {
      const dataset = getDatasetId()
      const pageCopy = clonePlain(page)
      const recCopies = clonePlain(created)
      void runBatch(async (writer, getMeta, getAll) => {
        if (await getMeta('datasetId') !== dataset) return 'stale' as const
        if (existingEdit) {
          if (existingEdit.conflict) return 'conflict' as const
          const [stored] = await getAll('pages', page.id)
          if (existingEdit.create ? !!stored : (!stored || stampOf(stored) !== existingEdit.base)) return 'conflict' as const
        }
        writer.putMany('pages', [pageCopy])
        writer.putMany('records', recCopies)
        return 'ok' as const
      }, undefined, { kinds: ['pages', 'records'], ids: [page.id, ...recIds] }, (ok, res) => {
        settled(ok && res === 'ok', res === 'conflict')
      }).catch(() => {})
    }
    tell('pages', [page.id])
    tell('records', recIds)
    changed()
  }

  /** Gone for good: a tombstone remembers when, for the bucket */
  function drop(kind: SyncKind, ids: Id[], writer: BatchWriter | null = getWriter(), batch?: Pick<Staged, 'gone' | 'meta' | 'publish'>) {
    if (!ids.length) return
    const at = stamp()
    const deleted = batch?.gone ?? gone.value
    for (const id of ids) deleted[kind][id] = at
    writer?.delete(kind, ids)
    if (batch) {
      batch.meta.set('gone', deleted)
      batch.publish.push(() => {
        for (const id of ids) take(kind, id, undefined)
        tell(kind, ids)
      })
      return
    }
    if (kind === 'records') for (const id of ids) delete waiting.value[id]
    for (const id of ids) forget(`${kind}:${id}`)
    tell(kind, ids)
    saveMeta('gone', gone.value, false, writer)
    changed()
  }

  function saveMeta(key: string, value: unknown, remote = false, writer: BatchWriter | null = getWriter()) {
    writer?.setMeta(key, value)
    tell('meta', [key], remote)
  }

  return {
    save,
    saveMany,
    savePageWithRecords,
    drop,
    saveMeta
  }
}
