import { describe, expect, it, beforeEach } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import type { Page, PropDef, Rec } from '~/domain/types'
import { formatAdded } from '~/domain/dates'
import {
  canCount,
  convertValues,
  emptyListCounters,
  formatRecordProp,
  formatValue,
  hasValue,
  isCounter,
  isListPage,
  isSystemPropType,
  propDisplayOf,
  propList,
  quantityProp,
  safeHref,
  shortUrl,
  stepCounterValue,
  subitemsDisplayOf,
  TYPE_CATALOG,
  TYPE_ICONS,
  TYPE_NAMES,
  uniquePropName
} from '~/domain/props'
import { sortRecords } from '~/domain/views'
import { readLine, readModel } from '~/domain/auto'
import { readResult } from '~/domain/prompt'
import { applyDepartment, departmentProp } from '~/domain/departmentMemory'
import { emptySide, fileOf, mergeSides, parseFile } from '~/domain/bucket'
import { mergeSnapshot, parseSnapshot, toJSON, toMarkdown } from '~/domain/export'
import { applyTemplate, listView } from '~/domain/templates'
import { disableStock, enableStock } from '~/domain/stock'
import { newPage, newRecord } from '~/domain/factory'
import { useDataStore } from '~/stores/data'

const NOW = new Date(2026, 9, 19, 12, 0).getTime()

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

function makePage(patch: Partial<Page> = {}): Page {
  return newPage({
    id: 'p1',
    title: 'Test',
    views: [listView('Список')],
    ...patch
  }, NOW)
}

