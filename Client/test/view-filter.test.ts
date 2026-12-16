import { describe, expect, it } from 'vitest'
import { propFilter, removeFilter, resetFilters, viewFilters, viewSort } from '~/components/page/viewFilterModel'
import { collected } from '~/domain/collect'
import { newPage, newRecord } from '~/domain/factory'
import { enableStock } from '~/domain/stock'
import { listView } from '~/domain/templates'
import { filterRecords } from '~/domain/views'

const page = enableStock(newPage({ id: 'p' }, 1), { amount: 'left', norm: 'norm', buy: 'buy', stock: 'stock' })
const buy = page.views.find(v => v.id === 'buy')!
const empty = { field: 'left', op: 'empty' } as const
const filled = { field: 'left', op: 'notEmpty' } as const
const low = newRecord({ pageId: 'p', text: 'Low', values: { left: 1, norm: 2 }, due: { date: '2026-12-01' } }, 1)
const ordinary = newRecord({ pageId: 'p', text: 'Ordinary', due: { date: '2026-12-02' } }, 1)
const rows = [low, ordinary]

describe('view filter controls', () => {
  it.each([buy, page.views[0]!])('shows and replaces an empty amount on $name', (view) => {
    const chosen = { ...view, ...propFilter(page, view, 'left', empty) }
    const { chips, rules } = viewFilters(page, chosen)
    expect(chips.map(c => c.label)).toEqual(['Осталось: пусто'])
    expect(rules.get('left')).toEqual(empty)
    expect(filterRecords(rows, chosen)).toEqual([ordinary])
    const next = { ...chosen, ...propFilter(page, chosen, 'left', filled) }
    expect(viewFilters(page, next).rules.get('left')).toEqual(filled)
    expect(filterRecords(rows, next)).toEqual([low])
    expect(propFilter(page, next, 'left', null).filter).toEqual(view.filter)
    expect(removeFilter(page, chosen, chips[0]!.field).filter).toEqual(view.filter)
  })

  it('repairs persisted conflicting rules only when edited or reset', () => {
    const view = { ...buy, filter: [...buy.filter, empty, filled] }
    expect(filterRecords(rows, view)).toEqual([])
    expect(viewFilters(page, view).chips.map(c => c.label)).toEqual(['Осталось: пусто, заполнено'])
    expect(propFilter(page, view, 'left', filled).filter).toEqual([...buy.filter, filled])
    const reset = { ...view, ...resetFilters(page, view) }
    expect(filterRecords(rows, reset)).toEqual(rows)
    expect(viewFilters(page, reset).chips).toEqual([])
    expect(view.filter).toHaveLength(3)
  })

  it('keeps saved property, select and due chips removable after switching source', () => {
    const view = listView('A', { from: 'all', filter: [empty], dues: ['none'], selectFilters: { dept: ['old'] } })
    expect(viewFilters(page, view).chips.map(c => c.key)).toEqual(['done', 'select:dept', 'prop:left', 'due'])
    expect(removeFilter(page, view, { kind: 'done' })).toEqual({ filter: [...buy.filter, empty] })
    expect(removeFilter(page, view, { kind: 'select', id: 'dept' })).toEqual({ selectFilters: {} })
    expect(removeFilter(page, view, { kind: 'due' })).toEqual({ dues: [] })
    expect(removeFilter(page, view, { kind: 'prop', id: 'left' })).toEqual({ filter: [] })
    expect(resetFilters(page, view)).toEqual({ filter: buy.filter, selectFilters: {}, dues: [] })
  })

  it('protects the folded archive, but a custom view with the same name can remove its rule', () => {
    const archive = listView('Куплено', { filter: [{ field: 'done', op: 'is', value: true }, empty] })
    expect(viewFilters(page, archive).chips).toEqual([])
    expect(resetFilters(page, archive).filter).toEqual(archive.filter)
    const custom = { ...archive, named: true }
    expect(viewFilters(page, custom).rules.get('left')).toEqual(empty)
    expect(resetFilters(page, custom).filter).toEqual(buy.filter)
  })

  it('treats inventory presence as inherent and lets users remove old conflicts', () => {
    const stock = page.views.find(v => v.id === 'stock')!
    expect(viewFilters(page, stock).chips).toEqual([])
    const conflict = { ...stock, filter: [filled, empty] }
    expect(viewFilters(page, conflict).rules.get('left')).toEqual(empty)
    expect(propFilter(page, conflict, 'left', null).filter).toEqual([filled])
    expect(resetFilters(page, conflict).filter).toEqual([filled])
  })

  it.each(['all', 'pick'] as const)('uses the collected sort for %s and restores the local property on return', (from) => {
    const view = listView('A', { from, pages: ['p'], sortProp: 'left', sortDir: 'desc' })
    expect(collected(view, rows, 1)).toEqual([ordinary, low])
    expect(viewSort(page, view)).toMatchObject({ key: 'due', summary: 'По сроку ↓', active: true })
    expect(viewSort(page, { ...view, from: 'self' })).toMatchObject({ key: 'prop:left', summary: 'Осталось ↓' })
    expect(viewSort(page, { ...view, layout: 'calendar' }).summary).toBe('')
    expect(viewSort(page, { ...view, sortDir: undefined })).toMatchObject({ summary: 'По сроку', active: false })
  })
})
