import { createPinia, setActivePinia } from 'pinia'
import { computed, effectScope, nextTick, ref } from 'vue'
import { beforeEach, expect, it, vi } from 'vitest'
import { startCellEdit } from '~/components/page/layouts/tableCellEdit'
import { usePageSelection } from '~/composables/usePageSelection'
import { showsInlineDone, visiblePageViews } from '~/domain/migrate'
import { doneChoice } from '~/domain/collect'
import { parseSnapshot, toJSON } from '~/domain/export'
import { materializeSharedPage, packSharedPage, parseSharedPageText } from '~/domain/sharedPage'
import { disableStock, enableStock, undoDisableStock } from '~/domain/stock'
import { applyTemplate, listView } from '~/domain/templates'
import { filterRecords, listGroups } from '~/domain/views'
import { TabSync } from '~/db/sync'
import { useDataStore } from '~/stores/data'
import { useUiStore } from '~/stores/ui'

vi.mock('~/composables/useBackLayer', () => ({ useBackLayer: () => {} }))
beforeEach(() => {
  setActivePinia(createPinia())
})

it('keeps peer changes on untouched blur and verifies the latest cell again on confirmation', () => {
  const data = useDataStore()
  const ui = useUiStore()
  const page = data.createPage({ props: [{ id: 'name', type: 'text', name: 'Имя' }, { id: 'n', type: 'number', name: 'Вес' }] })
  const row = data.addRecord({ pageId: page.id, text: 'Посылка', values: { name: 'Иван', n: 1 } })
  const edit = startCellEdit(row, page.props[0]!)
  const number = startCellEdit(row, page.props[1]!)
  data.updateRecord(row.id, { values: { name: 'Ольга', n: 1 } })
  const written = row.updatedAt
  edit.save(edit.draft)
  expect(row.updatedAt).toBe(written)
  expect(ui.confirming).toBeNull()
  number.save('2,5')
  expect(row.values).toEqual({ name: 'Ольга', n: 2.5 })
  const conflict = startCellEdit(row, page.props[0]!)
  data.updateRecord(row.id, { values: { ...row.values, name: 'Аня' } })
  conflict.save('Юля')
  expect(ui.confirming?.text).toContain('Юля')
  expect(row.values.name).toBe('Аня')
  data.updateRecord(row.id, { values: { ...row.values, name: 'Пётр' } })
  ui.confirming!.run()
  expect(row.values.name).toBe('Пётр')
  expect(ui.confirming?.text).toContain('Пётр')
  ui.confirming!.run()
  expect(row.values).toEqual({ name: 'Юля', n: 2.5 })
})

it('waits for the new layout to publish its own selection scope', async () => {
  const data = useDataStore()
  const page = data.createPage()
  for (const id of ['previous', 'shown']) data.addRecord({ id, pageId: page.id, text: id })
  const view = ref(page.views[0]!)
  const scope = effectScope()
  const off = computed(() => false)
  const selection = scope.run(() => usePageSelection({
    page: () => page, view: () => view.value, layout: computed(() => view.value.layout),
    today: off, collecting: off, hasQuery: off, full: computed(() => true),
    collectedRows: computed(() => [])
  }))!
  selection.layoutVisibleIds.value = ['previous']
  expect(selection.canSelect.value).toBe(true)
  view.value = listView('Другой вид', { layout: 'table' })
  await nextTick()
  expect(selection.canSelect.value).toBe(false)
  selection.startSelect('previous')
  expect(selection.selecting.value).toBe(false)
  selection.layoutVisibleIds.value = ['shown']
  selection.toggleSelectAll()
  expect([...selection.selectedIds.value]).toEqual(['shown'])
  scope.stop()
})

it('undoes stock removal against the saved page before peer notifications arrive', async ({ onTestFinished }) => {
  const delayed = vi.spyOn(TabSync.prototype, 'post').mockImplementation(() => {})
  onTestFinished(() => delayed.mockRestore())
  const tab = async () => {
    const data = useDataStore(createPinia())
    await data.init({ dbName: 'stock-undo-peer' })
    return data
  }
  const data = await tab()
  const page = data.createPage({ title: 'Plans' })
  const enabled = enableStock(page, { amount: 'a', norm: 'n', buy: 'b' })
  data.updatePage(page.id, enabled)
  await data.flush()
  const action = (await data.disablePageStocks(page.id))!
  const peer = await tab()
  peer.updatePage(page.id, { title: 'Revised' })
  peer.setPageHasDone(page.id, false)
  await peer.flush()
  expect(page.hasDone).toBe(true)
  expect(await action.undo()).toBe(true)
  for (const store of [data, await tab()]) {
    expect(store.pages[page.id]).toMatchObject({ title: 'Revised', hasDone: false, stocks: enabled.stocks })
  }
})

