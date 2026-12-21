import type { DueChip, FilterRule, Id, Page, PropDef, Rec, ViewDef } from '~/domain/types'
import { collectedSort, collects, doneChoice, DUE_CHIPS } from '~/domain/collect'
import { isPlainDoneView, isStockRule } from '~/domain/archive'
import { isNorm } from '~/domain/props'
import { filterRecords } from '~/domain/views'
import { lowerFirst } from '~/domain/text'

export type FilterField = { kind: 'select', id: Id } | { kind: 'prop', id: Id } | { kind: 'sort' | 'due' | 'done' }

export const SORT_ITEMS = [
  { label: 'По сроку', value: 'due' },
  { label: 'По названию', value: 'name' },
  { label: 'По дате создания', value: 'created' },
  { label: 'По изменению', value: 'updated' }
]

export function filterSortItems(page: Page, collecting: boolean) {
  const sortableProps = collecting ? [] : page.props.filter(p => !isNorm(page, p))
  return [
    ...(collecting ? [] : [{ label: 'Вручную', value: 'manual' }]),
    ...SORT_ITEMS,
    ...sortableProps.map(p => ({ label: p.name, value: `prop:${p.id}` }))
  ]
}

export function sortPatch(page: Page, value: string): Partial<ViewDef> {
  if (value.startsWith('prop:')) {
    const propId = value.slice(5)
    const p = page.props.find(x => x.id === propId)
    const defaultDir = p?.type === 'created' || p?.type === 'updated' || p?.type === 'checkbox' ? 'desc' : 'asc'
    return { sort: 'manual', sortProp: propId, sortDir: defaultDir }
  }
  return { sort: value as ViewDef['sort'], sortProp: undefined, sortDir: undefined }
}

export function toggleDuePatch(current: DueChip[], key: DueChip): Partial<ViewDef> {
  const on = current.includes(key)
  return { dues: DUE_CHIPS.map(c => c.key).filter(k => k === key ? !on : current.includes(k)) }
}

export function setSelectChoicesPatch(selections: Record<Id, Id[]>, field: Id, values: Id[]): Partial<ViewDef> {
  const next = { ...selections }
  if (values.length) next[field] = values
  else delete next[field]
  return { selectFilters: next }
}

export function toggleSelectChoicePatch(selections: Record<Id, Id[]>, field: Id, optionId: Id): Partial<ViewDef> {
  const current = selections[field] ?? []
  const next = current.includes(optionId) ? current.filter(v => v !== optionId) : [...current, optionId]
  return setSelectChoicesPatch(selections, field, next)
}

export function presenceFilterOptions(view: ViewDef, fieldId: Id, activeRule?: FilterRule) {
  const inventory = view.stock?.mode === 'stock' && view.stock.amountProp === fieldId
  const any = { key: 'any', label: 'Любой', rule: null as FilterRule | null }
  const empty = { key: 'empty', label: 'Пусто', rule: { field: fieldId, op: 'empty' as const } as FilterRule }
  // Inventory always requires an amount. Keep a saved conflict visible until it is cleared.
  if (inventory) return activeRule?.op === 'empty' ? [any, empty] : [any]
  return [any, { key: 'notEmpty', label: 'Заполнено', rule: { field: fieldId, op: 'notEmpty' as const } as FilterRule }, empty]
}

export function dueFilterWords(dues: DueChip[]): string {
  return DUE_CHIPS.filter(c => dues.includes(c.key)).map(c => c.label).join(', ') || 'Любой'
}

export function selectFilterWords(selectProps: PropDef[], selections: Record<Id, Id[]>, id: Id): string {
  const values = selections[id] ?? []
  const prop = selectProps.find(p => p.id === id)
  return values.map(v => prop?.options?.find(o => o.id === v)?.name ?? 'Удалённый вариант').join(', ') || 'Любой'
}

export function countDueBuckets(
  source: Rec[],
  view: ViewDef,
  leaving: Readonly<Record<Id, boolean>>,
  page: Page,
  now: number
): Record<DueChip, number> {
  return Object.fromEntries(DUE_CHIPS.map(c => [c.key,
    filterRecords(source, { ...view, dues: [c.key] }, leaving, now, page).length
  ])) as Record<DueChip, number>
}

export function countSelectChoices(
  source: Rec[],
  view: ViewDef,
  fieldId: Id,
  leaving: Readonly<Record<Id, boolean>>,
  page: Page,
  now: number
): Record<Id, number> {
  const selectFilters = { ...(view.selectFilters ?? {}) }
  delete selectFilters[fieldId]
  const counts: Record<Id, number> = {}
  for (const row of filterRecords(source, { ...view, selectFilters }, leaving, now, page)) {
    const value = row.values[fieldId]
    if (typeof value === 'string') counts[value] = (counts[value] ?? 0) + 1
  }
  return counts
}

export function viewSort(page: Page, view: ViewDef) {
  const collecting = collects(view)
  const prop = !collecting && view.sortProp && page.props.find(p => p.id === view.sortProp)
  const key = collecting ? collectedSort(view) : prop ? `prop:${prop.id}` : view.sort
  const dir = view.sortDir ?? (key === 'created' || key === 'updated' ? 'desc' : 'asc')
  const base = prop ? prop.name : SORT_ITEMS.find(i => i.value === key)?.label ?? 'Вручную'
  const label = key === 'manual' ? base : `${base} ${dir === 'asc' ? '↑' : '↓'}`
  const summary = view.layout === 'calendar' || key === 'manual' ? '' : view.sortDir ? label : base
  const active = Boolean(summary) && !(collecting && key === 'due' && !view.sortDir)
  return { key, dir, label, summary, active }
}

