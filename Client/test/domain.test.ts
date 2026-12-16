import { describe, expect, it } from 'vitest'
import { dayAim, formatDue, formatDueLong, formatAdded } from '~/domain/dates'
import { cleanRecordText, dropPrefix, parseDue, parseQty, splitItems, splitParts } from '~/domain/parse'
import { plural, lowerFirst, genitive } from '~/domain/text'
import { demo } from '~/domain/seed'
import { newPage, newRecord } from '~/domain/factory'
import { pageSubline, recordSummary } from '~/domain/summary'
import { classify, guessOption, pageNamed } from '~/domain/rules'
import { recent } from '~/domain/search'
import { applyView, boardProp, computeViewSummary, filterRecords, noValueLabel } from '~/domain/views'
import { canCreate, convertValues, formatValue, nextColor, optionColor, optionOf, orderFromListed, propKeys, propList, readDate, readNumber, readNumberInput, stepNumberValue } from '~/domain/props'
import { findGlyphs, pageColor } from '~/domain/look'
import { applyTemplate, DONE_VIEW, listView, readPage, TEMPLATES } from '~/domain/templates'
import { GLYPH_WORDS, GLYPHS, PAGE_COLORS } from '~/domain/types'
import type { PropDef } from '~/domain/types'
import { toMarkdown, parseSnapshot, toJSON, type Snapshot } from '~/domain/export'

// Sunday 19 October 2026, 9:14: the moment of the mockups
const NOW = new Date(2026, 9, 19, 9, 14).getTime()
const settings: Snapshot['settings'] = {
  model: 'fast', rulesFirst: true, aiRoute: true, aiSplit: true, aiDepartment: true, aiIcon: true,
  homeRows: 'summary', dismissed: [], folded: []
}

/** The demo as the app shows it: what is in Корзина is left out */
function liveDemo() {
  const d = demo(NOW)
  const pages = d.pages.filter(p => !p.deletedAt)
  const ids = new Set(pages.map(p => p.id))
  return { ...d, pages, records: d.records.filter(r => !r.deletedAt && ids.has(r.pageId)) }
}

describe('dates', () => {
  it('writes dates the way the interface does', () => {
    expect(formatDue({ date: '2026-10-19', time: '10:00' }, NOW)).toBe('сегодня, 10:00')
    expect(formatDue({ date: '2026-10-18' }, NOW)).toBe('вчера')
    expect(formatDue({ date: '2026-10-25' }, NOW)).toBe('вс, 25 окт')
    expect(formatDue({ date: '2026-10-21' }, NOW)).toBe('ср, 21 окт')
    expect(formatDue({ date: '2026-12-12' }, NOW)).toBe('12 дек')
    expect(formatDue({ date: '2027-05-18' }, NOW)).toBe('18 мая 2027')
    expect(formatDueLong({ date: '2027-05-18' }, NOW)).toBe('18 мая 2027 · через 7 месяцев')
    // «Добавлено» is when, never from where (main flow, item 13)
    expect(formatAdded(new Date(2026, 9, 19, 8, 40).getTime(), NOW)).toBe('сегодня, 8:40')
  })

  it('names the calendar\'s selected day for the composer (v22, G6)', () => {
    expect(['2026-10-19', '2026-10-20', '2026-10-25', '2026-11-05', '2027-01-04'].map(d => `Запись на ${dayAim(d, NOW)}`))
      .toEqual(['Запись на сегодня', 'Запись на завтра', 'Запись на вс, 25 окт', 'Запись на чт, 5 ноя', 'Запись на пн, 4 янв 2027'])
  })
})