describe('Notion property system: system timestamps, checkbox, url, display modes, sorting', () => {
  it('lists every stored type exactly once and only treats text and numbers as quantities', () => {
    expect(TYPE_CATALOG.map(t => t.type).sort()).toEqual(Object.keys(TYPE_NAMES).sort())
    for (const meta of TYPE_CATALOG) {
      const { type } = meta
      expect(TYPE_NAMES[type]).toBeTruthy()
      expect(meta.icon).toBeTruthy()
      expect(meta.icon).toBe(TYPE_ICONS[type])
      expect(meta.group === 'system').toBe(isSystemPropType(type))
      const prop = { id: 'q', type, name: 'Количество' }
      const expected = type === 'text' || type === 'number' ? prop : undefined
      expect(quantityProp({ props: [prop] })).toBe(expected)
      expect(quantityProp({ props: [prop], quantityPropId: prop.id })).toBe(expected)
      expect(quantityProp({ props: [{ ...prop, name: 'Цена' }] })).toBeUndefined()
    }
  })

  it('exposes basic and system groups in TYPE_CATALOG with 1-tap quickCreate', () => {
    const basic = TYPE_CATALOG.filter(t => t.group === 'basic').map(t => t.type)
    const system = TYPE_CATALOG.filter(t => t.group === 'system').map(t => t.type)
    expect(basic).toEqual(['text', 'number', 'select', 'date', 'checkbox', 'url'])
    expect(system).toEqual(['created', 'updated'])
    expect(TYPE_CATALOG.filter(t => t.quickCreate).map(t => t.type)).toEqual(['checkbox', 'created', 'updated'])
    expect(isSystemPropType('created')).toBe(true)
    expect(isSystemPropType('updated')).toBe(true)
    expect(isSystemPropType('checkbox')).toBe(false)
    expect(isSystemPropType(undefined)).toBe(false)
  })

  it('defaults display mode to always for system/checkbox and nonEmpty for others', () => {
    expect(propDisplayOf({ type: 'created' })).toBe('always')
    expect(propDisplayOf({ type: 'updated' })).toBe('always')
    expect(propDisplayOf({ type: 'checkbox' })).toBe('always')
    expect(propDisplayOf({ type: 'url' })).toBe('nonEmpty')
    expect(propDisplayOf({ type: 'url', display: 'always' })).toBe('always')
    expect(propDisplayOf({ type: 'created', display: 'never' })).toBe('never')
  })

  it('resolves Срок independently of custom dates, their order and the list view', () => {
    const page = makePage({
      kind: 'inbox', propOrder: ['due', 'other', 'note'],
      props: [{ id: 'other', name: 'Срок', type: 'date' }],
      views: [listView('Список', { shown: [] })]
    })
    expect(propList(page).map(p => p.display)).toEqual(['always', 'nonEmpty', undefined])
    expect(propList({ ...page, kind: 'page' })[0]!.display).toBe('nonEmpty')
    expect(propList({ ...page, kind: 'page', dueDisplay: 'always' })[0]!.display).toBe('always')
    expect(propList({ ...page, dueDisplay: 'nonEmpty' })[0]!.display).toBe('nonEmpty')
  })

  it('saves Срок visibility on the Inbox alone across reload, JSON copy and FORMAT 1 sync', async () => {
    const dbName = 'due-card'
    const data = useDataStore(createPinia())
    await data.init({ dbName })
    const { id } = data.inbox
    const rec = data.addRecord({ pageId: id, text: 'Билеты', due: { date: '2026-12-19' } })
    await data.flush()
    const before = parseSnapshot(toJSON(data.snapshot()))
    expect(propList(data.inbox).find(p => p.key === 'due')?.display).toBe('always')
    data.setPropDisplay(id, 'due', 'never')
    await data.flush()

    const reopened = useDataStore(createPinia())
    await reopened.init({ dbName })
    expect(reopened.records[rec.id]).toEqual(before.records.find(r => r.id === rec.id))
    const copy = parseSnapshot(toJSON(reopened.snapshot())).pages.find(p => p.id === id)!
    const file = fileOf({ ...emptySide(), pages: [reopened.inbox] })
    expect(file.format).toBe(1)
    const [remote] = mergeSides(emptySide(), parseFile(JSON.stringify(file)).side).take.pages
    for (const page of [reopened.inbox, copy, remote!]) {
      expect(page.updatedAt).toBeDefined()
      expect(propList(page).find(p => p.key === 'due')?.display).toBe('never')
      expect(page.views).toEqual(before.pages.find(p => p.id === id)!.views)
      expect(page.props).toEqual([])
    }
  })

  it('generates unique property names on a page', () => {
    const page = makePage({
      props: [
        { id: '1', name: 'Создано', type: 'created' },
        { id: '2', name: 'Создано 2', type: 'created' }
      ]
    })
    expect(uniquePropName(page, 'Изменено')).toBe('Изменено')
    expect(uniquePropName(page, 'Создано')).toBe('Создано 3')
    expect(uniquePropName(page, 'создано')).toBe('создано 3')
  })

  it('treats false as empty in hasValue while keeping true and 0', () => {
    expect(hasValue(false)).toBe(false)
    expect(hasValue(null)).toBe(false)
    expect(hasValue('')).toBe(false)
    expect(hasValue(true)).toBe(true)
    expect(hasValue(0)).toBe(true)
    expect(hasValue('https://notion.so')).toBe(true)
  })

  it('normalizes safe URLs, blocks unsafe protocols, bare words and relative paths, and shortens display labels', () => {
    expect(safeHref('notion.so/help')).toBe('https://notion.so/help')
    expect(safeHref('https://example.com/a/b')).toBe('https://example.com/a/b')
    expect(safeHref('https://intranet/path')).toBe('https://intranet/path')
    expect(safeHref('localhost:3000/app')).toBe('https://localhost:3000/app')
    expect(safeHref('127.0.0.1:8080/api')).toBe('https://127.0.0.1:8080/api')
    expect(safeHref('[::1]:3000/test')).toBe('https://[::1]:3000/test')
    expect(safeHref('mailto:test@example.com')).toBe('mailto:test@example.com')
    expect(safeHref('javascript:alert(1)')).toBeNull()
    expect(safeHref('data:text/html,hi')).toBeNull()
    expect(safeHref('привет')).toBeNull()
    expect(safeHref('/wiki/Page')).toBeNull()
    expect(safeHref('#anchor')).toBeNull()
    expect(safeHref('?q=1')).toBeNull()
    expect(safeHref('mailto:')).toBeNull()
    expect(safeHref('mailto:not-an-email')).toBeNull()
    expect(safeHref('foo bar.com')).toBeNull()
    expect(safeHref('..example.com')).toBeNull()
    expect(safeHref('example.com.')).toBeNull()
    expect(safeHref('   ')).toBeNull()
    expect(shortUrl('https://www.notion.so/help/')).toBe('notion.so/help')
    expect(shortUrl('https://example.com/very/long/path/that/exceeds/thirty-two/chars').endsWith('…')).toBe(true)
  })

  it('keeps intranet paths, queries and fragments distinct when adding converted choices to an existing page', () => {
    const addresses = ['intranet/Ab', 'intranet/ab', 'intranet?q=Ab', 'intranet#Ab', 'intranet#ab']
    const rows = addresses.map((_, i) => makeRec(String(i)))
    let n = 0
    const converted = convertValues({ id: 'url', type: 'url', name: 'Адрес' }, 'select',
      rows.map((r, i) => [r.id, addresses[i]!]), NOW, () => String(++n))
    const file = parseSnapshot(JSON.stringify({
      app: 'cerulean', version: 1, pages: [makePage({ props: [converted.prop] })],
      records: rows.map(r => ({ ...r, values: { url: converted.values.get(r.id) } }))
    }))
    const local = makePage({ id: 'here', props: [{ id: 'link', type: 'select', name: 'Адрес', options: [
      { id: 'lower', name: 'intranet/ab' }, { id: 'upper', name: 'intranet/Ab' }, { id: 'query', name: 'intranet?q=ab' }
    ] }] })
    const merged = mergeSnapshot({ pages: [local], records: [], sections: [], learned: {} }, file)
    const link = merged.changed[0]!.props[0]!
    expect(link.options).toHaveLength(6)
    expect(merged.records.map(r => formatRecordProp(link, r, NOW))).toEqual(addresses)
    expect(merged.records.slice(0, 2).map(r => r.values.link)).toEqual(['upper', 'lower'])
  })

  it('prefers exact choice names before matching ordinary labels case-insensitively', () => {
    const field = (names: string[]): PropDef => ({
      id: 'label', type: 'select', name: 'Метка', options: names.map((name, i) => ({ id: String(i), name }))
    })
    const local = makePage({ id: 'here', props: [field(['ABC', 'abc', 'Готово?'])] })
    const file = parseSnapshot(JSON.stringify({
      app: 'cerulean', version: 1, pages: [makePage({ props: [field(['abc', 'готово?'])] })],
      records: ['0', '1'].map(label => makeRec(label, { values: { label } }))
    }))
    const merged = mergeSnapshot({ pages: [local], records: [], sections: [], learned: {} }, file)
    expect(merged.records.map(r => r.values.label)).toEqual(['1', '2'])
    expect(merged.changed).toEqual([])
  })

  it('reuses renamed system fields by type when adding a legacy copy', () => {
    const local = makePage({ id: 'here', props: [
      { id: 'first', type: 'created', name: 'Начало' },
      { id: 'last', type: 'updated', name: 'Правка' }
    ] })
    const old = makePage({ props: [
      { id: 'cr', type: 'created', name: 'Создано' },
      { id: 'up', type: 'updated', name: 'Изменено' }
    ] })
    const file = parseSnapshot(JSON.stringify({ app: 'cerulean', version: 1, pages: [old], records: [makeRec('r')] }))
    const merged = mergeSnapshot({ pages: [local], records: [], sections: [], learned: {} }, file)
    expect(merged.records[0]?.pageId).toBe(local.id)
    expect(merged.changed).toEqual([])
  })

  it('formats checkbox, url, created, and updated via formatValue and formatRecordProp', () => {
    const cb: PropDef = { id: 'cb', name: 'Срочно', type: 'checkbox' }
    const link: PropDef = { id: 'url', name: 'Сайт', type: 'url' }
    const created: PropDef = { id: 'cr', name: 'Создано', type: 'created' }
    const updated: PropDef = { id: 'up', name: 'Изменено', type: 'updated' }
    const rec = makeRec('r1', {
      addedAt: NOW - 24 * 3600_000,
      updatedAt: NOW - 60_000,
      values: { cb: true, url: 'https://www.notion.so/docs' }
    })

    expect(formatValue(cb, true, NOW)).toBe('Да')
    expect(formatValue(cb, false, NOW)).toBe('')
    expect(formatValue(link, 'https://www.notion.so/docs', NOW)).toBe('notion.so/docs')
    expect(formatRecordProp(created, rec, NOW)).toContain('вчера')
    expect(formatRecordProp(updated, rec, NOW)).toContain('сегодня')
    expect(formatRecordProp(cb, rec, NOW)).toBe('Да')
    expect(formatRecordProp(link, rec, NOW)).toBe('notion.so/docs')
  })

  it('converts values across checkbox, url, text, number, and drops stored values on system types', () => {
    let n = 0
    const nextId = () => `id-${++n}`
    const textProp: PropDef = { id: 't', name: 'Флаг', type: 'text' }
    const toCheckbox = convertValues(textProp, 'checkbox', [['a', 'true'], ['b', '1'], ['c', '✓']], NOW, nextId)
    expect([...toCheckbox.values]).toEqual([['a', true], ['b', true], ['c', true]])
    const words = convertValues(textProp, 'checkbox', [['a', 'yes'], ['b', 'да'], ['c', 'нет']], NOW, nextId)
    expect([...words.values]).toEqual([['a', null], ['b', null], ['c', null]])

    const cbProp: PropDef = { id: 'cb', name: 'Флаг', type: 'checkbox' }
    const cbToNum = convertValues(cbProp, 'number', [['a', true]], NOW, nextId)
    expect(cbToNum.values.get('a')).toBe(1)

    const toCreated = convertValues(textProp, 'created', [['a', 'foo']], NOW, nextId)
    expect(toCreated.values.get('a')).toBeNull()
    expect(toCreated.dropped).toEqual(['a'])
  })

  it('sorts records by created (newest first) and updated (most recently edited first)', () => {
    const r1 = makeRec('1', { addedAt: 100, updatedAt: 500 })
    const r2 = makeRec('2', { addedAt: 300, updatedAt: 300 })
    const r3 = makeRec('3', { addedAt: 200, updatedAt: 900 })
    expect(sortRecords([r1, r2, r3], 'created').map(r => r.id)).toEqual(['2', '3', '1'])
    expect(sortRecords([r1, r2, r3], 'updated').map(r => r.id)).toEqual(['3', '1', '2'])
  })

  it('exports checkbox, url, created, and updated cleanly to Markdown', () => {
    const page = makePage({
      title: 'Заметки',
      hasDone: false,
      props: [
        { id: 'cb', name: 'Готово', type: 'checkbox' },
        { id: 'url', name: 'Ссылка', type: 'url' },
        { id: 'cr', name: 'Создано', type: 'created' }
      ]
    })
    const rec = makeRec('r1', {
      text: 'Статья',
      addedAt: NOW,
      values: { cb: true, url: 'https://notion.so' }
    })
    const md = toMarkdown([page], [rec], [], NOW)
    expect(md).toContain('Готово: Да')
    expect(md).toContain('Ссылка: https://notion.so')
    expect(md).toContain('Создано: сегодня')
  })
})

