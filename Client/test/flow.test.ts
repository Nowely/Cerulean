// The field before and after a model reply, and Главная's cards.
import { describe, expect, it } from 'vitest'
import type { Page, Rec } from '~/domain/types'
import { firstRun } from '~/domain/seed'
import { modelDateSpans, modelDue, readLine, readModel, type LineContext } from '~/domain/auto'
import type { ModelItem } from '~/domain/model'
import { cardLine } from '~/domain/summary'
import { bodyOf, docText } from '~/domain/body'
import { newRecord } from '~/domain/factory'
import { onlyCollects } from '~/domain/collect'

// Monday 19 October 2026, 9:14: the moment of the mockups
const NOW = new Date(2026, 9, 19, 9, 14).getTime()
const TOMORROW = '2026-10-20'

function day() {
  const pages = firstRun(NOW).pages
  const by = (title: string) => pages.find(p => p.title === title)!
  const inbox = pages.find(p => p.kind === 'inbox')!
  const ctx = (extra: Partial<LineContext> = {}): LineContext => ({
    pages: pages.filter(p => !onlyCollects(p)),
    inboxId: inbox.id,
    now: NOW,
    ...extra
  })
  return { pages, by, inbox, ctx }
}

describe('the field offline and while waiting for a model', () => {
  it.each([
    'Молоко 1.5 л 2.5', 'Сок 1.5 банки', 'Купить сыр, кофе и чай', 'Идея: позвонить маме',
    'Поезд завтра в 07:30', 'Позвонить через 2 часа', 'Зарядка каждый день в 8', 'Встреча 20 декабря',
    'Репетиция 30 мин', '排练 30 分钟', '明天07:30买牛奶，买面包', 'Milk 2 L; cheese\ntea', ',,,'
  ])('keeps "%s" as one record without guessing properties, page or date', (title) => {
    const { inbox, by, ctx } = day()
    const shop = by('Покупки')
    for (const enabled of [false, true]) {
      const flags = { route: enabled, split: enabled, department: enabled }
      expect(readLine(title, '', ctx(flags)).drafts).toEqual([{
        text: title, pageId: inbox.id, by: 'auto', due: null, values: {}, note: ''
      }])
      const target = ctx({ ...flags, place: { pageId: shop.id, by: 'user' } })
      expect(readLine(title, 'Заметка', target).drafts).toEqual([{
        text: title, pageId: shop.id, by: 'user', due: null, values: {}, note: 'Заметка'
      }])
    }
  })

  it('keeps the selected day or Today without rewriting a conflicting title', () => {
    const { by, ctx } = day()
    const title = 'Поезд завтра в 07:30'
    const todo = by('Задачи')
    const today = ctx({ today: true, place: { pageId: todo.id, by: 'page' } })
    expect(readLine(title, '', today).drafts[0]).toMatchObject({ text: title, pageId: todo.id, by: 'page', due: { date: '2026-10-19' } })
    expect(readLine(title, '', ctx({ day: '2026-10-24' })).drafts[0]).toMatchObject({ text: title, due: { date: '2026-10-24' } })
  })
})

