// Shared page domain model, sanitization, lossless deserialization, per-record LWW merge,
// and serverless `#snapshot=` URL codec. Pure TypeScript, zero Vue/Nuxt/Pinia dependencies.
import type { BodyDoc, BodyNode, BuiltinProp, Due, Glyph, Id, Page, PageColor, PropDef, PropDisplay, Rec, RecTemplate, StockConfig, TemplateKey, ViewDef } from './types'
import { recordContentAt } from './types'
import { bodyOf, isEmptyDoc, mentionIds, plainName, remapMentions, type NameOf } from './body'
import { uid } from './ids'
import { clonePageSchema, remapStockMap, remapValues } from './clonePageSchema'
import { migratePage, migrateRecord } from './migrate'
import { readPage } from './templates'
import { isDoneChoice } from './collect'

/** Shared page document format; clients reading a higher format operate read-only */
export const SHARED_PAGE_FORMAT = 1

/** Canonical placeholder inside shared bodies/mentions referring to the shared page itself */
export const SHARED_SELF_ID = '__cerulean_shared_page__'

/** Upper bound for decompressed snapshot payload (zip-bomb protection) */
const MAX_SNAPSHOT_BYTES = 4 * 1024 * 1024

/** Shared content fields of a Page (excludes personal layout: sectionId, order, homeOrder, favorite, description, departmentMemory, openedAt, seenAt, deletedAt) */
export interface SharedPageMeta {
  title: string
  glyph: Glyph | null
  color: PageColor | null
  hasDone: boolean
  hasSubitems?: boolean
  subitemsDisplay?: PropDisplay
  dueDisplay?: PropDisplay
  body?: BodyDoc | null
  mentions?: Id[]
  props: PropDef[]
  quantityPropId?: Id | null
  departmentPropId?: Id | null
  propOrder?: (Id | BuiltinProp)[]
  views: ViewDef[]
  stocks?: StockConfig[]
  noun: [string, string, string]
  titles?: boolean
  template?: TemplateKey
  templates?: RecTemplate[]
}

/** Shared content fields of a Rec (excludes personal fields: pageId, favorite, openedAt, guesses, via, seed) */
export interface SharedRec {
  id: Id
  parentId: Id | null
  text: string
  done: boolean
  doneAt?: number
  tickedAt?: number
  note: string
  body?: BodyDoc | null
  mentions?: Id[]
  values: Rec['values']
  stockUnits?: Record<Id, string>
  stockBuy?: Record<Id, boolean>
  due: Due | null
  glyph?: Glyph | null
  links?: Id[]
  addedAt: number
  order: number
  deletedAt: number | null
  updatedAt: number
}

export interface SharedPageDoc {
  app: 'cerulean-page'
  format: number
  /** Timestamp of the latest change to `page` (SharedPageMeta), independent of personal layout changes */
  metaAt: number
  page: SharedPageMeta
  records: SharedRec[]
  /** Permanently purged or moved-out record IDs with their tombstone timestamps */
  gone: Record<Id, number>
}

export class SharedPageError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'SharedPageError'
  }
}

// ---------- sanitization ----------

function cloneJson<T>(v: T): T {
  return JSON.parse(JSON.stringify(v)) as T
}

/**
 * Converts a local record ID on a joined shared page to its canonical room record ID.
 * Uses a `~${idPrefix}` escape for local IDs that did not originate with `idPrefix` (e.g. moved from Входящие)
 * so `(toRoomRecId, toLocalRecId)` is an exact bijection across Personal S3 and Relay/Shared S3.
 */
export function toRoomRecId(localId: Id, idPrefix?: string): Id {
  if (!idPrefix) return localId
  if (localId.startsWith(idPrefix)) return localId.slice(idPrefix.length)
  return `~${idPrefix}${localId}`
}

/** Converts a canonical room record ID to the local namespaced record ID for a joined shared page */
export function toLocalRecId(roomId: Id, idPrefix?: string): Id {
  if (!idPrefix) return roomId
  const foreignTag = `~${idPrefix}`
  if (roomId.startsWith(foreignTag)) return roomId.slice(foreignTag.length)
  return `${idPrefix}${roomId}`
}

function sanitizeNode(node: BodyNode, selfId: Id, allowed: ReadonlySet<Id>, nameOf: NameOf, idPrefix?: string): BodyNode {
  if (node.type === 'mention') {
    const id = String(node.attrs?.id ?? '')
    const rawLabel = typeof node.attrs?.label === 'string' ? node.attrs.label : undefined
    const resolved = nameOf(id, rawLabel) || rawLabel || ''
    if (id === selfId) {
      return { type: 'mention', attrs: { id: SHARED_SELF_ID, label: resolved } }
    }
    if (allowed.has(id)) {
      return { type: 'mention', attrs: { id: toRoomRecId(id, idPrefix), label: resolved } }
    }
    // External mention: flatten to plain text so no private page/record IDs ever leave the browser
    return { type: 'text', text: resolved }
  }
  const copy: BodyNode = { type: node.type }
  if (node.attrs) copy.attrs = cloneJson(node.attrs)
  if (node.text !== undefined) copy.text = node.text
  if (node.marks) copy.marks = cloneJson(node.marks)
  if (node.content) {
    const out: BodyNode[] = []
    for (const child of node.content) {
      const next = sanitizeNode(child, selfId, allowed, nameOf, idPrefix)
      if (next.type === 'text' && !next.text) continue
      out.push(next)
    }
    copy.content = out
  }
  return copy
}

