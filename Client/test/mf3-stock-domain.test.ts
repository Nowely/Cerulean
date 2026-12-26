import { describe, expect, it } from 'vitest'
import { limitGroups } from '~/components/page/layouts/listTree'
import { newPage, newRecord, DEFAULT_SETTINGS } from '../app/domain/factory'
import { applyTemplate, listView } from '../app/domain/templates'
import { disableStock, editStock, enableStock, isInventoryRecord, matchesStock, purchaseStock, restoreStockView, stepStock, stockLow, stockSection, stockUnit, uniqueStockName, validStockNumber } from '../app/domain/stock'
import { applyView, asListed, filterRecords, leavingWithStock, listGroups } from '../app/domain/views'
import { mergeSnapshot, parseSnapshot, StockImportConflict, toJSON, toMarkdown, type Merge, type Snapshot } from '../app/domain/export'
import { emptySide, fileOf, mergeSides, parseFile } from '../app/domain/bucket'
import type { Page, Rec, StockConfig } from '../app/domain/types'

const ids = { amount: 'left', norm: 'norm', buy: 'buy', stock: 'stock' }
const page = () => enableStock(newPage({ id: 'page', title: 'Покупки' }, 1), ids)
const config: StockConfig = { amountProp: ids.amount, normProp: ids.norm, buyViewId: ids.buy, stockViewId: ids.stock }
const rec = (amount: number | null, norm: number | null, extra: Partial<Rec> = {}) => newRecord({
  id: 'r', pageId: 'page', text: 'Молоко', values: { left: amount, norm }, ...extra
}, 1)
const snapshot = (p: Page, records: Rec[] = []): Snapshot => ({
  app: 'cerulean', version: 1, exportedAt: 1, pages: [p], records, sections: [], entries: [], settings: DEFAULT_SETTINGS, learned: {}
})
const applyMerge = (here: Pick<Snapshot, 'pages' | 'records' | 'sections' | 'learned'>, merge: Merge) => ({
  pages: [...here.pages.map(p => merge.changed.find(c => c.id === p.id) ?? p), ...merge.pages],
  records: [...here.records, ...merge.records], sections: [...here.sections, ...merge.sections], learned: { ...here.learned, ...merge.learned }
})

function conflict(run: () => unknown, reason: StockImportConflict['reason']) {
  try {
    run()
    throw new Error('Expected a stock import conflict')
  } catch (error) {
    expect(error).toBeInstanceOf(StockImportConflict)
    expect((error as StockImportConflict).reason).toBe(reason)
    expect((error as Error).message).toContain('Данные не изменены')
  }
}

