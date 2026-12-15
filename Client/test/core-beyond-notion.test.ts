import { describe, expect, it } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import type { BodyDoc, Page, Rec, ViewDef } from '~/domain/types'
import { addMonths, formatRepeat, monthGrid, nextRepeatDate } from '~/domain/dates'
import { readDue } from '~/domain/parse'
import { computeViewSummary, filterRecords, matchesQuery, sortRecords } from '~/domain/views'
import { search } from '~/domain/search'
import { extractCapture } from '~/domain/capture'
import { canDistill, distillOffline } from '~/domain/distill'
import { promptInput, readDistillResult, readResult, readTriageResult } from '~/domain/prompt'
import { readModel } from '~/domain/auto'
import { parseFile } from '~/domain/bucket'
import { isPlainDoneView } from '~/domain/migrate'
import { listView } from '~/domain/templates'
import { newPage, newRecord } from '~/domain/factory'
import { useDataStore } from '~/stores/data'

// Monday 2026-10-19 10:00 local
const NOW = new Date(2026, 9, 19, 10, 0).getTime()

function makePage(patch: Partial<Page> = {}): Page {
  return newPage({
    id: 'p1',
    title: 'Расходы',
    kind: 'page',
    description: 'Личные траты и покупки',
    hasDone: true,
    props: [
      { id: 'price', name: 'Сумма', type: 'number', unit: '₽' },
      { id: 'link', name: 'Ссылка', type: 'url' },
      { id: 'urgent', name: 'Важно', type: 'checkbox' },
      { id: 'cat', name: 'Категория', type: 'select', options: [{ id: 'o1', name: 'Еда' }, { id: 'o2', name: 'Дом' }] },
      { id: 'cr', name: 'Создано', type: 'created' },
      { id: 'noteProp', name: 'Комментарий', type: 'text' }
    ],
    views: [listView('Список')],
    ...patch
  }, NOW)
}

function makeRec(id: string, patch: Partial<Rec> = {}): Rec {
  return newRecord({
    id,
    pageId: 'p1',
    text: `Rec ${id}`,
    addedAt: NOW - 1000,
    updatedAt: NOW - 500,
    ...patch
  }, NOW)
}

describe('DatePicker helpers and native tick-to-reschedule (Due.repeat)', () => {
  it('builds a 42-cell Monday-first month grid and clamps month additions', () => {
    const grid = monthGrid('2026-10')
    expect(grid).toHaveLength(42)
    expect(grid[0]).toBe('2026-09-28') // Monday before Oct 1 (Thu)
    expect(addMonths('2026-01-31', 1)).toBe('2026-02-28')
    expect(addMonths('2024-01-31', 1)).toBe('2024-02-29')
  })

  it('computes overdue-safe nextRepeatDate across daily, weekdays, weekly, monthly, and yearly rules', () => {
    // Daily overdue recovers from today (2026-10-19) -> tomorrow (2026-10-20)
    expect(nextRepeatDate({ date: '2026-10-10', repeat: { every: 1, unit: 'day' } }, NOW)).toBe('2026-10-20')
    // Weekdays on Friday (2026-10-23) skips Sat/Sun -> Monday (2026-10-26)
    const fri = new Date(2026, 9, 23, 10, 0).getTime()
    expect(nextRepeatDate({ date: '2026-10-23', repeat: { every: 1, unit: 'day', weekdays: true } }, fri)).toBe('2026-10-26')
    // Weekly overdue keeps original weekday (Wed 2026-10-07 -> Wed 2026-10-21)
    expect(nextRepeatDate({ date: '2026-10-07', repeat: { every: 1, unit: 'week' } }, NOW)).toBe('2026-10-21')
    // Monthly Jan 31 clamps cleanly to Feb 28
    const jan31 = new Date(2026, 0, 31, 10, 0).getTime()
    expect(nextRepeatDate({ date: '2026-01-31', repeat: { every: 1, unit: 'month' } }, jan31)).toBe('2026-02-28')
    // Yearly
    expect(nextRepeatDate({ date: '2026-10-19', repeat: { every: 1, unit: 'year' } }, NOW)).toBe('2027-10-19')
  })

  it('formats Russian repeat labels cleanly', () => {
    expect(formatRepeat({ every: 1, unit: 'day' })).toBe('каждый день')
    expect(formatRepeat({ every: 1, unit: 'day', weekdays: true })).toBe('по будням')
    expect(formatRepeat({ every: 1, unit: 'week' })).toBe('каждую неделю')
    expect(formatRepeat({ every: 1, unit: 'month' })).toBe('каждый месяц')
    expect(formatRepeat({ every: 3, unit: 'day' })).toBe('каждые 3 дня')
  })

  it('parses Russian recurrence phrases into Due.repeat with highlight spans', () => {
    const r1 = readDue('Зарядка каждый день в 8', NOW)
    expect(r1.due).toEqual({ date: '2026-10-19', time: '8:00', repeat: { every: 1, unit: 'day' } })
    expect(r1.rest).toBe('Зарядка')
    expect(r1.spans.length).toBeGreaterThan(0)

    const r2 = readDue('Стендап по будням в 10', NOW)
    expect(r2.due?.repeat).toEqual({ every: 1, unit: 'day', weekdays: true })
    expect(r2.due?.time).toBe('10:00')

    const r3 = readDue('Полить цветы по средам', NOW)
    expect(r3.due?.date).toBe('2026-10-21') // Wednesday after Mon Oct 19
    expect(r3.due?.repeat).toEqual({ every: 1, unit: 'week' })

    const r4 = readDue('Оплатить интернет каждый месяц', NOW)
    expect(r4.due?.repeat).toEqual({ every: 1, unit: 'month' })

    const r5 = readDue('Витамины каждые 3 дня', NOW)
    expect(r5.due?.repeat).toEqual({ every: 3, unit: 'day' })
  })

  it('advances recurring due date on toggleDone while keeping record open and supports rapid untick undo', () => {
    setActivePinia(createPinia())
    const data = useDataStore()
    const p = data.createPage({ title: 'Привычки' })
    const rec = data.addRecord({
      pageId: p.id,
      text: 'Вода',
      due: { date: '2026-10-19', time: '9:00', repeat: { every: 1, unit: 'day' } }
    })
    const res = data.toggleDone(rec.id)
    expect(typeof res === 'object' && res?.kind === 'repeated').toBe(true)
    const nextDate = typeof res === 'object' ? res.next.date : ''
    expect(nextDate > '2026-10-19').toBe(true)
    expect(data.records[rec.id]!.done).toBe(false)
    expect(data.records[rec.id]!.due?.date).toBe(nextDate)
    expect(data.records[rec.id]!.due?.time).toBe('9:00')
    // Rapid second tap while in leaving restores original date
    data.toggleDone(rec.id)
    expect(data.records[rec.id]!.due?.date).toBe('2026-10-19')
  })
})

