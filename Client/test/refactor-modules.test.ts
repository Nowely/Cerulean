// Focused unit tests for pure modules extracted during the PR #39 architectural decomposition:
// domain/tree.ts, viewPropsModel.ts, boardModel.ts, viewFilterModel.ts helpers, and stores/data/helpers.ts.
import { describe, expect, it } from 'vitest'
import { newPage, newRecord } from '~/domain/factory'
import { allChildren, descendantsOf, MAX_RECORD_DEPTH, recordDepth } from '~/domain/tree'
import { isPropShown, propsSummaryText, shownPropRows } from '~/components/page/viewPropsModel'
import {
  boardColumnSeed, boardDropLine, buildBoardColumns, canDropInBoardColumn,
  nextBoardColumn, resolveBoardShownProps
} from '~/components/page/layouts/boardModel'
import {
  dueFilterWords, filterSortItems, presenceFilterOptions, sortPatch,
  toggleDuePatch, toggleSelectChoicePatch
} from '~/components/page/viewFilterModel'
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

describe('components/page/layouts/boardModel', () => {
  it('buckets columns, resolves drop lines without self no-op highlights, and builds column seeds', () => {
    const now = new Date(2026, 11, 21, 12, 0).getTime()
    const status = {
      id: 'st',
      name: 'Статус',
      type: 'select' as const,
      options: [
        { id: 'todo', name: 'Надо', color: 'gray' as const },
        { id: 'doing', name: 'В работе', color: 'blue' as const }
      ]
    }
    const page = newPage({
      id: 'p1',
      title: 'Доска',
      props: [status, { id: 'noteProp', name: 'Комментарий', type: 'text' }]
    })
    const view = { ...page.views[0]!, layout: 'board' as const, groupBy: 'st', shown: ['st', 'noteProp', 'due'] }
    const r1 = newRecord({ id: 'r1', pageId: 'p1', text: 'One', values: { st: 'todo' } })
    const r2 = newRecord({ id: 'r2', pageId: 'p1', text: 'Two', values: { st: 'todo' } })
    const r3 = newRecord({ id: 'r3', pageId: 'p1', text: 'Unset' })

    const board = { list: [r1, r2, r3], live: (xs: Rec[]) => xs, byDue: false, prop: status, view, stage: null, isDesktop: true, now }
    const cols = buildBoardColumns(board)
    expect(cols[1]?.records).toEqual([r1, r2])
    expect(buildBoardColumns({ ...board, view: { ...view, selectFilters: { st: ['doing'] } } }))
      .toMatchObject([{ id: 'doing', records: [] }])
    expect(buildBoardColumns({ ...board, list: [r1], stage: 'none', isDesktop: false })[0])
      .toMatchObject({ id: 'none', records: [] })
    expect(buildBoardColumns({ ...board, list: [{ ...r3, values: { st: 'deleted' } }] })[0]?.records[0]?.id).toBe(r3.id)
    expect(cols.map(c => c.id)).toEqual(['none', 'todo', 'doing'])
    expect(resolveBoardShownProps(page, view, 'st').map(p => p.field.id)).toEqual(['noteProp'])
    expect(nextBoardColumn(cols, false, 'todo')?.id).toBe('doing')
    expect(boardColumnSeed(cols[0]!, false, status, now)).toBeUndefined()
    expect(boardColumnSeed(cols[1]!, false, status, now)).toEqual({ values: { st: 'todo' } })
    expect(canDropInBoardColumn(cols, false, 'todo', 'doing')).toBe(true)
    expect(canDropInBoardColumn([{ id: 'late', name: 'Просрочено', color: null, records: [] }], true, 'today', 'late')).toBe(false)

    // Dragging r1 to index 0 of its own column is a no-op -> no drop line; index 1 -> end drop line
    const baseDrag = { id: 'r1', fromColId: 'todo', x: 0, y: 0, width: 100, height: 40, offsetX: 10, offsetY: 10, mode: 'desktop' as const }
    const line = (id: string, index: number, colId = 'todo') =>
      boardDropLine({ ...baseDrag, id, target: { kind: 'column', colId, index } }, cols)
    expect(line('r1', 0)).toBeNull()
    expect(line('r1', 1)).toEqual({ colId: 'todo', index: 2 })
    expect(line('r2', 0)).toEqual({ colId: 'todo', index: 0 })
    expect(line('r2', 0, 'doing')).toEqual({ colId: 'doing', index: 0 })
  })
})

describe('components/page/viewFilterModel helpers', () => {
  it('builds sort patches, toggles due/select chips cleanly, and restricts inventory presence options', () => {
    const page = newPage({
      id: 'p1',
      title: 'Дела',
      props: [
        { id: 'c', name: 'Готово', type: 'checkbox' },
        { id: 'n', name: 'Цена', type: 'number' }
      ]
    })
    expect(filterSortItems(page, false).map(i => i.value)).toEqual(['manual', 'due', 'name', 'created', 'updated', 'prop:c', 'prop:n'])
    expect(filterSortItems(page, true).map(i => i.value)).toEqual(['due', 'name', 'created', 'updated'])
    expect(sortPatch(page, 'prop:c')).toEqual({ sort: 'manual', sortProp: 'c', sortDir: 'desc' })
    expect(sortPatch(page, 'prop:n')).toEqual({ sort: 'manual', sortProp: 'n', sortDir: 'asc' })
    expect(sortPatch(page, 'name')).toEqual({ sort: 'name', sortProp: undefined, sortDir: undefined })

    const dues = toggleDuePatch(['today'], 'week').dues!
    expect(dues).toEqual(['today', 'week'])
    expect(dueFilterWords(dues)).toBe('Сегодня, На неделе')
    expect(dueFilterWords([])).toBe('Любой')

    expect(toggleSelectChoicePatch({ st: ['a'] }, 'st', 'b')).toEqual({ selectFilters: { st: ['a', 'b'] } })
    expect(toggleSelectChoicePatch({ st: ['a'] }, 'st', 'a')).toEqual({ selectFilters: {} })

    const stockView = { ...page.views[0]!, stock: { amountProp: 'n', normProp: 'norm', mode: 'stock' as const } }
    expect(presenceFilterOptions(stockView, 'n').map(o => o.key)).toEqual(['any'])
    expect(presenceFilterOptions(stockView, 'n', { field: 'n', op: 'empty' }).map(o => o.key)).toEqual(['any', 'empty'])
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
