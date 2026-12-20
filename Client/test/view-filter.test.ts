import { describe, expect, it } from 'vitest'
import { propChoices, propFilter, removeFilter, resetFilters, viewFilters, viewSort } from '~/components/page/viewFilterModel'
import { collected } from '~/domain/collect'
import { newPage, newRecord } from '~/domain/factory'
import { cardLine, pageSubline } from '~/domain/summary'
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
    expect(collected(view, rows, 1, page)).toEqual([ordinary, low])
    expect(viewSort(page, view)).toMatchObject({ key: 'due', summary: 'По сроку ↓', active: true })
    expect(viewSort(page, { ...view, from: 'self' })).toMatchObject({ key: 'prop:left', summary: 'Осталось ↓' })
    expect(viewSort(page, { ...view, layout: 'calendar' }).summary).toBe('')
    expect(viewSort(page, { ...view, sortDir: undefined })).toMatchObject({ summary: 'По сроку', active: false })
  })
})

describe('saved filters after changing source or property type', () => {
  const now = new Date(2026, 11, 16, 12).getTime()
  const old = new Date(2026, 11, 1, 12).getTime()
  const recent = new Date(2026, 11, 10, 12).getTime()
  const owner = newPage({ hasDone: false, props: [
    { id: 'check', name: 'Флажок', type: 'checkbox' },
    { id: 'created', name: 'Создано', type: 'created' },
    { id: 'updated', name: 'Изменено', type: 'updated' }
  ] }, now)
  const fresh = newRecord({ pageId: 'other', text: 'Fresh' }, now)
  const changed = newRecord({ pageId: 'other', text: 'Changed', updatedAt: recent, values: { check: true } }, old)
  const earlier = newRecord({ pageId: 'extra', text: 'Earlier' }, old)
  const records = [fresh, changed, earlier]

  it.each(['all', 'pick'] as const)('uses the owner property definitions for %s and its counters', (from) => {
    const source = from === 'all' ? records : [fresh, changed]
    for (const [field, value, expected] of [
      ['created', 'today', [fresh]],
      ['updated', 'week', [fresh, changed]],
      ['check', false, from === 'all' ? [fresh, earlier] : [fresh]]
    ] as const) {
      const view = listView('A', { from, pages: ['other'], dues: ['none'], filter: [{ field, op: 'is', value }] })
      const home = { ...owner, views: [view] }
      expect(collected(view, records, now, home)).toEqual(expected)
      expect(filterRecords(source, view, undefined, now, home)).toEqual(expected)
      expect(cardLine(home, [], now, records).open).toBe(expected.length)
      expect(pageSubline(home, [], now, records)).toMatch(new RegExp(`^${expected.length} `))
    }
  })

  it.each([true, false])('allows removing done=%s after returning to a page without completion', (value) => {
    const view = listView('A', { from: 'self', filter: [{ field: 'done', op: 'is', value }] })
    expect(viewFilters(owner, view).chips.map(c => c.key)).toEqual(['done'])
    expect(removeFilter(owner, view, { kind: 'done' }).filter).toEqual([])
    const reset = resetFilters(owner, view)
    expect(reset.filter).toEqual([])
    expect(viewFilters(owner, { ...view, ...reset }).chips).toEqual([])
  })

  it.each(['empty', 'notEmpty'] as const)('shows the checkbox equivalent of %s without rewriting saved data', (op) => {
    const view = listView('A', { filter: [{ field: 'check', op }] })
    const { chips, rules } = viewFilters(owner, view)
    const checked = op === 'notEmpty'
    expect(chips[0]?.label).toBe(checked ? 'Флажок: отмечено' : 'Флажок: не отмечено')
    expect(rules.get('check')).toEqual({ field: 'check', op: 'is', value: checked })
    expect(propChoices(owner.props[0]!, rules.get('check')).filter(c => c.checked).map(c => c.label))
      .toEqual([checked ? 'Отмечено' : 'Не отмечено'])
    expect(filterRecords(records, view, undefined, now, owner)).toEqual(checked ? [changed] : [fresh, earlier])
    expect(removeFilter(owner, view, { kind: 'prop', id: 'check' }).filter).toEqual([])
    const opposite = { field: 'check', op: 'is', value: !checked } as const
    expect(propFilter(owner, view, 'check', opposite).filter).toEqual([opposite])
    expect(view.filter).toEqual([{ field: 'check', op }])
  })

  it('distinguishes inherited date presence rules from rolling periods', () => {
    const view = listView('A', { filter: [{ field: 'created', op: 'empty' }, { field: 'updated', op: 'notEmpty' }] })
    expect(viewFilters(owner, view).chips.map(c => c.label)).toEqual(['Создано: пусто', 'Изменено: заполнено'])
    expect(propChoices(owner.props[1]!, view.filter[0]).filter(c => c.checked).map(c => c.label)).toEqual(['Пусто'])
    expect(propChoices(owner.props[2]!, view.filter[1]).filter(c => c.checked).map(c => c.label)).toEqual(['Заполнено'])
    const week = listView('A', { filter: [{ field: 'created', op: 'is', value: 'week' }] })
    expect(viewFilters(owner, week).chips[0]?.label).toBe('Создано: за последние 7 дней')
  })

  it('names the creation sort independently of direction', () => {
    const view = listView('A', { sort: 'created', sortDir: 'asc' })
    expect(viewSort(owner, view).label).toBe('По дате создания ↑')
    expect(viewSort(owner, { ...view, sortDir: undefined }).label).toBe('По дате создания ↓')
  })
})
