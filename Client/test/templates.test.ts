// Record templates (v24, И9, И7) and «В заметку» (v24, И3): the helpers and the store
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { TabSync } from '~/db/sync'
import { useDataStore } from '~/stores/data'
import { useJournalStore } from '~/stores/journal'
import { readLine } from '~/domain/auto'
import { bodyOf, docText } from '~/domain/body'
import { distillOffline } from '~/domain/distill'
import { copyDoc, findTemplate, templateBrings } from '~/domain/recordTemplates'
import type { BodyDoc } from '~/domain/types'

const para = (text: string) => ({ type: 'paragraph', content: [{ type: 'text', text }] })
const doc = (...content: NonNullable<BodyDoc['content']>): BodyDoc => ({ type: 'doc', content })

let n = 0
async function fresh() {
  setActivePinia(createPinia())
  const data = useDataStore()
  const dbName = `templates-${++n}`
  await data.init({ demo: true, dbName })
  return { data, dbName }
}
async function reload(dbName: string) {
  setActivePinia(createPinia())
  const data = useDataStore()
  await data.init({ dbName })
  return data
}

/** Встреча as the delta seeds it: a body, three subitems, the first one done */
function meeting(data: ReturnType<typeof useDataStore>) {
  const page = data.livePages.find(p => p.title === 'Задачи')!
  const rec = data.addRecord({ pageId: page.id, text: 'Встреча', due: { date: '2026-10-22' } })
  data.setBody({ kind: 'record', id: rec.id }, doc({ type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: 'Повестка' }] }, para('Кто что делает.')))
  const subs = ['Разослать повестку', 'Записать решения', 'Отправить итоги'].map(text => data.addRecord({ pageId: page.id, parentId: rec.id, text }))
  data.updateRecord(subs[0]!.id, { done: true })
  return { page, rec }
}

