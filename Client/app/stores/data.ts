// Everything the user has, in memory, written through to IndexedDB on every change.
// This file owns the single IndexedDB/TabSync/RecoveryCopies boundary, transactional batching,
// dataset migrations, and wires focused DB-free submodules under ./data/*.
import { defineStore } from 'pinia'
import { computed, ref, shallowRef } from 'vue'
import { isSystemPageKind, type Entry, type Id, type Page, type Rec, type Section, type Settings } from '~/domain/types'
import type { Learned } from '~/domain/rules'
import { KINDS, plain, Storage, type Kind, type SyncWriter, type Touched } from '~/db/idb'
import { TabSync, type Change } from '~/db/sync'
import { RecoveryCopies, hasDestination, matchesBase } from '~/db/recovery'
import { mergeSnapshot, StockImportConflict, type Snapshot } from '~/domain/export'
import { receipt, type Added, type ImportData } from '~/domain/importUndo'
import { noneGone, remapRecord, stampOf, SYNC_KINDS, type CloudMeta, type First, type Gone } from '~/domain/bucket'
import { DEFAULT_SETTINGS } from '~/domain/factory'
import { demo, firstRun, type Dataset } from '~/domain/seed'
import { MIGRATION_VERSION, migrateDataset, migratePage, migrateRecord } from '~/domain/migrate'
import { uid } from '~/domain/ids'
import {
  into, LOCAL_SETTINGS, madeOnDesk, quickStartFolds, refill, same,
  type BatchWriter, type EntityMap, type Publication, type ReadAll, type RunBatch, type Save, type Staged, type Stamps, type SyncEntity, type SystemEditEntry, type UndoMarks
} from './data/helpers'
import { createViewSelectors } from './data/views'
import { createRecoveryActions } from './data/recovery'
import { createEntityActions } from './data/entities'
import { createMoveActions } from './data/move'
import { createLifecycleActions } from './data/lifecycle'
import { createSyncActions } from './data/sync'
import { createPropertyActions } from './data/properties'
import { createPlacementActions } from './data/placement'
import { createTemplateActions } from './data/templates'

export type { MovePlan } from './data/move'
export type { Related } from './data/views'
export { LEAVE_MS } from './data/lifecycle'

/** A write the browser refused; see `writeFailed` */
export interface WriteFailure {
  at: number
  /** 'quota': the browser is out of space (QuotaExceededError); 'error': any other refused write */
  reason: 'quota' | 'error'
  /** What the refused writes were about, gathered until `clearWriteFailed()` */
  kinds: (Kind | 'meta')[]
  ids: Id[]
}