describe('stock section', () => {
  const sectionIds = { amount: 'left', norm: 'norm', buy: 'buy' }
  const setup = () => enableStock(newPage({ id: 'page', title: 'Pantry' }, 1), sectionIds)

  it('uses the selected local list by ID with no extra tab, preserving its name, grouping, and sort', () => {
    const base = newPage({ id: 'page' }, 1)
    const selected = { ...base.views[0]!, id: 'own', name: '食材', sort: 'name' as const, groupBy: 'due' }
    base.views.push(selected)
    const p = enableStock(base, sectionIds, selected)
    const view = p.views.at(-1)!
    expect(view).toMatchObject({ ...selected, shown: ['due', 'left'], stock: { section: true } })
    expect(p.views.slice(0, -1)).toEqual(base.views.slice(0, -1))
    expect(p.stocks).toEqual([{ amountProp: 'left', normProp: 'norm', buyViewId: 'own' }])
    const section = stockSection(p, view)!
    const added = restoreStockView(p, section, 'stock', 'extra')!
    expect(added.views.at(-1)?.stock?.mode).toBe('stock')
    expect(added.views.slice(0, -1)).toEqual(p.views)
    expect(disableStock(p).views).toEqual(base.views)
  })

  it('keeps a filtered view untouched, even when it happens to be named Купить', () => {
    const base = newPage({ id: 'page' }, 1)
    const custom = { ...base.views[0]!, id: 'filtered', name: 'Купить', selectFilters: { department: ['bakery'] } }
    base.views.push(custom)
    const p = enableStock(base, sectionIds, custom)
    expect(p.views.slice(0, -1)).toEqual(base.views)
    expect(stockSection(p, p.views.at(-1)!)?.buyViewId).toBe('buy')
  })

  it('keeps ordinary records visible on a list with completion disabled', () => {
    const base = newPage({ id: 'page', hasDone: false }, 1)
    const p = enableStock(base, sectionIds)
    const plain = rec(null, null, { id: 'old', done: true })
    const full = rec(1, 1)
    expect(p.views).toHaveLength(1)
    expect(listGroups(p, [full, plain], p.views[0]!, 1).map(g => g.records)).toEqual([[plain], [full]])
  })

  it.each(['done', 'all'])('keeps completed ordinary rows under the %s filter alongside inventory', (choice) => {
    const p = setup()
    const view = p.views[0]!
    view.filter = choice === 'done' ? [{ field: 'done', op: 'is', value: true }] : []
    view.dues = ['none']
    const open = rec(null, null, { id: 'open' })
    const done = rec(null, null, { id: 'done', done: true })
    const dated = { ...done, id: 'dated', due: { date: '2026-01-02' } }
    const full = rec(2, 2, { id: 'full', done: true })
    const rows = [open, done, dated, full]
    const ordinary = choice === 'done' ? [done] : [open, done]
    expect(listGroups(p, rows, view, 1).map(g => g.records)).toEqual([ordinary, [full]])
    view.stock!.section = false
    expect(listGroups(p, rows, view, 1)).toEqual(applyView(p, rows, view, 1))
  })

  it('derives a single sorted section after ordinary groups, independent of option IDs and the purchase queue', () => {
    const p = setup()
    const view = p.views[0]!
    view.sort = 'name'
    view.groupBy = 'category'
    p.props.push({ id: 'category', name: 'Choice', type: 'select', options: [{ id: 'stock:left', name: 'Запасы' }] })
    const rows = [
      rec(8, 6, { id: 'extra', text: 'D', stockBuy: { left: true } }),
      rec(0, 3, { id: 'low', text: 'B' }),
      rec(null, null, { id: 'plain', values: { category: 'stock:left' } }),
      rec(3, 3, { id: 'done', text: 'C', done: true }),
      rec(1, 1, { id: 'request', text: 'A', stockBuy: { left: true } }),
      rec(3, null, { id: 'no-norm', text: 'E' }),
      rec(null, null, { id: 'archive', done: true })
    ]
    const groups = listGroups(p, rows, view, 1)
    expect(groups.map(g => g.records.map(r => r.id))).toEqual([['plain'], ['request', 'low', 'done', 'extra', 'no-norm']])
    expect(groups[1]).toMatchObject({ stock: true, replenishCount: 2, label: 'Запасы' })
    expect(groups[1]?.key).not.toBe(groups[0]?.key)
    expect(listGroups(p, rows, { ...view, groupBy: null }, 1).at(-1)?.key).toBe(groups[1]?.key)
    expect(groups[1]?.records.map(r => isInventoryRecord(p, view, r))).toEqual([false, false, true, true, true])
    expect(isInventoryRecord(p, view, rec(8, 6))).toBe(true)
    expect(limitGroups(groups, { limit: 1, childrenOf: () => [], foldedRecords: new Set() }).shown.at(-1)).toMatchObject({ stock: true, records: [], replenishCount: 2 })
    expect(listGroups(p, [], view, 1)).toEqual([{ ...groups[1], records: [], replenishCount: 0 }])
    expect(filterRecords(rows, view).map(r => r.id)).toEqual(['extra', 'low', 'plain', 'request'])
  })

  it('respects additional rules, choice chips and dates, and never promotes nested rows to inventory', () => {
    const p = setup()
    const view = p.views[0]!
    view.dues = ['none']
    view.selectFilters = { category: ['a'] }
    view.filter.push({ field: 'left', op: 'gt', value: 1 })
    const row = rec(2, 2, { values: { category: 'a', left: 2, norm: 2 }, done: true })
    const rows = [row, { ...row, id: 'dated', due: { date: '2026-01-02' } }, { ...row, id: 'child', parentId: 'r' },
      { ...row, id: 'small', values: { category: 'a', left: 1 } }, { ...row, id: 'other', values: { category: 'b', left: 4 } }]
    expect(listGroups(p, rows, view, 1).at(-1)?.records).toEqual([row])
    view.filter = [{ field: 'done', op: 'is', value: true }]
    expect(listGroups(p, [row, { ...row, id: 'open', done: false }], view, 1).at(-1)?.records).toEqual([row])
  })

  it('keeps the original band and amount order for the second tap, then moves the refilled live row down', () => {
    const p = setup()
    const view = p.views[0]!
    view.sortProp = 'left'
    const low = rec(0, 3)
    const purchased = purchaseStock(low, p.stocks![0]!, 42)!
    const leaving = leavingWithStock({ r: false }, 'r', low, 'left')
    const other = rec(1, 2, { id: 'other' })
    const rows = [purchased, other]
    expect(listGroups(p, rows, view, 42, leaving).at(-1)?.records).toEqual(rows)
    expect(isInventoryRecord(p, view, asListed(purchased, leaving))).toBe(false)
    expect(listGroups(p, rows, view, 43).at(-1)?.records).toEqual([other, purchased])
    expect(isInventoryRecord(p, view, purchased)).toBe(true)
    expect(listGroups(p, [stepStock(purchased, p.stocks![0]!, -1)!], view, 44).at(-1)?.replenishCount).toBe(1)
  })

  it('requires explicit opt-in and a live, unambiguous binding to a local list', () => {
    const p = setup()
    const view = p.views[0]!
    const row = rec(3, 3)
    expect(stockSection({ ...p, views: [] }, view)).toBeUndefined()
    expect(stockSection({ ...p, deletedAt: 2 }, view)).toBeUndefined()
    expect(stockSection({ ...p, stocks: [config] }, view)).toBeUndefined()
    expect(stockSection({ ...p, stocks: [...p.stocks!, config] }, view)).toBeUndefined()
    expect(stockSection({ ...p, props: [] }, view)).toBeUndefined()
    expect(stockSection(p, { ...view, from: 'all' })).toBeUndefined()
    expect(stockSection(p, { ...view, layout: 'table' })).toBeUndefined()
    for (const section of [false, undefined]) {
      view.stock!.section = section
      expect(listGroups(p, [row], view, 1)).toEqual(applyView(p, [row], view, 1))
      expect(isInventoryRecord(p, view, row)).toBe(false)
    }
  })

  it('preserves the section in snapshots, the bucket and imports with remapped view IDs', () => {
    const p = setup()
    const copy = parseSnapshot(toJSON(snapshot(p)))
    const parsed = parseFile(JSON.stringify(fileOf({ ...emptySide(), pages: [p] }, 5))).side
    const target = newPage({ id: 'target', title: p.title, views: [listView('Local', { id: p.views[0]!.id })] }, 1)
    const merged = mergeSnapshot({ pages: [target], records: [], sections: [], learned: {} }, copy).changed[0]!
    expect(merged.stocks![0]!.buyViewId).not.toBe(p.views[0]!.id)
    for (const page of [copy.pages[0]!, parsed.pages[0]!, merged]) {
      const config = page.stocks![0]!
      expect(config.stockViewId).toBeUndefined()
      expect(stockSection(page, page.views.find(v => v.id === config.buyViewId)!)).toEqual(config)
    }
  })
})