describe('refused template and note rows', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  function refuse(text: string, store = 'records') {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const put = IDBObjectStore.prototype.put
    return vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(function (this: IDBObjectStore, value, key) {
      if (this.name === store && (store === 'pages' ? value.title : value.text) === text) throw new DOMException('Full', 'QuotaExceededError')
      return put.call(this, value, key)
    })
  }

  async function setup() {
    const { data, dbName } = await fresh()
    const page = data.createPage({ title: 'Packing', props: [{ id: 'bags', name: 'Bags', type: 'number' }] })
    const tpl = data.createTemplate(page.id, 'Travel')!
    data.updateTemplate(tpl.id, { body: doc(para('List')), values: { bags: 2 }, subs: ['Tickets', 'Cash'] })
    await data.flush()
    return { data, dbName, page, tpl }
  }

  it('retries the whole one-tap template after the first parent write fails', async () => {
    const { data, dbName, page, tpl } = await setup()
    const disk = refuse('Travel')
    const root = data.createFromRecordTemplate(page.id, tpl.id)!
    const children = data.subitemsOf(root.id)
    expect(await data.canReload()).toBe(false)
    await data.retryEdits()
    const partial = await reload(dbName)
    expect(partial.records[root.id]).toBeUndefined()
    expect(partial.subitemsOf(root.id)).toEqual([])
    expect(data.editConflict).toBe(false)
    disk.mockRestore()
    data.updateRecord(root.id, { text: 'Weekend' })
    await data.retryEdits()
    expect(await data.canReload()).toBe(true)
    const again = await reload(dbName)
    expect(again.recordsOf(page.id)).toEqual([root])
    expect(root).toMatchObject({ text: 'Weekend', values: { bags: 2 }, body: doc(para('List')) })
    expect(again.subitemsOf(root.id)).toEqual(children)
  })

  it.each(['one tap', 'composer'])('retries only the missing template child (%s)', async (mode) => {
    const { data, dbName, page, tpl } = await setup()
    const disk = refuse('Tickets')
    const root = mode === 'one tap' ? data.createFromRecordTemplate(page.id, tpl.id)! : compose()
    function compose() {
      const { ids } = useJournalStore().write('Weekend', [{
        pageId: page.id, text: 'Weekend', note: 'Plans', values: {}, due: null, by: 'user'
      }], { here: () => false })
      data.fillFromTemplate(ids[0]!, tpl.id)
      return data.records[ids[0]!]!
    }
    const [tickets, cash] = data.subitemsOf(root.id)
    expect(await data.canReload()).toBe(false)
    const partial = await reload(dbName)
    expect(partial.subitemsOf(root.id)).toEqual([cash])
    disk.mockRestore()
    data.updateRecord(tickets!.id, { text: 'Train tickets' })
    const writes = vi.spyOn(IDBObjectStore.prototype, 'put')
    await Promise.all([data.retryEdits(), data.retryEdits()])
    expect(writes.mock.calls.map(([value, key]) => key ?? value.id)).toEqual([tickets!.id, 'syncRevision'])
    expect(await data.canReload()).toBe(true)
    const again = await reload(dbName)
    expect(again.records[root.id]).toEqual(root)
    expect(again.subitemsOf(root.id)).toEqual([tickets, cash])
  })

  it('does not re-enable subitems over a page trashed in a different tab', async () => {
    const { data, dbName, page, tpl } = await setup()
    const peer = await reload(dbName)
    vi.spyOn(TabSync.prototype, 'post').mockImplementation(() => {})
    vi.spyOn(console, 'error').mockImplementation(() => {})
    peer.removePage(page.id)
    await peer.flush()
    const root = data.createFromRecordTemplate(page.id, tpl.id)!
    await data.flush()
    await data.retryEdits()
    const again = await reload(dbName)
    expect(again.pages[page.id]?.deletedAt).toBe(peer.pages[page.id]?.deletedAt)
    expect(again.records[root.id]).toBeUndefined()
    expect(Object.values(again.records).filter(row => row.parentId === root.id)).toEqual([])
    expect(data.editConflict).toBe(true)
  })

  it('retries the subitems switch alone when all rows were saved', async () => {
    const { data, dbName, page, tpl } = await setup()
    const disk = refuse(page.title, 'pages')
    const root = data.createFromRecordTemplate(page.id, tpl.id)!
    expect(await data.canReload()).toBe(false)
    const partial = await reload(dbName)
    expect(partial.pages[page.id]?.hasSubitems).toBeFalsy()
    expect(partial.subitemsOf(root.id)).toHaveLength(2)
    disk.mockRestore()
    await data.retryEdits()
    expect(await data.canReload()).toBe(true)
    const again = await reload(dbName)
    expect(again.pages[page.id]?.hasSubitems).toBe(true)
    expect(again.subitemsOf(root.id)).toEqual(partial.subitemsOf(root.id))
  })

  it.each(['page', 'record'] as const)('keeps the %s note and retries edited items in place', async (kind) => {
    const { data, dbName, page } = await setup()
    const parentId = kind === 'record' ? data.addRecord({ pageId: page.id, text: 'Trip' }).id : null
    const existing = data.addRecord({ pageId: page.id, parentId, text: 'Passport', order: 7 })
    const body = doc(para('Tickets'), para('Cash'))
    data.setBody({ kind, id: parentId ?? page.id }, body)
    await data.flush()
    const disk = refuse('Tickets')
    const ids = data.addGeneratedRows(page.id, parentId, distillOffline(body))
    expect(await data.canReload()).toBe(false)
    expect((await reload(dbName)).records[ids[0]!]).toBeUndefined()
    disk.mockRestore()
    data.updateRecord(ids[0]!, { text: 'Train tickets' })
    await data.retryEdits()
    expect(await data.canReload()).toBe(true)
    const again = await reload(dbName)
    expect((parentId ? again.records[parentId] : again.pages[page.id])?.body).toEqual(body)
    const rows = parentId ? again.subitemsOf(parentId) : [...again.recordsOf(page.id)].sort((a, b) => a.order - b.order)
    expect(rows.map(r => [r.id, r.text, r.order])).toEqual([
      [existing.id, 'Passport', 7], [ids[0], 'Train tickets', 8], [ids[1], 'Cash', 9]
    ])
  })
})