describe('Universal Filters, Property Sorting, Metric Summary, and Indexed Search', () => {
  it('filters records by checkbox, number gt/lt, text contains, and system created today', () => {
    const page = makePage()
    const recs = [
      makeRec('r1', { text: 'Обед', addedAt: NOW, values: { price: 850, urgent: true, noteProp: 'Бистро на углу' } }),
      makeRec('r2', { text: 'Лампа', addedAt: NOW - 10 * 86400_000, values: { price: 3200, urgent: false, noteProp: 'IKEA' } }),
      makeRec('r3', { text: 'Кофе', addedAt: NOW, values: { price: 300 } })
    ]
    const vCb: ViewDef = { ...listView('V'), filter: [{ field: 'urgent', op: 'is', value: true }] }
    expect(filterRecords(recs, vCb, undefined, NOW, page).map(r => r.id)).toEqual(['r1'])

    const vGt: ViewDef = { ...listView('V'), filter: [{ field: 'price', op: 'gt', value: 1000 }] }
    expect(filterRecords(recs, vGt, undefined, NOW, page).map(r => r.id)).toEqual(['r2'])

    const vText: ViewDef = { ...listView('V'), filter: [{ field: 'noteProp', op: 'contains', value: 'бистро' }] }
    expect(filterRecords(recs, vText, undefined, NOW, page).map(r => r.id)).toEqual(['r1'])

    const vCreated: ViewDef = { ...listView('V'), filter: [{ field: 'cr', op: 'is', value: 'today' }] }
    expect(filterRecords(recs, vCreated, undefined, NOW, page).map(r => r.id)).toEqual(['r1', 'r3'])
  })

  it('sorts by custom number/select/checkbox properties with empties always last', () => {
    const page = makePage()
    const recs = [
      makeRec('a', { order: 0, values: { price: 200, cat: 'o2' } }),
      makeRec('b', { order: 1, values: {} }),
      makeRec('c', { order: 2, values: { price: 1500, cat: 'o1' } })
    ]
    expect(sortRecords(recs, 'manual', { page, propId: 'price', dir: 'asc' }).map(r => r.id)).toEqual(['a', 'c', 'b'])
    expect(sortRecords(recs, 'manual', { page, propId: 'price', dir: 'desc' }).map(r => r.id)).toEqual(['c', 'a', 'b'])
    expect(sortRecords(recs, 'manual', { page, propId: 'cat', dir: 'asc' }).map(r => r.id)).toEqual(['c', 'a', 'b'])
  })

  it('computes opt-in metric strip sum and average with unit', () => {
    const page = makePage()
    const recs = [
      makeRec('a', { values: { price: 1000 } }),
      makeRec('b', { values: { price: 500 } }),
      makeRec('c', { values: {} })
    ]
    const sum = computeViewSummary(page, recs, { propId: 'price', op: 'sum' })
    expect(sum?.value).toBe(1500)
    expect(sum?.filled).toBe(2)
    expect(sum?.formatted).toContain('₽')

    const avg = computeViewSummary(page, recs, { propId: 'price', op: 'avg' })
    expect(avg?.value).toBe(750)
    expect(avg?.label).toContain('Среднее')
  })

  it('indexes formatted properties and due dates in matchesQuery and global search with status pills', () => {
    const page = makePage()
    const rOpen = makeRec('r1', { text: 'Оформить заказ', done: false, due: { date: '2026-10-20' }, values: { link: 'https://ozon.ru/item', cat: 'o2' } })
    const rDone = makeRec('r2', { text: 'Старый заказ', done: true, values: { link: 'https://ozon.ru/old' } })

    expect(matchesQuery(rOpen, 'ozon.ru', page, NOW)).toBe(true)
    expect(matchesQuery(rOpen, 'Дом', page, NOW)).toBe(true)
    expect(matchesQuery(rOpen, 'завтра', page, NOW)).toBe(true)

    const allHits = search('ozon', [page], [rOpen, rDone], { titlesOnly: false, sectionId: null, status: 'all', now: NOW })
    expect(allHits.map(h => h.kind === 'record' && h.rec.id)).toEqual(['r1', 'r2'])

    const openHits = search('ozon', [page], [rOpen, rDone], { titlesOnly: false, sectionId: null, status: 'open', now: NOW })
    expect(openHits.map(h => h.kind === 'record' && h.rec.id)).toEqual(['r1'])

    const dueHits = search('заказ', [page], [rOpen, rDone], { titlesOnly: false, sectionId: null, status: 'due', now: NOW })
    expect(dueHits.map(h => h.kind === 'record' && h.rec.id)).toEqual(['r1'])
  })

  it('treats done views with custom sortProp or summary as customized in isPlainDoneView', () => {
    const page = makePage()
    const plain = listView('Сделано', { filter: [{ field: 'done', op: 'is', value: true }] })
    expect(isPlainDoneView(page, plain)).toBe(true)
    expect(isPlainDoneView(page, { ...plain, sortProp: 'price' })).toBe(false)
    expect(isPlainDoneView(page, { ...plain, summary: { propId: 'price', op: 'sum' } })).toBe(false)
  })
})

