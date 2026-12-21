// Everything the user has, in memory, written through to IndexedDB on every change
import { defineStore } from 'pinia'
import { computed, ref, shallowReactive, shallowRef, toRaw } from 'vue'
import { isSystemPageKind, type BodyDoc, type Due, type Entry, type Id, type Page, type Rec, type Section, type Settings, type StockConfig } from '~/domain/types'
import type { Learned } from '~/domain/rules'
import type { Hit } from '~/domain/search'
import { bodyOf, isEmptyDoc, mentionIds, mentionReason, remapMentions, unmention, type BodyOwner } from '~/domain/body'
import { nextRepeatDate } from '~/domain/dates'
import { KINDS, plain, Storage, type Kind, type SyncWriter, type Touched } from '~/db/idb'
import { TabSync, type Change } from '~/db/sync'
import { RecoveryCopies, hasDestination, matchesBase, type Recovery } from '~/db/recovery'
import { mergeSnapshot, StockImportConflict, type Snapshot } from '~/domain/export'
import { neededSchema, pageEdit, receipt, undoImport, type Added, type ImportData, type Retained } from '~/domain/importUndo'
import { firstMerge, mergeSides, noneGone, remapRecord, stampOf, SYNC_KINDS, type CloudMeta, type First, type Gone, type Merged, type Side, type SyncedSettings } from '~/domain/bucket'
import { DEFAULT_SETTINGS, newPage, newRecord, newSection } from '~/domain/factory'
import { demo, firstRun, recentPages, type Dataset } from '~/domain/seed'
import { learnWord } from '~/domain/rules'
import { planMove } from '~/domain/move'
import { addLeaving, doneIn, leavingWithStock, topOrder, withoutLeaving, type Leaving } from '~/domain/views'
import { purchaseStock } from '~/domain/stock'
import { MIGRATION_VERSION, migrateDataset, migratePage, migrateRecord } from '~/domain/migrate'
import { uid } from '~/domain/ids'
import { retitle } from '~/domain/mention'
import { homeOrder } from '~/domain/homeOrder'
import { choosable } from '~/domain/picker'
import { departmentProp, departmentStem } from '~/domain/departmentMemory'
import { allChildren, descendantsOf, into, LOCAL_SETTINGS, madeOnDesk, purchaseFields, quickStartFolds, refill, same, tick, undoPurchase, type Purchase, type Tick } from './data/helpers'
import { createPropertyActions } from './data/properties'
import { createPlacementActions } from './data/placement'
import { createTemplateActions } from './data/templates'

const TRASH_DAYS = 30

/** A picker destination, or the checked Inbox roots and their individual pages. */
export type MovePlan = { page: Page, create: boolean, byTitle?: boolean } | Map<Id, Id>

/** A write the browser refused; see `writeFailed` */
export interface WriteFailure {
  at: number
  /** 'quota': the browser is out of space (QuotaExceededError); 'error': any other refused write */
  reason: 'quota' | 'error'
  /** What the refused writes were about, gathered until `clearWriteFailed()` */
  kinds: (Kind | 'meta')[]
  ids: Id[]
}

/** A row of «Связано» and why it is there: see `relatedOf` */
export interface Related {
  hit: Hit
  why: 'text' | 'quote' | 'hand'
  /** `quote`: the sentence of the other body that mentions this record */
  quote?: string
}

/** When settings and learned words last changed here (sync compares them as one thing each) */
interface Stamps {
  settings: number
  learned: number
}