/** Strips mentions pointing outside this shared page into plain text, and normalizes self-mentions */
export function sanitizeBodyForShare(
  doc: BodyDoc | null | undefined,
  selfPageId: Id,
  allowedRecIds: ReadonlySet<Id>,
  nameOf: NameOf = plainName,
  idPrefix?: string
): BodyDoc | null {
  if (!doc || isEmptyDoc(doc)) return null
  return sanitizeNode(doc, selfPageId, allowedRecIds, nameOf, idPrefix) as BodyDoc
}

function sanitizeViewForShare(view: ViewDef): ViewDef {
  const copy = cloneJson(view)
  delete copy.from
  delete copy.pages
  delete copy.asking
  if (!isDoneChoice(copy.pausedDone)) delete copy.pausedDone
  return copy
}

function filterIds(ids: Id[] | undefined, selfPageId: Id, allowedRecIds: ReadonlySet<Id>, idPrefix?: string): Id[] | undefined {
  if (!ids?.length) return undefined
  const out: Id[] = []
  for (const id of ids) {
    if (id === selfPageId) out.push(SHARED_SELF_ID)
    else if (allowedRecIds.has(id)) out.push(toRoomRecId(id, idPrefix))
  }
  return out.length ? [...new Set(out)] : undefined
}

/** Moves retain the source values locally. Only properties defined on this page belong to the room. */
function pageValues<T>(values: Record<Id, T>, fields: ReadonlySet<Id>): Record<Id, T> {
  return Object.fromEntries(Object.entries(values).filter(([id]) => fields.has(id)))
}

function recordFields(row: Pick<Rec, 'values' | 'stockUnits' | 'stockBuy'>, fields: ReadonlySet<Id>) {
  const stockUnits = row.stockUnits && pageValues(row.stockUnits, fields)
  const stockBuy = row.stockBuy && pageValues(row.stockBuy, fields)
  return {
    values: pageValues(row.values, fields),
    ...(stockUnits && Object.keys(stockUnits).length ? { stockUnits } : {}),
    ...(stockBuy && Object.keys(stockBuy).length ? { stockBuy } : {})
  }
}

function pageRoles(page: Page, fields: ReadonlySet<Id>) {
  const role = (id: Id | null | undefined) => id != null && !fields.has(id) ? null : id
  return { quantityPropId: role(page.quantityPropId), departmentPropId: role(page.departmentPropId) }
}

/** Extracts strictly shared metadata from a Page (no personal layout or AI memory) */
export function extractSharedPageMeta(
  page: Page,
  allowedRecIds: ReadonlySet<Id>,
  nameOf: NameOf = plainName,
  idPrefix?: string
): SharedPageMeta {
  const fields = new Set(page.props.map(p => p.id))
  const rawBody = bodyOf(page)
  const body = sanitizeBodyForShare(rawBody, page.id, allowedRecIds, nameOf, idPrefix)
  const mentions = body ? mentionIds(body) : undefined
  const templates = page.templates?.length
    ? page.templates.map(t => ({
        id: t.id,
        name: t.name,
        body: sanitizeBodyForShare(t.body, page.id, allowedRecIds, nameOf, idPrefix),
        subs: [...t.subs],
        ...(t.values ? { values: pageValues(t.values, fields) } : {})
      }))
    : undefined

  const meta: SharedPageMeta = {
    title: page.title,
    glyph: page.glyph,
    color: page.color,
    hasDone: page.hasDone,
    props: cloneJson(page.props),
    ...pageRoles(page, fields),
    views: page.views.map(sanitizeViewForShare),
    noun: [page.noun[0], page.noun[1], page.noun[2]]
  }
  if (page.hasSubitems !== undefined) meta.hasSubitems = page.hasSubitems
  if (page.subitemsDisplay !== undefined) meta.subitemsDisplay = page.subitemsDisplay
  if (page.dueDisplay !== undefined) meta.dueDisplay = page.dueDisplay
  if (body) meta.body = body
  if (mentions?.length) meta.mentions = mentions
  if (page.propOrder?.length) meta.propOrder = [...page.propOrder]
  if (page.stocks?.length) meta.stocks = cloneJson(page.stocks)
  if (page.titles !== undefined) meta.titles = page.titles
  if (page.template !== undefined) meta.template = page.template
  if (templates) meta.templates = templates
  return meta
}

function stableJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value)
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stableJson(v)}`).join(',')}}`
}

/** Deterministic fingerprint of SharedPageMeta to detect genuine content edits vs personal layout edits */
export function metaFingerprint(meta: SharedPageMeta): string {
  return stableJson(meta)
}