it('restores completion per view after copying a multi-view page with its checkboxes off', () => {
  const data = useDataStore()
  const page = data.createPage()
  data.updatePage(page.id, applyTemplate(page, 'projects'))
  const custom = listView('Сделано', { named: true, filter: [{ field: 'done', op: 'is', value: true }] })
  data.updatePage(page.id, { views: [...page.views, custom] })
  const rows = [false, true].map(done => data.addRecord({ pageId: page.id, text: String(done), done }))
  const visible = () => visiblePageViews(page, page.views)
  data.setPageHasDone(page.id, false)
  expect(visible().map(v => filterRecords(rows, v))).toEqual([rows, rows, rows, rows])
  data.updateView(page.id, custom.id, { dues: ['today'] })
  const backup = parseSnapshot(toJSON(data.snapshot())).pages.find(p => p.id === page.id)!
  const shared = parseSharedPageText(JSON.stringify(packSharedPage(page, rows, { metaAt: 1 })))
  for (const copy of [backup, materializeSharedPage(shared.doc, { localPageId: page.id }).page]) {
    data.updatePage(page.id, copy)
    data.setPageHasDone(page.id, true)
    expect(visible().map(doneChoice)).toEqual(['open', 'open', 'all', 'done'])
    expect(showsInlineDone(page, page.views[1]!)).toBe(true)
    expect(page.views.at(-1)?.dues).toEqual(['today'])
    expect(page.views.some(v => v.pausedDone !== undefined)).toBe(false)
  }
})

it('keeps an explicit All and lets the collecting view change its own completion rule', () => {
  const data = useDataStore()
  const page = data.createPage()
  const first = page.views[0]!.id
  data.updateView(page.id, first, { filter: [] })
  data.setPageHasDone(page.id, false)
  data.setPageHasDone(page.id, true)
  expect(doneChoice(page.views[0]!)).toBe('all')
  data.updateView(page.id, first, { filter: [{ field: 'done', op: 'is', value: false }] })
  data.setPageHasDone(page.id, false)
  data.updateView(page.id, first, { from: 'all' })
  expect(doneChoice(page.views[0]!)).toBe('open')
  data.updateView(page.id, first, { filter: [] })
  data.setPageHasDone(page.id, true)
  expect(doneChoice(page.views[0]!)).toBe('all')
})

it('preserves the folded archive and independent filters when undoing stock removal after toggling completion', () => {
  const data = useDataStore()
  const page = data.createPage()
  const custom = listView('Сделано', { named: true })
  const before = enableStock({ ...page, views: [...page.views, custom] }, { amount: 'a', norm: 'n', buy: 'b' })
  const disabled = disableStock(before)
  data.updatePage(page.id, disabled)
  const open = data.addRecord({ pageId: page.id, text: 'Чай', order: 0 })
  const done = data.addRecord({ pageId: page.id, text: 'Кофе', done: true, order: 1 })
  const listed = () => listGroups(page, [open, done], page.views[0]!, Date.now()).flatMap(g => g.records)
  const primary = page.views[0]!
  data.setPageHasDone(page.id, false)
  data.updateProp(page.id, 'a', { name: 'Остаток' })
  data.updateView(page.id, custom.id, { dues: ['today'] })
  const restored = undoDisableStock(page, before, disabled.views)
  expect(restored?.stocks).toEqual(before.stocks)
  data.updatePage(page.id, restored!)
  expect(page.props[0]?.name).toBe('Остаток')
  expect(visiblePageViews(page, page.views).map(v => v.id)).toEqual([primary.id, custom.id])
  expect(listed()).toEqual([open, done])
  data.setPageHasDone(page.id, true)
  expect(visiblePageViews(page, page.views).map(v => v.id)).toEqual([primary.id, custom.id])
  expect(showsInlineDone(page, page.views[0]!)).toBe(true)
  expect(listed()).toEqual([open])
  expect(filterRecords([open, done], page.views[1]!)).toEqual([done])
  expect(page.views[2]?.dues).toEqual(['today'])
  expect(undoDisableStock({ ...disabled, props: [] }, before, disabled.views)).toBeNull()
})
