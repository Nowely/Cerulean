import { describe, expect, it } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { Storage } from '~/db/idb'
import { dueBucketOf, dueForBoardColumn, hitTestBoardDesktop, hitTestBoardMobile } from '~/domain/boardDrag'
import { useDataStore } from '~/stores/data'
import { groupByDue, filterRecords, type Group } from '~/domain/views'
import { dueThisWeek } from '~/domain/summary'
import { newRecord } from '~/domain/factory'
import { listView } from '~/domain/templates'

const NOW = new Date(2026, 11, 13, 12, 0).getTime() // 2026-12-13

describe('boardDrag domain helpers', () => {
  it('classifies due buckets and computes column target due dates while preserving time and repeat', () => {
    expect(dueBucketOf(null, NOW)).toBe('none')
    expect(dueBucketOf({ date: '2026-12-12' }, NOW)).toBe('late')
    expect(dueBucketOf({ date: '2026-12-13' }, NOW)).toBe('today')
    expect(dueBucketOf({ date: '2026-12-14' }, NOW)).toBe('tomorrow')
    expect(dueBucketOf({ date: '2026-12-18' }, NOW)).toBe('week')
    expect(dueBucketOf({ date: '2026-12-25' }, NOW)).toBe('later')
    const boundary = ['2026-12-19', '2026-12-20'].map(date => newRecord({ pageId: 'p', text: date, due: { date } }))
    expect(boundary.map(r => dueBucketOf(r.due, NOW))).toEqual(['week', 'later'])
    expect(groupByDue(boundary, NOW).map(g => g.key)).toEqual(['week', 'later'])
    expect(filterRecords(boundary, listView('', { dues: ['week'] }), undefined, NOW)).toEqual([boundary[0]])
    expect(dueThisWeek(boundary, NOW)).toEqual([boundary[0]])

    const recurring = { date: '2026-12-13', time: '14:30', repeat: { every: 1, unit: 'week' as const } }
    expect(dueForBoardColumn('late', recurring, NOW)).toBeUndefined()
    expect(dueForBoardColumn('none', recurring, NOW)).toBeNull()
    expect(dueForBoardColumn('tomorrow', recurring, NOW)).toEqual({
      date: '2026-12-14',
      time: '14:30',
      repeat: { every: 1, unit: 'week' }
    })
    const week = dueForBoardColumn('week', null, NOW)!
    expect(dueBucketOf(week, NOW)).toBe('week')
    const later = dueForBoardColumn('later', null, NOW)!
    expect(dueBucketOf(later, NOW)).toBe('later')
  })

  it('hit-tests desktop columns and card insertion midpoints accurately', () => {
    const cols = [
      {
        id: 'todo',
        left: 0,
        right: 260,
        top: 100,
        bottom: 400,
        cards: [
          { id: 'a', top: 120, bottom: 180 },
          { id: 'b', top: 190, bottom: 250 }
        ]
      },
      {
        id: 'done',
        left: 272,
        right: 532,
        top: 100,
        bottom: 300,
        cards: [{ id: 'c', top: 120, bottom: 180 }]
      }
    ]
    // Dragging 'a' over bottom half of 'b' targets index 1 in 'todo' (excluding 'a', 'b' is index 0)
    expect(hitTestBoardDesktop({ x: 100, y: 230 }, cols, 'a')).toEqual({ kind: 'column', colId: 'todo', index: 1 })
    // Dragging 'a' into top half of 'c' in 'done' targets index 0 in 'done'
    expect(hitTestBoardDesktop({ x: 350, y: 130 }, cols, 'a')).toEqual({ kind: 'column', colId: 'done', index: 0 })
    // Dragging 'a' below all cards in 'done' targets end of 'done'
    expect(hitTestBoardDesktop({ x: 350, y: 290 }, cols, 'a')).toEqual({ kind: 'column', colId: 'done', index: 1 })
    // Gap forgiveness (12px gap between 260 and 272)
    expect(hitTestBoardDesktop({ x: 268, y: 130 }, cols, 'a')).toEqual({ kind: 'column', colId: 'done', index: 0 })
    // Far outside board returns null
    expect(hitTestBoardDesktop({ x: 900, y: 130 }, cols, 'a')).toBeNull()
  })

  it('hit-tests mobile stage pills for cross-column drops and active column for vertical reorder', () => {
    const pills = [
      { id: 'todo', left: 16, right: 100, top: 60, bottom: 92 },
      { id: 'doing', left: 108, right: 200, top: 60, bottom: 92 }
    ]
    const activeCol = {
      id: 'todo',
      left: 16,
      right: 374,
      top: 104,
      bottom: 400,
      cards: [
        { id: 'a', top: 110, bottom: 170 },
        { id: 'b', top: 180, bottom: 240 },
        { id: 'c', top: 250, bottom: 310 }
      ]
    }
    // Over another stage pill -> pill drop
    expect(hitTestBoardMobile({ x: 150, y: 75 }, pills, activeCol, 'a')).toEqual({ kind: 'pill', colId: 'doing', index: 0 })
    // Over current active pill falls through to active column reorder
    expect(hitTestBoardMobile({ x: 50, y: 75 }, pills, activeCol, 'a')).toEqual({ kind: 'column', colId: 'todo', index: 0 })
    // Dragging 'a' below midpoint of 'b' (210) and above midpoint of 'c' (280) -> index 1
    expect(hitTestBoardMobile({ x: 150, y: 260 }, pills, activeCol, 'a')).toEqual({ kind: 'column', colId: 'todo', index: 1 })
  })
})