describe('parse', () => {
  it('finds dates and times', () => {
    expect(parseDue('позвонить стоматологу сегодня в 10', NOW)).toEqual({ due: { date: '2026-10-19', time: '10:00' }, rest: 'позвонить стоматологу' })
    expect(parseDue('пробежка в 7', NOW).due).toEqual({ date: '2026-10-19', time: '19:00' })
    expect(parseDue('встреча в 7 утра', NOW).due).toEqual({ date: '2026-10-20', time: '7:00' })
    expect(parseDue('встреча в 7 вечера', NOW).due).toEqual({ date: '2026-10-19', time: '19:00' })
    expect(parseDue('встреча в 7:30 вечера', NOW).due).toEqual({ date: '2026-10-19', time: '19:30' })
    expect(parseDue('Поезд завтра 7:30 вечера', NOW)).toEqual({ due: { date: '2026-10-20', time: '19:30' }, rest: 'Поезд' })
    expect(parseDue('поезд 7:30', NOW)).toEqual({ due: { date: '2026-10-20', time: '7:30' }, rest: 'поезд' })
    expect(parseDue('вернуть книгу в субботу', NOW)).toEqual({ due: { date: '2026-10-24' }, rest: 'вернуть книгу' })
    expect(parseDue('записаться на забег до 1 ноября', NOW)).toEqual({ due: { date: '2026-11-01' }, rest: 'записаться на забег' })
    expect(parseDue('оплатить через неделю', NOW).due).toEqual({ date: '2026-10-26' })
    expect(parseDue('хлеб', NOW)).toEqual({ due: null, rest: 'хлеб' })
  })
  it('reads quantities and lists', () => {
    expect(parseQty('молоко 2 л')).toEqual({ qty: '2 л', rest: 'молоко' })
    expect(parseQty('сыр 300 грамм')).toEqual({ qty: '300 г', rest: 'сыр' })
    expect(splitItems('молоко, яйца и сыр')).toEqual(['Молоко', 'Яйца', 'Сыр'])
    expect(splitItems('купить молоко и хлеб')).toEqual(['Молоко', 'Хлеб'])
    expect(splitItems('надо взять сыр')).toEqual(['Сыр'])
  })
  it('splits a send on commas, semicolons and new lines, but not «2,5 л» (v22, U3)', () => {
    expect(splitParts('сыр, позвонить бабушке')).toEqual(['сыр', 'позвонить бабушке'])
    expect(splitParts('молоко 2,5 л; хлеб\nсыр')).toEqual(['молоко 2,5 л', 'хлеб', 'сыр'])
    expect(splitItems('молоко 2,5 л, яйца')).toEqual(['Молоко 2,5 л', 'Яйца'])
  })
  it('keeps the text as typed, drops only a routing prefix (v22, U11)', () => {
    expect(cleanRecordText('где паспорт?')).toBe('Где паспорт?')
    expect(cleanRecordText('позвонить в ЖЭК!,')).toBe('Позвонить в ЖЭК!')
    expect(dropPrefix('идея: сервис для обмена книгами')).toBe('сервис для обмена книгами')
  })
  it('agrees numbers and keeps abbreviations', () => {
    expect(plural(1, ['дело', 'дела', 'дел'])).toBe('дело')
    expect(plural(3, ['дело', 'дела', 'дел'])).toBe('дела')
    expect(plural(11, ['дело', 'дела', 'дел'])).toBe('дел')
    expect(lowerFirst('ДР маме')).toBe('ДР маме')
    expect(lowerFirst('Хлеб')).toBe('хлеб')
  })
})

