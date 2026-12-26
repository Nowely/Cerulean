// Unified Templates Gallery: built-in catalog, user page templates, schema cloning,
// strict isolation, JSON/S3 sync compatibility (FORMAT = 1), and failure-path recovery.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { useDataStore } from '~/stores/data'
import {
  BUILTIN_TEMPLATES,
  buildBuiltinPreview,
  buildUserTemplatePreview,
  templateSummary
} from '~/domain/templateCatalog'
import { applyTemplate, TEMPLATES } from '~/domain/templates'
import { mergeSnapshot, parseSnapshot, toJSON, toMarkdown } from '~/domain/export'
import { firstMerge, FORMAT, mergeSides, type Side } from '~/domain/bucket'
import { openedFromPages } from '~/domain/opened'
import { search } from '~/domain/search'
import { enableStock } from '~/domain/stock'
import type { BodyDoc } from '~/domain/types'

const para = (text: string) => ({ type: 'paragraph', content: [{ type: 'text', text }] })
const doc = (...content: NonNullable<BodyDoc['content']>): BodyDoc => ({ type: 'doc', content })

let seq = 0
async function fresh(demo = false) {
  setActivePinia(createPinia())
  const data = useDataStore()
  const dbName = `page-templates-${++seq}`
  await data.init({ demo, dbName })
  return { data, dbName }
}