describe('data.placeRecord Board enhancements', () => {
  let seq = 0
  async function setupBoard() {
    setActivePinia(createPinia())
    const data = useDataStore()
    const dbName = `board-drag-${++seq}`
    await data.init({ dbName })
    const page = data.createPage({ title: 'Спринт' })
    const status = data.addProp(page.id, {
      name: 'Статус',
      type: 'select',
      options: [
        { id: 'opt-todo', name: 'Надо', color: 'gray' },
        { id: 'opt-doing', name: 'В работе', color: 'blue' }
      ]
    })!
    const prio = data.addProp(page.id, { name: 'Приоритет', type: 'number' })!
    const view = page.views[0]!
    data.updateView(page.id, view.id, { layout: 'board', groupBy: null })
    const r1 = data.addRecord({ pageId: page.id, text: 'Первая', values: { [status.id]: 'opt-todo', [prio.id]: 2 } })
    const r2 = data.addRecord({ pageId: page.id, text: 'Вторая', values: { [status.id]: 'opt-todo', [prio.id]: 1 } })
    const r3 = data.addRecord({ pageId: page.id, text: 'Третья', values: { [status.id]: 'opt-doing', [prio.id]: 3 } })
    return { data, dbName, page: () => data.pages[page.id]!, view: () => data.pages[page.id]!.views[0]!, status, prio, r1, r2, r3 }
  }

  it('changes only the stage on a sorted board, including after saving and undoing', async () => {
    const { data, dbName, page, view, status, prio, r1, r2, r3 } = await setupBoard()
    const sort = { sort: 'manual', sortProp: prio.id, sortDir: 'asc' } as const
    data.updateView(page().id, view().id, sort)
    const hidden = data.addRecord({ pageId: page().id, text: 'Скрытая', order: 50 })
    const groups: Group[] = [
      { key: 'opt-todo', label: 'Надо', records: [r2, r1] },
      { key: 'opt-doing', label: 'В работе', records: [r3] }
    ]
    await data.flush()
    const db = await Storage.open(dbName)
    const before = await db.load()
    const order = r3.order
    const move = data.placeRecord(page().id, view().id, groups, r3.id, 'opt-todo', null, { propId: status.id })!
    expect(move.manual).toBe(false)
    expect(move.into?.key).toBe('opt-todo')
    async function checkSaved(stage: string) {
      await data.flush()
      const saved = await db.load()
      expect(saved.pages.find(p => p.id === page().id)!.views[0]).toMatchObject(sort)
      expect(saved.records.find(r => r.id === r3.id)).toMatchObject({ order, values: { [status.id]: stage } })
      for (const { id } of [r1, r2, hidden]) {
        expect(saved.records.find(r => r.id === id)).toEqual(before.records.find(r => r.id === id))
      }
    }
    await checkSaved('opt-todo')
    expect(move.undo()).toBe('restored')
    await checkSaved('opt-doing')
    db.close()
  })

  it('keeps recurring times and the built-in sort on a date column command', async () => {
    const { data, page, view, r1, r2 } = await setupBoard()
    data.updateView(page().id, view().id, { groupBy: 'due', sort: 'name', sortDir: 'desc' })
    const due = { date: '2026-12-13', time: '14:30', repeat: { every: 1, unit: 'week' as const } }
    data.updateRecord(r1.id, { due, order: 70 })
    data.updateRecord(r2.id, { due: { date: '2026-12-14' }, order: 20 })
    const groups: Group[] = [
      { key: 'today', label: 'Сегодня', records: [r1] },
      { key: 'tomorrow', label: 'Завтра', records: [r2] }
    ]
    const move = data.placeRecord(page().id, view().id, groups, r1.id, 'tomorrow', null, {
      allowDueMove: true, due: dueForBoardColumn('tomorrow', due, NOW)
    })!
    expect(r1).toMatchObject({ order: 70, due: { ...due, date: '2026-12-14' } })
    expect(r2.order).toBe(20)
    expect(view()).toMatchObject({ sort: 'name', sortDir: 'desc' })
    expect(move.undo()).toBe('restored')
    expect(r1.due).toEqual(due)
  })

  it.each([0, null])('moves to the top of a manual column with explicit propId (index %s) and cleans up none drops', async (index) => {
    const { data, page, view, status, r1, r2, r3 } = await setupBoard()
    const groups = (): Group[] => [
      { key: 'none', label: 'Без статуса', records: [] },
      { key: 'opt-todo', label: 'Надо', records: [data.records[r1.id]!, data.records[r2.id]!] },
      { key: 'opt-doing', label: 'В работе', records: [data.records[r3.id]!] }
    ]
    const move = data.placeRecord(page().id, view().id, groups(), r1.id, 'opt-doing', index, { propId: status.id })!
    expect(move.into?.key).toBe('opt-doing')
    expect(r1.order).toBeLessThan(r3.order)
    expect(data.records[r1.id]!.values[status.id]).toBe('opt-doing')
    move.undo()
    expect(data.records[r1.id]!.values[status.id]).toBe('opt-todo')

    // Dropping into 'none' omits the key cleanly and undoes back
    const toNone = data.placeRecord(page().id, view().id, groups(), r1.id, 'none', index, { propId: status.id })!
    expect(Object.hasOwn(data.records[r1.id]!.values, status.id)).toBe(false)
    toNone.undo()
    expect(data.records[r1.id]!.values[status.id]).toBe('opt-todo')
  })

  it('snapshots and undoes custom sortProp when dragging manually', async () => {
    const { data, page, view, status, prio, r1, r2, r3 } = await setupBoard()
    data.updateView(page().id, view().id, { sort: 'manual', sortProp: prio.id, sortDir: 'asc' })
    const groups: Group[] = [
      { key: 'opt-todo', label: 'Надо', records: [data.records[r2.id]!, data.records[r1.id]!] },
      { key: 'opt-doing', label: 'В работе', records: [data.records[r3.id]!] }
    ]
    const move = data.placeRecord(page().id, view().id, groups, r1.id, 'opt-todo', 0, { propId: status.id })!
    expect(move.manual).toBe(true)
    expect(view().sortProp).toBeUndefined()
    expect(data.records[r1.id]!.order).toBeLessThan(data.records[r2.id]!.order)
    move.undo()
    expect(view().sortProp).toBe(prio.id)
    expect(view().sortDir).toBe('asc')
  })

  it('does not undo a drag back to a sort property that was deleted', async () => {
    const { data, page, view, status, prio, r1, r2 } = await setupBoard()
    data.updateView(page().id, view().id, { sort: 'manual', sortProp: prio.id, sortDir: 'asc' })
    const groups = [{ key: 'opt-todo', label: 'Надо', records: [r2, r1] }]
    const move = data.placeRecord(page().id, view().id, groups, r1.id, 'opt-todo', 0, { propId: status.id })!
    await data.removeProp(page().id, prio.id)
    expect(move.undo()).toBe('partial')
    expect(view().sortProp).toBeUndefined()
    expect(view().sortDir).toBeUndefined()
  })

  it('normalizes equal-order ties in manual mode so dropping between tied cards still reorders', async () => {
    const { data, page, view, status, r1, r2, r3 } = await setupBoard()
    data.updateRecord(r1.id, { order: 10 })
    data.updateRecord(r2.id, { order: 10 })
    data.updateRecord(r3.id, { values: { [status.id]: 'opt-todo' }, order: 10 })
    const groups: Group[] = [
      { key: 'opt-todo', label: 'Надо', records: [data.records[r1.id]!, data.records[r2.id]!, data.records[r3.id]!] }
    ]
    const move = data.placeRecord(page().id, view().id, groups, r3.id, 'opt-todo', 1, { propId: status.id })!
    expect(data.records[r1.id]!.order).toBeLessThan(data.records[r3.id]!.order)
    expect(data.records[r3.id]!.order).toBeLessThan(data.records[r2.id]!.order)
    move.undo()
    expect(data.records[r1.id]!.order).toBe(10)
    expect(data.records[r2.id]!.order).toBe(10)
    expect(data.records[r3.id]!.order).toBe(10)
  })

  it('supports opt-in due-date column moves on Board with full undo while keeping List strict', async () => {
    const { data, page, view, r1, r2 } = await setupBoard()
    data.updateView(page().id, view().id, { groupBy: 'due' })
    data.updateRecord(r1.id, { due: { date: '2026-12-13', time: '09:00' } })
    data.updateRecord(r2.id, { due: { date: '2026-12-14' } })
    const groups: Group[] = [
      { key: 'today', label: 'Сегодня', records: [data.records[r1.id]!] },
      { key: 'tomorrow', label: 'Завтра', records: [data.records[r2.id]!] }
    ]
    // Without allowDueMove (List behavior), still rejected
    expect(data.placeRecord(page().id, view().id, groups, r1.id, 'tomorrow', 0)).toBeNull()
    // With allowDueMove (Board behavior), moves & preserves time + undoes cleanly
    const nextDue = dueForBoardColumn('tomorrow', data.records[r1.id]!.due, NOW)!
    const move = data.placeRecord(page().id, view().id, groups, r1.id, 'tomorrow', 0, { allowDueMove: true, due: nextDue })!
    expect(move.into?.key).toBe('tomorrow')
    expect(data.records[r1.id]!.due).toEqual({ date: '2026-12-14', time: '09:00' })
    move.undo()
    expect(data.records[r1.id]!.due).toEqual({ date: '2026-12-13', time: '09:00' })
  })

  it('retains open edit snapshots in useStockSessions even when parent drops the record from filtered input', async () => {
    const { useStockSessions } = await import('~/composables/useStockSessions')
    const { data, page, view, r1, r2 } = await setupBoard()
    data.updateRecord(r1.id, { due: { date: '2026-12-13' } })
    const sessions = useStockSessions({ page: page(), view: view() })
    sessions.stockOpen(r1.id, true)
    // Simulate a live date change that drops r1 from a parent pre-filtered list (e.g. collecting Calendar)
    data.updateRecord(r1.id, { due: { date: '2026-12-20' } })
    const frozen = sessions.stockRecords([data.records[r2.id]!])
    expect(frozen.map(r => r.id)).toEqual([r2.id, r1.id])
    expect(frozen.find(r => r.id === r1.id)!.due).toEqual({ date: '2026-12-13' })
    expect(sessions.liveRecords(frozen).find(r => r.id === r1.id)!.due).toEqual({ date: '2026-12-20' })
    // Deleting the record drops it immediately even while the session is open
    data.removeRecords([r1.id])
    expect(sessions.stockRecords([data.records[r2.id]!]).map(r => r.id)).toEqual([r2.id])
    sessions.stockOpen(r1.id, false)
  })
})
