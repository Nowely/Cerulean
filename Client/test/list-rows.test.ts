import { describe, expect, it } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { recordMarkKind } from '~/components/common/recordMark'
import { canPlaceListRoot, listTree } from '~/components/page/layouts/listTree'
import { newPage, newRecord } from '~/domain/factory'
import { enableStock, needsRefill } from '~/domain/stock'
import { listGroups } from '~/domain/views'
import { useDataStore } from '~/stores/data'

describe('list rows', () => {
  const page = newPage({ hasDone: false })
  const first = newRecord({ pageId: page.id, text: 'First' })
  const second = newRecord({ pageId: page.id, text: 'Second' })
  const child = newRecord({ pageId: page.id, text: 'Child', parentId: first.id })

  it.each(['group', 'due'])('keeps stock in its band and preserves %s when reordering', (groupBy) => {
    setActivePinia(createPinia())
    const data = useDataStore()
    const p = enableStock(newPage({
      props: [{ id: 'group', name: 'Group', type: 'select', options: [{ id: 'a', name: 'A' }] }]
    }), { amount: 'amount', norm: 'norm', buy: 'buy' })
    data.pages[p.id] = p
    const view = p.views.find(v => v.stock)!
    view.groupBy = groupBy
    const add = (order: number, amount?: number) => data.addRecord({
      pageId: p.id, text: String(order), order, due: { date: '2026-11-03' },
      values: { group: 'a', amount: amount ?? null, norm: 6 }
    })
    const [low, other, full, ordinary] = [add(1, 0), add(2, 1), add(3, 8), add(4)] as const
    const groups = () => listGroups(p, data.recordsOf(p.id), view, 1)
    const stock = groups().find(g => g.stock)!
    const passive = (rec: typeof low) => !needsRefill(rec, p.stocks![0]!)
    expect(canPlaceListRoot(stock, low, stock.key, 2, passive)).toBe(false)
    expect(canPlaceListRoot(stock, full, stock.key, 1, passive)).toBe(false)
    expect(canPlaceListRoot(stock, low, 'a', 0, passive)).toBe(false)
    expect(canPlaceListRoot(stock, ordinary, stock.key, 0, passive)).toBe(false)
    expect(canPlaceListRoot(stock, ordinary, 'none', 0, passive)).toBe(true)
    expect(canPlaceListRoot(stock, low, stock.key, 1, passive)).toBe(true)
    const move = data.placeRecord(p.id, view.id, groups(), low.id, stock.key, 1)
    expect(groups().find(g => g.stock)?.records).toEqual([other, low, full])
    expect(low).toMatchObject({ values: { group: 'a', amount: 0, norm: 6 }, due: { date: '2026-11-03' } })
    expect(move?.undo()).toBe('restored')
    expect(groups().find(g => g.stock)?.records).toEqual([low, other, full])
  })

  it('only offers completion where the row has a checkbox', () => {
    expect(recordMarkKind(first, page)).toBe('dot')
    expect(recordMarkKind(child, page)).toBe('check')
    const tasks = { ...page, hasDone: true }
    expect(recordMarkKind(first, tasks)).toBe('check')
    expect(recordMarkKind({ ...first, glyph: 'star' }, tasks)).toBe('tile')
  })

  it('keeps nesting candidates at their sibling level through folding and grouping', () => {
    const sibling = newRecord({ pageId: page.id, text: 'Sibling', parentId: first.id })
    const leaf = newRecord({ pageId: page.id, text: 'Leaf', parentId: child.id })
    const children = new Map([[first.id, [child, sibling]], [child.id, [leaf]]])
    const childrenOf = (id: string) => children.get(id) ?? []
    const rows = listTree([first, second], childrenOf, new Set())
    expect(rows.map(r => [r.rec.text, r.depth, r.previous?.text])).toEqual([
      ['First', 0, undefined],
      ['Child', 1, undefined],
      ['Leaf', 2, undefined],
      ['Sibling', 1, 'Child'],
      ['Second', 0, 'First']
    ])
    expect(listTree([first, second], childrenOf, new Set([`record:${first.id}`]))).toEqual([rows[0], rows[4]])
    expect(listTree([second], childrenOf, new Set())[0]?.previous).toBeUndefined()
  })
})
