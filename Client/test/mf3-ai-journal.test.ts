import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { readLine, type LineContext, type LineDraft } from '~/domain/auto'
import type { ModelResult } from '~/domain/model'
import { askModel } from '~/domain/model'
import { readResult } from '~/domain/prompt'
import { useDataStore } from '~/stores/data'
import { useJournalStore } from '~/stores/journal'

vi.mock('~/domain/model', async importOriginal => ({
  ...await importOriginal<typeof import('~/domain/model')>(),
  askModel: vi.fn()
}))

let n = 0
async function fresh(key = true) {
  setActivePinia(createPinia())
  const data = useDataStore()
  await data.init({ dbName: `mf3-ai-journal-${++n}` })
  if (key) data.setSettings({ apiKey: 'fake-key', keyState: 'ok', rulesFirst: false })
  return { data, journal: useJournalStore(), shop: data.livePages.find(p => p.title === 'Покупки')!, todo: data.livePages.find(p => p.title === 'Задачи')! }
}

function response(items: { text: string, pageId: string | null, option?: string }[]): ModelResult {
  return { kind: 'record', items: items.map(item => ({ ...item, option: item.option ?? null, note: '', qty: null, date: null, time: null })) }
}

function deferred() {
  let resolve!: (result: ModelResult) => void
  const promise = new Promise<ModelResult>((r) => {
    resolve = r
  })
  vi.mocked(askModel).mockReturnValueOnce(promise)
  return resolve
}

const line = (pageId: string, text: string, note = ''): LineDraft => ({ pageId, text, note, due: null, values: {}, by: 'auto' })
const context = (data: ReturnType<typeof useDataStore>): LineContext => ({ pages: data.livePages, inboxId: data.inbox.id, now: Date.now(), route: true, split: true, department: true })

beforeEach(() => vi.mocked(askModel).mockReset())