describe('template helpers', () => {
  it('says what a template brings', () => {
    expect(templateBrings({ body: doc(para('x')), subs: ['a', 'b', 'c'] })).toBe('текст и 3 подпункта')
    expect(templateBrings({ body: doc(para('x')), subs: [] })).toBe('текст')
    expect(templateBrings({ body: null, subs: ['a'] })).toBe('1 подпункт')
    expect(templateBrings({ body: doc(para('')), subs: ['a', 'b', 'c', 'd', 'e'] })).toBe('5 подпунктов')
    expect(templateBrings({ body: null, subs: [] })).toBe('только название')
  })

  it('copies a body deeply, and an empty one as none', () => {
    const body = doc(para('x'))
    const copy = copyDoc(body)!
    expect(copy).toEqual(body)
    expect(copy.content?.[0]).not.toBe(body.content?.[0])
    expect(copyDoc(doc(para('')))).toBeNull()
    expect(findTemplate([], 't1')).toBeNull()
  })
})

describe('record templates in the store', () => {
  it('makes a template from a record: its body and its subitems, unticked; the record stays', async () => {
    const { data, dbName } = await fresh()
    const { page, rec } = meeting(data)
    const made = data.makeTemplate(rec.id)!
    expect(made.updated).toBe(false)
    expect(made.page.id).toBe(page.id)
    const tpl = data.pages[page.id]!.templates![0]!
    expect(tpl).toMatchObject({ name: 'Встреча', subs: ['Разослать повестку', 'Записать решения', 'Отправить итоги'] })
    expect(docText(tpl.body)).toContain('Повестка')
    expect(data.records[rec.id]!.deletedAt).toBeNull()
    expect(data.subitemsOf(rec.id).filter(s => s.done)).toHaveLength(1)
    // Not a record: nothing that lists records sees it
    expect(data.liveRecords.filter(r => r.text === 'Встреча')).toHaveLength(1)
    await data.flush()
    const again = await reload(dbName)
    expect(again.pages[page.id]!.templates).toHaveLength(1)
    expect(again.templateOf(tpl.id)?.tpl.name).toBe('Встреча')
  })

  it('updates the template of the same name, and undo takes exactly that back', async () => {
    const { data } = await fresh()
    const { page, rec } = meeting(data)
    const first = data.makeTemplate(rec.id)!
    data.addRecord({ pageId: page.id, parentId: rec.id, text: 'Обсудить бюджет' })
    const second = data.makeTemplate(rec.id)!
    expect(second.updated).toBe(true)
    expect(second.tpl.id).toBe(first.tpl.id)
    expect(data.pages[page.id]!.templates).toHaveLength(1)
    expect(data.pages[page.id]!.templates![0]!.subs).toHaveLength(4)
    second.undo()
    expect(data.pages[page.id]!.templates![0]!.subs).toHaveLength(3)
    first.undo()
    expect(data.pages[page.id]!.templates).toEqual([])
  })

  it('removes a template and puts it back in its place', async () => {
    const { data } = await fresh()
    const { page, rec } = meeting(data)
    const other = data.addRecord({ pageId: page.id, text: 'Планёрка' })
    const a = data.makeTemplate(rec.id)!.tpl
    const b = data.makeTemplate(other.id)!.tpl
    expect(data.pages[page.id]!.templates!.map(t => t.name)).toEqual(['Встреча', 'Планёрка'])
    const gone = data.removeTemplate(a.id)!
    expect(gone.page.id).toBe(page.id)
    expect(data.pages[page.id]!.templates!.map(t => t.id)).toEqual([b.id])
    gone.undo()
    expect(data.pages[page.id]!.templates!.map(t => t.name)).toEqual(['Встреча', 'Планёрка'])
  })

  it('fills a new record from a template, and edits to the template leave it alone', async () => {
    const { data } = await fresh()
    const { page, rec } = meeting(data)
    const tpl = data.makeTemplate(rec.id)!.tpl
    const made = data.addRecord({ pageId: page.id, text: 'Созвон с Лизой', via: 'manual' })
    data.fillFromTemplate(made.id, tpl.id)
    expect(docText(bodyOf(data.records[made.id]))).toContain('Повестка')
    expect(data.subitemsOf(made.id).map(s => [s.text, s.done])).toEqual([['Разослать повестку', false], ['Записать решения', false], ['Отправить итоги', false]])
    data.updateTemplate(tpl.id, { subs: ['Одно'], body: null })
    data.setBody({ kind: 'template', id: tpl.id }, doc(para('Другое')))
    expect(docText(bodyOf(data.records[made.id]))).toContain('Повестка')
    expect(data.subitemsOf(made.id)).toHaveLength(3)
    // Records made by a deleted template keep their text and subitems
    data.removeTemplate(tpl.id)
    expect(data.subitemsOf(made.id)).toHaveLength(3)
  })

  it('keeps the composer note before the rich template body after reload', async () => {
    const { data, dbName } = await fresh()
    const page = data.createPage({ title: 'Проекты', props: [{ id: 'mins', name: 'Оценка', type: 'number' }] })
    const tpl = data.createTemplate(page.id)!
    const heading = { type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: 'План' }, { type: 'mention', attrs: { id: page.id, label: page.title } }] }
    data.updateTemplate(tpl.id, { body: doc(heading), values: { mins: 45 }, subs: ['Итоги'] })
    const drafts = readLine('Встреча', 'Бюджет\nСроки', {
      pages: [page], inboxId: page.id, now: Date.now(), place: { pageId: page.id, by: 'page' }
    }).drafts
    const id = useJournalStore().write('Встреча', drafts, { here: () => true }).ids[0]!
    data.fillFromTemplate(id, tpl.id)
    await data.flush()
    const again = await reload(dbName)
    const rec = again.records[id]!
    expect(bodyOf(rec)).toEqual(doc(para('Бюджет'), para('Сроки'), heading))
    expect(rec.mentions).toEqual([page.id])
    expect(rec.values).toEqual({ mins: 45 })
    expect(again.subitemsOf(id).map(s => s.text)).toEqual(['Итоги'])
    expect(again.templateOf(tpl.id)?.tpl.body).toEqual(doc(heading))
  })

  it('creates a blank template directly and instantiates a full record with values, body, and subitems in 1 tap', async () => {
    const { data } = await fresh()
    const page = data.createPage({
      title: 'Проекты',
      props: [
        { id: 'prio', name: 'Приоритет', type: 'select', options: [{ id: 'hi', name: 'Высокий', color: 'pink' }] },
        { id: 'mins', name: 'Оценка', type: 'number', unit: 'мин' }
      ]
    })
    const tpl = data.createTemplate(page.id, 'Спринт')!
    data.updateTemplate(tpl.id, {
      values: { prio: 'hi', mins: 45 },
      body: doc(para('План на неделю')),
      subs: ['Ретро', 'Планирование']
    })
    expect(templateBrings(data.templateOf(tpl.id)!.tpl)).toBe('2 свойства, текст и 2 подпункта')
    const rec = data.createFromRecordTemplate(page.id, tpl.id)!
    expect(rec.text).toBe('Спринт')
    expect(rec.values).toEqual({ prio: 'hi', mins: 45 })
    expect(docText(bodyOf(rec))).toBe('План на неделю')
    expect(data.subitemsOf(rec.id).map(s => s.text)).toEqual(['Ретро', 'Планирование'])
    // Auto-enables hasSubitems when instantiating a template that carries subitems
    expect(data.pages[page.id]!.hasSubitems).toBe(true)
  })
})
