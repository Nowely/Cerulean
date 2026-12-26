// Sync through a bucket: the one file `cerulean/data.json` holds everything that syncs, and two sides (this browser
// and the file) merge into one. The later object wins, except that a shared record's personal fields have
// their own clock. A thing deleted for good stays as a tombstone that beats every older version of it.
import { recordContentAt, type ConnectionField, type Entry, type Id, type KeepingField, type Page, type Rec, type Section, type Settings } from './types'
import type { Learned } from './rules'
import type { S3Config } from './s3'
import type { ShareBindingEntry, ShareS3DefaultEntry } from './sharedCrypto'
import { migratePage, migrateRecord } from './migrate'
import { bodyOf, isEmptyDoc, remapMentions } from './body'
import { count, normalize, PAGE_FORMS, plural, RECORD_FORMS } from './text'
import { formatMoment } from './dates'

/** The file's format; a build that finds a higher one only reads (sync delta, item 14) */
export const FORMAT = 1
export const DATA_KEY = 'cerulean/data.json'
/** What «Подключить» writes and reads back; it is never deleted, so the bucket's rule needs no DELETE */
export const CHECK_KEY = 'cerulean/check.json'

export type SyncKind = 'pages' | 'records' | 'sections' | 'entries'
export const SYNC_KINDS: SyncKind[] = ['pages', 'records', 'sections', 'entries']
type Obj = Page | Rec | Section | Entry

/** Things deleted for good (purged), by kind and id: when */
export type Gone = Record<SyncKind, Record<Id, number>>
export const noneGone = (): Gone => ({ pages: {}, records: {}, sections: {}, entries: {} })

/** Settings that follow the person: all but the connection and this browser's keeping, and the theme besides */
export type SyncedSettings = Omit<Settings, ConnectionField | KeepingField> & { theme?: string }

export interface Stamped<T> {
  at: number
  value: T
}

/** What one side holds: this browser's data, or the bucket's file */
export interface Side {
  pages: Page[]
  records: Rec[]
  sections: Section[]
  entries: Entry[]
  gone: Gone
  settings: Stamped<SyncedSettings> | null
  learned: Stamped<Learned> | null
  /** Optional shared-page bindings synced across the person's own devices (FORMAT = 1 compatible; never in manual JSON exports) */
  shares?: Record<Id, ShareBindingEntry>
  /** Optional default shared S3 bucket config synced across the person's own devices (FORMAT = 1 compatible; never in manual JSON exports) */
  shareS3?: ShareS3DefaultEntry
}

export interface BucketFile extends Side {
  app: 'cerulean'
  format: number
  writtenAt: number
}

export const emptySide = (): Side => ({ pages: [], records: [], sections: [], entries: [], gone: noneGone(), settings: null, learned: null })

export const stampOf = (x: { updatedAt?: number }) => x.updatedAt ?? 0

export function fileOf(side: Side, now = Date.now()): BucketFile {
  return { app: 'cerulean', format: FORMAT, writtenAt: now, ...side }
}

function isValidS3Config(raw: unknown): raw is S3Config {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false
  const s3 = raw as Record<string, unknown>
  return Boolean(
    typeof s3.bucket === 'string' && s3.bucket.trim()
    && typeof s3.keyId === 'string' && s3.keyId.trim()
    && typeof s3.secret === 'string' && s3.secret.trim()
    && typeof s3.endpoint === 'string' && s3.endpoint.trim()
    && typeof s3.region === 'string' && s3.region.trim()
  )
}

function isValidShareBinding(raw: unknown): raw is NonNullable<ShareBindingEntry['binding']> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false
  const b = raw as Record<string, unknown>
  if (typeof b.roomId !== 'string' || !b.roomId || typeof b.encKey !== 'string' || !b.encKey) return false
  if (b.role !== 'owner' && b.role !== 'editor' && b.role !== 'viewer') return false
  if (b.idPrefix !== undefined && (typeof b.idPrefix !== 'string' || !/^[A-Za-z0-9_-]{2,24}:$/.test(b.idPrefix))) return false
  if (b.kind === 'relay') {
    if (b.writeToken !== undefined && typeof b.writeToken !== 'string') return false
    if (b.ownerToken !== undefined && typeof b.ownerToken !== 'string') return false
    if (b.origin !== undefined && typeof b.origin !== 'string') return false
    return true
  }
  if (b.kind === 's3') return isValidS3Config(b.s3)
  return false
}