describe('demo summaries match the spec', () => {
  const d = liveDemo()
  const page = (title: string) => d.pages.find(p => p.title === title)!
  const top = (title: string) => d.records.filter(r => r.pageId === page(title).id && !r.parentId)

  it('record summary', () => {
    const marathon = d.records.find(r => r.text === 'Полумарафон к маю')!
    expect(recordSummary(d.records.filter(r => r.parentId === marathon.id), NOW)).toEqual({
      lead: '3 из 6',
      names: 'дальше пробежка 6 км, 19:00',
      more: 0
    })
  })

  it('page sub-lines', () => {
    expect(pageSubline(page('Покупки'), top('Покупки'), NOW)).toBe('8 записей · 2 заканчиваются')
    expect(pageSubline(page('Задачи'), top('Задачи'), NOW)).toBe('3 записи · 1 просрочено')
    expect(pageSubline(page('Входящие'), top('Входящие'), NOW)).toBe('2 записи')
    expect(pageSubline(page('Сегодня'), [], NOW, d.records)).toBe('3 дела со всех страниц · 1 просрочено')
  })

  it('a row a tick is taking out stays only in the views it fit before the tick, then leaves (Josh 28 Oct, 12)', () => {
    const p = page('Покупки')
    const [buy, stock, bought] = ['Купить', 'Запасы', 'Куплено'].map(n => p.views.find(v => v.name === n)!)
    const recs = top('Покупки').map(r => r.text === 'Молоко' ? { ...r, done: true, tickedAt: NOW } : r)
    const milk = recs.find(r => r.text === 'Молоко')!
    const names = (v: typeof buy, leaving?: Record<string, boolean>) => applyView(p, recs, v!, NOW, leaving).flatMap(g => g.records.map(r => r.text))
    // While it leaves: struck on «Купить», not yet on «Куплено», never on «Запасы»
    const going = { [milk.id]: false }
    expect(names(buy, going)).toContain('Молоко')
    expect(names(bought, going)).not.toContain('Молоко')
    expect(names(stock, going)).not.toContain('Молоко')
    // Once it has left: only on «Куплено»
    expect(names(buy)).not.toContain('Молоко')
    expect(names(bought)).toContain('Молоко')
  })

  it('groups «Купить» by Отдел in department order when grouping is enabled', () => {
    const p = page('Покупки')
    const dept = p.props.find(prop => prop.name === 'Отдел')!
    const groups = applyView(p, top('Покупки'), { ...p.views[0]!, groupBy: dept.id }, NOW)
    expect(groups.map(g => g.label)).toEqual(['Без отдела', 'Хлеб и выпечка', 'Молочное', 'Овощи и фрукты', 'Бытовая химия'])
    expect(groups[0]!.records.map(r => r.text)).toEqual(expect.arrayContaining(['Яблоки', 'Туалетная бумага']))
    expect(groups[0]!.records).toHaveLength(2)
    expect(groups[2]!.records.map(r => r.text)).toEqual(['Молоко', 'Сыр', 'Яйца'])
  })

  it('uses the first select only as a board fallback, including after a field changes type', () => {
    const text: PropDef = { id: 'text', type: 'text', name: 'Адрес' }
    const first: PropDef = { id: 'first', type: 'select', name: 'Этап', options: [] }
    const second: PropDef = { ...first, id: 'second', name: 'Отдел' }
    const p = { ...page('Входящие'), props: [text, first, second] }
    expect(boardProp(p, null)).toBe(first)
    expect(boardProp(p, 'removed')).toBe(first)
    expect(boardProp(p, text.id)).toBe(first)
    expect(boardProp(p, second.id)).toBe(second)
    expect(boardProp(p, 'due')).toBeUndefined()
    expect(boardProp({ ...p, props: [text] }, null)).toBeUndefined()
    expect(applyView(p, top('Входящие'), listView('Список'), NOW).map(g => g.key)).toEqual(['all'])
  })

  it('includes only the low demo stocks in «Купить»', () => {
    const p = page('Покупки')
    const left = p.props.find(prop => prop.name === 'Осталось')!
    const norm = p.props.find(prop => prop.name === 'Норма')!
    const recs = top('Покупки')
    const stocks = ['Яблоки', 'Туалетная бумага', 'Куриная грудка', 'Макароны'].map(text => recs.find(r => r.text === text)!)
    expect(stocks.map(r => [r.text, r.values[left.id], r.values[norm.id]])).toEqual([
      ['Яблоки', 0, 3], ['Туалетная бумага', 1, 2], ['Куриная грудка', 2, 1], ['Макароны', 3, 1]
    ])
    const buy = p.views.find(v => v.name === 'Купить')!
    const names = applyView(p, recs, buy, NOW).flatMap(g => g.records.map(r => r.text))
    expect(names).toEqual(expect.arrayContaining(['Яблоки', 'Туалетная бумага']))
    expect(names).not.toContain('Куриная грудка')
    expect(names).not.toContain('Макароны')
  })

  it('shows stock in «Купить» whenever amount is strictly below a positive norm', () => {
    const p = page('Покупки')
    const left = p.props.find(prop => prop.name === 'Осталось')!
    const norm = p.props.find(prop => prop.name === 'Норма')!
    const apple = top('Покупки').find(r => r.text === 'Яблоки')!
    const stock = (amount: number, target: number) => ({ ...apple, values: { ...apple.values, [left.id]: amount, [norm.id]: target } })
    const buy = p.views.find(v => v.name === 'Купить')!
    const shown = (amount: number, target: number) => applyView(p, [stock(amount, target)], buy, NOW).flatMap(g => g.records)
    expect(shown(0, 1)).toHaveLength(1)
    expect(shown(1, 2)).toHaveLength(1)
    expect(shown(0.5, 2)).toHaveLength(1)
    expect(shown(2, 3)).toHaveLength(1)
    expect(shown(1, 1)).toHaveLength(0)
    expect(shown(0.5, 0.5)).toHaveLength(0)
    expect(shown(0, 0)).toHaveLength(0)
  })

  it('search groups recent things', () => {
    expect(recent(d.pages, d.records, NOW).map(g => g.label)).toEqual(['Открыто сегодня', 'На этой неделе', 'Раньше'])
  })

  it('export keeps everything readable and round-trips JSON', () => {
    const md = toMarkdown(d.pages, d.records, d.sections, NOW)
    expect(md).toContain('### Покупки')
    expect(md).toContain('- [ ] Молоко · Отдел: Молочное, Количество: 2 л')
    expect(md).toContain('  - [ ] Взять два десятка, если будет скидка')
    const json = toJSON({ ...d, settings, learned: {} }, NOW)
    expect(json).not.toContain('apiKey')
    expect(parseSnapshot(json).pages).toHaveLength(d.pages.length)
    expect(() => parseSnapshot('{"a":1}')).toThrow('Это не файл экспорта Cerulean')
  })
})

