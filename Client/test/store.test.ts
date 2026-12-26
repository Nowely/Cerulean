import { describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { useRecordActions } from '~/composables/useRecordActions'
import { useDataStore } from '~/stores/data'
import { useJournalStore } from '~/stores/journal'
import type { BodyDoc, BodyNode, PropDef } from '~/domain/types'
import { readLine, readModel } from '~/domain/auto'
import { readResult } from '~/domain/prompt'
import { applyView, computeViewSummary } from '~/domain/views'
import { bodyOf, docText } from '~/domain/body'
import { newPage } from '~/domain/factory'

let n = 0
async function fresh(opts: { demo?: boolean } = {}) {
  setActivePinia(createPinia())
  const data = useDataStore()
  const dbName = `test-${++n}`
  await data.init({ ...opts, dbName })
  return { data, journal: useJournalStore(), dbName }
}

/** A second app instance on the same database: what the user sees after a reload */
async function reload(dbName: string) {
  setActivePinia(createPinia())
  const data = useDataStore()
  await data.init({ dbName })
  return data
}

describe('data store', () => {
  it.each(['viewer', 'newer', 'paused'])('blocks %s content writes before memory and IndexedDB but keeps personal changes', async (lock) => {
    const { data, dbName } = await fresh()
    const page = data.livePages.find(p => p.template === 'shop')!
    const rec = data.addRecord({ pageId: page.id, text: 'Чай' })
    const other = data.addRecord({ pageId: data.inbox.id, text: 'Личное' })
    await data.setPageShare(page.id, {
      kind: 'relay', roomId: 'room', encKey: 'example', createdAt: 1,
      role: lock === 'viewer' ? 'viewer' : 'owner', writeToken: lock === 'viewer' ? undefined : 'example'
    }, { newer: lock === 'newer', paused: lock === 'paused' })
    await data.flush()
    const prop = page.props[0]!
    data.updatePage(page.id, { title: 'Изменено', favorite: 3 })
    data.updateRecord(rec.id, { text: 'Изменено', favorite: 3 })
    data.updateRecord(other.id, { pageId: page.id })
    expect(() => data.addRecord({ pageId: page.id, text: 'Новая' })).toThrow('только для просмотра')
    expect(data.addGeneratedRows(page.id, rec.id, [{ text: 'Подпункт', due: null }])).toEqual([])
    expect(await data.removeProp(page.id, prop.id)).toBeNull()
    data.toggleDone(rec.id)
    data.bulkSetDue([rec], { date: '2026-12-27' })
    data.removeRecords([rec.id])
    data.purgeRecords([rec.id])
    expect(page.favorite).toBeNull()
    expect(rec.favorite).toBeNull()
    data.toggleFavorite({ kind: 'record', id: rec.id })
    data.toggleFavorite({ kind: 'page', id: page.id })
    await data.flush()
    for (const store of [data, await reload(dbName)]) {
      expect(store.isReadonlyPage(page.id)).toBe(true)
      expect(store.pages[page.id]).toMatchObject({ title: 'Покупки', favorite: 1 })
      expect(store.pages[page.id]!.props[0]?.id).toBe(prop.id)
      expect(store.recordsOf(page.id)).toMatchObject([{ text: 'Чай', favorite: 0, done: false, due: null }])
      expect(store.subitemsOf(rec.id)).toHaveLength(0)
      expect(store.records[other.id]?.pageId).toBe(store.inbox.id)
    }
  })

  it('starts with Входящие, Сегодня, rich 3-view «Быстрый старт» and empty Покупки, Задачи and Идеи on the first run', async () => {
    const { data } = await fresh()
    expect(data.livePages.map(p => p.title)).toEqual(['Входящие', 'Сегодня', 'Быстрый старт', 'Покупки', 'Задачи', 'Идеи'])
    expect(data.recentlyMade.map(p => [p.title, p.template])).toEqual([['Быстрый старт', undefined], ['Покупки', 'shop'], ['Задачи', 'todo'], ['Идеи', 'note']])
    const start = data.recentlyMade[0]!
    expect(start.glyph).toBe('list')
    expect(start.hasDone).toBe(true)
    expect(start.hasSubitems).toBe(true)
    expect(start.subitemsDisplay).toBe('nonEmpty')
    expect(bodyOf(start)).not.toBeNull()
    const help = docText(bodyOf(start))
    expect(help).toContain('Лупа на Главной ищет по всем страницам')
    expect(help).toContain('Лупа на странице ищет в текущем виде')
    expect(start.views.map(v => [v.name, v.layout])).toEqual([
      ['Шаги', 'list'],
      ['Доска', 'board'],
      ['Таблица', 'table'],
      ['Сделано', 'list']
    ])
    expect(start.props.map(p => [p.name, p.type])).toEqual([
      ['Тема', 'select'],
      ['Время', 'number'],
      ['Создано', 'created']
    ])
    const steps = data.recordsOf(start.id)
    expect(steps).toHaveLength(7)
    expect(steps.every(r => r.seed && !r.done)).toBe(true)
    expect(help).not.toContain(steps[0]!.text)
    expect(docText(bodyOf(steps[3]))).not.toContain('10 мин')
    expect(help).toContain('во «Входящие» на Главной')
    expect(data.liveRecords.every(r => r.due === null)).toBe(true)
    expect(docText(bodyOf(steps[1]))).toContain('«Ещё…» → «Выбрать дату»')
    // Step 3 carries two showcase subitems (1 done, 1 open)
    const subs = data.subitemsOf(steps[2]!.id)
    expect(subs).toHaveLength(2)
    expect(data.settings.folded).toContain(`record:${steps[2]!.id}`)
    expect(subs.filter(r => r.done)).toHaveLength(1)
    expect(subs.every(r => r.seed)).toBe(true)
    // Step 5 cross-links live Покупки and Задачи via @mentions
    const shop = data.recentlyMade[1]!
    const todo = data.recentlyMade[2]!
    expect(steps[4]!.mentions).toEqual([shop.id, todo.id])
    expect(data.liveRecords).toHaveLength(9)
    // Сегодня sits at the top with Входящие: Избранное is only the person's own stars
    expect(data.favorites).toEqual([])
    expect(shop.props.find(p => p.type === 'select')?.options?.map(o => o.name)).toContain('Молочное')
    expect(shop.views.map(v => v.name)).toEqual(['Купить', 'Куплено'])
    expect(shop.stocks).toEqual([])
    // Page backlinks resolve records mentioning this page
    expect(data.relatedOf(shop.id).map(({ hit }) => hit.kind === 'record' ? hit.rec.id : hit.page.id)).toContain(steps[4]!.id)
  })

  it('populates a new page with non-seed «Быстрый старт» via applyQuickStart', async () => {
    const { data } = await fresh()
    const blank = data.createPage({ title: '' })
    const applied = data.applyQuickStart(blank.id)
    expect(applied?.title).toBe('Быстрый старт')
    expect(applied?.views.map(v => v.name)).toEqual(['Шаги', 'Доска', 'Таблица', 'Сделано'])
    expect(applied?.hasSubitems).toBe(true)
    const steps = data.recordsOf(blank.id)
    expect(steps).toHaveLength(7)
    expect(steps.every(r => !r.seed && r.due === null)).toBe(true)
    expect(data.subitemsOf(steps[2]!.id)).toHaveLength(2)
    expect(data.settings.folded).toContain(`record:${steps[2]!.id}`)
    // Custom title typed before picking the starter is preserved
    const shop = data.livePages.find(p => p.template === 'shop')!
    data.updatePage(shop.id, { title: 'Продукты' })
    data.createPage({ title: 'Покупки', order: -1 })
    const named = data.createPage({ title: 'Мой песочный лист' })
    data.applyQuickStart(named.id)
    expect(data.pages[named.id]!.title).toBe('Мой песочный лист')
    const sample = data.recordsOf(named.id)
    expect(docText(bodyOf(sample[4]))).toContain('Продукты')
    expect(sample[4]!.mentions).toContain(shop.id)
    data.removePage(shop.id)
    const fromGallery = data.createFromPageTemplate({ builtin: 'quick-start' })!
    const example = data.recordsOf(fromGallery.id)[4]!
    expect(docText(bodyOf(example))).toContain('Шаблон «Покупки»')
    expect(example.mentions).toEqual([data.livePages.find(p => p.template === 'todo')!.id])
    expect(sample[4]!.text).not.toContain('«Покупки»')
    expect(sample[6]!.text).not.toContain('«Быстрый старт»')
    const cleanup = docText(bodyOf(sample[6]))
    expect(cleanup).toContain('Переместите свои записи')
    expect(cleanup).toContain('из Корзины в течение 30 дней')
    expect(cleanup).toContain('только примеры')
  })

  it('takes a ticked row out of its list after a moment; a second tap before that keeps it (Josh 28 Oct, 12)', async () => {
    const { data } = await fresh()
    const [a, b] = data.recordsOf(data.recentlyMade[0]!.id)
    vi.useFakeTimers()
    try {
      data.toggleDone(a!.id)
      expect(data.records[a!.id]!.done).toBe(true)
      expect(data.leaving).toEqual({ [a!.id]: false })
      vi.advanceTimersByTime(1499)
      expect(data.leaving).toEqual({ [a!.id]: false })
      vi.advanceTimersByTime(1)
      expect(data.leaving).toEqual({})
      data.toggleDone(b!.id)
      expect(data.records[b!.id]!.done).toBe(true)
      vi.advanceTimersByTime(800)
      data.toggleDone(b!.id)
      expect(data.records[b!.id]!.done).toBe(false)
      expect(data.leaving).toEqual({})
      vi.advanceTimersByTime(2000)
      expect(data.leaving).toEqual({})
    } finally {
      vi.useRealTimers()
    }
  })

  it('writes reactive objects to IndexedDB (the DataCloneError on main)', async () => {
    const { data, dbName } = await fresh({ demo: true })
    const products = data.livePages.find(p => p.title === 'Покупки')!
    const rec = data.addRecord({ pageId: products.id, text: 'Кефир', values: { a: 1 } })
    data.updateRecord(rec.id, { note: 'обезжиренный', due: { date: '2026-10-20' } })
    expect(data.storageError).toBeNull()
    await data.flush()
    const again = await reload(dbName)
    expect(again.records[rec.id]).toMatchObject({ text: 'Кефир', note: 'обезжиренный', due: { date: '2026-10-20' } })
    expect(again.livePages.map(p => p.title)).toContain('Покупки')
  })

  it('keeps pages of a deleted section and empties the trash', async () => {
    const { data } = await fresh({ demo: true })
    const home = data.sectionList.find(s => s.name === 'Дом')!
    data.removeSection(home.id)
    expect(data.livePages.find(p => p.title === 'Покупки')!.sectionId).toBeNull()
    const books = data.livePages.find(p => p.title === 'Книги')!
    data.removePage(books.id)
    expect(data.trash[0]).toMatchObject({ kind: 'page' })
    const empty = data.preparePurge('all')
    expect(await empty()).toBe(true)
    expect(data.pages[books.id]).toBeUndefined()
  })

  it('refuses to soft-delete system pages (Сегодня and Входящие)', async () => {
    const { data } = await fresh()
    const today = data.livePages.find(p => p.kind === 'today')!
    data.removePage(today.id)
    data.removePage(data.inbox.id)
    expect(data.pages[today.id]?.deletedAt).toBeNull()
    expect(data.pages[data.inbox.id]?.deletedAt).toBeNull()
  })

  it('re-homes restored records and subitems to Входящие when their original page was deleted', async () => {
    const { data } = await fresh()
    const page = data.createPage({ title: 'Временная' })
    const parent = data.addRecord({ pageId: page.id, text: 'Главная задача' })
    const child = data.addRecord({ pageId: page.id, parentId: parent.id, text: 'Подпункт' })
    data.removeRecords([child.id])
    data.removePage(page.id)

    data.restoreRecords([child.id])
    expect(data.records[child.id]?.deletedAt).toBeNull()
    expect(data.records[child.id]?.pageId).toBe(data.inbox.id)
    expect(data.records[child.id]?.parentId).toBeNull()
    expect(data.recordsOf(data.inbox.id).some(r => r.id === child.id)).toBe(true)
  })

  it('preserves parent-child nesting when bulk restore receives child before parent', async () => {
    const { data } = await fresh()
    const page = data.createPage({ title: 'Проект' })
    const parent = data.addRecord({ pageId: page.id, text: 'Этап 1' })
    const child = data.addRecord({ pageId: page.id, parentId: parent.id, text: 'Шаг 1.1' })

    data.removeRecords([child.id, parent.id])
    data.restoreRecords([child.id, parent.id])

    expect(data.records[parent.id]?.deletedAt).toBeNull()
    expect(data.records[child.id]?.deletedAt).toBeNull()
    expect(data.records[child.id]?.parentId).toBe(parent.id)
    expect(data.subitemsOf(parent.id).map(r => r.id)).toEqual([child.id])
  })

  it('shows a link on both sides, once, and undoes it from either', async () => {
    const { data, dbName } = await fresh({ demo: true })
    const find = (text: string) => data.liveRecords.find(r => r.text === text)!
    const library = find('Вернуть книгу в библиотеку')
    const book = find('Атомные привычки')
    const titles = (id: string) => data.linksOf(id).map(h => h.kind === 'page' ? h.page.title : h.rec.text)
    // The library record is linked to «24 книги за год» by hand and mentions the book in its body: its own links first
    expect(titles(library.id)).toEqual(['24 книги за год', 'Атомные привычки'])
    expect(titles(book.id)).toEqual(['Вернуть книгу в библиотеку', 'Полумарафон к маю'])
    expect(data.relatedOf(library.id).map(x => x.why)).toEqual(['hand', 'text'])
    expect(data.relatedOf(book.id)[0]).toMatchObject({ why: 'quote', quote: 'Сначала дочитать Атомные привычки, осталось две главы.' })

    const marathon = find('Полумарафон к маю')
    data.toggleLink(book.id, marathon.id)
    const goals = data.livePages.find(p => p.title === 'Цели')!
    data.toggleLink(book.id, goals.id)
    data.toggleLink(book.id, library.id)
    expect(titles(book.id)).toEqual(['Цели'])
    // Unlinking a mention turns the chip into words; the hand link stays
    expect(titles(library.id)).toEqual(['24 книги за год'])
    expect(docText(bodyOf(data.records[library.id]))).toContain('Сначала дочитать Атомные привычки, осталось')
    expect(data.records[library.id]!.mentions).toEqual([])
    expect(titles(marathon.id)).toEqual([])

    data.removePage(goals.id)
    expect(titles(book.id)).toEqual([])
    data.restorePage(goals.id)
    await data.flush()
    expect((await reload(dbName)).linksOf(book.id).map(h => h.kind)).toEqual(['page'])
  })
})

describe('bodies', () => {
  it('saves a body, reads its mentions out for «Связано» on both sides, and keeps a hand link when the chip goes', async () => {
    const { data, dbName } = await fresh({ demo: true })
    const find = (text: string) => data.liveRecords.find(r => r.text === text)!
    const dentist = find('Позвонить стоматологу')
    const milk = find('Молоко')
    const doc = (...content: BodyNode[]): BodyDoc => ({ type: 'doc', content: [{ type: 'paragraph', content }] })
    data.setBody({ kind: 'record', id: dentist.id }, doc({ type: 'text', text: 'Спросить про ' }, { type: 'mention', attrs: { id: milk.id, label: 'Молоко' } }, { type: 'text', text: '.' }))
    expect(data.records[dentist.id]!.mentions).toEqual([milk.id])
    expect(data.relatedOf(dentist.id)).toMatchObject([{ why: 'text' }])
    expect(data.relatedOf(milk.id).find(x => x.hit.kind === 'record' && x.hit.rec.id === dentist.id)).toMatchObject({ why: 'quote', quote: 'Спросить про Молоко.' })
    data.toggleLink(dentist.id, milk.id) // unticking in «Связать» turns the chip into words
    expect(data.linksOf(dentist.id)).toEqual([])
    data.toggleLink(dentist.id, milk.id) // a second tap makes a hand link
    data.setBody({ kind: 'record', id: dentist.id }, doc({ type: 'mention', attrs: { id: milk.id, label: 'Молоко' } }))
    data.setBody({ kind: 'record', id: dentist.id }, doc({ type: 'text', text: 'без молока' }))
    expect(data.relatedOf(dentist.id)).toMatchObject([{ why: 'hand' }])
    // An emptied body is stored as none; an old note is left behind once the body is written
    const marathon = find('Полумарафон к маю')
    expect(docText(bodyOf(marathon))).toContain('Три пробежки в неделю')
    data.setBody({ kind: 'record', id: marathon.id }, { type: 'doc', content: [{ type: 'paragraph' }] })
    expect(data.records[marathon.id]).toMatchObject({ body: null, note: '' })
    // A page note mentions too
    const chores = data.livePages.find(p => p.title === 'Дела по дому')!
    data.setBody({ kind: 'page', id: chores.id }, doc({ type: 'mention', attrs: { id: milk.id, label: 'Молоко' } }))
    expect(data.linksOf(milk.id).some(h => h.kind === 'page' && h.page.id === chores.id)).toBe(true)
    await data.flush()
    const again = await reload(dbName)
    expect(again.records[dentist.id]!.body).toEqual(doc({ type: 'text', text: 'без молока' }))
    expect(again.pages[chores.id]!.mentions).toEqual([milk.id])
  })
})

describe('FlowField filing and inbox moves (stores/journal)', () => {
  it('uses private Today and automatic targets while keeping an explicit shared destination writable', async () => {
    const { data, journal, dbName } = await fresh()
    const shared = data.livePages.find(p => p.template === 'todo')!
    await data.setPageShare(shared.id, {
      kind: 'relay', roomId: 'room', encKey: 'example', createdAt: 1, role: 'editor', writeToken: 'example'
    })
    expect(journal.todayTarget.id).toBe(data.inbox.id)
    expect(journal.targets().some(p => p.id === shared.id)).toBe(false)
    expect(data.destinationName(shared)).toBe('Общая · Задачи')
    const privatePage = data.createPage({ title: 'Мои дела', template: 'todo' })
    expect(journal.todayTarget.id).toBe(privatePage.id)
    const ctx = { pages: journal.targets(), choices: journal.choices, inboxId: data.inbox.id, now: Date.now() }
    const model = readResult({ items: [{ text: 'Дело', note: 'Личное', pageId: shared.id }, { text: 'Дело', note: 'Общее', pageId: shared.id }] })
    const previous = { ...ctx, rows: { Дело: shared.id } }
    const selected = readModel(model, 'Два дела', '', { ...previous, sharedRows: { 1: shared.id } })
    expect(selected.map(d => d.pageId)).toEqual([data.inbox.id, shared.id])
    expect(readModel(model, 'Другие дела', '', previous).map(d => d.pageId)).toEqual([data.inbox.id, data.inbox.id])
    const place = { pageId: shared.id, by: 'user' as const }
    const explicit = readLine('Встреча', '', { ...ctx, today: true, place }).drafts
    expect(explicit[0]?.due).not.toBeNull()
    journal.write('Встреча', explicit, { here: () => true })
    await data.flush()
    expect((await reload(dbName)).recordsOf(shared.id).map(r => r.text)).toEqual(['Встреча'])
  })

  it('keeps the active shopping column without guessing or learning a department', async () => {
    const { data, journal, dbName } = await fresh()
    const shop = data.livePages.find(p => p.template === 'shop')!
    const dept = shop.props.find(p => p.name === 'Отдел')!
    const dairy = dept.options!.find(o => o.name === 'Молочное')!
    const column = { pageId: shop.id, propId: dept.id, optionId: dairy.id }
    const title = 'Молоко 2 л'
    const { drafts } = readLine(title, '', {
      pages: journal.targets(), inboxId: data.inbox.id, now: Date.now(),
      place: { pageId: shop.id, by: 'page' }
    })
    const here = () => true
    const selected = journal.write(title, drafts, { here, column })
    const ordinary = journal.write(title, drafts, { here })
    const guessed = journal.write(title, [{ ...drafts[0]!, values: { [dept.id]: dairy.id } }], { here })
    const elsewhere = journal.write(title, drafts, { here, column: { ...column, pageId: data.inbox.id } })
    await data.flush()
    const again = await reload(dbName)
    expect(again.records[selected.ids[0]!]!.values[dept.id]).toBe(dairy.id)
    for (const filed of [ordinary, guessed, elsewhere]) expect(again.records[filed.ids[0]!]!.values[dept.id]).toBeUndefined()
    expect(again.pages[shop.id]!.departmentMemory).toBeUndefined()
  })

  it.each([
    ['Молоко 2 л', 'Молоко', 'Количество', 2],
    ['Репетиция 30 мин', 'Репетиция', 'Время', 30],
    ['排练 30 分钟', '排练', 'Время', 30]
  ] as const)('keeps «%s» literal and persists an explicit number after a reload', async (title, text, name, amount) => {
    const { data, journal, dbName } = await fresh()
    const page = name === 'Время'
      ? data.livePages.find(p => p.title === 'Быстрый старт')!
      : data.createPage({ title: 'Заказ', props: [{ id: 'qty', name, type: 'number', unit: 'л' }] })
    const propId = page.props.find(p => p.name === name)!.id
    const { drafts } = readLine(title, '', {
      pages: journal.targets(), inboxId: data.inbox.id, now: Date.now(),
      place: { pageId: page.id, by: 'page' }
    })
    const plain = journal.write(title, drafts, { here: () => true })
    const explicit = { ...drafts[0]!, text, values: { [propId]: amount } }
    const filed = journal.write(title, [explicit], { here: () => true })
    await data.flush()
    const again = await reload(dbName)
    const literal = again.records[plain.ids[0]!]!
    expect(literal.text).toBe(title)
    expect(literal.values).toEqual({})
    const rec = again.records[filed.ids[0]!]!
    expect(rec).toMatchObject({ text, values: { [propId]: amount } })
    expect(computeViewSummary(again.pages[page.id]!, [literal, rec], { propId, op: 'sum' })).toMatchObject({ value: amount, filled: 1 })
  })

  function file(data: ReturnType<typeof useDataStore>, journal: ReturnType<typeof useJournalStore>, text: string, items?: { text: string, pageId: string, qty?: string }[]) {
    const ctx = { pages: journal.targets(), inboxId: data.inbox.id, now: Date.now() }
    const drafts = items ? readModel(readResult({ items }), text, '', ctx) : readLine(text, '', ctx).drafts
    return journal.write(text, drafts, { here: () => false })
  }

  it('files a model-supplied quantity and records an entry', async () => {
    const { data, journal } = await fresh({ demo: true })
    const products = data.livePages.find(p => p.title === 'Покупки')!
    const filed = file(data, journal, 'кефир 1 л', [{ text: 'Кефир', pageId: products.id, qty: '1 л' }])
    expect(filed.pages).toEqual([products.id])
    const rec = data.records[filed.ids[0]!]!
    expect(rec).toMatchObject({ text: 'Кефир', via: 'chat' })
    expect(Object.values(rec.values)).toContain('1 л')
    expect(data.entries.find(e => e.id === filed.entryId)?.kind).toBe('routed')
  })

  it('files an unclear line into Входящие, moves it via the Inbox row, and remembers learned words across reload', async () => {
    const { data, journal, dbName } = await fresh({ demo: true })
    const filed = file(data, journal, 'подарок маме на др')
    const rec = data.records[filed.ids[0]!]!
    expect(rec.pageId).toBe(data.inbox.id)
    const { page } = (await useRecordActions().prepareInboxMove(rec.id)({ newPage: 'Подарки' }))!
    expect(page.title).toBe('Подарки')
    expect(data.records[rec.id]).toMatchObject({ pageId: page.id, tags: [] })
    // History suggests a move without changing the next draft's destination.
    const next = file(data, journal, 'подарок папе')
    expect(next.pages).toEqual([data.inbox.id])
    expect(journal.guessesFor(data.records[next.ids[0]!]!, false)).toEqual([page.id])
    await data.flush()
    expect((await reload(dbName)).learned).toMatchObject({ подар: page.id })
  })

  it('files a multi-page model answer and journal.undo removes every part', async () => {
    const { data, journal } = await fresh({ demo: true })
    const filed = file(data, journal, 'сыр, позвонить бабушке', [
      { text: 'Сыр', pageId: data.livePages.find(p => p.title === 'Покупки')!.id },
      { text: 'Позвонить бабушке', pageId: data.livePages.find(p => p.title === 'Задачи')!.id }
    ])
    const recs = filed.ids.map(id => data.records[id]!)
    expect(recs.map(r => [r.text, data.pages[r.pageId]!.title])).toEqual([['Сыр', 'Покупки'], ['Позвонить бабушке', 'Задачи']])
    await journal.undo(filed)
    expect(recs.every(r => !data.records[r.id])).toBe(true)
    expect(data.entries.find(e => e.id === filed.entryId)?.kind).toBe('undone')
  })

  it('keeps day-one filing in the Inbox without creating pages', async () => {
    const { data, journal } = await fresh()
    const bread = file(data, journal, 'хлеб')
    expect(bread.pages).toEqual([data.inbox.id])
    const call = file(data, journal, 'позвонить маме')
    expect(call.pages).toEqual([data.inbox.id])
    file(data, journal, 'прочитать Канемана')
    expect(data.livePages.filter(p => p.kind === 'page').map(p => p.title)).toEqual(['Быстрый старт', 'Покупки', 'Задачи', 'Идеи'])
    await journal.undo(bread)
    expect(data.records[bread.ids[0]!]).toBeUndefined()
    expect(data.records[call.ids[0]!]).toBeDefined()
  })

  it('takes a choice in Входящие back with its legacy entry', async () => {
    const { data } = await fresh({ demo: true })
    const gift = data.liveRecords.find(r => r.text === 'Подарок маме на др')!
    const tasks = data.livePages.find(p => p.title === 'Задачи')!
    const entry = data.entries.find(x => x.recordIds?.includes(gift.id))!
    const { undo } = (await useRecordActions().prepareInboxMove(gift.id)({ pageId: tasks.id }))!
    expect(data.records[gift.id]).toMatchObject({ pageId: tasks.id, tags: [] })
    expect(entry.kind).toBe('routed')
    expect(await undo()).toBe(true)
    expect(data.records[gift.id]).toMatchObject({ pageId: data.inbox.id, tags: [] })
    expect(entry.kind).toBe('ask')
  })

  it('suggests a page from explicit history only', async () => {
    const { data, journal } = await fresh()
    const rec = data.addRecord({ pageId: data.inbox.id, text: 'Прочитать Канемана' })
    expect(journal.guessesFor(rec)).toEqual([])
    const books = data.createPage({ title: 'Книги' })
    expect(journal.guessesFor(rec, false)).toEqual([])
    data.teach('Прочитать', books.id)
    expect(journal.guessesFor(rec, false)).toEqual([books.id])
  })
})

describe('properties (v22 item 30)', () => {
  async function shop() {
    const { data, dbName } = await fresh({ demo: true })
    const id = data.livePages.find(p => p.title === 'Покупки')!.id
    const props = data.pages[id]!.props.map(p => JSON.parse(JSON.stringify(p)) as PropDef)
    const [qty, dept, left, norm] = ['Количество', 'Отдел', 'Осталось', 'Норма'].map(name => props.find(p => p.name === name)!)
    const rec = (text: string) => Object.values(data.records).find(r => r.text === text && !r.deletedAt)!
    return { data, dbName, id, page: () => data.pages[id]!, rec, qty: qty!, dept: dept!, left: left!, norm: norm! }
  }

  it('adds a property after the own ones and reorders Срок and Заметка with the rest', async () => {
    const { data, dbName, id, page, qty, dept, left, norm } = await shop()
    data.moveProp(id, 'due', 0)
    expect(page().propOrder).toEqual(['due', dept.id, qty.id, left.id, norm.id, 'note'])
    const shopName = data.addProp(id, { name: 'Магазин', type: 'select', options: [{ id: 'o1', name: 'Лента', color: 'teal' }] })!
    expect(page().propOrder).toEqual(['due', dept.id, qty.id, left.id, norm.id, shopName.id, 'note'])
    // The place counts the rows as listed: Осталось second, its «Норма» right after it
    data.moveProp(id, left.id, 1)
    expect(page().propOrder).toEqual(['due', left.id, norm.id, dept.id, qty.id, shopName.id, 'note'])
    expect(page().props.map(p => p.name)).toEqual(['Осталось', 'Норма', 'Отдел', 'Количество', 'Магазин'])
    await data.flush()
    const again = await reload(dbName)
    expect(again.pages[id]!.propOrder).toEqual(page().propOrder)
    expect(again.pages[id]!.props.at(-1)!.options).toEqual([{ id: 'o1', name: 'Лента', color: 'teal' }])
  })

  it('deletes an option with its values, and «Отменить» brings both back', async () => {
    const { data, id, page, rec, dept } = await shop()
    const chem = dept.options!.find(o => o.name === 'Бытовая химия')!
    expect(data.propUsage(id, [dept.id], chem.id)).toBe(1)
    const done = (await data.removeOption(id, dept.id, chem.id))!
    expect(done.count).toBe(1)
    expect(page().props.find(p => p.id === dept.id)!.options!.map(o => o.name)).not.toContain('Бытовая химия')
    expect(dept.id in rec('Порошок').values).toBe(false)
    await done.undo()
    expect(page().props.find(p => p.id === dept.id)!.options).toEqual(dept.options)
    expect(rec('Порошок').values[dept.id]).toBe(chem.id)
  })

  it('changes a type, converting what it can, and undoes all of it', async () => {
    const { data, id, page, rec, qty, dept } = await shop()
    const done = (await data.retypeProp(id, qty.id, 'number'))!
    expect(done.dropped).toBe(4)
    expect(qty.id in rec('Молоко').values).toBe(false)
    await done.undo()
    expect(page().props.find(p => p.id === qty.id)!.type).toBe('text')
    expect(rec('Молоко').values[qty.id]).toBe('2 л')
    // When «Купить» is grouped by Отдел: as text it loses the groups, as «Выбор» again it finds the same options
    data.updatePage(id, { views: page().views.map((v, i) => i === 0 ? { ...v, groupBy: dept.id } : v) })
    const t = (await data.retypeProp(id, dept.id, 'text'))!
    expect(t.dropped).toBe(0)
    expect(page().views[0]!.groupBy).toBeNull()
    expect(rec('Молоко').values[dept.id]).toBe('Молочное')
    await data.retypeProp(id, dept.id, 'select')
    expect(page().props.find(p => p.id === dept.id)!.options).toEqual(dept.options)
    expect(rec('Молоко').values[dept.id]).toBe(dept.options!.find(o => o.name === 'Молочное')!.id)
    await t.undo()
    expect(page().views[0]!.groupBy).toBe(dept.id)
  })

  it('deletes a property with its «Норма», values and place in the views; «Отменить» restores them', async () => {
    const { data, id, page, left, norm } = await shop()
    data.updatePage(id, {
      stocks: undefined,
      views: page().views.map(({ stock: _stock, ...view }) => view)
    })
    expect(page().stocks).toBeUndefined()
    expect(page().views.every(v => !v.stock)).toBe(true)
    // An undo is a change of its own to sync: its stamp is new, the rest is as before
    const content = () => JSON.parse(JSON.stringify(page(), (k, v) => k === 'updatedAt' ? undefined : v))
    const before = content()
    const values = () => Object.fromEntries(Object.values(data.records).filter(r => r.pageId === id).map(r => [r.id, { ...r.values }]))
    const beforeValues = values()
    const n = data.propUsage(id, [left.id, norm.id])
    expect(n).toBeGreaterThan(0)
    const done = (await data.removeProp(id, left.id))!
    expect(done.count).toBe(n)
    expect(page().props.map(p => p.name)).toEqual(['Отдел', 'Количество'])
    expect(page().views.some(v => v.shown.includes(left.id) || v.filter.some(f => f.field === left.id))).toBe(false)
    expect(Object.values(data.records).some(r => left.id in r.values || norm.id in r.values)).toBe(false)
    await done.undo()
    expect(content()).toEqual(before)
    expect(values()).toEqual(beforeValues)
    expect(data.propUsage(id, [left.id, norm.id])).toBe(n)
  })
})

describe('drag and the shop loop (v22, Josh #3, N9)', () => {
  async function shop() {
    const { data } = await fresh({ demo: true })
    const page = () => data.livePages.find(p => p.title === 'Покупки')!
    const view = () => page().views[0]!
    const groups = () => applyView(page(), data.recordsOf(page().id), view(), Date.now())
    const texts = (key: string) => groups().find(g => g.key === key)!.records.map(r => r.text)
    const rec = (text: string) => Object.values(data.records).find(r => r.text === text && !r.deletedAt)!
    const dept = page().props.find(p => p.name === 'Отдел')!
    data.updatePage(page().id, { views: page().views.map((v, i) => i === 0 ? { ...v, groupBy: dept.id } : v) })
    const option = (name: string) => dept.options!.find(o => o.name === name)!.id
    return { data, page, view, groups, texts, rec, dept, option }
  }

  it('a drop into another group sets its value, and «Отменить» puts the record back', async () => {
    const { data, page, view, groups, texts, rec, dept, option } = await shop()
    const before = groups().map(g => [g.label, g.records.map(r => r.text)])
    const veg = option('Овощи и фрукты')
    const done = data.placeRecord(page().id, view().id, groups(), rec('Яйца').id, veg, 1)!
    expect(done.into?.label).toBe('Овощи и фрукты')
    expect(rec('Яйца').values[dept.id]).toBe(veg)
    expect(texts(veg)).toEqual(['Бананы', 'Яйца'])
    done.undo()
    expect(rec('Яйца').values[dept.id]).toBe(option('Молочное'))
    expect(groups().map(g => [g.label, g.records.map(r => r.text)])).toEqual(before)
  })

  it('a move within a group only reorders; a sorted view turns «Вручную» and undoes that too', async () => {
    const { data, page, view, groups, texts, rec, option } = await shop()
    const dairy = option('Молочное')
    const done = data.placeRecord(page().id, view().id, groups(), rec('Яйца').id, dairy, 0)!
    expect(done.into).toBeNull()
    expect(done.manual).toBe(false)
    expect(texts(dairy)[0]).toBe('Яйца')
    data.updatePage(page().id, { views: page().views.map((v, i) => i ? v : { ...v, sort: 'name' as const }) })
    const sorted = texts(dairy)
    const again = data.placeRecord(page().id, view().id, groups(), rec('Сыр').id, dairy, 0)!
    expect(again.manual).toBe(true)
    expect(view().sort).toBe('manual')
    expect(texts(dairy)[0]).toBe('Сыр')
    again.undo()
    expect(view().sort).toBe('name')
    expect(texts(dairy)).toEqual(sorted)
  })

  it('a group by date takes no rows from another group', async () => {
    const { data } = await fresh({ demo: true })
    const tasks = data.livePages.find(p => p.title === 'Задачи')!
    const view = { ...tasks.views[0]!, groupBy: 'due' as const }
    data.updatePage(tasks.id, { views: [view, ...tasks.views.slice(1)] })
    const groups = applyView(tasks, data.recordsOf(tasks.id), view, Date.now())
    expect(groups.length).toBeGreaterThan(1)
    expect(data.placeRecord(tasks.id, view.id, groups, groups[0]!.records[0]!.id, groups[1]!.key, 0)).toBeNull()
  })

  it('clears exactly the done view including unset checkboxes, excluding pending ticks', async () => {
    const { data } = await fresh()
    const page = data.createPage({ title: 'Планы', props: [{ id: 'flag', type: 'checkbox', name: 'Флаг' }] })
    const archive = page.views[1]!
    data.updateView(page.id, archive.id, { filter: [...archive.filter, { field: 'flag', op: 'is', value: false }] })
    const view = page.views[1]!
    const add = (text: string, values = {}, done = true) => data.addRecord({ text, pageId: page.id, values, done })
    const visible = [add('Unset'), add('False', { flag: false })]
    add('True', { flag: true })
    const pending = add('Pending', {}, false)
    data.toggleDone(pending.id)
    const ids = applyView(page, data.recordsOf(page.id), view, Date.now(), data.leaving).flatMap(g => g.records.map(r => r.id))
    expect(ids.sort()).toEqual(visible.map(r => r.id).sort())
    const cleared = data.clearDone(page.id, view.id)
    expect(data.trash.flatMap(t => t.kind === 'record' ? [t.rec.id] : []).sort()).toEqual(ids)
    expect(await cleared.undo()).toBe(true)
    expect(data.trash).toEqual([])
  })

  it('«Очистить купленное» sends the bought records to Корзина, and «Отменить» brings them back', async () => {
    const { data, page, rec } = await shop()
    const bought = page().views.find(v => v.name === 'Куплено')!
    const ids = ['Кофе в зёрнах', 'Помидоры'].map(t => rec(t).id)
    const done = data.clearDone(page().id, bought.id)
    expect(done.count).toBe(2)
    expect(ids.every(id => data.records[id]!.deletedAt)).toBe(true)
    expect(data.trash.flatMap(t => t.kind === 'record' ? [t.rec.text] : [])).toEqual(expect.arrayContaining(['Кофе в зёрнах', 'Помидоры']))
    // What is still to buy stays
    expect(rec('Молоко').deletedAt).toBeNull()
    expect(await done.undo()).toBe(true)
    expect(ids.every(id => !data.records[id]!.deletedAt)).toBe(true)
    expect(data.recordsOf(page().id).filter(r => r.done).map(r => r.text).sort()).toEqual(['Кофе в зёрнах', 'Помидоры'])
  })

  it('scrubs and converts page template values when options or properties change, and restores them on undo', async () => {
    const { data } = await fresh()
    const p = data.createPage({ title: 'Проекты' })
    const status = data.addProp(p.id, {
      name: 'Статус',
      type: 'select',
      options: [{ id: 'opt-a', name: 'В работе', color: 'blue' }, { id: 'opt-b', name: 'Готово', color: 'green' }]
    })!
    const score = data.addProp(p.id, { name: 'Оценка', type: 'text' })!
    const rec = data.addRecord({ pageId: p.id, text: 'Релиз', values: { [status.id]: 'opt-a', [score.id]: '42' } })
    const made = data.makeTemplate(rec.id)!
    expect(made.tpl.values).toEqual({ [status.id]: 'opt-a', [score.id]: '42' })

    // Deleting an option removes it from templates too, and undo brings it back
    const rmOpt = (await data.removeOption(p.id, status.id, 'opt-a'))!
    expect(data.pages[p.id]!.templates![0]!.values?.[status.id]).toBeUndefined()
    await rmOpt.undo()
    expect(data.pages[p.id]!.templates![0]!.values?.[status.id]).toBe('opt-a')

    // Retyping text -> number converts template values, and undo restores the string
    const retyped = (await data.retypeProp(p.id, score.id, 'number'))!
    expect(data.pages[p.id]!.templates![0]!.values?.[score.id]).toBe(42)
    await retyped.undo()
    expect(data.pages[p.id]!.templates![0]!.values?.[score.id]).toBe('42')

    // Removing a property scrubs it from templates and restores on undo
    const rmProp = (await data.removeProp(p.id, score.id))!
    expect(data.pages[p.id]!.templates![0]!.values?.[score.id]).toBeUndefined()
    await rmProp.undo()
    expect(data.pages[p.id]!.templates![0]!.values?.[score.id]).toBe('42')

    // Instantiating a template with stale/corrupted property values skips invalid entries safely
    data.updateTemplate(made.tpl.id, { values: { [status.id]: 'ghost-opt', ghostProp: 'x', [score.id]: 'ok' } })
    const freshRec = data.createFromRecordTemplate(p.id, made.tpl.id)!
    expect(freshRec.values).toEqual({ [score.id]: 'ok' })
  })

  it('importSnapshot synthesizes missing inbox and today pages so malformed backups never crash the app', async () => {
    const { data } = await fresh()
    const custom = newPage({ id: 'p-only', title: 'Только моя' }, Date.now())
    const snapshot = {
      app: 'cerulean' as const,
      version: 1 as const,
      exportedAt: Date.now(),
      pages: [custom],
      records: [],
      sections: [],
      entries: [],
      settings: data.snapshot().settings,
      learned: {}
    }
    const before = JSON.stringify(snapshot)
    await data.importSnapshot(snapshot)
    expect(JSON.stringify(snapshot)).toBe(before)
    expect(data.inbox).toBeDefined()
    expect(data.livePages.some(p => p.kind === 'today')).toBe(true)
    expect(data.pages['p-only']?.title).toBe('Только моя')
  })

  it('restorePage clears deleted sectionId, returns false when not deleted, and homePages(null) surfaces orphaned pages', async () => {
    const { data } = await fresh()
    const section = data.createSection('Временная')
    const page = data.createPage({ title: 'Заметки', sectionId: section.id })
    expect(data.restorePage(page.id)).toBe(false)
    data.removePage(page.id)
    data.removeSection(section.id)
    expect(data.sections[section.id]).toBeUndefined()
    // Page was still pointing at the deleted section while in trash
    expect(data.pages[page.id]!.sectionId).toBe(section.id)
    expect(data.restorePage(page.id)).toBe(true)
    expect(data.restorePage(page.id)).toBe(false)
    expect(data.pages[page.id]!.deletedAt).toBeNull()
    expect(data.pages[page.id]!.sectionId).toBeNull()
    expect(data.homePages(null).some(p => p.id === page.id)).toBe(true)
    // Defense-in-depth for S3 LWW merges where a live page still references a missing section
    data.updatePage(page.id, { sectionId: 'gone-section' })
    expect(data.homePages(null).some(p => p.id === page.id)).toBe(true)
    data.createPage({ title: 'Вторая', sectionId: null })
    const unsectioned = data.homePages(null)
    const targetBefore = unsectioned[0]!.id === page.id ? null : unsectioned[0]!.id
    const moved = data.placeHomePage(page.id, null, targetBefore)
    expect(moved).not.toBeNull()
    expect(moved!.from).toBeNull()
    expect(data.pages[page.id]!.sectionId).toBeNull()
    moved!.undo()
    expect(data.pages[page.id]!.sectionId).toBe('gone-section')
  })
})