function parseShares(raw: unknown): Record<Id, ShareBindingEntry> | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const out: Record<Id, ShareBindingEntry> = {}
  let count = 0
  for (const [pageId, entry] of Object.entries(raw as Record<string, unknown>)) {
    if (!entry || typeof entry !== 'object') continue
    const e = entry as Partial<ShareBindingEntry>
    if (typeof e.updatedAt !== 'number' || !Number.isFinite(e.updatedAt)) continue
    if (e.binding !== null && !isValidShareBinding(e.binding)) continue
    out[pageId] = {
      binding: e.binding,
      updatedAt: e.updatedAt,
      ...(typeof e.removedTitle === 'string' ? { removedTitle: e.removedTitle } : {})
    }
    count++
  }
  return count ? out : undefined
}

function parseShareS3(raw: unknown): ShareS3DefaultEntry | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const e = raw as Partial<ShareS3DefaultEntry>
  if (typeof e.updatedAt !== 'number' || !Number.isFinite(e.updatedAt) || e.updatedAt < 0) return undefined
  if (e.config === null) return { config: null, updatedAt: e.updatedAt }
  if (!isValidS3Config(e.config)) return undefined
  return {
    config: {
      bucket: e.config.bucket,
      keyId: e.config.keyId,
      secret: e.config.secret,
      endpoint: e.config.endpoint,
      region: e.config.region
    },
    updatedAt: e.updatedAt
  }
}

/** Reads the bucket's file; throws when it is not Cerulean's. A newer format is read as far as it goes */
export function parseFile(text: string): { side: Side, newer: boolean } {
  const f = JSON.parse(text) as Partial<BucketFile> | null
  if (f?.app !== 'cerulean' || typeof f.format !== 'number') throw new Error('Not a Cerulean sync file')
  const list = <T>(x: unknown) => (Array.isArray(x) ? x : []) as T[]
  const gone = noneGone()
  for (const kind of SYNC_KINDS) Object.assign(gone[kind], (f.gone as Partial<Gone> | undefined)?.[kind] ?? {})
  const shares = parseShares(f.shares)
  const shareS3 = parseShareS3(f.shareS3)
  return {
    newer: f.format > FORMAT,
    side: {
      pages: list<Page>(f.pages).map(p => migratePage(p).page),
      records: list<Rec>(f.records).map(r => migrateRecord(r).rec),
      sections: list(f.sections),
      entries: list(f.entries),
      gone,
      settings: f.settings ?? null,
      learned: f.learned ?? null,
      ...(shares ? { shares } : {}),
      ...(shareS3 ? { shareS3 } : {})
    }
  }
}

// ---------- a round trip ----------

/** What the bucket's side brings to this one, and whether this one has anything the bucket lacks */
export interface Merged {
  /** Versions from the bucket that win here */
  take: Pick<Side, SyncKind>
  /** Things here that the bucket deleted for good */
  drop: Record<SyncKind, Id[]>
  /** The tombstones of both sides */
  gone: Gone
  /** The bucket's settings, when they are later than these */
  settings: Stamped<SyncedSettings> | null
  /** Learned words, when the bucket's add to these */
  learned: Stamped<Learned> | null
  /** Merged shared-page bindings, when the bucket brings newer bindings or tombstones */
  shares: Record<Id, ShareBindingEntry> | null
  /** Default shared S3 bucket config, when the bucket brings a newer value or tombstone */
  shareS3: ShareS3DefaultEntry | null
  /** This side has a later version, a thing or a tombstone the bucket lacks: the file is written */
  ahead: boolean
  /** The latest stamp in the bucket's file */
  top: number
}

const sameWords = (a: Learned, b: Learned) => Object.keys(a).length === Object.keys(b).length && Object.entries(a).every(([k, v]) => b[k] === v)

