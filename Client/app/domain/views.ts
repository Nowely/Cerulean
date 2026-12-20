// A view is a saved way to look at a page: which records, in what order, grouped how
import type { Due, DueChip, FilterRule, GroupBy, Id, Page, PropDef, Rec, ViewDef } from './types'
import { addDays, dayKey, formatDue } from './dates'
import { fold, ofProp } from './text'
import { searchText, type NameOf } from './body'
import { propSearchValues } from './props'
import { matchesStock, needsRefill, stockSection, tracksStock } from './stock'

export interface Group {
  key: string
  label: string
  /** Due groups: «Просрочено» is written in warn */
  tone?: 'warn'
  records: Rec[]
  /** Derived inventory section; its key is never a writable property value. */
  stock?: boolean
  /** Count before folding or the long-list limit. */
  replenishCount?: number
  /** First manual position among roots behind «Показать ещё». */
  minHiddenOrder?: number
}

function matches(rec: Rec, rule: FilterRule, page?: Page, now = Date.now()): boolean {
  const prop = page?.props.find(p => p.id === rule.field)
  const value = rule.field === 'done'
    ? rec.done
    : rule.field === 'due'
      ? rec.due?.date ?? null
      : prop?.type === 'created'
        ? rec.addedAt
        : prop?.type === 'updated'
          ? (rec.updatedAt ?? rec.addedAt)
          : prop?.type === 'checkbox'
            ? rec.values[rule.field] === true
            : rec.values[rule.field] ?? null
  const empty = prop?.type === 'checkbox'
    ? value !== true
    : value === null || value === '' || value === false
  if (rule.op === 'empty') return empty
  if (rule.op === 'notEmpty') return !empty
  if (rule.op === 'is') {
    if ((prop?.type === 'created' || prop?.type === 'updated') && typeof value === 'number' && typeof rule.value === 'string') {
      const today = dayKey(now)
      const d = dayKey(value)
      if (rule.value === 'today') return d === today
      if (rule.value === 'week') return d >= addDays(today, -6) && d <= today
    }
    return value === rule.value
  }
  if (rule.op === 'isNot') return value !== rule.value
  if (rule.op === 'contains') {
    if (typeof value !== 'string' || typeof rule.value !== 'string') return false
    return fold(value).includes(fold(rule.value))
  }
  if (rule.op === 'gt') return typeof value === 'number' && typeof rule.value === 'number' && value > rule.value
  if (rule.op === 'lt') return typeof value === 'number' && typeof rule.value === 'number' && value < rule.value
  return value === rule.value
}

/** «На неделе» as a filter chip (v24 fixes, item 11): today and the six days after it, so never an overdue record */
export function inWeek(due: Due | null | undefined, now: number): boolean {
  const today = dayKey(now)
  return !!due && due.date >= today && due.date <= addDays(today, 6)
}

function matchesDue(rec: Rec, chip: DueChip, now: number): boolean {
  const d = rec.due?.date
  if (chip === 'none') return !d
  if (!d) return false
  if (chip === 'late') return !rec.done && d < dayKey(now)
  if (chip === 'today') return d === dayKey(now)
  return inWeek(rec.due, now)
}

/**
 * The «Фильтр» chips of a view (v24), the same on its own records and on what it collects: a record passes when it
 * matches any picked «Срок» chip (none picked is «Любой»), and with «Ждут уточнения» only when tagged «уточнить»
 */
export function matchesChips(rec: Rec, view: ViewDef, now: number): boolean {
  const dues = view.dues ?? []
  if (dues.length && !dues.some(c => matchesDue(rec, c, now))) return false
  if (Object.entries(view.selectFilters ?? {}).some(([field, options]) => options.length > 0 && !options.some(id => rec.values[field] === id))) return false
  return true
}

/**
 * Rows a tick is taking out of their list (Josh 28 Oct, 12, as in Apple Reminders): each record's id and the done state
 * it still shows with. A tick strikes the row at once and it leaves a moment later; until then it is only in the list it
 * was in, never in both («Купить» and «Куплено»), and a second tap takes the tick back
 */
export type Leaving = Readonly<Record<Id, boolean>>