describe('mf3-ai-journal', () => {
  it('writes each sent item as a new record without merging repeats or calling the model without a key', async () => {
    const { data, journal, shop } = await fresh(false)
    const first = journal.write('молоко, молоко', [line(shop.id, 'Молоко'), line(shop.id, 'Молоко')], { here: () => true })
    const second = journal.write('молоко', [line(shop.id, 'Молоко')], { here: () => true })
    expect(first.ids).toHaveLength(2)
    expect(new Set([...first.ids, ...second.ids]).size).toBe(3)
    expect(data.recordsOf(shop.id).filter(r => r.text === 'Молоко')).toHaveLength(3)
    expect(askModel).not.toHaveBeenCalled()
  })

  it('keeps a refused initial send retryable even after the composer unmounts', async () => {
    const { data, journal } = await fresh(false)
    await data.flush()
    const put = IDBObjectStore.prototype.put
    const warn = vi.spyOn(console, 'error').mockImplementation(() => {})
    const fail = vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(function (this: IDBObjectStore, value, key) {
      if (this.name === 'records') throw new DOMException('Full', 'QuotaExceededError')
      return put.call(this, value, key)
    })
    const sent = journal.write('Keys', [line(data.inbox.id, 'Keys')], { here: () => false })
    await data.flush()
    fail.mockRestore()
    warn.mockRestore()
    expect(await data.canReload()).toBe(false)
    expect(data.hasUnsavedRecords(sent.ids)).toBe(true)
    await data.retryEdits()
    expect(await data.canReload()).toBe(true)
    expect(data.recordsOf(data.inbox.id).map(r => r.id)).toEqual(sent.ids)
  })

  it('late response uses current switches without moving the already filed record', async () => {
    const { data, journal, shop, todo } = await fresh()
    const filed = journal.write('молоко и звонок', [line(shop.id, 'Молоко и звонок')], { here: () => false })
    const resolve = deferred()
    const then = vi.fn()
    const reading = journal.lateRead(filed, 'молоко и звонок', '', context(data), { here: () => false, keepTitle: d => d }, then)
    data.setSettings({ aiRoute: false, aiSplit: false, aiDepartment: false })
    resolve(response([{ text: 'Молоко', pageId: shop.id, option: 'Молочное' }, { text: 'Звонок', pageId: todo.id }]))
    await reading
    const record = data.records[filed.ids[0]!]!
    expect(record.pageId).toBe(shop.id)
    expect(record.text.toLowerCase()).toContain('звонок')
    expect(record.values[shop.props.find(p => p.type === 'select')!.id]).toBeUndefined()
    expect(data.liveRecords.filter(r => filed.ids.includes(r.id))).toHaveLength(1)
  })

  it('applies a confirmed date to the desktop Inbox only after the late reply', async () => {
    const { data, journal, todo } = await fresh()
    const title = 'Позвонить завтра в 07:30'
    const ctx = { ...context(data), route: false, place: { pageId: data.inbox.id, by: 'page' as const } }
    const { drafts } = readLine(title, '', ctx)
    const filed = journal.write(title, drafts, { here: () => false })
    const id = filed.ids[0]!
    expect(data.records[id]).toMatchObject({ text: title, due: null })
    const resolve = deferred()
    const reading = journal.lateRead(filed, title, '', ctx, { here: () => false, keepTitle: d => d }, () => {})
    resolve(readResult({ items: [{ text: 'Позвонить', pageId: todo.id, date: '2026-10-24', time: '19:30', dateParts: ['завтра в 07:30'] }] }))
    await reading
    expect(askModel).toHaveBeenCalledOnce()
    expect(data.records[id]).toMatchObject({ pageId: data.inbox.id, text: 'Позвонить', due: { date: '2026-10-24', time: '7:30' } })
  })

  it('keeps dismissed words and the view day when a late reply cleans the title', async () => {
    const { data, journal, todo } = await fresh()
    const title = 'Завтра поезд в 07:30'
    const ctx = { ...context(data), noModelDue: title, day: '2026-10-24' }
    const filed = journal.write(title, readLine(title, '', ctx).drafts, { here: () => false })
    const resolve = deferred()
    const reading = journal.lateRead(filed, title, '', ctx, { here: () => false, keepTitle: d => d }, () => {})
    resolve(readResult({ items: [{ text: 'Поезд', pageId: todo.id, date: '2026-10-25', time: '07:30', dateParts: ['Завтра', 'в 07:30'] }] }))
    await reading
    expect(data.records[filed.ids[0]!]).toMatchObject({ pageId: todo.id, text: title, due: { date: ctx.day } })
  })

  it('keeps a destination chosen by hand when the late response splits the line', async () => {
    const { data, journal, shop, todo } = await fresh()
    const filed = journal.write('молоко и звонок', [line(shop.id, 'Молоко и звонок')], { here: () => false })
    const resolve = deferred()
    const ctx = { ...context(data), place: { pageId: shop.id, by: 'user' as const } }
    const reading = journal.lateRead(filed, 'молоко и звонок', '', ctx, { here: () => false, keepTitle: d => d }, () => {})
    resolve(response([{ text: 'Молоко', pageId: shop.id }, { text: 'Звонок', pageId: todo.id }]))
    await reading
    const entry = data.entries.find(e => e.id === filed.entryId)!
    expect(entry.recordIds).toHaveLength(2)
    expect(entry.recordIds!.every(id => data.records[id]!.pageId === shop.id)).toBe(true)
  })

  it.each(['text', 'values', 'move', 'delete'] as const)('ignores a late response after manual %s', async (change) => {
    const { data, journal, shop, todo } = await fresh()
    const filed = journal.write('молоко', [line(shop.id, 'Молоко')], { here: () => false })
    const resolve = deferred()
    const then = vi.fn()
    const reading = journal.lateRead(filed, 'молоко', '', context(data), { here: () => false, keepTitle: d => d }, then)
    const id = filed.ids[0]!
    if (change === 'text') data.updateRecord(id, { text: 'Мой текст' })
    if (change === 'values') data.updateRecord(id, { values: { custom: 'manual' } })
    if (change === 'move') await data.prepareMove([id]).run({ page: todo, create: false })
    if (change === 'delete') data.purgeRecords([id])
    const before = JSON.stringify(data.records[id])
    resolve(response([{ text: 'Модель', pageId: todo.id }]))
    await reading
    expect(JSON.stringify(data.records[id])).toBe(before)
    expect(then).not.toHaveBeenCalled()
  })

  it('captures the typed title and note before the next field is edited', async () => {
    const { data, journal, shop, todo } = await fresh()
    const filed = journal.write('мой заголовок', [line(shop.id, 'Мой заголовок', 'Моя заметка')], { here: () => false })
    const resolve = deferred()
    let typed = 'Мой заголовок'
    const reading = journal.lateRead(filed, 'мой заголовок', 'Моя заметка', context(data), { here: () => false, keepTitle: d => ({ ...d, text: typed, note: 'Моя заметка' }) }, () => {})
    typed = 'Следующая запись'
    resolve(response([{ text: 'Модель', pageId: todo.id }]))
    await reading
    expect(data.records[filed.ids[0]!]!.text).toBe('Мой заголовок')
    expect(JSON.stringify(data.records[filed.ids[0]!]!.body)).toContain('Моя заметка')
  })

  it('applies an enabled department even when nothing else changes', async () => {
    const { data, journal, shop } = await fresh()
    const prop = shop.props.find(p => p.type === 'select')!
    const option = prop.options![0]!
    const filed = journal.write('молоко', [line(shop.id, 'Молоко')], { here: () => false })
    const resolve = deferred()
    const reading = journal.lateRead(filed, 'молоко', '', context(data), { here: () => false, keepTitle: d => d }, () => {})
    resolve(response([{ text: 'Молоко', pageId: shop.id, option: option.name }]))
    await reading
    expect(data.records[filed.ids[0]!]!.values[prop.id]).toBe(option.id)
  })
})