describe('Counter format', () => {
  it('keeps independent number formats, card visibility and stored values through edits and sync', async () => {
    const data = useDataStore(createPinia())
    const page = data.createPage({ title: 'Training' })
    const laps = data.addProp(page.id, { type: 'number', name: 'Laps', display: 'never' })!
    const time = data.addProp(page.id, { type: 'number', name: 'Time', unit: '分', counter: false })!
    const rec = data.addRecord({ pageId: page.id, text: 'Run', values: { [time.id]: -1.25 } })
    const view = page.views[0]!
    data.updateView(page.id, view.id, { shown: [laps.id, time.id] })
    expect(page.props.map(p => isCounter(page, p))).toEqual([true, false])
    data.updateProp(page.id, laps.id, { counter: false })
    data.updateProp(page.id, time.id, { counter: true })
    data.updateProp(page.id, time.id, { name: 'Duration' })
    const file = fileOf({ ...emptySide(), pages: [page], records: [rec] })
    const { pages, records } = parseFile(JSON.stringify(file)).side
    const saved = pages[0]!
    expect(saved.props.map(p => isCounter(saved, p))).toEqual([false, true])
    expect(saved.views[0]!.shown).toEqual([laps.id, time.id])
    expect(saved.props.map(propDisplayOf)).toEqual(['never', 'nonEmpty'])
    expect(records[0]!.values).toEqual({ [time.id]: -1.25 })
    expect(formatRecordProp(saved.props[1]!, records[0]!, NOW)).toBe('-1,25 分')
    const change = await data.retypeProp(page.id, time.id, 'text')
    expect(isCounter(page, page.props[1]!)).toBe(false)
    expect(await change!.undo()).toBe(true)
    expect(isCounter(page, page.props[1]!)).toBe(true)
  })

  it('keeps the quantity binding independent of format and excludes other text, amounts and norms', () => {
    const qty: PropDef = { id: 'q', type: 'text', name: 'Volume' }
    const other: PropDef = { id: 'other', type: 'text', name: 'Количество', counter: true }
    const amount: PropDef = { id: 'a', type: 'number', name: 'A', normProp: 'b', counter: true }
    const norm: PropDef = { id: 'b', type: 'number', name: 'B', counter: true }
    const page = makePage({ quantityPropId: qty.id, props: [qty, other, amount, norm] })
    expect(page.props.map(p => isCounter(page, p))).toEqual([true, false, false, false])
    expect(stepCounterValue(page, other, '2 L', 1)).toBeNull()
    qty.counter = false
    expect(quantityProp(page)?.id).toBe(qty.id)
    expect(canCount(page, qty)).toBe(true)
    expect(isCounter(page, qty)).toBe(false)
    expect(stepCounterValue(page, qty, '2 L', 1)).toBeNull()
    page.stocks = [{ amountProp: amount.id, normProp: norm.id }]
    delete amount.normProp
    expect(canCount(page, amount)).toBe(false)
    expect(canCount(page, norm)).toBe(false)
  })

  it('offers only opted-in visible counters on rows without a quantity, number or stock', () => {
    const weight: PropDef = { id: 'w', name: 'Weight', type: 'number' }
    const reps: PropDef = { id: 'r', name: 'Reps', type: 'number' }
    const price: PropDef = { id: 'price', name: 'Price', type: 'number', counter: false }
    const qty: PropDef = { id: 'q', name: 'Size', type: 'text' }
    const stock: PropDef = { id: 'stock', name: 'Left', type: 'number', normProp: 'norm' }
    const norm: PropDef = { id: 'norm', name: 'Target', type: 'number' }
    const page = makePage({ props: [weight, reps, price, qty, stock, norm], quantityPropId: qty.id,
      stocks: [{ amountProp: stock.id, normProp: norm.id }] })
    const view = listView('Training', { shown: ['w', 'r', 'q', 'price', 'stock'] })
    const rec = newRecord({ pageId: page.id, text: 'Row' })
    const choices = (values: Rec['values']) => emptyListCounters(page, view, { ...rec, values })
    expect(choices({})).toEqual([])
    view.emptyCounters = ['w', 'price', 'stock', 'norm']
    expect(choices({ price: 42, norm: 2 })).toEqual([weight, stock])
    const filled: Rec['values'][] = [{ r: 0 }, { stock: 0 }, { q: '2' }, { w: 45 }]
    for (const values of filled) expect(choices(values)).toEqual([])
    view.shown = ['w', 'price']
    expect(choices({ stock: 1, r: 12 })).toEqual([weight])
    expect(emptyListCounters(page, view, { ...rec, done: true })).toEqual([])
    expect(emptyListCounters(page, view, { ...rec, parentId: 'parent' })).toEqual([])
    expect(emptyListCounters(page, { ...view, layout: 'board' }, rec)).toEqual([])
    expect(emptyListCounters(page, { ...view, from: 'all' }, rec)).toEqual([])
    // Non-finite numbers and whitespace-only text quantities do not count as filled
    view.shown = ['w', 'q', 'stock']
    expect(choices({ w: Number.NaN, stock: Number.POSITIVE_INFINITY, q: '   ' })).toEqual([weight, stock])
  })

  it('scrubs and normalizes view.emptyCounters across updateView, updateProp, retypeProp, removeProp, and disableStock', async () => {
    const data = useDataStore(createPinia())
    const page = data.createPage({
      title: 'Инвентарь',
      props: [{ id: 'takes', name: 'Дубли', type: 'number' }]
    })
    const viewId = page.views[0]!.id
    data.updateView(page.id, viewId, { shown: ['takes'], emptyCounters: ['takes'] })
    expect(data.pages[page.id]!.views[0]!.emptyCounters).toEqual(['takes'])

    // updateView normalizes empty array to undefined
    data.updateView(page.id, viewId, { emptyCounters: [] })
    expect(data.pages[page.id]!.views[0]!.emptyCounters).toBeUndefined()

    // updateProp({ counter: false }) clears emptyCounters so switching back does not resurrect «С плюсом»
    data.updateView(page.id, viewId, { emptyCounters: ['takes'] })
    data.updateProp(page.id, 'takes', { counter: false })
    expect(data.pages[page.id]!.views[0]!.emptyCounters).toBeUndefined()
    data.updateProp(page.id, 'takes', { counter: true })
    expect(data.pages[page.id]!.views[0]!.emptyCounters).toBeUndefined()

    // retypeProp to non-counter scrubs emptyCounters and undo restores it cleanly
    data.updateView(page.id, viewId, { emptyCounters: ['takes'] })
    const retyped = await data.retypeProp(page.id, 'takes', 'select')
    expect(data.pages[page.id]!.views[0]!.emptyCounters).toBeUndefined()
    expect(await retyped!.undo()).toBe(true)
    expect(data.pages[page.id]!.views[0]!.emptyCounters).toEqual(['takes'])

    // disableStock scrubs removed stock amountProp from emptyCounters across all views
    const withStock = enableStock(data.pages[page.id]!, { amount: 'Осталось', norm: 'Норма', buy: 'Купить', stock: 'Запасы' })
    const stockAmt = withStock.stocks![0]!.amountProp
    const withEmpty = {
      ...withStock,
      views: withStock.views.map(v => ({
        ...v,
        emptyCounters: v.id === viewId ? ['takes', stockAmt] : [stockAmt]
      }))
    }
    const disabled = disableStock(withEmpty)
    expect(disabled.views.find(v => v.id === viewId)?.emptyCounters).toEqual(['takes'])
    for (const v of disabled.views.filter(x => x.id !== viewId)) {
      expect(v.emptyCounters).toBeUndefined()
    }
  })

  it('steps empty and filled counters without appending display units or replacing malformed values', () => {
    const text: PropDef = { id: 'q', type: 'text', name: 'Volume', unit: 'L' }
    const number: PropDef = { ...text, id: 'n', type: 'number' }
    const page = makePage({ quantityPropId: text.id, props: [text, number] })
    expect(stepCounterValue(page, number, undefined, -1)).toBe(-1)
    expect(stepCounterValue(page, number, -2.125, 1)).toBe(-1.125)
    expect(stepCounterValue(page, number, 1.1234, 1)).toBe(2.1234)
    expect(stepCounterValue(page, number, 2.3, -1)).toBe(1.3)
    expect(stepCounterValue(page, number, -0.8, 1)).toBe(0.2)
    expect(stepCounterValue(page, number, -1.1234, 1)).toBe(-0.1234)
    expect(stepCounterValue(page, number, 0.8, -1)).toBe(-0.2)
    expect(stepCounterValue(page, number, 1e-7, 1)).toBe(1.0000001)
    expect(stepCounterValue(page, number, Infinity, -1)).toBeNull()
    expect(stepCounterValue(page, number, '2 L', 1)).toBeNull()
    expect(stepCounterValue(page, text, undefined, 1)).toBe('1')
    expect(stepCounterValue(page, text, '1,5', 1)).toBe('2,5')
    expect(stepCounterValue(page, text, '1,5 ml', 1)).toBe('2,5 ml')
    expect(stepCounterValue(page, text, '1,1234 ml', 1)).toBe('2,1234 ml')
    expect(stepCounterValue(page, text, '1,0000000000000002 ml', 1)).toBe('2,0000000000000002 ml')
    expect(stepCounterValue(page, text, '2,3 ml', -1)).toBe('1,3 ml')
    expect(stepCounterValue(page, text, '1,0000001 ml', -1)).toBe('0,0000001 ml')
    expect(stepCounterValue(page, text, '0,1234 ml', -1)).toBe('0 ml')
    expect(stepCounterValue(page, text, 'some', 1)).toBeNull()
    expect(stepCounterValue(page, text, false, 1)).toBeNull()
    expect(stepCounterValue(page, text, 1e308, 1)).toBeNull()
  })
})