/** Canonical order-independent hash of a SharedPageDoc so IDB load ordering never causes spurious PUTs on 304 */
export function canonicalDocHash(doc: SharedPageDoc): string {
  const sortedRecords = [...doc.records].sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
  return stableJson({
    app: doc.app,
    format: doc.format,
    metaAt: doc.metaAt,
    page: doc.page,
    records: sortedRecords,
    gone: doc.gone
  })
}

function extractSharedRec(
  rec: Rec,
  selfPageId: Id,
  fields: ReadonlySet<Id>,
  allowedRecIds: ReadonlySet<Id>,
  nameOf: NameOf = plainName,
  idPrefix?: string
): SharedRec {
  const rawBody = bodyOf(rec)
  const body = sanitizeBodyForShare(rawBody, selfPageId, allowedRecIds, nameOf, idPrefix)
  const mentions = body ? mentionIds(body) : undefined
  const links = filterIds(rec.links, selfPageId, allowedRecIds, idPrefix)
  const parentId = rec.parentId && allowedRecIds.has(rec.parentId) ? toRoomRecId(rec.parentId, idPrefix) : null

  const out: SharedRec = {
    id: toRoomRecId(rec.id, idPrefix),
    parentId,
    text: rec.text,
    done: rec.done,
    note: body ? '' : rec.note,
    ...recordFields(rec, fields),
    due: rec.due ? cloneJson(rec.due) : null,
    addedAt: rec.addedAt,
    order: rec.order,
    deletedAt: rec.deletedAt,
    updatedAt: recordContentAt(rec)
  }
  if (rec.doneAt !== undefined) out.doneAt = rec.doneAt
  if (rec.tickedAt !== undefined) out.tickedAt = rec.tickedAt
  if (body) out.body = body
  if (mentions?.length) out.mentions = mentions
  if (rec.glyph !== undefined) out.glyph = rec.glyph
  if (links) out.links = links
  return out
}

/** Builds a self-contained SharedPageDoc from a local page and its records */
export function packSharedPage(
  page: Page,
  pageRecords: Rec[],
  opts: {
    metaAt: number
    gone?: Record<Id, number>
    nameOf?: NameOf
    includeDeleted?: boolean
    idPrefix?: string
  }
): SharedPageDoc {
  const includeDeleted = opts.includeDeleted ?? true
  const selected = includeDeleted ? pageRecords : pageRecords.filter(r => !r.deletedAt)
  const allowedIds = new Set<Id>(selected.map(r => r.id))
  const nameOf = opts.nameOf ?? plainName
  const meta = extractSharedPageMeta(page, allowedIds, nameOf, opts.idPrefix)
  const fields = new Set(meta.props.map(p => p.id))
  const records = selected.map(r => extractSharedRec(r, page.id, fields, allowedIds, nameOf, opts.idPrefix))
  const gone: Record<Id, number> = {}
  if (opts.gone) {
    for (const [id, at] of Object.entries(opts.gone)) {
      if (typeof at === 'number' && Number.isFinite(at)) gone[id] = at
    }
  }
  return {
    app: 'cerulean-page',
    format: SHARED_PAGE_FORMAT,
    metaAt: opts.metaAt,
    page: meta,
    records,
    gone
  }
}

// ---------- parsing & materialization ----------

function normalizeSharedPageMeta(raw: unknown): SharedPageMeta {
  const obj = (raw && typeof raw === 'object' ? raw : {}) as Partial<SharedPageMeta>
  const now = Date.now()
  const synthetic: Page = {
    id: SHARED_SELF_ID,
    kind: 'page',
    title: typeof obj.title === 'string' ? obj.title : '',
    glyph: obj.glyph ?? 'doc',
    color: obj.color ?? null,
    sectionId: null,
    order: 0,
    hasDone: typeof obj.hasDone === 'boolean' ? obj.hasDone : true,
    hasSubitems: obj.hasSubitems,
    subitemsDisplay: obj.subitemsDisplay,
    dueDisplay: obj.dueDisplay,
    description: '',
    body: obj.body ?? null,
    mentions: Array.isArray(obj.mentions) ? obj.mentions.filter((x): x is string => typeof x === 'string') : undefined,
    props: Array.isArray(obj.props) ? obj.props : [],
    quantityPropId: obj.quantityPropId,
    departmentPropId: obj.departmentPropId,
    propOrder: Array.isArray(obj.propOrder) ? obj.propOrder : undefined,
    views: Array.isArray(obj.views) ? obj.views : [],
    stocks: Array.isArray(obj.stocks) ? obj.stocks : undefined,
    favorite: null,
    noun: Array.isArray(obj.noun) && obj.noun.length === 3
      ? [String(obj.noun[0]), String(obj.noun[1]), String(obj.noun[2])]
      : ['запись', 'записи', 'записей'],
    titles: obj.titles,
    template: obj.template,
    templates: Array.isArray(obj.templates) ? obj.templates : undefined,
    createdAt: now,
    openedAt: now,
    seenAt: now,
    deletedAt: null
  }
  const migrated = migratePage(readPage(synthetic)).page
  const fields = new Set(migrated.props.map(p => p.id))
  const meta: SharedPageMeta = {
    title: migrated.title,
    glyph: migrated.glyph,
    color: migrated.color,
    hasDone: migrated.hasDone,
    props: migrated.props,
    ...pageRoles(migrated, fields),
    views: migrated.views.map(sanitizeViewForShare),
    noun: migrated.noun
  }
  if (migrated.hasSubitems !== undefined) meta.hasSubitems = migrated.hasSubitems
  if (migrated.subitemsDisplay !== undefined) meta.subitemsDisplay = migrated.subitemsDisplay
  if (migrated.dueDisplay !== undefined) meta.dueDisplay = migrated.dueDisplay
  if (migrated.body) meta.body = migrated.body
  if (migrated.mentions?.length) meta.mentions = migrated.mentions
  if (migrated.propOrder?.length) meta.propOrder = migrated.propOrder
  if (migrated.stocks?.length) meta.stocks = migrated.stocks
  if (migrated.titles !== undefined) meta.titles = migrated.titles
  if (migrated.template !== undefined) meta.template = migrated.template
  if (migrated.templates?.length) {
    meta.templates = migrated.templates.map(t => t.values ? { ...t, values: pageValues(t.values, fields) } : t)
  }
  return meta
}

