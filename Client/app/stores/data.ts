// Everything the user has, in memory, written through to IndexedDB on every change
import { defineStore } from 'pinia'
import { computed, ref, shallowReactive, shallowRef, toRaw } from 'vue'
import { isSystemPageKind, type BodyDoc, type Due, type Entry, type Id, type Page, type PageColor, type PropDef, type PropDisplay, type PropOption, type PropType, type Rec, type RecTemplate, type Section, type Settings, type StockConfig, type ViewDef } from '~/domain/types'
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
import { undoProps, type PropertyState } from '~/domain/propUndo'
import { addLeaving, doneIn, dropOrder, dropPlace, groupRecords, leavingWithStock, topOrder, withoutLeaving, type Group, type Leaving } from '~/domain/views'
import { purchaseStock } from '~/domain/stock'
import { buildQuickStart } from '~/domain/quickStart'
import { applyTemplate } from '~/domain/templates'
import { instantiatePageTemplate, snapshotPageAsTemplate, type BuiltinTemplateKey } from '~/domain/templateCatalog'
import { MIGRATION_VERSION, migrateDataset, migratePage, migrateRecord } from '~/domain/migrate'
import { convertValues, hasValue, isStockProperty, isSystemPropType, nextColor, orderFromListed, propKeys, propList, quantityProp } from '~/domain/props'
import { uid } from '~/domain/ids'
import { copyDoc, findTemplate } from '~/domain/recordTemplates'
import { retitle } from '~/domain/mention'
import { homeOrder } from '~/domain/homeOrder'
import { choosable } from '~/domain/picker'
import { departmentProp, departmentStem } from '~/domain/departmentMemory'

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

/** Fields that can change in another tab without anything to show on the record's page (the sync stamp among them) */
const QUIET_FIELDS = new Set(['openedAt', 'order', 'updatedAt'])

/** Same plain data, whatever the key order (a stored copy and Object.assign order keys differently) */
function same(a: unknown, b: unknown, top = false): boolean {
  if (a === b) return true
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false
  const x = a as Record<string, unknown>
  const y = b as Record<string, unknown>
  let count = 0
  for (const k of Object.keys(x)) {
    if (x[k] === undefined || (top && QUIET_FIELDS.has(k))) continue
    if (!same(x[k], y[k])) return false
    count++
  }
  for (const k of Object.keys(y)) {
    if (y[k] !== undefined && !(top && QUIET_FIELDS.has(k))) count--
  }
  return count === 0
}

/** Another tab's version goes into the object already on screen, so whatever holds that object keeps it */
function refill<T extends object>(here: T, value: T) {
  for (const k of Object.keys(here)) if (!(k in value)) delete (here as Record<string, unknown>)[k]
  Object.assign(here, value)
}

function into<T extends { id: Id }>(map: Record<Id, T>, id: Id, value: T | undefined) {
  const here = map[id]
  if (!value) delete map[id]
  else if (here) refill(here, value)
  else map[id] = value
}

/** Settings that follow the person to other devices (sync): every one but the connection and the keeping fields */
const LOCAL_SETTINGS = new Set<string>(['provider', 'apiKey', 'baseUrl', 'modelId', 'keyState', 'copiedAt', 'copyHiddenAt', 'startedAt', 'persistAsked'])

/** When settings and learned words last changed here (sync compares them as one thing each) */
interface Stamps {
  settings: number
  learned: number
}

/** How long a ticked row stays in its list before it leaves (Josh 28 Oct, 12) */
export const LEAVE_MS = 1500

/** Only fold the sample branches at creation. Reopening respects the user’s choice. */
function quickStartFolds(records: Rec[]): string[] {
  return [...new Set(records.flatMap(r => r.parentId ? ['record:' + r.parentId] : []))]
}

