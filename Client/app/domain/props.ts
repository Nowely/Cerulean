// A page's properties as one ordered list: its own (Количество, Отдел…) and the built-in Срок and Заметка.
// What the list and the editor read, and how a value survives a type change. Plain data in, plain data out;
// the store applies the result.
import type { BuiltinProp, Id, Page, PageColor, PropDef, PropDisplay, PropOption, PropType, Rec, ViewDef } from './types'
import { PAGE_COLORS } from './types'
import { formatTextQuantity, stepDecimal, stepQuantity } from './quantity'
import { formatAdded, formatDueLong } from './dates'

export type Value = Rec['values'][string]

export interface ListedProp {
  /** The property id, or 'due' / 'note' for the built-in ones */
  key: Id | BuiltinProp
  name: string
  type: PropType
  builtin: boolean
  /** Effective visibility for property rows on the record card. The note lives in the document body. */
  display?: PropDisplay
  prop?: PropDef
}

const BUILTINS: { key: BuiltinProp, name: string, type: PropType }[] = [
  { key: 'due', name: 'Срок', type: 'date' },
  { key: 'note', name: 'Заметка', type: 'text' }
]

export { TYPE_NAMES } from './types'

export const TYPE_ICONS: Record<PropType, string> = {
  text: 'i-lucide-text',
  number: 'i-lucide-hash',
  select: 'i-lucide-circle-chevron-down',
  date: 'i-lucide-calendar',
  checkbox: 'i-lucide-check-square',
  url: 'i-lucide-link-2',
  created: 'i-lucide-clock-3',
  updated: 'i-lucide-history'
}

export interface PropTypeMeta {
  type: PropType
  label: string
  defaultName: string
  description: string
  icon: string
  group: 'basic' | 'system'
  /** Created immediately in 1 tap with its default name */
  quickCreate?: boolean
}

export const TYPE_CATALOG: PropTypeMeta[] = [
  { type: 'text', label: 'Текст', defaultName: 'Текст', description: 'Короткий текст, комментарий', icon: TYPE_ICONS.text, group: 'basic' },
  { type: 'number', label: 'Число', defaultName: 'Число', description: 'Счётчик, сумма, единицы', icon: TYPE_ICONS.number, group: 'basic' },
  { type: 'select', label: 'Выбор', defaultName: 'Выбор', description: 'Статус, категория, тег', icon: TYPE_ICONS.select, group: 'basic' },
  { type: 'date', label: 'Дата', defaultName: 'Дата', description: 'День или дедлайн', icon: TYPE_ICONS.date, group: 'basic' },
  { type: 'checkbox', label: 'Флажок', defaultName: 'Флажок', description: 'Да / нет в один тап', icon: TYPE_ICONS.checkbox, group: 'basic', quickCreate: true },
  { type: 'url', label: 'Ссылка', defaultName: 'Ссылка', description: 'Веб-адрес, открывается по тапу', icon: TYPE_ICONS.url, group: 'basic' },
  { type: 'created', label: 'Время создания', defaultName: 'Создано', description: 'Заполняется автоматически', icon: TYPE_ICONS.created, group: 'system', quickCreate: true },
  { type: 'updated', label: 'Время изменения', defaultName: 'Изменено', description: 'Обновляется при правках', icon: TYPE_ICONS.updated, group: 'system', quickCreate: true }
]

/** True for read-only auto-computed system property types (`created`, `updated`). */
export const isSystemPropType = (type: PropType | undefined): boolean => type === 'created' || type === 'updated'

export const RECORD_DISPLAY_LABEL = 'В записях этой страницы'
export const DISPLAY_MODES: { value: PropDisplay, label: string }[] = [
  { value: 'always', label: 'Всегда' },
  { value: 'nonEmpty', label: 'Если заполнено' },
  { value: 'never', label: 'Скрывать' }
]

/** Effective record-card visibility mode for a saved property or a draft. */
export function propDisplayOf(prop: Pick<PropDef, 'type' | 'display'>): PropDisplay {
  if (prop.display) return prop.display
  return isSystemPropType(prop.type) || prop.type === 'checkbox' ? 'always' : 'nonEmpty'
}