describe('Quantity role', () => {
  const qty: PropDef = { id: 'qty', name: 'Количество', type: 'text' }
  const context = (page: Page) => ({
    pages: [page], inboxId: 'inbox', now: NOW,
    place: { pageId: page.id, by: 'page' as const }
  })

  it('pins the shopping starter and never picks a legacy counter by order or from stock', () => {
    const starter = makePage(applyTemplate(makePage(), 'shop'))
    expect(starter.quantityPropId).toBeDefined()
    expect(starter.views[0]!.shown).toEqual([starter.quantityPropId])
    const other = { ...qty, id: 'other' }
    for (const props of [[qty, other], [other, qty]]) {
      const page = makePage({ props })
      expect(quantityProp(page)).toBeUndefined()
      expect(isListPage(page)).toBe(false)
      const [input] = readLine('Кефир 2 л', '', context(page)).drafts
      expect(input?.text).toBe('Кефир 2 л')
      expect(input?.values).toEqual({})
    }
    const amount: PropDef = { ...qty, type: 'number', normProp: 'norm' }
    const norm: PropDef = { ...amount, id: 'norm', normProp: undefined }
    for (const quantityPropId of [amount.id, norm.id]) {
      expect(quantityProp({ props: [amount, norm], quantityPropId })).toBeUndefined()
      expect(quantityProp({
        props: [{ ...amount, normProp: undefined }, norm], quantityPropId,
        stocks: [{ amountProp: amount.id, normProp: norm.id }]
      })).toBeUndefined()
    }
  })

  it('binds shopping properties independently of ordinary labels and the order of choices', async () => {
    const data = useDataStore(createPinia())
    const plain = data.createPage()
    data.addProp(plain.id, { type: 'number', name: 'Количество' })
    expect(isListPage(plain)).toBe(false)
    const shop = data.createFromPageTemplate({ builtin: 'shop' })!
    const dept = departmentProp(shop)!
    const option = dept.options![0]!
    const row = data.addRecord({ pageId: shop.id, text: 'Bread' })
    data.teachDepartment(row.id, dept.id, null, option.id)
    const other = data.addProp(shop.id, { name: 'Priority', type: 'select' })!
    data.moveProp(shop.id, other.id, 0)
    data.updateProp(shop.id, dept.id, { name: 'Aisle' })
    expect(applyDepartment(shop, row.text, {})).toEqual({ [dept.id]: option.id })
    const tpl = data.savePageAsTemplate(shop.id)!
    const cloned = data.createFromPageTemplate({ templateId: tpl.id })!
    expect(departmentProp(cloned)?.name).toBe('Aisle')
    expect(cloned.departmentPropId).not.toBe(shop.departmentPropId)
    expect(quantityProp(cloned)?.id).toBe(cloned.quantityPropId)
    expect(cloned.quantityPropId).not.toBe(shop.quantityPropId)
    const removal = await data.removeProp(shop.id, dept.id)
    expect(departmentProp(shop)).toBeUndefined()
    expect(await removal!.undo()).toBe(true)
    expect(applyDepartment(shop, row.text, {})).toEqual({ [dept.id]: option.id })
  })

  it('preserves ISO dates through a record and its template when changing types', async () => {
    const data = useDataStore(createPinia())
    const page = data.createPage({ props: [{ id: 'day', type: 'date', name: 'Day' }] })
    const rec = data.addRecord({ pageId: page.id, text: 'Review', values: { day: '2026-12-31' } })
    data.makeTemplate(rec.id)
    for (const type of ['text', 'date'] as const) {
      expect((await data.retypeProp(page.id, 'day', type))?.dropped).toBe(0)
      expect(data.records[rec.id]!.values.day).toBe('2026-12-31')
      expect(page.templates![0]!.values!.day).toBe('2026-12-31')
    }
  })

  it('keeps the original counter through rename, reload, copy and a FORMAT 1 round trip', async () => {
    const dbName = 'quantity-rename'
    const data = useDataStore(createPinia())
    await data.init({ dbName })
    const { id } = data.createPage({ title: 'Продукты', quantityPropId: undefined, props: [qty] })
    expect(data.pages[id]!.quantityPropId).toBeUndefined()
    data.updateView(id, data.pages[id]!.views[0]!.id, { shown: [qty.id], emptyCounters: [qty.id] })
    const rec = data.addRecord({ pageId: id, text: 'Молоко', values: { qty: '2 л' } })
    data.updateProp(id, qty.id, { name: 'Объём' })
    const other = data.addProp(id, { name: qty.name, type: 'text' })!
    data.moveProp(id, other.id, 0)
    await data.flush()
    const reopened = useDataStore(createPinia())
    await reopened.init({ dbName })
    expect(reopened.records[rec.id]!.values).toEqual({ qty: '2 л' })
    const copy = parseSnapshot(toJSON(reopened.snapshot())).pages.find(p => p.id === id)!
    const file = fileOf({ ...emptySide(), pages: [reopened.pages[id]!] })
    expect(file.format).toBe(1)
    const [remote] = mergeSides(emptySide(), parseFile(JSON.stringify(file)).side).take.pages
    for (const page of [reopened.pages[id]!, copy, remote!]) {
      expect(page.quantityPropId).toBe(qty.id)
      expect(page.views[0]!.emptyCounters).toEqual([qty.id])
      expect(page.views[1]!.emptyCounters).toBeUndefined()
      const input = readLine('Кефир 2 л', '', context(page))
      expect(input.drafts[0]?.text).toBe('Кефир 2 л')
      expect(input.drafts[0]?.values).toEqual({})
      const item = { text: 'Кефир', pageId: id, qty: '2 л' }
      expect(readModel(readResult({ items: [item] }), 'Кефир 2 л', '', context(page))[0]!.values).toEqual({ qty: '2 л' })
    }
  })

  it('removes and restores the binding with incompatible changes and deletion', async () => {
    const data = useDataStore(createPinia())
    const page = data.createPage({ quantityPropId: undefined, departmentPropId: undefined, props: [qty, { id: 'dept', name: 'Отдел', type: 'select' }] })
    data.updateProp(page.id, qty.id, { name: 'Объём' })
    expect(departmentProp(page)?.id).toBe('dept')
    await data.retypeProp(page.id, qty.id, 'number')
    expect(quantityProp(page)?.type).toBe('number')
    const changed = await data.retypeProp(page.id, qty.id, 'checkbox')
    expect(page.quantityPropId).toBeNull()
    expect(departmentProp(page)).toBeUndefined()
    expect(await changed!.undo()).toBe(true)
    expect(quantityProp(page)?.id).toBe(qty.id)
    data.updateView(page.id, page.views[0]!.id, { emptyCounters: [qty.id] })
    const removed = await data.removeProp(page.id, qty.id)
    expect(page.views[0]!.emptyCounters).toBeUndefined()
    expect(page.quantityPropId).toBeNull()
    expect(await removed!.undo()).toBe(true)
    expect(page.views[0]!.emptyCounters).toEqual([qty.id])
    expect(quantityProp(page)?.id).toBe(qty.id)
  })

  it('uses the mapped ID when merging and keeps a local quantity even if inferred by name', () => {
    const renamed = { ...qty, name: 'Объём' }
    const source = makePage({ props: [renamed], quantityPropId: qty.id })
    const file = parseSnapshot(JSON.stringify({
      app: 'cerulean', version: 1, pages: [source], records: [makeRec('r', { values: { qty: '2 л' } })]
    }))
    const merge = (local: Page) => mergeSnapshot({ pages: [local], records: [], sections: [], learned: {} }, file)
    const local = makePage({ id: 'here', props: [{ ...renamed, id: 'volume' }] })
    const result = merge(local)
    expect(result.changed[0]?.quantityPropId).toBe('volume')
    expect(result.records[0]?.values).toEqual({ volume: '2 л' })
    const ambiguous = makePage({ id: 'here', props: [...local.props, { ...renamed, id: 'other' }] })
    expect(merge(ambiguous).changed).toEqual([])
    for (const quantityPropId of [undefined, 'local']) {
      const here = makePage({ id: 'here', quantityPropId, props: [{ ...qty, id: 'local' }] })
      expect(quantityProp(merge(here).changed[0]!)?.id).toBe('local')
    }
  })
})