type StockListed = { amountProp: Id, amount: Rec['values'][string], amountPresent: boolean, buy: boolean | undefined, buyPresent: boolean }
const STOCK_LISTED = Symbol('stock-listed')
type LeavingWithStock = Leaving & { [STOCK_LISTED]?: Readonly<Record<Id, StockListed>> }

/** Keep the public id → done map unchanged; stock fields are needed only when filtering. */
export function leavingWithStock(leaving: Leaving, id: Id, rec: Rec, amountProp: Id): Leaving {
  const stocks = { ...(leaving as LeavingWithStock)[STOCK_LISTED], [id]: {
    amountProp, amount: rec.values[amountProp]!, amountPresent: amountProp in rec.values,
    buy: rec.stockBuy?.[amountProp], buyPresent: !!rec.stockBuy && amountProp in rec.stockBuy
  } }
  return Object.defineProperty({ ...leaving }, STOCK_LISTED, { value: stocks, configurable: true })
}

export function addLeaving(leaving: Leaving, id: Id, done: boolean): Leaving {
  const next = { ...leaving, [id]: done }
  const stocks = (leaving as LeavingWithStock)[STOCK_LISTED]
  return stocks ? Object.defineProperty(next, STOCK_LISTED, { value: stocks, configurable: true }) : next
}

export function withoutLeaving(leaving: Leaving, id: Id): Leaving {
  const { [id]: _, ...rest } = leaving
  const stocks = { ...(leaving as LeavingWithStock)[STOCK_LISTED] }
  delete stocks[id]
  return Object.keys(stocks).length ? Object.defineProperty(rest, STOCK_LISTED, { value: stocks, configurable: true }) : rest
}

/** The record as its lists see it: as it was before the tick while the tick is taking it out */
export function asListed(r: Rec, leaving?: Leaving): Rec {
  if (!leaving || !(r.id in leaving)) return r
  const stock = (leaving as LeavingWithStock)[STOCK_LISTED]?.[r.id]
  if (!stock) return { ...r, done: leaving[r.id]! }
  const values = { ...r.values }
  const stockBuy = { ...r.stockBuy }
  if (stock.amountPresent) values[stock.amountProp] = stock.amount
  else delete values[stock.amountProp]
  if (stock.buyPresent) stockBuy[stock.amountProp] = stock.buy!
  else delete stockBuy[stock.amountProp]
  return { ...r, done: leaving[r.id]!, values, stockBuy }
}

/**
 * `leaving`: rows a tick is taking out stay in the views they belonged to before the tick, struck through, until they
 * leave: a row ticked on «Купить» never shows up on «Запасы» or, yet, on «Куплено»
 */
export function filterRecords(records: Rec[], view: ViewDef, leaving?: Leaving, now = Date.now(), page?: Page): Rec[] {
  const fits = (r: Rec) => view.filter.every(rule => matches(r, rule, page, now)) && (!view.stock || matchesStock(r, view.stock)) && matchesChips(r, view, now)
  return records.filter(r => fits(asListed(r, leaving)))
}

const byOrder = (a: Rec, b: Rec) => a.order - b.order

/** «9:30» sorts before «10:00»; a day without a time goes after the timed ones */
const dueKey = (r: Rec) => r.due ? `${r.due.date} ${r.due.time?.padStart(5, '0') ?? '99'}` : ''

export interface SortOpts {
  page?: Page
  propId?: Id
  dir?: 'asc' | 'desc'
}

