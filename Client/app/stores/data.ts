// Everything the user has, in memory, written through to IndexedDB on every change.
// This file owns the single IndexedDB/TabSync/RecoveryCopies boundary, dataset ingress & migrations,
// write-failure handling, and wires focused DB-free submodules under ./data/*.
import { defineStore } from 'pinia'
import { computed, ref, shallowRef } from 'vue'
import type { Entry, Id, Page, Rec, Section, Settings } from '~/domain/types'
import type { Learned } from '~/domain/rules'
import { plain, Storage, type Kind, type SyncWriter, type Touched } from '~/db/idb'
import { TabSync } from '~/db/sync'
import { RecoveryCopies, hasDestination, matchesBase } from '~/db/recovery'
import type { Snapshot } from '~/domain/export'
import { receipt, type Added, type ImportData } from '~/domain/importUndo'
import { noneGone, stampOf, SYNC_KINDS, type CloudMeta, type Gone } from '~/domain/bucket'
import type { ShareBindingEntry, ShareRuntimeState, ShareS3DefaultEntry } from '~/domain/sharedCrypto'
import { DEFAULT_SETTINGS } from '~/domain/factory'
import { demo, firstRun, type Dataset } from '~/domain/seed'
import { MIGRATION_VERSION, migrateDataset, migratePage, migrateRecord } from '~/domain/migrate'
import { uid } from '~/domain/ids'
import {
  madeOnDesk, quickStartFolds, same,
  type EntityMap, type ReadAll, type RunBatch, type Staged, type Stamps, type StoreReader, type UndoMarks
} from './data/helpers'
import { createViewSelectors } from './data/views'
import { createReplication } from './data/replication'
import { createRecoveryActions } from './data/recovery'
import { createWriteActions } from './data/write'
import { createSettingsActions } from './data/settings'
import { createEntityActions } from './data/entities'
import { createMoveActions } from './data/move'
import { createLifecycleActions } from './data/lifecycle'
import { createSyncActions } from './data/sync'
import { createPropertyActions } from './data/properties'
import { createPlacementActions } from './data/placement'
import { createTemplateActions } from './data/templates'
import { createShareDataActions } from './data/shares'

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
  /** Shared-page room bindings synced across the person's own devices (never in manual JSON exports) */
  const shares = ref<Record<Id, ShareBindingEntry>>({})
  /** Local-only sync cursor & error state per shared page (never exported or synced) */
  const shareState = ref<Record<Id, ShareRuntimeState>>({})
  /** Default dedicated shared S3 bucket config synced across the person's own devices (never in manual JSON exports) */
  const shareS3 = ref<ShareS3DefaultEntry | null>(null)
  const defaultShareS3 = computed(() => shareS3.value?.config ?? null)
  let copies: RecoveryCopies
  let sync: TabSync | null = null
  let replacing = false

  const hasStorage = () => !!storage.value
  const getDatasetId = () => datasetId
  const isReplacing = () => replacing
  const runBatch: RunBatch = (write, current, what, settled) => storage.value!.batch(
    (writer, readMeta, readAll) => write(writer, readMeta, readAll as ReadAll),
    current, what, settled
  )
  const flush = () => storage.value?.flush() ?? Promise.resolve()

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
      start = replicationMod.getSeq()
      await storage.value?.flush()
    } while (start !== replicationMod.getSeq())
    return !unsaved.value && !storageError.value
  }

  // ---------- dataset ingress & migrations ----------

  function apply(data: Dataset) {
    replicationMod.resetSwitched()
    recoveryMod.reset()
    lifecycleMod.reset()
    // A replacement in either tab can be uploaded before the next startup.
    for (const kind of SYNC_KINDS) for (const x of data[kind]) see(stampOf(x))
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
      void settingsMod.readPersisted()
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

  /** Everything is replaced; sync's own meta (its key, tombstones, stamps, shares, shareS3) only when `kept` hands it on */
  async function replaceAll(
    data: Dataset,
    keep: Partial<Settings> = {},
    words: Learned = {},
    kept: Partial<{ cloud: CloudMeta, gone: Gone, stamps: Stamps, shares: Record<Id, ShareBindingEntry>, shareS3: ShareS3DefaultEntry }> | null = null
  ) {
    if (!storage.value || storageError.value) throw new Error('Storage unavailable')
    const safePages = data.pages.map(p => (p.kind === 'inbox' || p.kind === 'today') && p.deletedAt
      ? { ...p, deletedAt: null, ...(kept?.cloud ? { updatedAt: stamp() } : {}) }
      : p)
    if (!safePages.some(p => p.kind === 'inbox') || !safePages.some(p => p.kind === 'today')) {
      const fallback = firstRun(Date.now(), madeOnDesk()).pages
      for (const kind of ['inbox', 'today'] as const) {
        if (!safePages.some(p => p.kind === kind)) {
          const base = fallback.find(p => p.kind === kind)
          if (base) safePages.push(kept?.cloud ? { ...base, updatedAt: stamp() } : base)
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
    if (kept) for (const [k, v] of Object.entries(kept)) if (v !== undefined) meta.set(k, v)
    replicationMod.bumpReloadSeq()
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
    let kept: Partial<{ cloud: CloudMeta, gone: Gone, stamps: Stamps, shares: Record<Id, ShareBindingEntry>, shareS3: ShareS3DefaultEntry }> | null = null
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
      const nextShares: Record<Id, ShareBindingEntry> = plain(shares.value)
      const shareAt = stamp()
      for (const [pageId, entry] of Object.entries(nextShares)) {
        if (entry.binding) {
          nextShares[pageId] = { binding: null, updatedAt: shareAt }
        }
      }
      kept = {
        cloud: plain(cloud.value),
        gone: g,
        stamps: { settings: stamp(), learned: stamp() },
        ...(Object.keys(nextShares).length ? { shares: nextShares } : {}),
        ...(shareS3.value ? { shareS3: plain(shareS3.value) } : {})
      }
    } else if (shareS3.value) {
      kept = { shareS3: plain(shareS3.value) }
    }
    const migrated = migrateDataset(copy, copy.schemaVersion ?? 0).data
    await replaceAll(migrated, { ...copy.settings, provider, apiKey, baseUrl, modelId, keyState, ...settingsMod.keeping() }, copy.learned, kept)
    if (kept?.cloud) changed()
  }

  /** Read the merge base under the write lock: a peer may have committed before its notification arrives. */
  async function datasetBatch<T>(
    expected: string | undefined,
    applyBatch: (here: ImportData, batch: Staged) => { result: T, learned: Learned },
    opts: { readMarks?: boolean } = {}
  ) {
    if (!storage.value || storageError.value) throw new Error('Storage unavailable')
    const start = replicationMod.getSeq()
    const current = () => !replacing && datasetId === expected && replicationMod.getSeq() === start
    const publish: (() => void)[] = []
    const result = await storage.value.batch(async (writer, getMeta, getAll) => {
      const [id, allPages, allRecords, allSections, words, deleted, times, savedShares, savedShareState, marks] = await Promise.all([
        getMeta('datasetId'), getAll('pages'), getAll('records'), getAll('sections'),
        getMeta('learned'), getMeta('gone'), getMeta('stamps'), getMeta('shares'), getMeta('shareState'),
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
      const changes = applyBatch(here, {
        writer,
        gone: saved,
        meta,
        publish,
        marks: (marks as UndoMarks | undefined) ?? {},
        shares: (savedShares as Record<Id, ShareBindingEntry> | undefined) ?? {},
        shareState: (savedShareState as Record<Id, ShareRuntimeState> | undefined) ?? {}
      })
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
    const { mergeSnapshot, StockImportConflict } = await import('~/domain/export')
    const normalized: Snapshot = { ...s, ...migrateDataset(s, s.schemaVersion ?? 0).data }
    const result = await datasetBatch<Added | InstanceType<typeof StockImportConflict>>(datasetId, (here, batch) => {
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
    const start = replicationMod.getSeq()
    const current = () => replicationMod.getSeq() === start && !replacing && !unsaved.value && datasetId === initial
    if (!current()) return null
    // Only first connect remaps the Inbox and waits for commit to publish its changes.
    const beforeCommit = connecting ? current : undefined
    return storage.value.batch(async (writer, getMeta, getAll) => {
      const [connection, id, version, allPages, allRecords, allSections, allEntries, meta] = await Promise.all([
        getMeta('cloud'), getMeta('datasetId'), getMeta('schemaVersion'),
        getAll('pages'), getAll('records'), getAll('sections'), getAll('entries'),
        Promise.all(['settings', 'learned', 'gone', 'stamps', 'shares', 'shareState', 'shareS3'].map(async key => [key, await getMeta(key)] as const))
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

  // ---------- submodules (acyclic DAG wiring) ----------

  function isReadonlyPage(id: Id): boolean {
    const b = shares.value[id]?.binding
    if (!b) return false
    if (b.role === 'viewer') return true
    if (b.kind === 'relay' && !b.writeToken) return true
    const state = shareState.value[id]
    return Boolean(state?.newer || state?.paused)
  }

  const {
    livePages, pageTemplates, liveRecords, byParent, recordsOf, subitemsOf, hasSubitems, pageHasSubitems,
    descendants, recordScope, nameOf, relatedOf, linksOf, mentioned, inbox,
    sectionList, recentlyMade, homePages, favorites, trash, recent, placeOf
  } = createViewSelectors({
    pages, records, sections, entries,
    getSwitchedInbox: () => replicationMod.getSwitchedInbox(),
    isReadonlyPage
  })

  const replicationMod = createReplication({
    pages, records, sections, entries, settings, learned, cloud, gone, stamps, shares, shareState, shareS3,
    holding, waiting, livePages,
    hasSync: () => !!sync,
    flushThenPost: (change) => {
      void storage.value?.flush().then(() => sync?.post(change))
    },
    getReader: () => storage.value as unknown as StoreReader | null,
    isReplacing,
    setDatasetId: (id) => {
      datasetId = id
    },
    apply,
    replaceCopies: () => {
      copies = copies.replace(datasetId)
    },
    reconcileIncoming: (kind, id, value) => recoveryMod.reconcileIncoming(kind, id, value),
    refreshRecovery: () => recoveryMod.refreshRecovery(),
    hasEdit: key => recoveryMod.hasEdit(key),
    forget: key => recoveryMod.forget(key)
  })
  const {
    lastStamp, stamp, see, clockNow, getSeq, getTouched, getOutgoing, beginTouchScope, bumpTouch, touchMany,
    onChange, changed, tell, attachOutgoingSystem, routePage, switchesPage, publishPages,
    receive, take, readMeta, hold, release, takeWaiting
  } = replicationMod

  const recoveryMod = createRecoveryActions({
    pages, records, sections, storedRecords, holding, waiting, cloud, gone,
    hasStorage, getDatasetId, isReplacing, getSeq, getTouched, bumpTouch, beginTouchScope,
    getCopies: () => copies,
    matchesBase,
    hasDestination,
    getMany: <K extends 'pages' | 'records'>(kind: K, ids: Id[]) => storage.value!.getMany(kind, ids) as Promise<(EntityMap[K] | undefined)[]>,
    runBatch, routePage,
    saveMany: (kind, values, mode) => writeMod.saveMany(kind, values, mode),
    take, takeWaiting, tell, see, stamp, changed, receive
  })
  const {
    unsaved, unsavedEdit, hasUnsavedRecords, editConflict, retryEdits,
    discardConflictedEdits, noBackup, recovery, restoreRecovery, discardRecovery, restoredImport
  } = recoveryMod

  const writeMod = createWriteActions({
    pages, records, holding, waiting, gone, hasStorage,
    getWriter: () => storage.value,
    putMany: (kind, values, settled) => {
      void storage.value?.putMany(kind, values, settled)
    },
    runBatch,
    postSync: change => sync?.post(change),
    getDatasetId, stamp, getTouched, bumpTouch, touchMany, tell, take, changed,
    interceptPendingEdits: recoveryMod.interceptPendingEdits,
    hasEdit: recoveryMod.hasEdit,
    getEdit: recoveryMod.getEdit,
    remember: recoveryMod.remember,
    forget: recoveryMod.forget,
    writeInline: recoveryMod.writeInline,
    trackCreate: recoveryMod.trackCreate,
    isCreating: recoveryMod.isCreating,
    committedSwitch: recoveryMod.committedSwitch
  })
  const { save, saveMany, savePageWithRecords, drop, saveMeta } = writeMod

  const shareDataMod = createShareDataActions({
    pages, records, livePages, gone, shares, shareState, shareS3,
    hasStorage, getDatasetId, isReplacing, getSeq, getTouched, beginTouchScope, runBatch,
    savePageWithRecords, saveMeta, take, tell, stamp, see, changed
  })
  const {
    shareOf, shareStateOf, setShareS3Default, pageByRoom, setPageShare, patchShareState, clearPurgedShares,
    importSharedPage, applySharedMerge
  } = shareDataMod

  function destinationName(page: Page | undefined) {
    const title = page?.title || 'Без названия'
    return page && shareOf(page.id) ? `Общая · ${title}` : title
  }

  const settingsMod = createSettingsActions({
    settings, learned, stamps, persisted, hasStorage,
    trySetMeta: (key, value) => storage.value!.trySetMeta(key, value),
    getDatasetId, isReplacing, getSeq, getTouched, beginTouchScope, saveMeta, tell, stamp, changed
  })
  const { persist, toggleFolded, setSettings, markCopied, touchSettings, saveLearned, keeping } = settingsMod

  const {
    makePage, createPage, updatePage, removePage, restorePage, visitPage, toggleFavorite,
    addRecord, addGeneratedRows, updateRecord, updateRecords, teachDepartment, follow, setBody, toggleLink,
    createSection, moveSection, updateSection, removeSection, addEntry, updateEntry
  } = createEntityActions({
    pages, records, sections, entries, settings, livePages, sectionList, favorites,
    recordsOf, subitemsOf, descendants, mentioned, nameOf, routePage,
    shareIdPrefix: id => shareOf(id)?.idPrefix,
    isReadonlyPage,
    hasSwitched: replicationMod.hasSwitched,
    hasStorage,
    hasPageEdit: id => recoveryMod.hasEdit(`pages:${id}`),
    systemPagesOf: recoveryMod.systemPagesOf,
    save, saveMany, drop, setSettings, persist,
    updateTemplate: (id, patch) => updateTemplate(id, patch)
  })

  const {
    prepareRecordChange, refreshSelection, editable, undoFields, prepareMove, teach
  } = createMoveActions({
    pages, records, entries, learned, holding, waiting, livePages, unsaved,
    hasEdit: recoveryMod.hasEdit,
    hasCreating: recoveryMod.hasCreating,
    hasStorage, getDatasetId, isReplacing, getSeq, getTouched, beginTouchScope, flush, runBatch,
    descendants, makePage, updatePage, updateRecord, updateEntry, save, saveMany, drop,
    purgePages: ids => lifecycleMod.purgePages(ids),
    take, readMeta, tell, see, stamp, changed, saveLearned, isReadonlyPage, isShared: id => Boolean(shareOf(id))
  })

  const lifecycleMod = createLifecycleActions({
    pages, records, storedRecords, waiting, inbox, recordsOf, descendants,
    hasStorage, getDatasetId, updateRecord, updateRecords, editable, undoFields,
    prepareRecordChange, drop, onPurgePages: clearPurgedShares, take, datasetBatch, isReadonlyPage
  })
  const {
    leaving, bulkSetDue, bulkToggleDone, toggleDone, removeRecords, restoreRecords,
    clearDone, clearDoneIds, purgeRecords, purgePages, preparePurge, purgeOld
  } = lifecycleMod

  const syncMod = createSyncActions({
    pages, records, storedRecords, sections, entries, settings, learned, cloud, gone, stamps, shares, shareState, shareS3, lastStamp, unsaved,
    hasStorage, getDatasetId, isReplacing, getSeq, clockNow, getOutgoing, attachOutgoingSystem,
    beginTouchScope, runBatch, keeping, replaceAll, datasetBatch, mergeBatch,
    switchesPage, publishPages, saveMany, drop, saveMeta, take, readMeta, tell, see, stamp, receive
  })
  const {
    snapshot, takeBack, wipe, setCloud, syncIfCurrent, patchCloud, side, pendingAfter, takeRemote, beginConnect
  } = syncMod

  const {
    propUsage, addProp, updateProp, setPropDisplay, moveProp, addPropOption, setPageHasDone, updateView, removeOption, retypeProp, removeProp
  } = createPropertyActions({
    pages, records, liveRecords, updatePage, editable, refreshSelection, isReadonlyPage,
    prepareRecordChange: (ids, change, scope) => prepareRecordChange(ids, change, scope)
  })

  const {
    placeHomePage, canPlaceSubtree, placeSubtree, placeTreeRecord, placeRecord
  } = createPlacementActions({
    pages, records, sections, byParent, homePages, recordsOf, subitemsOf,
    updateView, updateRecord, updateRecords, saveMany, teachDepartment, isReadonlyPage
  })

  const {
    applyQuickStart, savePageAsTemplate, updatePageTemplate, removePageTemplate, createFromPageTemplate,
    templateOf, makeTemplate, createTemplate, updateTemplate, removeTemplate, fillFromTemplate, createFromRecordTemplate
  } = createTemplateActions({
    pages, records, settings, livePages, recordsOf, subitemsOf, makePage,
    savePage: (page, mode) => save('pages', page, mode),
    savePageWithRecords, updatePage, updateRecord, addRecord, addGeneratedRows, setSettings, follow,
    setBody: (owner, doc) => setBody(owner, doc),
    isReadonlyPage
  })

  return {
    pages, records, storedRecords, sections, entries, settings, learned, gone, shares, shareState, shareS3, defaultShareS3, ready, storageError, writeFailed, persisted, waiting,
    unsaved, unsavedEdit, hasUnsavedRecords, editConflict, retryEdits, discardConflictedEdits, canReload,
    noBackup, recovery, restoreRecovery, discardRecovery,
    livePages, pageTemplates, liveRecords, inbox, routePage, sectionList, recentlyMade, homePages, favorites, trash, recent,
    recordsOf, subitemsOf, hasSubitems, pageHasSubitems, recordScope, linksOf, relatedOf, mentioned, nameOf, placeOf, setBody,
    init, setSettings, markCopied, toggleFolded, clearWriteFailed, persist, hold, release, takeWaiting, teachDepartment,
    createPage, applyQuickStart, savePageAsTemplate, updatePageTemplate, removePageTemplate, createFromPageTemplate, updatePage, updateView, setPageHasDone, placeHomePage, removePage, restorePage, visitPage, toggleFavorite,
    propUsage, addProp, updateProp, setPropDisplay, moveProp, addPropOption, removeOption, retypeProp, removeProp,
    addRecord, addGeneratedRows, updateRecord, toggleLink, toggleDone, leaving, bulkToggleDone, bulkSetDue, prepareMove, teach, placeRecord, canPlaceSubtree, placeSubtree, placeTreeRecord, removeRecords, restoreRecords, clearDone, clearDoneIds, purgeRecords, purgePages, preparePurge,
    templateOf, makeTemplate, createTemplate, updateTemplate, removeTemplate, fillFromTemplate, createFromRecordTemplate,
    createSection, updateSection, moveSection, removeSection,
    addEntry, updateEntry,
    snapshot, importSnapshot, addSnapshot, takeBack, restoredImport, wipe,
    cloud, setCloud, patchCloud, syncIfCurrent, side, pendingAfter, clockNow, takeRemote, beginConnect, onChange, touchSettings, purgeOld,
    isReadonlyPage, destinationName, shareOf, shareStateOf, setShareS3Default, pageByRoom, setPageShare, patchShareState, importSharedPage, applySharedMerge,
    flush
  }
})
