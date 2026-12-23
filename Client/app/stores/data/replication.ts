// Monotonic clock, touch scopes, cross-tab broadcast coalescing, system page switching,
// incoming tab reconciliation, and held-record waiting queue for useDataStore.
// Zero db/* imports: all storage/TabSync I/O flows through structural callbacks from stores/data.ts.
import { ref, type ComputedRef, type Ref } from 'vue'
import { isSystemPageKind, type Entry, type Id, type Page, type Rec, type Section, type Settings } from '~/domain/types'
import type { Learned } from '~/domain/rules'
import { noneGone, remapRecord, stampOf, SYNC_KINDS, type CloudMeta, type First, type Gone, type SyncKind } from '~/domain/bucket'
import type { ShareBindingEntry, ShareRuntimeState, ShareS3DefaultEntry } from '~/domain/sharedCrypto'
import { DEFAULT_SETTINGS } from '~/domain/factory'
import type { Dataset } from '~/domain/seed'
import { migratePage, migrateRecord } from '~/domain/migrate'
import { into, refill, same, type Stamps, type StoreReader, type SyncChange, type SyncEntity } from './helpers'

const TOUCHED_LIMIT = 1024

export interface ReplicationContext {
  pages: Ref<Record<Id, Page>>
  records: Ref<Record<Id, Rec>>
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
  holding: Ref<Id | null>
  waiting: Ref<Record<Id, Rec | null>>
  livePages: ComputedRef<Page[]>
  hasSync: () => boolean
  flushThenPost: (change: SyncChange) => void
  getReader: () => StoreReader | null
  isReplacing: () => boolean
  setDatasetId: (id: string | undefined) => void
  apply: (data: Dataset) => void
  replaceCopies: () => void
  reconcileIncoming: (kind: SyncKind, id: Id, value: SyncEntity | undefined) => boolean
  refreshRecovery: () => void
  hasEdit: (key: string) => boolean
  forget: (key: string) => void
}

