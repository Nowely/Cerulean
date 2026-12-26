import { describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { Storage } from '~/db/idb'
import { parseFile } from '~/domain/bucket'
import { parseSnapshot, toJSON, toMarkdown } from '~/domain/export'
import { DEFAULT_SETTINGS, newPage, newRecord } from '~/domain/factory'
import { isPlainDoneView } from '~/domain/archive'
import { doneViewOf, MIGRATIONS, migrateDataset, migratePage, migrateRecord, MIGRATION_VERSION, showsInlineDone, visiblePageViews, type MigrationStep } from '~/domain/migrate'
import { formatRecordProp, quantityProp, TYPE_CATALOG } from '~/domain/props'
import { formatQuantity, parseQuantity, stepQuantity } from '~/domain/quantity'
import { enableStock } from '~/domain/stock'
import { applyTemplate, listView } from '~/domain/templates'
import type { Page, PropType, Rec } from '~/domain/types'
import { useDataStore } from '~/stores/data'

const now = 1_700_000_000_000

describe('startup data migration and view visibility', () => {
  it('keeps every current type and saved value when importing an unversioned schema and moving a record', async () => {
    const props = TYPE_CATALOG.map(({ type, defaultName }) => ({
      id: type, type, name: defaultName,
      ...(type === 'select' ? { options: [{ id: 'old', name: 'Утро' }] } : {})
    }))
    const values = { text: 'Чай', number: 0, select: 'old', date: '2026-10-25', checkbox: true, url: 'https://example.org/Ab', link: 'Кухня' }
    const retired = { id: 'link', type: 'relation', name: 'Связь' }
    const page = newPage({
      title: 'Планы',
      templates: [{ id: 'tpl', name: 'Завтрак', subs: [], body: null, values }]
    }, now)
    const row = newRecord({ pageId: page.id, text: 'Завтрак', values, updatedAt: now + 1 }, now)
    const legacy = parseSnapshot(JSON.stringify({
      app: 'cerulean', version: 1, pages: [{ ...page, props: [...props, retired] }], records: [row]
    }))
    const dbName = 'old-property-types'
    const data = useDataStore(createPinia())
    await data.init({ dbName })
    await data.importSnapshot(legacy)
    await data.flush()

    const reopened = useDataStore(createPinia())
    await reopened.init({ dbName })
    expect(reopened.pages[page.id]!.props).toEqual([...props, { ...retired, type: 'text' }])
    expect(reopened.records[row.id]).toMatchObject({ values, addedAt: now, updatedAt: now + 1 })
    expect(reopened.createFromRecordTemplate(page.id, 'tpl')?.values).toEqual(values)

    const target = reopened.createPage({
      title: 'Архив',
      props: props.map(p => ({
        ...p, id: `to-${p.type}`,
        ...(p.type === 'select' ? { options: [{ id: 'new', name: 'Утро' }] } : {})
      }))
    })
    expect(await reopened.prepareMove([row.id]).run({ page: target, create: false })).toMatchObject({ moved: 1 })
    await reopened.flush()
    const db = await Storage.open(dbName)
    const saved = await db.load()
    db.close()
    const moved = saved.records.find(r => r.id === row.id)!
    expect(moved.pageId).toBe(target.id)
    expect(moved.addedAt).toBe(now)
    expect(moved.updatedAt).toBeGreaterThan(now + 1)
    expect(moved.values).toEqual({
      ...values, 'to-text': 'Чай', 'to-number': 0, 'to-select': 'new',
      'to-date': '2026-10-25', 'to-checkbox': true, 'to-url': 'https://example.org/Ab'
    })
  })

  it('upgrades a pre-stocks shopping page losslessly without losing values, order, or updatedAt', () => {
    const legacyPage: Page = {
      ...newPage({
        id: 'shop-old',
        quantityPropId: undefined,
        departmentPropId: undefined,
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
    expect(upgraded.quantityPropId).toBe('f-qty')
    expect(upgraded.departmentPropId).toBe('f-dept')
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

  it('replays the one-time shopping migration after an aborted write without advancing the schema', async () => {
    const dbName = 'migration-abort'
    const db = await Storage.open(dbName)
    const page = newPage({
      title: 'Покупки', template: 'shop', updatedAt: 123,
      props: [{ id: 'dep', name: 'Отдел', type: 'select', options: [] }],
      views: [listView('Купить', { groupBy: 'dep' })]
    })
    const item = newRecord({ pageId: page.id, text: 'Milk', updatedAt: 456 })
    await db.replaceAll({ pages: [page], records: [{ ...item, tags: undefined } as unknown as Rec], sections: [], entries: [] }, new Map([['schemaVersion', 2]]))
    const open = async () => {
      const data = useDataStore(createPinia())
      await data.init({ dbName })
      await data.flush()
      return data
    }
    const put = IDBObjectStore.prototype.put
    vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(function (this: IDBObjectStore, value, key) {
      const request = put.call(this, value, key)
      if (this.name === 'pages') request.onsuccess = () => this.transaction.abort()
      return request
    })
    const first = await open().finally(() => vi.restoreAllMocks())
    expect(first.writeFailed).toBeTruthy()
    expect(first.records[item.id]?.text).toBe('Milk')
    expect(first.pages[page.id]?.views[0]?.groupBy).toBeNull()
    const original = await db.load()
    expect(original.meta.get('schemaVersion')).toBe(2)
    expect(original.pages[0]?.views[0]?.groupBy).toBe('dep')
    expect(original.records[0]?.tags).toBeUndefined()
    const second = await open()
    expect(second.pages[page.id]?.views[0]?.groupBy).toBeNull()
    const saved = await db.load()
    expect(saved.meta.get('schemaVersion')).toBe(MIGRATION_VERSION)
    expect(saved.pages[0]?.updatedAt).toBe(123)
    expect(saved.records[0]).toMatchObject({ tags: [], updatedAt: 456 })
    second.updateView(page.id, page.views[0]!.id, { groupBy: 'dep' })
    await second.flush()
    expect((await open()).pages[page.id]?.views[0]?.groupBy).toBe('dep')
    db.close()
  })

  it('resolves old shopping roles once and keeps custom archive names across snapshot and bucket reads', () => {
    const original = newPage({
      quantityPropId: undefined, departmentPropId: undefined,
      props: [
        { id: 'qty', name: 'Количество', type: 'number' },
        { id: 'status', name: 'Status', type: 'select' },
        { id: 'dept', name: 'Aisle', type: 'select', options: [{ id: 'cold', name: 'Cold' }] }
      ],
      views: [listView('Готово', { named: true, filter: [{ field: 'done', op: 'is', value: true }] })]
    })
    expect(migratePage(original).page.departmentPropId).toBeNull()
    const pages = [{ ...original, departmentMemory: { dept: { milk: 'cold' } } }]
    const snapshot = parseSnapshot(JSON.stringify({ app: 'cerulean', version: 1, pages, records: [] }))
    const bucket = parseFile(JSON.stringify({ app: 'cerulean', format: 1, pages }))
    for (const page of [snapshot.pages[0]!, bucket.side.pages[0]!]) {
      expect(page).toMatchObject({ quantityPropId: 'qty', departmentPropId: 'dept', views: [{ name: 'Готово' }] })
      expect(migratePage(page).changed).toBe(false)
    }
  })

  it('hides plain done-archive tabs while keeping real user views, active views, and custom done views visible', () => {
    const base = newPage({ title: 'Быстрый старт' }, now)
    expect(visiblePageViews(base, base.views).map(v => v.name)).toEqual(['Список'])
    expect(doneViewOf(base)?.name).toBe('Сделано')
    expect(showsInlineDone(base, base.views[0]!)).toBe(true)

    const shop = { ...base, ...applyTemplate(base, 'shop') }
    expect(visiblePageViews(shop, shop.views).map(v => v.name)).toEqual(['Купить'])
    expect(doneViewOf(shop)?.name).toBe('Куплено')
    expect(showsInlineDone(shop, shop.views[0]!)).toBe(true)

    const stockedShop = enableStock(shop, { amount: 'left', norm: 'norm', buy: 'buy', stock: 'stock' }, shop.views[0])
    expect(visiblePageViews(stockedShop, stockedShop.views).map(v => v.name)).toEqual(['Купить', 'Запасы'])
    expect(showsInlineDone(stockedShop, stockedShop.views.find(v => v.id === 'stock')!)).toBe(false)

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
    const plain = { ...base, ...applyTemplate(base, 'shop') }
    const shop = enableStock(plain, { amount: 'left', norm: 'norm', buy: 'buy', stock: 'stock' }, plain.views[0])
    // User explicitly hides «Осталось» from shown in the buy view — migratePage must NOT force it back
    const userHidden: Page = {
      ...shop,
      views: shop.views.map(v => v.stock?.mode === 'buy' ? { ...v, shown: [] } : v)
    }
    expect(migratePage(userHidden).changed).toBe(false)
    expect(migratePage(userHidden).page.views.find(v => v.stock?.mode === 'buy')!.shown).toEqual([])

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

  it('normalizes PR #23-#24 v4 schema (retired relation type, singleton system props, dangling view refs, bad repeat, local view folds)', () => {
    expect(MIGRATION_VERSION).toBe(4)
    expect(MIGRATIONS.map(s => s.version)).toEqual([3, 4])

    const dirtyPage: Page = newPage({
      id: 'p-v4',
      title: 'Проекты',
      updatedAt: 77777,
      props: [
        { id: 'f-rel', name: 'Связь', type: 'relation' as unknown as PropType },
        { id: 'f-c1', name: 'Создано', type: 'created' },
        { id: 'f-c2', name: 'Создано 2', type: 'created' },
        { id: 'f-u1', name: 'Изменено', type: 'updated' },
        { id: 'f-u2', name: 'Изменено 2', type: 'updated' },
        { id: 'f-num', name: 'Сумма', type: 'number', unit: '₽' }
      ],
      views: [
        listView('Список', {
          id: 'v-main',
          groupBy: 'f-gone',
          sortProp: 'f-gone',
          sortDir: 'desc',
          summary: { propId: 'f-rel', op: 'sum' },
          shown: ['due', 'f-rel', 'f-gone'],
          hiddenCols: ['f-num', 'f-gone'],
          emptyCounters: ['f-num', 'f-gone'],
          selectFilters: { 'f-gone': ['o-1'] },
          filter: [
            { field: 'done', op: 'is', value: false },
            { field: 'f-gone', op: 'notEmpty' }
          ],
          folded: ['group-a']
        }),
        listView('Пустой', {
          id: 'v-empty-counters',
          emptyCounters: []
        })
      ]
    }, now)

    const dirtyRec: Rec = newRecord({
      id: 'r-v4',
      pageId: 'p-v4',
      text: 'Тест',
      updatedAt: 88888,
      values: { 'f-rel': 'Проект А', 'f-num': 100 },
      due: { date: '2026-12-15', time: '10:00', repeat: { every: 0, unit: 'day' } }
    }, now)

    const res = migrateDataset({ pages: [dirtyPage], records: [dirtyRec], sections: [], entries: [] }, 3)
    const p = res.data.pages[0]!
    expect(p.updatedAt).toBe(77777)
    expect(p.props.map(x => [x.id, x.type])).toEqual([
      ['f-rel', 'text'],
      ['f-c1', 'created'],
      ['f-u1', 'updated'],
      ['f-num', 'number']
    ])
    const v = p.views[0]!
    expect(v.groupBy).toBeNull()
    expect(v.sortProp).toBeUndefined()
    expect(v.summary).toBeNull()
    expect(v.shown).toEqual(['due', 'f-rel'])
    expect(v.hiddenCols).toEqual(['f-num'])
    expect(v.emptyCounters).toEqual(['f-num'])
    expect(p.views[1]!.emptyCounters).toBeUndefined()
    // Stale filter / selectFilters stay intact by design so filters never silently broaden
    expect(v.selectFilters).toEqual({ 'f-gone': ['o-1'] })
    expect(v.filter).toEqual([
      { field: 'done', op: 'is', value: false },
      { field: 'f-gone', op: 'notEmpty' }
    ])
    expect(v.folded).toBeUndefined()

    // Record values preserved; invalid repeat stripped while valid date+time kept
    const r = res.data.records[0]!
    expect(r.updatedAt).toBe(88888)
    expect(r.values).toEqual({ 'f-rel': 'Проект А', 'f-num': 100 })
    expect(r.due).toEqual({ date: '2026-12-15', time: '10:00' })

    // Valid repeat stays untouched
    const validRec = newRecord({
      id: 'r-ok',
      pageId: 'p-v4',
      text: 'Ежедневно',
      due: { date: '2026-12-15', repeat: { every: 1, unit: 'day', weekdays: true } }
    }, now)
    expect(migrateRecord(validRec).changed).toBe(false)

    // Snapshot round-trip stamps schemaVersion = MIGRATION_VERSION and normalizes legacy snapshots
    const json = toJSON({ pages: [p], records: [r], sections: [], entries: [], settings: DEFAULT_SETTINGS, learned: {} }, now)
    const parsed = parseSnapshot(json)
    expect(parsed.schemaVersion).toBe(MIGRATION_VERSION)
    expect(parsed.pages[0]!.props.find(x => x.id === 'f-rel')?.type).toBe('text')
  })

  it('executes future ordered MigrationStep entries only above fromVersion without touching earlier steps', () => {
    const page = newPage({ id: 'p-future', title: 'Будущее', updatedAt: 42 }, now)
    const ran: number[] = []
    const steps: MigrationStep[] = [
      ...MIGRATIONS,
      {
        version: 6,
        name: 'future-v6',
        run: (data) => {
          ran.push(6)
          return { data: { ...data, pages: data.pages.map(p => ({ ...p, description: `${p.description ?? ''}+v6` })) }, changedPages: [page.id], changedRecords: [] }
        }
      },
      {
        version: 5,
        name: 'future-v5',
        run: (data) => {
          ran.push(5)
          return { data: { ...data, pages: data.pages.map(p => ({ ...p, description: 'v5' })) }, changedPages: [page.id], changedRecords: [] }
        }
      }
    ]

    const upgraded = migrateDataset({ pages: [page], records: [], sections: [], entries: [] }, MIGRATION_VERSION, steps)
    expect(ran).toEqual([5, 6])
    expect(upgraded.changedPages).toHaveLength(1)
    expect(upgraded.data.pages[0]!.description).toBe('v5+v6')
    expect(upgraded.data.pages[0]!.updatedAt).toBe(42)

    // Already at v6: no future steps run again
    ran.length = 0
    const repeat = migrateDataset(upgraded.data, 6, steps)
    expect(ran).toEqual([])
    expect(repeat.changedPages).toHaveLength(0)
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
    expect(stepQuantity('300 г', 1)).toBe('301 г')
    expect(stepQuantity('300 г', -1)).toBe('299 г')
    expect(stepQuantity('0 мл', 1)).toBe('1 мл')
    expect(stepQuantity('0,5 分钟', -1)).toBe('0 分钟')
    expect(stepQuantity('', 1)).toBe('1')
  })

  it('displays the current property unit only on bare quantities, including in Markdown', () => {
    const page = newPage({ quantityPropId: 'qty', props: [{ id: 'qty', type: 'text', name: 'Объём', unit: '分钟' }] })
    const prop = quantityProp(page)!
    const rec = newRecord({ pageId: page.id, text: 'Чай', values: { qty: stepQuantity('', 1) } })
    expect(formatRecordProp(prop, rec, now)).toBe('1 分钟')
    rec.values.qty = stepQuantity(String(rec.values.qty), 1)
    expect(rec.values.qty).toBe('2')
    prop.unit = '杯'
    expect(formatRecordProp(prop, rec, now)).toBe('2 杯')
    expect(toMarkdown([page], [rec], [])).toContain('Объём: 2 杯')
    for (const text of ['2 л', '3 杯', 'сколько нужно']) {
      rec.values.qty = text
      expect(formatRecordProp(prop, rec, now)).toBe(text)
      expect(toMarkdown([page], [rec], [])).toContain(`Объём: ${text}\n`)
    }
  })
})