/** A phone can star the old version while the laptop already has new text from a collaborator. */
function mergeSharedRecord(a: Rec, b: Rec): Rec | undefined {
  const personalA = a.personalUpdatedAt ?? 0
  const personalB = b.personalUpdatedAt ?? 0
  if (!personalA && !personalB && a.contentUpdatedAt === undefined && b.contentUpdatedAt === undefined) return
  const latest = stampOf(a) > stampOf(b) ? a : b
  const personal = personalA === personalB ? latest : personalA > personalB ? a : b
  const contentA = recordContentAt(a)
  const contentB = recordContentAt(b)
  const content = contentA === contentB ? latest : contentA > contentB ? a : b
  if (content === latest && personal === latest) return
  return {
    ...content,
    favorite: personal.favorite,
    openedAt: personal.openedAt,
    personalUpdatedAt: personal.personalUpdatedAt,
    contentUpdatedAt: recordContentAt(content),
    updatedAt: Math.max(stampOf(a), stampOf(b)) + 1
  }
}

/**
 * Except for independent personal fields on shared records, the later object wins. A tombstone at or after both
 * versions wins over them. Settings go whole by their stamp. Learned words only ever grow, so both sides' words are
 * kept, the later side's page winning for a word on both. Shared-page bindings merge per pageId by updatedAt.
 */
export function mergeSides(here: Side, there: Side): Merged {
  const take: Merged['take'] = { pages: [], records: [], sections: [], entries: [] }
  const drop: Merged['drop'] = { pages: [], records: [], sections: [], entries: [] }
  const gone = noneGone()
  let ahead = false
  let top = Math.max(there.settings?.at ?? 0, there.learned?.at ?? 0)
  for (const kind of SYNC_KINDS) {
    const mine = new Map<Id, Obj>(here[kind].map(x => [x.id, x]))
    const theirs = new Map<Id, Obj>(there[kind].map(x => [x.id, x]))
    const gh = here.gone[kind]
    const gt = there.gone[kind]
    for (const x of there[kind]) top = Math.max(top, stampOf(x))
    for (const at of Object.values(gt)) top = Math.max(top, at)
    for (const id of new Set([...mine.keys(), ...theirs.keys(), ...Object.keys(gh), ...Object.keys(gt)])) {
      const h = mine.get(id)
      const t = theirs.get(id)
      const g = Math.max(gh[id] ?? -1, gt[id] ?? -1)
      if (g >= 0) gone[kind][id] = g
      const uh = h ? stampOf(h) : -1
      const ut = t ? stampOf(t) : -1
      if (g >= 0 && g >= uh && g >= ut) {
        if (h) drop[kind].push(id)
        if (t || (gt[id] ?? -1) < g) ahead = true
        continue
      }
      if (h && t && 'parentId' in h && 'parentId' in t && h.pageId === t.pageId) {
        const room = here.shares?.[h.pageId]?.binding?.roomId
        if (room && room === there.shares?.[t.pageId]?.binding?.roomId) {
          const merged = mergeSharedRecord(h, t)
          if (merged) {
            take.records.push(merged)
            top = Math.max(top, stampOf(merged))
            ahead = true
            continue
          }
        }
      }
      if (t && ut > uh) {
        ;(take[kind] as Obj[]).push(t)
      } else if (h && uh > ut) {
        ahead = true
      }
    }
  }

  let settings: Merged['settings'] = null
  const sh = here.settings
  const st = there.settings
  if (st && (!sh || st.at > sh.at)) settings = st
  else if (sh && (!st || sh.at > st.at)) ahead = true

  let learned: Merged['learned'] = null
  const lh = here.learned
  const lt = there.learned
  if (lh || lt) {
    const theirsLater = (lt?.at ?? -1) > (lh?.at ?? -1)
    const value = theirsLater ? { ...lh?.value, ...lt?.value } : { ...lt?.value, ...lh?.value }
    const at = Math.max(lh?.at ?? 0, lt?.at ?? 0)
    if (!sameWords(value, lh?.value ?? {})) learned = { at, value }
    if (!sameWords(value, lt?.value ?? {})) ahead = true
  }

  let shares: Merged['shares'] = null
  const bh = here.shares ?? {}
  const bt = there.shares ?? {}
  const shareIds = new Set([...Object.keys(bh), ...Object.keys(bt)])
  if (shareIds.size) {
    const mergedShares: Record<Id, ShareBindingEntry> = {}
    let tookShare = false
    for (const pageId of shareIds) {
      const h = bh[pageId]
      const t = bt[pageId]
      const uh = h ? h.updatedAt : -1
      const ut = t ? t.updatedAt : -1
      if (ut > 0) top = Math.max(top, ut)
      if (t && ut > uh) {
        mergedShares[pageId] = t
        tookShare = true
      } else if (h) {
        mergedShares[pageId] = h
        if (uh > ut) ahead = true
      }
    }
    if (tookShare) shares = mergedShares
  }

  let shareS3: Merged['shareS3'] = null
  const s3h = here.shareS3
  const s3t = there.shareS3
  const s3uh = s3h ? s3h.updatedAt : -1
  const s3ut = s3t ? s3t.updatedAt : -1
  if (s3ut > 0) top = Math.max(top, s3ut)
  if (s3t && s3ut > s3uh) {
    shareS3 = s3t
  } else if (s3h && s3uh > s3ut) {
    ahead = true
  }

  return { take, drop, gone, settings, learned, shares, shareS3, ahead, top }
}