export function createReplication(ctx: ReplicationContext) {
  const {
    pages, records, sections, entries, settings, learned, cloud, gone, stamps, shares, shareState, shareS3,
    holding, waiting, livePages, hasSync, flushThenPost, getReader, isReplacing,
    setDatasetId, apply, replaceCopies, reconcileIncoming, refreshRecovery, hasEdit, forget
  } = ctx

  // ---------- the clock sync compares ----------
  // Every change is stamped with the wall clock, never below a stamp seen before (here or in the bucket): a change
  // made here after a round trip is always later than what that round trip brought, whatever the other device's clock

  let clock = 0
  const lastStamp = ref(0)

  function stamp(): number {
    clock = Math.max(Date.now(), clock + 1)
    lastStamp.value = clock
    return clock
  }

  /** A stamp seen elsewhere (another tab, the bucket) */
  function see(at: number | undefined) {
    if (at && at > clock) {
      clock = at
      lastStamp.value = clock
    }
  }

  /** The latest stamp given here: a round trip marks what it sends with it */
  const clockNow = () => clock

  // ---------- other tabs & touch scopes ----------
  // Every write is announced once it is in IndexedDB; another tab reads the items back and puts them in place,
  // without writing them again. Last write wins per item, as within one tab.

  let outgoing: SyncChange | null = null
  let outgoingSeen: Partial<Record<SyncKind | 'meta', Set<Id>>> | null = null
  /** Counts this tab's writes; a read for another tab that started before a write here yields to it */
  let seq = 0
  const touched = new Map<string, number>()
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

  function touchMany(kind: SyncKind, ids: Id[]) {
    const next = ++seq
    for (const id of ids) touch(`${kind}:${id}`, next)
    return next
  }

  /** Who wants to know of the person's changes in this tab (sync runs 2 s after one) */
  const listeners = new Set<() => void>()
  function onChange(fn: () => void) {
    listeners.add(fn)
    return () => listeners.delete(fn)
  }
  const changed = () => listeners.forEach(fn => fn())

  function tell(kind: SyncKind | 'meta', ids: Id[], remote = false) {
    seq++
    for (const id of ids) touch(`${kind}:${id}`, seq)
    if (!hasSync()) return
    if (!outgoing) {
      const change: SyncChange = outgoing = remote ? { remote: true } : {}
      outgoingSeen = {}
      // One message per task, sent when the writes made in it are stored
      queueMicrotask(() => {
        outgoing = null
        outgoingSeen = null
        flushThenPost(change)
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

  // ---------- system page switching ----------

  // Keep the exact destination while open system pages replace their route.
  let switched: Partial<Record<'inbox' | 'today', { from: Id, to: Id }>> = {}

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

  // ---------- incoming tab sync & held-record waiting queue ----------

  let reloadSeq = 0

  async function receive(change: SyncChange, start = seq) {
    const reader = getReader()
    if (!reader) return
    if (change.all) {
      if (isReplacing()) return
      const ticket = ++reloadSeq
      const loaded = await reader.load()
      if (isReplacing() || ticket !== reloadSeq || getReader() !== reader) return
      apply(loaded)
      readMeta(loaded.meta, true)
      replaceCopies()
      waiting.value = {}
      if (!change.remote) changed()
      return
    }
    const endScope = beginTouchScope(start)
    try {
      const mine = (kind: SyncKind | 'meta', id: Id) => (touched.get(`${kind}:${id}`) ?? 0) > start
      let applied = false
      for (const kind of SYNC_KINDS) {
        const ids = change[kind]
        if (!ids?.length) continue
        // An unfamiliar Inbox can be independent or one half of a switch. Check the
        // old ID in the same read, without applying changes outside the notification.
        const readIds = kind === 'pages' && (ids.some(id => !pages.value[id]) || change.meta?.includes('cloud'))
          ? [...ids, ...livePages.value.filter(p => isSystemPageKind(p.kind) && !ids.includes(p.id)).map(p => p.id)]
          : ids
        const values = await reader.getMany(kind, readIds)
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
        const values = await reader.getMeta(keys)
        readMeta(new Map(keys.flatMap((k, i) => mine('meta', k) ? [] : [[k, values[i]] as const])))
        applied = true
      }
      refreshRecovery()
      // Non-leader tab edits wake the leader tab's cloud sync without re-triggering on S3 pulls
      if (applied && !change.remote) changed()
    } finally {
      endScope()
    }
  }

  function take(kind: SyncKind, id: Id, value: SyncEntity | undefined, pageMap = pages.value) {
    if (value) see(stampOf(value))
    if (reconcileIncoming(kind, id, value)) return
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
    if (all) setDatasetId(meta.get('datasetId') as string | undefined)
    if (all || meta.has('settings')) settings.value = { ...DEFAULT_SETTINGS, ...(meta.get('settings') as Partial<Settings> | undefined) }
    if (all || meta.has('learned')) learned.value = (meta.get('learned') as Learned | undefined) ?? {}
    if (all || meta.has('cloud')) cloud.value = (meta.get('cloud') as CloudMeta | undefined) ?? null
    if (all || meta.has('gone')) {
      gone.value = { ...noneGone(), ...(meta.get('gone') as Gone | undefined) }
      for (const kind of SYNC_KINDS) for (const at of Object.values(gone.value[kind])) see(at)
    }
    if (all || meta.has('stamps')) stamps.value = { settings: 0, learned: 0, ...(meta.get('stamps') as Stamps | undefined) }
    if (all || meta.has('shares')) {
      shares.value = (meta.get('shares') as Record<Id, ShareBindingEntry> | undefined) ?? {}
      for (const entry of Object.values(shares.value)) see(entry.updatedAt)
    }
    if (all || meta.has('shareState')) {
      shareState.value = (meta.get('shareState') as Record<Id, ShareRuntimeState> | undefined) ?? {}
    }
    if (all || meta.has('shareS3')) {
      shareS3.value = (meta.get('shareS3') as ShareS3DefaultEntry | undefined) ?? null
      see(shareS3.value?.updatedAt)
    }
    see(Math.max(stamps.value.settings, stamps.value.learned))
  }

  /** The record page holds its record while it is open; letting go takes in what waited */
  function hold(id: Id | null) {
    const was = holding.value
    holding.value = id
    if (was && was !== id && !hasEdit(`records:${was}`)) takeWaiting(was)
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
    forget(`records:${id}`)
    into(records.value, id, rec ?? undefined)
  }

  return {
    stamp,
    see,
    clockNow,
    lastStamp,
    getSeq: () => seq,
    getTouched: (key: string) => touched.get(key) ?? 0,
    getOutgoing: () => outgoing,
    beginTouchScope,
    bumpTouch,
    touchMany,
    onChange,
    changed,
    tell,
    attachOutgoingSystem,
    getSwitchedInbox: () => switched.inbox?.to,
    hasSwitched: () => Object.keys(switched).length > 0,
    resetSwitched: () => {
      switched = {}
    },
    routePage,
    switchesPage,
    publishPages,
    bumpReloadSeq: () => {
      reloadSeq++
    },
    receive,
    take,
    readMeta,
    hold,
    release,
    takeWaiting
  }
}