describe('the field with a model (main flow, items 23–25)', () => {
  const item = (text: string, pageId: string | null, more: Partial<ModelItem> = {}): ModelItem =>
    ({ text, note: '', pageId, date: null, time: null, qty: null, option: null, ...more })

  it('moves only the selected model row, preserving the typed note on the first', () => {
    const { by, ctx } = day()
    const shop = by('Покупки')
    const ideas = by('Идеи')
    const items = [item('Сыр', shop.id), item('Позвонить бабушке', by('Задачи').id)]
    const options = ctx({ rows: { 'Позвонить бабушке': ideas.id } })
    const drafts = readModel({ kind: 'record', items }, 'Сыр, позвонить бабушке', 'Заметка', options)
    expect(drafts.map(d => [d.text, d.pageId, d.by, d.note]))
      .toEqual([['Сыр', shop.id, 'auto', 'Заметка'], ['Позвонить бабушке', ideas.id, 'user', '']])
  })

  it('fills the note of one record and puts several each on its page (item 23)', () => {
    const { by, ctx } = day()
    const shop = by('Покупки')
    const todo = by('Задачи')
    const one = readModel({ kind: 'record', items: [item('Молоко', shop.id, { note: '2,5%, большую пачку' })] }, 'Купить молоко 2,5% большую пачку', '', ctx())
    expect(one.map(d => [d.text, d.note, d.pageId, d.by])).toEqual([['Молоко', '2,5%, большую пачку', shop.id, 'auto']])
    const two = readModel({ kind: 'record', items: [
      item('Молоко', shop.id, { note: '2,5%, большую пачку' }),
      item('Позвонить маме', todo.id, { date: TOMORROW, time: '10:00' })
    ] }, 'Купить молоко 2,5% большую пачку и позвонить маме завтра в 10', '', ctx())
    expect(two.map(d => [d.text, d.note, d.pageId, d.due])).toEqual([
      ['Молоко', '2,5%, большую пачку', shop.id, null],
      ['Позвонить маме', '', todo.id, { date: TOMORROW, time: '10:00' }]
    ])
  })

  it('leaves a department empty when the model supplies none', () => {
    const { by, ctx } = day()
    const shop = by('Покупки')
    const dept = shop.props.find(p => p.type === 'select')!
    const [milk] = readModel({ kind: 'record', items: [item('Молоко', shop.id)] }, 'Купить молоко', '', ctx())
    expect(milk!.values[dept.id]).toBeUndefined()
  })

  it('sends what it is unsure of to Входящие, and one record to the place picked by hand (items 23, 25)', () => {
    const { by, inbox, ctx } = day()
    const ideas = by('Идеи')
    expect(readModel({ kind: 'record', items: [item('Подарок Оле', null)] }, 'Подарок Оле', '', ctx())[0]!.pageId).toBe(inbox.id)
    expect(readModel({ kind: 'record', items: [item('Подарок Оле', null)] }, 'Подарок Оле', '', ctx({ place: { pageId: ideas.id, by: 'user' } }))[0])
      .toMatchObject({ pageId: ideas.id, by: 'user' })
    expect(readModel({ kind: 'question', items: [] }, 'где ключи', '', ctx())).toEqual([])
  })

  it.each([true, false])('keeps a confirmed morning clock with split=%s', (split) => {
    const { ctx } = day()
    const title = 'Поезд завтра в 07:30'
    const answer = item('Поезд', null, { date: TOMORROW, time: '19:30', dateParts: ['завтра в 07:30'] })
    expect(modelDateSpans(title, answer)).toEqual([[6, title.length]])
    const drafts = readModel({ kind: 'record', items: [answer] }, title, '', ctx({ split, today: true }))
    expect(drafts).toMatchObject([{ text: split ? 'Поезд' : title, due: { date: TOMORROW, time: '7:30' } }])
  })

  it('requires a complete ordered match before highlighting or correcting time', () => {
    const title = '明天火车07:30'
    const answer = item('火车', null, { date: TOMORROW, time: '19:30', dateParts: ['明天', '07:30'] })
    expect(modelDateSpans(title, answer)).toEqual([[0, 2], [4, 9]])
    expect(modelDue(title, answer, NOW)).toEqual({ date: TOMORROW, time: '7:30' })
    for (const dateParts of [[], ['07:30', '明天'], ['后天', '07:30']]) {
      expect(modelDateSpans(title, { ...answer, dateParts })).toEqual([])
      expect(modelDue(title, { ...answer, dateParts }, NOW)).toEqual({ date: TOMORROW, time: '19:30' })
    }
    expect(modelDue(title, { ...answer, dateParts: ['明天'] }, NOW)?.time).toBe('19:30')
    expect(modelDue(title, { ...answer, date: null }, NOW)).toBeNull()
    expect(modelDateSpans(title, { ...answer, date: null })).toEqual([])
    const repeat = { every: 1, unit: 'day' as const }
    expect(modelDue('每天', item('跑步', null, { repeat }), NOW)).toEqual({ date: '2026-10-19', repeat })
  })

  it('keeps dismissed date words even when the model removes them (item 7)', () => {
    const { by, ctx } = day()
    const todo = by('Задачи')
    const title = 'Позвонить маме завтра в 10'
    const d = readModel({ kind: 'record', items: [item('Позвонить маме', todo.id, { date: TOMORROW, time: '10:00' })] }, title, '', ctx({ noModelDue: title }))
    expect(d[0]!.due).toBeNull()
    expect(d[0]!.text).toBe(title)
  })

  it('keeps the chosen page, accepted properties and view day alongside dismissed words', () => {
    const { by, ctx } = day()
    const page = by('Задачи')
    page.props.push({ id: 'price', name: 'Цена', type: 'number', unit: '₽' }, { id: 'link', name: 'Билет', type: 'url' })
    const text = 'Поезд завтра в 07:30 550 ₽'
    const link = 'https://tickets.test/Train'
    const title = `${text} ${link}`
    const answer = item('Поезд', null, { date: TOMORROW, time: '7:30', note: 'Вагон 2', values: { price: '550' }, dateParts: ['завтра в 07:30'] })
    for (const split of [true, false]) {
      const options = ctx({ today: true, place: { pageId: page.id, by: 'user' }, split, noModelDue: title })
      const drafts = readModel({ kind: 'record', items: [answer] }, title, '', options)
      expect(drafts).toMatchObject([{
        pageId: page.id, by: 'user', text, due: { date: '2026-10-19' },
        note: split ? 'Вагон 2' : '', values: { price: 550, link }
      }])
    }
  })

  it('accepts only model-supplied dates even when the title names a day', () => {
    const { ctx } = day()
    const one = item('Позвонить', null)
    const dated = item('Позвонить', null, { date: TOMORROW })
    const title = 'Позвонить завтра'
    expect(readModel({ kind: 'record', items: [one] }, title, '', ctx())[0]?.due).toBeNull()
    expect(readModel({ kind: 'record', items: [{ ...dated, time: '10:00' }] }, title, '', ctx())[0]?.due).toEqual({ date: TOMORROW, time: '10:00' })
    expect(readModel({ kind: 'record', items: [dated] }, 'Позвонить', '', ctx())[0]?.due).toEqual({ date: TOMORROW })
    expect(readModel({ kind: 'record', items: [one] }, 'Позвонить', '', ctx())[0]?.due).toBeNull()
    expect(readModel({ kind: 'record', items: [one, item('Письмо', null)] }, title + ', письмо', '', ctx()).map(d => d.due)).toEqual([null, null])
  })

  it('clears a model-only date for this title alone and falls back to the view day', () => {
    const { ctx } = day()
    const options = ctx({ day: '2026-10-24', noModelDue: 'Позвонить' })
    const answer = item('Позвонить', null, { date: TOMORROW, time: '10:00' })
    const due = (title: string) => readModel({ kind: 'record', items: [answer] }, title, '', options)[0]?.due
    expect(due('Позвонить')).toEqual({ date: options.day })
    expect(due('Позвонить маме')).toEqual({ date: TOMORROW, time: '10:00' })
  })
})