// ---------- the first connect ----------

export interface First {
  /** System page IDs replaced on this connection, local to this browser. */
  system: Record<Id, Id>
  /** This side as the bucket will know it: its Входящие and Сегодня, and the untouched pages, under the bucket's ids */
  here: Side
  /** What goes from here: its own Входящие and Сегодня and the untouched pages the bucket has, with their examples */
  dropped: Record<SyncKind, Id[]>
  /** Bucket pages and their examples retired in favor of this device's pages */
  retired: Record<SyncKind, Record<Id, number>>
  /** What came from the bucket, for the receipt */
  added: { pages: number, records: number }
}

/** A first connect renames page references in both the saved record and any open editor. */
export function remapRecord(r: Rec, to: ReadonlyMap<Id, Id>): Rec {
  const replaced = (id: Id) => to.has(id)
  if (!replaced(r.pageId) && !r.mentions?.some(replaced) && !r.links?.some(replaced) && !r.guesses?.some(replaced)) return r
  const id = (x: Id) => to.get(x) ?? x
  return {
    ...r, pageId: id(r.pageId), links: r.links?.map(id), mentions: r.mentions?.map(id), guesses: r.guesses?.map(id),
    body: r.body ? remapMentions(r.body, id) : r.body
  }
}

/**
 * The first connect merges Входящие and Сегодня by kind, and keeps same-name pages with the person's data separate.
 * An apparently untouched page of the same name can stand for the other side's page, but a stamped edit, remembered
 * departments, favorite or active home order keeps it. Old unstamped edits may not be distinguishable from starters.
 * The same id is one object and follows the usual last-write-wins rule.
 */
