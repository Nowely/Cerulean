// Lossless, idempotent startup migration and unified view-visibility helpers.
// Existing user data from older app versions is upgraded in place on launch without dropping
// records, values, notes, custom views, user toggles, or cloud sync `updatedAt` timestamps.
import type { Id, Page, Rec, StockConfig, ViewDef } from './types'
import type { Dataset } from './seed'
import { defaultViews, readPage } from './templates'
import { clearMissingStockViews } from './stock'

export const MIGRATION_VERSION = 3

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
  if (view.dues?.length || view.asking) return false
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

/**
 * Primary views shown in the page bar. Canonical done-archive views collapse into the bottom
 * expandable «Сделано» / «Куплено» section whenever at least one active open view exists.
 * Never hides `activeId` so changing a view's filter to «Сделано» never vanishes the active view.
 */
export function visiblePageViews(page: Pick<Page, 'stocks'>, views: ViewDef[], activeId?: Id | null): ViewDef[] {
  const active = views.filter(v => v.id === activeId || !isPlainDoneView(page, v))
  return active.length > 0 ? active : views
}

/** The page's canonical done-archive view, if any, used to match its exact filter (e.g. `Куплено`). */
export function doneViewOf(page: Page): ViewDef | undefined {
  const active = page.views.filter(v => !isPlainDoneView(page, v))
  if (!active.length) return undefined
  return page.views.find(v => isPlainDoneView(page, v))
}

/** True when an open list view on a checkbox page should render the inline collapsible done footer. */
export function showsInlineDone(page: Page, view: ViewDef): boolean {
  if (!page.hasDone || view.layout !== 'list') return false
  if (view.from && view.from !== 'self') return false
  if (view.stock?.mode === 'stock') return false
  return Array.isArray(view.filter) && view.filter.some(r => r.field === 'done' && r.op === 'is' && r.value === false)
}

/**
 * Lossless upgrade of a single stored page from older versions:
 * - renames legacy «Готово» archive view to «Сделано» (`readPage`)
 * - clears dangling view IDs from `stocks` (`clearMissingStockViews`)
 * - repairs malformed `props`, `views`, `view.filter`, and `view.shown` arrays
 * - upgrades pre-mf3 `template === 'shop'` pages that had `Осталось`+`Норма` and canonical `Купить`/`Запасы`
 *   views before `page.stocks` existed, without overriding user `shown` toggles or arbitrary `normProp` pages.
 */