export function sortRecords(records: Rec[], sort: ViewDef['sort'], opts?: SortOpts): Rec[] {
  const list = [...records]
  const prop = opts?.propId && opts?.page ? opts.page.props.find(p => p.id === opts.propId) : undefined
  if (prop) {
    const sign = opts?.dir === 'desc' ? -1 : 1
    if (prop.type === 'created') return list.sort((a, b) => sign * (a.addedAt - b.addedAt) || byOrder(a, b))
    if (prop.type === 'updated') return list.sort((a, b) => sign * ((a.updatedAt ?? a.addedAt) - (b.updatedAt ?? b.addedAt)) || byOrder(a, b))
    if (prop.type === 'checkbox') {
      return list.sort((a, b) => sign * (Number(a.values[prop.id] === true) - Number(b.values[prop.id] === true)) || byOrder(a, b))
    }
    const optionIndex = prop.type === 'select'
      ? new Map((prop.options ?? []).map((o, i) => [o.id, i]))
      : null
    return list.sort((a, b) => {
      const va = a.values[prop.id]
      const vb = b.values[prop.id]
      const ea = va === null || va === undefined || va === '' || (optionIndex ? !optionIndex.has(String(va)) : false)
      const eb = vb === null || vb === undefined || vb === '' || (optionIndex ? !optionIndex.has(String(vb)) : false)
      // Empties always stay at the bottom regardless of asc/desc (Notion standard)
      if (ea && eb) return byOrder(a, b)
      if (ea) return 1
      if (eb) return -1
      const cmp = prop.type === 'number' && typeof va === 'number' && typeof vb === 'number'
        ? va - vb
        : optionIndex
          ? (optionIndex.get(String(va)) ?? 0) - (optionIndex.get(String(vb)) ?? 0)
          : String(va).localeCompare(String(vb), 'ru')
      return cmp !== 0 ? sign * cmp : byOrder(a, b)
    })
  }
  const dir = opts?.dir
  if (sort === 'name') {
    const sign = dir === 'desc' ? -1 : 1
    return list.sort((a, b) => sign * a.text.localeCompare(b.text, 'ru') || byOrder(a, b))
  }
  if (sort === 'due') {
    const sign = dir === 'desc' ? -1 : 1
    return list.sort((a, b) => {
      const da = dueKey(a)
      const db = dueKey(b)
      if (!da && !db) return byOrder(a, b)
      if (!da) return 1
      if (!db) return -1
      return da === db ? byOrder(a, b) : sign * (da < db ? -1 : 1)
    })
  }
  if (sort === 'created') {
    const sign = dir === 'asc' ? 1 : -1
    return list.sort((a, b) => sign * (a.addedAt - b.addedAt) || byOrder(a, b))
  }
  if (sort === 'updated') {
    const sign = dir === 'asc' ? 1 : -1
    return list.sort((a, b) => sign * ((a.updatedAt ?? a.addedAt) - (b.updatedAt ?? b.addedAt)) || byOrder(a, b))
  }
  return list.sort(byOrder)
}

/** Opt-in numeric metric strip at the bottom of List / Table views («Итого: 14 850 ₽»). */
export function computeViewSummary(page: Page, records: Rec[], summary: ViewDef['summary']): { label: string, formatted: string, count: number, filled: number, value: number } | null {
  if (!summary) return null
  const prop = page.props.find(p => p.id === summary.propId && p.type === 'number')
  if (!prop) return null
  const nums: number[] = []
  for (const r of records) {
    const v = r.values[prop.id]
    if (typeof v === 'number' && Number.isFinite(v)) nums.push(v)
  }
  const total = nums.reduce((acc, n) => acc + n, 0)
  const raw = summary.op === 'avg' ? (nums.length ? total / nums.length : 0) : total
  const value = Number.isInteger(raw) ? raw : Math.round(raw * 100) / 100
  const numText = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 2 }).format(value)
  const formatted = prop.unit ? `${numText} ${prop.unit}` : numText
  const prefix = summary.op === 'avg' ? 'Среднее' : 'Итого'
  return { label: `${prefix} (${prop.name}): ${formatted}`, formatted, count: records.length, filled: nums.length, value }
}

/** «Без отдела», «Без статуса»: the group of records without a value of a «Выбор» */
export const noValueLabel = (prop: PropDef) => `Без ${ofProp(prop.name)}`

/** Groups by a «Выбор» property follow the order of its options; records without a value come first («Без отдела») */
function groupBySelect(records: Rec[], prop: PropDef): Group[] {
  const groups: Group[] = (prop.options ?? []).map(o => ({ key: o.id, label: o.name, records: [] }))
  const rest: Group = { key: 'none', label: noValueLabel(prop), records: [] }
  for (const r of records) {
    const g = groups.find(x => x.key === r.values[prop.id]) ?? rest
    g.records.push(r)
  }
  return [rest, ...groups].filter(g => g.records.length)
}