describe('Data store inline option creation and page hasDone toggle', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
  })

  it.each([
    { type: 'text', input: 2.5, stored: '2,5', label: '2,5' },
    { type: 'number', input: '2,5', stored: 2.5, label: '2,5' },
    { type: 'select', input: 'Кофе', stored: 'coffee', label: 'Кофе' },
    { type: 'date', input: '2026-10-25', stored: '2026-10-25', label: '25 октября' },
    { type: 'checkbox', input: 'true', stored: true, label: 'Да' },
    { type: 'url', input: 'https://www.example.org/Ab/', stored: 'https://www.example.org/Ab/', label: 'example.org/Ab' },
    { type: 'created', input: 'old', stored: undefined, label: undefined },
    { type: 'updated', input: 'old', stored: undefined, label: undefined }
  ] as const)('converts records and templates to $type and displays the saved value after reopening', async ({ type, input, stored, label }) => {
    const dbName = `converted-${type}`
    const data = useDataStore()
    await data.init({ dbName })
    const page = data.createPage({ title: 'Планы' })
    const prop = data.addProp(page.id, {
      name: 'Поле',
      type: type === 'text' ? 'number' : 'text',
      ...(type === 'select' ? { stash: [{ id: 'coffee', name: 'Кофе' }] } : {})
    })!
    const id = data.addRecord({ pageId: page.id, text: 'Утро', values: { [prop.id]: input }, addedAt: NOW }).id
    data.makeTemplate(id)
    expect((await data.retypeProp(page.id, prop.id, type))?.dropped).toBe(stored === undefined ? 1 : 0)
    await data.flush()

    const reopened = useDataStore(createPinia())
    await reopened.init({ dbName })
    const copy = parseSnapshot(toJSON(reopened.snapshot()))
    const host = copy.pages.find(p => p.id === page.id)!
    const record = copy.records.find(r => r.id === id)!
    const field = host.props.find(p => p.id === prop.id)!
    expect(field.type).toBe(type)
    expect(record.values[prop.id]).toBe(stored)
    expect(host.templates![0]!.values?.[prop.id]).toBe(stored)
    const display = label ?? formatAdded(type === 'created' ? record.addedAt : record.updatedAt!, NOW)
    expect(formatRecordProp(field, record, NOW)).toBe(display)
    const exported = type === 'url' || type === 'date' || type === 'number' ? stored : display
    expect(toMarkdown([host], [record], [], NOW)).toContain(`Поле: ${exported}`)
  })

  it.each(['text', 'select'] as const)('keeps full URLs through %s conversion, reload and JSON export', async (type) => {
    const dbName = `url-to-${type}`
    const data = useDataStore()
    await data.init({ dbName })
    const pageId = data.createPage({ title: 'Links' }).id
    const base = 'https://www.example.org/articles/long-path/'
    const urls = [
      `${base}A?q=1#top`, `${base}a?q=1#top`, `${base}A?q=2#top`,
      'http://example.org/', 'https://example.org/', 'https://example.org'
    ]
    const saved = { id: 'existing', name: urls[0]! }
    const link = data.addProp(pageId, { name: 'Link', type: 'url', stash: [saved] })!
    const ids = urls.map((url, i) => data.addRecord({ pageId, text: `Article ${i}`, values: { [link.id]: url } }).id)
    data.makeTemplate(ids[0]!)
    data.removeRecords([ids[2]!])

    expect((await data.retypeProp(pageId, link.id, type))?.dropped).toBe(0)
    await data.flush()
    setActivePinia(createPinia())
    const reopened = useDataStore()
    await reopened.init({ dbName })
    const copy = parseSnapshot(toJSON(reopened.snapshot()))
    const page = copy.pages.find(p => p.id === pageId)!
    const prop = page.props.find(p => p.id === link.id)!
    const records = ids.map(id => copy.records.find(r => r.id === id)!)
    expect(records[2]!.deletedAt).toBeTruthy()
    expect(prop.type).toBe(type)
    expect(records.map(r => formatRecordProp(prop, r, NOW))).toEqual(urls)
    const first = type === 'select' ? saved.id : urls[0]
    expect(records[0]!.values[link.id]).toBe(first)
    expect(page.templates![0]!.values?.[link.id]).toBe(first)
    const markdown = toMarkdown([page], records, [], NOW)
    expect(markdown).toContain(`Link: ${urls[0]}`)
    expect(markdown).toContain(`Link: ${urls[1]}`)
    expect(markdown).not.toContain(urls[2])

    if (type === 'select') {
      // Paths /A and /a are different choices, even with no other differences in the URL.
      const removed = (await reopened.removeOption(pageId, link.id, saved.id))!
      expect(reopened.records[ids[0]!]!.values[link.id]).toBeUndefined()
      expect(reopened.records[ids[1]!]!.values[link.id]).toBe(records[1]!.values[link.id])
      expect(await removed.undo()).toBe(true)
      expect(reopened.pages[pageId]!.props.find(p => p.id === link.id)!.options).toEqual(prop.options)
      expect(reopened.pages[pageId]!.templates![0]!.values?.[link.id]).toBe(saved.id)
    }

    await reopened.retypeProp(pageId, link.id, 'url')
    expect(ids.map(id => reopened.records[id]!.values[link.id])).toEqual(urls)
    expect(reopened.pages[pageId]!.templates![0]!.values?.[link.id]).toBe(urls[0])
    await reopened.flush()
  })

  it('creates select options inline with deduplication and toggles page hasDone', () => {
    const data = useDataStore()
    data.init()
    const page = data.createPage({ title: 'Проекты', hasDone: false })
    const sel = data.addProp(page.id, { name: 'Статус', type: 'select', options: [] })!
    expect(sel.options).toEqual([])

    const first = data.addPropOption(page.id, sel.id, 'В работе')
    expect(first?.name).toBe('В работе')
    expect(first?.color).toBeTruthy()

    // Case-insensitive dedup returns existing option without duplicating
    const dup = data.addPropOption(page.id, sel.id, 'в работе')
    expect(dup?.id).toBe(first?.id)
    expect(data.pages[page.id]!.props.find(p => p.id === sel.id)!.options!.length).toBe(1)

    // Second option picks a distinct color
    const second = data.addPropOption(page.id, sel.id, 'Готово')
    expect(second?.color).not.toBe(first?.color)

    // Blank option is rejected
    expect(data.addPropOption(page.id, sel.id, '   ')).toBeNull()

    // Toggle hasDone on page
    expect(data.pages[page.id]!.hasDone).toBe(false)
    data.setPageHasDone(page.id, true)
    expect(data.pages[page.id]!.hasDone).toBe(true)
    data.setPageHasDone(page.id, false)
    expect(data.pages[page.id]!.hasDone).toBe(false)
  })

  it('can undo a checkbox conversion when an unchecked value was stored explicitly', async () => {
    const data = useDataStore()
    const page = data.createPage({ title: 'Планы', props: [{ id: 'flag', type: 'checkbox', name: 'Проверить' }] })
    const rec = data.addRecord({ text: 'Чай', pageId: page.id, values: { flag: false } })
    const result = await data.retypeProp(page.id, 'flag', 'text')
    expect(await result!.undo()).toBe(true)
    expect(page.props[0]?.type).toBe('checkbox')
    expect(rec.values.flag).toBe(false)
  })

  it('allows at most one created and one updated system property per page', async () => {
    const data = useDataStore()
    await data.init()
    const page = data.createPage({ title: 'Заметки', hasDone: false })
    const cr = data.addProp(page.id, { name: 'Создано', type: 'created' })
    expect(cr?.type).toBe('created')
    // Second created property is rejected
    expect(data.addProp(page.id, { name: 'Создано 2', type: 'created' })).toBeNull()
    // Updated is a distinct singleton and still succeeds once
    const up = data.addProp(page.id, { name: 'Изменено', type: 'updated' })
    expect(up?.type).toBe('updated')
    expect(data.addProp(page.id, { name: 'Изменено 2', type: 'updated' })).toBeNull()
    // Retyping a regular property into an already-present system type is rejected
    const txt = data.addProp(page.id, { name: 'Заметка', type: 'text' })!
    expect(await data.retypeProp(page.id, txt.id, 'created')).toBeNull()
    // After removing the existing created property, adding it again succeeds
    await data.removeProp(page.id, cr!.id)
    expect(data.addProp(page.id, { name: 'Создано', type: 'created' })?.type).toBe('created')
  })

  it('treats subitems as opt-in per page while preserving legacy pages that already have subitems', () => {
    const base = makePage({ title: 'Проекты' })
    const data = useDataStore()
    data.pages[base.id] = base
    expect(data.pageHasSubitems(base)).toBe(false)
    expect(data.pageHasSubitems({ ...base, hasSubitems: true })).toBe(true)
    expect(data.pageHasSubitems({ ...base, template: 'goal' })).toBe(true)
    const sub = data.addRecord({ pageId: base.id, parentId: 'r1', text: 'Subitem' })
    expect(data.pageHasSubitems(base)).toBe(true)
    expect(data.pageHasSubitems({ ...base, hasSubitems: false })).toBe(false)
    data.removeRecords([sub.id])
    expect(data.pageHasSubitems(base)).toBe(false)
    // Goal template enables subitems by default; todo leaves it opt-in
    expect(applyTemplate(base, 'goal').hasSubitems).toBe(true)
    expect(applyTemplate(base, 'todo').hasSubitems).toBeUndefined()
    // subitemsDisplay defaults to nonEmpty and respects explicit overrides
    expect(subitemsDisplayOf(base)).toBe('nonEmpty')
    expect(subitemsDisplayOf({ ...base, subitemsDisplay: 'always' })).toBe('always')
    expect(subitemsDisplayOf({ ...base, subitemsDisplay: 'never' })).toBe('never')
  })

  it('deduplicates addPropOption across Cyrillic ё/е and exports orphaned-section pages in toMarkdown', async () => {
    const data = useDataStore()
    await data.init()
    const page = data.createPage({ title: 'Фильмы', sectionId: 'deleted-section' })
    const tag = data.addProp(page.id, { name: 'Жанр', type: 'select', options: [{ id: 'o1', name: 'Фэнтези', color: 'blue' }] })!
    const first = data.addPropOption(page.id, tag.id, 'Сёнен')!
    const folded = data.addPropOption(page.id, tag.id, 'сенен')!
    expect(folded.id).toBe(first.id)
    expect(data.pages[page.id]!.props.find(p => p.id === tag.id)!.options).toHaveLength(2)
    const md = toMarkdown([data.pages[page.id]!], [], [], NOW)
    expect(md).toContain('### Фильмы')
  })
})