export function dueDisplayOf(page: Page): PropDisplay {
  return page.dueDisplay ?? (page.kind === 'inbox' ? 'always' : 'nonEmpty')
}

/** Whether opt-in subitems are active for a page (explicit toggle, legacy goal template, or existing subitems). */
export function pageHasSubitems(page: Page | undefined, hasChildren: (pageId: Id) => boolean): boolean {
  if (!page || page.kind !== 'page') return false
  if (page.hasSubitems !== undefined) return page.hasSubitems
  return page.template === 'goal' || hasChildren(page.id)
}

/** Card visibility mode for the managed Подпункты property row on a record card (defaults to 'nonEmpty'). */
export function subitemsDisplayOf(page: Page | undefined): PropDisplay {
  return page?.subitemsDisplay ?? 'nonEmpty'
}

/** Unique property name on a page («Создано», «Создано 2», ...). */
export function uniquePropName(page: Page, base: string): string {
  const taken = new Set(page.props.map(p => p.name.trim().toLowerCase()))
  if (!taken.has(base.toLowerCase())) return base
  let n = 2
  while (taken.has(`${base} ${n}`.toLowerCase())) n++
  return `${base} ${n}`
}

const isBuiltin = (k: string): k is BuiltinProp => k === 'due' || k === 'note'

/** A number's «Норма» goes with its number: it is not listed on its own and leaves with it */
export const isNorm = (page: Pick<Page, 'props'>, p: PropDef) => page.props.some(x => x.normProp === p.id)

/** Explicit stock properties are identified by their configured IDs, never by name. */
export const isStockProperty = (page: Pick<Page, 'stocks'>, id: Id): boolean =>
  !!page.stocks?.some(s => s.amountProp === id || s.normProp === id)

/** A moved record can carry fields from other pages. Never infer an owner for a reused ID or stock pair. */
export function indexMoveProperties(pages: Page[]) {
  const fields = new Map<Id, { pageId: Id, prop: PropDef } | undefined>()
  for (const page of pages) {
    for (const prop of page.props) {
      fields.set(prop.id, fields.has(prop.id) || isStockProperty(page, prop.id) ? undefined : { pageId: page.id, prop })
    }
  }
  return fields
}

/** Only legacy pages with no role key can use the original label. Migration pins that result. */
export function quantityProp(page: Pick<Page, 'props' | 'quantityPropId' | 'stocks'>): PropDef | undefined {
  if (page.quantityPropId === null) return
  const matches = page.props.filter(p =>
    (page.quantityPropId === undefined ? p.name === 'Количество' : p.id === page.quantityPropId)
    && (p.type === 'text' || p.type === 'number')
    && !p.normProp && !isNorm(page, p) && !isStockProperty(page, p.id))
  return matches.length === 1 ? matches[0] : undefined
}

/** Only the designated text quantity can be stepped. Stock fields use their own controls. */
export function canCount(page: Page, prop: PropDef): boolean {
  if (prop.type === 'text') return quantityProp(page)?.id === prop.id
  return prop.type === 'number' && !prop.normProp && !isNorm(page, prop) && !isStockProperty(page, prop.id)
}

export function isCounter(page: Page, prop: PropDef): boolean {
  return prop.counter !== false && canCount(page, prop)
}

export function isListCounter(page: Page, prop: PropDef): boolean {
  return isCounter(page, prop) || (prop.type === 'number' && !!page.stocks?.some(s => s.amountProp === prop.id && s.normProp === prop.normProp))
}

function hasFilledCounterValue(value: Rec['values'][string] | undefined): boolean {
  if (typeof value === 'number') return Number.isFinite(value)
  if (typeof value === 'string') return value.trim().length > 0
  return hasValue(value)
}

/** A row offers one starter only if none of its visible counters already has a value. */
export function emptyListCounters(page: Page, view: ViewDef, rec: Rec): PropDef[] {
  if (view.layout !== 'list' || (view.from && view.from !== 'self') || !view.emptyCounters?.length || rec.done || rec.parentId) return []
  const choices: PropDef[] = []
  for (const prop of page.props) {
    if (!view.shown.includes(prop.id)) continue
    const value = rec.values[prop.id]
    // Older pages can display a stock amount without an explicit stock configuration.
    if (prop.normProp && typeof value === 'number' && Number.isFinite(value)) return []
    if (!isListCounter(page, prop)) continue
    if (hasFilledCounterValue(value)) return []
    if (view.emptyCounters.includes(prop.id)) choices.push(prop)
  }
  return choices
}