/** «Просрочено», «Сегодня», «Завтра», «На неделе», «Позже», «Без срока» */
export function groupByDue(records: Rec[], now: number): Group[] {
  const today = dayKey(now)
  const tomorrow = addDays(today, 1)
  const week = addDays(today, 7)
  const groups: Group[] = [
    { key: 'late', label: 'Просрочено', tone: 'warn', records: [] },
    { key: 'today', label: 'Сегодня', records: [] },
    { key: 'tomorrow', label: 'Завтра', records: [] },
    { key: 'week', label: 'На неделе', records: [] },
    { key: 'later', label: 'Позже', records: [] },
    { key: 'none', label: 'Без срока', records: [] }
  ]
  for (const r of records) {
    const d = r.due?.date
    const key = !d ? 'none' : d < today ? 'late' : d === today ? 'today' : d === tomorrow ? 'tomorrow' : d <= week ? 'week' : 'later'
    groups.find(g => g.key === key)!.records.push(r)
  }
  return groups.filter(g => g.records.length)
}

export function groupRecords(records: Rec[], groupBy: GroupBy, page: Page, now: number): Group[] {
  if (groupBy === 'due') return groupByDue(records, now)
  const prop = groupBy ? page.props.find(p => p.id === groupBy && p.type === 'select') : undefined
  if (prop) return groupBySelect(records, prop)
  return [{ key: 'all', label: '', records }]
}

/** Records of a view in display order, grouped. Groups have an empty label when the view is not grouped. */
export function applyView(page: Page, records: Rec[], view: ViewDef, now: number, leaving?: Leaving): Group[] {
  const filtered = filterRecords(records, view, leaving, now, page)
  const sorted = sortRecords(filtered, view.sort, { page, propId: view.sortProp, dir: view.sortDir })
  return groupRecords(sorted, view.groupBy, page, now)
}

/** Keep ordinary groups intact. Only the list shows inventory beyond the purchase queue. */
export function listGroups(page: Page, records: Rec[], view: ViewDef, now: number, leaving?: Leaving): Group[] {
  const section = stockSection(page, view)
  if (!section) return applyView(page, records, view, now, leaving)

  const ordinary: Rec[] = []
  const inventory: Rec[] = []
  const live = new Map<Id, Rec>()
  for (const rec of records) {
    const listed = asListed(rec, leaving)
    if (!rec.parentId && rec.pageId === page.id && tracksStock(listed, section)) {
      inventory.push(listed)
      if (listed !== rec) live.set(rec.id, rec)
    } else ordinary.push(rec)
  }
  const groups = applyView(page, ordinary, { ...view, stock: undefined }, now, leaving)
  // Refilling sets done. Ignore only the structural open rule; all user predicates still apply.
  const filter = view.filter.filter(r => !(r.field === 'done' && r.op === 'is' && r.value === false))
  const filtered = filterRecords(inventory, { ...view, filter, stock: undefined }, undefined, now, page)
  const sorted = sortRecords(filtered, view.sort, { page, propId: view.sortProp, dir: view.sortDir })
  const needed: Rec[] = []
  const stocked: Rec[] = []
  for (const rec of sorted) {
    const band = needsRefill(rec, section) ? needed : stocked
    band.push(live.get(rec.id) ?? rec)
  }

  // Imported option IDs can be arbitrary strings. Keep the fold key independent of visible rows.
  let key = `stock:${section.amountProp}`
  while (page.props.some(p => p.options?.some(o => o.id === key))) key += ':'
  return [...groups, { key, label: 'Запасы', stock: true, replenishCount: needed.length, records: [...needed, ...stocked] }]
}

/** «Очистить купленное»: the ticked records a view shows (v22, N9) */
export function doneIn(records: Rec[], view: ViewDef, page: Page, leaving?: Leaving): Rec[] {
  return filterRecords(records, view, leaving, Date.now(), page).filter(r => r.done)
}