export function firstMerge(here: Side, there: Side): First {
  const live = <T extends { id: Id, deletedAt?: number | null }>(xs: T[], gone: Record<Id, number>) => xs.filter(x => !x.deletedAt && gone[x.id] === undefined)
  const ordered = (p: Page) => !!p.homeOrder && p.homeOrder.sectionId === p.sectionId && Number.isFinite(p.homeOrder.position)
  const changedPage = (p: Page, shares?: Side['shares']) => p.updatedAt !== undefined || p.departmentMemory !== undefined || p.favorite != null || ordered(p) || Boolean(shares?.[p.id]?.binding)
  const theirPages = live(there.pages, there.gone.pages)
  const theirIds = new Set<Id>([...there.pages, ...there.records].map(x => x.id))
  const to = new Map<Id, Id>()
  const taken = new Set<Id>()
  for (const kind of ['inbox', 'today'] as const) {
    const h = here.pages.find(p => p.kind === kind && !p.deletedAt)
    const t = theirPages.find(p => p.kind === kind)
    if (h && t && h.id !== t.id) {
      to.set(h.id, t.id)
      taken.add(t.id)
    }
  }
  const system = Object.fromEntries(to)
  const owned = new Set(here.records.filter(r => !r.seed || r.updatedAt !== undefined).map(r => r.pageId))
  const hasSeed = new Set(here.records.filter(r => r.seed && r.updatedAt === undefined).map(r => r.pageId))
  const hasUserBody = (p: Page, seeded: Set<Id>) => !seeded.has(p.id) && !isEmptyDoc(bodyOf(p))
  const starters = new Set<Id>()
  for (const p of here.pages) {
    if (p.kind !== 'page' || p.deletedAt || !p.title.trim() || theirIds.has(p.id) || owned.has(p.id) || changedPage(p, here.shares) || hasUserBody(p, hasSeed)) continue
    const t = theirPages.find(x => x.kind === 'page' && !taken.has(x.id) && normalize(x.title) === normalize(p.title))
    if (!t) continue
    to.set(p.id, t.id)
    taken.add(t.id)
    starters.add(p.id)
  }
  const mineIds = new Set<Id>([...here.pages, ...here.records].map(x => x.id))
  const theirOwned = new Set(there.records.filter(r => !r.seed || r.updatedAt !== undefined).map(r => r.pageId))
  const theirSeed = new Set(there.records.filter(r => r.seed && r.updatedAt === undefined).map(r => r.pageId))
  const retired: First['retired'] = { pages: {}, records: {}, sections: {}, entries: {} }
  const kept = new Set<Id>()
  for (const t of theirPages) {
    if (t.kind !== 'page' || !t.title.trim() || mineIds.has(t.id) || taken.has(t.id) || theirOwned.has(t.id) || changedPage(t, there.shares) || hasUserBody(t, theirSeed)) continue
    const h = here.pages.find(p => p.kind === 'page' && !p.deletedAt && !to.has(p.id) && !kept.has(p.id) && normalize(p.title) === normalize(t.title))
    if (!h) continue
    kept.add(h.id)
    retired.pages[t.id] = stampOf(t)
    for (const r of there.records) if (r.pageId === t.id) retired.records[r.id] = stampOf(r)
  }

  const dropped: First['dropped'] = { pages: [...to.keys()], records: [], sections: [], entries: [] }
  const id = (x: Id) => to.get(x) ?? x
  const records: Rec[] = []
  for (const r of here.records) {
    if (starters.has(r.pageId)) dropped.records.push(r.id)
    else records.push(remapRecord(r, to))
  }
  const pages = here.pages.filter(p => !to.has(p.id)).map((p) => {
    const remapTpls = p.templates?.some(t => t.body) ?? false
    const remapStarters = p.starterRecords?.some(r => r.body) ?? false
    if (!p.mentions?.some(m => to.has(m)) && !p.views.some(v => v.pages?.some(x => to.has(x))) && !remapTpls && !remapStarters) return p
    return {
      ...p,
      mentions: p.mentions?.map(id),
      body: p.body ? remapMentions(p.body, id) : p.body,
      views: p.views.map(v => v.pages ? { ...v, pages: v.pages.map(id) } : v),
      ...(p.templates ? { templates: p.templates.map(t => t.body ? { ...t, body: remapMentions(t.body, id) } : t) } : {}),
      ...(p.starterRecords ? { starterRecords: p.starterRecords.map(r => r.body ? { ...r, body: remapMentions(r.body, id) } : r) } : {})
    }
  })
  const entries = here.entries.map(e => (e.pageId && to.has(e.pageId)) || e.links?.some(l => to.has(l))
    ? { ...e, ...(e.pageId && to.has(e.pageId) ? { pageId: id(e.pageId) } : {}), ...(e.links ? { links: e.links.map(id) } : {}) }
    : e)
  const learned = here.learned && { ...here.learned, value: Object.fromEntries(Object.entries(here.learned.value).map(([w, p]) => [w, id(p)])) }

  const livePageIds = new Set(theirPages.map(p => p.id))
  const added = {
    pages: theirPages.filter(p => p.kind === 'page' && !mineIds.has(p.id) && !taken.has(p.id) && retired.pages[p.id] === undefined).length,
    records: live(there.records, there.gone.records).filter(r => !r.seed && !mineIds.has(r.id) && livePageIds.has(r.pageId)).length
  }
  return { here: { ...here, pages, records, entries, learned }, system, dropped, retired, added }
}