async function reload(dbName: string) {
  setActivePinia(createPinia())
  const data = useDataStore()
  await data.init({ dbName })
  return data
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('Built-in templates catalog & live previews', () => {
  it('provides all 8 built-in gallery templates with valid non-mutating previews', () => {
    expect(BUILTIN_TEMPLATES.map(t => t.key)).toEqual([
      'quick-start', 'projects', 'expenses', 'shop', 'todo', 'goal', 'note', 'week'
    ])
    // First-run TEMPLATES remains strictly 4 starters for backwards compatibility
    expect(TEMPLATES).toHaveLength(4)

    const now = Date.UTC(2026, 11, 21, 10, 0)
    for (const item of BUILTIN_TEMPLATES) {
      const preview = buildBuiltinPreview(item.key, now, false)
      expect(preview.title).toBe(item.name)
      expect(preview.visibleViews.length).toBeGreaterThanOrEqual(1)
      expect(preview.records.length).toBeGreaterThanOrEqual(3)
      expect(preview.summary.length).toBeGreaterThan(0)
    }

    // Projects uses «На проверке» rather than «Готово» for board status (completion belongs to checkboxes)
    const projects = buildBuiltinPreview('projects', now)
    const statusProp = projects.page.props.find(p => p.name === 'Статус')!
    expect(statusProp.options?.map(o => o.name)).toEqual(['План', 'В работе', 'На проверке'])
    expect(projects.page.hasSubitems).toBe(true)
    expect(projects.visibleViews.map(v => v.name)).toEqual(['Доска', 'Список', 'Таблица'])

    // Expenses uses table with ₽ sum footer, grouped list, and no done checkboxes
    const expenses = buildBuiltinPreview('expenses', now)
    expect(expenses.page.hasDone).toBe(false)
    expect(expenses.page.props.find(p => p.name === 'Сумма')?.unit).toBe('₽')
    expect(expenses.visibleViews.map(v => v.name)).toEqual(['Таблица', 'По категориям'])
    expect(expenses.visibleViews[0]?.summary?.op).toBe('sum')
  })

  it('creates new pages and fills blank pages from any built-in template without fresh-tint flash', async () => {
    const { data, dbName } = await fresh()

    // Create Projects directly as a new page
    const created = data.createFromPageTemplate({ builtin: 'projects' })!
    expect(created.kind).toBe('page')
    expect(created.title).toBe('Проекты')
    expect(created.template).toBe('projects')
    expect(created.hasSubitems).toBe(true)
    expect(created.autoGlyph).toBe(false)
    expect(created.views.map(v => v.layout)).toEqual(['board', 'list', 'table', 'list'])

    // Apply Expenses onto a blank page while preserving the user's typed title
    const blank = data.createPage({ title: 'Бюджет поездки' })
    const applied = data.createFromPageTemplate({ builtin: 'expenses' }, { targetPageId: blank.id })!
    expect(applied.id).toBe(blank.id)
    expect(applied.title).toBe('Бюджет поездки')
    expect(applied.hasDone).toBe(false)
    expect(applied.props.some(p => p.name === 'Сумма' && p.unit === '₽')).toBe(true)

    // Create Quick Start as a brand new page: records must be backdated past the 5 s fresh window
    const before = Date.now()
    const qs = data.createFromPageTemplate({ builtin: 'quick-start' })!
    const qsRecs = Object.values(data.records).filter(r => r.pageId === qs.id && !r.deletedAt)
    expect(qsRecs.length).toBe(9) // 7 steps + 2 subitems
    for (const r of qsRecs) {
      expect(before - r.addedAt).toBeGreaterThanOrEqual(9_500)
    }
    expect(qs.seenAt).toBeGreaterThanOrEqual(Math.max(...qsRecs.map(r => r.addedAt)))

    await data.flush()
    const again = await reload(dbName)
    expect(again.pages[created.id]?.title).toBe('Проекты')
    expect(again.pages[blank.id]?.title).toBe('Бюджет поездки')
    expect(again.recordsOf(qs.id)).toHaveLength(7)
  })
})

describe('User page templates: save, instantiate, isolate, sync, and recover', () => {
  it('saves a configured page (with stock, record templates, and optional records) and instantiates independent copies', async () => {
    const { data, dbName } = await fresh()

    // Build a rich user page with select prop, stock pair, note, record template, and open/done records + subitems
    const base = data.createPage({ title: 'Спринты', color: 'blue' })
    data.updatePage(base.id, applyTemplate(base, 'projects'))
    const withStock = enableStock(data.pages[base.id]!, { amount: 'Осталось', norm: 'Норма', buy: 'Купить', stock: 'Запасы' })
    data.updatePage(base.id, {
      props: withStock.props,
      views: withStock.views.map(v => v.stock?.mode === 'buy' ? { ...v, emptyCounters: [v.stock.amountProp] } : v),
      stocks: withStock.stocks,
      color: 'teal'
    })
    data.setBody({ kind: 'page', id: base.id }, doc(para('Правила команды')))
    const recTpl = data.createTemplate(base.id, 'Ретроспектива')!
    const statusProp = data.pages[base.id]!.props.find(p => p.name === 'Статус')!
    const inWork = statusProp.options!.find(o => o.name === 'В работе')!
    data.updateTemplate(recTpl.id, { values: { [statusProp.id]: inWork.id }, subs: ['Что прошло хорошо'] })

    const openRec = data.addRecord({ pageId: base.id, text: 'Выпустить релиз', values: { [statusProp.id]: inWork.id } })
    data.addRecord({ pageId: base.id, parentId: openRec.id, text: 'Проверить тесты' })
    const doneRec = data.addRecord({ pageId: base.id, text: 'Старый спринт' })
    data.updateRecord(doneRec.id, { done: true })

    // Gallery order below is by creation time. Both calls can otherwise share one millisecond.
    const now = vi.spyOn(Date, 'now').mockReturnValue(Date.now())
    // 1) Save WITHOUT records
    const emptyTpl = data.savePageAsTemplate(base.id, { title: 'Пустой спринт', hint: 'Только структура', includeRecords: false })!
    expect(emptyTpl.kind).toBe('template')
    expect(emptyTpl.starterRecords).toBeUndefined()
    expect(emptyTpl.color).toBe('teal')
    expect(templateSummary(emptyTpl)).toContain('Подпункты')
    expect(templateSummary(emptyTpl)).toContain('Запасы')

    // 2) Save WITH records (only open root records + their subitems are captured)
    now.mockReturnValue(emptyTpl.createdAt + 1)
    const fullTpl = data.savePageAsTemplate(base.id, { title: 'Спринт с задачами', includeRecords: true })!
    now.mockRestore()
    expect(fullTpl.starterRecords).toHaveLength(1)
    expect(fullTpl.starterRecords![0]).toMatchObject({ text: 'Выпустить релиз', subs: ['Проверить тесты'] })
    const preview = buildUserTemplatePreview(fullTpl)
    expect(preview.records).toHaveLength(1)
    expect(preview.createdCount).toBe(1)
    expect(preview.sampleOnly).toBe(false)

    // Strict isolation from live pages, search, opened history, trash, backlinks, and markdown export
    expect(data.pageTemplates.map(t => t.id)).toEqual([fullTpl.id, emptyTpl.id])
    expect(data.livePages.some(p => p.kind === 'template')).toBe(false)
    expect(data.recentlyMade.some(p => p.kind === 'template')).toBe(false)
    expect(data.homePages(null).some(p => p.kind === 'template')).toBe(false)
    expect(data.trash.some(t => t.kind === 'page' && t.page.kind === 'template')).toBe(false)
    expect(data.relatedOf(base.id).some(rel => rel.hit.kind === 'page' && rel.hit.page.kind === 'template')).toBe(false)
    expect(search('Спринт с задачами', data.livePages, data.liveRecords, { titlesOnly: false, sectionId: null })).toEqual([])
    expect(openedFromPages(Object.values(data.pages))).not.toContainEqual({ kind: 'page', id: fullTpl.id })
    expect(toMarkdown(Object.values(data.pages), data.liveRecords, data.sectionList)).not.toContain('Спринт с задачами')

    // Instantiate full template into a brand-new page
    const before = Date.now()
    const copy = data.createFromPageTemplate({ templateId: fullTpl.id })!
    expect(copy.kind).toBe('page')
    expect(copy.title).toBe('Спринт с задачами')
    expect(copy.color).toBe('teal')
    expect(copy.autoGlyph).toBe(false)

    // All internal IDs (props, options, views, stocks, record templates) are fresh and independent
    const tplPropIds = new Set(fullTpl.props.map(p => p.id))
    for (const p of copy.props) expect(tplPropIds.has(p.id)).toBe(false)
    const tplViewIds = new Set(fullTpl.views.map(v => v.id))
    for (const v of copy.views) expect(tplViewIds.has(v.id)).toBe(false)
    expect(copy.stocks?.length).toBe(1)
    expect(copy.views.find(v => v.stock?.mode === 'buy')?.emptyCounters).toEqual([copy.stocks![0]!.amountProp])
    expect(copy.props.some(p => p.id === copy.stocks![0]!.amountProp && p.normProp === copy.stocks![0]!.normProp)).toBe(true)

    // Starter records & subitems are created with remapped select option IDs and backdated past fresh window
    const copyRoots = data.recordsOf(copy.id)
    expect(copyRoots).toHaveLength(1)
    const createdRoot = copyRoots[0]!
    expect(createdRoot.text).toBe('Выпустить релиз')
    expect(before - createdRoot.addedAt).toBeGreaterThanOrEqual(9_500)
    expect(copy.seenAt).toBeGreaterThanOrEqual(createdRoot.addedAt)
    const copyStatus = copy.props.find(p => p.name === 'Статус')!
    const copyInWork = copyStatus.options!.find(o => o.name === 'В работе')!
    expect(createdRoot.values[copyStatus.id]).toBe(copyInWork.id)
    expect(data.subitemsOf(createdRoot.id).map(s => s.text)).toEqual(['Проверить тесты'])

    // Rename & delete with undo survive reload without entering Trash
    data.updatePageTemplate(emptyTpl.id, { title: 'Переименованный шаблон', templateHint: 'Новое описание' })
    expect(data.pages[emptyTpl.id]?.title).toBe('Переименованный шаблон')
    const removed = data.removePageTemplate(emptyTpl.id)!
    expect(data.pageTemplates.map(t => t.id)).toEqual([fullTpl.id])
    expect(data.trash.some(t => t.kind === 'page' && t.page.id === emptyTpl.id)).toBe(false)
    removed.undo()
    expect(data.pageTemplates.map(t => t.id)).toEqual([fullTpl.id, emptyTpl.id])

    await data.flush()
    const again = await reload(dbName)
    expect(again.pageTemplates.map(t => t.title)).toEqual(['Спринт с задачами', 'Переименованный шаблон'])
    expect(again.recordsOf(copy.id)).toHaveLength(1)
  })

  it('round-trips multiple user page templates in JSON mergeSnapshot and S3 FORMAT = 1 sync without collapsing them', async () => {
    const { data: a } = await fresh()
    const p1 = a.createPage({ title: 'Планы' })
    const p2 = a.createPage({ title: 'Рецепты' })
    const t1 = a.savePageAsTemplate(p1.id, { title: 'Шаблон А' })!
    const t2 = a.savePageAsTemplate(p2.id, { title: 'Шаблон Б' })!
    const exported = parseSnapshot(toJSON(a.snapshot()))

    // Merge into another dataset that already has its own distinct template
    const { data: b } = await fresh()
    const p3 = b.createPage({ title: 'Книги' })
    const t3 = b.savePageAsTemplate(p3.id, { title: 'Шаблон В' })!
    const merged = mergeSnapshot(b.snapshot(), exported)
    const addedTemplates = merged.pages.filter(p => p.kind === 'template')
    expect(addedTemplates.map(p => p.title).sort()).toEqual(['Шаблон А', 'Шаблон Б'])

    // Adding the same snapshot again deduplicates by title/id without duplicating templates
    await b.addSnapshot(exported)
    expect(b.pageTemplates.map(t => t.title).sort()).toEqual(['Шаблон А', 'Шаблон Б', 'Шаблон В'])
    const repeatMerge = mergeSnapshot(b.snapshot(), exported)
    expect(repeatMerge.pages.filter(p => p.kind === 'template')).toEqual([])

    // S3 FORMAT = 1 firstMerge & LWW sync keeps all user templates intact and does not count them as user pages
    expect(FORMAT).toBe(1)
    const sideA: Side = a.side()
    const sideB: Side = b.side()
    const first = firstMerge(sideA, sideB)
    expect(first.added.pages).toBe(1) // only «Книги» (p3), not templates
    const lww = mergeSides(first.here, sideB)
    const syncedTemplates = [
      ...first.here.pages.filter(p => p.kind === 'template' && !p.deletedAt),
      ...lww.take.pages.filter(p => p.kind === 'template' && !p.deletedAt)
    ].map(p => p.title)
    expect(syncedTemplates).toContain(t1.title)
    expect(syncedTemplates).toContain(t2.title)
    expect(syncedTemplates).toContain(t3.title)
  })

  it('tracks and retries refused IDB writes when saving or instantiating a page template', async () => {
    const { data, dbName } = await fresh()
    const src = data.createPage({ title: 'Чек-лист запуска' })
    data.addRecord({ pageId: src.id, text: 'Проверить сборку' })
    await data.flush()

    // Refuse the template write on disk
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const origPut = IDBObjectStore.prototype.put
    const spy = vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(function (this: IDBObjectStore, value, key) {
      if (this.name === 'pages' && value?.kind === 'template') throw new DOMException('Full', 'QuotaExceededError')
      return origPut.call(this, value, key)
    })

    const tpl = data.savePageAsTemplate(src.id, { title: 'Запуск', includeRecords: true })!
    expect(await data.canReload()).toBe(false)
    expect((await reload(dbName)).pages[tpl.id]).toBeUndefined()

    spy.mockRestore()
    await data.retryEdits()
    expect(await data.canReload()).toBe(true)
    const after = await reload(dbName)
    expect(after.pages[tpl.id]?.kind).toBe('template')
    expect(after.pages[tpl.id]?.starterRecords).toHaveLength(1)
  })

  it('atomically refuses and retries 1-record template instantiation without silent record loss', async () => {
    const { data, dbName } = await fresh()
    const src = data.createPage({ title: 'Один пункт' })
    data.addRecord({ pageId: src.id, text: 'Единственная запись' })
    const tpl = data.savePageAsTemplate(src.id, { title: 'Шаблон с 1 записью', includeRecords: true })!
    await data.flush()

    // Refuse the entire atomic batch when creating from a 1-record template
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const origPut = IDBObjectStore.prototype.put
    const spy = vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(function (this: IDBObjectStore, value, key) {
      if (this.name === 'records' && value?.text === 'Единственная запись') throw new DOMException('Full', 'QuotaExceededError')
      return origPut.call(this, value, key)
    })

    const created = data.createFromPageTemplate({ templateId: tpl.id })!
    const createdRec = data.recordsOf(created.id)[0]!
    expect(createdRec.text).toBe('Единственная запись')
    expect(await data.canReload()).toBe(false)
    expect(data.hasUnsavedRecords([createdRec.id])).toBe(true)
    const mid = await reload(dbName)
    expect(mid.pages[created.id]).toBeUndefined()
    expect(mid.records[createdRec.id]).toBeUndefined()

    // Retry commits both the page and its single starter record cleanly
    spy.mockRestore()
    await data.retryEdits()
    expect(await data.canReload()).toBe(true)
    const after = await reload(dbName)
    expect(after.pages[created.id]?.title).toBe('Шаблон с 1 записью')
    expect(after.recordsOf(created.id).map(r => r.text)).toEqual(['Единственная запись'])
  })

  it('preserves stockUnits/stockBuy and body mentions on template round-trip, resets stale target fields, and keeps templates out of Trash purge-all', async () => {
    const { data } = await fresh()
    const targetLink = data.createPage({ title: 'Регламент' })
    const src = data.createPage({ title: 'Склад' })
    const stocked = enableStock(data.pages[src.id]!, { amount: 'Осталось', norm: 'Норма', buy: 'Купить', stock: 'Запасы' })
    data.updatePage(src.id, { props: stocked.props, views: stocked.views, stocks: stocked.stocks })
    const amountId = stocked.stocks![0]!.amountProp
    const normId = stocked.stocks![0]!.normProp
    const mentionDoc: BodyDoc = {
      type: 'doc',
      content: [{ type: 'paragraph', content: [{ type: 'mention', attrs: { id: targetLink.id, label: 'Регламент' } }] }]
    }
    data.setBody({ kind: 'page', id: src.id }, mentionDoc)
    const item = data.addRecord({
      pageId: src.id,
      text: 'Кофе',
      values: { [amountId]: 1, [normId]: 3 },
      stockUnits: { [amountId]: 'пач' },
      stockBuy: { [amountId]: true }
    })
    data.setBody({ kind: 'record', id: item.id }, mentionDoc)

    const tpl = data.savePageAsTemplate(src.id, { title: 'Склад шаблон', includeRecords: true })!
    const dest = data.createPage({ title: '' })
    data.updatePage(dest.id, { hasSubitems: true, subitemsDisplay: 'always', dueDisplay: 'always', titles: true })
    const applied = data.createFromPageTemplate({ templateId: tpl.id }, { targetPageId: dest.id })!
    const destAmount = applied.stocks![0]!.amountProp
    const destRec = data.recordsOf(applied.id)[0]!
    expect(applied.mentions).toEqual([targetLink.id])
    expect(destRec.mentions).toEqual([targetLink.id])
    expect(destRec.stockUnits).toEqual({ [destAmount]: 'пач' })
    expect(destRec.stockBuy).toEqual({ [destAmount]: true })
    expect(applied.hasSubitems).toBeUndefined()
    expect(applied.subitemsDisplay).toBeUndefined()
    expect(applied.dueDisplay).toBeUndefined()
    expect(applied.titles).toBeUndefined()

    // Emptying Trash must not purge soft-deleted page templates
    const trashedPage = data.createPage({ title: 'В корзину' })
    data.removePage(trashedPage.id)
    const removedTpl = data.removePageTemplate(tpl.id)!
    await data.flush()
    const purgeAll = data.preparePurge('all')
    expect(await purgeAll()).toBe(true)
    expect(data.pages[trashedPage.id]).toBeUndefined()
    expect(data.pages[tpl.id]?.kind).toBe('template')
    removedTpl.undo()
    expect(data.pageTemplates.some(t => t.id === tpl.id)).toBe(true)
  })
})