/** Shopping behaviour also applies to ordinary pages with a quantity counter. */
export function isListPage(page: Page): boolean {
  return page.template === 'shop' || !!quantityProp(page)
}

/**
 * Every key in order: what `propOrder` knows, then a property it does not know yet right after the last own one,
 * Срок and Заметка last when missing. Old pages have no `propOrder` and read as own ones, Срок, Заметка.
 */
export function propKeys(page: Page): (Id | BuiltinProp)[] {
  const own = new Set(page.props.map(p => p.id))
  const keys: (Id | BuiltinProp)[] = []
  for (const k of page.propOrder ?? []) {
    if ((own.has(k) || isBuiltin(k)) && !keys.includes(k)) keys.push(k)
  }
  for (const p of page.props) {
    if (!keys.includes(p.id)) keys.splice(afterOwn(keys, own), 0, p.id)
  }
  for (const b of BUILTINS) if (!keys.includes(b.key)) keys.push(b.key)
  return keys
}

/** Where a new property goes: after the page's own ones, before Срок and Заметка when they come after them */
function afterOwn(keys: string[], own: Set<string>): number {
  for (let i = keys.length - 1; i >= 0; i--) if (own.has(keys[i]!)) return i + 1
  const first = keys.findIndex(isBuiltin)
  return first < 0 ? keys.length : first
}

/** The list «Свойства» shows, in order; `norms` keeps the «Норма» properties too (the record page shows their values) */
export function propList(page: Page, opts: { norms?: boolean } = {}): ListedProp[] {
  const out: ListedProp[] = []
  for (const key of propKeys(page)) {
    const b = BUILTINS.find(x => x.key === key)
    if (b) {
      out.push({ ...b, builtin: true, display: key === 'due' ? dueDisplayOf(page) : undefined })
      continue
    }
    const prop = page.props.find(p => p.id === key)!
    if (!opts.norms && isNorm(page, prop)) continue
    out.push({ key, name: prop.name, type: prop.type, builtin: false, prop, display: propDisplayOf(prop) })
  }
  return out
}

/** The full order after the listed keys were rearranged: a «Норма» rides right after its number */
export function orderFromListed(page: Page, listed: (Id | BuiltinProp)[]): (Id | BuiltinProp)[] {
  const out: (Id | BuiltinProp)[] = []
  for (const k of listed) {
    out.push(k)
    const norm = page.props.find(p => p.id === k)?.normProp
    if (norm && page.props.some(p => p.id === norm)) out.push(norm)
  }
  // Anything the caller did not know about keeps its place at the end
  for (const k of propKeys(page)) if (!out.includes(k)) out.push(k)
  return out
}

export const hasValue = (v: Value | undefined): v is string | number | true =>
  v !== null && v !== undefined && v !== '' && v !== false

/** The colour of an option's dot: its own, or one by position for options made before options had colours */
export function optionColor(options: PropOption[], option: PropOption, index?: number): PageColor {
  if (option.color) return option.color
  const i = Math.max(0, index ?? options.findIndex(o => o.id === option.id))
  return PAGE_COLORS[i % PAGE_COLORS.length]!
}

/** A «Выбор» value as its pill (v23, «Везде»): the option's name and colour, or null for no value or another type */
export function optionOf(prop: PropDef | undefined, value: Value | undefined): { name: string, color: PageColor } | null {
  if (prop?.type !== 'select' || !hasValue(value)) return null
  const option = prop.options?.find(o => o.id === value)
  return option ? { name: option.name, color: optionColor(prop.options!, option) } : null
}

/** «+ Вариант» takes the first colour no option has yet, then goes round again */
export function nextColor(options: PropOption[]): PageColor {
  const used = new Set(options.map(o => o.color))
  return PAGE_COLORS.find(c => !used.has(c)) ?? PAGE_COLORS[options.length % PAGE_COLORS.length]!
}