export function migratePage(raw: Page, opts: { resetDefaultShopGrouping?: boolean } = {}): { page: Page, changed: boolean } {
  let page = readPage(raw)
  let changed = page !== raw

  const cleaned = clearMissingStockViews(page)
  if (cleaned !== page) {
    page = cleaned
    changed = true
  }

  if (!Array.isArray(page.props)) {
    page = { ...page, props: [] }
    changed = true
  }

  if (!Array.isArray(page.views)) {
    page = { ...page, views: page.kind === 'today' ? [] : defaultViews(!!page.hasDone) }
    changed = true
  } else if (page.kind !== 'today' && !page.views.length) {
    page = { ...page, views: defaultViews(!!page.hasDone) }
    changed = true
  }

  // Repair malformed filter/shown arrays on any stored view
  if (page.views.some(v => !Array.isArray(v.filter) || !Array.isArray(v.shown))) {
    page = {
      ...page,
      views: page.views.map(v => ({
        ...v,
        filter: Array.isArray(v.filter) ? v.filter : [],
        shown: Array.isArray(v.shown) ? v.shown : ['due']
      }))
    }
    changed = true
  }

  // Upgrade strictly pre-mf3 legacy `shop` template pages that had `Осталось`+`normProp` and canonical
  // `Купить`/`Запасы` views before `page.stocks` existed. Never touch arbitrary custom pages (explicit opt-in).
  if (page.stocks === undefined && page.template === 'shop') {
    const amount = page.props.find(p =>
      p.type === 'number'
      && !!p.normProp
      && p.normProp !== p.id
      && page.props.some(n => n.id === p.normProp && n.type === 'number')
    )
    if (amount) {
      const normId = amount.normProp!
      let views = page.views
      let buyView = views.find(v => v.stock?.mode === 'buy' && v.stock.amountProp === amount.id && v.stock.normProp === normId)
      let stockView = views.find(v => v.stock?.mode === 'stock' && v.stock.amountProp === amount.id && v.stock.normProp === normId)

      if (!buyView) {
        const candidate = views.find(v => !v.stock && v.filter.some(r => r.field === 'done' && r.op === 'is' && r.value === false))
        if (candidate) {
          const shown = candidate.shown.includes(amount.id) ? candidate.shown : [...candidate.shown, amount.id]
          buyView = { ...candidate, shown, stock: { mode: 'buy', amountProp: amount.id, normProp: normId } }
          views = views.map(v => v.id === candidate.id ? buyView! : v)
        }
      }
      if (!stockView) {
        const candidate = views.find(v => !v.stock && v.filter.some(r => r.field === amount.id && r.op === 'notEmpty'))
        if (candidate) {
          const shown = candidate.shown.includes(amount.id) ? candidate.shown : [...candidate.shown, amount.id]
          stockView = { ...candidate, shown, stock: { mode: 'stock', amountProp: amount.id, normProp: normId } }
          views = views.map(v => v.id === candidate.id ? stockView! : v)
        }
      }

      if (buyView || stockView) {
        const config: StockConfig = {
          amountProp: amount.id,
          normProp: normId,
          ...(buyView ? { buyViewId: buyView.id } : {}),
          ...(stockView ? { stockViewId: stockView.id } : {})
        }
        page = { ...page, views, stocks: [config] }
        changed = true
      }
    }
  }

  // One-time upgrade (schemaVersion < 3): remove legacy default «Отдел» grouping on shop «Купить» views
  // so shopping lists stay flat and predictable; manual grouping enabled afterwards is preserved.
  if (opts.resetDefaultShopGrouping && page.template === 'shop') {
    const dept = page.props.find(p => p.type === 'select' && p.name === 'Отдел')
    if (dept) {
      let reset = false
      const views = page.views.map((v) => {
        if ((v.stock?.mode === 'buy' || v.name === 'Купить') && v.groupBy === dept.id) {
          reset = true
          return { ...v, groupBy: null }
        }
        return v
      })
      if (reset) {
        page = { ...page, views }
        changed = true
      }
    }
  }

  return { page, changed }
}

/** Lossless repair of malformed optional/collection fields on older stored records. */
export function migrateRecord(raw: Rec): { rec: Rec, changed: boolean } {
  let rec = raw
  let changed = false

  if (!rec.values || typeof rec.values !== 'object' || Array.isArray(rec.values)) {
    rec = { ...rec, values: {} }
    changed = true
  }
  if (!Array.isArray(rec.tags)) {
    rec = { ...rec, tags: [] }
    changed = true
  }
  if (rec.note === undefined || rec.note === null) {
    rec = { ...rec, note: '' }
    changed = true
  }
  if (rec.parentId === undefined) {
    rec = { ...rec, parentId: null }
    changed = true
  }
  if (rec.favorite === undefined) {
    rec = { ...rec, favorite: null }
    changed = true
  }
  if (rec.deletedAt === undefined) {
    rec = { ...rec, deletedAt: null }
    changed = true
  }
  if (rec.due === undefined) {
    rec = { ...rec, due: null }
    changed = true
  }

  return { rec, changed }
}

/**
 * Runs lossless startup migration across all stored pages and records.
 * `fromVersion` controls one-time schema transitions (such as clearing legacy default shop grouping
 * on upgrade to v3 without overriding grouping a user turns back on later).
 */
export function migrateDataset(input: Dataset, fromVersion = 0): { data: Dataset, changedPages: Page[], changedRecords: Rec[] } {
  const changedPages: Page[] = []
  const changedRecords: Rec[] = []
  const resetDefaultShopGrouping = fromVersion < 3

  const pages = input.pages.map((raw) => {
    const res = migratePage(raw, { resetDefaultShopGrouping })
    if (res.changed) changedPages.push(res.page)
    return res.page
  })

  const records = input.records.map((raw) => {
    const res = migrateRecord(raw)
    if (res.changed) changedRecords.push(res.rec)
    return res.rec
  })

  return {
    data: { ...input, pages, records },
    changedPages,
    changedRecords
  }
}