describe('Deterministic Offline Capture, Note Distillation, and Schema-Aware AI Prompting', () => {
  it('extracts URL and unit-matched numbers cleanly and respects skip set without guessing departments', () => {
    const page = makePage()
    const cap = extractCapture('Купить кроссовки 1450 ₽ https://store.example/shoes', page)
    expect(cap.values).toEqual({ link: 'https://store.example/shoes', price: 1450 })
    expect(cap.chips).toHaveLength(2)
    expect(cap.rest).toBe('Купить кроссовки')

    // Dismissing price keeps 1450 ₽ verbatim in text
    const skipped = extractCapture('Купить кроссовки 1450 ₽ https://store.example/shoes', page, { skip: new Set(['price']) })
    expect(skipped.values).toEqual({ link: 'https://store.example/shoes' })
    expect(skipped.rest).toContain('1450 ₽')

    // Never extracts bare numbers without matching unit
    const bare = extractCapture('Купить 3 стула', page)
    expect(bare.chips).toHaveLength(0)
  })

  it('keeps a dismissed amount verbatim without discarding other properties or split records', () => {
    const ctx = {
      pages: [makePage()], inboxId: 'inbox', learned: {}, recent: [], now: NOW,
      place: { pageId: 'p1', by: 'user' as const }, skippedProps: new Set(['price'])
    }
    const item = { text: 'Чай', pageId: 'p1', note: 'Листовой', date: '2026-10-25', values: { price: '550', link: 'https://tea.test' } }
    const other = { text: 'Кофе', pageId: 'p1', values: { price: '800' } }
    for (const items of [[item], [item, other]]) {
      const drafts = readModel(readResult({ items }), 'Чай 550 руб. https://tea.test', '', ctx)
      expect(drafts).toHaveLength(items.length)
      expect(drafts[0]).toMatchObject({ text: 'Чай 550 руб.', note: 'Листовой', due: { date: '2026-10-25' } })
      expect(drafts[0]!.values).toEqual({ link: 'https://tea.test' })
      if (items.length > 1) expect(drafts[1]).toMatchObject({ text: 'Кофе', values: { price: 800 } })
    }
  })

  it('distills markdown/bullet/numbered notes offline while skipping headings, [x] items, and duplicates', () => {
    const doc: BodyDoc = {
      type: 'doc',
      content: [
        { type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: 'План на неделю' }] },
        {
          type: 'bulletList',
          content: [
            { type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Позвонить врачу завтра в 11' }] }] },
            { type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'text', text: '[x] Уже сделано' }] }] },
            { type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'позвонить врачу завтра в 11' }] }] }
          ]
        },
        { type: 'paragraph', content: [{ type: 'text', text: '1. Купить лампочку' }] }
      ]
    }
    expect(canDistill(doc)).toBe(true)
    const items = distillOffline(doc, undefined, NOW)
    expect(items).toHaveLength(2)
    expect(items[0]!.text).toBe('Позвонить врачу')
    expect(items[0]!.due).toEqual({ date: '2026-10-20', time: '11:00' })
    expect(items[1]!.text).toBe('Купить лампочку')
  })

  it('scopes promptInput to pinnedPageId with full non-system props and parses structured fields + repeat', () => {
    const p1 = makePage({ id: 'p1' })
    const p2 = makePage({ id: 'p2', title: 'Книги' })
    const parsed = JSON.parse(promptInput('Кофе 350 ₽', [p1, p2], NOW, 'p1')) as {
      pages: { id: string, props: { id: string, type: string }[] }[]
    }
    expect(parsed.pages).toHaveLength(1)
    expect(parsed.pages[0]!.id).toBe('p1')
    expect(parsed.pages[0]!.props.some(x => x.id === 'price')).toBe(true)
    expect(parsed.pages[0]!.props.some(x => x.type === 'created')).toBe(false)

    const res = readResult({
      kind: 'record',
      items: [{
        text: 'Оплата подписки',
        note: '',
        pageId: 'p1',
        date: '2026-10-25',
        time: null,
        qty: null,
        option: null,
        repeat: { every: 1, unit: 'month', weekdays: false },
        fields: [
          { propId: 'price', value: '599' },
          { propId: 'urgent', value: 'true' },
          { propId: 'cat', value: 'Дом' },
          { propId: 'link', value: 'https://service.test/billing' }
        ]
      }]
    })
    expect(res.items[0]!.repeat).toEqual({ every: 1, unit: 'month' })
    expect(res.items[0]!.values).toEqual({ price: '599', urgent: 'true', cat: 'Дом', link: 'https://service.test/billing' })

    const drafts = readModel(res, 'Оплата подписки 599 ₽', '', {
      pages: [p1],
      inboxId: 'inbox',
      learned: {},
      recent: [],
      now: NOW,
      place: { pageId: 'p1', by: 'user' }
    })
    expect(drafts).toHaveLength(1)
    expect(drafts[0]!.due).toEqual({ date: '2026-10-25', repeat: { every: 1, unit: 'month' } })
    expect(drafts[0]!.values).toEqual({
      price: 599,
      urgent: true,
      cat: 'o2',
      link: 'https://service.test/billing'
    })

    expect(readTriageResult({ assignments: [{ id: 'r1', pageId: 'p1' }, { id: 'r2', pageId: null }] }))
      .toEqual([{ id: 'r1', pageId: 'p1' }, { id: 'r2', pageId: null }])
    expect(readDistillResult({ items: [{ text: 'Позвонить', date: '2026-10-20', time: '10:00' }] }))
      .toEqual([{ text: 'Позвонить', date: '2026-10-20', time: '10:00' }])
  })

  it('migrates pages during S3 bucket parseFile without bumping FORMAT', () => {
    const legacyShop = {
      id: 'shop1',
      title: 'Покупки',
      kind: 'page',
      template: 'shop',
      description: '',
      hasDone: true,
      props: [],
      views: [{ id: 'v1', name: 'Готово', layout: 'list', filter: [{ field: 'done', op: 'is', value: true }], sort: 'manual', groupBy: null, shown: [] }],
      order: 0,
      favorite: null,
      updatedAt: 100
    }
    const parsed = parseFile(JSON.stringify({
      app: 'cerulean',
      format: 1,
      writtenAt: 100,
      pages: [legacyShop],
      records: [],
      sections: [],
      entries: [],
      gone: { pages: {}, records: {}, sections: {}, entries: {} },
      settings: null,
      learned: null
    }))
    expect(parsed.newer).toBe(false)
    expect(parsed.side.pages[0]?.views[0]?.name).toBe('Сделано')
  })
})
