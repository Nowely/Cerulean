// Lossless, idempotent startup migration and unified view-visibility helpers.
// Existing user data from older app versions is upgraded in place on launch without dropping
// records, values, notes, custom views, user toggles, or cloud sync `updatedAt` timestamps.
// Future schema transitions append a step to `MIGRATIONS` and bump `MIGRATION_VERSION`.
import type { Id, Page, PropDef, PropType, Rec, RepeatRule, StockConfig, ViewDef } from './types'
import type { Dataset } from './seed'
import { defaultViews, readPage } from './templates'
import { clearMissingStockViews } from './stock'

/** Current local schema baseline (v4 = PR #23–#24: system props, Due.repeat, universal views, local view folds). */
export const MIGRATION_VERSION = 4

const CANONICAL_DONE_NAMES = new Set(['сделано', 'куплено', 'готово'])
const VALID_PROP_TYPES = new Set<string>(['text', 'number', 'select', 'date', 'checkbox', 'url', 'created', 'updated'])
const VALID_REPEAT_UNITS = new Set<RepeatRule['unit']>(['day', 'week', 'month', 'year'])
const VIEW_FOLDED_KEY = 'cerulean:view-folded'

export interface MigrationStep {
  readonly version: number
  readonly name: string
  /** Pure lossless transition on Dataset; must never mutate `updatedAt` timestamps. */
  run: (data: Dataset) => { data: Dataset, changedPages: Id[], changedRecords: Id[] }
}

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

function normalizeProps(props: PropDef[]): { props: PropDef[], changed: boolean } {
  let changed = false
  let hasCreated = false
  let hasUpdated = false
  const out: PropDef[] = []
  for (const prop of props) {
    let next = prop
    // Coerce retired/unknown types (such as pre-PR #24 `'relation'`) to `'text'` without dropping record values
    if (!VALID_PROP_TYPES.has(prop.type)) {
      next = { ...prop, type: 'text' as PropType }
      changed = true
    }
    // System timestamp properties are singletons per page
    if (next.type === 'created') {
      if (hasCreated) {
        changed = true
        continue
      }
      hasCreated = true
    } else if (next.type === 'updated') {
      if (hasUpdated) {
        changed = true
        continue
      }
      hasUpdated = true
    }
    out.push(next)
  }
  return { props: changed ? out : props, changed }
}

function scrubViewRefs(view: ViewDef, propIds: Set<Id>, numIds: Set<Id>): { view: ViewDef, changed: boolean } {
  let next = view
  let changed = false

  if (!Array.isArray(next.filter) || !Array.isArray(next.shown)) {
    next = {
      ...next,
      filter: Array.isArray(next.filter) ? next.filter : [],
      shown: Array.isArray(next.shown) ? next.shown : ['due']
    }
    changed = true
  }

  // Collecting views pull from other pages, so only self-page views scrub against local `page.props`
  if (next.from && next.from !== 'self') return { view: next, changed }

  if (next.groupBy && next.groupBy !== 'due' && !propIds.has(next.groupBy)) {
    next = { ...next, groupBy: null }
    changed = true
  }
  if (next.sortProp && !propIds.has(next.sortProp)) {
    const { sortProp: _, sortDir: __, ...rest } = next
    next = rest
    changed = true
  }
  if (next.summary && !numIds.has(next.summary.propId)) {
    next = { ...next, summary: null }
    changed = true
  }
  if (next.shown.some(id => id !== 'due' && id !== 'note' && !propIds.has(id))) {
    next = { ...next, shown: next.shown.filter(id => id === 'due' || id === 'note' || propIds.has(id)) }
    changed = true
  }
  if (next.hiddenCols?.some(id => !propIds.has(id))) {
    const kept = next.hiddenCols.filter(id => propIds.has(id))
    next = { ...next, hiddenCols: kept.length ? kept : undefined }
    changed = true
  }

  return { view: next, changed }
}

function seedLocalViewFolds(pageId: Id, viewId: Id, keys: string[]) {
  if (!keys.length || typeof localStorage === 'undefined') return
  try {
    const raw = localStorage.getItem(VIEW_FOLDED_KEY)
    const map: Record<string, string[]> = raw ? (JSON.parse(raw) as Record<string, string[]>) : {}
    const slot = `${pageId}:${viewId}`
    if (!(slot in map)) {
      map[slot] = keys
      localStorage.setItem(VIEW_FOLDED_KEY, JSON.stringify(map))
    }
  } catch { /* private mode or SSR */ }
}