describe('words and lists', () => {
  it('names a board column without a value', () => {
    expect(genitive('Статус')).toBe('статуса')
    expect(genitive('Отдел')).toBe('отдела')
    expect(genitive('Стадия')).toBe('стадии')
  })
})

describe('simple rules', () => {
  const d = liveDemo()
  const id = (title: string) => d.pages.find(p => p.title === title)!.id
  it('files clear lines', () => {
    expect(classify('кефир', d.pages).pageId).toBe(id('Покупки'))
    expect(classify('молоко, яйца, сыр', d.pages).pageId).toBe(id('Покупки'))
    expect(classify('позвонить стоматологу сегодня в 10', d.pages).pageId).toBe(id('Задачи'))
    expect(classify('вызвать сантехника', d.pages).pageId).toBe(id('Дела по дому'))
    expect(classify('прочитать «Мастер и Маргарита»', d.pages).pageId).toBe(id('Книги'))
    // A typed prefix names the page over a topic word of another one
    expect(classify('идея: сад на балконе', d.pages).pageId).toBe(id('Идеи'))
    expect(classify('цель: купить велосипед', d.pages).pageId).toBe(id('Цели'))
  })
  it('leaves unclear lines unfiled', () => {
    const r = classify('подарок маме на др', d.pages, {})
    expect(r.pageId).toBeNull()
  })
  it('files calls and payments to Задачи (U5)', () => {
    expect(classify('позвонить маме', d.pages).pageId).toBe(id('Задачи'))
    expect(classify('оплатить интернет', d.pages).pageId).toBe(id('Задачи'))
  })
  it('returns null when no matching page exists (U5)', () => {
    const shop = d.pages.find(p => p.title === 'Покупки')!
    const r = classify('позвонить маме', [shop], {})
    expect(r.pageId).toBeNull()
  })
  it('learns from a move', () => {
    const r = classify('подарок маме на др', d.pages, { подар: id('Идеи'), маме: id('Идеи') })
    expect(r.pageId).toBe(id('Идеи'))
  })
  it('guesses shopping department option', () => {
    const p = d.pages.find(x => x.title === 'Покупки')!
    const dept = p.props.find(x => x.name === 'Отдел')!
    expect(dept.options!.find(o => o.id === guessOption('батон', dept))!.name).toBe('Хлеб и выпечка')
  })
  it('finds a page by its name in any case', () => {
    const gifts = { ...d.pages.find(p => p.title === 'Идеи')!, id: 'gifts', title: 'Подарки' }
    const pages = [...d.pages, gifts]
    expect(pageNamed(' подарки ', pages)?.id).toBe('gifts')
    expect(pageNamed('Подарки', d.pages)).toBeUndefined()
    expect(pageNamed('Входящие', d.pages)).toBeUndefined()
  })
})