function normalizeSharedRec(raw: unknown, fields: ReadonlySet<Id>): SharedRec | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Partial<SharedRec>
  if (typeof r.id !== 'string' || !r.id) return null
  const synthetic: Rec = {
    id: r.id,
    pageId: SHARED_SELF_ID,
    parentId: typeof r.parentId === 'string' ? r.parentId : null,
    text: typeof r.text === 'string' ? r.text : '',
    done: Boolean(r.done),
    doneAt: typeof r.doneAt === 'number' ? r.doneAt : undefined,
    tickedAt: typeof r.tickedAt === 'number' ? r.tickedAt : undefined,
    note: typeof r.note === 'string' ? r.note : '',
    body: r.body ?? null,
    mentions: Array.isArray(r.mentions) ? r.mentions.filter((x): x is string => typeof x === 'string') : undefined,
    values: r.values && typeof r.values === 'object' ? r.values : {},
    stockUnits: r.stockUnits && typeof r.stockUnits === 'object' ? r.stockUnits : undefined,
    stockBuy: r.stockBuy && typeof r.stockBuy === 'object' ? r.stockBuy : undefined,
    due: r.due && typeof r.due === 'object' && typeof r.due.date === 'string' ? r.due : null,
    glyph: r.glyph,
    tags: [],
    links: Array.isArray(r.links) ? r.links.filter((x): x is string => typeof x === 'string') : undefined,
    via: 'manual',
    addedAt: typeof r.addedAt === 'number' ? r.addedAt : 0,
    order: typeof r.order === 'number' ? r.order : 0,
    favorite: null,
    deletedAt: typeof r.deletedAt === 'number' ? r.deletedAt : null,
    updatedAt: typeof r.updatedAt === 'number' ? r.updatedAt : (typeof r.addedAt === 'number' ? r.addedAt : 0)
  }
  const m = migrateRecord(synthetic).rec
  const out: SharedRec = {
    id: m.id,
    parentId: m.parentId,
    text: m.text,
    done: m.done,
    note: m.note,
    ...recordFields(m, fields),
    due: m.due,
    addedAt: m.addedAt,
    order: m.order,
    deletedAt: m.deletedAt,
    updatedAt: m.updatedAt ?? m.addedAt ?? 0
  }
  if (m.doneAt !== undefined) out.doneAt = m.doneAt
  if (m.tickedAt !== undefined) out.tickedAt = m.tickedAt
  if (m.body) out.body = m.body
  if (m.mentions?.length) out.mentions = m.mentions
  if (m.glyph !== undefined) out.glyph = m.glyph
  if (m.links?.length) out.links = m.links
  return out
}

/** Validates and migrates a parsed JSON payload into a SharedPageDoc */
export function parseSharedPageDoc(raw: unknown): { doc: SharedPageDoc, newer: boolean } {
  const f = raw as Partial<SharedPageDoc> | null
  if (!f || typeof f !== 'object' || f.app !== 'cerulean-page' || typeof f.format !== 'number' || !f.page || typeof f.page !== 'object') {
    throw new SharedPageError('Это не общая страница Cerulean')
  }
  const page = normalizeSharedPageMeta(f.page)
  const fields = new Set(page.props.map(p => p.id))
  const records: SharedRec[] = []
  if (Array.isArray(f.records)) {
    for (const item of f.records) {
      const rec = normalizeSharedRec(item, fields)
      if (rec) records.push(rec)
    }
  }
  const gone: Record<Id, number> = {}
  if (f.gone && typeof f.gone === 'object' && !Array.isArray(f.gone)) {
    for (const [id, at] of Object.entries(f.gone as Record<string, unknown>)) {
      if (typeof at === 'number' && Number.isFinite(at)) gone[id] = at
    }
  }
  const metaAt = typeof f.metaAt === 'number' && Number.isFinite(f.metaAt) ? f.metaAt : 0
  return {
    newer: f.format > SHARED_PAGE_FORMAT,
    doc: {
      app: 'cerulean-page',
      format: SHARED_PAGE_FORMAT,
      metaAt,
      page,
      records,
      gone
    }
  }
}

