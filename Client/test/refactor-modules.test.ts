// Focused unit tests for pure modules extracted during the PR #39 architectural decomposition:
// domain/tree.ts, components/page/viewPropsModel.ts, and stores/data/helpers.ts.
import { describe, expect, it } from 'vitest'
import { newPage, newRecord } from '~/domain/factory'
import { allChildren, descendantsOf, MAX_RECORD_DEPTH, recordDepth } from '~/domain/tree'
import { isPropShown, propsSummaryText, shownPropRows } from '~/components/page/viewPropsModel'
import { into, purchaseFields, refill, same, undoPurchase } from '~/stores/data/helpers'
import type { Id, Rec } from '~/domain/types'

function recMap(list: Rec[]): Record<Id, Rec> {
  return Object.fromEntries(list.map(r => [r.id, r]))
}

describe('domain/tree', () => {
  it('computes nesting depth accurately and terminates safely on cyclic parent chains', () => {
    const root = newRecord({ id: 'r0', pageId: 'p1', text: 'Root' })
    const child = newRecord({ id: 'r1', pageId: 'p1', parentId: 'r0', text: 'Child' })
    const grand = newRecord({ id: 'r2', pageId: 'p1', parentId: 'r1', text: 'Grand' })
    const a = newRecord({ id: 'ca', pageId: 'p1', parentId: 'cb', text: 'Cycle A' })
    const b = newRecord({ id: 'cb', pageId: 'p1', parentId: 'ca', text: 'Cycle B' })
    const map = recMap([root, child, grand, a, b])

    expect(recordDepth(map, 'r0')).toBe(0)
    expect(recordDepth(map, 'r1')).toBe(1)
    expect(recordDepth(map, 'r2')).toBe(MAX_RECORD_DEPTH)
    expect(recordDepth(map, 'missing')).toBe(0)
    // Cycle-safe: visits each node once without looping infinitely
    expect(recordDepth(map, 'ca')).toBe(1)
    expect(recordDepth(map, 'cb')).toBe(1)
  })

  it('indexes and walks descendants including trashed rows independently of insertion order', () => {
    const grand = newRecord({ id: 'r2', pageId: 'p1', parentId: 'r1', text: 'Grand', deletedAt: 100 })
    const child = newRecord({ id: 'r1', pageId: 'p1', parentId: 'r0', text: 'Child' })
    const root = newRecord({ id: 'r0', pageId: 'p1', text: 'Root' })
    const other = newRecord({ id: 'other', pageId: 'p1', text: 'Other' })
    const map = recMap([grand, child, root, other])
    const children = allChildren(map)

    expect(descendantsOf(['r0'], map, children).map(r => r.id)).toEqual(['r0', 'r1', 'r2'])
    expect(descendantsOf(['r0', 'r1'], map, children).map(r => r.id)).toEqual(['r0', 'r1', 'r2'])
  })
})

describe('components/page/viewPropsModel', () => {
  it('computes visibility, board built-in filtering, grouping toggle lock, and summary count', () => {
    const page = newPage({
      id: 'p1',
      title: 'Задачи',
      props: [
        { id: 'st', name: 'Статус', type: 'select', options: [{ id: 'o1', name: 'В работе', color: 'blue' }] },
        { id: 'qty', name: 'Остаток', type: 'number', normProp: 'norm' },
        { id: 'norm', name: 'Норма', type: 'number' },
        { id: 'tag', name: 'Комментарий', type: 'text' }
      ]
    })
    const listView = { ...page.views[0]!, layout: 'list' as const, groupBy: 'st', shown: ['due', 'qty'], noteOff: false }
    const rows = shownPropRows(page, listView, true, 'st', false)
    const statusRow = rows.find(r => r.key === 'st')
    const qtyRow = rows.find(r => r.key === 'qty')

    expect(statusRow?.canToggle).toBe(false)
    expect(qtyRow?.icon).toBe('i-lucide-package')
    // Paired stock norm property is folded into its amount property, not listed standalone
    expect(rows.some(r => r.key === 'norm')).toBe(false)
    expect(isPropShown(listView, 'note')).toBe(true)
    expect(isPropShown(listView, 'qty')).toBe(true)
    expect(isPropShown(listView, 'tag')).toBe(false)
    // Toggleable: due (shown), note (shown), qty (shown), tag (hidden) => 3 из 4
    expect(propsSummaryText(rows, listView)).toBe('3 из 4')

    const boardView = { ...listView, layout: 'board' as const }
    const boardRows = shownPropRows(page, boardView, true, 'st', false)
    expect(boardRows.every(r => !r.builtin)).toBe(true)

    const tableView = { ...listView, layout: 'table' as const, hiddenCols: ['tag'] }
    expect(isPropShown(tableView, 'qty')).toBe(true)
    expect(isPropShown(tableView, 'tag')).toBe(false)
    expect(isPropShown(tableView, 'due')).toBe(true)
  })
})

describe('stores/data/helpers', () => {
  it('compares plain data ignoring key order and top-level quiet sync stamps', () => {
    const a = { id: 'r1', text: 'Хлеб', order: 1, updatedAt: 100, values: { a: 1, b: 2 } }
    const b = { values: { b: 2, a: 1 }, text: 'Хлеб', id: 'r1', order: 9, updatedAt: 999 }
    expect(same(a, b, true)).toBe(true)
    expect(same(a, b, false)).toBe(false)
  })

  it('refills objects in place while deleting removed keys and updates maps via into()', () => {
    const obj = { id: 'r1', text: 'Old', extra: 'drop-me' } as { id: string, text: string, extra?: string }
    const map: Record<string, typeof obj> = { r1: obj }
    into(map, 'r1', { id: 'r1', text: 'New' })
    expect(map.r1).toBe(obj)
    expect(obj).toEqual({ id: 'r1', text: 'New' })
    expect('extra' in obj).toBe(false)

    refill(obj, { id: 'r1', text: 'Refilled' })
    expect(obj.text).toBe('Refilled')
    into(map, 'r1', undefined)
    expect('r1' in map).toBe(false)
  })

  it('reverts a stock purchase patch only while the record still matches the post-purchase state', () => {
    const beforeRec = newRecord({ id: 'r1', pageId: 'p1', text: 'Молоко', values: { amt: 0 } })
    const afterRec = { ...beforeRec, done: true, doneAt: 500, tickedAt: 500, values: { amt: 2 } }
    const patch = undoPurchase(afterRec, purchaseFields(beforeRec), purchaseFields(afterRec), 'amt')
    expect(patch).toEqual({ done: false, doneAt: undefined, tickedAt: undefined, values: { amt: 0 } })

    const drifted = { ...afterRec, values: { amt: 5 } }
    expect(undoPurchase(drifted, purchaseFields(beforeRec), purchaseFields(afterRec), 'amt')).toBeUndefined()
  })
})