/**
 * Lossless structural normalization of a single stored page from older versions:
 * - renames legacy «Готово» archive view to «Сделано» (`readPage`)
 * - clears dangling view IDs from `stocks` (`clearMissingStockViews`)
 * - repairs malformed `props`, `views`, `view.filter`, and `view.shown` arrays
 * - coerces retired prop types (e.g. `'relation'` → `'text'`) and enforces system-prop singletons
 * - scrubs dangling view display/sort/group references (`groupBy`, `sortProp`, `summary`, `hiddenCols`, `shown`) without broadening filters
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
  } else {
    const norm = normalizeProps(page.props)
    if (norm.changed) {
      page = { ...page, props: norm.props }
      changed = true
    }
  }

  if (!Array.isArray(page.views)) {
    page = { ...page, views: page.kind === 'today' ? [] : defaultViews(!!page.hasDone) }
    changed = true
  } else if (page.kind !== 'today' && !page.views.length) {
    page = { ...page, views: defaultViews(!!page.hasDone) }
    changed = true
  }

  const propIds = new Set(page.props.map(p => p.id))
  const numIds = new Set(page.props.filter(p => p.type === 'number').map(p => p.id))
  let viewsChanged = false
  const scrubbedViews = page.views.map((v) => {
    const res = scrubViewRefs(v, propIds, numIds)
    if (res.changed) viewsChanged = true
    return res.view
  })
  if (viewsChanged) {
    page = { ...page, views: scrubbedViews }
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

function validRepeat(r: unknown): r is RepeatRule {
  if (!r || typeof r !== 'object' || Array.isArray(r)) return false
  const rule = r as Partial<RepeatRule>
  return Number.isInteger(rule.every) && (rule.every ?? 0) >= 1 && typeof rule.unit === 'string' && VALID_REPEAT_UNITS.has(rule.unit as RepeatRule['unit'])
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
  } else if (rec.due && rec.due.repeat !== undefined && !validRepeat(rec.due.repeat)) {
    const { repeat: _, ...cleanDue } = rec.due
    rec = { ...rec, due: cleanDue }
    changed = true
  }

  return { rec, changed }
}

/**
 * Ordered one-time schema migrations. Each step runs at most once when `fromVersion < step.version`.
 * To evolve the data model in a future release: append a step with `version: MIGRATION_VERSION + 1`
 * and bump `MIGRATION_VERSION`. Never touch `updatedAt` inside a migration step.
 */
export const MIGRATIONS: readonly MigrationStep[] = [
  {
    version: 3,
    name: 'reset-default-shop-grouping',
    run: (data) => {
      const changedPages: Id[] = []
      const pages = data.pages.map((p) => {
        if (p.template !== 'shop') return p
        const dept = p.props.find(x => x.type === 'select' && x.name === 'Отдел')
        if (!dept) return p
        let touched = false
        const views = p.views.map((v) => {
          if ((v.stock?.mode === 'buy' || v.name === 'Купить') && v.groupBy === dept.id) {
            touched = true
            return { ...v, groupBy: null }
          }
          return v
        })
        if (!touched) return p
        changedPages.push(p.id)
        return { ...p, views }
      })
      return { data: changedPages.length ? { ...data, pages } : data, changedPages, changedRecords: [] }
    }
  },
  {
    version: 4,
    name: 'localise-view-folded',
    run: (data) => {
      const changedPages: Id[] = []
      const pages = data.pages.map((p) => {
        if (!p.views.some(v => v.folded !== undefined)) return p
        const views = p.views.map((v) => {
          if (v.folded === undefined) return v
          if (Array.isArray(v.folded) && v.folded.length) seedLocalViewFolds(p.id, v.id, v.folded)
          const { folded: _, ...rest } = v
          return rest
        })
        changedPages.push(p.id)
        return { ...p, views }
      })
      return { data: changedPages.length ? { ...data, pages } : data, changedPages, changedRecords: [] }
    }
  }
]

/**
 * Runs idempotent structural normalization followed by every ordered migration step with
 * `step.version > fromVersion` up to `MIGRATION_VERSION`.
 */
export function migrateDataset(
  input: Dataset,
  fromVersion = 0,
  steps: readonly MigrationStep[] = MIGRATIONS
): { data: Dataset, changedPages: Page[], changedRecords: Rec[] } {
  const dirtyPages = new Set<Id>()
  const dirtyRecords = new Set<Id>()

  let current: Dataset = {
    ...input,
    pages: input.pages.map((raw) => {
      const res = migratePage(raw)
      if (res.changed) dirtyPages.add(res.page.id)
      return res.page
    }),
    records: input.records.map((raw) => {
      const res = migrateRecord(raw)
      if (res.changed) dirtyRecords.add(res.rec.id)
      return res.rec
    })
  }

  const pending = [...steps].filter(s => s.version > fromVersion).sort((a, b) => a.version - b.version)
  for (const step of pending) {
    const res = step.run(current)
    current = res.data
    for (const id of res.changedPages) dirtyPages.add(id)
    for (const id of res.changedRecords) dirtyRecords.add(id)
  }

  return {
    data: current,
    changedPages: current.pages.filter(p => dirtyPages.has(p.id)),
    changedRecords: current.records.filter(r => dirtyRecords.has(r.id))
  }
}
