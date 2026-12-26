// Snapshot export, import undo, wipe, and S3 bucket sync bridge helpers for useDataStore.
// Zero db/* imports: all IndexedDB & broadcast coordination flows through callbacks from stores/data.ts.
import { toRaw, type ComputedRef, type Ref } from 'vue'
import type { Entry, Id, Page, Rec, Section, Settings } from '~/domain/types'
import type { Learned } from '~/domain/rules'
import type { Snapshot } from '~/domain/export'
import { undoImport, type Added, type ImportData } from '~/domain/importUndo'
import {
  firstMerge, mergeSides, stampOf, SYNC_KINDS,
  type CloudMeta, type First, type Gone, type Merged, type Side, type SyncedSettings, type SyncKind
} from '~/domain/bucket'
import { uid } from '~/domain/ids'
import type { ShareBindingEntry, ShareRuntimeState, ShareS3DefaultEntry } from '~/domain/sharedCrypto'
import { firstRun, type Dataset } from '~/domain/seed'
import {
  clonePlain, LOCAL_SETTINGS, madeOnDesk, quickStartFolds, same,
  type BatchWriter, type Publication, type RunBatch, type Save, type Staged, type Stamps, type SyncChange, type SyncEntity, type UndoMarks
} from './helpers'

const UNDO_MARKS_TTL_MS = 24 * 60 * 60_000
const UNDO_MARKS_CAP = 256

export interface SyncActionsContext {
  pages: Ref<Record<Id, Page>>
  records: Ref<Record<Id, Rec>>
  storedRecords: ComputedRef<Record<Id, Rec>>
  sections: Ref<Record<Id, Section>>
  entries: Ref<Entry[]>
  settings: Ref<Settings>
  learned: Ref<Learned>
  cloud: Ref<CloudMeta | null>
  gone: Ref<Gone>
  stamps: Ref<Stamps>
  shares: Ref<Record<Id, ShareBindingEntry>>
  shareState: Ref<Record<Id, ShareRuntimeState>>
  shareS3: Ref<ShareS3DefaultEntry | null>
  lastStamp: Ref<number>
  unsaved: ComputedRef<boolean>
  hasStorage: () => boolean
  getDatasetId: () => string | undefined
  isReplacing: () => boolean
  getSeq: () => number
  clockNow: () => number
  getOutgoing: () => SyncChange | null
  attachOutgoingSystem: (system: First['system'], targets: Id[]) => void
  beginTouchScope: (start?: number) => () => void
  runBatch: RunBatch
  keeping: () => Partial<Settings>
  replaceAll: (data: Dataset, keep?: Partial<Settings>, words?: Learned, kept?: Partial<{ cloud: CloudMeta, gone: Gone, stamps: Stamps, shares: Record<Id, ShareBindingEntry>, shareS3: ShareS3DefaultEntry }> | null) => Promise<void>
  datasetBatch: <T>(
    expected: string | undefined,
    apply: (here: ImportData, batch: Staged) => { result: T, learned: Learned },
    opts?: { readMarks?: boolean }
  ) => Promise<T>
  mergeBatch: <T>(
    accept: (saved: CloudMeta | undefined) => boolean,
    merge: (writer: BatchWriter, latest: number, revision: string | undefined) => T,
    connecting?: { dataset: string | undefined }
  ) => Promise<T | null> | null
  switchesPage: (id: Id, value?: Page) => boolean
  publishPages: (next: Record<Id, Page>, system?: First['system']) => void
  saveMany: (kind: SyncKind, values: SyncEntity[], mode?: Save | Publication) => void
  drop: (kind: SyncKind, ids: Id[], writer?: BatchWriter | null, batch?: Pick<Staged, 'gone' | 'meta' | 'publish'>) => void
  take: (kind: SyncKind, id: Id, value: SyncEntity | undefined, pageMap?: Record<Id, Page>) => void
  readMeta: (meta: Map<string, unknown>, all?: boolean) => void
  tell: (kind: SyncKind | 'meta', ids: Id[], remote?: boolean) => void
  see: (at: number | undefined) => void
  stamp: () => number
  receive: (change: SyncChange, start?: number) => Promise<void>
}

const NO_PENDING: { count: number, first: number | null } = Object.freeze({ count: 0, first: null })