/** On a computer «Быстрый старт» points to the list on the right. */
const madeOnDesk = () => typeof window !== 'undefined' && !!window.matchMedia?.('(min-width: 56.25rem)').matches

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
    .filter(p => p.kind === 'page' && !p.sectionId && p.favorite === null)
    .sort((a, b) => b.createdAt - a.createdAt))

  /** The legacy order is the baseline until a person drags; favourites stay in their section's order. */
  function homePages(sectionId: Id | null): Page[] {
    const list = livePages.value.filter(p => p.sectionId === sectionId && (sectionId !== null || p.kind === 'page'))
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
  }

  async function restoreRecovery() {
    const db = storage.value
    const copy = recovery.value
    if (!db || !copy || copy.conflict || replacing || retrying || unsaved.value) return
    const { kind, value } = copy
    const key = `${kind}:${value.id}`
    const dataset = datasetId
    const start = seq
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
    try {
      const saved = await db.batch(async (writer, getMeta, getAll) => {
        if (await getMeta('datasetId') !== dataset) return null
        const written: [string, Edit, number, Map<Id, Id>?][] = []
        for (const key of keys) {
          const edit = edits.get(key)
          if (!edit || edit.conflict || edit.path) continue
          const { kind, id } = edit
          const [stored] = await getAll(kind, id)
          if (edits.get(key) !== edit) continue
          let value = (kind === 'pages' ? pages.value : records.value)[id]
          if (!value) continue
          if (edit.create ? !!stored : (!stored || stampOf(stored) !== edit.base)) {
            take(kind, id, stored)
            continue
          }
          let remapped: Map<Id, Id> | undefined
          if (kind === 'records') {
            const row = plain(value as Rec)
            const replaced = await committedSwitch(systemPagesOf(row), getMeta, getAll)
            if (edits.get(key) !== edit) continue
            if (!replaced) {
              remember(key, { ...edit, conflict: true })
              continue
            }
            if (replaced.size) {
              value = remapRecord(row, replaced)
              remapped = replaced
            }
          }
          writer.putMany(kind, [value])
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

  function saveMany(
    kind: Kind, values: (Page | Rec | Section | Entry)[], mode: Save | Publication = 'edit',
    systemEdit?: { pages: Map<Id, Page['kind']>, fields: (keyof Rec)[] }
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
        touched.set(key, ++seq)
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
      touched.set(`records:${row.id}`, ++seq)
      void writeInline(db, row)
      return
    } else if (db && kind === 'records' && mode === 'create' && values.length === 1) {
      const rec = values[0] as Rec
      creating.set(rec.id, null)
      const done = () => creating.delete(rec.id)
      void writeNewRecord(db, rec).then(done, done)
    } else if (db && kind === 'records' && (systemEdit || ids.some(id => creating.has(id)))) {
      // Filling a template or linking words can queue more writes before the initial put settles.
      const pending = ids.filter(id => creating.has(id))
      const copy = plain(values as Rec[])
      const dataset = datasetId
      seq++
      for (const id of ids) touched.set(`${kind}:${id}`, seq)
      void db.batch(async (writer, getMeta, getAll) => {
        if (await getMeta('datasetId') !== dataset) throw new Error('Data replaced before edit')
        for (const id of pending) if (!(await getAll('records', id)).length) throw new Error('Creation was refused')
        let replaced: Map<Id, Id> | undefined
        if (systemEdit) {
          const switched = await committedSwitch(systemEdit.pages, getMeta, getAll)
          if (!switched) return { ok: false as const }
          if (switched.size) {
            const row = copy[0]!
            const [saved] = await getAll('records', row.id)
            if (!saved || (saved.deletedAt && row.deletedAt !== null) || stampOf(saved) !== bases[0]) return { ok: false as const, saved }
            if (saved.pageId !== (switched.get(row.pageId) ?? row.pageId)) return { ok: false as const, saved }
            const fields = Object.fromEntries(systemEdit.fields.map(k => [k, row[k]]))
            copy[0] = remapRecord({ ...saved, ...fields, updatedAt: row.updatedAt }, switched)
            replaced = switched
          }
        }
        writer.putMany(kind, copy)
        return { ok: true as const, replaced }
      }, undefined, { kinds: [kind], ids }, (ok, res) => {
        const written = ok && !!res?.ok
        settled(written, res?.ok === false)
        if (written) {
          if (res?.replaced?.size) {
            const row = records.value[copy[0]!.id]
            if (row) Object.assign(row, remapRecord(plain(row), res.replaced))
          }
          sync?.post({ [kind]: ids })
          if (mode !== 'visit') changed()
        } else if (res?.ok === false && res.saved !== undefined) {
          const id = copy[0]!.id
          if (id === holding.value || id in waiting.value) waiting.value[id] = res.saved
        }
      }).catch(() => {})
      return
    } else void db?.putMany(kind, values, settled)
    tell(kind, ids)
    if (mode !== 'visit') changed()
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
  /** Counts this tab's writes; a read for another tab that started before a write here yields to it */
  let seq = 0
  const touched = new Map<string, number>()

  /** Who wants to know of the person's changes in this tab (sync runs 2 s after one) */
  const listeners = new Set<() => void>()
  function onChange(fn: () => void) {
    listeners.add(fn)
    return () => listeners.delete(fn)
  }
  const changed = () => listeners.forEach(fn => fn())

  function tell(kind: Kind | 'meta', ids: Id[], remote = false) {
    seq++
    for (const id of ids) touched.set(`${kind}:${id}`, seq)
    if (!sync) return
    if (!outgoing) {
      const change: Change = outgoing = remote ? { remote: true } : {}
      // One message per task, sent when the writes made in it are stored
      queueMicrotask(() => {
        outgoing = null
        void storage.value?.flush().then(() => sync?.post(change))
      })
    } else if (!remote) {
      delete outgoing.remote
    }
    outgoing[kind] = [...(outgoing[kind] ?? []), ...ids]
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
  }

  function take(kind: Kind, id: Id, value: Page | Rec | Section | Entry | undefined, pageMap = pages.value) {
    see(value?.updatedAt)
    const key = `${kind}:${id}`
    const edit = edits.get(key)
    if (edit) {
      if (!value || stampOf(value) !== edit.base) {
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
      pendingCopies.value = copies.load()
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

  /** Populates a page with the interactive 3-view «Быстрый старт» showcase */
  function applyQuickStart(id: Id): Page | null {
    const page = pages.value[id]
    if (!page || page.deletedAt || page.kind !== 'page') return null
    const was = page.title
    const shopPage = livePages.value.find(p => p.id !== id && (p.template === 'shop' || p.title.trim().toLowerCase() === 'покупки'))
    const todoPage = livePages.value.find(p => p.id !== id && (p.template === 'todo' || p.title.trim().toLowerCase() === 'задачи'))
    const now = Date.now()
    const built = buildQuickStart(id, {
      now,
      desk: madeOnDesk(),
      seed: false,
      title: page.title.trim() ? page.title : 'Быстрый старт',
      shopPage,
      todoPage
    })
    // Backdate newly applied Quick Start rows past the 5 s fresh window so they never flash as "just added"
    for (const r of built.records) r.addedAt = Math.min(r.addedAt, now) - 10_000
    Object.assign(page, built.patch, { autoGlyph: false, seenAt: now })
    for (const r of built.records) records.value[r.id] = r
    save('pages', page)
    saveMany('records', built.records, 'create')
    setSettings({ folded: [...settings.value.folded, ...quickStartFolds(built.records)] })
    if (page.title !== was) follow(id, was, page.title)
    return page
  }

  /** Saves an existing user page as a reusable gallery template (`kind: 'template'`). */
  function savePageAsTemplate(
    pageId: Id,
    opts: { title?: string, hint?: string, includeRecords?: boolean } = {}
  ): Page | null {
    const source = pages.value[pageId]
    if (!source || source.deletedAt || source.kind !== 'page') return null
    const tpl = snapshotPageAsTemplate(source, recordsOf(pageId), subitemsOf, {
      title: opts.title ?? source.title,
      hint: opts.hint,
      includeRecords: opts.includeRecords
    })
    pages.value[tpl.id] = tpl
    save('pages', tpl, 'create')
    return pages.value[tpl.id]!
  }

  /** Renames or updates the gallery description of a user page template. */
  function updatePageTemplate(id: Id, patch: { title?: string, templateHint?: string }): Page | null {
    const tpl = pages.value[id]
    if (!tpl || tpl.deletedAt || tpl.kind !== 'template') return null
    const next: Partial<Page> = {}
    if (patch.title !== undefined) {
      const trimmed = patch.title.trim()
      if (!trimmed) return null
      next.title = trimmed
    }
    if (patch.templateHint !== undefined) {
      const trimmed = patch.templateHint.trim()
      next.templateHint = trimmed || undefined
    }
    Object.assign(tpl, next)
    save('pages', tpl, 'edit')
    return tpl
  }

  /** Soft-deletes a user page template (excluded from Trash UI; syncs tombstones via S3 and supports undo). */
  function removePageTemplate(id: Id): { undo: () => void } | null {
    const tpl = pages.value[id]
    if (!tpl || tpl.deletedAt || tpl.kind !== 'template') return null
    tpl.deletedAt = Date.now()
    save('pages', tpl, 'edit')
    return {
      undo: () => {
        const cur = pages.value[id]
        if (!cur || !cur.deletedAt || cur.kind !== 'template') return
        cur.deletedAt = null
        save('pages', cur, 'edit')
      }
    }
  }

  /** Creates a new page or populates an existing blank page from any built-in or user template. */
  function createFromPageTemplate(
    source: { builtin: BuiltinTemplateKey } | { templateId: Id },
    opts: { targetPageId?: Id, sectionId?: Id | null } = {}
  ): Page | null {
    const now = Date.now()
    if ('builtin' in source) {
      if (source.builtin === 'quick-start') {
        if (opts.targetPageId) return applyQuickStart(opts.targetPageId)
        const base = makePage({ sectionId: opts.sectionId ?? null }, livePages.value)
        const shopPage = livePages.value.find(p => p.template === 'shop' || p.title.trim().toLowerCase() === 'покупки')
        const todoPage = livePages.value.find(p => p.template === 'todo' || p.title.trim().toLowerCase() === 'задачи')
        const built = buildQuickStart(base.id, {
          now,
          desk: madeOnDesk(),
          seed: false,
          title: 'Быстрый старт',
          shopPage,
          todoPage
        })
        for (const r of built.records) r.addedAt = Math.min(r.addedAt, now) - 10_000
        const page: Page = { ...base, ...built.patch, autoGlyph: false, seenAt: now }
        pages.value[page.id] = page
        for (const r of built.records) records.value[r.id] = r
        save('pages', page, 'create')
        saveMany('records', built.records, 'create')
        setSettings({ folded: [...settings.value.folded, ...quickStartFolds(built.records)] })
        return pages.value[page.id]!
      }
      if (opts.targetPageId) {
        const target = pages.value[opts.targetPageId]
        if (!target || target.deletedAt || target.kind !== 'page') return null
        const was = target.title
        Object.assign(target, applyTemplate(target, source.builtin), { autoGlyph: false, seenAt: now })
        save('pages', target, 'edit')
        if (target.title !== was) follow(target.id, was, target.title)
        return target
      }
      const base = makePage({ sectionId: opts.sectionId ?? null }, livePages.value)
      const page: Page = { ...base, ...applyTemplate(base, source.builtin), autoGlyph: false, seenAt: now }
      pages.value[page.id] = page
      save('pages', page, 'create')
      return pages.value[page.id]!
    }

    const tpl = pages.value[source.templateId]
    if (!tpl || tpl.deletedAt || tpl.kind !== 'template') return null
    if (opts.targetPageId) {
      const target = pages.value[opts.targetPageId]
      if (!target || target.deletedAt || target.kind !== 'page') return null
      const was = target.title
      const { patch, records: created } = instantiatePageTemplate(tpl, target.id, { title: target.title, now })
      Object.assign(target, patch)
      for (const r of created) records.value[r.id] = r
      save('pages', target, 'edit')
      if (created.length) saveMany('records', created, 'create')
      if (target.title !== was) follow(target.id, was, target.title)
      return target
    }
    const base = makePage({ sectionId: opts.sectionId ?? null }, livePages.value)
    const { patch, records: created } = instantiatePageTemplate(tpl, base.id, { now })
    const page: Page = { ...base, ...patch }
    pages.value[page.id] = page
    for (const r of created) records.value[r.id] = r
    save('pages', page, 'create')
    if (created.length) saveMany('records', created, 'create')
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

  /** Move relative to a page in the destination; only the two affected lists get positions. */
  function placeHomePage(id: Id, sectionId: Id | null, before: Id | null) {
    const page = pages.value[id]
    if (!page || page.deletedAt || page.kind !== 'page' || (sectionId !== null && !sections.value[sectionId])) return null
    const from = page.sectionId
    const source = homePages(from)
    const target = from === sectionId ? source : homePages(sectionId)
    const dest = target.filter(p => p.id !== id)
    const index = before === null ? dest.length : dest.findIndex(p => p.id === before)
    if (index < 0) return null
    dest.splice(index, 0, page)
    if (from === sectionId && source.every((p, i) => p.id === dest[i]?.id)) return null
    const affected = (from === sectionId ? dest : [...source.filter(p => p.id !== id), ...dest]).filter(p => p.kind === 'page')
    const old = affected.map(p => ({ id: p.id, sectionId: p.sectionId, homeOrder: p.homeOrder ? { ...p.homeOrder } : undefined }))
    const write = (list: Page[], section: Id | null) => list.forEach((p, position) => {
      if (p.kind !== 'page') return
      if (p.sectionId === section && p.homeOrder?.sectionId === section && p.homeOrder.position === position && p.homeOrder.importGroup === undefined) return
      updatePage(p.id, { sectionId: section, homeOrder: { sectionId: section, position } })
    })
    if (from !== sectionId) write(source.filter(p => p.id !== id), from)
    write(dest, sectionId)
    const written = new Map(affected.map(p => [p.id, { sectionId: p.sectionId, homeOrder: p.homeOrder ? { ...p.homeOrder } : undefined }]))
    return {
      from,
      undo: () => {
        for (const previous of old) {
          const current = pages.value[previous.id]
          const after = written.get(previous.id)!
          if (previous.sectionId === after.sectionId && previous.homeOrder?.sectionId === after.homeOrder?.sectionId
            && previous.homeOrder?.position === after.homeOrder?.position && previous.homeOrder?.importGroup === after.homeOrder?.importGroup) continue
          if (!current || current.deletedAt || current.sectionId !== after.sectionId
            || current.homeOrder?.sectionId !== after.homeOrder?.sectionId || current.homeOrder?.position !== after.homeOrder?.position
            || current.homeOrder?.importGroup !== after.homeOrder?.importGroup) continue
          updatePage(previous.id, { sectionId: previous.sectionId, homeOrder: previous.homeOrder })
        }
      }
    }
  }

  function removePage(id: Id) {
    const page = pages.value[id]
    if (!page || page.kind !== 'page') return
    updatePage(id, { deletedAt: Date.now(), favorite: null })
  }

  function restorePage(id: Id) {
    updatePage(id, { deletedAt: null })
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

  // properties: one ordered list with Срок and Заметка (domain/props.ts). Renaming, colours, order and adding are
  // light and apply at once; what loses values (an option, a type change, the property) returns an undo that
  // brings back the property, its options and values that have not changed since

  /** Every record of a page, in Корзина too, so a value comes back with a record restored later */
  const allOf = (pageId: Id) => Object.values(records.value).filter(r => r.pageId === pageId)

  /** How many records show a value of a property (or of one of its options) */
  function propUsage(pageId: Id, propIds: Id[], optionId?: Id): number {
    return liveRecords.value.filter(r => r.pageId === pageId && propIds.some(id => optionId ? r.values[id] === optionId : hasValue(r.values[id]))).length
  }

  /** Keep only the projected fields for undo, including unchanged cells like an explicit false. */
  function propertyUndo(pageId: Id, propIds: Id[], before: PropertyState, after: PropertyState) {
    return prepareRecordChange([...before.values.keys()], (rows, hosts) =>
      undoProps(propIds, before, after, hosts[pageId], rows, editable, same), { pageId, action: 'undo' })
  }

  /** Change the schema and every affected cell together. */
  async function changeProps(page: Page, propIds: Id[], patch: PropertyState['page'],
    affects: (row: Rec) => boolean, converted?: Map<Id, Rec['values'][string]>) {
    const pageId = page.id
    const expected = plain(page)
    const recordsHere = allOf(pageId)
    const affected = new Map(recordsHere.filter(affects).map(r => [r.id, plain(r)]))
    const { props, views, propOrder, templates, quantityPropId } = expected
    const before: PropertyState = { page: { props, views, propOrder, templates, quantityPropId }, values: new Map() }
    if (quantityPropId && !quantityProp({ ...expected, ...patch })) patch.quantityPropId = undefined
    for (const r of recordsHere) {
      before.values.set(r.id, Object.fromEntries(propIds.filter(id => id in r.values).map(id => [id, r.values[id]!])))
    }
    const after: PropertyState = { page: plain({ ...before.page, ...patch }), values: new Map(before.values) }
    const commit = prepareRecordChange([...affected.keys()], (rows, hosts) => {
      const saved = hosts[pageId]
      const current = Object.values(rows).filter(r => r.pageId === pageId && affects(r))
      // A visit can change the timestamps. Keep them and the latest record ordering from disk.
      if (!saved || saved.deletedAt || !same(saved, { ...expected, seenAt: saved.seenAt, openedAt: saved.openedAt })
        || current.length !== affected.size || current.some(r => !editable(r) || !same(r, affected.get(r.id), true))) {
        const ids = new Set([...affected.keys(), ...current.map(r => r.id)])
        refreshSelection(ids, new Set([pageId]), rows, hosts)
        return { updates: [], complete: false }
      }
      const updates = current.map((row) => {
        const values = { ...row.values }
        for (const id of propIds) delete values[id]
        const next = converted?.get(row.id)
        const cells = hasValue(next) ? { [propIds[0]!]: next } : {}
        after.values.set(row.id, cells)
        return { ...row, values: Object.assign(values, cells) }
      })
      return { page: { ...saved, ...patch }, updates, complete: true }
    }, { pageId, action: 'edit' })
    if (!await commit()) return null
    return propertyUndo(pageId, propIds, before, after)
  }

  /** A new property goes after the page's own ones, before Срок and Заметка */
  function addProp(pageId: Id, init: Omit<PropDef, 'id'>): PropDef | null {
    const page = pages.value[pageId]
    if (!page) return null
    if (isSystemPropType(init.type) && page.props.some(p => p.type === init.type)) return null
    const prop: PropDef = { ...init, id: uid('f') }
    const next = { ...page, props: [...page.props, prop] }
    updatePage(pageId, { props: next.props, propOrder: propKeys(next) })
    return prop
  }

  /** Light edits: the name, the options (names, colours, order, a new empty one) */
  function updateProp(pageId: Id, propId: Id, patch: Partial<Omit<PropDef, 'id'>>) {
    const page = pages.value[pageId]
    if (!page) return
    const prop = page.props.find(p => p.id === propId)
    if (prop && isStockProperty(page, propId) && 'type' in patch && patch.type !== prop.type) {
      const { type: _type, ...safe } = patch
      if (!Object.keys(safe).length) return
      patch = safe
    }
    const props = page.props.map(p => p.id === propId ? { ...p, ...patch } : p)
    // Pin an older page's counter before its original name disappears.
    const pin = patch.name !== undefined && patch.name !== prop?.name && quantityProp(page)?.id === propId
    if (pin || page.quantityPropId === propId) {
      const quantityPropId = quantityProp({ ...page, props, quantityPropId: propId })?.id
      updatePage(pageId, { props, quantityPropId })
    } else updatePage(pageId, { props })
  }

  function setPropDisplay(pageId: Id, key: Id, display: PropDisplay) {
    if (key === 'due') updatePage(pageId, { dueDisplay: display })
    else updateProp(pageId, key, { display })
  }

  /** Reorders «Свойства», Срок and Заметка included; `to` is the place in the list as it shows (without «Норма») */
  function moveProp(pageId: Id, key: Id, to: number) {
    const page = pages.value[pageId]
    if (!page) return
    const listed = propList(page).map(p => p.key).filter(k => k !== key)
    listed.splice(Math.max(0, Math.min(to, listed.length)), 0, key)
    const order = orderFromListed(page, listed)
    // The page's own list follows, so groups and Доска columns read the same order
    const props = [...page.props].sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id))
    updatePage(pageId, { props, propOrder: order })
  }

  /** Creates a new option on a select property (reusing an existing case-insensitive match) for inline pickers. */
  function addPropOption(pageId: Id, propId: Id, rawName: string, color?: PageColor): PropOption | null {
    const page = pages.value[pageId]
    const prop = page?.props.find(p => p.id === propId && p.type === 'select')
    const clean = rawName.trim()
    if (!page || !prop || !clean) return null
    const existing = (prop.options ?? []).find(o => o.name.trim().toLowerCase() === clean.toLowerCase())
    if (existing) return existing
    const list = prop.options ?? []
    const option: PropOption = { id: uid('o'), name: clean, color: color ?? nextColor(list) }
    updateProp(pageId, propId, { options: [...list, option] })
    return option
  }

  /** Toggles completion checkboxes on a page cleanly without trapping done records invisible. */
  function setPageHasDone(pageId: Id, hasDone: boolean) {
    const page = pages.value[pageId]
    if (!page || page.kind !== 'page' || page.hasDone === hasDone) return
    if (hasDone) {
      // Add default open filter to the primary unfiltered list view so completed items fold into «Сделано»
      const views = page.views.map((v, i) => (i === 0 && v.layout === 'list' && !v.filter.length)
        ? { ...v, filter: [{ field: 'done' as const, op: 'is' as const, value: false }] }
        : v)
      updatePage(pageId, { hasDone: true, views })
    } else {
      // Remove done filters so previously ticked records stay visible when checkboxes are switched off
      const views = page.views.map(v => ({ ...v, filter: v.filter.filter(f => f.field !== 'done') }))
      updatePage(pageId, { hasDone: false, views })
    }
  }

  /** Patches one view on a page through a single clean write path. */
  function updateView(pageId: Id, viewId: Id, patch: Partial<ViewDef>) {
    const page = pages.value[pageId]
    if (!page) return
    updatePage(pageId, { views: page.views.map(v => v.id === viewId ? { ...v, ...patch } : v) })
  }

  /** Deleting an option: records and templates that had it lose the value */
  async function removeOption(pageId: Id, propId: Id, optionId: Id) {
    const page = pages.value[pageId]
    const prop = page?.props.find(p => p.id === propId)
    if (!page || !prop?.options?.some(o => o.id === optionId)) return null
    const count = propUsage(pageId, [propId], optionId)
    const templates = page.templates?.map((t) => {
      if (!t.values || t.values[propId] !== optionId) return t
      const { [propId]: _old, ...rest } = t.values
      return { ...t, values: Object.keys(rest).length ? rest : undefined }
    })
    const undo = await changeProps(page, [propId], {
      props: page.props.map(p => p.id === propId ? { ...p, options: (p.options ?? []).filter(o => o.id !== optionId) } : p),
      ...(templates ? { templates } : {}),
      views: page.views.map((v) => {
        const selected = v.selectFilters?.[propId]
        const selectFilters = selected?.includes(optionId) ? { ...v.selectFilters } : v.selectFilters
        if (selected?.includes(optionId) && selectFilters) {
          const remaining = selected.filter(id => id !== optionId)
          if (remaining.length) selectFilters[propId] = remaining
          else delete selectFilters[propId]
        }
        const filter = v.filter.filter(f => !(f.field === propId && f.op === 'is' && f.value === optionId))
        return { ...v, ...(selectFilters ? { selectFilters } : {}), filter }
      })
    }, r => r.values[propId] === optionId)
    return undo && { count, undo }
  }

  /** A type change converts what it can; a grouping by a property that is no longer «Выбор» falls back to «Без групп» */
  async function retypeProp(pageId: Id, propId: Id, type: PropType) {
    const page = pages.value[pageId]
    const prop = page?.props.find(p => p.id === propId)
    if (!page || !prop || prop.type === type || isStockProperty(page, propId)) return null
    if (isSystemPropType(type) && page.props.some(p => p.id !== propId && p.type === type)) return null
    const entries = allOf(pageId).map(r => [r.id, r.values[propId] ?? null] as [Id, Rec['values'][string]])
    const tplPrefix = '__tpl:'
    const tplEntries = (page.templates ?? [])
      .filter(t => t.values && propId in t.values)
      .map(t => [`${tplPrefix}${t.id}`, t.values![propId] ?? null] as [Id, Rec['values'][string]])
    const out = convertValues(prop, type, [...entries, ...tplEntries], Date.now(), () => uid('o'))
    const templates = page.templates?.map((t) => {
      if (!t.values || !(propId in t.values)) return t
      const converted = isSystemPropType(type) ? null : out.values.get(`${tplPrefix}${t.id}`)
      const { [propId]: _old, ...rest } = t.values
      const nextValues = hasValue(converted) ? { ...rest, [propId]: converted! } : rest
      return { ...t, values: Object.keys(nextValues).length ? nextValues : undefined }
    })
    const filtersRemoved = type === 'select' ? 0 : page.views.filter(v => (v.selectFilters?.[propId]?.length ?? 0) > 0).length
    const live = new Set(liveRecords.value.map(r => r.id))
    const undo = await changeProps(page, [propId], {
      props: page.props.map(p => p.id === propId ? out.prop : p),
      ...(templates ? { templates } : {}),
      // A filter on one value no longer matches anything; «пусто» and «не пусто» still mean the same
      views: page.views.map((v) => {
        const selectFilters = v.selectFilters && { ...v.selectFilters }
        if (type !== 'select' && selectFilters) delete selectFilters[propId]
        const dropSummary = v.summary?.propId === propId && type !== 'number'
        return {
          ...v,
          ...(selectFilters ? { selectFilters } : {}),
          ...(dropSummary ? { summary: null } : {}),
          filter: v.filter.filter(f => f.field !== propId || f.op === 'empty' || f.op === 'notEmpty'),
          groupBy: v.groupBy === propId && type !== 'select' ? null : v.groupBy
        }
      })
    }, r => hasValue(r.values[propId]), out.values)
    return undo && { dropped: out.dropped.filter(id => live.has(id)).length, filtersRemoved, undo }
  }

  /** A property leaves with every value it had (a number takes its «Норма» along) and with its place in the views */
  async function removeProp(pageId: Id, propId: Id) {
    const page = pages.value[pageId]
    const prop = page?.props.find(p => p.id === propId)
    if (!page || !prop) return null
    const ids = [propId, ...(prop.normProp ? [prop.normProp] : [])]
    if (ids.some(id => isStockProperty(page, id))) return null
    const count = propUsage(pageId, ids)
    const templates = page.templates?.map((t) => {
      if (!t.values || !ids.some(id => id in t.values!)) return t
      const rest = { ...t.values }
      for (const id of ids) delete rest[id]
      return { ...t, values: Object.keys(rest).length ? rest : undefined }
    })
    const undo = await changeProps(page, ids, {
      props: page.props.filter(p => !ids.includes(p.id)),
      propOrder: page.propOrder?.filter(k => !ids.includes(k)),
      ...(templates ? { templates } : {}),
      views: page.views.map((v) => {
        const selectFilters = v.selectFilters && { ...v.selectFilters }
        if (selectFilters) for (const id of ids) delete selectFilters[id]
        const hiddenCols = v.hiddenCols?.filter(k => !ids.includes(k))
        const dropSort = v.sortProp && ids.includes(v.sortProp)
        const dropSummary = v.summary && ids.includes(v.summary.propId)
        return {
          ...v,
          ...(selectFilters ? { selectFilters } : {}),
          ...(hiddenCols ? { hiddenCols } : {}),
          ...(v.emptyCounters ? { emptyCounters: v.emptyCounters.filter(k => !ids.includes(k)) } : {}),
          ...(dropSort ? { sortProp: undefined, sortDir: undefined } : {}),
          ...(dropSummary ? { summary: null } : {}),
          shown: v.shown.filter(k => !ids.includes(k)),
          filter: v.filter.filter(f => !ids.includes(f.field)),
          groupBy: v.groupBy === propId ? null : v.groupBy
        }
      })
    }, r => ids.some(id => id in r.values))
    return undo && { count, undo }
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

  /** Unlike byParent, include trash. Build once when inspecting multiple branches. */
  function allChildren(source: Record<Id, Rec>) {
    const children = new Map<Id, Rec[]>()
    for (const rec of Object.values(source)) {
      if (!rec.parentId) continue
      const list = children.get(rec.parentId) ?? []
      list.push(rec)
      children.set(rec.parentId, list)
    }
    return children
  }

  // Selection previews and the action share the same index, including children in trash.
  const childrenByParent = computed(() => allChildren(records.value))

  /** Walk all descendants, including trash, independently of object insertion order. */
  function descendants(ids: Id[], source = records.value, children = source === records.value ? childrenByParent.value : allChildren(source)): Rec[] {
    const seen = new Set<Id>()
    const result: Rec[] = []
    const queue = [...ids]
    for (let i = 0; i < queue.length; i++) {
      const id = queue[i]!
      if (seen.has(id)) continue
      seen.add(id)
      const rec = source[id]
      if (!rec) continue
      result.push(rec)
      for (const child of children.get(id) ?? []) queue.push(child.id)
    }
    return result
  }

  function recordScope(ids: Id[]) {
    const rows = descendants(ids)
    return { total: rows.length, trashed: rows.filter(r => r.deletedAt).length }
  }

  /** Uses cached `byParent` index (O(subtree) instead of O(all records)) so ListLayout renders stay O(rows). */
  function canPlaceSubtree(id: Id, parentId: Id | null) {
    const rec = records.value[id]
    const parent = parentId ? records.value[parentId] : null
    if (!rec || rec.deletedAt || (parentId && (!parent || parent.deletedAt || parent.pageId !== rec.pageId))) return false
    let depth = 0
    const ancestors = new Set<Id>()
    for (let at = parent; at; at = at.parentId ? records.value[at.parentId] : undefined) {
      if (ancestors.has(at.id) || at.deletedAt || at.pageId !== rec.pageId) return false
      ancestors.add(at.id)
      depth++
      if (at.parentId && !records.value[at.parentId]) return false
    }
    const map = byParent.value
    let maxSub = 0
    const seen = new Set<Id>([id])
    const queue: [Id, number][] = [[id, 0]]
    for (let i = 0; i < queue.length; i++) {
      const [cur, d] = queue[i]!
      if (d > maxSub) maxSub = d
      for (const child of map.get(cur) ?? []) {
        if (child.id === parentId) return false
        if (seen.has(child.id)) continue
        seen.add(child.id)
        queue.push([child.id, d + 1])
      }
    }
    return depth + maxSub <= 2
  }

  /** Change a subtree's parent and position without creating cycles or a fourth list level. */
  function placeSubtree(id: Id, parentId: Id | null, index: number) {
    const rec = records.value[id]
    if (!rec || !canPlaceSubtree(id, parentId)) return null
    const siblings = (parentId ? subitemsOf(parentId) : recordsOf(rec.pageId))
      .filter(r => r.id !== id).sort((a, b) => a.order - b.order)
    const at = Math.max(0, Math.min(index, siblings.length))
    const before = siblings[at - 1]
    const after = siblings[at]
    const order = before && after ? (before.order + after.order) / 2 : before ? before.order + 1 : after ? after.order - 1 : 0
    const previous = { parentId: rec.parentId, order: rec.order }
    updateRecord(id, { parentId, order })
    return {
      undo: () => {
        if (canPlaceSubtree(id, previous.parentId)) updateRecord(id, previous)
      }
    }
  }

  /** Apply the other visible rows' positions only after validating the drop. Check all of them before undo. */
  function applyDropOrder(pageId: Id, viewId: Id, moved: Id, { positions, previousSort }: ReturnType<typeof dropOrder>) {
    const changes: { id: Id, parentId: Id | null, before: number, after: number }[] = []
    for (const [id, after] of positions) {
      const other = records.value[id]
      if (!other || id === moved || other.order === after) continue
      changes.push({ id, parentId: other.parentId, before: other.order, after })
      updateRecord(id, { order: after })
    }
    if (previousSort) updateView(pageId, viewId, { sort: 'manual', sortProp: undefined, sortDir: undefined })

    function conflict() {
      return changes.some((change) => {
        const other = records.value[change.id]
        return !other || !!other.deletedAt || other.pageId !== pageId || other.parentId !== change.parentId || other.order !== change.after
      })
    }
    function restore() {
      for (const change of changes) updateRecord(change.id, { order: change.before })
      if (!previousSort) return true
      const page = pages.value[pageId]
      if (!page || (previousSort.sortProp && !page.props.some(p => p.id === previousSort.sortProp))) return false
      const current = page.views.find(v => v.id === viewId)
      if (current?.sort === 'manual' && !current.sortProp && !current.sortDir) {
        updateView(pageId, viewId, previousSort)
        return true
      }
      return current?.sort === previousSort.sort && current.sortProp === previousSort.sortProp && current.sortDir === previousSort.sortDir
    }
    return { conflict, restore }
  }

  /** A tree drop in a view: parent, group and manual order are one undoable action. */
  function placeTreeRecord(pageId: Id, viewId: Id, groups: Group[], id: Id, parentId: Id | null, groupKey: string, index: number, now: number) {
    const page = pages.value[pageId]
    const view = page?.views.find(v => v.id === viewId)
    const rec = records.value[id]
    const targetGroup = groups.find(g => g.key === groupKey)
    if (!page || !view || !rec || rec.pageId !== pageId || !targetGroup || !canPlaceSubtree(id, parentId)) return { ok: false as const, reason: 'invalid' as const }
    function rootOf(r: Rec): Rec | undefined {
      const seen = new Set<Id>()
      let current = r
      while (current.parentId) {
        if (seen.has(current.id)) return
        seen.add(current.id)
        const parent = records.value[current.parentId]
        if (!parent || parent.deletedAt || parent.pageId !== pageId) return
        current = parent
      }
      return current
    }
    const originalRoot = rootOf(rec)
    const sourceGroup = originalRoot && groups.find(g => g.records.some(r => r.id === originalRoot.id))
    const targetRoot = parentId ? rootOf(records.value[parentId]!) : undefined
    if (!sourceGroup || (parentId && (!targetRoot || !targetGroup.records.some(r => r.id === targetRoot.id)))) return { ok: false as const, reason: 'invalid' as const }
    if (view.groupBy === 'due' && groupRecords([rec], 'due', page, now)[0]?.key !== groupKey) return { ok: false as const, reason: 'due-group' as const }
    const prop = page.props.find(p => p.id === view.groupBy && p.type === 'select')
    if (sourceGroup.key !== groupKey && !prop && view.groupBy !== 'due') return { ok: false as const, reason: 'invalid' as const }
    const plan = dropOrder(view, groups, index)
    const orderOf = (r: Rec) => plan.positions.get(r.id) ?? r.order
    const siblings = (parentId ? subitemsOf(parentId) : targetGroup.records).filter(r => r.id !== id)
    const at = Math.max(0, Math.min(index, siblings.length))
    const before = siblings[at - 1]
    const after = siblings[at]
    // Child lists are always manual; visible roots take their current sorted order when the view becomes manual.
    const beforeOrder = before && (parentId ? before.order : orderOf(before))
    const afterOrder = after && (parentId ? after.order : orderOf(after))
    let order = 0
    if (beforeOrder !== undefined && afterOrder !== undefined) order = beforeOrder + (afterOrder - beforeOrder) / 2
    else if (beforeOrder !== undefined) order = beforeOrder + 1
    else if (afterOrder !== undefined) order = afterOrder - 1
    if (!Number.isFinite(order) || (beforeOrder !== undefined && order <= beforeOrder) || (afterOrder !== undefined && order >= afterOrder)) return { ok: false as const, reason: 'order-conflict' as const }
    const old = { parentId: rec.parentId, order: rec.order, hasGroup: !!prop && Object.hasOwn(rec.values, prop.id), group: prop ? rec.values[prop.id] : undefined }
    const oldOption = prop?.options?.some(option => option.id === old.group) ?? false
    const nextGroup = prop && (parentId === null || sourceGroup.key !== groupKey) ? (groupKey === 'none' ? null : groupKey) : undefined
    const changeGroup = !!prop && nextGroup !== undefined && (!old.hasGroup || old.group !== nextGroup)
    const ordering = applyDropOrder(pageId, viewId, id, plan)
    updateRecord(id, { parentId, order, ...(changeGroup && prop ? { values: { ...rec.values, [prop.id]: nextGroup! } } : {}) })
    const undoDepartment = changeGroup && prop ? teachDepartment(id, prop.id, old.group, nextGroup) : undefined
    const departmentVersion = changeGroup && prop && departmentProp(page)?.id === prop.id ? { stamp: page.updatedAt } : undefined
    let undone = false
    const undo = () => {
      if (undone) return 'restored' as const
      const current = records.value[id]
      if (!pages.value[pageId] || pages.value[pageId]?.deletedAt || !current || current.deletedAt || current.pageId !== pageId || current.parentId !== parentId || current.order !== order || !canPlaceSubtree(id, old.parentId)) return 'conflict' as const
      if (ordering.conflict()) return 'conflict' as const
      undone = true
      let partial = false
      let values: Rec['values'] | undefined
      const currentProp = prop && pages.value[pageId]?.props.find(p => p.id === prop.id && p.type === 'select')
      const optionKept = !oldOption || !!currentProp?.options?.some(option => option.id === old.group)
      const departmentUnchanged = !departmentVersion || pages.value[pageId]?.updatedAt === departmentVersion.stamp
      if (changeGroup && currentProp && optionKept && departmentUnchanged && current.values[currentProp.id] === nextGroup) {
        values = { ...current.values }
        if (old.hasGroup) values[currentProp.id] = old.group!
        else delete values[currentProp.id]
      } else if (changeGroup) partial = true
      updateRecord(id, { parentId: old.parentId, order: old.order, ...(values ? { values } : {}) })
      if (values) undoDepartment?.()
      if (!ordering.restore()) partial = true
      return partial ? 'partial' as const : 'restored' as const
    }
    return { ok: true as const, undo, manual: Boolean(plan.previousSort), into: sourceGroup.key !== groupKey ? targetGroup : null }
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

  type Tick = Pick<Rec, 'done' | 'doneAt' | 'tickedAt'>
  function tick({ done, doneAt, tickedAt }: Tick): Tick {
    return { done, doneAt, tickedAt }
  }

  function purchaseFields(r: Rec) {
    return { ...tick(r), pageId: r.pageId, values: { ...r.values }, stockBuy: r.stockBuy && { ...r.stockBuy } }
  }

  type Purchase = ReturnType<typeof purchaseFields>
  function undoPurchase(rec: Rec, before: Purchase, after: Purchase, amountProp: Id) {
    const changed = (key: 'done' | 'doneAt' | 'tickedAt') => !Object.is(before[key], after[key])
    const amountChanged = !Object.is(before.values[amountProp], after.values[amountProp]) || (amountProp in before.values) !== (amountProp in after.values)
    const buyChanged = (amountProp in (before.stockBuy ?? {})) !== (amountProp in (after.stockBuy ?? {}))
      || !Object.is(before.stockBuy?.[amountProp], after.stockBuy?.[amountProp])
    if ((['done', 'doneAt', 'tickedAt'] as const).some(key => changed(key) && !Object.is(rec[key], after[key]))
      || (amountChanged && (!Object.is(rec.values[amountProp], after.values[amountProp]) || (amountProp in rec.values) !== (amountProp in after.values)))
      || (buyChanged && (!Object.is(rec.stockBuy?.[amountProp], after.stockBuy?.[amountProp]) || (amountProp in (rec.stockBuy ?? {})) !== (amountProp in (after.stockBuy ?? {}))))) return
    const patch: Partial<Rec> = {}
    if (changed('done')) patch.done = before.done
    if (changed('doneAt')) patch.doneAt = before.doneAt
    if (changed('tickedAt')) patch.tickedAt = before.tickedAt
    if (amountChanged) {
      const values = { ...rec.values }
      if (amountProp in before.values) values[amountProp] = before.values[amountProp]!
      else delete values[amountProp]
      patch.values = values
    }
    if (buyChanged) {
      const stockBuy = { ...rec.stockBuy }
      if (before.stockBuy && amountProp in before.stockBuy) stockBuy[amountProp] = before.stockBuy[amountProp]!
      else delete stockBuy[amountProp]
      patch.stockBuy = !before.stockBuy && !Object.keys(stockBuy).length ? undefined : stockBuy
    }
    return patch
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
    return undoFields(new Map(targets.map((r) => {
      const next = due && !due.time && !due.repeat ? { ...r.due, date: due.date } : due
      return [r.id, changeDue(r, next)]
    })))
  }

  function bulkToggleDone(targets: Rec[], markDone: boolean, stock?: StockConfig) {
    const ts = Date.now()
    const changes = new Map<Id, UndoField>()
    for (const r of targets) {
      if (markDone && !r.parentId && stock && typeof r.values[stock.amountProp] === 'number') {
        const next = purchaseStock(r, stock, ts)
        if (!next) continue
        const before = purchaseFields(r)
        const after = purchaseFields(next)
        const { amountProp } = stock
        updateRecord(r.id, { ...tick(next), values: next.values, stockBuy: next.stockBuy })
        changes.set(r.id, current => current.pageId === before.pageId && !current.parentId
          ? undoPurchase(current, before, after, amountProp)
          : undefined)
      } else if (markDone && r.due?.repeat) {
        changes.set(r.id, changeDue(r, { ...r.due, date: nextRepeatDate(r.due, ts) }))
      } else {
        const before = tick(r)
        const after = markDone ? { done: true, doneAt: ts, tickedAt: ts } : { done: false, doneAt: undefined, tickedAt: undefined }
        updateRecord(r.id, after)
        changes.set(r.id, current => same(tick(current), after) ? before : undefined)
      }
    }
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
    for (const id of removed) updateRecord(id, { deletedAt: now })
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

    for (const id of roots) {
      const rec = records.value[id]
      if (!rec) continue
      const at = rec.deletedAt
      if (!at) continue
      const host = pages.value[rec.pageId]
      const targetPageId = host && !host.deletedAt ? rec.pageId : inbox.value.id
      const rehomed = targetPageId !== rec.pageId
      const parentAlive = !!rec.parentId && !!records.value[rec.parentId] && !records.value[rec.parentId]?.deletedAt && !rehomed
      for (const child of descendants([id])) {
        if (child.deletedAt !== at) continue
        const patch: Partial<Rec> = { deletedAt: null }
        if (rehomed) patch.pageId = targetPageId
        if (child.id === id && rec.parentId && !parentAlive) patch.parentId = null
        updateRecord(child.id, patch)
      }
    }
  }

  /**
   * Drag and Alt+↑/↓ (v22, Josh #3): puts a record at `index` of a group as `groups` show it. A view sorted by a
   * property turns «Вручную» first, the rows keeping the order they had on screen; a drop into another group of
   * a «Выбор» property sets that value. Returns the group it joined (null within its own), whether the sort
   * changed, and how to take it all back; null when it cannot go there. A null index only requests a column.
   */
  function placeRecord(
    pageId: Id,
    viewId: Id,
    groups: Group[],
    recId: Id,
    to: string,
    index: number | null,
    opts?: { propId?: Id, due?: Due | null, allowDueMove?: boolean }
  ) {
    const page = pages.value[pageId]
    const view = page?.views.find(v => v.id === viewId)
    const rec = records.value[recId]
    if (!page || !view || !rec) return null
    const propId = opts?.propId ?? (view.groupBy && view.groupBy !== 'due' ? view.groupBy : undefined)
    const prop = propId ? page.props.find(p => p.id === propId && p.type === 'select') : undefined
    const allowDueMove = Boolean(opts?.allowDueMove && opts.due !== undefined)
    const plan = dropOrder(view, groups, index)

    // Equal-order tie protection: if target column has equal orders among neighbours in manual mode, normalize it cleanly
    const targetGroup = groups.find(g => g.key === to)
    if (!plan.previousSort && plan.index !== null && targetGroup) {
      const others = targetGroup.records.filter(r => r.id !== recId)
      const hasTie = others.some((r, i) => i > 0 && others[i - 1]!.order >= r.order)
      if (hasTie) {
        const base = others.reduce((m, r) => Math.min(m, r.order), 0)
        others.forEach((r, i) => plan.positions.set(r.id, base + i * 2))
      }
    }

    const orders = (r: Rec) => plan.positions.get(r.id) ?? r.order
    const place = dropPlace(groups, prop, rec, to, plan.index, orders, allowDueMove)
    if (!place) return null
    const dueChanged = Boolean(place.into && allowDueMove)
    const nextDue = dueChanged ? opts!.due! : rec.due
    const old = {
      parentId: rec.parentId,
      order: rec.order,
      hasGroup: !!prop && Object.hasOwn(rec.values, prop.id),
      group: prop ? rec.values[prop.id] : undefined,
      due: rec.due
    }
    const oldOption = prop?.options?.some(option => option.id === old.group) ?? false
    const nextGroup = place.into && prop ? place.values[prop.id] : undefined
    const ordering = applyDropOrder(pageId, viewId, recId, plan)
    updateRecord(recId, {
      order: place.order,
      values: place.values,
      ...(dueChanged ? { due: nextDue } : {})
    })
    const undoDepartment = place.into && prop ? teachDepartment(recId, prop.id, old.group, nextGroup) : undefined
    const departmentVersion = place.into && prop && departmentProp(page)?.id === prop.id ? { stamp: page.updatedAt } : undefined
    let undone = false
    const undo = () => {
      if (undone) return 'restored' as const
      const current = records.value[recId]
      if (!pages.value[pageId] || pages.value[pageId]?.deletedAt || !current || current.deletedAt || current.pageId !== pageId || current.parentId !== old.parentId || current.order !== place.order) return 'conflict' as const
      if (ordering.conflict()) return 'conflict' as const
      undone = true
      let partial = false
      let values: Rec['values'] | undefined
      let restoreDue = false
      const currentProp = prop && pages.value[pageId]?.props.find(p => p.id === prop.id && p.type === 'select')
      const optionKept = !oldOption || !!currentProp?.options?.some(option => option.id === old.group)
      const departmentUnchanged = !departmentVersion || pages.value[pageId]?.updatedAt === departmentVersion.stamp
      if (dueChanged) {
        if (JSON.stringify(current.due) === JSON.stringify(nextDue)) restoreDue = true
        else partial = true
      } else if (place.into && currentProp && optionKept && departmentUnchanged && current.values[currentProp.id] === nextGroup) {
        values = { ...current.values }
        if (old.hasGroup) values[currentProp.id] = old.group!
        else delete values[currentProp.id]
      } else if (place.into) partial = true
      updateRecord(recId, {
        order: old.order,
        ...(values ? { values } : {}),
        ...(restoreDue ? { due: old.due } : {})
      })
      if (values) undoDepartment?.()
      if (!ordering.restore()) partial = true
      return partial ? 'partial' as const : 'restored' as const
    }
    return { into: place.into, manual: Boolean(plan.previousSort), undo }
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
      const removed = Object.values(hosts).filter(p => p.deletedAt && (item === 'all'
        || (item.kind === 'page' && p.id === item.page.id && p.deletedAt === item.at)))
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

  // record templates (v24, И9, И7): kept on their page, never records

  /** A template and the page it belongs to */
  function templateOf(id: Id) {
    return findTemplate(livePages.value, id)
  }

  /** The page's templates, with `tpl` put in or taken out at its place */
  function placeTemplate(pageId: Id, tpl: RecTemplate, at: number | null) {
    const list = (pages.value[pageId]?.templates ?? []).filter(t => t.id !== tpl.id)
    if (at !== null) list.splice(Math.min(at, list.length), 0, tpl)
    updatePage(pageId, { templates: list })
  }

  /**
   * «Сделать шаблоном»: the record's body and its subitems, unticked, become a template of its page named after it; a
   * template of that name is updated instead. The record stays as it is. `undo` takes exactly that back
   */
  function makeTemplate(recId: Id): { tpl: RecTemplate, page: Page, updated: boolean, undo: () => void } | null {
    const rec = records.value[recId]
    const page = rec && pages.value[rec.pageId]
    if (!rec || !page) return null
    const list = page.templates ?? []
    const at = list.findIndex(t => t.name === rec.text)
    const had = list[at]
    const values: Rec['values'] = {}
    for (const p of page.props) {
      if (isSystemPropType(p.type) || isStockProperty(page, p.id)) continue
      const v = rec.values[p.id]
      if (v !== null && v !== undefined && v !== '' && v !== false) values[p.id] = v
    }
    const tpl: RecTemplate = {
      id: had?.id ?? uid('t'),
      name: rec.text,
      body: copyDoc(bodyOf(rec)),
      subs: subitemsOf(rec.id).map(s => s.text),
      ...(Object.keys(values).length ? { values } : {})
    }
    placeTemplate(page.id, tpl, had ? at : list.length)
    return { tpl, page, updated: !!had, undo: () => placeTemplate(page.id, had ?? tpl, had ? at : null) }
  }

  function updateTemplate(id: Id, patch: Partial<Omit<RecTemplate, 'id'>>) {
    const found = templateOf(id)
    if (!found) return
    updatePage(found.page.id, { templates: found.page.templates!.map(t => t.id === id ? { ...t, ...patch } : t) })
  }

  /** «Удалить шаблон» (medium): it goes at once and `undo` puts it back in its place; records made by it stay */
  function removeTemplate(id: Id): { tpl: RecTemplate, page: Page, undo: () => void } | null {
    const found = templateOf(id)
    if (!found) return null
    const at = found.page.templates!.findIndex(t => t.id === id)
    placeTemplate(found.page.id, found.tpl, null)
    return { ...found, undo: () => placeTemplate(found.page.id, found.tpl, at) }
  }

  /** Creates a blank record template directly on a page so templates do not require creating a record first. */
  function createTemplate(pageId: Id, name = 'Новый шаблон'): RecTemplate | null {
    const page = pages.value[pageId]
    if (!page || page.deletedAt || page.kind !== 'page') return null
    const list = page.templates ?? []
    const tpl: RecTemplate = { id: uid('t'), name: name.trim() || 'Новый шаблон', body: null, subs: [] }
    placeTemplate(page.id, tpl, list.length)
    return tpl
  }

  /** A record made by a template (v24, item 6) gets a copy of its body, subitems (unticked), and saved property values */
  function fillFromTemplate(recId: Id, tplId: Id) {
    const found = templateOf(tplId)
    const rec = records.value[recId]
    if (!found || !rec) return []
    const host = pages.value[rec.pageId]
    if (found.tpl.values && Object.keys(found.tpl.values).length && host) {
      const valid: Rec['values'] = {}
      for (const [propId, v] of Object.entries(found.tpl.values)) {
        const prop = host.props.find(p => p.id === propId)
        if (!prop || isSystemPropType(prop.type) || isStockProperty(host, prop.id) || !hasValue(v)) continue
        if (prop.type === 'select' && (typeof v !== 'string' || !prop.options?.some(o => o.id === v))) continue
        if (prop.type === 'number' && typeof v !== 'number') continue
        if (prop.type === 'checkbox' && typeof v !== 'boolean') continue
        if ((prop.type === 'text' || prop.type === 'date') && typeof v !== 'string') continue
        valid[propId] = v
      }
      if (Object.keys(valid).length) updateRecord(rec.id, { values: { ...valid, ...rec.values } })
    }
    const body = copyDoc(found.tpl.body)
    if (body) {
      // The composer has already filed the note. Keep its blocks above the template's.
      const note = bodyOf(rec)
      if (note?.content) body.content = [...note.content, ...body.content ?? []]
      setBody({ kind: 'record', id: rec.id }, body)
    }
    return addGeneratedRows(rec.pageId, rec.id, found.tpl.subs.map(text => ({ text, due: null })), rec.via)
  }

  /** 1-tap Notion template instantiation: creates a record immediately with the template's name, properties, body, and subitems. */
  function createFromRecordTemplate(pageId: Id, tplId: Id): Rec | null {
    const page = pages.value[pageId]
    const tpl = page?.templates?.find(t => t.id === tplId)
    if (!page || page.deletedAt || !tpl) return null
    const rec = addRecord({ pageId: page.id, text: tpl.name || 'Новая запись', via: 'manual' }, 'inline')
    fillFromTemplate(rec.id, tpl.id)
    return records.value[rec.id] ?? rec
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
    const safePages = data.pages.map(p => (p.kind === 'inbox' || p.kind === 'today') && p.deletedAt ? { ...p, deletedAt: null } : p)
    if (!safePages.some(p => p.kind === 'inbox') || !safePages.some(p => p.kind === 'today')) {
      const fallback = firstRun(Date.now(), madeOnDesk()).pages
      for (const kind of ['inbox', 'today'] as const) {
        if (!safePages.some(p => p.kind === kind)) {
          const base = fallback.find(p => p.kind === kind)
          if (base) safePages.push(base)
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
    let kept: { cloud: CloudMeta, gone: Gone, stamps: Stamps } | null = null
    if (cloud.value) {
      const g: Gone = plain(gone.value)
      for (const kind of SYNC_KINDS) {
        const ids = new Set<Id>(s[kind].map(x => x.id))
        const at = stamp()
        for (const x of kind === 'entries' ? entries.value : Object.values(kind === 'pages' ? pages.value : kind === 'records' ? records.value : sections.value)) {
          if (!ids.has(x.id)) g[kind][x.id] = at
        }
        for (const x of s[kind]) x.updatedAt = stamp()
      }
      kept = { cloud: plain(cloud.value), gone: g, stamps: { settings: stamp(), learned: stamp() } }
    }
    const migrated = migrateDataset(s, s.schemaVersion ?? 0).data
    await replaceAll(migrated, { ...s.settings, provider, apiKey, baseUrl, modelId, keyState, ...keeping() }, s.learned, kept)
    if (kept) changed()
  }

  /** Read the merge base under the write lock: a peer may have committed before its notification arrives. */
  async function datasetBatch<T>(expected: string | undefined, apply: (here: ImportData, batch: Staged) => { result: T, learned: Learned }) {
    if (!storage.value || storageError.value) throw new Error('Storage unavailable')
    const start = seq
    const current = () => !replacing && datasetId === expected && seq === start
    const publish: (() => void)[] = []
    const result = await storage.value.batch(async (writer, getMeta, getAll) => {
      const [id, pages, records, sections, words, deleted, times, marks] = await Promise.all([
        getMeta('datasetId'), getAll('pages'), getAll('records'), getAll('sections'),
        getMeta('learned'), getMeta('gone'), getMeta('stamps'), getMeta('importUndo')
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
      for (const page of undo.changed) batch.marks[`schema:${page.id}`] = [added.versions.get(page.id)!, page.updatedAt!]
      if (batch.meta.has('gone') || undo.changed.length) batch.writer.setMeta('importUndo', batch.marks)
      return { result: undo.kept, learned: undo.learned }
    })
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

  return {
    pages, records, sections, entries, settings, learned, ready, storageError, writeFailed, persisted, waiting,
    unsaved, unsavedEdit, hasUnsavedRecords, editConflict, retryEdits, discardConflictedEdits, canReload,
    noBackup, recovery, restoreRecovery, discardRecovery,
    livePages, pageTemplates, liveRecords, inbox, routePage, sectionList, recentlyMade, homePages, favorites, trash, recent,
    recordsOf, subitemsOf, recordScope, linksOf, relatedOf, mentioned, nameOf, placeOf, setBody,
    init, setSettings, toggleFolded, clearWriteFailed, persist, hold, release, takeWaiting, teachDepartment,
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