export function parseSharedPageText(text: string): { doc: SharedPageDoc, newer: boolean } {
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch {
    throw new SharedPageError('Не удалось прочитать данные страницы')
  }
  return parseSharedPageDoc(raw)
}

function remapId(id: Id, map: ReadonlyMap<Id, Id>): Id {
  return map.get(id) ?? id
}

function applySharedMetaToPage(
  meta: SharedPageMeta,
  localPageId: Id,
  idMap: ReadonlyMap<Id, Id>,
  base: Page,
  updatedAt?: number
): Page {
  const to = (id: Id) => remapId(id, idMap)
  const body = meta.body ? remapMentions(cloneJson(meta.body), to) : null
  const mentions = body ? mentionIds(body) : undefined
  const templates = meta.templates?.map(t => ({
    ...cloneJson(t),
    body: t.body ? remapMentions(cloneJson(t.body), to) : null
  }))
  const next: Page = {
    ...base,
    id: localPageId,
    kind: 'page',
    title: meta.title,
    glyph: meta.glyph,
    color: meta.color,
    hasDone: meta.hasDone,
    hasSubitems: meta.hasSubitems,
    subitemsDisplay: meta.subitemsDisplay,
    dueDisplay: meta.dueDisplay,
    body,
    mentions,
    props: cloneJson(meta.props),
    quantityPropId: meta.quantityPropId,
    departmentPropId: meta.departmentPropId,
    propOrder: meta.propOrder ? [...meta.propOrder] : undefined,
    views: meta.views.map((view) => {
      const nextView = sanitizeViewForShare(view)
      const local = base.views.find(v => v.id === view.id)
      if (local?.from !== undefined) nextView.from = local.from
      if (local?.pages) nextView.pages = [...local.pages]
      if (local?.asking !== undefined) nextView.asking = local.asking
      return nextView
    }),
    stocks: meta.stocks ? cloneJson(meta.stocks) : undefined,
    noun: [meta.noun[0], meta.noun[1], meta.noun[2]],
    titles: meta.titles,
    template: meta.template,
    templates
  }
  if (updatedAt !== undefined) next.updatedAt = updatedAt
  return next
}

function materializeRec(
  sr: SharedRec,
  localPageId: Id,
  idMap: ReadonlyMap<Id, Id>,
  existing?: Rec,
  overrideStamp?: number
): Rec {
  const to = (id: Id) => remapId(id, idMap)
  const id = to(sr.id)
  const parentId = sr.parentId ? to(sr.parentId) : null
  const body = sr.body ? remapMentions(cloneJson(sr.body), to) : null
  const mentions = body ? mentionIds(body) : undefined
  const links = sr.links?.map(to)
  const rec: Rec = {
    id,
    pageId: localPageId,
    parentId,
    text: sr.text,
    done: sr.done,
    ...(sr.doneAt !== undefined ? { doneAt: sr.doneAt } : {}),
    ...(sr.tickedAt !== undefined ? { tickedAt: sr.tickedAt } : {}),
    note: body ? '' : sr.note,
    body,
    ...(mentions?.length ? { mentions } : {}),
    values: cloneJson(sr.values),
    ...(sr.stockUnits ? { stockUnits: cloneJson(sr.stockUnits) } : {}),
    ...(sr.stockBuy ? { stockBuy: cloneJson(sr.stockBuy) } : {}),
    due: sr.due ? cloneJson(sr.due) : null,
    ...(sr.glyph !== undefined ? { glyph: sr.glyph } : {}),
    tags: [],
    ...(links?.length ? { links } : {}),
    via: existing?.via ?? 'manual',
    addedAt: sr.addedAt,
    order: sr.order,
    favorite: existing?.favorite ?? null,
    ...(existing?.personalUpdatedAt !== undefined ? { personalUpdatedAt: existing.personalUpdatedAt } : {}),
    ...(existing?.openedAt !== undefined ? { openedAt: existing.openedAt } : {}),
    deletedAt: sr.deletedAt,
    updatedAt: overrideStamp ?? sr.updatedAt
  }
  return rec
}

/**
 * Turns a SharedPageDoc into a local Page + Rec[] ready to save or preview.
 * Pass `freshIds: true` when importing a standalone copy («Сохранить копию») so IDs never collide;
 * keep `freshIds: false` (default) when joining a live shared page so record IDs stay aligned for LWW sync.
 */
