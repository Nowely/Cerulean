import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { useRecordActions } from '~/composables/useRecordActions'
import { useFindRows } from '~/composables/useFindRows'
import { parseSnapshot, toJSON } from '~/domain/export'
import { search } from '~/domain/search'
import { matchesQuery } from '~/domain/views'
import { useToggleDone } from '~/composables/useToggleDone'
import { Storage } from '~/db/idb'
import { TabSync } from '~/db/sync'
import { enableStock } from '~/domain/stock'
import { newPage } from '~/domain/factory'
import { useDataStore } from '~/stores/data'
import { useUiStore } from '~/stores/ui'

let n = 0
async function tab(dbName = `bulk-${++n}`) {
  setActivePinia(createPinia())
  const data = useDataStore()
  await data.init({ dbName })
  return { data, dbName, actions: useRecordActions(), ui: useUiStore() }
}

function refusePut(store: 'records' | 'entries' | 'meta', id: string) {
  const put = IDBObjectStore.prototype.put
  vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(function (this: IDBObjectStore, value, key) {
    if (this.name === store && (store === 'meta' ? key : value.id) === id) throw new DOMException('Refused', 'QuotaExceededError')
    return put.call(this, value, key)
  })
}

describe('page selection undo before a peer notification arrives', () => {
  beforeEach(() => {
    vi.spyOn(TabSync.prototype, 'post').mockImplementation(() => {})
  })
  afterEach(() => {
    vi.restoreAllMocks()
  })

  const due = { date: '2099-12-16', time: '10:00', repeat: { every: 1, unit: 'week' as const } }

  it.each(['page', 'record', 'all'])('keeps restored items when confirming %s deletion before a peer notification', async (scope) => {
    const { data, dbName } = await tab()
    const page = data.createPage({ title: 'Список' })
    const root = data.addRecord({ text: 'Чай', pageId: page.id })
    if (scope === 'page') data.removePage(page.id)
    else data.removeRecords([root.id])
    await data.flush()
    const purge = data.preparePurge(scope === 'all' ? 'all' : data.trash[0]!)
    const { data: peer } = await tab(dbName)
    if (scope === 'page') peer.restorePage(page.id)
    else peer.restoreRecords([root.id])
    await peer.flush()
    expect(data.trash).toHaveLength(1)
    expect(await purge()).toBe(false)
    await data.flush()
    const { data: saved } = await tab(dbName)
    expect(saved.records[root.id]).toMatchObject({ deletedAt: null })
    expect(saved.pages[page.id]).toMatchObject({ deletedAt: null })
    expect(saved.side().gone.records[root.id]).toBeUndefined()
    expect(data.trash).toHaveLength(0)
  })

  it.each(['local', 'peer'])('stops emptying trash after another %s deletion', async (source) => {
    const { data, dbName } = await tab()
    const pageId = data.inbox.id
    const a = data.addRecord({ text: 'Чай', pageId })
    const b = data.addRecord({ text: 'Сок', pageId })
    data.removeRecords([a.id])
    const purge = data.preparePurge('all')
    await data.flush()
    const writer = source === 'local' ? data : (await tab(dbName)).data
    writer.removeRecords([b.id])
    await writer.flush()
    expect(await purge()).toBe(false)
    expect(data.trash).toHaveLength(2)
    await data.flush()
    const { data: saved } = await tab(dbName)
    expect(saved.trash).toHaveLength(2)
  })

  it('keeps the parent of an unannounced child out of permanent deletion', async () => {
    const { data, dbName } = await tab()
    const pageId = data.inbox.id
    const root = data.addRecord({ text: 'Чай', pageId })
    await data.flush()
    const { data: peer } = await tab(dbName)
    const child = peer.addRecord({ text: 'Чёрный', pageId, parentId: root.id })
    await peer.flush()
    data.removeRecords([root.id])
    await data.flush()
    const purge = data.preparePurge(data.trash[0]!)
    expect(await purge()).toBe(false)
    await data.flush()
    const { data: saved } = await tab(dbName)
    expect(saved.records[root.id]?.deletedAt).toBeTruthy()
    expect(saved.records[child.id]).toMatchObject({ parentId: root.id, deletedAt: null })
    expect(data.records[child.id]?.text).toBe('Чёрный')
  })

  it('purges only the confirmed branch and preserves a peer tombstone', async () => {
    const { data, dbName } = await tab()
    const pageId = data.inbox.id
    const root = data.addRecord({ text: 'Чай', pageId })
    const child = data.addRecord({ text: 'Чёрный', pageId, parentId: root.id })
    const other = data.addRecord({ text: 'Сок', pageId })
    data.removeRecords([root.id])
    await data.flush()
    const purge = data.preparePurge(data.trash[0]!)
    const { data: peer } = await tab(dbName)
    peer.purgeRecords([other.id])
    await peer.flush()
    expect(await purge()).toBe(true)
    const { data: saved } = await tab(dbName)
    for (const id of [root.id, child.id, other.id]) {
      expect(saved.records[id]).toBeUndefined()
      expect(saved.side().gone.records[id]).toBeTruthy()
    }
    expect(data.trash).toEqual([])
  })

  it('rolls back both the page and its contents if the browser refuses the final tombstone write', async () => {
    const { data, dbName } = await tab()
    const page = data.createPage({ title: 'Список' })
    const rec = data.addRecord({ text: 'Чай', pageId: page.id })
    data.removePage(page.id)
    await data.flush()
    const purge = data.preparePurge(data.trash[0]!)
    refusePut('meta', 'gone')
    await expect(purge()).rejects.toThrow('Refused')
    const { data: saved } = await tab(dbName)
    for (const store of [data, saved]) {
      expect(store.pages[page.id]?.deletedAt).toBeTruthy()
      expect(store.records[rec.id]?.text).toBe('Чай')
      expect(store.side().gone.records[rec.id]).toBeUndefined()
    }
  })

  it('undoes clearing only matching rows and keeps a peer edit on a completed task', async () => {
    const { data, dbName } = await tab()
    const pageId = data.inbox.id
    const a = data.addRecord({ text: 'Чай', pageId, done: true })
    const b = data.addRecord({ text: 'Сок', pageId, done: true })
    const { undo } = data.clearDoneIds([a.id, b.id])
    await data.flush()
    const { data: peer } = await tab(dbName)
    peer.purgeRecords([a.id])
    peer.updateRecord(b.id, { note: 'С мякотью' })
    await peer.flush()
    expect(await undo()).toBe(false)
    await data.flush()
    const { data: saved } = await tab(dbName)
    expect(saved.records[a.id]).toBeUndefined()
    expect(saved.records[b.id]).toMatchObject({ note: 'С мякотью', deletedAt: null })
  })

  it.each(['notice', 'second tap'])('preserves a later deadline when undoing one recurring tick via %s', async (action) => {
    const { data, dbName, ui } = await tab()
    const rec = data.addRecord({ text: 'Чай', pageId: data.inbox.id, due })
    const toggle = useToggleDone()
    toggle(rec)
    expect(rec.due?.date).not.toBe(due.date)
    await data.flush()
    const { data: peer } = await tab(dbName)
    const later = { ...due, date: '2100-01-02' }
    peer.updateRecord(rec.id, { due: later })
    await peer.flush()
    if (action === 'notice') ui.notice!.action!.run()
    else toggle(rec)
    await data.flush()
    const { data: saved } = await tab(dbName)
    expect(saved.records[rec.id]?.due).toEqual(later)
  })

  it.each([true, false])('unticks a recurring task and clears only its own notice (new notice: %s)', async (other) => {
    const { data, ui } = await tab()
    const rec = data.addRecord({ text: 'Чай', pageId: data.inbox.id, due })
    useToggleDone()(rec)
    expect(ui.notice?.title).toContain('Перенесено')
    if (other) ui.notice = { id: -1, title: 'Другая запись', duration: 3000 }
    useToggleDone()(rec)
    await data.flush()
    expect(rec.due).toEqual(due)
    expect(data.leaving).toEqual({})
    expect(ui.notice?.title).toBe(other ? 'Другая запись' : undefined)
  })

  it('can retry a refused second tap twice without creating another recurrence or undo action', async () => {
    const { data, ui } = await tab()
    const rec = data.addRecord({ text: 'Чай', pageId: data.inbox.id, due })
    const toggle = useToggleDone()
    toggle(rec)
    await data.flush()
    const advanced = rec.due?.date
    const batch = vi.spyOn(Storage.prototype, 'batch')
    batch.mockRejectedValueOnce(new Error('Refused')).mockRejectedValueOnce(new Error('Refused'))
    toggle(rec)
    for (let i = 0; i < 2; i++) {
      await vi.waitFor(() => expect(ui.notice?.action?.label).toBe('Повторить'))
      expect(rec.due?.date).toBe(advanced)
      ui.notice!.action!.run()
    }
    await data.flush()
    expect(rec.due).toEqual(due)
    expect(ui.notice).toBeNull()
  })

  it('counts hidden descendants once and leaves existing trash out of the deletion and its undo', async () => {
    const { data, actions, ui } = await tab()
    const pageId = data.inbox.id
    const root = data.addRecord({ text: 'Чай', pageId })
    const child = data.addRecord({ text: 'Чёрный', pageId, parentId: root.id })
    const leaf = data.addRecord({ text: 'Ассам', pageId, parentId: child.id })
    const old = data.addRecord({ text: 'Зелёный', pageId, parentId: root.id, deletedAt: 12 })
    actions.remove([child.id, root.id, old.id])
    expect(ui.notice?.title).toBe('3 записи в корзине')
    expect(leaf.deletedAt).toBeTruthy()
    ui.notice!.action!.run()
    await data.flush()
    expect([root.deletedAt, child.deletedAt, leaf.deletedAt, old.deletedAt]).toEqual([null, null, null, 12])
  })

  it('returns edits and clears to the original fields after a reload and keeps both searches in sync', async () => {
    const { data, dbName } = await tab()
    const page = (id: string, section: string) => data.createPage({
      title: 'Расходы', sectionId: data.createSection(section).id,
      props: [{ id, name: 'Сумма', type: 'number', unit: '₽' }]
    })
    const home = page('a', 'Дом')
    const work = page('b', 'Работа')
    const rec = data.addRecord({ text: 'Обед', pageId: home.id, values: { a: 300 } })
    const child = data.addRecord({ text: 'Кофе', pageId: home.id, parentId: rec.id, values: { a: 100 } })
    expect(data.pageLabel(home)).toBe('Дом / Расходы')
    await data.prepareMove([rec.id]).run({ page: work, create: false })
    expect(useFindRows().recLine(rec)).toBe('Работа / Расходы')
    data.updatePage(work.id, { props: [{ ...work.props[0]!, name: 'Итого' }] })
    data.updateRecord(rec.id, { values: { ...rec.values, b: 400 } })
    data.updateRecord(child.id, { values: { a: 100 } })
    await data.flush()

    const reopened = await tab(dbName)
    const move = await reopened.data.prepareMove([rec.id]).run({ page: home, create: false })
    if (typeof move === 'string') throw new Error(move)
    expect(move.conflicts.size).toBe(0)
    const { data: saved } = await tab(dbName)
    const current = saved.records[rec.id]!
    expect(saved.records[child.id]!.values).toEqual({})
    expect(current.values.a).toBe(400)
    for (const q of ['300', '400']) {
      expect(matchesQuery(current, q, home)).toBe(q === '400')
      expect(search(q, [home, work], [current], { titlesOnly: false, sectionId: null })).toHaveLength(q === '400' ? 1 : 0)
    }
    expect(await move.undo()).toBe(true)
    expect(reopened.data.records[rec.id]).toMatchObject({ pageId: work.id, values: { a: 300, b: 400 } })
    saved.removePage(work.id)
    expect(saved.pageLabel(saved.pages[home.id])).toBe('Расходы')
  })

  it('does not overwrite an unmappable choice on a second return, even after undo', async () => {
    const { data, dbName } = await tab()
    const first = data.createPage({ title: 'A', props: [
      { id: 'a', name: 'Status', type: 'select', options: [{ id: 'a1', name: 'Plan' }] }
    ] })
    const other = data.createPage({ title: 'B', props: [
      { id: 'b', name: 'Status', type: 'select', options: [{ id: 'b1', name: 'Plan' }, { id: 'b2', name: 'Done' }] }
    ] })
    const row = data.addRecord({ text: 'Task', pageId: first.id, values: { a: 'a1' } })
    await data.prepareMove([row.id]).run({ page: other, create: false })
    expect(row.values.b).toBe('b1')
    data.updateRecord(row.id, { values: { ...row.values, b: 'b2' } })
    const back = await data.prepareMove([row.id]).run({ page: first, create: false })
    if (typeof back === 'string') throw new Error(back)
    expect(back.conflicts.has('Status')).toBe(true)
    expect(row.valueOrigins).toBeUndefined()
    expect(await back.undo()).toBe(true)
    expect(row.valueOrigins).toEqual({ b: 'a' })
    for (const page of [first, other]) {
      const moved = await data.prepareMove([row.id]).run({ page, create: false })
      expect(moved).toMatchObject({ conflicts: new Set(['Status']) })
    }
    const reopened = (await tab(dbName)).data
    expect(reopened.records[row.id]).toMatchObject({ pageId: other.id, values: { a: 'a1', b: 'b2' } })
  })

  it('carries linked edits and clears through a page without the field and a remapped JSON copy', async () => {
    const { data } = await tab()
    const amount = (id: string) => ({ id, type: 'number' as const, name: 'Cost', unit: '₽' })
    const a = data.createPage({ title: 'Home', props: [amount('a')] })
    const b = data.createPage({ title: 'Office', props: [amount('b')] })
    const empty = data.createPage({ title: 'Notes' })
    const row = data.addRecord({ text: 'Meal', pageId: a.id, values: { a: 300 } })
    const child = data.addRecord({ text: 'Coffee', pageId: a.id, parentId: row.id, values: { a: 100 } })
    await data.prepareMove([row.id]).run({ page: b, create: false })
    data.updateRecord(row.id, { values: { ...row.values, b: 400 } })
    data.updateRecord(child.id, { values: { a: 100 } })
    await data.prepareMove([row.id]).run({ page: empty, create: false })
    const copy = parseSnapshot(toJSON(data.snapshot()))
    const { data: target, dbName } = await tab()
    const home = target.createPage({ title: 'Home', props: [amount('x')] })
    const work = target.createPage({ title: 'Office', props: [amount('y')] })
    target.createPage({ title: 'Notes' })
    await target.addSnapshot(copy)
    const again = (await tab(dbName)).data
    await again.prepareMove([row.id]).run({ page: home, create: false })
    expect(again.records[row.id]!.values).toEqual({ x: 400, y: 400 })
    expect(again.records[child.id]!.values).toEqual({})
    again.updateRecord(row.id, { values: { x: 500, y: 400 } })
    await again.prepareMove([row.id]).run({ page: work, create: false })
    expect((await tab(dbName)).data.records[row.id]!.values.y).toBe(500)
  })

  it('keeps independent values and incompatible units separate, with a visible move warning and undo', async () => {
    const { data, actions, ui } = await tab()
    const source = data.createPage({ title: 'А', props: [
      { id: 'a', type: 'number', name: 'Сумма', unit: '₽' },
      { id: 'g', type: 'number', name: 'Вес', unit: 'г' }
    ] })
    const target = data.createPage({ title: 'Б', props: [
      { id: 'b', type: 'number', name: 'Сумма', unit: '₽' },
      { id: 'kg', type: 'number', name: 'Вес', unit: 'кг' }
    ] })
    const values = { a: 300, b: 400, g: 100 }
    const rec = data.addRecord({ pageId: source.id, text: 'Кофе', values: { ...values } })
    actions.move([rec.id])
    await ui.picker!.run({ pageId: target.id })
    expect(ui.notice?.title).toContain('значения новой страницы')
    expect(rec).toMatchObject({ pageId: target.id, values })
    expect(rec.values.kg).toBeUndefined()
    ui.notice!.action!.run()
    await data.flush()
    expect(rec).toMatchObject({ pageId: source.id, values })
  })

  it('includes trashed descendants in a move without restoring them', async () => {
    const { data, actions, ui } = await tab()
    const pageId = data.inbox.id
    const root = data.addRecord({ text: 'Чай', pageId })
    const old = data.addRecord({ text: 'Зелёный', pageId, parentId: root.id, deletedAt: 12 })
    actions.move([root.id])
    expect(ui.picker?.subtitle).toBe('2 записи, из них 1 в корзине')
    await ui.picker!.run({ newPage: 'Покупки' })
    expect(ui.notice?.title).toBe('2 записи → Покупки')
    expect(old).toMatchObject({ pageId: root.pageId, deletedAt: 12 })
    ui.notice!.action!.run()
    await data.flush()
    expect(old).toMatchObject({ pageId, deletedAt: 12 })
  })

  it('shows the full selection in the picker and counts only branches that change page in the notice', async () => {
    const { data, actions, ui } = await tab()
    const pageId = data.inbox.id
    const dest = data.createPage({ title: 'Покупки' })
    const here = data.addRecord({ text: 'Сок', pageId: dest.id })
    const root = data.addRecord({ text: 'Чай', pageId })
    const child = data.addRecord({ text: 'Чёрный', pageId, parentId: root.id })
    const leaf = data.addRecord({ text: 'Ассам', pageId, parentId: child.id })
    actions.move([here.id, root.id, child.id])
    expect(ui.picker?.subtitle).toBe('4 записи')
    const before = here.updatedAt
    await ui.picker!.run({ pageId: dest.id })
    expect(ui.notice?.title).toBe('3 записи → Покупки')
    expect(leaf.pageId).toBe(dest.id)
    expect(here.updatedAt).toBe(before)
    expect(root.order).toBeLessThan(here.order)
    expect(child.parentId).toBe(root.id)
    ui.notice!.action!.run()
    await data.flush()
    expect([here.pageId, root.pageId, child.pageId, leaf.pageId]).toEqual([dest.id, pageId, pageId, pageId])
  })

  it('refuses the whole selection if even a trashed child changes while choosing', async () => {
    const { data, actions, ui } = await tab()
    const pageId = data.inbox.id
    const root = data.addRecord({ text: 'Чай', pageId })
    const child = data.addRecord({ text: 'Чёрный', pageId, parentId: root.id, deletedAt: Date.now() })
    const other = data.addRecord({ text: 'Хлеб', pageId })
    const onMoved = vi.fn()
    actions.move([root.id, other.id], { onMoved })
    data.updateRecord(child.id, { parentId: other.id })
    await ui.picker!.run({ newPage: 'Новая' })
    expect(onMoved).not.toHaveBeenCalled()
    expect(ui.notice?.title).toBe('Записи изменились. Проверьте выбор')
    expect(ui.notice?.action).toBeUndefined()
    expect([root.pageId, child.pageId, other.pageId]).toEqual([pageId, pageId, pageId])
    expect(data.livePages.some(p => p.title === 'Новая')).toBe(false)
  })

  it.each(['add', 'swap', 'purge'])('detects an unannounced %s and refreshes the branch for another attempt', async (change) => {
    const { data, actions, ui, dbName } = await tab()
    const pageId = data.inbox.id
    const root = data.addRecord({ text: 'Чай', pageId })
    const child = data.addRecord({ text: 'Чёрный', pageId, parentId: root.id })
    actions.move([root.id])
    await data.flush()
    const { data: peer } = await tab(dbName)
    if (change === 'purge') peer.purgeRecords([root.id])
    else {
      if (change === 'swap') peer.purgeRecords([child.id])
      peer.addRecord({ text: 'Зелёный', pageId, parentId: root.id })
    }
    await peer.flush()
    await ui.picker!.run({ newPage: 'Новая' })
    expect(ui.notice?.title).toContain('Проверьте выбор')
    expect(ui.notice?.action).toBeUndefined()
    const { data: saved } = await tab(dbName)
    for (const store of [data, saved]) {
      expect(store.livePages.some(p => p.title === 'Новая')).toBe(false)
      expect(store.records).toEqual(peer.records)
      expect(store.learned).toEqual(peer.learned)
    }
    if (change === 'add') {
      actions.move([root.id])
      expect(ui.picker?.subtitle).toBe('3 записи')
      await ui.picker!.run({ newPage: 'Новая' })
      expect(ui.notice?.title).toBe('3 записи → Новая')
    }
  })

  it('preserves a delayed peer edit on a held card even with the same stamp', async () => {
    const { data, actions, ui, dbName } = await tab()
    const pageId = data.inbox.id
    const root = data.addRecord({ text: 'Чай', pageId })
    const dest = data.createPage({ title: 'Другая' })
    await data.flush()
    data.hold(root.id)
    actions.move([root.id])
    const db = await Storage.open(dbName)
    const edited = { ...root, text: 'Чёрный чай' }
    await db.putMany('records', [edited])
    await ui.picker!.run({ pageId: dest.id })
    expect(ui.notice?.title).toBe('Запись изменилась. Проверьте выбор')
    expect(data.waiting[root.id]).toEqual(edited)
    expect(root).toMatchObject({ pageId, text: 'Чай' })
    expect(await db.getMany('records', [root.id])).toEqual([edited])
    db.close()
  })

  it('refuses a move after full replacement even when all selected rows still match', async () => {
    const { data, actions, ui, dbName } = await tab()
    const root = data.addRecord({ text: 'Чай', pageId: data.inbox.id })
    actions.move([root.id])
    await data.flush()
    const { data: peer } = await tab(dbName)
    await peer.importSnapshot({ ...peer.snapshot(), app: 'cerulean', version: 1, exportedAt: Date.now() })
    await ui.picker!.run({ newPage: 'Новая' })
    expect(ui.notice?.title).toBe('Данные изменились. Обновите страницу')
    expect((await tab(dbName)).data.records[root.id]).toEqual(root)
  })

  it.each(['delete', 'schema', 'rename'])('refuses an unavailable or incompatible destination after a peer %s', async (change) => {
    const { data, actions, ui, dbName } = await tab()
    const root = data.addRecord({ text: 'Чай', pageId: data.inbox.id })
    const dest = data.createPage({ title: 'Другая' })
    actions.move([root.id])
    await data.flush()
    const { data: peer } = await tab(dbName)
    if (change === 'delete') peer.removePage(dest.id)
    else if (change === 'rename') peer.updatePage(dest.id, { title: 'Другое назначение' })
    else peer.addProp(dest.id, { name: 'Штук', type: 'number' })
    await peer.flush()
    await ui.picker!.run({ pageId: dest.id })
    expect(ui.notice?.title).toBe(change === 'delete' ? 'Не удалось переместить: страница не найдена.' : 'Страница изменилась. Выберите её заново')
    expect(data.pages[dest.id]).toEqual(peer.pages[dest.id])
    expect(root.pageId).toBe(data.inbox.id)
    expect((await tab(dbName)).data.records[root.id]).toEqual(root)
  })

  it.each(['quick', 'triage'])('refuses a delayed purge during Inbox %s without saving any part', async (mode) => {
    const { data, actions, ui, dbName } = await tab()
    const pageId = data.inbox.id
    const one = data.addRecord({ text: 'Чай', pageId })
    const two = data.addRecord({ text: 'Хлеб', pageId })
    const target = data.createPage({ title: 'Кухня' })
    const quick = actions.prepareInboxMove(two.id)
    const triage = actions.prepareTriage([one.id, two.id])
    await data.flush()
    const { data: peer } = await tab(dbName)
    peer.purgeRecords([two.id])
    await peer.flush()
    if (mode === 'quick') await quick({ newList: 'Новая' })
    else await triage(new Map([[one.id, target.id], [two.id, target.id]]))
    expect(ui.notice?.title).toContain('Проверьте выбор')
    expect(ui.notice?.action).toBeUndefined()
    for (const store of [data, (await tab(dbName)).data]) {
      expect(store.records[one.id]?.pageId).toBe(pageId)
      expect(store.records[two.id]).toBeUndefined()
      expect(store.livePages.some(p => p.title === 'Новая')).toBe(false)
      expect(store.learned).toEqual({})
    }
  })

  it.each(['child', 'swap', 'destination', 'quota'])('keeps the entire triage batch on a %s conflict', async (change) => {
    const { data, actions, ui, dbName } = await tab()
    const pageId = data.inbox.id
    const one = data.addRecord({ text: 'Чай', pageId })
    const two = data.addRecord({ text: 'Хлеб', pageId })
    const old = data.addRecord({ text: 'Ржаной', pageId, parentId: two.id, deletedAt: Date.now() })
    const a = data.createPage({ title: 'А' })
    const b = data.createPage({ title: 'Б' })
    const triage = actions.prepareTriage([one.id, two.id])
    await data.flush()
    const { data: peer } = await tab(dbName)
    if (change === 'child') data.addRecord({ text: 'Зерновой', pageId, parentId: two.id })
    if (change === 'swap') {
      peer.purgeRecords([old.id])
      peer.addRecord({ text: 'Зерновой', pageId, parentId: two.id })
    }
    if (change === 'destination') peer.removePage(b.id)
    await peer.flush()
    if (change === 'quota') refusePut('records', two.id)
    await triage(new Map([[one.id, a.id], [two.id, b.id]]))
    expect(ui.notice?.title).toMatch(/Проверьте выбор|Не удалось переместить/)
    expect(ui.notice?.action).toBeUndefined()
    if (change === 'quota') expect(data.writeFailed?.reason).toBe('quota')
    for (const store of [data, (await tab(dbName)).data]) {
      expect(store.records[one.id]?.pageId).toBe(pageId)
      expect(store.records[two.id]?.pageId).toBe(pageId)
      expect(store.learned).toEqual({})
    }
  })

  it('triages only checked branches in preview order, learns without a model and offers one guarded undo', async () => {
    const { data, actions, ui, dbName } = await tab()
    const pageId = data.inbox.id
    const one = data.addRecord({ text: 'Чай на дачу', pageId })
    const two = data.addRecord({ text: 'Чай домой', pageId })
    const three = data.addRecord({ text: 'Чай в офис', pageId })
    const old = data.addRecord({ text: 'Зелёный', pageId, parentId: one.id, deletedAt: Date.now() })
    const trashed = old.deletedAt
    const skip = data.addRecord({ text: 'Хлеб', pageId })
    const a = data.createPage({ title: 'А' })
    const b = data.createPage({ title: 'Б' })
    const triage = actions.prepareTriage([one.id, two.id, three.id, skip.id])
    await data.flush()
    const { data: peer } = await tab(dbName)
    peer.purgeRecords([skip.id])
    const anchor = peer.addRecord({ text: 'Вода', pageId: a.id, order: -10 })
    await peer.flush()
    await triage(new Map([[one.id, a.id], [two.id, b.id], [three.id, a.id]]))
    expect(ui.notice).toMatchObject({ title: 'Разобрано: 3 записи', duration: 8000, action: { label: 'Отменить' } })
    const { data: moved } = await tab(dbName)
    expect(moved.records[skip.id]).toBeUndefined()
    expect(moved.learned).toMatchObject({ чай: a.id, домой: b.id })
    expect(one.order).toBeLessThan(anchor.order)
    expect(three.order).toBeLessThan(one.order)
    expect([one.pageId, two.pageId, three.pageId, old.pageId]).toEqual([a.id, b.id, a.id, a.id])
    moved.addRecord({ text: 'Новый', pageId: b.id, parentId: two.id })
    await moved.flush()
    ui.notice!.action!.run()
    await data.flush()
    expect([one.pageId, two.pageId, three.pageId, old.pageId]).toEqual([pageId, b.id, pageId, pageId])
    expect(old.deletedAt).toBe(trashed)
  })

  it.each(['entry', 'sibling', 'newer'])('guards the original Inbox clarification and every sibling against a delayed %s change', async (change) => {
    const { data, actions, ui, dbName } = await tab()
    const pageId = data.inbox.id
    const one = data.addRecord({ text: 'Чай', pageId })
    const two = data.addRecord({ text: 'Сок', pageId })
    const entry = data.addEntry({ kind: 'ask', recordIds: [one.id, two.id], text: 'Напитки', at: 1, id: 'z' })
    const quick = actions.prepareInboxMove(one.id)
    await data.flush()
    const { data: peer } = await tab(dbName)
    if (change === 'entry') peer.updateEntry(entry.id, { recordIds: [one.id] })
    if (change === 'sibling') peer.updateRecord(two.id, { note: 'Правка' })
    if (change === 'newer') peer.addEntry({ ...entry, at: 2, id: 'a', kind: 'offline' })
    await peer.flush()
    await quick({ newList: 'Новая' })
    expect(ui.notice?.title).toContain('Проверьте выбор')
    const { data: saved } = await tab(dbName)
    expect(saved.records[one.id]?.pageId).toBe(pageId)
    expect(saved.records[two.id]).toEqual(peer.records[two.id])
    expect(saved.entries).toEqual(peer.entries)
    expect(saved.livePages.some(p => p.title === 'Новая')).toBe(false)
    expect(saved.learned).toEqual({})
  })

  it.each(['root', 'nested'])('keeps a peer-moved %s visible after refusing the stale Inbox choice', async (placement) => {
    const { data, actions, ui, dbName } = await tab()
    const rec = data.addRecord({ text: 'Рюкзак', pageId: data.inbox.id })
    const dest = data.createPage({ title: 'Чемодан' })
    const quick = actions.prepareInboxMove(rec.id)
    await data.flush()
    const { data: peer, actions: other } = await tab(dbName)
    const { page } = (await other.prepareInboxMove(rec.id)({ newList: 'Путешествие' }))!
    const unrelated = peer.addRecord({ text: 'Билет', pageId: page.id })
    if (placement === 'nested') {
      const root = peer.addRecord({ text: 'Вещи', pageId: page.id })
      const parent = peer.addRecord({ text: 'Сумки', pageId: page.id, parentId: root.id })
      expect(peer.placeSubtree(rec.id, parent.id, 0)).not.toBeNull()
    }
    await peer.flush()
    await quick({ pageId: dest.id })
    expect(ui.notice?.title).toContain('Проверьте выбор')
    expect(ui.notice?.action).toBeUndefined()
    expect(data.pages[rec.pageId]).toEqual(page)
    expect(data.liveRecords).toContain(rec)
    expect(data.records[unrelated.id]).toBeUndefined()
    if (placement === 'nested') {
      const [root] = data.recordsOf(page.id)
      expect(root?.text).toBe('Вещи')
      const [parent] = data.subitemsOf(root!.id)
      expect(parent?.text).toBe('Сумки')
      expect(data.subitemsOf(parent!.id)).toContain(rec)
    } else expect(data.recordsOf(page.id)).toContain(rec)
  })

  it('refreshes an existing page when a delayed rename matches the new Inbox list', async () => {
    const { data, actions, ui, dbName } = await tab()
    const rec = data.addRecord({ text: 'Рюкзак', pageId: data.inbox.id })
    const dest = data.createPage({ title: 'Чемодан' })
    const quick = actions.prepareInboxMove(rec.id)
    await data.flush()
    const { data: peer } = await tab(dbName)
    peer.updatePage(dest.id, { title: 'Путешествие' })
    await peer.flush()
    await quick({ newList: 'путешествие' })
    expect(ui.notice?.title).toContain('Путешествие')
    expect(rec.pageId).toBe(dest.id)
    expect(data.pages[rec.pageId]).toEqual(peer.pages[dest.id])
    expect(data.livePages.filter(p => p.title === 'Путешествие')).toHaveLength(1)
  })

  it('reuses a newly saved list, routes the latest legacy group and leaves a later journal edit on undo', async () => {
    const { data, actions, ui, dbName } = await tab()
    const pageId = data.inbox.id
    const one = data.addRecord({ text: 'Чай', pageId })
    const two = data.addRecord({ text: 'Сок', pageId })
    const older = data.addEntry({ kind: 'ask', recordIds: [one.id], text: 'Чай', at: 1, id: 'z' })
    const entry = data.addEntry({ kind: 'offline', recordIds: [two.id, one.id], text: 'Напитки', at: 2, id: 'a', pageId, made: true })
    const quick = actions.prepareInboxMove(one.id)
    await data.flush()
    const { data: peer } = await tab(dbName)
    const dest = peer.createPage({ title: 'НАПИТКИ' })
    await peer.flush()
    await quick({ newList: 'напитки' })
    expect(ui.notice?.title).toContain('Перемещено')
    expect(older.kind).toBe('ask')
    expect(entry).toMatchObject({ kind: 'routed', pageId: dest.id, moved: true, made: false })
    expect([one.pageId, two.pageId]).toEqual([dest.id, dest.id])
    expect(data.pages[dest.id]).toEqual(dest)
    const { data: moved } = await tab(dbName)
    expect(moved.livePages.filter(p => p.title.toLowerCase() === 'напитки')).toHaveLength(1)
    moved.updateEntry(entry.id, { note: 'key' })
    await moved.flush()
    ui.notice!.action!.run()
    await data.flush()
    const { data: saved } = await tab(dbName)
    expect(saved.entries.find(e => e.id === entry.id)?.note).toBe('key')
    expect(entry.note).toBe('key')
    expect(saved.pages[dest.id]).toEqual(dest)
    expect([one.pageId, two.pageId]).toEqual([pageId, pageId])
  })

  it.each(['empty', 'changed', 'used', 'refused'])('cleans up only an unused legacy page with the confirmed route (%s)', async (mode) => {
    const { data, actions, dbName, ui } = await tab()
    const made = data.createPage({ title: 'Временная' })
    const rec = data.addRecord({ text: 'Чай', pageId: data.inbox.id })
    const entry = data.addEntry({ kind: 'ask', recordIds: [rec.id], text: 'Чай', at: 1, id: 'old', pageId: made.id, made: true })
    const quick = actions.prepareInboxMove(rec.id)
    await data.flush()
    const { data: peer } = await tab(dbName)
    if (mode === 'used') peer.addRecord({ text: 'Запись', pageId: made.id })
    if (mode === 'changed') peer.updatePage(made.id, { title: 'Личная' })
    await peer.flush()
    if (mode === 'refused') refusePut('entries', entry.id)
    await quick({ newList: 'Напитки' })
    const { data: saved } = await tab(dbName)
    if (mode === 'empty') {
      expect(saved.pages[made.id]).toBeUndefined()
      expect(saved.side().gone.pages[made.id]).toBeTruthy()
    } else expect(saved.pages[made.id]).toEqual(peer.pages[made.id])
    if (mode === 'refused') {
      expect(ui.notice?.action).toBeUndefined()
      expect(saved.records[rec.id]?.pageId).toBe(data.inbox.id)
      expect(saved.entries.find(e => e.id === entry.id)?.kind).toBe('ask')
      expect(saved.livePages.some(p => p.title === 'Напитки')).toBe(false)
      expect(saved.learned).toEqual({})
    } else {
      expect(entry.kind).toBe('routed')
      expect(saved.records[rec.id]?.pageId).toBe(entry.pageId)
    }
  })

  it('does not publish a new page or learn words if the record write fails', async () => {
    const { data, actions, ui, dbName } = await tab()
    const root = data.addRecord({ text: 'Чай', pageId: data.inbox.id })
    await data.flush()
    actions.move([root.id])
    refusePut('records', root.id)
    await ui.picker!.run({ newPage: 'Новая' })
    expect(ui.notice?.title).toContain('Не удалось переместить')
    expect(ui.notice?.action).toBeUndefined()
    expect(data.writeFailed?.reason).toBe('quota')
    for (const store of [data, (await tab(dbName)).data]) {
      expect(store.records[root.id]?.pageId).toBe(store.inbox.id)
      expect(store.livePages.some(p => p.title === 'Новая')).toBe(false)
      expect(store.learned).toEqual({})
    }
  })

  it('aborts the move if a local edit queues behind the pending write', async () => {
    const { data, actions, ui, dbName } = await tab()
    const root = data.addRecord({ text: 'Чай', pageId: data.inbox.id })
    await data.flush()
    actions.move([root.id])
    const put = IDBObjectStore.prototype.put
    vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementationOnce(function (this: IDBObjectStore, value, key) {
      const request = put.call(this, value, key)
      request.onsuccess = () => data.updateRecord(root.id, { text: 'Зелёный чай' })
      return request
    })
    await ui.picker!.run({ newPage: 'Новая' })
    await data.flush()
    expect(ui.notice?.action).toBeUndefined()
    for (const store of [data, (await tab(dbName)).data]) {
      expect(store.records[root.id]).toMatchObject({ pageId: data.inbox.id, text: 'Зелёный чай' })
      expect(store.livePages.some(p => p.title === 'Новая')).toBe(false)
    }
  })

  it('uses the latest target order and learned words despite unrelated edits', async () => {
    const { data, actions, ui, dbName } = await tab()
    const root = data.addRecord({ text: 'Чай', pageId: data.inbox.id })
    const dest = data.createPage({ title: 'Другая' })
    actions.move([root.id])
    await data.flush()
    const { data: peer } = await tab(dbName)
    const old = peer.addRecord({ text: 'Яблоки', pageId: dest.id, order: -10 })
    peer.teach(old.text, dest.id)
    await peer.flush()
    await ui.picker!.run({ pageId: dest.id })
    expect(root.order).toBeLessThan(old.order)
    expect(root.pageId).toBe(dest.id)
    expect(data.learned).toMatchObject(peer.learned)
    expect(Object.keys(data.learned).length).toBeGreaterThan(Object.keys(peer.learned).length)
    expect((await tab(dbName)).data.learned).toEqual(data.learned)
  })

  it('undoes a repeat and an ordinary tick independently, preserving the later amount and a newer repeat rule', async () => {
    const { data, dbName } = await tab()
    const pageId = data.inbox.id
    const a = data.addRecord({ text: 'Чай', pageId, due, values: { amount: 1 } })
    const b = data.addRecord({ text: 'Сок', pageId, due })
    const c = data.addRecord({ text: 'Хлеб', pageId })
    const { undo } = data.bulkToggleDone([a, b, c], true)
    expect(a.due?.date).toBe('2099-12-23')
    expect(c.done).toBe(true)
    await data.flush()
    const { data: peer } = await tab(dbName)
    const newer = { ...b.due!, repeat: { ...due.repeat, every: 2 } }
    peer.updateRecord(a.id, { values: { amount: 77 } })
    peer.updateRecord(b.id, { due: newer })
    peer.updateRecord(c.id, { due })
    await peer.flush()
    expect(await undo()).toBe(false)
    expect(b.due).toEqual(newer)
    const { data: saved } = await tab(dbName)
    expect(saved.records[a.id]).toMatchObject({ due, values: { amount: 77 } })
    expect(saved.records[b.id]?.due).toEqual(newer)
    expect(saved.records[c.id]).toMatchObject({ done: false, due })
    expect(saved.records[c.id]?.doneAt).toBeUndefined()
    expect(saved.records[c.id]?.tickedAt).toBeUndefined()
  })

  it('moves only the day of each schedule and skips newer time edits on undo', async () => {
    const { data, dbName } = await tab()
    const pageId = data.inbox.id
    const evening = { date: '2099-12-17', time: '19:30' }
    const a = data.addRecord({ text: 'Чай', pageId, due })
    const b = data.addRecord({ text: 'Ужин', pageId, due: evening })
    const c = data.addRecord({ text: 'Хлеб', pageId })
    const date = '2099-12-20'
    const undo = data.bulkSetDue([a, b, c], { date })
    expect(a.due).toEqual({ ...due, date })
    expect(b.due).toEqual({ ...evening, date })
    expect(c.due).toEqual({ date })
    const later = { date, time: '20:00' }
    data.updateRecord(b.id, { due: later })
    expect(await undo()).toBe(false)
    const { data: saved } = await tab(dbName)
    expect(saved.records[a.id]?.due).toEqual(due)
    expect(saved.records[b.id]?.due).toEqual(later)
    expect(saved.records[c.id]?.due).toBeNull()
  })

  it('guards the full due value including clear and leaves deleted or held records alone', async () => {
    const { data, dbName } = await tab()
    const pageId = data.inbox.id
    const add = (text: string) => data.addRecord({ text, pageId, due })
    const [a, b, c, d] = [add('А'), add('Б'), add('В'), add('Г')] as const
    const undo = data.bulkSetDue([a, b, c, d], null)
    expect(a.due).toBeNull()
    data.updateRecord(b.id, { due: { ...due, time: '12:00' } })
    data.removeRecords([c.id])
    data.hold(d.id)
    data.waiting[d.id] = { ...d, text: 'Позже' }
    expect(await undo()).toBe(false)
    expect(data.waiting[d.id]?.text).toBe('Позже')
    const { data: saved } = await tab(dbName)
    expect(saved.records[a.id]?.due).toEqual(due)
    expect(saved.records[b.id]?.due?.time).toBe('12:00')
    expect(saved.records[c.id]?.due).toBeNull()
    expect(saved.records[d.id]?.due).toBeNull()
  })

  it('reverts only the purchased keys together with the tick or skips the whole purchase on conflict', async () => {
    const { data, dbName } = await tab()
    const page = data.createPage(enableStock(newPage(), { amount: 'a', norm: 'n', buy: 'b', stock: 's' }))
    const add = (text: string) => data.addRecord({ text, pageId: page.id, values: { a: 1, n: 3 }, stockBuy: { a: true } })
    const ok = add('Кофе')
    const changed = add('Чай')
    const { undo } = data.bulkToggleDone([ok, changed], true, page.stocks![0])
    expect(ok.values.a).toBe(3)
    data.updateRecord(ok.id, { values: { ...ok.values, n: 5 }, stockBuy: { another: true } })
    data.updateRecord(changed.id, { values: { ...changed.values, a: 77 } })
    expect(await undo()).toBe(false)
    const { data: saved } = await tab(dbName)
    expect(saved.records[ok.id]).toMatchObject({ values: { a: 1, n: 5 }, done: false, stockBuy: { a: true, another: true } })
    expect(saved.records[changed.id]).toMatchObject({ values: { a: 77, n: 3 }, done: true })
    expect(saved.records[changed.id]?.stockBuy?.a).toBeUndefined()
  })

  async function propertyTabs() {
    const here = await tab()
    const { data, dbName } = here
    const page = data.createPage({ title: 'Список', props: [{
      id: 'colour', name: 'Цвет', type: 'select', options: [{ id: 'red', name: 'Красный' }, { id: 'blue', name: 'Синий' }]
    }] })
    const rec = data.addRecord({ text: 'Чай', pageId: page.id, values: { colour: 'red' } })
    data.makeTemplate(rec.id)
    await data.flush()
    const { data: peer } = await tab(dbName)
    return { ...here, page, rec, peer }
  }

  it.each(['waiting', 'delayed', 'second'])('protects an open card with a %s peer edit before deleting an option', async (message) => {
    const { data, dbName, page, rec, peer } = await propertyTabs()
    data.hold(rec.id)
    if (message !== 'delayed') vi.mocked(TabSync.prototype.post).mockRestore()
    const edit = { text: 'Кофе', values: { colour: 'blue' } }
    peer.updateRecord(rec.id, edit)
    await peer.flush()
    if (message !== 'delayed') await vi.waitFor(() => expect(data.waiting[rec.id]).toMatchObject(edit))
    else expect(data.waiting[rec.id]).toBeUndefined()
    if (message === 'second') {
      vi.spyOn(TabSync.prototype, 'post').mockImplementation(() => {})
      edit.text = 'Кофе с молоком'
      peer.updateRecord(rec.id, { text: edit.text })
      await peer.flush()
      expect(data.waiting[rec.id]?.text).toBe('Кофе')
    }
    const remove = () => data.removeOption(page.id, 'colour', 'red')
    const result = await remove()
    await data.flush()
    const { data: saved } = await tab(dbName)
    expect(saved.records[rec.id]).toMatchObject(edit)
    expect(saved.pages[page.id]).toEqual(peer.pages[page.id])
    expect(page).toEqual(peer.pages[page.id])
    expect(result).toBeNull()
    expect(rec.values.colour).toBe('red')
    expect(data.waiting[rec.id]).toMatchObject(edit)
    data.takeWaiting(rec.id)
    const done = await remove()
    expect(page.props[0]!.options?.map(o => o.id)).toEqual(['blue'])
    expect(await done!.undo()).toBe(true)
    expect(rec).toMatchObject(edit)
  })

  it.each(['purge', 'move', 'new parent', 'new row', 'schema'])('refreshes a peer %s before deleting or converting a property', async (change) => {
    const { data, dbName, page, rec, peer } = await propertyTabs()
    if (change === 'purge') peer.purgeRecords([rec.id])
    if (change === 'move') peer.updateRecord(rec.id, { pageId: peer.inbox.id })
    if (change === 'new parent') {
      data.hold(rec.id)
      const pageId = peer.createPage({ title: 'Покупки' }).id
      const parent = peer.addRecord({ pageId, text: 'Напитки' })
      peer.updateRecord(rec.id, { pageId, parentId: parent.id })
    }
    if (change === 'new row') peer.addRecord({ pageId: page.id, text: 'Кофе', values: { colour: 'blue' } })
    if (change === 'schema') peer.updateProp(page.id, 'colour', { name: 'Тон' })
    await peer.flush()
    const result = change === 'purge' ? await data.removeProp(page.id, 'colour') : await data.retypeProp(page.id, 'colour', 'text')
    await data.flush()
    const { data: saved } = await tab(dbName)
    if (change === 'new parent') {
      expect(rec.pageId).toBe(page.id)
      expect(data.waiting[rec.id]).toEqual(peer.records[rec.id])
      data.takeWaiting(rec.id)
      expect(data.pages[rec.pageId]?.title).toBe('Покупки')
      expect(data.placeOf(rec).parent?.text).toBe('Напитки')
    }
    for (const store of [saved, data]) {
      expect(store.records[rec.id]).toEqual(peer.records[rec.id])
      expect(store.recordsOf(page.id)).toEqual(peer.recordsOf(page.id))
      expect(store.pages[page.id]).toEqual(peer.pages[page.id])
    }
    expect(result).toBeNull()
  })

  it('asks to reload after a replacement without an incoming tab message', async () => {
    const { data, page, peer, actions, ui } = await propertyTabs()
    await peer.wipe()
    expect(await actions.applyPropertyChange(data.removeProp(page.id, 'colour'))).toBeUndefined()
    expect(ui.notice?.title).toContain('Обновите страницу')
    expect(ui.notice?.action).toBeUndefined()
  })

  it('keeps quiet changes when applying an option deletion on an open card', async () => {
    const { data, page, rec, peer } = await propertyTabs()
    data.hold(rec.id)
    peer.updateRecord(rec.id, { order: 43 })
    peer.updatePage(page.id, { seenAt: 123, openedAt: 456 })
    await peer.flush()
    const result = await data.removeOption(page.id, 'colour', 'red')
    expect(page).toMatchObject({ seenAt: 123, openedAt: 456 })
    expect(rec.order).toBe(43)
    expect(rec.values).toEqual({})
    expect(await result!.undo()).toBe(true)
    expect(rec).toMatchObject({ order: 43, values: { colour: 'red' } })
    expect(data.waiting).not.toHaveProperty(rec.id)
  })

  it('keeps a local page edit made while deleting a property', async () => {
    const { data, dbName, page, rec, actions, ui } = await propertyTabs()
    const attempt = actions.applyPropertyChange(data.removeProp(page.id, 'colour'))
    data.updatePage(page.id, { title: 'На завтра' })
    expect(await attempt).toBeUndefined()
    expect(ui.notice?.action).toBeUndefined()
    await data.flush()
    for (const store of [data, (await tab(dbName)).data]) {
      expect(store.pages[page.id]).toMatchObject({ title: 'На завтра', props: [{ id: 'colour' }] })
      expect(store.records[rec.id]!.values.colour).toBe('red')
    }
  })

  it('leaves a refused draft available for retry before a property change', async () => {
    const { data, dbName, page, rec, actions } = await propertyTabs()
    refusePut('records', rec.id)
    data.updateRecord(rec.id, { text: 'Черновик' })
    await data.flush()
    vi.restoreAllMocks()
    expect(await actions.applyPropertyChange(data.removeProp(page.id, 'colour'))).toBeUndefined()
    expect(data.unsaved).toBe(true)
    expect(rec.text).toBe('Черновик')
    expect((await tab(dbName)).data.records[rec.id]?.text).toBe('Чай')
    await data.retryEdits()
    expect(await data.removeProp(page.id, 'colour')).toBeTruthy()
    expect((await tab(dbName)).data.records[rec.id]?.text).toBe('Черновик')
  })

  it('rolls back a refused property write, then supports retry and undo', async () => {
    const { data, dbName, page, rec, peer } = await propertyTabs()
    refusePut('records', rec.id)
    const change = () => data.retypeProp(page.id, 'colour', 'text')
    await expect(change()).rejects.toThrow('Refused')
    vi.restoreAllMocks()
    const { data: saved } = await tab(dbName)
    for (const store of [saved, data]) {
      expect(store.records[rec.id]).toEqual(peer.records[rec.id])
      expect(store.pages[page.id]).toEqual(peer.pages[page.id])
    }
    const result = await change()
    expect(rec.values.colour).toBe('Красный')
    expect(await result!.undo()).toBe(true)
    expect(rec.values.colour).toBe('red')
  })

  it('rolls back property and value together on a refused undo, then retries on the open card', async () => {
    const { data, dbName } = await tab()
    const page = data.createPage({ title: 'Список', props: [{ id: 'price', name: 'Цена', type: 'number' }] })
    const rec = data.addRecord({ text: 'Чай', pageId: page.id, values: { price: 42 } })
    data.hold(rec.id)
    const { undo } = (await data.removeProp(page.id, 'price'))!
    await data.flush()
    refusePut('records', rec.id)
    await expect(undo()).rejects.toThrow('Refused')
    const { data: saved } = await tab(dbName)
    for (const store of [data, saved]) {
      expect(store.pages[page.id]!.props).toEqual([])
      expect(store.records[rec.id]!.values).toEqual({})
    }
    vi.restoreAllMocks()
    expect(await undo()).toBe(true)
    expect(page.props[0]?.id).toBe('price')
    expect(rec.values.price).toBe(42)
    expect(data.waiting).not.toHaveProperty(rec.id)
  })

  it('publishes only after commit, allows retry and does not undo in a replacement dataset', async () => {
    const { data, dbName, actions, ui } = await tab()
    const rec = data.addRecord({ text: 'Чай', pageId: data.inbox.id })
    const undo = data.bulkSetDue([rec], due)
    await data.flush()
    vi.spyOn(Storage.prototype, 'batch').mockRejectedValueOnce(new Error('Refused'))
    actions.undoNotice('Срок изменён', undo)
    expect(ui.notice!.duration).toBe(8000)
    ui.notice!.action!.run()
    await vi.waitFor(() => expect(ui.notice?.action?.label).toBe('Повторить'))
    expect(rec.due).toEqual(due)
    ui.notice!.action!.run()
    await data.flush()
    expect(rec.due).toBeNull()
    const again = data.bulkSetDue([rec], due)
    await data.flush()
    const { data: peer } = await tab(dbName)
    await peer.importSnapshot({ ...peer.snapshot(), app: 'cerulean', version: 1, exportedAt: Date.now() })
    expect(await again()).toBe(false)
    expect((await tab(dbName)).data.records[rec.id]?.due).toEqual(due)
  })

  it('returns an open card to its live page before removing the new destination', async () => {
    const { data, actions, ui, dbName } = await tab()
    const pageId = data.inbox.id
    const rec = data.addRecord({ text: 'Чай', pageId })
    data.hold(rec.id)
    actions.move([rec.id])
    await ui.picker!.run({ newPage: 'Список' })
    const target = rec.pageId
    expect(target).not.toBe(pageId)
    ui.notice!.action!.run()
    await data.flush()
    expect(data.pages[target]).toBeUndefined()
    expect(data.pages[rec.pageId]).toBe(data.inbox)
    expect(data.waiting).not.toHaveProperty(rec.id)
    data.updateRecord(rec.id, { text: 'Зелёный чай' })
    await data.flush()
    const { data: saved } = await tab(dbName)
    expect(saved.records[rec.id]).toMatchObject({ pageId, text: 'Зелёный чай' })
  })

  it('shows local field undo on the open card but keeps a peer edit waiting for refresh', async () => {
    const { data, dbName } = await tab()
    const rec = data.addRecord({ text: 'Кофе', pageId: data.inbox.id })
    const undo = data.bulkSetDue([rec], due)
    data.hold(rec.id)
    expect(await undo()).toBe(true)
    expect(rec.due).toBeNull()
    expect(data.waiting).not.toHaveProperty(rec.id)
    const again = data.bulkSetDue([rec], due)
    await data.flush()
    const { data: peer } = await tab(dbName)
    peer.updateRecord(rec.id, { text: 'Новый кофе' })
    await peer.flush()
    expect(await again()).toBe(false)
    expect(rec).toMatchObject({ text: 'Кофе', due })
    expect(data.waiting[rec.id]).toMatchObject({ text: 'Новый кофе', due })
    data.release(rec.id)
    expect(rec.text).toBe('Новый кофе')
  })

  it('moves back only intact branches, preserving other fields, new children and the edited destination', async () => {
    const { data, actions, ui, dbName } = await tab()
    const pageId = data.inbox.id
    const root = data.addRecord({ text: 'Чай', pageId })
    const child = data.addRecord({ text: 'Чёрный', pageId, parentId: root.id })
    const other = data.addRecord({ text: 'Хлеб', pageId })
    actions.move([root.id, other.id, child.id])
    await ui.picker!.run({ newPage: 'Покупки сегодня' })
    const target = root.pageId
    expect(target).not.toBe(pageId)
    await data.flush()
    const { data: peer } = await tab(dbName)
    const added = peer.addRecord({ text: 'Зелёный', pageId: target, parentId: root.id })
    peer.updateRecord(other.id, { text: 'Хлебцы' })
    peer.updatePage(target, { title: 'В магазин' })
    await peer.flush()

    ui.notice!.action!.run()
    await data.flush()
    const { data: saved } = await tab(dbName)
    expect(saved.records[other.id]).toMatchObject({ pageId, text: 'Хлебцы' })
    for (const r of [root, child, added]) expect(saved.records[r.id]?.pageId).toBe(target)
    expect(saved.pages[target]?.title).toBe('В магазин')
  })

  it.each(['visit', 'edit', 'trash', 'link'])('removes only an unused, unedited new page after a %s', async (change) => {
    const { data, actions, ui, dbName } = await tab()
    const pageId = data.inbox.id
    const rec = data.addRecord({ text: 'Чай', pageId })
    actions.move([rec.id])
    await ui.picker!.run({ newPage: 'Список' })
    const target = rec.pageId
    await data.flush()
    const { data: peer } = await tab(dbName)
    if (change === 'visit') peer.visitPage(target)
    if (change === 'edit') peer.updatePage(target, { description: 'Позже' })
    if (change === 'trash') {
      const extra = peer.addRecord({ text: 'Сахар', pageId: target })
      peer.removeRecords([extra.id])
    }
    if (change === 'link') peer.toggleLink(rec.id, target)
    await peer.flush()
    ui.notice!.action!.run()
    await data.flush()
    const { data: saved } = await tab(dbName)
    expect(saved.records[rec.id]?.pageId).toBe(pageId)
    expect(!!saved.pages[target]).toBe(change !== 'visit')
    expect(!!saved.side().gone.pages[target]).toBe(change === 'visit')
  })

  it('keeps unsaved local edits and does not recreate purged rows when undoing a return', async () => {
    const { data, dbName } = await tab()
    const add = (text: string) => data.addRecord({ text, pageId: data.inbox.id, done: true, doneAt: 12, tickedAt: 12 })
    const [a, b, c] = [add('Раз'), add('Два'), add('Три')] as const
    const { undo } = data.bulkToggleDone([a, b, c], false)
    expect(a.done).toBe(false)
    data.removeRecords([b.id])
    await data.flush()
    data.purgeRecords([b.id])
    refusePut('records', c.id)
    data.updateRecord(c.id, { text: 'Позже' })
    await data.flush()
    expect(data.unsaved).toBe(true)
    expect(data.writeFailed?.reason).toBe('quota')
    expect(data.editConflict).toBe(false)
    expect(await undo()).toBe(false)
    expect(c).toMatchObject({ text: 'Позже', done: false })
    const { data: saved } = await tab(dbName)
    expect(saved.records[a.id]).toMatchObject({ done: true, doneAt: 12, tickedAt: 12 })
    expect(saved.records[b.id]).toBeUndefined()
    expect(saved.records[c.id]?.done).toBe(false)
  })

  it('keeps new property values and skips a branch moved again', async () => {
    const { data, actions, ui, dbName } = await tab()
    const pageId = data.inbox.id
    const dest = data.createPage({ title: 'Список', props: [{ id: 'n', name: 'Штук', type: 'number' }] })
    const one = data.addRecord({ text: 'Чай', pageId })
    const two = data.addRecord({ text: 'Сок', pageId })
    actions.move([one.id, two.id])
    await ui.picker!.run({ pageId: dest.id })
    data.updateRecord(one.id, { values: { n: 77 } })
    const third = data.createPage({ title: 'Ещё' })
    await data.prepareMove([two.id]).run({ page: third, create: false })
    ui.notice!.action!.run()
    await data.flush()
    const { data: saved } = await tab(dbName)
    expect(saved.records[one.id]).toMatchObject({ pageId: dest.id, values: { n: 77 } })
    expect(saved.records[two.id]?.pageId).toBe(third.id)
  })

  it('restores only the original deletion, keeping a peer edit and a later deletion', async () => {
    const { data, actions, ui, dbName } = await tab()
    const pageId = data.inbox.id
    const one = data.addRecord({ text: 'Раз', pageId })
    const two = data.addRecord({ text: 'Два', pageId })
    const sub = data.addRecord({ text: 'Подпункт', pageId, parentId: two.id })
    actions.remove([one.id, sub.id, two.id])
    await data.flush()
    const { data: peer } = await tab(dbName)
    peer.restoreRecords([one.id])
    vi.spyOn(Date, 'now').mockReturnValue(one.deletedAt! + 1)
    peer.removeRecords([one.id])
    peer.updateRecord(two.id, { note: 'Позже' })
    await peer.flush()
    ui.notice!.action!.run()
    await data.flush()
    const { data: saved } = await tab(dbName)
    expect(saved.records[one.id]?.deletedAt).toBe(peer.records[one.id]!.deletedAt)
    expect(saved.records[two.id]).toMatchObject({ note: 'Позже', deletedAt: null })
    expect(saved.records[sub.id]).toMatchObject({ parentId: two.id, deletedAt: null })
  })
})