/** How long a ticked row stays in its list before it leaves (Josh 28 Oct, 12) */
export const LEAVE_MS = 1500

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

  // ---------- reading ----------

  const livePages = computed(() => Object.values(pages.value).filter(p => !p.deletedAt && p.kind !== 'template').sort((a, b) => a.order - b.order))
  const pageTemplates = computed(() => Object.values(pages.value).filter(p => !p.deletedAt && p.kind === 'template').sort((a, b) => b.createdAt - a.createdAt))
  const liveIds = computed(() => new Set(livePages.value.map(p => p.id)))
  /** Live records whose page is live too */
  const liveRecords = computed(() => Object.values(records.value).filter(r => !r.deletedAt && liveIds.value.has(r.pageId)))

  const byPage = computed(() => {
    const map = new Map<Id, Rec[]>()
    for (const r of liveRecords.value) {
      if (r.parentId) continue
      const list = map.get(r.pageId) ?? []
      list.push(r)
      map.set(r.pageId, list)
    }
    return map
  })

  const byParent = computed(() => {
    const map = new Map<Id, Rec[]>()
    for (const r of liveRecords.value) {
      if (!r.parentId) continue
      const list = map.get(r.parentId) ?? []
      list.push(r)
      map.set(r.parentId, list)
    }
    for (const list of map.values()) list.sort((a, b) => a.order - b.order)
    return map
  })

  const recordsOf = (pageId: Id) => byPage.value.get(pageId) ?? []
  const subitemsOf = (recId: Id) => byParent.value.get(recId) ?? []

  /** Who links to a thing, by the thing: hand links (`links`) and mentions in a body (`mentions`, of records and pages) */
  const incoming = computed(() => {
    const hand = new Map<Id, Rec[]>()
    const text = new Map<Id, Hit[]>()
    const add = <T>(map: Map<Id, T[]>, id: Id, x: T) => {
      const list = map.get(id) ?? []
      list.push(x)
      map.set(id, list)
    }
    for (const r of liveRecords.value) {
      for (const id of r.links ?? []) add(hand, id, r)
      for (const id of r.mentions ?? []) add(text, id, { kind: 'record', rec: r })
    }
    for (const p of livePages.value) for (const id of p.mentions ?? []) add(text, id, { kind: 'page', page: p })
    return { hand, text }
  })

  /** The live name of what a mention points at (the name it had when it was made, once that is gone for good) */
  function nameOf(id: Id, label?: string): string {
    const rec = records.value[id]
    if (rec) return rec.text
    const page = pages.value[id]
    if (page) return page.title || 'Без названия'
    return label ?? ''
  }

  function hitOf(id: Id): Hit | null {
    const rec = records.value[id]
    const page = pages.value[id]
    if (rec && !rec.deletedAt && liveIds.value.has(rec.pageId)) return { kind: 'record', rec }
    if (page && !page.deletedAt && page.kind !== 'template') return { kind: 'page', page }
    return null
  }

  const idOfHit = (h: Hit) => h.kind === 'page' ? h.page.id : h.rec.id

  /**
   * «Связано» of a record and why each row is there (v23): `text` its own body mentions the thing («Покупки · в тексте»),
   * `quote` the thing's body mentions this record (the sentence around the mention), `hand` a link made in «Связать».
   * What it mentions and links to first, then what mentions it and links to it; live things only, each once, a mention
   * winning over a hand link to the same thing
   */
  function relatedOf(recId: Id): Related[] {
    const rec = records.value[recId]
    const page = rec ? undefined : pages.value[recId]
    const out: Related[] = []
    const seen = new Set<Id>([recId])
    const fromText = incoming.value.text.get(recId) ?? []
    const quote = (h: Hit) => mentionReason(bodyOf(h.kind === 'page' ? h.page : h.rec), recId, nameOf)
    const push = (hit: Hit | null | undefined, why: Related['why']) => {
      if (!hit || seen.has(idOfHit(hit))) return
      seen.add(idOfHit(hit))
      out.push(why === 'quote' ? { hit, why, quote: quote(hit) } : { hit, why })
    }
    // Its own links first (a mention of the same thing gives the row its reason), then its own mentions, then the others'
    for (const id of rec?.links ?? []) {
      const back = fromText.find(h => idOfHit(h) === id)
      if (rec?.mentions?.includes(id)) push(hitOf(id), 'text')
      else push(back ?? hitOf(id), back ? 'quote' : 'hand')
    }
    for (const id of rec?.mentions ?? page?.mentions ?? []) push(hitOf(id), 'text')
    for (const h of fromText) push(h, 'quote')
    for (const r of incoming.value.hand.get(recId) ?? []) push({ kind: 'record', rec: r }, 'hand')
    return out
  }

  /** «Связано» of a record: what it mentions or links to, then what mentions it or links to it */
  function linksOf(recId: Id): Hit[] {
    return relatedOf(recId).map(x => x.hit)
  }

  /** Whether `a` and `b` are linked by a mention in either body (as against only by hand) */
  function mentioned(a: Id, b: Id): boolean {
    const holds = (x: Id, y: Id) => (records.value[x]?.mentions ?? pages.value[x]?.mentions ?? []).includes(y)
    return holds(a, b) || holds(b, a)
  }

  // Keep the exact destination while open system pages replace their route.
  let switched: Partial<Record<'inbox' | 'today', { from: Id, to: Id }>> = {}
  const inbox = computed(() => {
    const target = switched.inbox && pages.value[switched.inbox.to]
    return target && !target.deletedAt ? target : livePages.value.find(p => p.kind === 'inbox')!
  })
  const sectionList = computed(() => Object.values(sections.value).sort((a, b) => a.order - b.order))
  /** «Мои страницы»: pages without a section and outside Избранное, newest first by creation (a list you aim at must not reorder) */
  const recentlyMade = computed(() => livePages.value
    .filter(p => p.kind === 'page' && (!p.sectionId || !sections.value[p.sectionId]) && p.favorite === null)
    .sort((a, b) => b.createdAt - a.createdAt))

  /** The legacy order is the baseline until a person drags; favourites stay in their section's order. */
  function homePages(sectionId: Id | null): Page[] {
    const list = livePages.value.filter(p => sectionId === null
      ? p.kind === 'page' && (!p.sectionId || !sections.value[p.sectionId])
      : p.sectionId === sectionId)
    if (sectionId === null) list.sort((a, b) => b.createdAt - a.createdAt)
    return homeOrder(list, sectionId)
  }

  /** Избранное: pages and records with a position. Сегодня is not one: it sits at the top with Входящие (main flow, item 1) */
  const favorites = computed(() => [
    ...livePages.value.filter(p => p.favorite !== null && p.kind !== 'today').map(page => ({ kind: 'page' as const, page, at: page.favorite! })),
    ...liveRecords.value.filter(r => r.favorite !== null).map(rec => ({ kind: 'record' as const, rec, at: rec.favorite! }))
  ].sort((a, b) => a.at - b.at))

  const trash = computed(() => [
    ...Object.values(pages.value).filter(p => p.deletedAt && p.kind !== 'template').map(page => ({ kind: 'page' as const, page, at: page.deletedAt! })),
    ...Object.values(records.value).filter(r => r.deletedAt && (!r.parentId || records.value[r.parentId]?.deletedAt !== r.deletedAt) && liveIds.value.has(r.pageId)).map(rec => ({ kind: 'record' as const, rec, at: rec.deletedAt! }))
  ].sort((a, b) => b.at - a.at))

  const recent = computed(() => recentPages(entries.value))

  /** Where a record lives, for «в Задачи»: its page, or the record it is a subitem of */
  function placeOf(rec: Rec): { title: string, page: Page | undefined, parent: Rec | undefined } {
    const parent = rec.parentId ? records.value[rec.parentId] : undefined
    const page = pages.value[rec.pageId]
    return { title: parent?.text ?? page?.title ?? '', page, parent }
  }

  // ---------- writing ----------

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

  // A failed edit keeps its last committed stamp for a conditional retry. The actual text stays in the editor's
  // object, also used for JSON export. Subsequent failed edits keep the original base.
  // An inline addition has no committed stamp. Keep its original path in case another tab undoes an import.
  type Edit = { kind: 'records' | 'pages', id: Id, conflict?: boolean, create?: boolean }
    & ({ base: number, path?: never } | { base?: never, path: RecordPath })
  const edits = shallowReactive(new Map<string, Edit>())
  const unsaved = computed(() => edits.size > 0)
  let copies: RecoveryCopies
  const unprotected = shallowReactive(new Set<string>())
  const noBackup = computed(() => unprotected.size > 0)

  function remember(key: string, edit: Edit) {
    edits.set(key, edit)
    const value = (edit.kind === 'pages' ? pages.value : records.value)[edit.id]
    // Keep an inline or refused-create row with base: null, never its in-memory path.
    if (value && copies.save(key, { kind: edit.kind, base: edit.create ? null : (edit.base ?? null), value, conflict: edit.conflict })) {
      unprotected.delete(key)
    } else unprotected.add(key)
  }

  function forget(key: string) {
    if (edits.delete(key)) copies.remove(key)
    unprotected.delete(key)
  }

  // Previous sessions stay separate from the editor, sync and ordinary exports until explicitly restored.
  const pendingCopies = shallowRef<Recovery[]>([])
  const recovery = computed(() => {
    // A row can become eligible after restoring its parent or its page's missing fields.
    const available = pendingCopies.value.find((copy) => {
      const { kind, value } = copy
      const stored = kind === 'pages' ? pages.value[value.id] : storedRecords.value[value.id]
      if (copy.conflict || !matchesBase(copy, stored, gone.value)) return false
      if (!('pageId' in value)) return true
      const targetPageId = pages.value[value.pageId] ? value.pageId : (cloud.value?.system?.[value.pageId] ?? value.pageId)
      const candidate = targetPageId === value.pageId ? value : remapRecord(value, new Map([[value.pageId, targetPageId]]))
      return hasDestination(candidate, pages.value[candidate.pageId], candidate.parentId ? storedRecords.value[candidate.parentId] : undefined)
    })
    const copy = available ?? pendingCopies.value[0]
    return copy ? { ...copy, conflict: !available, more: pendingCopies.value.length - 1 } : null
  })

  // A successful retry elsewhere retires its proposal here. Never offer new edits from a live peer.
  function refreshRecovery() {
    if (pendingCopies.value.length) pendingCopies.value = pendingCopies.value.filter(copy => copies.current(copy))
  }

  function discardRecovery(copy: Recovery) {
    copies.discard(copy)
    refreshRecovery()
  }

  async function discardConflictedEdits() {
    const conflicted = [...edits.entries()].filter(([, edit]) => edit.conflict)
    if (!conflicted.length) return
    const db = storage.value
    const dataset = datasetId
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
    if (!db) {
      for (const [, edit] of conflicted) {
        if (edit.kind === 'records' && edit.path) into(records.value, edit.id, undefined)
      }
      return
    }
    const start = seq
    const endScope = beginTouchScope(start)
    try {
      const [savedPages, savedRecs] = await Promise.all([
        pageIds.length ? db.getMany('pages', pageIds) : [],
        recIds.length ? db.getMany('records', recIds) : []
      ])
      if (datasetId !== dataset || replacing) return
      pageIds.forEach((id, i) => {
        if ((touched.get(`pages:${id}`) ?? 0) <= start && !edits.has(`pages:${id}`)) {
          const p = savedPages[i]
          into(pages.value, id, p ? migratePage(p).page : undefined)
        }
      })
      recIds.forEach((id, i) => {
        if ((touched.get(`records:${id}`) ?? 0) <= start && !edits.has(`records:${id}`)) {
          const r = savedRecs[i]
          delete waiting.value[id]
          into(records.value, id, r ? migrateRecord(r).rec : undefined)
        }
      })
    } finally {
      endScope()
    }
  }

  async function restoreRecovery() {
    const db = storage.value
    const copy = recovery.value
    if (!db || !copy || copy.conflict || replacing || retrying || unsaved.value) return
    const { kind, value } = copy
    const key = `${kind}:${value.id}`
    const dataset = datasetId
    const start = seq
    const endScope = beginTouchScope(start)
    const current = () => !replacing && datasetId === dataset && (touched.get(key) ?? 0) <= start && copies.current(copy)
    const publish: (() => void)[] = []
    retrying = true
    try {
      const result = await db.batch(async (writer, getMeta, getAll) => {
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
          if (!hasDestination(nextRec, host, parent)) return 'conflict'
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
      if (dataset !== datasetId) return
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

  function hasUnsavedRecords(ids: Id[]) {
    return ids.some(id => edits.has(`records:${id}`))
  }

  async function retryEdits() {
    const db = storage.value
    if (!db || !unsaved.value || retrying || replacing) return
    retrying = true
    const dataset = datasetId
    try {
      for (const edit of edits.values()) {
        if (!edit.path || edit.conflict) continue
        const row = records.value[edit.id]
        if (row && datasetId === dataset) await writeInline(db, row)
      }
      const keys = [...edits].filter(([, edit]) => !edit.path && !edit.conflict).map(([key]) => key)
      if (keys.length && datasetId === dataset) await writeEdits(db, keys)
    } finally {
      retrying = false
    }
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
  async function writeEdits(db: Storage, keys: string[]) {
    const dataset = datasetId
    // Retry pages before records and parent records before subitems so create-destination checks see newly staged parents.
    const depthOfRec = (id: Id) => {
      let depth = 0
      const seen = new Set<Id>([id])
      let p = records.value[id]?.parentId ?? null
      while (p && !seen.has(p)) {
        seen.add(p)
        depth++
        p = records.value[p]?.parentId ?? null
      }
      return depth
    }
    const ordered = [...keys].sort((a, b) => {
      const ea = edits.get(a)
      const eb = edits.get(b)
      if (ea?.kind !== eb?.kind) return ea?.kind === 'pages' ? -1 : 1
      if (ea?.kind === 'records' && eb?.kind === 'records') return depthOfRec(ea.id) - depthOfRec(eb.id)
      return 0
    })
    try {
      const saved = await db.batch(async (writer, getMeta, getAll) => {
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
            let row = plain(value as Rec)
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
          if (kind === 'pages') stagedPages.set(id, plain(value as Page))
          else stagedRecords.set(id, plain(value as Rec))
          written.push([key, edit, stampOf(value), remapped])
        }
        return written
      })
      if (!saved) {
        if (datasetId === dataset) await receive({ all: true })
        return
      }
      for (const [key, edit, base, remapped] of saved) {
        if (edits.get(key) !== edit) continue
        const value = (edit.kind === 'pages' ? pages.value : records.value)[edit.id]
        if (edit.kind === 'records' && value && remapped?.size) {
          Object.assign(value, remapRecord(plain(value as Rec), remapped))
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

  type Creation = 'create' | 'inline'
  type Save = 'edit' | Creation | 'visit' | 'enableSubitems'

  function save(kind: Kind, value: Page | Rec | Section | Entry, mode: Save = 'edit') {
    saveMany(kind, [value], mode)
  }

  /** Publish changes together, only after the transaction succeeds. */
  interface Publication {
    writer: SyncWriter
    publish: (() => void)[]
    start?: number
    publishHeld?: (row: Rec) => void
    localPage?: boolean
  }

  type UndoMarks = Record<string, [version: number, afterUndo: number]>

  interface Staged extends Publication {
    gone: Gone
    meta: Map<string, unknown>
    marks: UndoMarks
  }

  const restoredImport = shallowRef<Retained>()
  type RecordPath = ReturnType<typeof recordPath>
  const creating = new Map<Id, RecordPath | null>()
  class DestinationConflict extends Error {}

  /** An undo in another tab can commit while this new record waits. Capture only the path still
   * visible here. Its contents never go into the undo markers or the bucket's tombstones. */
  function recordPath(rec: Rec) {
    const page = pages.value[rec.pageId]
    const section = page?.sectionId && sections.value[page.sectionId]
    const parents = new Map<Id, Rec>()
    let parent = rec.parentId
    while (parent && !parents.has(parent)) {
      const row = records.value[parent]
      if (!row) break
      parents.set(parent, plain(row))
      parent = row.parentId
    }
    const host = page && plain(page)
    const group = section && plain(section)
    return { dataset: datasetId, pageId: rec.pageId, parentId: rec.parentId, host, group, parents }
  }

  async function writeNewRecord(db: Storage, rec: Rec, path = recordPath(rec), retry = false) {
    const start = seq
    const endScope = beginTouchScope(start)
    try {
      const { dataset, host, group, parents } = path
      const publish: (() => void)[] = []
      const kept: Retained = { pages: 0, records: 0, sections: 0, words: 0, edits: [] }
      let child = plain(rec)
      let remapped: Map<Id, Id> | undefined
      await db.batch(async (writer, getMeta, getAll) => {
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
      if (remapped?.size && datasetId === dataset) {
        const live = records.value[child.id]
        if (live) Object.assign(live, remapRecord(plain(live), remapped))
      }
      if (publish.length && datasetId === dataset) {
        for (const update of publish) update()
        restoredImport.value = kept
        changed()
      }
    } finally {
      endScope()
    }
  }

  async function writeInline(db: Storage, row: Rec) {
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
      await writeNewRecord(db, row, path, !!edit)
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

  type SystemEditEntry = { pages: Map<Id, Page['kind']>, fields: (keyof Rec)[] }

  function saveMany(
    kind: Kind, values: (Page | Rec | Section | Entry)[], mode: Save | Publication = 'edit',
    systemEdit?: SystemEditEntry | Map<Id, SystemEditEntry>
  ) {
    const db = storage.value
    // A plain put would bypass the checks for refused edits and inline additions.
    const editing = mode === 'edit' || mode === 'enableSubitems'
    if (db && editing && edits.size && (kind === 'records' || kind === 'pages')) {
      const retry: string[] = []
      values = values.filter((row) => {
        const key = `${kind}:${row.id}`
        const edit = edits.get(key)
        if (!edit) return true
        row.updatedAt = stamp()
        touch(key, ++seq)
        remember(key, edit)
        if (!edit.path && !edit.conflict) retry.push(key)
        return false
      })
      if (retry.length) void writeEdits(db, retry)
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
        if (ok) forget(key)
        else if ((kind === 'pages' ? pages.value : records.value)[id] && !edits.has(key)) {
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
      touch(`records:${row.id}`, ++seq)
      void writeInline(db, row)
      return
    } else if (db && kind === 'records' && mode === 'create' && values.length === 1) {
      const rec = values[0] as Rec
      creating.set(rec.id, null)
      const done = () => creating.delete(rec.id)
      void writeNewRecord(db, rec).then(done, done)
    } else if (db && kind === 'records' && (systemEdits || ids.some(id => creating.has(id)))) {
      // Filling a template or linking words can queue more writes before the initial put settles.
      const pending = ids.filter(id => creating.has(id))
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
          const switched = await committedSwitch(allSystem, getMeta, getAll)
          if (!switched) return { ok: false as const }
          if (switched.size) {
            const conflicts: [Id, Rec | null][] = []
            for (let i = 0; i < copy.length; i++) {
              const row = copy[i]!
              const spec = systemEdits.get(row.id)
              if (!spec || ![...spec.pages.keys()].some(pid => switched.has(pid))) continue
              const [saved] = await getAll('records', row.id)
              if (!saved || (saved.deletedAt && row.deletedAt !== null) || stampOf(saved) !== bases[i]) {
                conflicts.push([row.id, saved ?? null])
                continue
              }
              if (saved.pageId !== (switched.get(row.pageId) ?? row.pageId)) {
                conflicts.push([row.id, saved])
                continue
              }
              const fields = Object.fromEntries(spec.fields.map(k => [k, row[k]]))
              copy[i] = remapRecord({ ...saved, ...fields, updatedAt: row.updatedAt }, switched)
            }
            if (conflicts.length) return { ok: false as const, conflicts }
            replaced = switched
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
    const existingEdit = pageMode === 'edit' ? edits.get(pageKey) : undefined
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
          else if (!edits.has(pageKey)) remember(pageKey, { kind: 'pages', id: page.id, base: pageBase, conflict, ...(pageMode === 'create' ? { create: true } : {}) })
        }
        recIds.forEach((id, i) => {
          const key = `records:${id}`
          if (records.value[id] && !edits.has(key)) {
            remember(key, { kind: 'records', id, base: recBases[i]!, conflict, create: true })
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
  function drop(kind: Kind, ids: Id[], writer: SyncWriter | null = storage.value, batch?: Pick<Staged, 'gone' | 'meta' | 'publish'>) {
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

  function saveMeta(key: string, value: unknown, remote = false, writer: SyncWriter | null = storage.value) {
    writer?.setMeta(key, value)
    tell('meta', [key], remote)
  }

  function failed(e: unknown, what: Touched) {
    console.error(e)
    // Register the refusal before flush() can let an app update or sync proceed.
    if (what.kinds.includes('records')) for (const id of what.ids) {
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

  // ---------- other tabs ----------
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

  function routePage(id: Id) {
    if (pages.value[id]) return pages.value[id]
    const move = Object.values(switched).find(pair => pair.from === id)
    return move && pages.value[move.to]
  }

  function switchesPage(id: Id, value?: Page) {
    const current = pages.value[id]
    return value ? isSystemPageKind(value.kind) && !current : current && isSystemPageKind(current.kind)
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
      refreshRecovery()
      // Non-leader tab edits wake the leader tab's cloud sync without re-triggering on S3 pulls
      if (applied && !change.remote) changed()
    } finally {
      endScope()
    }
  }

  function take(kind: Kind, id: Id, value: Page | Rec | Section | Entry | undefined, pageMap = pages.value) {
    see(value?.updatedAt)
    const key = `${kind}:${id}`
    const edit = edits.get(key)
    if (edit) {
      const conflict = edit.create ? !!value : (!value || stampOf(value) !== edit.base)
      if (conflict) {
        if (copies.hasOwn(key)) remember(key, { ...edit, conflict: true })
        else edits.set(key, { ...edit, conflict: true })
        // A refused edit can keep its pending refresh even after the card closes.
        if (kind === 'records' && (id === holding.value || id in waiting.value)) waiting.value[id] = value as Rec ?? null
      }
      return
    }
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
    if (was && was !== id && !edits.has(`records:${was}`)) takeWaiting(was)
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

  let startupPurge = false

  function apply(data: Dataset) {
    switched = {}
    edits.clear()
    unprotected.clear()
    pendingCopies.value = []
    startupPurge = false
    for (const timer of leaveTimers.values()) clearTimeout(timer)
    leaveTimers.clear()
    purchases.clear()
    repeats.clear()
    leaving.value = {}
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
        startupPurge = true
        if (!cloud.value) purgeOld()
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
      pendingCopies.value = copies.load().filter((copy) => {
        const stored = copy.kind === 'pages' ? pages.value[copy.value.id] : records.value[copy.value.id]
        if (stored && same(copy.value, stored, true)) {
          copies.discard(copy)
          return false
        }
        return true
      })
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

  // ---------- keeping data ----------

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

  // pages

  function makePage(init: Partial<Page>, live: Page[]) {
    const inSection = live.filter(p => p.sectionId === (init.sectionId ?? null))
    const positions = inSection.filter(p => p.kind === 'page' && p.homeOrder?.sectionId === null && Number.isFinite(p.homeOrder.position)).map(p => p.homeOrder!.position)
    const home = (init.sectionId ?? null) === null && init.homeOrder === undefined && positions.length
      ? { homeOrder: { sectionId: null, position: positions.reduce((min, n) => Math.min(min, n), Infinity) - 1 } }
      : {}
    return newPage({ order: inSection.reduce((m, p) => Math.max(m, p.order), -1) + 1, ...home, ...init })
  }

  function createPage(init: Partial<Page> = {}): Page {
    const page = makePage(init, livePages.value)
    pages.value[page.id] = page
    save('pages', page, 'create')
    return pages.value[page.id]!
  }

  /** Opening a page is not a change to sync: it rides along with the page's next change */
  const QUIET_PAGE = new Set(['seenAt', 'openedAt'])

  function updatePage(id: Id, patch: Partial<Page>) {
    const page = pages.value[id]
    if (!page) return
    const was = page.title
    Object.assign(page, patch)
    const visit = Object.keys(patch).every(k => QUIET_PAGE.has(k))
    if (visit && edits.has(`pages:${id}`)) return
    save('pages', page, visit ? 'visit' : 'edit')
    if (page.title !== was) follow(id, was, page.title)
  }

  function removePage(id: Id) {
    const page = pages.value[id]
    if (!page || page.kind !== 'page') return
    updatePage(id, { deletedAt: Date.now(), favorite: null })
  }

  function restorePage(id: Id): boolean {
    const page = pages.value[id]
    if (!page || !page.deletedAt) return false
    const orphan = page.sectionId && !sections.value[page.sectionId]
    updatePage(id, orphan ? { deletedAt: null, sectionId: null } : { deletedAt: null })
    return true
  }

  /** Opening a page: «новых» count from now on; the previous moment is returned to highlight what is new */
  function visitPage(id: Id): number {
    const page = pages.value[id]
    if (!page) return 0
    const before = page.seenAt
    const now = Date.now()
    updatePage(id, { seenAt: now, openedAt: now })
    return before
  }

  function toggleFavorite(target: { kind: 'page', id: Id } | { kind: 'record', id: Id }) {
    const next = favorites.value.reduce((m, f) => Math.max(m, f.at), -1) + 1
    if (target.kind === 'page') {
      const page = pages.value[target.id]
      if (page) updatePage(page.id, { favorite: page.favorite === null ? next : null })
    } else {
      const rec = records.value[target.id]
      if (rec) updateRecord(rec.id, { favorite: rec.favorite === null ? next : null })
    }
  }

  // records

  function addRecord(init: Partial<Rec> & Pick<Rec, 'pageId' | 'text'>, mode: Creation = 'create'): Rec {
    const siblings = init.parentId ? subitemsOf(init.parentId) : recordsOf(init.pageId)
    // Subitems go to the end, records of a page on top
    const order = init.parentId ? siblings.reduce((m, r) => Math.max(m, r.order), -1) + 1 : topOrder(siblings)
    const rec = newRecord({ order, ...init })
    records.value[rec.id] = rec
    save('records', rec, mode)
    // The first record is worth keeping: the browser is asked once, with no screen of ours around it
    if (!settings.value.persistAsked && storage.value) {
      setSettings({ persistAsked: true })
      void persist()
    }
    return records.value[rec.id]!
  }

  /** Templates and selected lines from a note append rows in the order shown. */
  function addGeneratedRows(pageId: Id, parentId: Id | null, items: Pick<Rec, 'text' | 'due'>[], via: Rec['via'] = 'manual') {
    if (!items.length) return []
    const host = pages.value[pageId]
    if (parentId && host?.kind === 'page' && !host.hasSubitems) {
      host.hasSubitems = true
      save('pages', host, 'enableSubitems')
    }
    const siblings = parentId ? subitemsOf(parentId) : recordsOf(pageId)
    let order = siblings.reduce((m, r) => Math.max(m, r.order), -1) + 1
    return items.map(({ text, due }) => addRecord({ pageId, parentId, text, due, via, order: order++ }, 'inline').id)
  }

  function updateRecord(id: Id, patch: Partial<Rec>) {
    const rec = records.value[id]
    if (!rec) return
    const was = rec.text
    const oldPage = rec.pageId
    Object.assign(rec, patch)
    const system = systemPagesOf(rec)
    const systemEdit = oldPage === rec.pageId && system.size
      ? { pages: system, fields: Object.keys(patch) as (keyof Rec)[] }
      : undefined
    saveMany('records', [rec], 'edit', systemEdit)
    if (patch.pageId !== undefined && patch.pageId !== oldPage) {
      const children = descendants([id]).slice(1).filter(r => r.pageId !== rec.pageId)
      for (const child of children) child.pageId = rec.pageId
      saveMany('records', children)
    }
    if (rec.text !== was) follow(id, was, rec.text)
  }

  /** Applies patches to multiple records in a single IDB write, cascading pageId moves without double-writing descendants. */
  function updateRecords(patches: Map<Id, Partial<Rec>>) {
    if (!patches.size) return
    const updated: Rec[] = []
    const systemEdits = new Map<Id, SystemEditEntry>()
    const extraChildren: Rec[] = []
    const renamed: [Id, string, string][] = []
    const touchedIds = new Set<Id>()

    for (const [id, patch] of patches) {
      const rec = records.value[id]
      if (!rec) continue
      const was = rec.text
      const oldPage = rec.pageId
      Object.assign(rec, patch)
      updated.push(rec)
      touchedIds.add(id)
      const system = systemPagesOf(rec)
      if (oldPage === rec.pageId && system.size) {
        systemEdits.set(id, { pages: system, fields: Object.keys(patch) as (keyof Rec)[] })
      }
      if (rec.text !== was) renamed.push([id, was, rec.text])
    }
    if (!updated.length) return

    for (const [id, patch] of patches) {
      if (patch.pageId === undefined) continue
      const rec = records.value[id]
      if (!rec) continue
      for (const child of descendants([id]).slice(1)) {
        if (touchedIds.has(child.id) || child.pageId === rec.pageId) continue
        child.pageId = rec.pageId
        touchedIds.add(child.id)
        extraChildren.push(child)
      }
    }

    const all = extraChildren.length ? [...updated, ...extraChildren] : updated
    saveMany('records', all, 'edit', systemEdits.size ? systemEdits : undefined)
    for (const [id, was, next] of renamed) follow(id, was, next)
  }

  /** Only explicit manual choices call this; undo is guarded against later page edits. */
  function teachDepartment(id: Id, propId: Id, before: Rec['values'][string] | undefined, after: Rec['values'][string] | undefined) {
    const rec = records.value[id]
    const page = rec && pages.value[rec.pageId]
    const prop = page && departmentProp(page)
    const stem = rec && departmentStem(rec.text)
    if (!rec || rec.deletedAt || !page || page.deletedAt || !prop || prop.id !== propId || !stem
      || before === after || typeof after !== 'string' || !prop.options?.some(o => o.id === after)) return
    const old = page.departmentMemory?.[propId]?.[stem]
    const next = { ...page.departmentMemory, [propId]: { ...page.departmentMemory?.[propId], [stem]: after } }
    updatePage(page.id, { departmentMemory: next })
    const stamp = page.updatedAt
    return () => {
      const current = pages.value[page.id]
      if (!current || current.deletedAt || current.updatedAt !== stamp || current.departmentMemory?.[propId]?.[stem] !== after) return
      const words = { ...current.departmentMemory[propId] }
      if (old === undefined) delete words[stem]
      else words[stem] = old
      const memory = { ...current.departmentMemory }
      if (Object.keys(words).length) memory[propId] = words
      else delete memory[propId]
      updatePage(current.id, { departmentMemory: Object.keys(memory).length ? memory : undefined })
    }
  }

  // Selection previews and the action share the same index, including children in trash.
  const childrenByParent = computed(() => allChildren(records.value))

  /** Walk all descendants, including trash, independently of object insertion order. */
  function descendants(ids: Id[], source = records.value, children = source === records.value ? childrenByParent.value : allChildren(source)): Rec[] {
    return descendantsOf(ids, source, children)
  }

  function recordScope(ids: Id[]) {
    const rows = descendants(ids)
    return { total: rows.length, trashed: rows.filter(r => r.deletedAt).length }
  }

  /**
   * A rename follows in the titles that name the thing after «@» (v24, item 13): every record that links to it and the
   * line of every receipt that linked it. A typed «@word» with no link is left alone, and so is a name cleared to nothing
   */
  function follow(id: Id, was: string, now: string) {
    if (!was.trim() || !now.trim()) return
    for (const r of Object.values(records.value)) {
      if (!r.links?.includes(id)) continue
      const text = retitle(r.text, was, now)
      if (text !== r.text) updateRecord(r.id, { text })
    }
    for (const e of entries.value) {
      if (!e.links?.includes(id)) continue
      const text = retitle(e.text, was, now)
      if (text !== e.text) updateEntry(e.id, { text })
    }
  }

  /**
   * A body's new content (v23). Empty, it is stored as none (a page note then stops being drawn); the mentions in it are
   * read out for «Связано», and the plain note from before v23 is left behind
   */
  function setBody(owner: BodyOwner, doc: BodyDoc | null) {
    let body = isEmptyDoc(doc) ? null : doc
    // A template's mentions link nothing until a record is made by it
    if (owner.kind === 'template') return updateTemplate(owner.id, { body })
    // A buffered editor change or undo may still name the previous Inbox or Today.
    let ids = mentionIds(body)
    const target = (id: Id) => routePage(id)?.id ?? id
    if (body && (switched.inbox || switched.today) && ids.some(id => target(id) !== id)) {
      body = remapMentions(body, target)
      ids = mentionIds(body)
    }
    const mentions = ids.filter(id => id !== owner.id)
    if (owner.kind === 'record') updateRecord(owner.id, { body, mentions, note: '' })
    else updatePage(owner.id, { body, mentions })
  }

  /** The mentions of `targetId` in the body of `holderId` become plain words */
  function unmentionIn(holderId: Id, targetId: Id) {
    const rec = records.value[holderId]
    const holder = rec ?? pages.value[holderId]
    const body = bodyOf(holder)
    if (!holder?.mentions?.includes(targetId) || !body) return
    setBody({ kind: rec ? 'record' : 'page', id: holderId }, unmention(body, targetId, nameOf))
  }

  /**
   * Links a record to a record or a page, or undoes the link from whichever side holds it. A link a mention made is
   * undone by turning the mention back into words (v23, Q3), and a hand link to the same thing goes with it
   */
  function toggleLink(recId: Id, targetId: Id) {
    const rec = records.value[recId]
    if (!rec || recId === targetId) return
    const other = records.value[targetId]
    if (mentioned(recId, targetId)) {
      unmentionIn(recId, targetId)
      unmentionIn(targetId, recId)
      if (rec.links?.includes(targetId)) updateRecord(recId, { links: rec.links.filter(id => id !== targetId) })
      if (other?.links?.includes(recId)) updateRecord(targetId, { links: other.links.filter(id => id !== recId) })
      return
    }
    if (rec.links?.includes(targetId)) updateRecord(recId, { links: rec.links.filter(id => id !== targetId) })
    else if (other?.links?.includes(recId)) updateRecord(targetId, { links: other.links.filter(id => id !== recId) })
    else updateRecord(recId, { links: [...(rec.links ?? []), targetId] })
  }

  // Read the latest state and write the safe changes under the same lock,
  // even when a peer's tab message has not reached us yet. Structural actions also need relatives.
  type RecordChange = (rows: Record<Id, Rec>, hosts: Record<Id, Page>) => { updates: Rec[], dropId?: Id, page?: Page, complete?: boolean }

  interface Routing { before: Entry, after: Entry }

  function dropMovePage(id: Id, batch: Publication, deleted?: Gone) {
    const saved = { ...noneGone(), ...deleted }
    see(saved.pages[id])
    const meta = new Map<string, unknown>()
    drop('pages', [id], batch.writer, { publish: batch.publish, gone: saved, meta })
    batch.writer.setMeta('gone', saved)
    batch.publish.push(() => {
      readMeta(meta)
      tell('meta', ['gone'])
    })
  }

  function prepareRecordChange(ids: Id[], change: RecordChange, scope: 'fields' | 'delete' | 'move' | { pageId: Id, action: 'edit' | 'undo' }, route?: Routing) {
    const dataset = datasetId
    const propPage = typeof scope === 'object' ? scope.pageId : undefined
    const editingProps = typeof scope === 'object' && scope.action === 'edit'
    function restoreRoute(updates: Rec[], current?: Entry, batch?: Publication) {
      if (updates.length !== ids.length) return false
      if (!route) return true
      if (!current || !same(current, route.after)) {
        if (batch) batch.publish.push(() => take('entries', route.after.id, current))
        return false
      }
      if (batch) saveMany('entries', [plain(route.before)], batch)
      else {
        refill(current, route.before)
        save('entries', current)
      }
      return true
    }
    return async () => {
      const db = storage.value
      if (!db) {
        const { updates, dropId, page, complete } = change(records.value, pages.value)
        if (page) updatePage(page.id, page)
        for (const r of updates) refill(records.value[r.id]!, r)
        saveMany('records', updates.map(r => records.value[r.id]!))
        if (dropId) {
          delete pages.value[dropId]
          drop('pages', [dropId])
        }
        return complete ?? restoreRoute(updates, route && entries.value.find(e => e.id === route.after.id))
      }
      const start = seq
      const endScope = beginTouchScope(start)
      try {
        const current = () => seq === start && datasetId === dataset && !replacing
        const publish: (() => void)[] = []
        const skipped = new Map<Id, Rec | undefined>()
        const complete = await db.batch(async (writer, getMeta, getAll) => {
          if (await getMeta('datasetId') !== dataset || datasetId !== dataset) return false
          const rows = scope === 'move' || propPage ? await getAll('records') : (await Promise.all(ids.map(id => getAll('records', id)))).flat()
          const byId = Object.fromEntries(rows.map(r => [r.id, r]))
          if (scope === 'delete') {
            const parents = new Set(rows.flatMap(r => r.parentId && !byId[r.parentId] ? [r.parentId] : []))
            for (const [r] of await Promise.all([...parents].map(id => getAll('records', id)))) if (r) byId[r.id] = r
          }
          // A moved record needs its destination page when the person refreshes the open card.
          const moved = editingProps && ids.some(id => byId[id] && byId[id]!.pageId !== propPage)
          const hosts = scope === 'fields'
            ? (await Promise.all([...new Set(rows.map(r => r.pageId))].map(id => getAll('pages', id)))).flat()
            : await getAll('pages', moved ? undefined : propPage)
          const deleted = scope === 'move' ? await getMeta('gone') as Gone | undefined : undefined
          const entry = route && (await getAll('entries', route.after.id))[0]
          // A stale edit asks for a fresh choice. Keep the retry action for an interrupted undo.
          if (editingProps && (!current() || unsaved.value)) return false
          if (!current()) throw new Error('Data changed during undo')
          if (propPage && unsaved.value) throw new Error('Unsaved property changes')
          const batch = { writer, publish, start }
          const pagesById = Object.fromEntries(hosts.map(p => [p.id, p]))
          const { updates, dropId, page, complete } = change(byId, pagesById)
          if (editingProps && !page) return false
          if (page) {
            see(page.updatedAt)
            saveMany('pages', [page], { ...batch, localPage: true })
          } else if (propPage && !same(pages.value[propPage], pagesById[propPage])) {
            publish.push(() => {
              if ((touched.get(`pages:${propPage}`) ?? 0) <= start) take('pages', propPage, pagesById[propPage])
            })
          }
          for (const id of ids) {
            if (!propPage || !same(records.value[id], byId[id])) skipped.set(id, byId[id])
          }
          // A peer may have added a row that was not in the original selection.
          if (propPage && !page) for (const row of rows) {
            if (row.pageId === propPage && !same(records.value[row.id], row)) skipped.set(row.id, row)
          }
          for (const row of updates) {
            skipped.delete(row.id)
            see(row.updatedAt)
          }
          saveMany('records', updates, {
            writer, publish, start,
            // Show a local change on the open card before its old page disappears.
            // A real peer edit still waits for «Обновить».
            publishHeld(row) {
              if (editable(byId[row.id])) refill(records.value[row.id]!, row)
            }
          })
          if (dropId) dropMovePage(dropId, batch, deleted)
          return complete ?? restoreRoute(updates, entry, batch)
        }, current, { kinds: ['records'], ids })
        if (datasetId !== dataset) return false
        // Bring a conflicting peer edit onto the screen even if its tab message is delayed.
        for (const [id, row] of skipped) {
          const key = `records:${id}`
          if (!(id in waiting.value) && !edits.has(key) && (touched.get(key) ?? 0) <= start) take('records', id, row)
        }
        for (const update of publish) update()
        if (publish.length) changed()
        return complete
      } finally {
        endScope()
      }
    }
  }

  /** Refresh a rejected selection under the same lock, before any newer peer write.
   * A moved row can belong to a page and ancestors this tab has never seen. */
  function refreshSelection(affected: Set<Id>, hostIds: Set<Id>, rows: Record<Id, Rec>, hosts: Record<Id, Page>) {
    // Iterating the set also visits added ancestors, once each.
    for (const id of affected) {
      const row = rows[id]
      if (row) hostIds.add(row.pageId)
      if (row?.parentId) affected.add(row.parentId)
    }
    for (const id of hostIds) {
      if (!same(pages.value[id], hosts[id])) take('pages', id, hosts[id])
    }
    for (const id of affected) {
      const known = id in waiting.value ? waiting.value[id] ?? undefined : records.value[id]
      if (!same(known, rows[id])) take('records', id, rows[id])
    }
  }

  function editable(r: Rec | undefined): r is Rec {
    return !!r && !(r.id in waiting.value) && !edits.has(`records:${r.id}`)
      && (holding.value !== r.id || same(records.value[r.id], r, true))
  }

  type UndoField = (r: Rec) => Partial<Rec> | undefined

  function undoFields(changes: Map<Id, UndoField>) {
    return prepareRecordChange([...changes.keys()], (rows, hosts) => {
      const updates: Rec[] = []
      for (const [id, patch] of changes) {
        const r = rows[id]
        if (!editable(r) || r.deletedAt || !hosts[r.pageId] || hosts[r.pageId]?.deletedAt) continue
        const fields = patch(r)
        if (fields) updates.push({ ...r, ...fields })
      }
      return { updates }
    }, 'fields')
  }

  function changeDue(r: Rec, due: Due | null, tick?: Tick): UndoField {
    const before = plain(r.due)
    const after = plain(due)
    updateRecord(r.id, { ...tick, due: plain(due) })
    return current => same(current.due, after) ? { due: before } : undefined
  }

  function bulkSetDue(targets: Rec[], due: Due | null) {
    const patches = new Map<Id, Partial<Rec>>()
    const changes = new Map<Id, UndoField>()
    for (const r of targets) {
      const next = due && !due.time && !due.repeat ? { ...r.due, date: due.date } : due
      const before = plain(r.due)
      const after = plain(next)
      patches.set(r.id, { due: plain(next) })
      changes.set(r.id, current => same(current.due, after) ? { due: before } : undefined)
    }
    updateRecords(patches)
    return undoFields(changes)
  }

  function bulkToggleDone(targets: Rec[], markDone: boolean, stock?: StockConfig) {
    const ts = Date.now()
    const patches = new Map<Id, Partial<Rec>>()
    const changes = new Map<Id, UndoField>()
    for (const r of targets) {
      if (markDone && !r.parentId && stock && typeof r.values[stock.amountProp] === 'number') {
        const next = purchaseStock(r, stock, ts)
        if (!next) continue
        const before = purchaseFields(r)
        const after = purchaseFields(next)
        const { amountProp } = stock
        patches.set(r.id, { ...tick(next), values: next.values, stockBuy: next.stockBuy })
        changes.set(r.id, current => current.pageId === before.pageId && !current.parentId
          ? undoPurchase(current, before, after, amountProp)
          : undefined)
      } else if (markDone && r.due?.repeat) {
        const next = { ...r.due, date: nextRepeatDate(r.due, ts) }
        const before = plain(r.due)
        const after = plain(next)
        patches.set(r.id, { due: plain(next) })
        changes.set(r.id, current => same(current.due, after) ? { due: before } : undefined)
      } else {
        const before = tick(r)
        const after = markDone ? { done: true, doneAt: ts, tickedAt: ts } : { done: false, doneAt: undefined, tickedAt: undefined }
        patches.set(r.id, after)
        changes.set(r.id, current => same(tick(current), after) ? before : undefined)
      }
    }
    updateRecords(patches)
    return { applied: changes.size, undo: undoFields(changes) }
  }

  /**
   * Rows a tick is taking out of their list (Josh 28 Oct, 12): struck at once, they leave after LEAVE_MS (the last 0.2 s
   * a fade); a second tap before that takes the tick back and the row stays. Kept for this tab only, never saved
   */
  const leaving = ref<Leaving>({})
  const leaveTimers = new Map<Id, ReturnType<typeof setTimeout>>()
  const purchases = new Map<Id, {
    pageId: Id
    viewId: Id
    amountProp: Id
    before: Purchase
    after: Purchase
  }>()
  type RepeatUndo = () => Promise<boolean>
  const repeats = new Map<Id, RepeatUndo>()
  function toggleDone(id: Id, context?: { pageId: Id, viewId: Id }):
    | 'invalid-norm' | 'conflict' | undefined
    | { kind: 'repeated', next: Due, undo: RepeatUndo }
    | { kind: 'undoRepeat', result: Promise<boolean>, undo: RepeatUndo } {
    const rec = records.value[id]
    if (!rec) return
    const pendingRepeat = repeats.get(id)
    if (pendingRepeat) return { kind: 'undoRepeat', result: pendingRepeat(), undo: pendingRepeat }
    const pending = purchases.get(id)
    if (pending && context?.pageId === pending.pageId && context.viewId === pending.viewId) {
      const { before, after, amountProp } = pending
      if (rec.deletedAt || rec.pageId !== pending.pageId || rec.parentId || id in waiting.value) return 'conflict'
      const patch = undoPurchase(rec, before, after, amountProp)
      if (!patch) return 'conflict'
      clearTimeout(leaveTimers.get(id))
      leaveTimers.delete(id)
      purchases.delete(id)
      leaving.value = withoutLeaving(leaving.value, id)
      updateRecord(id, patch)
      return
    }

    const page = context && pages.value[context.pageId]
    const view = page?.views.find(v => v.id === context?.viewId)
    if (context && !view) return
    const configs = view ? page?.stocks?.filter(s => s.buyViewId === view.id && s.amountProp === view.stock?.amountProp && s.normProp === view.stock?.normProp) ?? [] : []
    const candidate = page && !page.deletedAt && page.kind === 'page' && rec.pageId === page.id && !rec.deletedAt && !rec.parentId
      && view?.stock?.mode === 'buy' && (!view.from || view.from === 'self') && configs.length === 1
      ? configs[0]
      : undefined
    const relevant = candidate && page?.stocks?.filter(s => s.amountProp === candidate.amountProp || s.normProp === candidate.amountProp
      || s.amountProp === candidate.normProp || s.normProp === candidate.normProp)
    const amounts = page?.props.filter(p => p.id === candidate?.amountProp) ?? []
    const norms = page?.props.filter(p => p.id === candidate?.normProp) ?? []
    const stock = candidate && candidate.amountProp !== candidate.normProp && relevant?.length === 1 && amounts.length === 1
      && norms.length === 1 && amounts[0]?.type === 'number' && amounts[0].normProp === candidate.normProp && norms[0]?.type === 'number'
      ? candidate
      : undefined
    const amount = stock && rec.values[stock.amountProp]
    const tracked = amount !== undefined && amount !== null && amount !== ''
    const now = Date.now()
    const bought = stock && tracked && !rec.done && !(id in leaving.value) ? purchaseStock(rec, stock, now) : undefined
    if (stock && tracked && !rec.done && !(id in leaving.value)) {
      if (id in waiting.value) return 'conflict'
      if (!bought) return 'invalid-norm'
    }
    const recurring = !bought && !rec.done && !(id in leaving.value) && !!rec.due?.repeat
    clearTimeout(leaveTimers.get(id))
    leaveTimers.delete(id)
    purchases.delete(id)
    repeats.delete(id)
    if (recurring && rec.due) {
      const next = { ...rec.due, date: nextRepeatDate(rec.due, now) }
      const restore = undoFields(new Map([[id, changeDue(rec, next, { done: false, doneAt: undefined, tickedAt: now })]]))
      const finish = () => {
        if (repeats.get(id) !== undo) return
        clearTimeout(leaveTimers.get(id))
        leaveTimers.delete(id)
        repeats.delete(id)
        leaving.value = withoutLeaving(leaving.value, id)
      }
      const undo = () => {
        finish()
        return restore()
      }
      repeats.set(id, undo)
      leaving.value = addLeaving(leaving.value, id, false)
      leaveTimers.set(id, setTimeout(finish, LEAVE_MS))
      return { kind: 'repeated', next, undo }
    }
    if (id in leaving.value) {
      leaving.value = withoutLeaving(leaving.value, id)
    } else {
      leaving.value = addLeaving(leaving.value, id, rec.done)
      if (bought && stock) leaving.value = leavingWithStock(leaving.value, id, rec, stock.amountProp)
      leaveTimers.set(id, setTimeout(() => {
        leaveTimers.delete(id)
        purchases.delete(id)
        repeats.delete(id)
        leaving.value = withoutLeaving(leaving.value, id)
      }, LEAVE_MS))
    }
    if (bought && stock && context) {
      const before = purchaseFields(rec)
      const patch: Partial<Rec> = { done: bought.done, doneAt: bought.doneAt, tickedAt: bought.tickedAt, values: bought.values }
      if (rec.stockBuy && stock.amountProp in rec.stockBuy) patch.stockBuy = bought.stockBuy
      updateRecord(id, patch)
      purchases.set(id, { ...context, amountProp: stock.amountProp, before, after: purchaseFields(rec) })
    } else updateRecord(id, rec.done ? { done: false, doneAt: undefined, tickedAt: now } : { done: true, doneAt: now, tickedAt: now })
  }

  function moveBranches(ids: Id[]) {
    const branches = [...new Set(ids)].map(id => descendants([id]))
    const covered = new Set(branches.flatMap(branch => branch.slice(1).map(r => r.id)))
    return branches.filter(branch => branch.length && !covered.has(branch[0]!.id))
  }

  const moveSchema = (page?: Page) => page ? { props: page.props, stocks: page.stocks } : null

  /** Only a quick Inbox choice resolves a legacy ask/offline group. */
  function clarification(lines: Entry[], id: Id) {
    return lines.findLast(e => (e.kind === 'ask' || e.kind === 'offline') && e.recordIds?.includes(id))
  }

  /** Freeze the offered branches, including hidden and trashed children, before any choice or AI call. */
  function prepareMove(selection: Id[] | { inbox: Id }) {
    const dataset = datasetId
    const quick = Array.isArray(selection) ? undefined : selection.inbox
    const entry = quick ? plain(clarification(entries.value, quick) ?? null) : null
    const ids = Array.isArray(selection) ? selection : entry?.recordIds ?? [selection.inbox]
    const branches = plain(moveBranches(ids))
    const recordsAtOpen = branches.flat()
    const pageIds = new Set(recordsAtOpen.map(r => r.pageId))
    const sources = new Map([...pageIds].map(id => [id, plain(moveSchema(pages.value[id]))]))
    // Never discard the source that undo will need, even if an old entry marks it as temporary.
    const made = entry?.made && entry.pageId && !pageIds.has(entry.pageId) ? plain(pages.value[entry.pageId] ?? null) : null

    async function run(plan: MovePlan | undefined) {
      if (!plan) return 'missing' as const
      const choices = plan instanceof Map ? new Map(plan) : null
      const single = plan instanceof Map ? null : plain(plan)
      const selected = choices ? branches.filter(branch => choices.has(branch[0]!.id)) : branches
      if (choices && selected.length !== choices.size) return 'stale' as const
      const roots = selected.map(branch => branch[0]!.id)
      const expected = new Map(selected.flat().map(r => [r.id, r]))
      const from = new Set([...expected.values()].map(r => r.pageId))
      const byTitle = (pages: Page[]) => single?.byTitle
        ? pages.find(p => (p.kind === 'page' || p.kind === 'inbox') && p.title.trim().toLowerCase() === single.page.title.toLowerCase())
        : undefined
      const existing = byTitle(livePages.value)
      const draft = single?.create && !existing ? single.page : undefined
      const dest = existing ?? single?.page
      const targets = new Map<Id, Page>()
      if (dest && !draft) targets.set(dest.id, plain(dest))
      if (choices) {
        for (const id of new Set(choices.values())) {
          const page = pages.value[id]
          if (!page || page.kind !== 'page') return 'missing' as const
          targets.set(id, plain(page))
        }
      }

      function matches(rows: Record<Id, Rec>, hosts: Record<Id, Page>, lines: Entry[]) {
        const tree = descendants(roots, rows)
        return tree.length === expected.size && tree.every(r => editable(r) && same(r, expected.get(r.id)))
          && [...from].every(id => hosts[id] && !hosts[id].deletedAt && same(moveSchema(hosts[id]), sources.get(id)))
          && (!quick || (expected.has(quick) && same(clarification(lines, quick) ?? null, entry)
            && !entry?.recordIds?.some(id => !!rows[id] !== expected.has(id))))
      }

      function checkTargets(hosts: Record<Id, Page>) {
        for (const [id, before] of targets) {
          const p = hosts[id]
          if (!p || !choosable([p]).length) return 'missing' as const
          if (p.kind !== before.kind || p.title !== before.title || !same(moveSchema(p), moveSchema(before))) return 'schema' as const
        }
      }

      function changes(rows: Record<Id, Rec>, hosts: Record<Id, Page>, words: Learned) {
        let target = dest && hosts[dest.id]
        let create = false
        if (draft) {
          const live = Object.values(hosts).filter(p => !p.deletedAt)
          target = byTitle(live)
          if (target && !choosable([target]).length) return 'missing' as const
          if (!target) {
            const { order: _order, ...init } = draft
            target = makePage(init, live)
            create = true
          }
        }
        if (quick && target?.kind === 'inbox') return 'noop' as const
        const move = planMove(selected, choices ?? target!, rows, hosts, words)
        if (!move) return 'noop' as const
        const { page, updates } = move
        const route: Routing | undefined = entry
          ? { before: entry, after: { ...entry, kind: 'routed', pageId: page.id, moved: entry.kind !== 'ask', made: false, note: undefined } }
          : undefined
        const dropId = made && made.id !== page.id && unusedPage(made, rows, hosts, updates) ? made.id : undefined
        return { ...move, create, route, dropId }
      }

      function completed(change: Exclude<ReturnType<typeof changes>, string>) {
        const { page, create, moving, updates, route } = change
        return { moved: updates.length, roots: moving.length, page, undo: moveUndo(moving, updates, create ? page : undefined, sources, route) }
      }

      const db = storage.value
      if (db && creating.size) await db.flush()
      const start = seq
      const current = () => datasetId === dataset && !replacing && seq === start
      const live = () => current() && matches(records.value, pages.value, entries.value)
      if (!db) {
        if (!live()) return 'stale' as const
        const issue = checkTargets(pages.value)
        if (issue) return issue
        const change = changes(records.value, pages.value, learned.value)
        if (typeof change === 'string') return change
        const { page, create, updates, route, dropId } = change
        if (create) {
          pages.value[page.id] = page
          save('pages', page, 'create')
        }
        for (const row of updates) updateRecord(row.id, row)
        if (route) {
          updateEntry(route.after.id, route.after)
          route.after = plain(entries.value.find(e => e.id === route.after.id)!)
        }
        if (dropId) purgePages([dropId])
        if (change.words !== learned.value) {
          learned.value = change.words
          saveLearned()
        }
        return completed(change)
      }

      const endScope = beginTouchScope(start)
      try {
        const publish: (() => void)[] = []
        const result = await db.batch(async (writer, getMeta, getAll) => {
          const [id, pagesOnDisk, recordsOnDisk, learnedOnDisk, times, lines, deleted] = await Promise.all([
            getMeta('datasetId'), getAll('pages'), getAll('records'), getMeta('learned'), getMeta('stamps'),
            quick ? getAll('entries') : [], made ? getMeta('gone') : undefined
          ])
          if (id !== dataset) return 'replaced' as const
          if (!live()) return 'stale' as const
          const hosts = Object.fromEntries(pagesOnDisk.map(p => [p.id, p]))
          const rows = Object.fromEntries(recordsOnDisk.map(r => [r.id, r]))
          lines.sort((a, b) => a.at - b.at)
          const issue = checkTargets(pages.value) ?? checkTargets(hosts)
          if (issue || !matches(rows, hosts, lines)) {
            // A delayed tab message must not leave the next picker with the same stale selection.
            const affected = new Set([...expected.keys(), ...descendants(roots, rows).map(r => r.id), ...(entry?.recordIds ?? [])])
            refreshSelection(affected, new Set([...from, ...targets.keys()]), rows, hosts)
            if (quick) {
              if (entry) take('entries', entry.id, lines.find(e => e.id === entry.id))
              const latest = clarification(lines, quick)
              if (latest && latest.id !== entry?.id) take('entries', latest.id, latest)
            }
            return issue ?? 'stale' as const
          }

          const batch: Publication = {
            writer, publish, start,
            publishHeld(row) {
              if (editable(rows[row.id])) refill(records.value[row.id]!, row)
            }
          }
          const words = (learnedOnDisk as Learned | undefined) ?? {}
          const change = changes(rows, hosts, words)
          if (typeof change === 'string') return change
          const { create, page, updates, route, dropId } = change
          if (create) saveMany('pages', [page], batch)
          else if (single?.byTitle && !same(pages.value[page.id], page)) {
            publish.push(() => {
              if ((touched.get(`pages:${page.id}`) ?? 0) <= start) take('pages', page.id, page)
            })
          }
          saveMany('records', updates, batch)
          if (route) saveMany('entries', [route.after], batch)
          if (dropId) dropMovePage(dropId, batch, deleted as Gone | undefined)
          if (change.words !== words) {
            const saved = { settings: 0, learned: 0, ...times as Partial<Stamps> }
            see(saved.learned)
            const meta = new Map<string, unknown>([['learned', change.words], ['stamps', { ...saved, learned: stamp() }]])
            for (const [key, value] of meta) writer.setMeta(key, value)
            publish.push(() => {
              readMeta(meta)
              tell('meta', [...meta.keys()])
            })
          }
          return completed(change)
        }, current, { kinds: ['records'], ids: [...expected.keys()] })
        if (datasetId !== dataset) return 'replaced' as const
        for (const update of publish) update()
        if (publish.length) changed()
        return result
      } finally {
        endScope()
      }
    }

    return { total: recordsAtOpen.length, trashed: recordsAtOpen.filter(r => r.deletedAt).length, run }
  }

  function unusedPage(made: Page, rows: Record<Id, Rec>, hosts: Record<Id, Page>, updates: Rec[]) {
    const dest = hosts[made.id]
    const moved = new Set(updates.map(r => r.id))
    return made.kind === 'page' && !made.deletedAt && dest && !unsaved.value && same({ ...dest, openedAt: made.openedAt, seenAt: made.seenAt }, made)
      && !Object.values(rows).some(r => (r.pageId === dest.id && !moved.has(r.id)) || r.links?.includes(dest.id) || r.mentions?.includes(dest.id))
      && !Object.values(hosts).some(p => p.mentions?.includes(dest.id) || p.views.some(v => v.pages?.includes(dest.id))
        || p.templates?.some(t => mentionIds(t.body).includes(dest.id)))
  }

  /** A move can map values or strip stock. Restore that placement only while the whole branch
   * still fits it. New children or new destination values would otherwise be detached or hidden. */
  function moveUndo(original: Rec[][], updates: Rec[], created: Page | undefined, sources: Map<Id, ReturnType<typeof moveSchema>>, route?: Routing) {
    const placement = ({ pageId, parentId, order, tags, guesses, values, stockUnits, stockBuy, deletedAt }: Rec) =>
      ({ pageId, parentId, order, tags, guesses, values, stockUnits, stockBuy, deletedAt })
    const branches = original.map(branch => branch.map(r => ({ id: r.id, before: placement(r) })))
    const made = created && plain(created)
    const after = new Map(updates.map(r => [r.id, plain(placement(r))]))
    return prepareRecordChange([...after.keys()], (rows, hosts) => {
      const updates: Rec[] = []
      const currentChildren = allChildren(rows)
      for (const branch of branches) {
        const root = branch[0]
        if (!root || descendants([root.id], rows, currentChildren).length !== branch.length) continue
        const dest = hosts[after.get(root.id)!.pageId]
        if (!dest || dest.deletedAt) continue
        const src = hosts[root.before.pageId]
        if (!src || src.deletedAt || !same(moveSchema(src), sources.get(src.id))) continue
        if (branch.some(({ id, before }) => {
          const r = rows[id]
          return !editable(r) || before.pageId !== src.id || !same(placement(r), after.get(id))
        })) continue
        for (const { id, before } of branch) {
          const parent = before.parentId && rows[before.parentId]
          const parentId = id !== root.id || (parent && !parent.deletedAt && parent.pageId === src.id) ? before.parentId : null
          updates.push({ ...rows[id]!, ...before, parentId })
        }
      }
      return { updates, dropId: made && unusedPage(made, rows, hosts, updates) ? made.id : undefined }
    }, 'move', route)
  }

  /** A place picked by hand on send: Авто learns the title's first word for it, silently (main flow, item 5) */
  function teach(title: string, pageId: Id) {
    if (pages.value[pageId]?.kind !== 'page') return
    const next = learnWord(learned.value, title, pageId)
    if (next === learned.value) return
    learned.value = next
    saveLearned()
  }

  function removeRecords(ids: Id[]) {
    let now = Date.now()
    const used = new Set(Object.values(records.value).map(r => r.deletedAt).filter((at): at is number => !!at))
    while (used.has(now)) now++
    const removed = descendants(ids).filter(r => !r.deletedAt).map(r => r.id)
    updateRecords(new Map(removed.map(id => [id, { deletedAt: now }])))
    return prepareRecordChange(removed, (rows, hosts) => {
      const restore = new Set(removed.filter(id => editable(rows[id]) && rows[id]?.deletedAt === now))
      const fallback = Object.values(hosts).find(p => p.kind === 'inbox' && !p.deletedAt)
      const home = (r: Rec) => hosts[r.pageId] && !hosts[r.pageId]!.deletedAt ? r.pageId : fallback?.id
      const updates: Rec[] = []
      for (const id of restore) {
        const r = rows[id]!
        const pageId = home(r)
        if (!pageId) continue
        const parent = r.parentId && rows[r.parentId]
        const attached = parent && (restore.has(parent.id) ? home(parent) : !parent.deletedAt && parent.pageId) === pageId
        updates.push({ ...r, deletedAt: null, pageId, parentId: attached ? r.parentId : null })
      }
      return { updates }
    }, 'delete')
  }

  function restoreRecords(ids: Id[]) {
    const picked = new Set(ids)
    const depthOf = (id: Id) => {
      let depth = 0
      const seen = new Set<Id>([id])
      let p = records.value[id]?.parentId ?? null
      while (p && !seen.has(p)) {
        seen.add(p)
        depth++
        p = records.value[p]?.parentId ?? null
      }
      return depth
    }
    const roots = [...picked].filter((id) => {
      const rec = records.value[id]
      if (!rec?.deletedAt) return false
      const seen = new Set<Id>([id])
      let p = rec.parentId
      while (p && !seen.has(p)) {
        seen.add(p)
        if (picked.has(p) && records.value[p]?.deletedAt === rec.deletedAt) return false
        p = records.value[p]?.parentId ?? null
      }
      return true
    }).sort((a, b) => depthOf(a) - depthOf(b))

    const patches = new Map<Id, Partial<Rec>>()
    for (const id of roots) {
      const rec = records.value[id]
      if (!rec || patches.has(id)) continue
      const at = rec.deletedAt
      if (!at) continue
      const host = pages.value[rec.pageId]
      const targetPageId = host && !host.deletedAt ? rec.pageId : inbox.value.id
      const rehomed = targetPageId !== rec.pageId
      const parentRec = rec.parentId ? records.value[rec.parentId] : undefined
      const parentAlive = !!parentRec && (!parentRec.deletedAt || patches.has(parentRec.id)) && !rehomed
      for (const child of descendants([id])) {
        if (child.deletedAt !== at || patches.has(child.id)) continue
        const patch: Partial<Rec> = { deletedAt: null }
        if (rehomed) patch.pageId = targetPageId
        if (child.id === id && rec.parentId && !parentAlive) patch.parentId = null
        patches.set(child.id, patch)
      }
    }
    updateRecords(patches)
  }

  /** «Очистить купленное» (v22, N9): the ticked records a view shows go to Корзина at once, and «Отменить» brings them back */
  function clearDone(pageId: Id, viewId: Id) {
    const page = pages.value[pageId]
    const view = page?.views.find(v => v.id === viewId)
    const ids = page && view ? doneIn(recordsOf(pageId), view, page, leaving.value).map(r => r.id) : []
    return clearDoneIds(ids)
  }

  /** Clears a specific list of ticked records (used by the inline collapsible «Сделано» / «Куплено» section). */
  function clearDoneIds(ids: Id[]) {
    const valid = ids.filter(id => records.value[id]?.done && !records.value[id]?.deletedAt)
    return { count: valid.length, undo: removeRecords(valid) }
  }

  /** Gone for good: used by «Отменить» in a receipt and by automatic expiry */
  function purgeRecords(ids: Id[], writer?: SyncWriter) {
    if (!ids.length) return
    const all = new Set([...ids, ...descendants(ids, storedRecords.value).map(r => r.id)])
    for (const id of all) delete records.value[id]
    drop('records', [...all], writer)
  }

  function purgePages(ids: Id[], writer?: SyncWriter) {
    if (!ids.length) return
    const recs = Object.values(storedRecords.value).filter(r => ids.includes(r.pageId)).map(r => r.id)
    for (const id of ids) delete pages.value[id]
    drop('pages', ids, writer)
    purgeRecords(recs, writer)
  }

  /** The question covers only this snapshot, including nested and separately deleted children. */
  function preparePurge(item: typeof trash.value[number] | 'all') {
    const dataset = datasetId
    function scope(hosts: Record<Id, Page>, rows: Record<Id, Rec>) {
      const removed = Object.values(hosts).filter(p => p.deletedAt && (
        (item === 'all' && p.kind !== 'template')
        || (item !== 'all' && item.kind === 'page' && p.id === item.page.id && p.deletedAt === item.at)
      ))
      const pageIds = new Set(removed.map(p => p.id))
      const roots = Object.values(rows).filter(r => pageIds.has(r.pageId) || (r.deletedAt && (item === 'all'
        || (item.kind === 'record' && r.id === item.rec.id && r.deletedAt === item.at
          && hosts[r.pageId] && !hosts[r.pageId]?.deletedAt))))
      return {
        pages: Object.fromEntries(removed.map(p => [p.id, p])),
        records: Object.fromEntries(descendants(roots.map(r => r.id), rows).map(r => [r.id, r]))
      }
    }
    const expected = plain(scope(pages.value, records.value))
    const pageIds = Object.keys(expected.pages)
    const recordIds = Object.keys(expected.records)
    return async () => {
      if ((!pageIds.length && !recordIds.length) || dataset !== datasetId || !same(expected, scope(pages.value, records.value))) return false
      if (!storage.value) {
        purgePages(pageIds)
        purgeRecords(recordIds.filter(id => records.value[id]))
        return true
      }
      return datasetBatch(dataset, (here, batch) => {
        const hosts = Object.fromEntries(here.pages.map(p => [p.id, p]))
        const rows = Object.fromEntries(here.records.map(r => [r.id, r]))
        const current = scope(hosts, rows)
        if (!same(expected, current)) {
          // A delayed tab signal should not leave the next confirmation looking at stale rows.
          const affected = new Set([...pageIds, ...Object.keys(current.pages)])
          for (const id of new Set([...recordIds, ...Object.keys(current.records)])) {
            const row = rows[id]
            if (row) affected.add(row.pageId)
            if (!(id in waiting.value) && !same(records.value[id], row)) take('records', id, row)
          }
          for (const id of affected) if (!same(pages.value[id], hosts[id])) take('pages', id, hosts[id])
          return { result: false, learned: here.learned }
        }
        drop('pages', pageIds, batch.writer, batch)
        drop('records', recordIds, batch.writer, batch)
        return { result: true, learned: here.learned }
      })
    }
  }

  /** One startup cleanup, deferred for connected browsers until the first successful bucket read. */
  function purgeOld(writer?: SyncWriter) {
    if (!startupPurge) return false
    startupPurge = false
    const limit = Date.now() - TRASH_DAYS * 86400000
    const pagesDue = Object.values(pages.value).filter(p => p.deletedAt && p.deletedAt < limit)
    purgePages(pagesDue.map(p => p.id), writer)
    const recordsDue = Object.values(storedRecords.value).filter(r => r.deletedAt && r.deletedAt < limit)
    purgeRecords(recordsDue.map(r => r.id), writer)
    return pagesDue.length > 0 || recordsDue.length > 0
  }

  // sections

  /** A new section goes last, after `after`, or first when `after` is null */
  function createSection(name: string, after?: Id | null): Section {
    const list = sectionList.value
    const at = after === null ? 0 : after ? list.findIndex(x => x.id === after) + 1 : list.length
    const made = newSection(name, at)
    sections.value[made.id] = made
    const s = sections.value[made.id]!
    renumber([...list.slice(0, at), s, ...list.slice(at)])
    save('sections', s)
    return s
  }

  /** «Изменить порядок»: one step up or down */
  function moveSection(id: Id, by: -1 | 1) {
    const list = [...sectionList.value]
    const i = list.findIndex(x => x.id === id)
    const j = i + by
    if (i < 0 || j < 0 || j >= list.length) return
    ;[list[i], list[j]] = [list[j]!, list[i]!]
    renumber(list)
  }

  function renumber(list: Section[]) {
    list.forEach((x, i) => {
      if (x.order === i) return
      x.order = i
      save('sections', x)
    })
  }

  function updateSection(id: Id, patch: Partial<Section>) {
    const s = sections.value[id]
    if (!s) return
    Object.assign(s, patch)
    save('sections', s)
  }

  /**
   * Deleting a section keeps its pages: they move to «Мои страницы» (pages without a section). Returns the pages
   * moved and «Отменить», which brings the section back in its place with those pages, in their order (v22, G12)
   */
  function removeSection(id: Id): { pages: Id[], undo: () => void } {
    const section = sections.value[id]
    const moved = livePages.value.filter(p => p.sectionId === id).map(p => p.id)
    if (!section) return { pages: [], undo: () => {} }
    const kept = { ...section }
    const at = sectionList.value.findIndex(x => x.id === id)
    for (const pageId of moved) updatePage(pageId, { sectionId: null })
    delete sections.value[id]
    drop('sections', [id])
    return {
      pages: moved,
      undo: () => {
        if (sections.value[id]) return
        sections.value[id] = kept
        const back = sections.value[id]!
        const list = sectionList.value.filter(x => x.id !== id)
        renumber([...list.slice(0, at), back, ...list.slice(at)])
        save('sections', back)
        // A page moved elsewhere meanwhile stays where it was put
        for (const pageId of moved) if (pages.value[pageId] && !pages.value[pageId].sectionId) updatePage(pageId, { sectionId: id })
      }
    }
  }

  // journal

  function addEntry(entry: Entry): Entry {
    entries.value.push(entry)
    save('entries', entry)
    return entries.value[entries.value.length - 1]!
  }

  function updateEntry(id: Id, patch: Partial<Entry>) {
    const e = entries.value.find(x => x.id === id)
    if (!e) return
    Object.assign(e, patch)
    save('entries', e)
  }

  // whole database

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

  /** How this browser keeps the data: it goes through an import and «Удалить всё» */
  function keeping(): Partial<Settings> {
    const { copiedAt, copyHiddenAt, startedAt, persistAsked } = settings.value
    return { copiedAt, copyHiddenAt, startedAt, persistAsked }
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

  const UNDO_MARKS_TTL_MS = 24 * 60 * 60_000
  const UNDO_MARKS_CAP = 256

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

  /** Read the merge base under the write lock: a peer may have committed before its notification arrives. */
  async function datasetBatch<T>(
    expected: string | undefined,
    apply: (here: ImportData, batch: Staged) => { result: T, learned: Learned },
    opts: { readMarks?: boolean } = {}
  ) {
    if (!storage.value || storageError.value) throw new Error('Storage unavailable')
    const start = seq
    const current = () => !replacing && datasetId === expected && seq === start
    const publish: (() => void)[] = []
    const result = await storage.value.batch(async (writer, getMeta, getAll) => {
      const [id, pages, records, sections, words, deleted, times, marks] = await Promise.all([
        getMeta('datasetId'), getAll('pages'), getAll('records'), getAll('sections'),
        getMeta('learned'), getMeta('gone'), getMeta('stamps'),
        opts.readMarks ? getMeta('importUndo') : Promise.resolve(undefined)
      ])
      if (!current() || id !== expected || unsaved.value) throw new Error('Data changed during transaction')
      const here = { pages, records, sections, learned: (words as Learned | undefined) ?? {} }
      const saved = { ...noneGone(), ...deleted as Gone }
      const savedStamps = { settings: 0, learned: 0, ...times as Partial<Stamps> }
      for (const list of [pages, records, sections]) for (const x of list) see(x.updatedAt)
      for (const kind of SYNC_KINDS) for (const at of Object.values(saved[kind])) see(at)
      see(savedStamps.learned)

      const meta = new Map<string, unknown>()
      const changes = apply(here, { writer, gone: saved, meta, publish, marks: (marks as UndoMarks | undefined) ?? {} })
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

  function setCloud(meta: CloudMeta | null) {
    cloud.value = meta
    saveMeta('cloud', meta, true)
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
      const [connection, id, version, pages, records, sections, entries, meta] = await Promise.all([
        getMeta('cloud'), getMeta('datasetId'), getMeta('schemaVersion'),
        getAll('pages'), getAll('records'), getAll('sections'), getAll('entries'),
        Promise.all(['settings', 'learned', 'gone', 'stamps'].map(async key => [key, await getMeta(key)] as const))
      ])
      const saved = connection as CloudMeta | undefined
      if (!current() || id !== initial || !accept(saved)) return null
      const data = { pages, records, sections, entries }
      // A refused startup migration left the old shape on disk and the upgraded one in memory.
      const local = version === MIGRATION_VERSION ? data : migrateDataset(data, Number(version ?? 0)).data
      const latest = catchUpForSync(local, new Map(meta), saved?.system)
      return merge(writer, latest)
    }, beforeCommit)
  }

  async function syncIfCurrent(expected: CloudMeta, write: (writer: SyncWriter, latest: number) => void) {
    let change: Change | null = null
    let end = seq
    const endScope = beginTouchScope(end)
    try {
      const applied = await mergeBatch(saved => cloud.value === expected && same(saved, expected), (writer, latest) => {
        try {
          write(writer, latest)
          return true
        } finally {
          // The pull updates memory immediately. Keep its change list until the transaction commits.
          change = outgoing
          end = seq
        }
      })
      return applied === true && !replacing && cloud.value === expected
    } catch (e) {
      // Reload only the aborted writes. Anything the person changed since the pull wins.
      if (change) await receive(change, end)
      throw e
    } finally {
      endScope()
    }
  }

  async function patchCloud(expected: CloudMeta, patch: Partial<CloudMeta>) {
    const current = () => !replacing && !unsaved.value && cloud.value === expected
    if (!current() || !storage.value) return
    const next = { ...expected, ...patch }
    const saved = await storage.value.batch(async (writer, getMeta) => {
      const previous = await getMeta('cloud')
      if (!current() || !same(previous, expected)) return false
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
      learned: { at: stamps.value.learned, value: learned.value }
    }
  }

  /**
   * Changes to show in Settings. Journal lines ride along with the records they made and do not count twice.
   */
  function pendingAfter(since: number): { count: number, first: number | null } {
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
    add(stamps.value.settings)
    add(stamps.value.learned)
    return { count, first }
  }

  /** The latest stamp given here: a round trip marks what it sends with it */
  const clockNow = () => clock

  /** Stage a pull and, on first connect, any starter removals and renamed references before it.
   * Publishing separately lets a connection wait for commit without exposing a partial merge. */
  function writeRemote(m: Merged, writer: SyncWriter, first?: First) {
    const publish: ((pageMap?: Record<Id, Page>) => void)[] = []
    function put(kind: Kind, values: (Page | Rec | Section | Entry)[]) {
      if (!values.length) return
      writer.putMany(kind, values)
      publish.push((pageMap) => {
        for (const v of values) take(kind, v.id, plain(v), pageMap)
        tell(kind, values.map(v => v.id), true)
      })
    }
    function remove(kind: Kind, ids: Id[]) {
      if (!ids.length) return
      writer.delete(kind, ids)
      publish.push((pageMap) => {
        for (const id of ids) take(kind, id, undefined, pageMap)
        tell(kind, ids, true)
      })
    }
    if (first) {
      // Only remapped objects have a new identity. Starter removals are not permanent deletions.
      const here = (kind: Kind, id: Id) => kind === 'entries' ? entries.value.find(e => e.id === id) : (kind === 'pages' ? pages.value : kind === 'records' ? storedRecords.value : sections.value)[id]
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
    for (const [key, value] of meta) writer.setMeta(key, value)
    return () => {
      see(m.top)
      // The desktop composer reads inbox.id synchronously. Swap the page index once, keeping existing page objects.
      const targets = Object.values(first?.system ?? {})
      const nextPages = targets.length || m.take.pages.some(p => switchesPage(p.id, p)) ? { ...pages.value } : undefined
      for (const update of publish) update(nextPages)
      if (first && outgoing && targets.length) {
        // A destination already on disk need not be among the bucket's writes.
        outgoing.system = first.system
        const missing = targets.filter(id => !outgoing?.pages?.includes(id))
        if (missing.length) tell('pages', missing, true)
      }
      if (nextPages) publishPages(nextPages, first?.system)
      readMeta(meta)
      if (meta.size) tell('meta', [...meta.keys()], true)
      return m.settings?.value ?? null
    }
  }

  /** Ordinary pulls update memory immediately so trash expiration sees any restorations. */
  function takeRemote(m: Merged, writer: SyncWriter) {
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
    const localMeta = { settings: settings.value, stamps: stamps.value, learned: learned.value, gone: gone.value }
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
    return Math.max(latest, stamps.value.settings, stamps.value.learned)
  }

  /** Capture the dataset before the network probe. A wipe changes it even if sync was already off. */
  function beginConnect() {
    const initial = datasetId
    // A round trip may refresh the previous file's ETag and timestamps during the network probe.
    const identity = (m?: CloudMeta | null) => m ? [m.device, m.endpoint, m.region, m.bucket, m.keyId, m.secret] : null
    const previous = identity(cloud.value)
    return async (connection: Omit<CloudMeta, 'synced' | 'system'>, there: Side) => {
      const accept = (saved?: CloudMeta) => same(previous, identity(cloud.value)) && same(previous, identity(saved))
      const result = await mergeBatch(accept, (writer) => {
        const first = firstMerge({ ...side(), gone: plain(gone.value) }, there)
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
        const at = Math.max(clock, merged.top)
        const next = { ...connection, system: first.system, synced: merged.ahead ? 0 : at }
        writer.setMeta('cloud', next)
        return { publish, next, upload, at, added: first.added }
      }, { dataset: initial })
      if (!result) return null
      const theme = result.publish()?.theme
      cloud.value = result.next
      tell('meta', ['cloud'], true)
      return { theme, upload: result.upload, at: result.at, added: result.added }
    }
  }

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
    flush: () => storage.value?.flush() ?? Promise.resolve()
  }
})
