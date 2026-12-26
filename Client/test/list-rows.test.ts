import { describe, expect, it } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { recordMarkKind } from '~/components/common/recordMark'
import { canPlaceListRoot, limitGroups, listTree, matchTree } from '~/components/page/layouts/listTree'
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

  it('counts descendants across groups and retains the path to a fresh or moved child past the cut', () => {
    const children = Array.from({ length: 200 }, (_, i) => ({ ...child, id: `child-${i}`, addedAt: 1 }))
    const parent = children[199]!
    const leaf = { ...child, id: 'leaf', parentId: parent.id, addedAt: 3 }
    const childrenOf = (id: string) => id === first.id ? children : id === parent.id ? [leaf] : []
    const groups = [
      { key: 'a', label: 'A', records: [first] },
      { key: 'b', label: 'B', records: [second] }
    ]
    const options = { limit: 100, childrenOf, foldedRecords: new Set<string>() }
    const firstBatch = limitGroups(groups, options)
    expect(firstBatch.hidden).toBe(103)
    expect(firstBatch.shown).toHaveLength(1)
    expect(firstBatch.shown[0]?.rows).toHaveLength(100)
    expect(limitGroups(groups, { ...options, limit: 300 }).shown.flatMap(g => g.rows.map(r => r.rec)))
      .toEqual([first, ...children, leaf, second])

    const fresh = limitGroups(groups.slice(0, 1), { ...options, since: 3 })
    expect(fresh.shown[0]?.rows.slice(100)).toEqual([
      { rec: parent, depth: 1, previous: children[98] }, { rec: leaf, depth: 2, previous: undefined }
    ])
    expect(limitGroups(groups.slice(0, 1), { ...options, lastPlaced: leaf.id })).toEqual(fresh)
    const folded = limitGroups(groups, { ...options, foldedRecords: new Set([`record:${first.id}`]) })
    expect(folded.shown.flatMap(g => g.rows.map(r => r.rec))).toEqual([first, second])
    expect(folded.hidden).toBe(0)
    const matches = matchTree([first], childrenOf, r => !!r.parentId)
    const hits = limitGroups(groups.slice(0, 1), { ...options, matches })
    expect(hits.shown[0]?.rows.map(row => row.rec)).toEqual(children.slice(0, 100))
    expect(hits.hidden).toBe(101)
  })
})