export const useDataStore = defineStore('data', () => {
  const pages = ref<Record<Id, Page>>({})
  const records = ref<Record<Id, Rec>>({})
  const sections = ref<Record<Id, Section>>({})
  const entries = ref<Entry[]>([])
  const settings = ref<Settings>({ ...DEFAULT_SETTINGS })
  const learned = ref<Learned>({})
  const ready = ref(false)
  /** Set when the browser gives no storage at all (a private window, blocked site data): the app works in memory */
  const storageError = ref<string | null>(null)
  /** FlowField watches the ids of its own send and clears this aggregate before the next send. */
  const writeFailed = ref<WriteFailure | null>(null)
  /** Whether the browser keeps the data when the disk runs short (`navigator.storage.persisted()`); null: it cannot say */
  const persisted = ref<boolean | null>(null)
  /** The record open on its own page here: a change to its fields from another tab waits for «Обновить» */
  const holding = ref<Id | null>(null)
  /** Another tab's version of the held record (null when purged elsewhere), until «Обновить» or a local write */
  const waiting = ref<Record<Id, Rec | null>>({})
  /** While the editor holds an older copy, sync and trash use the version written to storage. */
  const storedRecords = computed(() => {
    const id = holding.value
    if (!id || !(id in waiting.value)) return records.value
    const result = { ...records.value }
    const rec = waiting.value[id]
    if (rec) result[id] = rec
    else delete result[id]
    return result
  })
  const storage = shallowRef<Storage | null>(null)
  // Absent until the first full replacement, including in databases created before this marker.
  let datasetId: string | undefined
  /** Sync through a bucket: its key and its state, this browser only (`stores/cloud.ts`); null while it is off */
  const cloud = ref<CloudMeta | null>(null)
  /** Things deleted for good, so that a purge reaches the bucket and never comes back from it */
  const gone = ref<Gone>(noneGone())
  const stamps = ref<Stamps>({ settings: 0, learned: 0 })
  // Keep the exact destination while open system pages replace their route.
  let switched: Partial<Record<'inbox' | 'today', { from: Id, to: Id }>> = {}
  let copies: RecoveryCopies

  // ---------- the clock sync compares ----------
  // Every change is stamped with the wall clock, never below a stamp seen before (here or in the bucket): a change
  // made here after a round trip is always later than what that round trip brought, whatever the other device's clock

  let clock = 0

  function stamp(): number {
    clock = Math.max(Date.now(), clock + 1)
    return clock
  }

  /** A stamp seen elsewhere (another tab, the bucket) */
  function see(at: number | undefined) {
    if (at && at > clock) clock = at
  }

  /** The latest stamp given here: a round trip marks what it sends with it */
  const clockNow = () => clock

  // ---------- other tabs & touch scopes ----------
  // Every write is announced once it is in IndexedDB; another tab reads the items back and puts them in place,
  // without writing them again. Last write wins per item, as within one tab.

  let sync: TabSync | null = null
  let outgoing: Change | null = null
  let outgoingSeen: Partial<Record<Kind | 'meta', Set<Id>>> | null = null
  /** Counts this tab's writes; a read for another tab that started before a write here yields to it */
  let seq = 0
  const touched = new Map<string, number>()
  const TOUCHED_LIMIT = 1024
  const activeTouchStarts = new Map<symbol, number>()

  function pruneTouched() {
    if (!activeTouchStarts.size) {
      if (touched.size) touched.clear()
      return
    }
    if (touched.size <= TOUCHED_LIMIT) return
    let minStart = Infinity
    for (const s of activeTouchStarts.values()) if (s < minStart) minStart = s
    for (const [k, v] of touched) {
      if (v <= minStart) touched.delete(k)
    }
  }

  function beginTouchScope(start = seq): () => void {
    const token = Symbol('touch')
    activeTouchStarts.set(token, start)
    return () => {
      activeTouchStarts.delete(token)
      pruneTouched()
    }
  }

  function touch(key: string, at: number) {
    if (activeTouchStarts.size) touched.set(key, at)
    if (touched.size > TOUCHED_LIMIT) pruneTouched()
  }

  function bumpTouch(key: string) {
    const next = ++seq
    touch(key, next)
    return next
  }

  /** Who wants to know of the person's changes in this tab (sync runs 2 s after one) */
  const listeners = new Set<() => void>()
  function onChange(fn: () => void) {
    listeners.add(fn)
    return () => listeners.delete(fn)
  }
  const changed = () => listeners.forEach(fn => fn())

  function tell(kind: Kind | 'meta', ids: Id[], remote = false) {
    seq++
    for (const id of ids) touch(`${kind}:${id}`, seq)
    if (!sync) return
    if (!outgoing) {
      const change: Change = outgoing = remote ? { remote: true } : {}
      outgoingSeen = {}
      // One message per task, sent when the writes made in it are stored
      queueMicrotask(() => {
        outgoing = null
        outgoingSeen = null
        void storage.value?.flush().then(() => sync?.post(change))
      })
    } else if (!remote) {
      delete outgoing.remote
    }
    const list = outgoing[kind] ?? (outgoing[kind] = [])
    const seen = outgoingSeen![kind] ?? (outgoingSeen![kind] = new Set())
    for (const id of ids) {
      if (seen.has(id)) continue
      seen.add(id)
      list.push(id)
    }
  }

  function attachOutgoingSystem(system: First['system'], targets: Id[]) {
    if (!outgoing || !system || !targets.length) return
    // A destination already on disk need not be among the bucket's writes.
    outgoing.system = system
    const missing = targets.filter(id => !outgoing?.pages?.includes(id))
    if (missing.length) tell('pages', missing, true)
  }

  const runBatch: RunBatch = (write, current, what, settled) => storage.value!.batch(
    (writer, readMeta, readAll) => write(writer, readMeta, readAll as ReadAll),
    current, what, settled
  )
  const flush = () => storage.value?.flush() ?? Promise.resolve()

  function routePage(id: Id) {
    if (pages.value[id]) return pages.value[id]
    const move = Object.values(switched).find(pair => pair.from === id)
    return move && pages.value[move.to]
  }

  function switchesPage(id: Id, value?: Page) {
    const current = pages.value[id]
    return value ? isSystemPageKind(value.kind) && !current : !!(current && isSystemPageKind(current.kind))
  }

  // Older connections have no explicit ID pair. Only infer an unambiguous replacement.
  function replacement(before: Page, candidates: (Page | undefined)[], target?: Id, complete = true) {
    const live = candidates.filter((p): p is Page => !!p && !p.deletedAt && p.kind === before.kind)
    if (target) return live.find(p => p.id === target)
    const added = live.filter(p => !pages.value[p.id])
    const choices = added.length || !complete ? added : live
    return choices.every(p => p.id === choices[0]?.id) ? choices[0] : undefined
  }

  function publishPages(next: Record<Id, Page>, system?: First['system']) {
    const replaced = new Map<Id, Id>()
    for (const before of livePages.value) {
      if (!isSystemPageKind(before.kind) || next[before.id]) continue
      const after = replacement(before, Object.values(next), system?.[before.id])
      if (!after) continue
      switched[before.kind] = { from: before.id, to: after.id }
      replaced.set(before.id, after.id)
    }
    const held = holding.value && records.value[holding.value]
    if (held && replaced.size) {
      // Remap each version independently. A real peer edit still waits for «Обновить».
      const pending = waiting.value[held.id]
      Object.assign(held, remapRecord(held, replaced))
      if (pending) Object.assign(pending, remapRecord(pending, replaced))
      if (pending && same(held, pending, true)) take('records', held.id, pending)
    }
    pages.value = next
  }

  // ---------- writing ----------

  function save(kind: Kind, value: SyncEntity, mode: Save = 'edit') {
    saveMany(kind, [value], mode)
  }

  function saveMany(
    kind: Kind, values: SyncEntity[], mode: Save | Publication = 'edit',
    systemEdit?: SystemEditEntry | Map<Id, SystemEditEntry>
  ) {
    const db = storage.value
    // A plain put would bypass the checks for refused edits and inline additions.
    const editing = mode === 'edit' || mode === 'enableSubitems'
    if (db && editing && (kind === 'records' || kind === 'pages')) {
      values = recoveryMod.interceptPendingEdits(kind, values)
    }
    if (!values.length) return
    const bases = values.map(stampOf)
    if (mode !== 'visit') for (const v of values) v.updatedAt = stamp()
    const ids = values.map(v => v.id)
    if (typeof mode !== 'string') {
      mode.writer.putMany(kind, values)
      mode.publish.push(() => {
        for (const v of values) {
          if (mode.start !== undefined && (touched.get(`${kind}:${v.id}`) ?? 0) > mode.start) continue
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
        if (ok) recoveryMod.forget(key)
        else if ((kind === 'pages' ? pages.value : records.value)[id] && !recoveryMod.hasEdit(key)) {
          recoveryMod.remember(key, { kind, id, base: bases[i]!, conflict, ...(mode === 'create' ? { create: true } : {}) })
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
      const dataset = datasetId
      void db.batch(async (writer, getMeta, getAll) => {
        const [saved, [page]] = await Promise.all([getMeta('datasetId'), getAll('pages', id)])
        if (saved !== dataset || !page) return false
        if (mode === 'enableSubitems' && (page.deletedAt || stampOf(page) !== bases[0])) return false
        writer.putMany('pages', [mode === 'visit' ? { ...page, seenAt, openedAt } : { ...page, hasSubitems: true, updatedAt }])
        return true
      }, undefined, { kinds: ['pages'], ids }).then((written) => {
        if (mode === 'enableSubitems') {
          settled(written, !written)
          if (written) {
            tell('pages', ids)
            changed()
          }
          return
        }
        // Only dates changed. Do not invalidate an import or restoration queued after this visit.
        if (written) sync?.post({ pages: ids })
      }, () => settled(false))
      return
    } else if (db && kind === 'records' && mode === 'inline') {
      const row = values[0] as Rec
      bumpTouch(`records:${row.id}`)
      void recoveryMod.writeInline(row)
      return
    } else if (db && kind === 'records' && mode === 'create' && values.length === 1) {
      recoveryMod.trackCreate(values[0] as Rec)
    } else if (db && kind === 'records' && (systemEdits || ids.some(id => recoveryMod.isCreating(id)))) {
      // Filling a template or linking words can queue more writes before the initial put settles.
      const pending = ids.filter(id => recoveryMod.isCreating(id))
      const copy = plain(values as Rec[])
      const dataset = datasetId
      seq++
      for (const id of ids) touch(`${kind}:${id}`, seq)
      void db.batch(async (writer, getMeta, getAll) => {
        if (await getMeta('datasetId') !== dataset) throw new Error('Data replaced before edit')
        for (const id of pending) if (!(await getAll('records', id)).length) throw new Error('Creation was refused')
        let replaced: Map<Id, Id> | undefined
        if (systemEdits) {
          const allSystem = new Map<Id, Page['kind']>()
          for (const spec of systemEdits.values()) {
            for (const [pageId, pageKind] of spec.pages) allSystem.set(pageId, pageKind)
          }
          const switchedIds = await recoveryMod.committedSwitch(allSystem, getMeta, getAll)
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
              if (row) Object.assign(row, remapRecord(plain(row), res.replaced))
            }
          }
          sync?.post({ [kind]: ids })
          if (mode !== 'visit') changed()
        } else if (res?.ok === false && res.conflicts?.length) {
          for (const [id, saved] of res.conflicts) {
            if (id === holding.value || id in waiting.value) waiting.value[id] = saved
          }
        }
      }).catch(() => {})
      return
    } else void db?.putMany(kind, values, settled)
    tell(kind, ids)
    if (mode !== 'visit') changed()
  }

  /** Atomically writes a page and its starter records in one IDB transaction, tracking every item on refusal (even a 1-record template). */
  function savePageWithRecords(page: Page, created: Rec[], pageMode: 'create' | 'edit') {
    if (!created.length) {
      save('pages', page, pageMode)
      return
    }
    const db = storage.value
    const pageKey = `pages:${page.id}`
    const existingEdit = pageMode === 'edit' ? recoveryMod.getEdit(pageKey) : undefined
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
        recoveryMod.forget(pageKey)
        for (const id of recIds) recoveryMod.forget(`records:${id}`)
      } else {
        if (pages.value[page.id]) {
          if (existingEdit) recoveryMod.remember(pageKey, conflict ? { ...existingEdit, conflict: true } : existingEdit)
          else if (!recoveryMod.hasEdit(pageKey)) {
            recoveryMod.remember(pageKey, { kind: 'pages', id: page.id, base: pageBase, conflict, ...(pageMode === 'create' ? { create: true } : {}) })
          }
        }
        recIds.forEach((id, i) => {
          const key = `records:${id}`
          if (records.value[id] && !recoveryMod.hasEdit(key)) {
            recoveryMod.remember(key, { kind: 'records', id, base: recBases[i]!, conflict, create: true })
          }
        })
      }
    }
    if (db) {
      const dataset = datasetId
      const pageCopy = plain(page)
      const recCopies = plain(created)
      void db.batch(async (writer, getMeta, getAll) => {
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
  function drop(kind: Kind, ids: Id[], writer: BatchWriter | null = storage.value, batch?: Pick<Staged, 'gone' | 'meta' | 'publish'>) {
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
    for (const id of ids) recoveryMod.forget(`${kind}:${id}`)
    tell(kind, ids)
    saveMeta('gone', gone.value, false, writer)
    changed()
  }

  function saveMeta(key: string, value: unknown, remote = false, writer: BatchWriter | null = storage.value) {
    writer?.setMeta(key, value)
    tell('meta', [key], remote)
  }

  function failed(e: unknown, what: Touched) {
    console.error(e)
    // Register the refusal before flush() can let an app update or sync proceed.
    recoveryMod.onRecordFailure(e, what)
    const was = writeFailed.value
    const quota = /quota/i.test((e as { name?: string } | null)?.name ?? '')
    writeFailed.value = {
      at: Date.now(),
      reason: quota || was?.reason === 'quota' ? 'quota' : 'error',
      kinds: [...new Set([...(was?.kinds ?? []), ...what.kinds])],
      ids: [...new Set([...(was?.ids ?? []), ...what.ids])]
    }
  }

  function clearWriteFailed() {
    writeFailed.value = null
  }

  /** Unlike a send's fixed flush boundary, reloading must also drain edits made while we waited. */
  async function canReload() {
    let start
    do {
      start = seq
      await storage.value?.flush()
    } while (start !== seq)
    return !unsaved.value && !storageError.value
  }

  let reloadSeq = 0

  async function receive(change: Change, start = seq) {
    const db = storage.value
    if (!db) return
    if (change.all) {
      if (replacing) return
      const ticket = ++reloadSeq
      const loaded = await db.load()
      if (replacing || ticket !== reloadSeq || storage.value !== db) return
      apply(loaded)
      readMeta(loaded.meta, true)
      copies = copies.replace(datasetId)
      waiting.value = {}
      if (!change.remote) changed()
      return
    }
    const endScope = beginTouchScope(start)
    try {
      const mine = (kind: Kind | 'meta', id: Id) => (touched.get(`${kind}:${id}`) ?? 0) > start
      let applied = false
      for (const kind of KINDS) {
        const ids = change[kind]
        if (!ids?.length) continue
        // An unfamiliar Inbox can be independent or one half of a switch. Check the
        // old ID in the same read, without applying changes outside the notification.
        const readIds = kind === 'pages' && (ids.some(id => !pages.value[id]) || change.meta?.includes('cloud'))
          ? [...ids, ...livePages.value.filter(p => isSystemPageKind(p.kind) && !ids.includes(p.id)).map(p => p.id)]
          : ids
        const values = await db.getMany(kind, readIds)
        const nextPages = kind === 'pages' && ids.some((id, i) => switchesPage(id, values[i] as Page | undefined))
          ? { ...pages.value }
          : undefined
        const wait = nextPages && new Set<Id>()
        if (wait) {
          // A delayed message can contain only half a switch. Never delete and reinsert
          // the old page: equal-order independent Inboxes would change places.
          const incoming = values as (Page | undefined)[]
          for (const before of livePages.value) {
            if (!isSystemPageKind(before.kind)) continue
            const index = readIds.indexOf(before.id)
            if (index < 0 || incoming[index]) continue
            const after = replacement(before, incoming, change.system?.[before.id], !!change.meta?.includes('cloud'))
            if (index < ids.length && after && !mine(kind, before.id) && !mine(kind, after.id)) continue
            wait.add(before.id)
            for (const p of incoming) if (p?.kind === before.kind && !pages.value[p.id]) wait.add(p.id)
          }
        }
        ids.forEach((id, i) => {
          if (!mine(kind, id)) {
            if (!wait?.has(id)) take(kind, id, values[i], nextPages)
            applied = true
          }
        })
        if (nextPages) publishPages(nextPages, change.system)
      }
      const keys = change.meta
      if (keys?.length) {
        const values = await db.getMeta(keys)
        readMeta(new Map(keys.flatMap((k, i) => mine('meta', k) ? [] : [[k, values[i]] as const])))
        applied = true
      }
      recoveryMod.refreshRecovery()
      // Non-leader tab edits wake the leader tab's cloud sync without re-triggering on S3 pulls
      if (applied && !change.remote) changed()
    } finally {
      endScope()
    }
  }

  function take(kind: Kind, id: Id, value: SyncEntity | undefined, pageMap = pages.value) {
    see(value?.updatedAt)
    if (recoveryMod.reconcileIncoming(kind, id, value)) return
    if (kind === 'pages') into(pageMap, id, value && migratePage(value as Page).page)
    else if (kind === 'sections') into(sections.value, id, value as Section | undefined)
    else if (kind === 'records') {
      const rec = value ? migrateRecord(value as Rec).rec : undefined
      const here = records.value[id]
      // The record open here waits; a version with no change to its fields goes in quietly
      if (id === holding.value && here && !(rec && same(here, rec, true))) {
        waiting.value[id] = rec ?? null
      } else {
        delete waiting.value[id]
        into(records.value, id, rec)
      }
    } else {
      const entry = value as Entry | undefined
      const here = entries.value.find(e => e.id === id)
      if (here && entry) refill(here, entry)
      else if (here) entries.value = entries.value.filter(e => e !== here)
      else if (entry) entries.value = [...entries.value, entry].sort((a, b) => a.at - b.at)
    }
  }

  function readMeta(meta: Map<string, unknown>, all = false) {
    if (all) datasetId = meta.get('datasetId') as string | undefined
    if (all || meta.has('settings')) settings.value = { ...DEFAULT_SETTINGS, ...(meta.get('settings') as Partial<Settings> | undefined) }
    if (all || meta.has('learned')) learned.value = (meta.get('learned') as Learned | undefined) ?? {}
    if (all || meta.has('cloud')) cloud.value = (meta.get('cloud') as CloudMeta | undefined) ?? null
    if (all || meta.has('gone')) gone.value = { ...noneGone(), ...(meta.get('gone') as Gone | undefined) }
    if (all || meta.has('stamps')) stamps.value = { settings: 0, learned: 0, ...(meta.get('stamps') as Stamps | undefined) }
    see(Math.max(stamps.value.settings, stamps.value.learned))
  }

  /** The record page holds its record while it is open; letting go takes in what waited */
  function hold(id: Id | null) {
    const was = holding.value
    holding.value = id
    if (was && was !== id && !recoveryMod.hasEdit(`records:${was}`)) takeWaiting(was)
  }

  /** A record page that goes lets go of its record, unless the next page already holds another one */
  function release(id: Id) {
    if (holding.value === id) hold(null)
  }

  /** «Обновить»: the version from the other tab replaces (or removes, if purged) the one on screen */
  function takeWaiting(id: Id) {
    if (!(id in waiting.value)) return
    const rec = waiting.value[id]
    delete waiting.value[id]
    recoveryMod.forget(`records:${id}`)
    into(records.value, id, rec ?? undefined)
  }

  // ---------- keeping data & settings ----------

  async function readPersisted() {
    try {
      persisted.value = await navigator.storage.persisted()
    } catch {
      persisted.value = null // no StorageManager here (an old browser, a plain-http origin, tests)
    }
  }

  /** Asks the browser to keep the data when the disk runs short; most decide without asking the user */
  async function persist(): Promise<boolean | null> {
    try {
      persisted.value = await navigator.storage.persist()
    } catch {
      persisted.value = null
    }
    return persisted.value
  }

  function toggleFolded(key: string) {
    const folded = settings.value.folded
    setSettings({ folded: folded.includes(key) ? folded.filter(k => k !== key) : [...folded, key] })
  }

  function setSettings(patch: Partial<Settings>) {
    settings.value = { ...settings.value, ...patch }
    saveMeta('settings', settings.value)
    if (Object.keys(patch).some(k => !LOCAL_SETTINGS.has(k))) touchSettings()
  }

  /** Best-effort backup timestamp: updates copiedAt only if IndexedDB accepts it without raising a write failure. */
  async function markCopied(at = Date.now()) {
    const db = storage.value
    if (!db) {
      settings.value = { ...settings.value, copiedAt: at }
      return true
    }
    const dataset = datasetId
    const start = seq
    const endScope = beginTouchScope(start)
    try {
      const next = { ...settings.value, copiedAt: at }
      const ok = await db.trySetMeta('settings', next)
      if (!ok || datasetId !== dataset || replacing || (touched.get('meta:settings') ?? 0) > start) return false
      settings.value = { ...settings.value, copiedAt: at }
      tell('meta', ['settings'])
      return true
    } finally {
      endScope()
    }
  }

  /** A setting that follows the person changed (the theme lives outside the store: `stores/cloud.ts` calls this) */
  function touchSettings() {
    stamps.value = { ...stamps.value, settings: stamp() }
    saveMeta('stamps', stamps.value)
    changed()
  }

  function saveLearned() {
    saveMeta('learned', learned.value)
    stamps.value = { ...stamps.value, learned: stamp() }
    saveMeta('stamps', stamps.value)
    changed()
  }

  /** How this browser keeps the data: it goes through an import and «Удалить всё» */
  function keeping(): Partial<Settings> {
    const { copiedAt, copyHiddenAt, startedAt, persistAsked } = settings.value
    return { copiedAt, copyHiddenAt, startedAt, persistAsked }
  }

  // ---------- dataset ingress & migrations ----------

  function apply(data: Dataset) {
    switched = {}
    recoveryMod.reset()
    lifecycleMod.reset()
    // A replacement in either tab can be uploaded before the next startup.
    for (const kind of SYNC_KINDS) for (const x of data[kind]) see(x.updatedAt)
    // Stored pages read as today's shape, with lossless migration of legacy structures
    pages.value = Object.fromEntries(data.pages.map(p => [p.id, migratePage(p).page]))
    records.value = Object.fromEntries(data.records.map(r => [r.id, migrateRecord(r).rec]))
    sections.value = Object.fromEntries(data.sections.map(s => [s.id, s]))
    entries.value = [...data.entries].sort((a, b) => a.at - b.at)
  }

  async function init(opts: { demo?: boolean, dbName?: string } = {}) {
    const name = opts.dbName ?? 'cerulean'
    try {
      storage.value = await Storage.open(name, failed)
      const loaded = await storage.value.load()
      readMeta(loaded.meta, true)
      for (const kind of SYNC_KINDS) for (const at of Object.values(gone.value[kind])) see(at)
      if (loaded.pages.length) {
        const storedVersion = Number(loaded.meta.get('schemaVersion') ?? 0)
        const migrated = migrateDataset(loaded, storedVersion)
        apply(migrated.data)
        if (migrated.changedPages.length || migrated.changedRecords.length || storedVersion !== MIGRATION_VERSION) {
          // A refused write is reported by Storage. Keep the person's data in memory and retry on next open.
          await storage.value.batch((writer) => {
            writer.putMany('pages', migrated.changedPages)
            writer.putMany('records', migrated.changedRecords)
            writer.setMeta('schemaVersion', MIGRATION_VERSION)
          }).catch(() => {})
        }
        lifecycleMod.armStartupPurge()
        if (!cloud.value) lifecycleMod.purgeOld()
      } else {
        const data = opts.demo ? demo() : firstRun(Date.now(), madeOnDesk())
        apply(data)
        // The copy reminder counts records from here
        settings.value = { ...settings.value, startedAt: Date.now(), folded: opts.demo ? [] : quickStartFolds(data.records) }
        datasetId = uid()
        await storage.value.replaceAll(data, new Map<string, unknown>([['settings', settings.value], ['schemaVersion', MIGRATION_VERSION], ['datasetId', datasetId]]))
      }
      copies = new RecoveryCopies(name, datasetId)
      if (datasetId) copies.pruneOtherDatasets()
      recoveryMod.loadPendingCopies()
      sync = new TabSync(name, change => void receive(change))
      void readPersisted()
    } catch (e) {
      storage.value?.close()
      storage.value = null
      datasetId = undefined
      copies = new RecoveryCopies(name, datasetId)
      storageError.value = e instanceof Error ? e.message : String(e)
      apply(opts.demo ? demo() : firstRun(Date.now(), madeOnDesk()))
    }
    ready.value = true
  }

  let replacing = false

  /** Everything is replaced; sync's own meta (its key, tombstones, stamps) only when `sync` hands it on */
  async function replaceAll(data: Dataset, keep: Partial<Settings> = {}, words: Learned = {}, kept: { cloud: CloudMeta, gone: Gone, stamps: Stamps } | null = null) {
    if (!storage.value || storageError.value) throw new Error('Storage unavailable')
    const safePages = data.pages.map(p => (p.kind === 'inbox' || p.kind === 'today') && p.deletedAt
      ? { ...p, deletedAt: null, ...(kept ? { updatedAt: stamp() } : {}) }
      : p)
    if (!safePages.some(p => p.kind === 'inbox') || !safePages.some(p => p.kind === 'today')) {
      const fallback = firstRun(Date.now(), madeOnDesk()).pages
      for (const kind of ['inbox', 'today'] as const) {
        if (!safePages.some(p => p.kind === kind)) {
          const base = fallback.find(p => p.kind === kind)
          if (base) safePages.push(kept ? { ...base, updatedAt: stamp() } : base)
        }
      }
    }
    const safeData = { ...data, pages: safePages }
    const meta = new Map<string, unknown>([
      ['datasetId', uid()],
      ['settings', { ...DEFAULT_SETTINGS, ...keep }],
      ['learned', words],
      ['schemaVersion', MIGRATION_VERSION]
    ])
    if (kept) for (const [k, v] of Object.entries(kept)) meta.set(k, v)
    reloadSeq++
    replacing = true
    try {
      await storage.value.replaceAll(safeData, meta)
    } finally {
      replacing = false
    }
    apply(safeData)
    readMeta(meta, true)
    copies = copies.replace(datasetId)
    waiting.value = {}
    sync?.post({ all: true })
  }

  /**
   * «Заменить всё»: the file replaces everything; the connection to the model stays, it is never in a file. While sync
   * is on the bucket's copy is replaced as well: what the file lacks gets a tombstone and what it has a new stamp, so
   * the next round trip writes the file's state over the bucket's (a thing another device added since this one's last
   * round trip stays)
   */
  async function importSnapshot(s: Snapshot) {
    const { provider, apiKey, baseUrl, modelId, keyState } = settings.value
    const copy: Snapshot = plain(s)
    let kept: { cloud: CloudMeta, gone: Gone, stamps: Stamps } | null = null
    if (cloud.value) {
      const g: Gone = plain(gone.value)
      for (const kind of SYNC_KINDS) {
        const ids = new Set<Id>(copy[kind].map(x => x.id))
        const at = stamp()
        for (const x of kind === 'entries' ? entries.value : Object.values(kind === 'pages' ? pages.value : kind === 'records' ? records.value : sections.value)) {
          if (!ids.has(x.id)) g[kind][x.id] = at
        }
        for (const x of copy[kind]) x.updatedAt = stamp()
      }
      kept = { cloud: plain(cloud.value), gone: g, stamps: { settings: stamp(), learned: stamp() } }
    }
    const migrated = migrateDataset(copy, copy.schemaVersion ?? 0).data
    await replaceAll(migrated, { ...copy.settings, provider, apiKey, baseUrl, modelId, keyState, ...keeping() }, copy.learned, kept)
    if (kept) changed()
  }

  /** Read the merge base under the write lock: a peer may have committed before its notification arrives. */
  async function datasetBatch<T>(
    expected: string | undefined,
    applyBatch: (here: ImportData, batch: Staged) => { result: T, learned: Learned },
    opts: { readMarks?: boolean } = {}
  ) {
    if (!storage.value || storageError.value) throw new Error('Storage unavailable')
    const start = seq
    const current = () => !replacing && datasetId === expected && seq === start
    const publish: (() => void)[] = []
    const result = await storage.value.batch(async (writer, getMeta, getAll) => {
      const [id, allPages, allRecords, allSections, words, deleted, times, marks] = await Promise.all([
        getMeta('datasetId'), getAll('pages'), getAll('records'), getAll('sections'),
        getMeta('learned'), getMeta('gone'), getMeta('stamps'),
        opts.readMarks ? getMeta('importUndo') : Promise.resolve(undefined)
      ])
      if (!current() || id !== expected || unsaved.value) throw new Error('Data changed during transaction')
      const here = { pages: allPages, records: allRecords, sections: allSections, learned: (words as Learned | undefined) ?? {} }
      const saved = { ...noneGone(), ...deleted as Gone }
      const savedStamps = { settings: 0, learned: 0, ...times as Partial<Stamps> }
      for (const list of [allPages, allRecords, allSections]) for (const x of list) see(x.updatedAt)
      for (const kind of SYNC_KINDS) for (const at of Object.values(saved[kind])) see(at)
      see(savedStamps.learned)

      const meta = new Map<string, unknown>()
      const changes = applyBatch(here, { writer, gone: saved, meta, publish, marks: (marks as UndoMarks | undefined) ?? {} })
      if (!same(changes.learned, here.learned)) {
        meta.set('learned', changes.learned)
        meta.set('stamps', { ...savedStamps, learned: stamp() })
      }
      for (const [key, value] of meta) writer.setMeta(key, value)
      if (meta.size) publish.push(() => {
        readMeta(meta)
        tell('meta', [...meta.keys()])
      })
      return changes.result
    }, current) // A local edit queued behind this batch may depend on the very thing being removed.
    for (const update of publish) update()
    if (publish.length) changed()
    return result
  }

  async function addSnapshot(s: Snapshot): Promise<Added> {
    const normalized: Snapshot = { ...s, ...migrateDataset(s, s.schemaVersion ?? 0).data }
    const result = await datasetBatch<Added | StockImportConflict>(datasetId, (here, batch) => {
      let m
      try {
        m = mergeSnapshot(here, normalized)
      } catch (e) {
        if (e instanceof StockImportConflict) return { result: e, learned: here.learned }
        throw e
      }
      saveMany('sections', m.sections, batch)
      saveMany('pages', [...m.pages, ...m.changed], batch)
      saveMany('records', m.records, batch)
      return { result: receipt(here, m, datasetId), learned: { ...m.learned, ...here.learned } }
    })
    if (result instanceof StockImportConflict) throw result
    return result
  }

  /** Read the latest local side under the merge lock, even on a 304 before expiring trash. */
  function mergeBatch<T>(
    accept: (saved: CloudMeta | undefined) => boolean,
    merge: (writer: SyncWriter, latest: number) => T,
    connecting?: { dataset: string | undefined }
  ) {
    if (!storage.value || storageError.value) return null
    const initial = connecting ? connecting.dataset : datasetId
    const start = seq
    const current = () => seq === start && !replacing && !unsaved.value && datasetId === initial
    if (!current()) return null
    // Only first connect remaps the Inbox and waits for commit to publish its changes.
    const beforeCommit = connecting ? current : undefined
    return storage.value.batch(async (writer, getMeta, getAll) => {
      const [connection, id, version, allPages, allRecords, allSections, allEntries, meta] = await Promise.all([
        getMeta('cloud'), getMeta('datasetId'), getMeta('schemaVersion'),
        getAll('pages'), getAll('records'), getAll('sections'), getAll('entries'),
        Promise.all(['settings', 'learned', 'gone', 'stamps'].map(async key => [key, await getMeta(key)] as const))
      ])
      const saved = connection as CloudMeta | undefined
      if (!current() || id !== initial || !accept(saved)) return null
      const data = { pages: allPages, records: allRecords, sections: allSections, entries: allEntries }
      // A refused startup migration left the old shape on disk and the upgraded one in memory.
      const local = version === MIGRATION_VERSION ? data : migrateDataset(data, Number(version ?? 0)).data
      const latest = syncMod.catchUpForSync(local, new Map(meta), saved?.system)
      return merge(writer, latest)
    }, beforeCommit)
  }

  // ---------- submodules ----------

  const {
    livePages, pageTemplates, liveRecords, byParent, recordsOf, subitemsOf,
    descendants, recordScope, nameOf, relatedOf, linksOf, mentioned, inbox,
    sectionList, recentlyMade, homePages, favorites, trash, recent, placeOf
  } = createViewSelectors({
    pages,
    records,
    sections,
    entries,
    getSwitchedInbox: () => switched.inbox?.to
  })

  const recoveryMod = createRecoveryActions({
    pages,
    records,
    sections,
    storedRecords,
    holding,
    waiting,
    cloud,
    gone,
    hasStorage: () => !!storage.value,
    getDatasetId: () => datasetId,
    isReplacing: () => replacing,
    getSeq: () => seq,
    getTouched: key => touched.get(key) ?? 0,
    bumpTouch,
    beginTouchScope,
    getCopies: () => copies,
    matchesBase,
    hasDestination,
    getMany: <K extends 'pages' | 'records'>(kind: K, ids: Id[]) => storage.value!.getMany(kind, ids) as Promise<(EntityMap[K] | undefined)[]>,
    runBatch,
    routePage,
    saveMany,
    take,
    takeWaiting,
    tell,
    see,
    stamp,
    changed,
    receive
  })
  const {
    unsaved, unsavedEdit, hasUnsavedRecords, editConflict, retryEdits,
    discardConflictedEdits, noBackup, recovery, restoreRecovery, discardRecovery, restoredImport
  } = recoveryMod

  const {
    makePage, createPage, updatePage, removePage, restorePage, visitPage, toggleFavorite,
    addRecord, addGeneratedRows, updateRecord, updateRecords, teachDepartment, follow, setBody, toggleLink,
    createSection, moveSection, updateSection, removeSection, addEntry, updateEntry
  } = createEntityActions({
    pages,
    records,
    sections,
    entries,
    settings,
    livePages,
    sectionList,
    favorites,
    recordsOf,
    subitemsOf,
    descendants,
    mentioned,
    nameOf,
    routePage,
    hasSwitched: () => Object.keys(switched).length > 0,
    hasStorage: () => !!storage.value,
    hasPageEdit: id => recoveryMod.hasEdit(`pages:${id}`),
    systemPagesOf: recoveryMod.systemPagesOf,
    save,
    saveMany,
    drop,
    setSettings,
    persist,
    updateTemplate: (id, patch) => updateTemplate(id, patch)
  })

  const {
    prepareRecordChange, refreshSelection, editable, undoFields, prepareMove, teach
  } = createMoveActions({
    pages,
    records,
    entries,
    learned,
    holding,
    waiting,
    livePages,
    unsaved,
    hasEdit: recoveryMod.hasEdit,
    hasCreating: recoveryMod.hasCreating,
    hasStorage: () => !!storage.value,
    getDatasetId: () => datasetId,
    isReplacing: () => replacing,
    getSeq: () => seq,
    getTouched: key => touched.get(key) ?? 0,
    beginTouchScope,
    flush,
    runBatch,
    descendants,
    makePage,
    updatePage,
    updateRecord,
    updateEntry,
    save,
    saveMany,
    drop,
    purgePages: ids => lifecycleMod.purgePages(ids),
    take,
    readMeta,
    tell,
    see,
    stamp,
    changed,
    saveLearned
  })

  const lifecycleMod = createLifecycleActions({
    pages,
    records,
    storedRecords,
    waiting,
    inbox,
    recordsOf,
    descendants,
    hasStorage: () => !!storage.value,
    getDatasetId: () => datasetId,
    updateRecord,
    updateRecords,
    editable,
    undoFields,
    prepareRecordChange,
    drop,
    take,
    datasetBatch
  })
  const {
    leaving, bulkSetDue, bulkToggleDone, toggleDone, removeRecords, restoreRecords,
    clearDone, clearDoneIds, purgeRecords, purgePages, preparePurge, purgeOld
  } = lifecycleMod

  const syncMod = createSyncActions({
    pages,
    records,
    storedRecords,
    sections,
    entries,
    settings,
    learned,
    cloud,
    gone,
    stamps,
    unsaved,
    hasStorage: () => !!storage.value,
    getDatasetId: () => datasetId,
    isReplacing: () => replacing,
    getSeq: () => seq,
    clockNow,
    getOutgoing: () => outgoing,
    attachOutgoingSystem,
    beginTouchScope,
    runBatch,
    keeping,
    replaceAll,
    datasetBatch,
    mergeBatch,
    switchesPage,
    publishPages,
    saveMany,
    drop,
    saveMeta,
    take,
    readMeta,
    tell,
    see,
    stamp,
    receive
  })
  const {
    snapshot, takeBack, wipe, setCloud, syncIfCurrent, patchCloud, side, pendingAfter, takeRemote, beginConnect
  } = syncMod

  const {
    propUsage, addProp, updateProp, setPropDisplay, moveProp, addPropOption, setPageHasDone, updateView, removeOption, retypeProp, removeProp
  } = createPropertyActions({
    pages,
    records,
    liveRecords,
    updatePage,
    editable,
    refreshSelection,
    prepareRecordChange: (ids, change, scope) => prepareRecordChange(ids, change, scope)
  })

  const {
    placeHomePage, canPlaceSubtree, placeSubtree, placeTreeRecord, placeRecord
  } = createPlacementActions({
    pages,
    records,
    sections,
    byParent,
    homePages,
    recordsOf,
    subitemsOf,
    updatePage,
    updateView,
    updateRecord,
    teachDepartment
  })

  const {
    applyQuickStart, savePageAsTemplate, updatePageTemplate, removePageTemplate, createFromPageTemplate,
    templateOf, makeTemplate, createTemplate, updateTemplate, removeTemplate, fillFromTemplate, createFromRecordTemplate
  } = createTemplateActions({
    pages,
    records,
    settings,
    livePages,
    recordsOf,
    subitemsOf,
    makePage,
    savePage: (page, mode) => save('pages', page, mode),
    savePageWithRecords,
    updatePage,
    updateRecord,
    addRecord,
    addGeneratedRows,
    setSettings,
    follow,
    setBody: (owner, doc) => setBody(owner, doc)
  })

  return {
    pages, records, sections, entries, settings, learned, ready, storageError, writeFailed, persisted, waiting,
    unsaved, unsavedEdit, hasUnsavedRecords, editConflict, retryEdits, discardConflictedEdits, canReload,
    noBackup, recovery, restoreRecovery, discardRecovery,
    livePages, pageTemplates, liveRecords, inbox, routePage, sectionList, recentlyMade, homePages, favorites, trash, recent,
    recordsOf, subitemsOf, recordScope, linksOf, relatedOf, mentioned, nameOf, placeOf, setBody,
    init, setSettings, markCopied, toggleFolded, clearWriteFailed, persist, hold, release, takeWaiting, teachDepartment,
    createPage, applyQuickStart, savePageAsTemplate, updatePageTemplate, removePageTemplate, createFromPageTemplate, updatePage, updateView, setPageHasDone, placeHomePage, removePage, restorePage, visitPage, toggleFavorite,
    propUsage, addProp, updateProp, setPropDisplay, moveProp, addPropOption, removeOption, retypeProp, removeProp,
    addRecord, addGeneratedRows, updateRecord, toggleLink, toggleDone, leaving, bulkToggleDone, bulkSetDue, prepareMove, teach, placeRecord, canPlaceSubtree, placeSubtree, placeTreeRecord, removeRecords, restoreRecords, clearDone, clearDoneIds, purgeRecords, purgePages, preparePurge,
    templateOf, makeTemplate, createTemplate, updateTemplate, removeTemplate, fillFromTemplate, createFromRecordTemplate,
    createSection, updateSection, moveSection, removeSection,
    addEntry, updateEntry,
    snapshot, importSnapshot, addSnapshot, takeBack, restoredImport, wipe,
    cloud, setCloud, patchCloud, syncIfCurrent, side, pendingAfter, clockNow, takeRemote, beginConnect, onChange, touchSettings, purgeOld,
    flush
  }
})
