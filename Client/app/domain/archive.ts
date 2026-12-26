import type { FilterRule, Page, ViewDef } from './types'

const CANONICAL_DONE_NAMES = new Set(['сделано', 'куплено', 'готово'])

/**
 * True ONLY when `view` is a canonical uncustomized done-archive list view («Сделано» / «Куплено»)
 * that folds cleanly at the bottom of open list views instead of occupying a permanent top tab.
 * User-named, grouped, sorted, filtered, stock, collecting, or non-list views always remain real tabs.
 */
export function isPlainDoneView(page: Pick<Page, 'stocks'>, view: ViewDef): boolean {
  if (view.layout !== 'list') return false
  if (view.from && view.from !== 'self') return false
  if (view.stock) return false
  if (view.groupBy) return false
  if (view.sort !== 'manual' || view.sortProp || view.summary) return false
  if (view.named) return false
  if (!CANONICAL_DONE_NAMES.has(view.name.trim().toLowerCase())) return false
  if (view.dues?.length) return false
  if (Object.values(view.selectFilters ?? {}).some(list => list.length > 0)) return false
  if (!Array.isArray(view.filter)) return false
  const hasDoneTrue = view.filter.some(r => r.field === 'done' && r.op === 'is' && r.value === true)
  if (!hasDoneTrue) return false
  const stockAmountIds = new Set((page.stocks ?? []).map(s => s.amountProp))
  // Allow only `done = true` and optional stock-empty rule (like `Куплено` excluding tracked stock)
  return view.filter.every(r =>
    (r.field === 'done' && r.op === 'is' && r.value === true)
    || (r.op === 'empty' && stockAmountIds.has(r.field))
  )
}

/** Preserve structural predicates only in the views that own them. */
export function isStockRule(page: Pick<Page, 'stocks'>, view: ViewDef, rule: FilterRule): boolean {
  if (rule.op === 'notEmpty') return view.stock?.mode === 'stock' && view.stock.amountProp === rule.field
  return rule.op === 'empty' && isPlainDoneView(page, view)
}