const EXPLICIT_SCHEME = /^[a-z][a-z\d+.-]*:/i
const HOST_PORT = /^(?:localhost|[a-z\d][a-z\d.-]*):\d+(?:[/?#]|$)/i
const BARE_INTRANET_OR_LOCAL = /^(?:localhost(?::\d+)?(?:[/?#]|$)|[a-z][a-z\d-]*(?::\d+|[/?#])|(?:\d{1,3}\.){3}\d{1,3}(?::\d+)?(?:[/?#]|$)|\[[0-9a-f:]+\](?::\d+)?(?:[/?#]|$))/i
const MAILTO_ADDR = /^[^@\s]+@[^@\s]+$/

/** Safe external URL (allows http/https/mailto; prepends https:// only for genuine hosts, never bare words or relative paths). */
export function safeHref(raw: string): string | null {
  const trimmed = raw.trim()
  if (!trimmed || /\s/.test(trimmed)) return null
  const hasScheme = EXPLICIT_SCHEME.test(trimmed) && !HOST_PORT.test(trimmed)
  if (!hasScheme && (/^[/#?.]/.test(trimmed) || (!trimmed.includes('.') && !BARE_INTRANET_OR_LOCAL.test(trimmed)))) return null
  const candidate = hasScheme ? trimmed : `https://${trimmed}`
  try {
    const url = new URL(candidate)
    if (url.protocol === 'mailto:') {
      const addr = decodeURIComponent(url.pathname).trim()
      return MAILTO_ADDR.test(addr) ? url.href : null
    }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null
    if (!url.hostname) return null
    if (!hasScheme) {
      const host = url.hostname.toLowerCase()
      if (host.startsWith('.') || host.endsWith('.') || host.includes('..')) return null
      if (host !== 'localhost' && !host.includes('.') && !host.startsWith('[') && !BARE_INTRANET_OR_LOCAL.test(trimmed)) return null
    }
    return url.href
  } catch {
    return null
  }
}

/** Compact readable label for a URL chip (`notion.so/help`). */
export function shortUrl(raw: string): string {
  const clean = raw.trim().replace(/^https?:\/\/(www\.)?/i, '').replace(/\/$/, '')
  return clean.length > 32 ? `${clean.slice(0, 31)}…` : clean
}

const ISO = /^\d{4}-\d{2}-\d{2}$/

/** A stored property value as formatted text: an option's name, «10 шт», «25 октября», «Да». */
export function formatValue(prop: PropDef, value: Value | undefined, now: number): string {
  if (prop.type === 'checkbox') return value === true ? 'Да' : ''
  if (!hasValue(value)) return ''
  if (prop.type === 'select') return prop.options?.find(o => o.id === value)?.name ?? ''
  if (prop.type === 'date' && typeof value === 'string' && ISO.test(value)) return formatDueLong({ date: value }, now).split(' · ')[0]!
  if (prop.type === 'url') return typeof value === 'string' ? shortUrl(value) : String(value)
  const text = typeof value === 'number' ? String(value).replace('.', ',') : String(value)
  return prop.type === 'number' && prop.unit && typeof value === 'number' ? `${text} ${prop.unit}` : text
}

/** Formats any property (including auto-computed `created` and `updated`) for a given record. */
export function formatRecordProp(prop: PropDef, rec: Rec, now: number): string {
  if (prop.type === 'created') return formatAdded(rec.addedAt, now)
  if (prop.type === 'updated') return formatAdded(rec.updatedAt ?? rec.addedAt, now)
  const text = formatValue(prop, rec.values[prop.id], now)
  return prop.type === 'text' ? formatTextQuantity(text, prop.unit) : text
}

/** Prefer the visible chip in search results, but also match the complete address. */
export function propSearchValues(prop: PropDef, rec: Rec, now: number): string[] {
  const label = formatRecordProp(prop, rec, now)
  const url = prop.type === 'url' && rec.values[prop.id]
  return typeof url === 'string' && url !== label ? [label, url] : [label]
}

/** Keep automatic values and type conversions decimal-only. */
export function readNumber(text: string): number | null {
  const t = text.trim()
  if (!/^-?\d+([.,]\d+)?$/.test(t)) return null
  const value = Number(t.replace(',', '.'))
  return Number.isFinite(value) ? value : null
}

/** An explicit number field: null clears it, undefined rejects the edit. */
export function readNumberInput(text: string): number | null | undefined {
  const t = text.trim().replaceAll('−', '-')
  if (!t) return null
  if (!/^[+-]?(?:\d+(?:[.,]\d*)?|[.,]\d+)(?:e[+-]?\d+)?$/i.test(t)) return undefined
  const value = Number(t.replace(',', '.'))
  return Number.isFinite(value) ? value : undefined
}

/** Only an empty counter starts from zero. A malformed stored value needs an explicit edit. */
export function stepNumberValue(value: Value | undefined, direction: -1 | 1): number | null {
  if (value == null || value === '') return direction
  if (typeof value !== 'number') return null
  const next = stepDecimal(value, direction)
  return next === null ? null : Number(next)
}

/** Preserve the counter's storage type. An ordinary value or a malformed counter needs an explicit edit. */
export function stepCounterValue(page: Page, prop: PropDef, value: Value | undefined, direction: -1 | 1): string | number | null {
  if (!isCounter(page, prop)) return null
  if (prop.type === 'number') return stepNumberValue(value, direction)
  return typeof value === 'boolean' ? null : stepQuantity(value, direction)
}

/** Only explicit valid ISO calendar dates convert without a model. */
export function readDate(text: string): string | null {
  const t = text.trim()
  if (!ISO.test(t)) return null
  const [y, m, d] = t.split('-').map(Number) as [number, number, number]
  const dt = new Date(y, m - 1, d)
  return dt.getFullYear() === y && dt.getMonth() === m - 1 && dt.getDate() === d ? t : null
}

export function readCheckbox(text: string): boolean {
  return /^(true|1|✓|✔|\+)$/i.test(text.trim())
}

/**
 * A type change converts what it can. Текст ↔ Выбор keeps every value (each distinct text becomes an option, found
 * by name among the options the property had before); Число and Дата become text as written; a text that reads as a
 * number or a date converts. System types (`created`/`updated`) are auto-computed and drop stored manual values.
 */
export function convertValues(prop: PropDef, type: PropType, entries: [Id, Value][], now: number, newId: () => Id) {
  const was = prop.options ?? prop.stash ?? []
  const options: PropOption[] = prop.type === 'select' ? [...was] : (prop.stash ?? []).map(o => ({ ...o }))
  const values = new Map<Id, Value>()
  const dropped: Id[] = []
  for (const [id, value] of entries) {
    if (!hasValue(value)) continue
    // Date and URL labels omit parts of the stored value. Keep the original string.
    const keepString = (prop.type === 'url' || prop.type === 'date') && typeof value === 'string' && (type === 'text' || type === 'select')
    const rawText = keepString ? value : formatValue(prop, value, now).trim()
    const text = prop.type === 'text' && prop.unit && type === 'select' ? formatTextQuantity(rawText, prop.unit) : rawText
    let next: Value = null
    if (isSystemPropType(type)) next = null
    else if (type === 'text' || type === 'url') next = text || null
    else if (type === 'number') next = typeof value === 'boolean' ? (value ? 1 : null) : readNumber(text)
    else if (type === 'date') next = readDate(text)
    else if (type === 'checkbox') next = value === true || readCheckbox(text) ? true : null
    else if (type === 'select' && text) {
      let o = options.find(x => keepString ? x.name === text : x.name.toLowerCase() === text.toLowerCase())
      if (!o) {
        o = { id: newId(), name: text, color: nextColor(options) }
        options.push(o)
      }
      next = o.id
    }
    values.set(id, next)
    if (next === null) dropped.push(id)
  }
  const { options: _o, stash: _s, unit: _u, ...rest } = prop
  const def: PropDef = { ...rest, type }
  if (type === 'select') def.options = options
  else if (prop.type === 'select' || prop.stash) def.stash = prop.type === 'select' ? was : prop.stash
  // A unit belongs to numbers: a number turned into text carries it in its words («10 шт»)
  if (type === 'number' && prop.unit) def.unit = prop.unit
  return { prop: def, values, dropped }
}

/** A property can be created as soon as it has a non-empty name (Select options can be added inline in the picker). */
export function canCreate(draft: { name: string, type: PropType, options?: PropOption[] }): boolean {
  return !!draft.name.trim()
}