function defaultDone(page: Page, view: ViewDef) {
  if (view.stock?.mode === 'stock') return 'all'
  if (isPlainDoneView(page, view)) return 'done'
  return page.hasDone || collects(view) ? 'open' : 'all'
}

export function doneFilter(filter: FilterRule[], choice: ReturnType<typeof doneChoice>) {
  const rest = filter.filter(r => r.field !== 'done' || r.op !== 'is' || typeof r.value !== 'boolean')
  const rule: FilterRule[] = choice === 'all' ? [] : [{ field: 'done', op: 'is', value: choice === 'done' }]
  return { filter: [...rule, ...rest] }
}

export function propFilter(page: Page, view: ViewDef, id: Id, rule: FilterRule | null) {
  const rest = view.filter.filter(r => r.field !== id || isStockRule(page, view, r))
  return { filter: rule ? [...rest, rule] : rest }
}

export function resetFilters(page: Page, view: ViewDef) {
  const stockRules = view.filter.filter(r => isStockRule(page, view, r))
  return { selectFilters: {}, dues: [], ...doneFilter(stockRules, defaultDone(page, view)) }
}

export function propRuleWords(p: PropDef, r?: FilterRule): string {
  if (!r) return 'Любой'
  if (r.op === 'notEmpty') return 'Заполнено'
  if (r.op === 'empty') return 'Пусто'
  if (p.type === 'checkbox' && r.op === 'is' && typeof r.value === 'boolean') return r.value ? 'Отмечено' : 'Не отмечено'
  if ((p.type === 'created' || p.type === 'updated') && r.op === 'is') {
    if (r.value === 'today') return 'Сегодня'
    if (r.value === 'week') return 'За последние 7 дней'
  }
  if (r.op === 'gt') return `> ${r.value}`
  if (r.op === 'lt') return `< ${r.value}`
  if (r.op === 'contains') return `«${r.value}»`
  return String(r.value ?? 'Любой')
}

/** An inherited presence condition on a system date is distinct from either time period. */
export function propChoices(p: PropDef, active?: FilterRule) {
  const checkbox = p.type === 'checkbox'
  const values = checkbox ? [true, false] : ['today', 'week']
  const rules: FilterRule[] = values.map(value => ({ field: p.id, op: 'is', value }))
  if (!checkbox && (active?.op === 'empty' || active?.op === 'notEmpty')) rules.push(active)
  return [
    { label: checkbox ? 'Любой' : 'Любое время', rule: null, checked: !active },
    ...rules.map(rule => ({
      label: propRuleWords(p, rule), rule,
      checked: active?.op === rule.op && active.value === rule.value
    }))
  ]
}

export function viewFilters(page: Page, view: ViewDef) {
  const chips: { key: string, label: string, field: FilterField }[] = []
  const done = doneChoice(view)
  const nonDefaultDone = done !== defaultDone(page, view)
  if (nonDefaultDone && page.kind !== 'today') {
    const shop = page.template === 'shop'
    const label = done === 'done'
      ? (shop ? 'Только купленные' : 'Только сделанные')
      : done === 'open'
        ? (shop ? 'Не купленные' : 'Не сделанные')
        : (shop ? 'Все (с купленными)' : 'Все (со сделанными)')
    chips.push({ key: 'done', label, field: { kind: 'done' } })
  }
  for (const [id, values] of Object.entries(view.selectFilters ?? {})) {
    if (!values.length) continue
    const p = page.props.find(p => p.id === id && p.type === 'select')
    const names = values.map(value => p?.options?.find(o => o.id === value)?.name ?? 'Удалённый вариант')
    chips.push({ key: `select:${id}`, label: `${p?.name ?? 'Удалённое свойство'}: ${names.join(', ')}`, field: { kind: 'select', id } })
  }
  const rules = new Map<Id, FilterRule>()
  for (const saved of view.filter) {
    if (saved.field === 'done' || saved.field === 'due' || isStockRule(page, view, saved)) continue
    const p = page.props.find(x => x.id === saved.field)
    if (!p) continue
    // Retyping keeps presence rules. A checkbox is filled exactly when its value is true.
    const rule: FilterRule = p.type === 'checkbox' && (saved.op === 'empty' || saved.op === 'notEmpty')
      ? { field: p.id, op: 'is', value: saved.op === 'notEmpty' }
      : saved
    const value = lowerFirst(propRuleWords(p, rule))
    // Older views can have several conditions per field. Replacing the field clears all of them.
    if (rules.has(p.id)) {
      const chip = chips.find(c => c.key === `prop:${p.id}`)!
      chip.label += `, ${value}`
      continue
    }
    rules.set(p.id, rule)
    const label = `${p.name}: ${value}`
    chips.push({ key: `prop:${p.id}`, label, field: { kind: 'prop', id: p.id } })
  }
  if (view.dues?.length) chips.push({ key: 'due', label: `Срок: ${DUE_CHIPS.filter(c => view.dues?.includes(c.key)).map(c => c.label).join(', ')}`, field: { kind: 'due' } })
  return { chips, rules, nonDefaultDone }
}

export function removeFilter(page: Page, view: ViewDef, field: FilterField): Partial<ViewDef> {
  if (field.kind === 'done') return doneFilter(view.filter, defaultDone(page, view))
  if (field.kind === 'prop') return propFilter(page, view, field.id, null)
  if (field.kind === 'select') {
    const selectFilters = { ...view.selectFilters }
    delete selectFilters[field.id]
    return { selectFilters }
  }
  return field.kind === 'due' ? { dues: [] } : {}
}
