import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { useRecordActions } from '~/composables/useRecordActions'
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

describe('page selection undo before a peer notification arrives', () => {
  beforeEach(() => {
    vi.spyOn(TabSync.prototype, 'post').mockImplementation(() => {})
  })
  afterEach(() => {
    vi.restoreAllMocks()
  })

  const due = { date: '2099-12-16', time: '10:00', repeat: { every: 1, unit: 'week' as const } }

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

  it('includes trashed descendants in a move without restoring them', async () => {
    const { data, actions, ui } = await tab()
    const pageId = data.inbox.id
    const root = data.addRecord({ text: 'Чай', pageId })
    const old = data.addRecord({ text: 'Зелёный', pageId, parentId: root.id, deletedAt: 12 })
    actions.move([root.id])
    expect(ui.picker?.subtitle).toBe('2 записи, из них 1 в корзине')
    ui.picker!.run({ newPage: 'Покупки' })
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
    ui.picker!.run({ pageId: dest.id })
    expect(ui.notice?.title).toBe('3 записи → Покупки')
    expect(leaf.pageId).toBe(dest.id)
    expect(child.parentId).toBe(root.id)
    ui.notice!.action!.run()
    await data.flush()
    expect([here.pageId, root.pageId, child.pageId, leaf.pageId]).toEqual([dest.id, pageId, pageId, pageId])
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
    ui.picker!.run({ newPage: 'Список' })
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
    ui.picker!.run({ newPage: 'Покупки сегодня' })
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
    ui.picker!.run({ newPage: 'Список' })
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
    vi.spyOn(Storage.prototype, 'putMany').mockImplementationOnce(async (_kind, _rows, settled) => settled?.(false))
    data.updateRecord(c.id, { text: 'Позже' })
    expect(data.unsaved).toBe(true)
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
    ui.picker!.run({ pageId: dest.id })
    data.updateRecord(one.id, { values: { n: 77 } })
    const third = data.createPage({ title: 'Ещё' })
    data.moveRecords([two.id], third.id)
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