/** Keep new rows and the last drop visible without revealing the entire gap between them. */
export function limitGroups(groups: Group[], limit: number, since = Infinity, lastPlaced?: Id): Group[] {
  const shown: Group[] = []
  let i = 0
  for (const group of groups) {
    let minHiddenOrder = Infinity
    const records: Rec[] = []
    for (const rec of group.records) {
      if (i++ < limit || rec.addedAt >= since || (lastPlaced && rec.id === lastPlaced)) records.push(rec)
      else minHiddenOrder = Math.min(minHiddenOrder, rec.order)
    }
    if (records.length || group.stock) shown.push({ ...group, records, minHiddenOrder })
  }
  return shown
}

/** Only an explicit position replaces a sort. A column command puts the card first on a manual board. */
export function dropOrder(view: ViewDef, groups: Group[], index: number | null) {
  const { sort, sortProp, sortDir } = view
  const sorted = sort !== 'manual' || Boolean(sortProp)
  const previousSort = sorted && index !== null ? { sort, sortProp, sortDir } : null
  const positions = new Map<Id, number>()
  if (previousSort) {
    // Leave room for a drop after the last visible row without rewriting the hidden tail.
    let start = 0
    let count = 0
    for (const group of groups) {
      count += group.records.length
      if (group.minHiddenOrder !== undefined) start = Math.min(start, group.minHiddenOrder - count - 1)
    }
    for (const group of groups) {
      for (const rec of group.records) positions.set(rec.id, start + positions.size)
    }
  }
  return { previousSort, positions, index: sorted ? index : index ?? 0 }
}

/**
 * Where a row dropped at `index` of the group `to` goes (drag, Alt+↑/↓): the `order` between its new neighbours,
 * read from `orders`, and the group's value when it crosses into another group of a «Выбор» property. Null when
 * it cannot go there: groups by date or no groups at all take no rows from another group
 */
export function dropPlace(
  groups: Group[],
  prop: PropDef | undefined,
  rec: Rec,
  to: string,
  index: number | null,
  orders: (r: Rec) => number = r => r.order,
  allowUntypedCross = false
): { order: number, values: Rec['values'], into: Group | null } | null {
  const from = groups.find(g => g.records.some(r => r.id === rec.id))
  const target = groups.find(g => g.key === to)
  if (!target) return null
  const into = from && from.key !== target.key ? target : null
  if (into && !prop && !allowUntypedCross) return null
  let order = rec.order
  if (index !== null) {
    const others = target.records.filter(r => r.id !== rec.id)
    const before = others[index - 1]
    const after = others[index]
    order = before && after
      ? (orders(before) + orders(after)) / 2
      : before ? orders(before) + 1 : after ? orders(after) - 1 : orders(rec)
  }
  let values = rec.values
  if (into && prop) {
    if (into.key === 'none') {
      const { [prop.id]: _removed, ...rest } = rec.values
      values = rest
    } else {
      values = { ...rec.values, [prop.id]: into.key }
    }
  }
  return { order, values, into }
}

/** New records go on top of a manually sorted list */
export function topOrder(records: Rec[]): number {
  return records.reduce((m, r) => Math.min(m, r.order), 1) - 1
}

/** A board falls back to the first «Выбор» unless it explicitly uses due dates. */
export function boardProp(page: Page, groupBy: GroupBy): PropDef | undefined {
  if (groupBy === 'due') return undefined
  return page.props.find(p => p.type === 'select' && p.id === groupBy)
    ?? page.props.find(p => p.type === 'select')
}

/** What a view can be grouped by: «Выбор» properties and «Срок» */
export function groupOptions(page: Page): { value: GroupBy, label: string }[] {
  return [
    { value: null, label: 'Без групп' },
    { value: 'due', label: 'Срок' },
    ...page.props.filter(p => p.type === 'select').map(p => ({ value: p.id as GroupBy, label: p.name }))
  ]
}

/** Search inside one page: title, body, formatted property values, and due date */
export function matchesQuery(rec: Rec, q: string, page?: Page, now = Date.now(), nameOf?: NameOf): boolean {
  const f = fold(q.trim())
  if (!f) return true
  if (fold(rec.text).includes(f) || fold(searchText(rec, nameOf)).includes(f)) return true
  if (rec.due && fold(formatDue(rec.due, now)).includes(f)) return true
  if (page) {
    for (const p of page.props) {
      if (propSearchValues(p, rec, now).some(val => fold(val).includes(f))) return true
    }
  }
  return false
}
