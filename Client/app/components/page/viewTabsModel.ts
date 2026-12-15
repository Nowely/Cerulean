import type { Layout, ViewDef } from '~/domain/types'
import { collects } from '~/domain/collect'
import { LAYOUT_NAMES, listView, nameForLayout } from '~/domain/templates'

const layoutOptions: Record<Layout, { hint: string, icon: string, canCollect: boolean }> = {
  list: { hint: 'Компактные строки с быстрым вводом', icon: 'i-lucide-list', canCollect: true },
  table: { hint: 'Колонки свойств и быстрые ячейки', icon: 'i-lucide-table-2', canCollect: false },
  board: { hint: 'Карточки по колонкам и статусам', icon: 'i-lucide-columns-3', canCollect: false },
  calendar: { hint: 'Записи со сроком по дням месяца', icon: 'i-lucide-calendar', canCollect: true }
}
export const LAYOUTS = (Object.keys(layoutOptions) as Layout[]).map(value => ({
  value, label: LAYOUT_NAMES[value], ...layoutOptions[value]
}))

const GENERIC_LAYOUT_RE = new RegExp(`^(${Object.values(LAYOUT_NAMES).join('|')})(?: \\d+)?$`)
const followsLayout = (view: ViewDef) => !view.named && GENERIC_LAYOUT_RE.test(view.name.trim())

/** Only default names follow the layout. Keep typed names and template labels like «Купить». */
export function layoutPatch(views: ViewDef[], current: ViewDef, layout: Layout): Partial<ViewDef> {
  return followsLayout(current) ? { layout, name: nameForLayout(views, layout, current.id) } : { layout }
}

/** Keep a later layout choice unless the restored source cannot use it. */
export function undoSourcePatch(before: ViewDef, current: ViewDef, forcedLayout?: Layout): Partial<ViewDef> {
  const { from, pages, layout, name } = before
  const incompatible = collects(before) && !layoutOptions[current.layout].canCollect
  if (current.layout !== forcedLayout && !incompatible) return { from, pages }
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
