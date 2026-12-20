import type { Layout, Page, ViewDef } from '~/domain/types'
import { bodyOf, isEmptyDoc } from '~/domain/body'
import { collects } from '~/domain/collect'
import { dueDisplayOf } from '~/domain/props'
import { DONE_VIEW, LAYOUT_NAMES, listView, nameForLayout } from '~/domain/templates'

/** Both starters and untitled-page cleanup can discard settings. Require the original list and its folded archive. */
export function isUnconfiguredPage(page: Page): boolean {
  if (page.kind !== 'page' || page.deletedAt || page.template || page.description.trim() || !isEmptyDoc(bodyOf(page))) return false
  if (dueDisplayOf(page) !== 'nonEmpty') return false
  if (!page.hasDone || page.hasSubitems || page.props.length || page.propOrder?.length || page.templates?.length || page.stocks?.length) return false
  return page.views.length === 2 && page.views.every((v, index) => {
    const done = index === 1
    const rule = v.filter[0]
    return v.layout === 'list' && !v.named && v.name === (done ? DONE_VIEW : LAYOUT_NAMES.list)
      && !collects(v) && !v.pages?.length && !v.stock && !v.groupBy && v.sort === 'manual' && !v.sortProp && !v.summary
      && v.filter.length === 1 && rule?.field === 'done' && rule.op === 'is' && rule.value === done
      && !v.dues?.length && !v.asking && !Object.values(v.selectFilters ?? {}).some(ids => ids.length)
      && v.shown.length === 1 && v.shown[0] === 'due' && !v.noteOff && !v.repeatDone && !v.hiddenCols?.length
  })
}

const layoutOptions: Record<Layout, { hint: string, icon: string, canCollect: boolean }> = {
  list: { hint: 'Компактные строки с быстрым вводом', icon: 'i-lucide-list', canCollect: true },
  table: { hint: 'Колонки свойств и быстрые ячейки', icon: 'i-lucide-table-2', canCollect: false },
  board: { hint: 'Карточки по колонкам и статусам', icon: 'i-lucide-columns-3', canCollect: false },
  calendar: { hint: 'Записи со сроком по дням месяца', icon: 'i-lucide-calendar', canCollect: true }
}
export const LAYOUTS = (Object.keys(layoutOptions) as Layout[]).map(value => ({
  value, label: LAYOUT_NAMES[value], ...layoutOptions[value]
}))

/** Collected rows form a flat list. Keep the saved grouping for the page's own rows. */
export function listGroupLabel(page: Page, view: ViewDef): string {
  if (!view.groupBy || view.layout !== 'list' || collects(view)) return ''
  if (view.groupBy === 'due') return 'По сроку'
  return page.props.find(p => p.id === view.groupBy && p.type === 'select')?.name ?? ''
}

const GENERIC_LAYOUT_RE = new RegExp(`^(${Object.values(LAYOUT_NAMES).join('|')})(?: \\d+)?$`)
const followsLayout = (view: ViewDef) => !view.named && GENERIC_LAYOUT_RE.test(view.name.trim())

/** Only default names follow the layout. Keep typed names and template labels like «Купить». */
export function layoutPatch(views: ViewDef[], current: ViewDef, layout: Layout): Partial<ViewDef> {
  return followsLayout(current) ? { layout, name: nameForLayout(views, layout, current.id) } : { layout }
}

/** Keep a later layout choice unless the restored source cannot use it. */
export function undoSourcePatch(before: ViewDef, current: ViewDef, forcedLayout?: Layout): Partial<ViewDef> {
  const { from, pages, layout, name } = before
  const incompatible = collects(before) && layoutOptions[current.layout]?.canCollect === false
  if ((!forcedLayout || current.layout !== forcedLayout) && !incompatible) return { from, pages }
  return { from, pages, layout, ...(followsLayout(current) ? { name } : {}) }
}

export function insertView(views: ViewDef[], current: ViewDef, layout: Layout) {
  const view = listView(nameForLayout(views, layout), {
    layout,
    filter: current.filter.filter(rule => rule.field === 'done').map(rule => ({ ...rule }))
  })
  const index = views.findIndex(v => v.id === current.id)
  const at = index < 0 ? views.length : index + 1
  return { view, views: [...views.slice(0, at), view, ...views.slice(at)] }
}
