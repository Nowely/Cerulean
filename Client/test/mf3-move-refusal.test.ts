import { beforeEach, describe, expect, it } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { useDataStore } from '~/stores/data'
import { useJournalStore } from '~/stores/journal'
import { useUiStore } from '~/stores/ui'
import { useRecordActions } from '~/composables/useRecordActions'

describe('move preflight and graceful stock stripping', () => {
  beforeEach(() => setActivePinia(createPinia()))

  function setup() {
    const data = useDataStore()
    const source = data.createPage({ title: 'Исходная', description: 'Например: «уточнить»', props: [
      { id: 'left', name: 'Осталось', type: 'number', normProp: 'norm' }, { id: 'norm', name: 'Норма', type: 'number' }
    ], stocks: [{ amountProp: 'left', normProp: 'norm', buyViewId: 'buy', stockViewId: 'stock' }] })
    const target = data.createPage({ title: 'Другая', props: [
      { id: 'other-left', name: 'Осталось', type: 'number', normProp: 'other-norm' }, { id: 'other-norm', name: 'Норма', type: 'number' }
    ], stocks: [{ amountProp: 'other-left', normProp: 'other-norm', buyViewId: 'buy2', stockViewId: 'stock2' }] })
    const safe = data.addRecord({ pageId: source.id, text: 'Обычная' })
    const root = data.addRecord({ pageId: source.id, text: 'Запас' })
    const child = data.addRecord({ pageId: source.id, parentId: root.id, text: 'Потомок', values: { left: 1, norm: 4 }, stockUnits: { left: 'уп' }, stockBuy: { left: true }, note: 'заметка' })
    const entry = data.addEntry({ id: 'clarification', at: 1, text: 'уточнить', kind: 'ask', pageId: source.id, recordIds: [safe.id, root.id], learned: true, note: 'slow', made: true })
    data.learned = { example: source.id }
    const journal = useJournalStore()
    const ui = useUiStore()
    const state = () => JSON.stringify({ records: data.records, entries: data.entries, pages: data.pages, learned: data.learned })
    return { data, source, target, safe, root, child, entry, journal, ui, state }
  }

  it('chooseForRecord moves stock records gracefully to another stock page without blocking', () => {
    const { target, root, child, journal } = setup()
    const result = journal.chooseForRecord(root.id, { pageId: target.id })
    expect(result?.id).toBe(target.id)
    expect(root.pageId).toBe(target.id)
    expect(child.pageId).toBe(target.id)
    expect(child.values.left).toBeUndefined()
    expect(child.stockUnits).toBeUndefined()
    expect(child.stockBuy).toBeUndefined()
  })

  it.each([{ newPage: 'Новая' }, { newList: 'Новая' }, { template: 'shop' as const }])('creates destination page and moves stock subtree cleanly for $choice', (choice) => {
    const { root, child, journal } = setup()
    const page = journal.chooseForRecord(root.id, choice)
    expect(page).toBeDefined()
    expect(root.pageId).toBe(page!.id)
    expect(child.pageId).toBe(page!.id)
    expect(child.values.left).toBeUndefined()
    expect(child.stockUnits).toBeUndefined()
  })

  it('moves a selected record and its subtree via useRecordActions and undo restores stock metadata verbatim', async () => {
    const { source, target, root, child, ui } = setup()
    useRecordActions().move([root.id])
    await ui.picker!.run({ pageId: target.id })
    expect(root.pageId).toBe(target.id)
    expect(child.pageId).toBe(target.id)
    expect(child.values.left).toBeUndefined()
    expect(ui.notice?.title).toContain('→ Другая')
    ui.notice!.action!.run()
    expect(root.pageId).toBe(source.id)
    expect(child.pageId).toBe(source.id)
    expect(child.values).toEqual({ left: 1, norm: 4 })
    expect(child.stockUnits).toEqual({ left: 'уп' })
    expect(child.stockBuy).toEqual({ left: true })
  })

  it('reports a missing destination without changing the data', () => {
    const { data, root, journal, ui, state } = setup()
    const before = state()
    expect(data.moveRecords([root.id], 'missing')).toEqual({ ok: false, reason: 'missing-target' })
    expect(journal.chooseForRecord(root.id, { pageId: 'missing' })).toBeUndefined()
    expect(ui.notice?.title).toBe('Не удалось переместить: страница не найдена.')
    expect(state()).toBe(before)
  })

  it('keeps a same-page selection unchanged and refuses a stale picker without storage', async () => {
    const { data, source, root, child, ui, state } = setup()
    const actions = useRecordActions()
    const before = state()
    actions.move([child.id, root.id])
    await ui.picker!.run({ pageId: source.id })
    expect(ui.notice).toBeNull()
    expect(state()).toBe(before)

    actions.move([root.id])
    data.updateRecord(child.id, { note: 'Правка' })
    const edited = state()
    await ui.picker!.run({ newPage: 'Новая' })
    expect(ui.notice?.title).toContain('Проверьте выбор')
    expect(state()).toBe(edited)
  })

  it('moves only the explicitly chosen records via useRecordActions and undo restores them', async () => {
    const { data, source, safe, root, child, ui } = setup()
    const target = data.createPage({ title: 'Без запасов' })
    useRecordActions().move([safe.id])
    await ui.picker!.run({ pageId: target.id })
    expect(safe.pageId).toBe(target.id)
    expect(root.pageId).toBe(source.id)
    expect(child.pageId).toBe(source.id)
    expect(ui.notice?.title).toContain('→ Без запасов')
    ui.notice!.action!.run()
    expect(safe.pageId).toBe(source.id)
  })

  it('creates a new plain list after successful preflight and undo removes it', () => {
    const { data, source, journal } = setup()
    const rec = data.addRecord({ pageId: source.id, text: 'обычная' })
    const { result: page, undo } = journal.undoable([rec.id], () => journal.chooseForRecord(rec.id, { newList: 'новая страница' }))
    expect(page).toMatchObject({ title: 'Новая страница', glyph: 'list' })
    expect(rec.pageId).toBe(page!.id)
    undo()
    expect(rec.pageId).toBe(source.id)
    expect(data.pages[page!.id]).toBeUndefined()
  })
})