export function materializeSharedPage(
  doc: SharedPageDoc,
  opts: {
    localPageId?: Id
    freshIds?: boolean
    idPrefix?: string
    now?: number
    order?: number
    sectionId?: Id | null
    stamp?: number
  } = {}
): { page: Page, records: Rec[] } {
  const now = opts.now ?? Date.now()
  const localPageId = opts.localPageId ?? uid('p')
  const idMap = new Map<Id, Id>([[SHARED_SELF_ID, localPageId]])
  const sourceRecords = opts.freshIds ? doc.records.filter(r => !r.deletedAt) : doc.records
  for (const r of sourceRecords) {
    idMap.set(r.id, opts.freshIds ? uid('r') : toLocalRecId(r.id, opts.idPrefix))
  }
  const basePage: Page = {
    id: localPageId,
    kind: 'page',
    title: doc.page.title,
    glyph: doc.page.glyph,
    color: doc.page.color,
    sectionId: opts.sectionId ?? null,
    order: opts.order ?? 0,
    hasDone: doc.page.hasDone,
    description: '',
    props: [],
    views: [],
    favorite: null,
    noun: ['запись', 'записи', 'записей'],
    createdAt: now,
    openedAt: now,
    seenAt: now,
    deletedAt: null
  }
  const pageStamp = opts.freshIds ? (opts.stamp ?? now) : doc.metaAt
  const page = applySharedMetaToPage(doc.page, localPageId, idMap, basePage, pageStamp)
  const records = sourceRecords.map(r => materializeRec(r, localPageId, idMap, undefined, opts.freshIds ? (opts.stamp ?? now) : r.updatedAt))
  if (!opts.freshIds) return { page, records }

  const { tables, ...schema } = clonePageSchema(page)
  for (const row of records) {
    row.values = remapValues(row.values, page.props, tables)
    if (row.stockUnits) row.stockUnits = remapStockMap(row.stockUnits, tables)
    if (row.stockBuy) row.stockBuy = remapStockMap(row.stockBuy, tables)
  }
  return { page: { ...page, ...schema }, records }
}

// ---------- LWW merge ----------

export interface SharedMergeResult {
  /** Updated local Page when remote metaAt won (preserves all personal layout fields), else null */
  pageUpdate: Page | null
  /** Remote records that won locally (ready to apply with their remote updatedAt preserved) */
  takeRecords: Rec[]
  /** Local records on this page deleted by a remote tombstone (local IDs) */
  dropRecords: Id[]
  /** Remote room record IDs skipped locally because a newer/conflicting foreign record owns that local ID on another page */
  ignoredForeignIds: Id[]
  /** Combined room document reflecting both sides' latest state */
  mergedDoc: SharedPageDoc
  /** True when local state has anything newer than `there`, so the caller should push `mergedDoc` */
  ahead: boolean
  /** Highest timestamp observed in `there`, used to advance the local monotonic clock */
  top: number
}

function recContentFingerprint(rec: SharedRec): string {
  const { updatedAt: _updatedAt, ...content } = rec
  return stableJson(content)
}

/**
 * Pure per-object LWW merge between this device's packed shared page (`here`) and the remote room (`there`).
 * Preserves personal page layout (`sectionId`, `order`, `homeOrder`, `favorite`, `description`, `departmentMemory`,
 * `openedAt`, `seenAt`, `deletedAt`) and never clobbers records moved out to a different local page (`foreignRecords`).
 * When `idPrefix` is set on the share binding, maps between canonical room record IDs and local namespaced IDs.
 * When `readonly` is true (viewer role), `there` is always authoritative for shared content so local-only metadata
 * touches (like personal favorites) never block incoming collaborator edits.
 */
