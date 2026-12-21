// Shared property-visibility model for ViewSettings hub summary and ViewSettingsProps sub-sheet.
import type { Page, ViewDef } from '~/domain/types'
import { propList, TYPE_ICONS, TYPE_NAMES } from '~/domain/props'

export interface ShownPropRow {
  index: number
  key: string
  name: string
  type: string
  icon: string
  builtin: boolean
  canToggle: boolean
}

export function shownPropRows(
  page: Page,
  view: ViewDef,
  supportsGrouping: boolean,
  groupBy: string | null,
  hasStockSection: boolean
): ShownPropRow[] {
  const isBoard = view.layout === 'board'
  return propList(page).map((p, index) => ({
    index,
    key: p.key,
    name: p.name,
    type: TYPE_NAMES[p.type],
    icon: p.prop?.normProp ? 'i-lucide-package' : TYPE_ICONS[p.type],
    builtin: p.builtin,
    // Only inventory rows lack a group caption for the selected option.
    canToggle: !supportsGrouping || p.type !== 'select' || p.key !== groupBy || hasStockSection
  })).filter(r => !isBoard || !r.builtin)
}

export function isPropShown(view: ViewDef, key: string): boolean {
  if (key === 'note') return !view.noteOff
  if (view.layout === 'table' && key !== 'due') return !(view.hiddenCols ?? []).includes(key)
  return view.shown.includes(key)
}

export function propsSummaryText(rows: ShownPropRow[], view: ViewDef): string {
  const fields = rows.filter(r => r.canToggle)
  if (!fields.length) return ''
  const visible = fields.filter(r => isPropShown(view, r.key)).length
  return `${visible} из ${fields.length}`
}
