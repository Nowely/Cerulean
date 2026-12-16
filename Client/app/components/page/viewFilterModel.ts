import type { FilterRule, Id, Page, PropDef, ViewDef } from '~/domain/types'
import { collectedSort, collects, doneChoice, DUE_CHIPS } from '~/domain/collect'
import { isPlainDoneView, isStockRule } from '~/domain/archive'
import { lowerFirst } from '~/domain/text'

export type FilterField = { kind: 'select', id: Id } | { kind: 'prop', id: Id } | { kind: 'sort' | 'due' | 'done' }

export const SORT_ITEMS = [
  { label: 'По сроку', value: 'due' },
  { label: 'По названию', value: 'name' },
  { label: 'Сначала новые', value: 'created' },
  { label: 'По изменению', value: 'updated' }
]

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
  if (p.type === 'checkbox') return r.value === true ? 'Отмечено' : 'Не отмечено'
  if (p.type === 'created' || p.type === 'updated') return r.value === 'today' ? 'Сегодня' : 'На неделе'
  if (r.op === 'notEmpty') return 'Заполнено'
  if (r.op === 'empty') return 'Пусто'
  if (r.op === 'gt') return `> ${r.value}`
  if (r.op === 'lt') return `< ${r.value}`
  if (r.op === 'contains') return `«${r.value}»`
  return String(r.value ?? 'Любой')
}

export function viewFilters(page: Page, view: ViewDef) {
  const chips: { key: string, label: string, field: FilterField }[] = []
  const done = doneChoice(view)
  const nonDefaultDone = (page.hasDone || collects(view)) && done !== defaultDone(page, view)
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
    const names = values.map(value => p?.options?.find(o => o.id === value)?.name ?? `Удалённый вариант: ${value}`)
    chips.push({ key: `select:${id}`, label: `${p?.name ?? `Удалённое свойство: ${id}`}: ${names.join(', ')}`, field: { kind: 'select', id } })
  }
  const rules = new Map<Id, FilterRule>()
  for (const rule of view.filter) {
    if (rule.field === 'done' || rule.field === 'due' || isStockRule(page, view, rule)) continue
    const p = page.props.find(x => x.id === rule.field)
    if (!p) continue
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