describe('stock domain', () => {
  it('uses intuitive amount < norm threshold and does not confuse an empty value with zero', () => {
    for (const [amount, norm, low] of [[1, 1, false], [0, 1, true], [1, 5, true], [0.5, 2, true], [0.5, 0.5, false], [null, 1, false], [-3, 1, true], [1000, 2000, true], [0, 0, false]] as const) {
      expect(stockLow(rec(amount, norm), config)).toBe(low)
    }
    expect(stockLow(rec(NaN, 2), config)).toBe(false)
  })

  it('validates new numbers but preserves old numbers and units until explicitly edited', () => {
    for (const n of [-1, Infinity, -Infinity, NaN]) expect(validStockNumber(n)).toBe(false)
    for (const n of [0, 0.5, 1000, Number.MAX_VALUE]) expect(validStockNumber(n)).toBe(true)
    const old = rec(-10, 1000, { stockUnits: { left: 'уп' } })
    expect(editStock(old, config, { unit: '' })?.values).toEqual(old.values)
    expect(editStock(old, config, { amount: -1 })).toBeNull()
    expect(stepStock(old, config, -1)).toBeNull()
    expect(stepStock(old, config, 1)).toBeNull()
    expect(stepStock(rec(0, 3), config, -1)).toBeNull()
    expect(stepStock(rec(0.5, 3), config, -1)?.values.left).toBe(0)
    expect(stepStock(rec(100, 200), config, 1)?.values.left).toBe(101)
    expect(stockUnit(old, page(), 'left')).toBe('уп')
    expect(stockUnit(editStock(old, config, { unit: '' })!, page(), 'left')).toBe('')
    expect(stepStock(rec(Number.MAX_VALUE, 1), config, 1)).toBeNull()
  })

  it('uses the same unit for stock and norm in Markdown, including record overrides', () => {
    const p = page()
    const row = rec(2, 5)
    expect(p.props.every(prop => !prop.unit)).toBe(true)
    expect(toMarkdown([p], [row], [])).toContain('Осталось: 2, Норма: 5\n')
    p.props.find(prop => prop.id === ids.amount)!.unit = '分钟'
    expect(toMarkdown([p], [row], [])).toContain('Осталось: 2 分钟, Норма: 5 分钟')
    const override = editStock(row, config, { unit: 'уп' })!
    expect(toMarkdown([p], [override], [])).toContain('Осталось: 2 уп, Норма: 5 уп')
    expect(stockUnit(editStock(override, config, { unit: '' })!, p, ids.amount)).toBe('分钟')
  })

  it('preserves fractional stock across steps without crossing an equal norm', () => {
    const equal = stepStock(rec(2.3, 1.3, { done: true }), config, -1)!
    expect(equal.values.left).toBe(1.3)
    expect(equal.done).toBe(true)
    const restored = stepStock(rec(0.57, 1.57), config, 1)!
    expect(restored.values.left).toBe(1.57)
    expect(stockLow(restored, config)).toBe(false)
    for (const amount of [0.1234, 1e-7, 12]) {
      const raised = stepStock(rec(amount, 3), config, 1)!
      expect(stepStock(raised, config, -1)?.values.left).toBe(amount)
    }
    expect(stepStock(rec(-0.5, 1), config, 1)).toBeNull()
  })

  it('reopens on entering low and refills on purchase', () => {
    const full = rec(5, 5, { done: true, stockUnits: { left: 'уп' } })
    const low = stepStock(full, config, -1)!
    expect(low.done).toBe(false)
    expect(matchesStock(low, { mode: 'buy', amountProp: 'left', normProp: 'norm' })).toBe(true)
    const purchased = purchaseStock(low, config, 42)!
    expect(purchased).toMatchObject({ done: true, doneAt: 42, values: { left: 5, norm: 5 }, stockUnits: { left: 'уп' } })
    expect(purchaseStock(rec(0, -1), config, 42)).toBeNull()
  })

  it('enables explicitly with unique names and disables reversibly without losing properties', () => {
    const old = newPage({ props: [{ id: 'old', name: 'ОСТАЛОСЬ', type: 'number' }, { id: 'old-norm', name: 'Норма', type: 'text' }],
      views: [listView('Купить', { id: 'old-buy', filter: [{ field: 'old', op: 'empty' }] }), listView('Запасы', { id: 'old-stock' })] }, 1)
    const before = structuredClone(old)
    const enabled = enableStock(old, ids, old.views[0])
    expect(old).toEqual(before)
    expect(enabled.views.slice(0, 2)).toEqual(old.views)
    expect(enabled.props.slice(2).map(p => p.name)).toEqual(['Осталось 2', 'Норма 2'])
    expect(enabled.views.slice(2).map(v => v.name)).toEqual(['Купить 2', 'Запасы 2'])
    expect(uniqueStockName('Запасы', ['запасы', 'Запасы 2'])).toBe('Запасы 3')
    expect(() => enableStock(old, { ...ids, amount: 'old' })).toThrow()
    // Disabling stock unlocks the properties into regular number fields and detaches stock views cleanly
    const disabled = disableStock(enabled)
    expect(disabled.stocks).toEqual([])
    expect(disabled.props.find(p => p.id === ids.amount)?.normProp).toBeUndefined()
    expect(disabled.views.every(v => !v.stock)).toBe(true)
    expect(disabled.views.some(v => v.id === ids.stock)).toBe(false)
  })

  it('filters buy and stock without overriding additional user filters', () => {
    const p = page()
    const buy = p.views.find(v => v.id === 'buy')!
    const stock = p.views.find(v => v.id === 'stock')!
    const rows = [rec(null, null, { id: 'ordinary' }), rec(1, 2, { id: 'low' }), rec(2, 2, { id: 'full' }), rec(0, 1, { id: 'done', done: true })]
    expect(filterRecords(rows, buy).map(r => r.id)).toEqual(['ordinary', 'low'])
    expect(filterRecords(rows, stock).map(r => r.id)).toEqual(['low', 'full', 'done'])
    expect(filterRecords(rows, { ...buy, filter: [...buy.filter, { field: 'left', op: 'empty' }] }).map(r => r.id)).toEqual(['ordinary'])
  })

  it('starts new shopping templates cleanly without stocks until explicitly enabled, then adopts Купить and round-trips cleanly', () => {
    const base = newPage({}, 1)
    const p = { ...base, ...applyTemplate(base, 'shop') }
    expect(p.stocks).toEqual([])
    const buyBefore = p.views[0]!
    const enabled = enableStock(p, ids, buyBefore)
    expect(enabled.stocks).toHaveLength(1)
    const s = enabled.stocks![0]!
    expect(s.buyViewId).toBe(buyBefore.id)
    expect(enabled.views.map(v => v.name)).toEqual(['Купить', 'Куплено', 'Запасы'])
    expect(enabled.props.find(x => x.id === s.amountProp)?.normProp).toBe(s.normProp)
    expect(enabled.views.find(x => x.id === s.buyViewId)?.stock?.mode).toBe('buy')
    expect(enabled.views.find(x => x.id === s.stockViewId)?.filter).toEqual([{ field: s.amountProp, op: 'notEmpty' }])

    // Disabling stock strips amountProp from shown and keeps the primary working view intact
    const disabled = disableStock(enabled)
    expect(disabled.stocks).toEqual([])
    expect(disabled.views.map(v => v.name)).toEqual(['Купить', 'Куплено'])
    expect(disabled.views[0]!.shown).not.toContain(s.amountProp)
    expect(disabled.views[0]!.filter).toEqual([{ field: 'done', op: 'is', value: false }])
  })

  it('disables stock without erasing ordinary amount filters on the unlocked property', () => {
    const p = page()
    const buy = p.views.find(v => v.id === 'buy')!
    const empty = { field: 'left', op: 'empty' } as const
    buy.filter.push(empty)
    const archive = listView('Куплено', { filter: [{ field: 'done', op: 'is', value: true }, empty] })
    const custom = listView('Запасы', { filter: [{ field: 'left', op: 'notEmpty' }] })
    p.views.push(archive, custom)
    const { views } = disableStock(p)
    expect(views.find(v => v.id === buy.id)?.filter).toContainEqual(empty)
    expect(views.find(v => v.id === custom.id)?.filter).toEqual(custom.filter)
    expect(views.find(v => v.id === archive.id)?.filter).toEqual([{ field: 'done', op: 'is', value: true }])
    expect(archive.filter).toHaveLength(2)
  })

  it('round trips JSON and merges separate stock configurations by ID, not by name', () => {
    const source = page()
    const row = rec(5, 5, { stockUnits: { left: 'уп' }, stockBuy: { left: true } })
    const copy = parseSnapshot(toJSON(snapshot(source, [row]), 2))
    expect(copy.pages[0]!.stocks).toEqual(source.stocks)
    expect(copy.records[0]).toEqual(row)
    expect(toMarkdown([source], [row], [])).toContain('Осталось: 5 уп')
    const target = enableStock(newPage({ id: 'target', title: 'Покупки' }, 1), { amount: 'a', norm: 'n', buy: 'b', stock: 's' })
    const merged = mergeSnapshot({ pages: [target], records: [], sections: [], learned: {} }, copy)
    const p = merged.changed[0]!
    expect(p.stocks).toHaveLength(2)
    const imported = p.stocks![1]!
    expect(imported.amountProp).not.toBe('a')
    expect(p.props.find(x => x.id === imported.amountProp)).toMatchObject({ name: 'Осталось 2', normProp: imported.normProp })
    expect(merged.records[0]!.stockUnits?.[imported.amountProp]).toBe('уп')
    expect(merged.records[0]!.stockBuy?.[imported.amountProp]).toBe(true)
    expect(p.views.find(v => v.id === imported.buyViewId)?.stock?.amountProp).toBe(imported.amountProp)
  })

  it('reads old snapshots without enabling or truncating anything', () => {
    const old = newPage({ id: 'old', title: 'Старое', props: [{ id: 'left', name: 'Осталось', type: 'number' }] }, 1)
    const data = parseSnapshot(JSON.stringify(snapshot(old, [rec(-1234, null)])))
    expect(data.pages[0]!.stocks).toBeUndefined()
    expect(data.records[0]!.values.left).toBe(-1234)
  })

  it('stops an entire import rather than merging an unrelated stock property with a colliding ID', () => {
    const source = page()
    const incoming = rec(3, 5, { id: 'incoming', stockUnits: { left: 'л' }, stockBuy: { left: true } })
    const target = newPage({ id: 'target', title: 'Покупки', props: [
      { id: 'left', name: 'Осталось', type: 'number' }, { id: 'norm', name: 'Норма', type: 'number' }
    ], views: [listView('Купить', { id: 'buy' }), listView('Запасы', { id: 'stock' })] }, 1)
    const existing = rec(null, null, { id: 'existing', pageId: 'target' })
    const before = structuredClone({ target, existing, source, incoming })
    conflict(() => mergeSnapshot({ pages: [target], records: [existing], sections: [], learned: {} }, snapshot(source, [incoming])), 'stock-schema')
    expect({ target, existing, source, incoming }).toEqual(before)
  })

  it('does not double a repeated import, including remapped view IDs, nested records and links', () => {
    const source = page()
    const parent = rec(3, 5, { id: 'parent', stockUnits: { left: 'л' }, stockBuy: { left: true }, links: ['child', 'page'] })
    const child = rec(null, null, { id: 'child', text: 'Деталь', parentId: 'parent', links: ['parent'] })
    const copy = snapshot(source, [parent, child])
    const target = newPage({ id: 'target', title: 'Покупки', views: [listView('Мой вид', { id: 'buy' })] }, 1)
    const here = { pages: [target], records: [], sections: [], learned: {} }
    const first = mergeSnapshot(here, copy)
    const mergedPage = first.changed[0]!
    const s = mergedPage.stocks![0]!
    expect(s.buyViewId).not.toBe('buy')
    expect(mergedPage.props.find(p => p.id === s.amountProp)?.normProp).toBe('norm')
    expect(first.records.find(r => r.id === 'parent')).toMatchObject({ values: { left: 3, norm: 5 }, stockUnits: { left: 'л' }, links: ['child', 'target'] })
    expect(first.records.find(r => r.id === 'child')).toMatchObject({ parentId: 'parent', links: ['parent'] })
    const applied = applyMerge(here, first)
    const again = mergeSnapshot(applied, copy)
    expect(again.pages).toEqual([])
    expect(again.records).toEqual([])
    expect(again.changed).toEqual([])
    expect(applied.pages[0]!.stocks).toHaveLength(1)
  })

  it('stops on different identities with the same name, including a nested match', () => {
    const source = page()
    const target = { ...source, id: 'target' }
    const parent = rec(2, 5, { id: 'parent' })
    const child = rec(null, null, { id: 'child', text: 'Подпункт', parentId: 'parent' })
    const here = { pages: [target], records: [{ ...parent, pageId: 'target' }, { ...child, id: 'other', pageId: 'target' }], sections: [], learned: {} }
    const before = structuredClone(here)
    conflict(() => mergeSnapshot(here, snapshot(source, [parent, child])), 'record-name')
    expect(here).toEqual(before)
    const renamedParent = { ...parent, id: 'different', pageId: 'target' }
    conflict(() => mergeSnapshot({ ...here, records: [renamedParent] }, snapshot(source, [parent])), 'record-name')
  })

  it('stops on equal record IDs with different amounts, norms, units or purchase intent', () => {
    const source = page()
    const target = { ...source, id: 'target' }
    const incoming = rec(3, 5, { id: 'same', stockUnits: { left: 'л' }, stockBuy: { left: true } })
    const original = { ...incoming, pageId: 'target' }
    const variants = [
      { ...original, values: { left: 4, norm: 5 } },
      { ...original, values: { left: 3, norm: 6 } },
      { ...original, stockUnits: { left: 'уп' } },
      { ...original, stockBuy: {} }
    ]
    for (const local of variants) {
      conflict(() => mergeSnapshot({ pages: [target], records: [local], sections: [], learned: {} }, snapshot(source, [incoming])), 'stock-data')
    }
    const ok = mergeSnapshot({ pages: [target], records: [original], sections: [], learned: {} }, snapshot(source, [incoming]))
    expect(ok.records).toEqual([])
    expect(ok.changed).toEqual([])
  })

  it('stops on equal IDs belonging to another page or parent, and on changed stock schema', () => {
    const source = page()
    const target = { ...source, id: 'target' }
    const incoming = rec(1, 2, { id: 'same' })
    const elsewhere = { ...incoming, pageId: 'elsewhere' }
    const here = { pages: [target], records: [elsewhere], sections: [], learned: {} }
    conflict(() => mergeSnapshot(here, snapshot(source, [incoming])), 'record-id')
    conflict(() => mergeSnapshot({ ...here, records: [{ ...elsewhere, pageId: 'target', parentId: 'someone' }] }, snapshot(source, [incoming])), 'record-id')
    const changedUnit = { ...target, props: target.props.map(p => p.id === 'left' ? { ...p, unit: 'л' } : p) }
    conflict(() => mergeSnapshot({ ...here, pages: [changedUnit], records: [] }, snapshot(source, [incoming])), 'stock-schema')
  })

  it('stops on ambiguous page names and record IDs already used by pages', () => {
    const source = page()
    const first = { ...source, id: 'first' }
    const second = { ...source, id: 'second' }
    const here = { pages: [first, second], records: [], sections: [], learned: {} }
    conflict(() => mergeSnapshot(here, snapshot(source)), 'page-name')
    const collision = rec(1, 2, { id: 'other-page' })
    const other = newPage({ id: 'other-page', title: 'Другая' }, 1)
    conflict(() => mergeSnapshot({ ...here, pages: [first, other] }, snapshot(source, [collision])), 'record-id')
  })

  it('uses an identical record ID rather than a different record with its old name', () => {
    const source = page()
    const target = { ...source, id: 'target' }
    const incoming = rec(3, 5, { id: 'same' })
    const renamed = { ...incoming, pageId: 'target', text: 'Новое название' }
    const namesake = { ...incoming, id: 'namesake', pageId: 'target' }
    const result = mergeSnapshot({ pages: [target], records: [renamed, namesake], sections: [], learned: {} }, snapshot(source, [incoming]))
    expect(result.records).toEqual([])
  })

  it('stops rather than losing an unresolved link or a changed link on an existing record', () => {
    const source = page()
    const target = { ...source, id: 'target' }
    const incoming = rec(1, 2, { id: 'same', links: ['missing'] })
    const here = { pages: [target], records: [], sections: [], learned: {} }
    conflict(() => mergeSnapshot(here, snapshot(source, [incoming])), 'record-links')
    const linked = { ...incoming, links: ['page'] }
    const local = { ...linked, pageId: 'target', links: [] }
    conflict(() => mergeSnapshot({ ...here, records: [local] }, snapshot(source, [linked])), 'record-links')
  })

  it('keeps stock fields through the bucket format and applies whole-object last-write-wins', () => {
    const remotePage = { ...page(), updatedAt: 3 }
    const remoteRecord = rec(1, 5, { updatedAt: 4, stockUnits: { left: 'уп' }, stockBuy: { left: true } })
    const remote = { ...emptySide(), pages: [remotePage], records: [remoteRecord] }
    const parsed = parseFile(JSON.stringify(fileOf(remote, 5))).side
    expect(parsed.pages[0]!.stocks).toEqual(remotePage.stocks)
    expect(parsed.records[0]).toEqual(remoteRecord)
    const local = { ...emptySide(), records: [rec(2, 5, { updatedAt: 2, stockUnits: { left: 'л' } })] }
    const merged = mergeSides(local, parsed)
    expect(merged.take.records).toEqual([remoteRecord])
  })
})