describe('properties (v22 item 30)', () => {
  const d = liveDemo()
  const shop = d.pages.find(p => p.title === 'Покупки')!
  const [qty, dept, left, norm] = ['Количество', 'Отдел', 'Осталось', 'Норма'].map(name => shop.props.find(p => p.name === name)!) as [PropDef, PropDef, PropDef, PropDef]
  let n = 0
  const id = () => `n${++n}`

  it('lists the own properties, then Срок and Заметка; a «Норма» goes with its number', () => {
    expect(propList(shop).map(p => p.name)).toEqual(['Отдел', 'Количество', 'Осталось', 'Срок', 'Заметка'])
    expect(propList(shop).filter(p => p.builtin).map(p => p.key)).toEqual(['due', 'note'])
    expect(propList(shop, { norms: true }).map(p => p.name)).toContain('Норма')
    expect(orderFromListed(shop, ['due', left.id, qty.id, dept.id, 'note'])).toEqual(['due', left.id, norm.id, qty.id, dept.id, 'note'])
  })

  it('puts a new property after the own ones, wherever Срок and Заметка are', () => {
    const extra: PropDef = { id: 'x', name: 'Магазин', type: 'text' }
    const order = ['due', qty.id, dept.id, left.id, norm.id, 'note']
    expect(propKeys({ ...shop, props: [...shop.props, extra], propOrder: order })).toEqual(['due', qty.id, dept.id, left.id, norm.id, 'x', 'note'])
    expect(propKeys({ ...shop, props: [extra], propOrder: ['note', 'due'] })).toEqual(['x', 'note', 'due'])
    // A page from before v22 has no order: own ones, Срок, Заметка
    expect(propKeys({ ...shop, propOrder: undefined })).toEqual([dept.id, qty.id, left.id, norm.id, 'due', 'note'])
  })

  it('turns text into options and back, keeping the options and their colours aside', () => {
    const text: PropDef = { id: 'p', name: 'Магазин', type: 'text' }
    const toSelect = convertValues(text, 'select', [['a', 'Лента'], ['b', 'лента'], ['c', 'Ашан'], ['d', null]], NOW, id)
    expect(toSelect.prop.options!.map(o => o.name)).toEqual(['Лента', 'Ашан'])
    expect(toSelect.prop.options!.every(o => o.color)).toBe(true)
    const [lenta, ashan] = toSelect.prop.options!
    expect([...toSelect.values]).toEqual([['a', lenta!.id], ['b', lenta!.id], ['c', ashan!.id]])
    expect(toSelect.dropped).toEqual([])
    const back = convertValues(toSelect.prop, 'text', [['a', lenta!.id]], NOW, id)
    expect(back.values.get('a')).toBe('Лента')
    expect(back.prop).toMatchObject({ type: 'text', stash: toSelect.prop.options })
    expect(back.prop.options).toBeUndefined()
    const again = convertValues(back.prop, 'select', [['a', 'Лента']], NOW, id)
    expect(again.prop.options).toEqual(toSelect.prop.options)
    expect(again.prop.stash).toBeUndefined()
    expect(again.values.get('a')).toBe(lenta!.id)
  })

  it('reads a whole signed decimal with an optional exponent in an explicit number field', () => {
    for (const [text, value] of [
      ['1e3', 1000], ['1,5', 1.5], ['.5', 0.5], ['+2', 2], ['2.', 2], ['0', 0],
      ['-1', -1], ['−1', -1], [' 1,5E-2 ', 0.015], ['1e308', 1e308]
    ] as const) expect(readNumberInput(text)).toBe(value)
    for (const empty of ['', '  ']) expect(readNumberInput(empty)).toBeNull()
    for (const invalid of ['1e309', '0x10', 'NaN', '1,2,3', '2 л', '1e', '1 000', '.']) {
      expect(readNumberInput(invalid)).toBeUndefined()
    }
    expect(stepNumberValue(readNumberInput('1e3'), 1)).toBe(1001)
  })

  it.each([['1e3', 1000], ['1e308', 1e308]] as const)('filters and sums %s after a JSON round trip', (input, expected) => {
    const view = listView('Список', { filter: [{ field: 'price', op: 'gt', value: readNumberInput('9e2')! }] })
    const page = newPage({ props: [{ id: 'price', type: 'number', name: 'Цена' }], views: [view] })
    const records = [input, '1,5'].map(text =>
      newRecord({ pageId: page.id, text, values: { price: readNumberInput(text)! } }))
    const json = toJSON({ pages: [page], records, sections: [], entries: [], settings, learned: {} })
    const copy = parseSnapshot(json)
    const [reopened] = copy.pages
    const visible = filterRecords(copy.records, reopened!.views[0]!)
    expect(visible.map(r => r.values.price)).toEqual([expected])
    const sum = computeViewSummary(reopened!, visible, { propId: 'price', op: 'sum' })
    expect(sum?.value).toBe(expected)
    if (expected === 1000) expect(sum?.formatted).toMatch(/^1\s000$/)
  })

  it('keeps decimal-only parsing for automatic values and type changes', () => {
    expect(readNumber(' -2,5 ')).toBe(-2.5)
    expect(readNumber(' 0.25 ')).toBe(0.25)
    for (const invalid of ['0x10', '1e3', '9'.repeat(309)]) expect(readNumber(invalid)).toBeNull()
    expect(convertValues(qty, 'number', [['a', '1e3']], NOW, id).dropped).toEqual(['a'])
  })

  it('does not overflow when stepping a large finite counter', () => {
    expect(stepNumberValue(1e308, 1)).toBeNull()
    expect(stepNumberValue(-1e308, -1)).toBeNull()
  })

  it('keeps numbers and dates that read as such and drops the rest', () => {
    const toNumber = convertValues(qty, 'number', [['a', '2 л'], ['b', '2,5'], ['c', '10'], ['d', '-3']], NOW, id)
    expect([...toNumber.values]).toEqual([['a', null], ['b', 2.5], ['c', 10], ['d', -3]])
    expect(toNumber.dropped).toEqual(['a'])
    const toText = convertValues(left, 'text', [['a', 10], ['b', 2.5]], NOW, id)
    expect([...toText.values.values()]).toEqual(['10 шт', '2,5 шт'])
    expect(toText.prop.unit).toBeUndefined()
    const when: PropDef = { id: 'w', name: 'Когда', type: 'text' }
    const toDate = convertValues(when, 'date', [['a', 'завтра'], ['b', '2026-11-02'], ['c', 'купить завтра'], ['d', 'когда-нибудь']], NOW, id)
    expect([...toDate.values]).toEqual([['a', '2026-10-20'], ['b', '2026-11-02'], ['c', null], ['d', null]])
    expect(toDate.dropped).toEqual(['c', 'd'])
    expect(convertValues(toDate.prop, 'text', [['b', '2026-11-02']], NOW, id).values.get('b')).toBe(formatValue(toDate.prop, '2026-11-02', NOW))
    expect(readNumber('1 000')).toBeNull()
    expect(readDate('2026-11-02', NOW)).toBe('2026-11-02')
  })

  it('writes a value the way the record page shows it', () => {
    expect(formatValue(dept, dept.options![1]!.id, NOW)).toBe('Молочное')
    expect(formatValue(left, 2.5, NOW)).toBe('2,5 шт')
    expect(formatValue(qty, '', NOW)).toBe('')
  })

  it('creates any property with a non-empty name (Select options can be added inline)', () => {
    expect(canCreate({ name: ' ', type: 'text', options: [] })).toBe(false)
    expect(canCreate({ name: 'Магазин', type: 'text', options: [] })).toBe(true)
    expect(canCreate({ name: 'Магазин', type: 'select', options: [] })).toBe(true)
    expect(canCreate({ name: 'Магазин', type: 'select', options: [{ id: 'o', name: ' ' }] })).toBe(true)
    expect(canCreate({ name: 'Магазин', type: 'select', options: [{ id: 'o', name: 'Лента' }] })).toBe(true)
  })

  it('gives each option a colour: its own, else one by its place', () => {
    expect(dept.options!.map(o => optionColor(dept.options!, o))).toEqual(['yellow', 'blue', 'green', 'pink', 'brown', 'purple', 'gray'])
    expect(optionColor([{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }], { id: 'b', name: 'B' })).toBe(PAGE_COLORS[1])
    expect(nextColor([{ id: 'a', name: 'A', color: PAGE_COLORS[0] }])).toBe(PAGE_COLORS[1])
  })

  it('names the group without a value in the genitive, or in quotes', () => {
    const label = (name: string) => noValueLabel({ id: 'p', name, type: 'select' })
    expect(['Отдел', 'Статус', 'Стадия', 'Норма', 'Количество', 'Время', 'Цель'].map(label))
      .toEqual(['Без отдела', 'Без статуса', 'Без стадии', 'Без нормы', 'Без количества', 'Без времени', 'Без цели'])
    expect(['Тип связи', 'Осталось', 'Новое', ''].map(label)).toEqual(['Без «Тип связи»', 'Без «Осталось»', 'Без «Новое»', 'Без значения'])
  })

  it('puts «Без отдела» first, and only while a record is in it', () => {
    const recs = d.records.filter(r => r.pageId === shop.id && !r.parentId)
    const view = { ...shop.views[0]!, groupBy: dept.id }
    const dairy = dept.options!.find(o => o.name === 'Молочное')!.id
    const assigned = recs.map(r => r.values[dept.id] == null ? { ...r, values: { ...r.values, [dept.id]: dairy } } : r)
    const loose = assigned.map(r => r.text === 'Хлеб' ? { ...r, values: { ...r.values, [dept.id]: null } } : r)
    expect(applyView(shop, loose, view, NOW).map(g => g.label)).toEqual(['Без отдела', 'Молочное', 'Овощи и фрукты', 'Бытовая химия'])
    expect(applyView(shop, loose, view, NOW)[0]!.records.map(r => r.text)).toEqual(['Хлеб'])
    expect(applyView(shop, assigned, view, NOW).map(g => g.label)).toEqual(['Хлеб и выпечка', 'Молочное', 'Овощи и фрукты', 'Бытовая химия'])
  })
})