export function mergeSharedDocs(
  here: SharedPageDoc,
  there: SharedPageDoc,
  localPage: Page,
  localPageRecords: ReadonlyMap<Id, Rec>,
  foreignRecords: ReadonlyMap<Id, Rec> = new Map(),
  idPrefix?: string,
  readonly = false
): SharedMergeResult {
  const localPageId = localPage.id
  const localByRoomId = new Map<Id, Rec>()
  for (const r of localPageRecords.values()) {
    localByRoomId.set(toRoomRecId(r.id, idPrefix), r)
  }

  const mine = new Map<Id, SharedRec>(here.records.map(r => [r.id, r]))
  const theirs = new Map<Id, SharedRec>(there.records.map(r => [r.id, r]))
  const allIds = new Set<Id>([
    ...mine.keys(),
    ...theirs.keys(),
    ...Object.keys(here.gone),
    ...Object.keys(there.gone)
  ])
  const resolveLocal = (roomId: Id): Id => localByRoomId.get(roomId)?.id ?? toLocalRecId(roomId, idPrefix)
  const idMap = new Map<Id, Id>([[SHARED_SELF_ID, localPageId]])
  for (const roomId of allIds) idMap.set(roomId, resolveLocal(roomId))

  let ahead = false
  let top = there.metaAt

  // 1. Page metadata LWW (viewers always mirror `there` when shared page content differs)
  let pageUpdate: Page | null = null
  let mergedMeta = here.page
  let mergedMetaAt = here.metaAt
  if (readonly) {
    mergedMeta = there.page
    mergedMetaAt = there.metaAt
    if (metaFingerprint(here.page) !== metaFingerprint(there.page)) {
      pageUpdate = applySharedMetaToPage(
        there.page,
        localPageId,
        idMap,
        localPage,
        Math.max(localPage.updatedAt ?? 0, there.metaAt)
      )
    }
  } else if (there.metaAt > here.metaAt) {
    mergedMeta = there.page
    mergedMetaAt = there.metaAt
    pageUpdate = applySharedMetaToPage(
      there.page,
      localPageId,
      idMap,
      localPage,
      Math.max(localPage.updatedAt ?? 0, there.metaAt)
    )
  } else if (here.metaAt > there.metaAt) {
    ahead = true
  } else if (metaFingerprint(here.page) !== metaFingerprint(there.page)) {
    // Equal timestamp tie-break: deterministic lexical comparison so both devices converge without looping
    if (metaFingerprint(there.page) > metaFingerprint(here.page)) {
      mergedMeta = there.page
      pageUpdate = applySharedMetaToPage(there.page, localPageId, idMap, localPage, Math.max(localPage.updatedAt ?? 0, there.metaAt))
    } else {
      ahead = true
    }
  }

  // 2. Records + tombstones LWW
  for (const r of there.records) top = Math.max(top, r.updatedAt)
  for (const at of Object.values(there.gone)) top = Math.max(top, at)

  const takeRecords: Rec[] = []
  const dropRecords: Id[] = []
  const ignoredForeignIds: Id[] = []
  const mergedRecords: SharedRec[] = []
  const mergedGone: Record<Id, number> = {}
  const fields = new Set(mergedMeta.props.map(p => p.id))
  const localFields = new Set(localPage.props.map(p => p.id))
  // A record and its page schema can have different winners in the same round trip.
  function inSchema(record: SharedRec | undefined, source: SharedPageMeta) {
    if (!record || source === mergedMeta) return record
    const { values, stockUnits, stockBuy, ...rest } = record
    return { ...rest, ...recordFields({ values, stockUnits, stockBuy }, fields) }
  }
  function takeRemote(record: SharedRec) {
    const existing = localByRoomId.get(record.id)
    const next = materializeRec(record, localPageId, idMap, existing)
    if (existing) {
      // Preserve dormant values and links without undoing an explicit clear of a visible field.
      for (const [id, value] of Object.entries(existing.values)) {
        if (!localFields.has(id) && !fields.has(id)) next.values[id] = value
      }
      if (existing.valueOrigins) next.valueOrigins = { ...existing.valueOrigins }
      // An unchanged public note may be a flattened version of local @mentions.
      if (existing.body && stableJson(mine.get(record.id)?.body) === stableJson(record.body)) {
        next.body = cloneJson(existing.body)
        next.mentions = mentionIds(next.body)
      }
      const privateLinks = existing.links?.filter(id => id !== localPageId && !localPageRecords.has(id))
      if (privateLinks?.length) next.links = [...new Set([...(next.links ?? []), ...privateLinks])]
    }
    takeRecords.push(next)
  }

  for (const id of allIds) {
    const h = inSchema(mine.get(id), here.page)
    const t = inSchema(theirs.get(id), there.page)
    const gh = here.gone[id] ?? -1
    const gt = there.gone[id] ?? -1
    let g = readonly ? gt : Math.max(gh, gt)

    // Protect records that were moved out of this shared page to another local page
    const foreign = !h ? foreignRecords.get(id) : undefined
    if (foreign) {
      if (readonly) {
        ignoredForeignIds.push(id)
        if (t) mergedRecords.push(t)
        if (gt >= 0) mergedGone[id] = gt
        continue
      }
      const fStamp = foreign.updatedAt ?? foreign.addedAt ?? 0
      const ut = t ? t.updatedAt : -1
      if (fStamp > ut) {
        // Stamp move-out tombstone strictly below fStamp so it beats all older versions in this room
        // while losing to the moved record at fStamp in personal multi-device S3 sync.
        const moveGone = Math.max(0, fStamp - 1)
        g = Math.max(g, moveGone)
        mergedGone[id] = g
        if (t || gt < g) ahead = true
        continue
      }
      // Remote record is >= local foreign record: leave foreign record untouched and exclude from knownRecordIds
      ignoredForeignIds.push(id)
      if (t) mergedRecords.push(t)
      if (g >= 0) mergedGone[id] = g
      continue
    }

    if (g >= 0) mergedGone[id] = g

    if (readonly) {
      if (t && gt < t.updatedAt) {
        mergedRecords.push(t)
        if (!h || recContentFingerprint(h) !== recContentFingerprint(t)) {
          takeRemote(t)
        }
      } else if (h) {
        dropRecords.push(resolveLocal(id))
      }
      continue
    }

    const uh = h ? h.updatedAt : -1
    const ut = t ? t.updatedAt : -1

    if (g >= 0 && g >= uh && g >= ut) {
      if (h) dropRecords.push(resolveLocal(id))
      if (t || gt < g) ahead = true
    } else if (t && ut > uh) {
      mergedRecords.push(t)
      takeRemote(t)
    } else if (h && uh > ut) {
      mergedRecords.push(h)
      ahead = true
    } else if (h && t) {
      // Equal updatedAt: deterministic tie-break on canonical content
      const sh = stableJson(h)
      const st = stableJson(t)
      if (st > sh) {
        mergedRecords.push(t)
        takeRemote(t)
      } else {
        mergedRecords.push(h)
        if (sh !== st) ahead = true
      }
    } else if (h) {
      mergedRecords.push(h)
      ahead = true
    } else if (t) {
      mergedRecords.push(t)
      takeRemote(t)
    }
  }

  return {
    pageUpdate,
    takeRecords,
    dropRecords,
    ignoredForeignIds,
    mergedDoc: {
      app: 'cerulean-page',
      format: SHARED_PAGE_FORMAT,
      metaAt: mergedMetaAt,
      page: mergedMeta,
      records: mergedRecords,
      gone: mergedGone
    },
    ahead,
    top
  }
}