/** The receipt of the first connect: «Из бакета добавлено: 1 страница, 3 записи»; nothing new is «Синхронизация включена» */
export function receiptText(n: { pages: number, records: number }): string {
  const parts = [n.pages ? count(n.pages, PAGE_FORMS) : '', n.records ? count(n.records, RECORD_FORMS) : ''].filter(Boolean)
  return parts.length ? `Из бакета добавлено: ${parts.join(', ')}` : 'Синхронизация включена'
}

// ---------- what Настройки say ----------

/** Why sync stopped: the key stopped working, the key lost its rights, or the bucket does not answer */
export type SyncError = 'key' | 'access' | 'reach'

/**
 * Sync as this browser keeps it (IndexedDB meta `cloud`, never in a copy or in the bucket): the bucket and its key,
 * and where the last round trip left off
 */
export interface CloudMeta {
  /** A tab can reconcile a connection from IndexedDB before receiving the tab message. */
  system?: First['system']
  endpoint: string
  region: string
  bucket: string
  keyId: string
  secret: string
  /** This browser, in the test object and the file it writes */
  device: string
  /** The file's version after the last round trip: the next read asks only for a newer one */
  etag: string | null
  /** When the last round trip came through (the wall clock) */
  at: number
  /** Local transaction included in the last successful merge or upload. Never part of the bucket file. */
  syncedRevision?: string
  /** Last acknowledged clock value, also used for older clients without a revision */
  synced: number
  error: SyncError | null
  /** The file is in a newer format: read only */
  newer: boolean
}

export interface SyncView {
  on: boolean
  /** The last round trip that came through */
  at: number
  offline: boolean
  pending: number
  error: SyncError | null
  newer: boolean
}

const ERRORS: Record<SyncError, string> = {
  key: 'Ошибка: ключ больше не подходит',
  access: 'Ошибка: нет доступа к бакету',
  reach: 'Ошибка: бакет не отвечает'
}

/** The row's second line and the sheet's state line (sync delta, item 11); `warn` only when something is wrong */
export function stateText(s: SyncView, now: number): { text: string, warn: boolean } {
  if (!s.on) return { text: 'Выключена', warn: false }
  if (s.newer) return { text: 'Только чтение: нужна новая версия', warn: true }
  if (s.error) return { text: ERRORS[s.error], warn: true }
  if (s.offline && s.pending) {
    const one = s.pending % 10 === 1 && s.pending % 100 !== 11
    return { text: `Ждёт сети · ${count(s.pending, ['изменение', 'изменения', 'изменений'])} ${one ? 'не отправлено' : 'не отправлены'}`, warn: false }
  }
  const m = Math.floor((now - s.at) / 60000)
  return { text: `Синхронизировано · ${m < 1 ? 'только что' : m < 60 ? `${m} мин назад` : formatMoment(s.at, now)}`, warn: false }
}

/** Главная's one sign (item 13): only when something is wrong for long, never for a blip */
export function signOf(s: SyncView & { waitingSince: number | null }, now: number): 'wait' | 'warn' | null {
  if (!s.on) return null
  if (s.error || s.newer) return 'warn'
  if (s.offline && s.pending && s.waitingSince !== null && now - s.waitingSince > 10 * 60000) return 'wait'
  return null
}

/** «1 изменение не отправлено» in the sign's label */
export function pendingWords(n: number): string {
  return `${n} ${plural(n, ['изменение', 'изменения', 'изменений'])} ${n % 10 === 1 && n % 100 !== 11 ? 'не отправлено' : 'не отправлены'}`
}