/** Background checks can update ETags and timestamps without changing the connection. */
export const connectionIdentity = (m?: CloudMeta | null) => m ? [m.device, m.endpoint, m.region, m.bucket, m.keyId, m.secret] : null

export function createSyncActions(ctx: SyncActionsContext) {
  const {
    pages, records, storedRecords, sections, entries, settings, learned, cloud, gone, stamps, shares, shareState, shareS3, lastStamp, unsaved,
    hasStorage, getDatasetId, isReplacing, getSeq, clockNow, getOutgoing, attachOutgoingSystem,
    beginTouchScope, runBatch, keeping, replaceAll, datasetBatch, mergeBatch, switchesPage,
    publishPages, saveMany, drop, take, readMeta, tell, see, stamp, receive
  } = ctx

  function snapshot(): Omit<Snapshot, 'app' | 'version' | 'exportedAt'> {
    const {
      provider: _p, apiKey: _key, baseUrl: _url, modelId: _model, keyState: _state,
      copiedAt: _c, copyHiddenAt: _h, startedAt: _s, persistAsked: _a, ...rest
    } = settings.value
    return {
      pages: Object.values(pages.value),
      records: Object.values(records.value),
      sections: Object.values(sections.value),
      entries: entries.value,
      settings: rest,
      learned: learned.value
    }
  }

  function pruneUndoMarks(marks: UndoMarks, here: ImportData, goneMap: Gone, changedPages: Map<Id, number>): UndoMarks {
    const cutoff = Date.now() - UNDO_MARKS_TTL_MS
    const pagesById = new Map(here.pages.map(p => [p.id, p]))
    const kept: [string, [number, number]][] = []
    for (const [key, pair] of Object.entries(marks)) {
      const [, afterUndo] = pair
      if (!Number.isFinite(afterUndo) || afterUndo < cutoff) continue
      const sep = key.indexOf(':')
      if (sep <= 0) continue
      const prefix = key.slice(0, sep)
      const id = key.slice(sep + 1)
      if (prefix === 'schema') {
        const currentStamp = changedPages.get(id) ?? pagesById.get(id)?.updatedAt
        if (currentStamp !== afterUndo) continue
      } else if (prefix === 'records' || prefix === 'pages' || prefix === 'sections') {
        if (goneMap[prefix][id] !== afterUndo) continue
      } else {
        continue
      }
      kept.push([key, pair])
    }
    if (kept.length > UNDO_MARKS_CAP) {
      kept.sort((a, b) => b[1][1] - a[1][1])
      kept.length = UNDO_MARKS_CAP
    }
    return Object.fromEntries(kept)
  }

  function takeBack(added: Added) {
    return datasetBatch(added.datasetId, (here, batch) => {
      const undo = undoImport(here, added)
      for (const kind of ['records', 'pages', 'sections'] as const) {
        const ids = undo.remove[kind]
        if (!ids.length) continue
        drop(kind, ids, batch.writer, batch)
        for (const id of ids) batch.marks[`${kind}:${id}`] = [added.versions.get(id)!, batch.gone[kind][id]!]
      }
      saveMany('pages', undo.changed, batch)
      const changedPages = new Map<Id, number>()
      for (const page of undo.changed) {
        batch.marks[`schema:${page.id}`] = [added.versions.get(page.id)!, page.updatedAt!]
        changedPages.set(page.id, page.updatedAt!)
      }
      if (batch.meta.has('gone') || undo.changed.length) {
        batch.writer.setMeta('importUndo', pruneUndoMarks(batch.marks, here, batch.gone, changedPages))
      }
      return { result: undo.kept, learned: undo.learned }
    }, { readMarks: true })
  }

  /** «Удалить всё»: back to the first run, the key goes too, and sync's key with it; the bucket is left as it is */
  async function wipe() {
    const data = firstRun(Date.now(), madeOnDesk())
    await replaceAll(data, { ...keeping(), startedAt: Date.now(), folded: quickStartFolds(data.records) })
  }

  // ---------- sync through a bucket (stores/cloud.ts runs it) ----------

  async function disconnectCloud() {
    const expected = cloud.value
    if (!expected || !hasStorage() || isReplacing()) return null
    const dataset = getDatasetId()
    const token = uid()
    const previous = await runBatch(async (writer, getMeta) => {
      const [id, saved] = await Promise.all([getMeta('datasetId'), getMeta('cloud')])
      const connection = saved as CloudMeta | null
      if (id !== dataset || !same(connectionIdentity(connection), connectionIdentity(expected))) return null
      writer.setMeta('cloud', null)
      writer.setMeta('disconnectId', token)
      return connection
    })
    if (!previous) {
      await receive({ meta: ['cloud'], remote: true })
      return null
    }
    cloud.value = null
    tell('meta', ['cloud'], true)
    return async () => {
      // A replacement or another connect/disconnect invalidates this exact undo, even before its tab message.
      if (cloud.value || isReplacing() || getDatasetId() !== dataset) return false
      const restored = await runBatch(async (writer, getMeta) => {
        const [id, saved, last] = await Promise.all([getMeta('datasetId'), getMeta('cloud'), getMeta('disconnectId')])
        if (id !== dataset || saved !== null || last !== token) return false
        writer.setMeta('cloud', previous)
        return true
      })
      if (restored) {
        cloud.value = previous
        tell('meta', ['cloud'], true)
      } else await receive({ meta: ['cloud'], remote: true })
      return restored
    }
  }

  async function syncIfCurrent(expected: CloudMeta, write: (writer: BatchWriter, latest: number, revision: string | undefined) => void) {
    let change: SyncChange | null = null
    let end = getSeq()
    const endScope = beginTouchScope(end)
    try {
      const applied = await mergeBatch(saved => cloud.value === expected && same(saved, expected), (writer, latest, revision) => {
        try {
          write(writer, latest, revision)
          return true
        } finally {
          // The pull updates memory immediately. Keep its change list until the transaction commits.
          change = getOutgoing()
          end = getSeq()
        }
      })
      return applied === true && !isReplacing() && cloud.value === expected
    } catch (e) {
      // Reload only the aborted writes. Anything the person changed since the pull wins.
      if (change) await receive(change, end)
      throw e
    } finally {
      endScope()
    }
  }

  async function patchCloud(expected: CloudMeta, patch: Partial<CloudMeta>) {
    const dataset = getDatasetId()
    const current = () => !isReplacing() && !unsaved.value && cloud.value === expected
    if (!current() || !hasStorage()) return
    const next = { ...expected, ...patch }
    const saved = await runBatch(async (writer, getMeta) => {
      const [id, previous] = await Promise.all([getMeta('datasetId'), getMeta('cloud')])
      if (id !== dataset || !current() || !same(previous, expected)) return false
      writer.setMeta('cloud', next)
      return true
    })
    // A replacement queued after this commit can still abort, leaving this metadata on disk.
    if (saved && cloud.value === expected) {
      cloud.value = next
      tell('meta', ['cloud'], true)
    }
  }

  /** Settings that follow the person, as this browser has them (the theme is the cloud store's to add) */
  function syncedSettings(): SyncedSettings {
    return Object.fromEntries(Object.entries(settings.value).filter(([k]) => !LOCAL_SETTINGS.has(k))) as SyncedSettings
  }

  /** Everything that syncs, as this browser holds it */
  function side(): Side {
    return {
      pages: Object.values(pages.value),
      records: Object.values(storedRecords.value),
      sections: Object.values(sections.value),
      entries: entries.value,
      gone: gone.value,
      settings: { at: stamps.value.settings, value: syncedSettings() },
      learned: { at: stamps.value.learned, value: learned.value },
      ...(Object.keys(shares.value).length ? { shares: shares.value } : {}),
      ...(shareS3.value ? { shareS3: shareS3.value } : {})
    }
  }

  /**
   * Changes to show in Settings. Journal lines ride along with the records they made and do not count twice.
   */
  function pendingAfter(since: number): { count: number, first: number | null } {
    if (lastStamp.value <= since) return NO_PENDING
    let count = 0
    let first: number | null = null
    const add = (at: number) => {
      if (at <= since) return
      count++
      first = first === null ? at : Math.min(first, at)
    }
    for (const x of Object.values(pages.value)) add(stampOf(x))
    for (const x of Object.values(storedRecords.value)) add(stampOf(x))
    for (const x of Object.values(sections.value)) add(stampOf(x))
    for (const kind of SYNC_KINDS) for (const at of Object.values(gone.value[kind])) add(at)
    for (const entry of Object.values(shares.value)) add(entry.updatedAt)
    if (shareS3.value) add(shareS3.value.updatedAt)
    add(stamps.value.settings)
    add(stamps.value.learned)
    return count === 0 ? NO_PENDING : { count, first }
  }

  /** Stage a pull and, on first connect, any starter removals and renamed references before it.
   * Publishing separately lets a connection wait for commit without exposing a partial merge. */
  function writeRemote(m: Merged, writer: BatchWriter, first?: First) {
    const publish: ((pageMap?: Record<Id, Page>) => void)[] = []
    function put(kind: SyncKind, values: SyncEntity[]) {
      if (!values.length) return
      writer.putMany(kind, values)
      publish.push((pageMap) => {
        for (const v of values) take(kind, v.id, clonePlain(v), pageMap)
        tell(kind, values.map(v => v.id), true)
      })
    }
    function remove(kind: SyncKind, ids: Id[]) {
      if (!ids.length) return
      writer.delete(kind, ids)
      publish.push((pageMap) => {
        for (const id of ids) take(kind, id, undefined, pageMap)
        tell(kind, ids, true)
      })
    }
    if (first) {
      // Only remapped objects have a new identity. Starter removals are not permanent deletions.
      const here = (kind: SyncKind, id: Id) => kind === 'entries' ? entries.value.find(e => e.id === id) : (kind === 'pages' ? pages.value : kind === 'records' ? storedRecords.value : sections.value)[id]
      for (const kind of SYNC_KINDS) {
        remove(kind, first.dropped[kind])
        put(kind, first.here[kind].filter(x => here(kind, x.id) !== x))
      }
    }
    for (const kind of SYNC_KINDS) {
      put(kind, m.take[kind])
      remove(kind, m.drop[kind])
    }
    const meta = new Map<string, unknown>()
    if (!same(gone.value, m.gone)) meta.set('gone', m.gone)
    const next = { ...stamps.value }
    if (m.settings) {
      const value = Object.fromEntries(Object.entries(m.settings.value).filter(([k]) => !LOCAL_SETTINGS.has(k) && k !== 'theme'))
      meta.set('settings', { ...settings.value, ...value })
      next.settings = m.settings.at
    }
    const words = m.learned ?? first?.here.learned
    if (words && !same(learned.value, words.value)) meta.set('learned', words.value)
    if (m.learned) next.learned = m.learned.at
    if (m.settings || m.learned) meta.set('stamps', next)
    if (m.shares && !same(shares.value, m.shares)) {
      meta.set('shares', m.shares)
      const nextShareState: Record<Id, ShareRuntimeState> = { ...shareState.value }
      let stateChanged = false
      for (const [pageId, entry] of Object.entries(m.shares)) {
        const prev = shares.value[pageId]?.binding
        const nextBinding = entry.binding
        if (!nextBinding || (prev && !same(prev, nextBinding))) {
          if (pageId in nextShareState) {
            delete nextShareState[pageId]
            stateChanged = true
          }
        }
      }
      if (stateChanged) meta.set('shareState', nextShareState)
    }
    if (m.shareS3 && !same(shareS3.value, m.shareS3)) meta.set('shareS3', m.shareS3)
    for (const [key, value] of meta) writer.setMeta(key, value)
    return () => {
      see(m.top)
      // The desktop composer reads inbox.id synchronously. Swap the page index once, keeping existing page objects.
      const targets = Object.values(first?.system ?? {})
      const nextPages = targets.length || m.take.pages.some(p => switchesPage(p.id, p)) ? { ...pages.value } : undefined
      for (const update of publish) update(nextPages)
      if (first && targets.length) attachOutgoingSystem(first.system, targets)
      if (nextPages) publishPages(nextPages, first?.system)
      readMeta(meta)
      if (meta.size) tell('meta', [...meta.keys()], true)
      return m.settings?.value ?? null
    }
  }

  /** Ordinary pulls update memory immediately so trash expiration sees any restorations. */
  function takeRemote(m: Merged, writer: BatchWriter) {
    return writeRemote(m, writer)()
  }

  /** A peer may have committed before its notification arrived. Compare plain data under the merge
   * lock, applying differences through the same reactive path as a tab notification. The latest
   * saved stamp includes journal lines so a 304 needs no second scan to decide whether to upload. */
  function catchUpForSync(saved: Dataset, meta: Map<string, unknown>, system?: First['system']) {
    const here = {
      pages: toRaw(pages.value),
      records: toRaw(storedRecords.value),
      sections: toRaw(sections.value),
      entries: Object.fromEntries(toRaw(entries.value).map(e => [e.id, e]))
    }
    let latest = 0
    for (const kind of SYNC_KINDS) {
      const ids = Object.keys(here[kind])
      let nextPages = kind === 'pages' && saved.pages.some(p => switchesPage(p.id, p)) ? { ...pages.value } : undefined
      let missing = ids.length
      for (const value of saved[kind]) {
        // A nonnumeric stamp in an imported copy must not turn the whole maximum into NaN.
        const at = stampOf(value)
        if (at > latest) latest = at
        if (Object.hasOwn(here[kind], value.id)) missing--
        if (!same(toRaw(here[kind][value.id]), value)) take(kind, value.id, value, nextPages)
      }
      // IndexedDB keys are unique. Only build a lookup if some original IDs were absent.
      if (missing) {
        const present = new Set(saved[kind].map(value => value.id))
        for (const id of ids) if (!present.has(id)) {
          if (kind === 'pages' && switchesPage(id)) nextPages ??= { ...pages.value }
          take(kind, id, undefined, nextPages)
        }
      }
      if (nextPages) publishPages(nextPages, system)
    }
    const localMeta = {
      settings: settings.value,
      stamps: stamps.value,
      learned: learned.value,
      gone: gone.value,
      shares: shares.value,
      shareState: shareState.value,
      shareS3: shareS3.value
    }
    for (const [key, value] of Object.entries(localMeta)) {
      if (meta.get(key) === undefined || same(meta.get(key), value)) meta.delete(key)
    }
    readMeta(meta)
    for (const kind of SYNC_KINDS) {
      for (const at of Object.values(gone.value[kind])) {
        see(at)
        latest = Math.max(latest, at)
      }
    }
    for (const entry of Object.values(shares.value)) {
      see(entry.updatedAt)
      latest = Math.max(latest, entry.updatedAt)
    }
    if (shareS3.value) {
      see(shareS3.value.updatedAt)
      latest = Math.max(latest, shareS3.value.updatedAt)
    }
    return Math.max(latest, stamps.value.settings, stamps.value.learned)
  }

  /** Capture the dataset before the network probe. A wipe changes it even if sync was already off. */
  function beginConnect() {
    const initial = getDatasetId()
    const previous = connectionIdentity(cloud.value)
    return async (connection: Omit<CloudMeta, 'synced' | 'system'>, there: Side) => {
      const accept = (saved?: CloudMeta) => same(previous, connectionIdentity(cloud.value)) && same(previous, connectionIdentity(saved))
      const result = await mergeBatch(accept, (writer, _latest, revision) => {
        const first = firstMerge({ ...side(), gone: clonePlain(gone.value) }, there)
        // Retire the bucket's duplicate starters without changing local tombstones before commit.
        for (const kind of SYNC_KINDS) {
          for (const [key, at] of Object.entries(first.retired[kind])) {
            see(at)
            first.here.gone[kind][key] = stamp()
          }
        }
        const merged = mergeSides(first.here, there)
        const upload = merged.ahead && !connection.newer
        const publish = writeRemote(merged, writer, first)
        const at = Math.max(clockNow(), merged.top)
        const next = { ...connection, system: first.system, synced: merged.ahead ? 0 : at, syncedRevision: merged.ahead ? undefined : revision }
        writer.setMeta('cloud', next)
        return { publish, next, upload, at, revision, added: first.added }
      }, { dataset: initial })
      if (!result) return null
      const theme = result.publish()?.theme
      cloud.value = result.next
      tell('meta', ['cloud'], true)
      return { theme, upload: result.upload, at: result.at, revision: result.revision, added: result.added }
    }
  }

  return {
    snapshot,
    takeBack,
    wipe,
    disconnectCloud,
    syncIfCurrent,
    patchCloud,
    side,
    pendingAfter,
    takeRemote,
    catchUpForSync,
    beginConnect
  }
}