describe('Главная\'s cards (main flow, item 17)', () => {
  function week() {
    const { pages, by } = day()
    const todo = by('Задачи')
    const shop = by('Покупки')
    const today = pages.find(p => p.kind === 'today')!
    // Written from Главная's field after the first open
    let at = NOW + 60_000
    const rec = (page: Page, text: string, due: Rec['due'] = null, extra: Partial<Rec> = {}) => newRecord({ pageId: page.id, text, due, addedAt: at++, via: 'chat', ...extra })
    const records = [
      ...['Молоко', 'Хлеб', 'Яйца', 'Сыр', 'Кофе', 'Порошок для стирки'].map(t => rec(shop, t)),
      rec(todo, 'Позвонить маме', { date: TOMORROW, time: '10:00' }),
      rec(todo, 'Забрать посылку', { date: '2026-10-19', time: '19:00' }),
      rec(todo, 'Оплатить интернет', { date: '2026-10-19' }),
      rec(todo, 'Записаться к стоматологу')
    ]
    return { todo, shop, today, records, by }
  }

  it('says what is in a page: dated first by day and time, then the newest; the open count on the right', () => {
    const { todo, shop, today, records } = week()
    const of = (p: Page) => records.filter(r => r.pageId === p.id)
    expect(cardLine(todo, of(todo), NOW, records)).toMatchObject({
      line: '19:00 Забрать посылку, Оплатить интернет, завтра 10:00 Позвонить маме, Записаться к стоматологу',
      open: 4,
      isNew: true
    })
    expect(cardLine(today, [], NOW, records)).toMatchObject({ line: '19:00 Забрать посылку, Оплатить интернет', open: 2, late: 0 })
    expect(cardLine(shop, of(shop), NOW, records)).toMatchObject({ line: 'Порошок для стирки, Кофе, Сыр, Яйца, Хлеб, Молоко', open: 6 })
  })

  it('invites practice only on the untouched first-run example', () => {
    for (const desk of [true, false]) {
      const { pages, records } = firstRun(NOW, desk)
      const page = pages.find(p => p.id === records[0]!.pageId)!
      const line = cardLine(page, records, NOW)
      expect(line).toMatchObject({ line: 'Попробуйте на примере', open: 7 })
      expect(cardLine(page, records, NOW, [], true).line).toBe('')
      expect(cardLine(page, [...records, newRecord({ pageId: page.id, text: 'Моя запись' })], NOW).line).toContain('Моя запись')
      expect(cardLine({ ...page, updatedAt: NOW }, records, NOW).line).toContain(records[0]!.text)
      expect(cardLine({ ...page, views: page.views.slice(0, 1) }, records, NOW).line).toContain(records[0]!.text)
      expect(records[0]!.text).toContain('Купить лимон')
      expect(docText(bodyOf(records[0]))).toContain(desk ? 'Новая запись' : 'поле внизу')
    }
  })

  it('summarises only open records in the first collecting view and keeps undated ones separate', () => {
    const { todo, records, by } = week()
    const page = by('Идеи')
    page.views[0] = { ...page.views[0]!, from: 'pick', pages: [todo.id] }
    records.push(newRecord({ pageId: todo.id, text: 'Вчера', due: { date: '2026-10-18' } }))
    expect(cardLine(page, [], NOW, records)).toMatchObject({
      line: '1 просрочено · 2 сегодня · 1 позже · 1 без срока', open: 5, late: 0
    })
    expect(cardLine(page, [], NOW, records, true)).toMatchObject({ line: '', open: 5 })
    expect(cardLine(page, [], NOW, [])).toMatchObject({ line: '', open: null })
  })

  it('keeps the typed order inside one send (acceptance 1)', () => {
    const { shop } = week()
    // As the field files a send: one time for all, the first typed on top of the page
    const sent = ['Молоко', 'Хлеб', 'Яйца'].map((text, i) => newRecord({ pageId: shop.id, text, addedAt: NOW + 1000, order: i - 3, via: 'chat' }))
    expect(cardLine(shop, [...sent].reverse(), NOW, sent).line).toBe('Молоко, Хлеб, Яйца')
  })

  it('drops a ticked record, and the dot goes once the page is opened', () => {
    const { shop, records } = week()
    const own = records.filter(r => r.pageId === shop.id).map(r => r.text === 'Молоко' ? { ...r, done: true } : r)
    const card = cardLine(shop, own, NOW, records)
    expect(card.open).toBe(5)
    expect(card.line).not.toContain('Молоко')
    expect(cardLine({ ...shop, seenAt: NOW + 120_000 }, own, NOW, records).isNew).toBe(false)
  })

  it('shows an empty page as its name alone, and a page of text its first line', () => {
    const { by } = day()
    expect(cardLine(by('Идеи'), [], NOW)).toEqual({ line: '', open: null, isNew: false, late: 0 })
    const trip: Page = { ...by('Идеи'), body: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Билеты взять до 1 ноября' }] }] } as Page['body'] }
    expect(cardLine(trip, [], NOW)).toMatchObject({ line: 'Билеты взять до 1 ноября', open: null })
  })

  it('is not new for a record written on its own page', () => {
    const { shop } = week()
    const own = [newRecord({ pageId: shop.id, text: 'Сыр', addedAt: NOW, via: 'manual' })]
    expect(cardLine({ ...shop, seenAt: NOW - 1000 }, own, NOW).isNew).toBe(false)
  })
})