describe('v23 look: option pills, page colours, icons, «Сделано»', () => {
  it('a «Выбор» value reads as its pill: name and colour, older options by position', () => {
    const prop: PropDef = { id: 'p', name: 'Статус', type: 'select', options: [{ id: 'a', name: 'Надо', color: 'pink' }, { id: 'b', name: 'В процессе' }] }
    expect(optionOf(prop, 'a')).toEqual({ name: 'Надо', color: 'pink' })
    expect(optionOf(prop, 'b')).toEqual({ name: 'В процессе', color: PAGE_COLORS[1] })
    expect(optionOf(prop, null)).toBeNull()
    expect(optionOf(prop, 'gone')).toBeNull()
    expect(optionOf({ id: 'q', name: 'Количество', type: 'text' }, 'a')).toBeNull()
  })

  it('a page has no colour until one is chosen; the old grey and system pages read as none', () => {
    const d = liveDemo()
    const colored = d.pages.filter(p => pageColor(p)).map(p => [p.title, pageColor(p)])
    expect(colored).toEqual([['Покупки', 'green'], ['Книги', 'purple']])
    expect(pageColor({ kind: 'page', color: 'gray' })).toBeNull()
    expect(pageColor({ kind: 'page', color: 'teal' })).toBe('teal')
    expect(pageColor({ kind: 'inbox', color: 'blue' })).toBeNull()
    for (const t of TEMPLATES) expect(applyTemplate(d.pages.find(p => p.title === 'Идеи')!, t.key)).not.toHaveProperty('color')
  })

  it('«Значок и цвет» offers the specified icons that Russian words find', () => {
    const icons = [
      'basket', 'check', 'home', 'bulb', 'flag', 'target', 'book', 'gift', 'cal', 'calweek', 'doc', 'bag',
      'car', 'plane', 'phone', 'pill', 'paw', 'plant', 'tree', 'roller', 'tool', 'key', 'cup', 'money',
      'stroller', 'music', 'camera', 'heart', 'gym', 'work', 'pin', 'film', 'sun', 'study', 'globe', 'food', 'moon', 'hills'
    ]
    expect(GLYPH_WORDS.map(([glyph]) => glyph)).toEqual(icons)
    for (const [g] of GLYPH_WORDS) expect(GLYPHS[g]).toBeTruthy()
    expect(findGlyphs('').map(x => x.glyph)).toEqual(icons)
    expect(findGlyphs('маш').map(x => x.name)).toEqual(['Машина'])
    expect(findGlyphs('  Дом ').map(x => x.glyph)).toEqual(['home'])
    expect(findGlyphs('ремонт').map(x => x.glyph)).toEqual(['home', 'car', 'roller', 'tool'])
    expect(findGlyphs('дерев').map(x => x.glyph)).toEqual(['tree'])
    expect(findGlyphs('валик').map(x => x.glyph)).toEqual(['roller'])
    expect(findGlyphs('елка')).toEqual([])
    expect(findGlyphs('учеба').map(x => x.glyph)).toEqual(['book', 'study'])
  })

  it('the done view is «Сделано»; a stored «Готово» reads so with no step over the data', () => {
    expect(TEMPLATES.find(t => t.key === 'todo')!.views([]).map(v => v.name)).toEqual(['Список', 'Календарь', DONE_VIEW])
    expect(liveDemo().pages.flatMap(p => p.views.map(v => v.name))).not.toContain('Готово')
    const page = liveDemo().pages.find(p => p.title === 'Цели')!
    const old = { ...page, views: [listView('Список'), listView('Готово', { filter: [{ field: 'done', op: 'is', value: true }] })] }
    expect(readPage(old).views.map(v => v.name)).toEqual(['Список', 'Сделано'])
    expect(readPage(page)).toBe(page)
    // A view the user named «Готово» with other rules keeps its name
    const own = { ...page, views: [listView('Готово', { filter: [{ field: 'done', op: 'is', value: true }, { field: 'due', op: 'notEmpty' }] })] }
    expect(readPage(own).views[0]!.name).toBe('Готово')
  })
})
