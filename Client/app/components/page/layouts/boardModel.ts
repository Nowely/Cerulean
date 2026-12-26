// Pure framework-free helpers for BoardLayout: column bucketing, shown card properties,
// drop-target eligibility, drop-line positions, and column creation seeds.
import type { Due, Id, Page, PageColor, PropDef, Rec, StockConfig, ViewDef } from '~/domain/types'
import { DUE_COLUMNS, dueBucketOf, dueForBoardColumn, type DueBucket } from '~/domain/boardDrag'
import { hasValue, isCounter, isNorm, isSystemPropType, optionColor, optionOf, quantityProp } from '~/domain/props'
import { noValueLabel, selectBuckets } from '~/domain/views'
import type { BoardDragState } from '~/composables/useBoardDrag'

export interface BoardColumn {
  id: string
  name: string
  color: PageColor | null
  tone?: 'warn'
  records: Rec[]
}

export interface ShownBoardProp {
  field: PropDef
  stock?: StockConfig
  qty: boolean
}

export function buildBoardColumns(opts: {
  list: Rec[]
  live: (recs: Rec[]) => Rec[]
  byDue: boolean
  prop: PropDef | undefined
  view: ViewDef
  stage: string | null
  isDesktop: boolean
  now: number
}): BoardColumn[] {
  const { list, live, byDue, prop, view, stage, isDesktop, now } = opts
  if (byDue) {
    const buckets: Record<DueBucket, Rec[]> = { late: [], today: [], tomorrow: [], week: [], later: [], none: [] }
    for (const r of list) buckets[dueBucketOf(r.due, now)].push(r)
    return DUE_COLUMNS
      .filter(col => col.id !== 'late' || buckets.late.length > 0 || (stage === 'late' && !isDesktop))
      .map(col => ({ id: col.id, name: col.name, color: null, tone: col.tone, records: live(buckets[col.id]) }))
  }
  if (!prop) return []
  const { options, rest } = selectBuckets(list, prop)
  const allowed = new Set(view.selectFilters?.[prop.id])
  const filtered = allowed.size ? options.filter(b => allowed.has(b.option.id)) : []
  const active = filtered.length ? filtered : options
  const cols: BoardColumn[] = active.map(({ option, index, records }) => ({
    id: option.id,
    name: option.name,
    color: optionColor(prop.options ?? [], option, index),
    records: live(records)
  }))
  const none = live(rest)
  // «Без статуса» shows while something has no value, and on a phone while it is the open column, even emptied
  return !filtered.length && (none.length || (stage === 'none' && !isDesktop))
    ? [{ id: 'none', name: noValueLabel(prop), color: null, records: none }, ...cols]
    : cols
}

export function resolveBoardShownProps(page: Page, view: ViewDef, groupPropId: Id | undefined): ShownBoardProp[] {
  const q = quantityProp(page)
  const qtyPropId = q && isCounter(page, q) ? q.id : undefined
  const out: ShownBoardProp[] = []
  for (const key of view.shown) {
    if (key === 'due' || key === 'note') continue
    const p = page.props.find(x => x.id === key)
    if (!p || p.id === groupPropId || isNorm(page, p)) continue
    const stock = page.stocks?.find(s => s.amountProp === p.id && s.normProp === p.normProp)
    out.push({ field: p, stock, qty: !stock && p.id === qtyPropId })
  }
  return out
}

export function hasBoardCardProps(
  page: Page,
  rec: Rec,
  shownProps: ShownBoardProp[],
  flags: { isDesktop: boolean, readonly?: boolean, selecting?: boolean }
): boolean {
  const canStartDesktop = flags.isDesktop && !flags.readonly && !flags.selecting && !rec.done && !rec.parentId
  for (const { field, stock, qty } of shownProps) {
    const val = rec.values[field.id]
    if (stock) {
      if ((typeof val === 'number' && Number.isFinite(val)) || canStartDesktop) return true
      continue
    }
    if (qty) {
      const filled = typeof val === 'string' ? val.trim().length > 0 : hasValue(val)
      if (filled || canStartDesktop) return true
      continue
    }
    if (isSystemPropType(field.type)) return true
    if (field.type === 'checkbox') {
      if (!flags.readonly || val === true) return true
      continue
    }
    if (field.type === 'select') {
      if (optionOf(field, val)) return true
      continue
    }
    if (field.type === 'number') {
      if (hasValue(val) || (canStartDesktop && isCounter(page, field))) return true
      continue
    }
    if (hasValue(val)) return true
  }
  return false
}

export function canDropInBoardColumn(columns: BoardColumn[], byDue: boolean, fromColId: string, toColId: string): boolean {
  if (byDue && toColId === 'late' && fromColId !== 'late') return false
  return columns.some(c => c.id === toColId)
}

export function isDropTargetBoardCol(dragActive: BoardDragState | null, colId: string): boolean {
  const t = dragActive?.target
  return Boolean(t && t.kind === 'column' && t.colId === colId)
}

/** Hit tests exclude the lifted card. Translate that slot back to the rendered column once per target. */
export function boardDropLine(drag: BoardDragState | null, columns: BoardColumn[]) {
  const target = drag?.target
  if (!drag || target?.kind !== 'column') return null
  const col = columns.find(c => c.id === target.colId)
  if (!col) return null
  const from = drag.fromColId === col.id ? col.records.findIndex(r => r.id === drag.id) : -1
  if (from === target.index) return null
  const index = from >= 0 && from < target.index ? target.index + 1 : target.index
  return { colId: col.id, index }
}

export function nextBoardColumn(columns: BoardColumn[], byDue: boolean, colId: string): BoardColumn | undefined {
  const idx = columns.findIndex(c => c.id === colId)
  if (idx < 0) return undefined
  for (let i = idx + 1; i < columns.length; i++) {
    const candidate = columns[i]!
    if (!byDue || candidate.id !== 'late') return candidate
  }
  return undefined
}

export function boardColumnSeed(
  col: BoardColumn,
  byDue: boolean,
  prop: PropDef | undefined,
  now: number
): { values?: Rec['values'], due?: Due } | undefined {
  if (byDue) {
    const due = dueForBoardColumn(col.id as DueBucket, null, now)
    return due ? { due } : undefined
  }
  if (!prop || col.id === 'none') return undefined
  return { values: { [prop.id]: col.id } }
}
