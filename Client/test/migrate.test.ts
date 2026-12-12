import { describe, expect, it } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { Storage } from '~/db/idb'
import { newPage, newRecord } from '~/domain/factory'
import { doneViewOf, isPlainDoneView, migrateDataset, migratePage, MIGRATION_VERSION, showsInlineDone, visiblePageViews } from '~/domain/migrate'
import { formatQuantity, parseQuantity, stepQuantity } from '~/domain/quantity'
import { applyTemplate, listView } from '~/domain/templates'
import type { Page, Rec } from '~/domain/types'
import { useDataStore } from '~/stores/data'

const now = 1_700_000_000_000

describe('startup data migration and view visibility', () => {
  it('upgrades a pre-stocks shopping page losslessly without losing values, order, or updatedAt', () => {
    const legacyPage: Page = {
      ...newPage({
        id: 'shop-old',
        title: 'Покупки',
        template: 'shop',
        hasDone: true,
        updatedAt: 12345,
        props: [
          { id: 'f-qty', name: 'Количество', type: 'text' },
          { id: 'f-dept', name: 'Отдел', type: 'select', options: [{ id: 'o-1', name: 'Молочное' }] },
          { id: 'f-left', name: 'Осталось', type: 'number', unit: 'шт', normProp: 'f-norm' },
          { id: 'f-norm', name: 'Норма', type: 'number', unit: 'шт' }
        ],
        views: [
          listView('Купить', { id: 'v-buy', filter: [{ field: 'done', op: 'is', value: false }], groupBy: 'f-dept', shown: ['f-qty'] }),
          listView('Запасы', { id: 'v-stock', filter: [{ field: 'f-left', op: 'notEmpty' }], shown: ['f-left'] }),
          listView('Готово', { id: 'v-done', filter: [{ field: 'done', op: 'is', value: true }], shown: [] })
        ]
      }, now),
      stocks: undefined
    }
    const legacyRec = {
      ...newRecord({
        id: 'r-milk',
        pageId: 'shop-old',
        text: 'Молоко',
        values: { 'f-qty': '2 л', 'f-dept': 'o-1', 'f-left': 1, 'f-norm': 2 },
        updatedAt: 54321
      }, now),
      tags: undefined as unknown as Rec['tags']
    }

    const res = migrateDataset({ pages: [legacyPage], records: [legacyRec], sections: [], entries: [] })
    expect(res.changedPages).toHaveLength(1)
    expect(res.changedRecords).toHaveLength(1)

    const upgraded = res.data.pages[0]!
    expect(upgraded.updatedAt).toBe(12345)
    expect(upgraded.props.map(p => p.id)).toEqual(['f-qty', 'f-dept', 'f-left', 'f-norm'])
    expect(upgraded.views.map(v => v.name)).toEqual(['Купить', 'Запасы', 'Сделано'])
    expect(upgraded.stocks).toEqual([{ amountProp: 'f-left', normProp: 'f-norm', buyViewId: 'v-buy', stockViewId: 'v-stock' }])
    expect(upgraded.views[0]!.groupBy).toBeNull()
    expect(upgraded.views[0]!.shown).toEqual(['f-qty', 'f-left'])
    expect(upgraded.views[0]!.stock).toEqual({ mode: 'buy', amountProp: 'f-left', normProp: 'f-norm' })

    const rec = res.data.records[0]!
    expect(rec.updatedAt).toBe(54321)
    expect(rec.values).toEqual({ 'f-qty': '2 л', 'f-dept': 'o-1', 'f-left': 1, 'f-norm': 2 })
    expect(rec.tags).toEqual([])

    // Idempotent on second run at current schemaVersion
    const second = migrateDataset(res.data, MIGRATION_VERSION)
    expect(second.changedPages).toHaveLength(0)
    expect(second.changedRecords).toHaveLength(0)

    // Re-enabling grouping manually after v3 is preserved across reloads
    const regrouped = {
      ...res.data,
      pages: [{ ...upgraded, views: upgraded.views.map((v, i) => i === 0 ? { ...v, groupBy: 'f-dept' } : v) }]
    }
    const third = migrateDataset(regrouped, MIGRATION_VERSION)
    expect(third.changedPages).toHaveLength(0)
    expect(third.data.pages[0]!.views[0]!.groupBy).toBe('f-dept')
  })

  it('persists migrated data in IndexedDB on store init without losing existing records', async () => {
    const dbName = `cerulean-migrate-test-${Math.random().toString(36).slice(2)}`
    const storage = await Storage.open(dbName)
    const oldShop: Page = {
      ...newPage({
        id: 'p-old',
        title: 'Покупки',
        template: 'shop',
        hasDone: true,
        props: [
          { id: 'left', name: 'Осталось', type: 'number', unit: 'шт', normProp: 'norm' },
          { id: 'norm', name: 'Норма', type: 'number', unit: 'шт' }
        ],
        views: [
          listView('Купить', { id: 'v-buy', filter: [{ field: 'done', op: 'is', value: false }], shown: [] }),
          listView('Запасы', { id: 'v-stock', filter: [{ field: 'left', op: 'notEmpty' }], shown: ['left'] }),
          listView('Готово', { id: 'v-done', filter: [{ field: 'done', op: 'is', value: true }], shown: [] })
        ]
      }, now),
      stocks: undefined
    }
    const inbox = newPage({ id: 'p-inbox', kind: 'inbox', title: 'Входящие' }, now)
    const today = newPage({ id: 'p-today', kind: 'today', title: 'Сегодня' }, now)
    const item = newRecord({ id: 'r-1', pageId: 'p-old', text: 'Яблоки', values: { left: 1, norm: 3 } }, now)
    await storage.replaceAll({ pages: [inbox, today, oldShop], records: [item], sections: [], entries: [] }, new Map())
    storage.close()

    setActivePinia(createPinia())
    const data = useDataStore()
    await data.init({ dbName })
    await data.flush()

    expect(data.pages['p-old']?.stocks).toEqual([{ amountProp: 'left', normProp: 'norm', buyViewId: 'v-buy', stockViewId: 'v-stock' }])
    expect(data.pages['p-old']?.views.map(v => v.name)).toEqual(['Купить', 'Запасы', 'Сделано'])
    expect(data.records['r-1']?.text).toBe('Яблоки')
    expect(data.records['r-1']?.values).toEqual({ left: 1, norm: 3 })

    // Verify stored schemaVersion and migrated page survived reload in IDB
    const verify = await Storage.open(dbName)
    const reloaded = await verify.load()
    verify.close()
    expect(reloaded.meta.get('schemaVersion')).toBe(MIGRATION_VERSION)
    expect(reloaded.pages.find(p => p.id === 'p-old')?.stocks).toHaveLength(1)
    expect(reloaded.records).toHaveLength(1)
  })

  it('hides plain done-archive tabs while keeping real user views, active views, and custom done views visible', () => {
    const base = newPage({ title: 'Быстрый старт' }, now)
    expect(visiblePageViews(base, base.views).map(v => v.name)).toEqual(['Список'])
    expect(doneViewOf(base)?.name).toBe('Сделано')
    expect(showsInlineDone(base, base.views[0]!)).toBe(true)

    const shop = { ...base, ...applyTemplate(base, 'shop') }
    expect(visiblePageViews(shop, shop.views).map(v => v.name)).toEqual(['Купить', 'Запасы'])
    expect(doneViewOf(shop)?.name).toBe('Куплено')
    expect(showsInlineDone(shop, shop.views[0]!)).toBe(true)
    expect(showsInlineDone(shop, shop.views[1]!)).toBe(false)

    const todo = { ...base, ...applyTemplate(base, 'todo') }
    expect(visiblePageViews(todo, todo.views).map(v => v.name)).toEqual(['Список', 'Календарь'])

    // Custom table, grouped, sorted, or user-renamed done views are NOT collapsed
    const customTable = listView('Архив таблицей', { layout: 'table', filter: [{ field: 'done', op: 'is', value: true }] })
    const customGrouped = listView('Сделано', { groupBy: 'due', filter: [{ field: 'done', op: 'is', value: true }] })
    const customNamed = listView('Сделано', { named: true, filter: [{ field: 'done', op: 'is', value: true }] })
    expect(isPlainDoneView(base, customTable)).toBe(false)
    expect(isPlainDoneView(base, customGrouped)).toBe(false)
    expect(isPlainDoneView(base, customNamed)).toBe(false)
    expect(visiblePageViews(base, [...base.views, customTable]).map(v => v.name)).toEqual(['Список', 'Архив таблицей'])

    // Filtering an active view to «Сделано» never vanishes the active view
    const activeDone = listView('Сделано', { id: 'v-active', filter: [{ field: 'done', op: 'is', value: true }] })
    expect(visiblePageViews(base, [base.views[0]!, activeDone], 'v-active').map(v => v.id)).toContain('v-active')

    // Already-clean page does not report changed
    expect(migratePage(shop).changed).toBe(false)
  })

  it('respects user hidden toggles, never converts arbitrary non-shop normProp pages, and repairs array record values', () => {
    const base = newPage({ title: 'Покупки' }, now)
    const shop = { ...base, ...applyTemplate(base, 'shop') }
    // User explicitly hides «Осталось» from shown in «Купить» — migratePage must NOT force it back
    const userHidden: Page = {
      ...shop,
      views: shop.views.map(v => v.stock?.mode === 'buy' ? { ...v, shown: [] } : v)
    }
    expect(migratePage(userHidden).changed).toBe(false)
    expect(migratePage(userHidden).page.views[0]!.shown).toEqual([])

    // Arbitrary non-shop page with normProp stays untouched
    const customPage: Page = {
      ...newPage({
        id: 'p-custom',
        title: 'Склад',
        hasDone: true,
        props: [
          { id: 'f-left', name: 'Осталось', type: 'number', normProp: 'f-norm' },
          { id: 'f-norm', name: 'Норма', type: 'number' }
        ],
        views: [listView('Список', { id: 'v-1', filter: [{ field: 'done', op: 'is', value: false }] })]
      }, now),
      stocks: undefined
    }
    expect(migratePage(customPage).changed).toBe(false)
    expect(migratePage(customPage).page.stocks).toBeUndefined()

    // Malformed array rec.values is repaired to {}
    const brokenRec = {
      ...newRecord({ id: 'r-broken', pageId: 'p-custom', text: 'Проверка' }, now),
      values: ['bad'] as unknown as Rec['values']
    }
    const res = migrateDataset({ pages: [customPage], records: [brokenRec], sections: [], entries: [] })
    expect(res.changedRecords).toHaveLength(1)
    expect(res.data.records[0]!.values).toEqual({})
  })
})

describe('quantity helpers', () => {
  it('parses, formats, and steps quantities while preserving units', () => {
    expect(parseQuantity('2 л')).toEqual({ amount: 2, unit: 'л' })
    expect(parseQuantity('1,5 кг')).toEqual({ amount: 1.5, unit: 'кг' })
    expect(parseQuantity('10 шт')).toEqual({ amount: 10, unit: 'шт' })
    expect(parseQuantity('не число')).toBeNull()
    expect(formatQuantity(1.5, 'кг')).toBe('1,5 кг')
    expect(stepQuantity('2 л', 1)).toBe('3 л')
    expect(stepQuantity('2 л', -1)).toBe('1 л')
    expect(stepQuantity('300 г', 1)).toBe('400 г')
    expect(stepQuantity('300 г', -1)).toBe('200 г')
    expect(stepQuantity('', 1, 'шт')).toBe('1 шт')
  })
})