// ---------- serverless #snapshot= URL codec ----------

const enc = new TextEncoder()
const dec = new TextDecoder()

export function toBase64Url(bytes: Uint8Array): string {
  let bin = ''
  const chunk = 0x8000
  for (let i = 0; i < bytes.length; i += chunk) {
    bin += String.fromCharCode(...bytes.subarray(i, i + chunk))
  }
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

export function fromBase64Url(str: string): Uint8Array<ArrayBuffer> {
  if (!str || !/^[A-Za-z0-9_-]+$/.test(str)) throw new SharedPageError('Неверный формат ссылки')
  const pad = str.length % 4 === 0 ? '' : '='.repeat(4 - (str.length % 4))
  const bin = atob(str.replace(/-/g, '+').replace(/_/g, '/') + pad)
  const buf = new ArrayBuffer(bin.length)
  const out = new Uint8Array(buf)
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
  return out
}

async function streamTransform(
  bytes: Uint8Array<ArrayBuffer>,
  stream: { readable: ReadableStream<Uint8Array>, writable: WritableStream<BufferSource> },
  maxBytes?: number
): Promise<Uint8Array<ArrayBuffer>> {
  const writer = stream.writable.getWriter()
  const writeDone = writer.write(bytes).then(() => writer.close())
  const reader = stream.readable.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  try {
    while (true) {
      const { value, done } = await reader.read()
      if (done) break
      total += value.byteLength
      if (maxBytes && total > maxBytes) {
        await reader.cancel().catch(() => {})
        throw new SharedPageError('Снимок слишком большой')
      }
      chunks.push(value)
    }
    await writeDone
  } catch (err) {
    await writeDone.catch(() => {})
    throw err
  }
  const out = new Uint8Array(new ArrayBuffer(total))
  let offset = 0
  for (const c of chunks) {
    out.set(c, offset)
    offset += c.byteLength
  }
  return out
}

/** Encodes a SharedPageDoc into a compact URL-safe snapshot token (`s1z.<deflate-raw>` or `s1.<raw>`) */
export async function encodeSnapshotToken(doc: SharedPageDoc): Promise<string> {
  const rawBytes = enc.encode(JSON.stringify(doc)) as Uint8Array<ArrayBuffer>
  if (typeof CompressionStream !== 'undefined') {
    try {
      const compressed = await streamTransform(rawBytes, new CompressionStream('deflate-raw'))
      if (compressed.byteLength < rawBytes.byteLength) {
        return `s1z.${toBase64Url(compressed)}`
      }
    } catch {
      // Fall back to plain base64url when deflate-raw is unsupported in the host runtime
    }
  }
  return `s1.${toBase64Url(rawBytes)}`
}

export function extractSnapshotToken(input: string): string | null {
  const s = input.trim()
  if (!s) return null
  const fromHash = /#snapshot=(s1z?\.[A-Za-z0-9_-]+)/.exec(s)
  if (fromHash?.[1]) return fromHash[1]
  if (/^s1z?\.[A-Za-z0-9_-]+$/.test(s)) return s
  return null
}

/** Decodes a `#snapshot=` URL or raw token back into a migrated SharedPageDoc */
export async function decodeSnapshotToken(input: string): Promise<{ doc: SharedPageDoc, newer: boolean }> {
  const token = extractSnapshotToken(input)
  if (!token) throw new SharedPageError('Неверная ссылка снимка страницы')
  let jsonBytes: Uint8Array
  if (token.startsWith('s1z.')) {
    if (typeof DecompressionStream === 'undefined') {
      throw new SharedPageError('Этот браузер не поддерживает распаковку сжатого снимка')
    }
    const compressed = fromBase64Url(token.slice(4))
    try {
      jsonBytes = await streamTransform(compressed, new DecompressionStream('deflate-raw'), MAX_SNAPSHOT_BYTES)
    } catch (err) {
      if (err instanceof SharedPageError) throw err
      throw new SharedPageError('Снимок повреждён или обрезан')
    }
  } else if (token.startsWith('s1.')) {
    jsonBytes = fromBase64Url(token.slice(3))
    if (jsonBytes.byteLength > MAX_SNAPSHOT_BYTES) throw new SharedPageError('Снимок слишком большой')
  } else {
    throw new SharedPageError('Неподдерживаемый формат снимка')
  }
  return parseSharedPageText(dec.decode(jsonBytes))
}

export function formatSnapshotLink(token: string, origin: string): string {
  const base = origin.replace(/\/+$/, '')
  return `${base}/share#snapshot=${token}`
}
