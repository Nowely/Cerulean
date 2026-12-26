import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { readLine, readModel, type LineContext } from '~/domain/auto'
import { applyDepartment, departmentStem } from '~/domain/departmentMemory'
import { mergeSnapshot, parseSnapshot, toJSON } from '~/domain/export'
import { emptySide, fileOf, mergeSides, parseFile } from '~/domain/bucket'
import { firstRun } from '~/domain/seed'
import { applyTemplate } from '~/domain/templates'
import { applyView } from '~/domain/views'
import { useDataStore } from '~/stores/data'
import { useJournalStore } from '~/stores/journal'
import type { ModelResult } from '~/domain/model'

const now = 1700000000000
function setup() {
  const data = useDataStore()
  const pages = data.ready ? data.livePages : firstRun(now).pages
  if (!data.ready) for (const page of pages) data.pages[page.id] = page
  const shop = pages.find(p => p.template === 'shop')!
  const prop = shop.props.find(p => p.type === 'select')!
  const other = prop.options!.find(o => o.name === 'Прочее')!.id
  const grocery = prop.options!.find(o => o.name === 'Бакалея')!.id
  const rec = data.addRecord({ pageId: shop.id, text: 'Кофе', values: { [prop.id]: grocery } })
  const change = (id: string, option: string | null) => {
    const r = data.records[id]!
    const before = r.values[prop.id]
    data.updateRecord(id, { values: { ...r.values, [prop.id]: option } })
    return data.teachDepartment(id, prop.id, before, option)
  }
  const ctx = (extra: Partial<LineContext> = {}): LineContext => ({ pages, inboxId: data.inbox.id, now, place: { pageId: shop.id, by: 'page' }, ...extra })
  return { data, pages, shop: data.pages[shop.id]!, prop, other, grocery, rec, change, ctx }
}

beforeEach(() => setActivePinia(createPinia()))

describe('mf3 department memory', () => {
  it.each([['Купить кофе', 'Купить хлеб'], ['Buy beans', 'Buy milk'], ['买 咖啡', '买 茶'], ['准备购买牛奶', '准备购买牛肉']])('learns %s without applying its department to %s', (title, another) => {
    const { data, shop, prop, other, change } = setup()
    const item = data.addRecord({ pageId: shop.id, text: title })
    change(item.id, other)
    expect(applyDepartment(shop, title.toUpperCase(), {})[prop.id]).toBe(other)
    expect(applyDepartment(shop, another, {})).toEqual({})
  })

  it('keeps old five-character keys without overriding a later exact choice', () => {
    const { data, shop, prop, other, grocery, change } = setup()
    data.updatePage(shop.id, { departmentMemory: { [prop.id]: { молок: other } } })
    expect(applyDepartment(shop, 'Молоко 2 л', {})[prop.id]).toBe(other)
    const item = data.addRecord({ pageId: shop.id, text: 'Молоко 2 л' })
    change(item.id, grocery)
    expect(applyDepartment(shop, 'молоко 2 л', {})[prop.id]).toBe(grocery)
    expect(applyDepartment(shop, 'Молоко', {})[prop.id]).toBe(other)
    expect(departmentStem('  ')).toBeUndefined()
  })

  it('honours saved first-word choices over the model, including unsplit, while the switch is on', () => {
    const { shop, prop, other, grocery, change, rec, ctx } = setup()
    change(rec.id, other)
    expect(readLine('кофе в зёрнах', '', ctx({ department: true })).drafts[0]!.values[prop.id]).toBe(other)
    const result: ModelResult = { kind: 'record', items: [{ text: 'Кофе в зёрнах', pageId: shop.id, option: 'Бакалея', qty: null, date: null, time: null, note: '' }] }
    for (const split of [true, false]) {
      expect(readModel(result, 'кофе в зёрнах', '', ctx({ split }))[0]!.values[prop.id]).toBe(other)
      expect(readModel(result, 'кофе в зёрнах', '', ctx({ split, department: false }))[0]!.values[prop.id]).toBeUndefined()
    }
    expect(readLine('кофе в зёрнах', '', ctx({ department: false })).drafts[0]!.values[prop.id]).toBeUndefined()
    expect(applyDepartment(shop, 'чай', { [prop.id]: grocery })[prop.id]).toBe(grocery)
  })

  it('learns only explicit valid changes and keeps pages isolated', () => {
    const { data, shop, prop, rec, other, grocery, change } = setup()
    const stamp = shop.updatedAt
    data.updateRecord(rec.id, { values: { [prop.id]: other } })
    expect(shop.departmentMemory).toBeUndefined()
    data.teachDepartment(rec.id, prop.id, other, other)
    data.teachDepartment(rec.id, prop.id, other, 'missing')
    expect(shop.departmentMemory).toBeUndefined()
    change(rec.id, grocery)
    change(rec.id, other)
    expect(shop.updatedAt).toBeGreaterThan(stamp ?? 0)
    const another = data.createPage({ title: 'Ещё покупки' })
    data.updatePage(another.id, applyTemplate(another, 'shop'))
    const secondProp = another.props.find(p => p.type === 'select')!
    expect(applyDepartment(another, 'кофе', {})[secondProp.id]).toBeUndefined()
    change(rec.id, null)
    expect(shop.departmentMemory?.[prop.id]?.кофе).toBe(other)
  })

  it('survives renames, ignores removed IDs and comes back on undo', async () => {
    const { data, shop, prop, rec, other, change } = setup()
    change(rec.id, other)
    data.updatePage(shop.id, { title: 'Продукты' })
    data.updateProp(shop.id, prop.id, { name: 'Ряд', options: prop.options!.map(o => o.id === other ? { ...o, name: 'Другое' } : o) })
    expect(applyDepartment(shop, 'кофе', {})[prop.id]).toBe(other)
    const removed = (await data.removeOption(shop.id, prop.id, other))!
    expect(applyDepartment(shop, 'кофе', {})[prop.id]).toBeUndefined()
    await removed.undo()
    expect(applyDepartment(shop, 'кофе', {})[prop.id]).toBe(other)
    const retyped = (await data.retypeProp(shop.id, prop.id, 'text'))!
    expect(applyDepartment(shop, 'кофе', {})[prop.id]).toBeUndefined()
    await retyped.undo()
    expect(applyDepartment(shop, 'кофе', {})[prop.id]).toBe(other)
  })

  it.each(['ordinary', 'tree'] as const)('learns %s group moves and safely undoes', (mode) => {
    const { data, shop, prop, rec, other, grocery, change } = setup()
    data.updatePage(shop.id, { views: shop.views.map((v, i) => i === 0 ? { ...v, groupBy: prop.id } : v) })
    const view = shop.views[0]!
    const groups = () => applyView(shop, data.recordsOf(shop.id), view, now)
    data.addRecord({ pageId: shop.id, text: 'Якорь', values: { [prop.id]: other } })
    const move = () => mode === 'ordinary'
      ? data.placeRecord(shop.id, view.id, groups(), rec.id, other, 0)
      : data.placeTreeRecord(shop.id, view.id, groups(), rec.id, null, other, 0, now)
    const first = move()!
    expect(shop.departmentMemory?.[prop.id]?.кофе).toBe(other)
    if ('ok' in first) expect(first.ok).toBe(true)
    expect('undo' in first).toBe(true)
    if ('undo' in first && first.undo) first.undo()
    expect(shop.departmentMemory?.[prop.id]?.кофе).toBeUndefined()
    const second = move()!
    const another = data.addRecord({ pageId: shop.id, text: 'КОФЕ', values: { [prop.id]: other } })
    change(another.id, grocery)
    if ('ok' in second) expect(second.ok).toBe(true)
    if ('undo' in second && second.undo) second.undo()
    expect(shop.departmentMemory?.[prop.id]?.кофе).toBe(grocery)
    expect(rec.values[prop.id]).toBe(other)
  })

  it('keeps the selected shopping column and skips remembered departments offline with a model configured', ({ onTestFinished }) => {
    vi.stubGlobal('navigator', { onLine: false })
    onTestFinished(() => {
      vi.unstubAllGlobals()
    })
    const { data, shop, prop, rec, other, grocery, change, ctx } = setup()
    data.setSettings({ apiKey: 'test-only' })
    const journal = useJournalStore()
    expect(journal.hasModel()).toBe(true)
    change(rec.id, other)
    const title = 'Кофе в зёрнах'
    const { drafts } = readLine(title, '', ctx({ department: false }))
    const here = () => true
    const column = { pageId: shop.id, propId: prop.id, optionId: grocery }
    const selected = journal.write(title, drafts, { here, column })
    const ordinary = journal.write(title, drafts, { here })
    expect(data.records[selected.ids[0]!]!.values[prop.id]).toBe(grocery)
    expect(data.records[ordinary.ids[0]!]!.values[prop.id]).toBeUndefined()
    expect(shop.departmentMemory?.[prop.id]?.кофе).toBe(other)
  })

  it('lets an explicit active Board column override automatic department memory while respecting explicit draft values', () => {
    const { data, shop, prop, rec, other, grocery, change } = setup()
    data.setSettings({ apiKey: 'sk-test-board-col' })
    const journal = useJournalStore()
    change(rec.id, other)
    const emptyDraft = [{ pageId: shop.id, text: 'Кофе молотый', due: null, values: {}, note: '', by: 'page' as const }]
    const fromBoard = journal.write('Кофе молотый', emptyDraft, {
      here: () => true,
      column: { pageId: shop.id, propId: prop.id, optionId: grocery }
    })
    expect(data.records[fromBoard.ids[0]!]!.values[prop.id]).toBe(grocery)

    const explicitDraft = [{ pageId: shop.id, text: 'Кофе в зёрнах', due: null, values: { [prop.id]: other }, note: '', by: 'page' as const }]
    const explicit = journal.write('Кофе в зёрнах', explicitDraft, {
      here: () => true,
      column: { pageId: shop.id, propId: prop.id, optionId: grocery }
    })
    expect(data.records[explicit.ids[0]!]!.values[prop.id]).toBe(other)
  })

  it('applies the final title at write/refile when AI is connected and leaves a bought record unchanged', async () => {
    const { data, shop, prop, rec, other, grocery, change } = setup()
    data.setSettings({ apiKey: 'sk-test-dept' })
    const journal = useJournalStore()
    change(rec.id, other)
    const draft = (text: string) => ({ pageId: shop.id, text, due: null, values: { [prop.id]: grocery }, note: '', by: 'page' as const })
    const created = journal.write('кофе в зёрнах', [draft('Кофе в зёрнах')], { here: () => false })!
    expect(data.records[created.ids[0]!]!.values[prop.id]).toBe(other)
    const changed = (await journal.refile(created, [draft('Кофе молотый')], { here: () => false }))!
    expect(data.records[changed.ids[0]!]!.values[prop.id]).toBe(other)
    data.updateRecord(rec.id, { done: true, values: { [prop.id]: grocery } })
    const before = JSON.stringify(rec)
    const next = journal.write('кофе', [draft('Кофе')], { here: () => false })!
    expect(next.ids).toHaveLength(1)
    expect(next.ids[0]).not.toBe(rec.id)
    expect(data.records[next.ids[0]!]!.values[prop.id]).toBe(other)
    expect(JSON.stringify(rec)).toBe(before)
    expect(rec.done).toBe(true)
    expect(rec.values[prop.id]).toBe(grocery)
  })

  it('round trips JSON and ordinary S3 page LWW without connection secrets', () => {
    const { data, shop, prop, rec, other, change } = setup()
    change(rec.id, other)
    data.setSettings({ apiKey: 'private-fake-key' })
    const json = toJSON(data.snapshot())
    expect(json).not.toContain('private-fake-key')
    expect(parseSnapshot(json).pages.find(p => p.id === shop.id)?.departmentMemory?.[prop.id]?.кофе).toBe(other)
    const remote = parseFile(JSON.stringify(fileOf(data.side()))).side
    expect(JSON.stringify(remote)).not.toContain('private-fake-key')
    expect(mergeSides(emptySide(), remote).take.pages.find(p => p.id === shop.id)?.departmentMemory?.[prop.id]?.кофе).toBe(other)
  })

  it('remaps add-import property and option IDs without replacing local words', async () => {
    await useDataStore().init({ dbName: 'department-import' })
    const { data, shop, prop, rec, other, change } = setup()
    change(rec.id, other)
    const local = data.snapshot()
    const source = structuredClone(parseSnapshot(toJSON(local)))
    const page = source.pages.find(p => p.id === shop.id)!
    const sourceProp = page.props.find(p => p.id === prop.id)!
    sourceProp.id = 'foreign-prop'
    sourceProp.options = sourceProp.options!.map((o, i) => ({ ...o, id: `foreign-${i}` }))
    const imported = sourceProp.options.find(o => o.name === 'Прочее')!.id
    page.departmentMemory = { 'foreign-prop': { 'кофе': sourceProp.options[0]!.id, 'чай': imported, '买 咖啡': imported, '!': imported } }
    source.records = []
    const merged = mergeSnapshot(local, source)
    const updated = merged.changed.find(p => p.id === shop.id)!
    expect(updated.departmentMemory?.[prop.id]).toEqual({ 'кофе': other, 'чай': other, '买 咖啡': other })
    const added = await data.addSnapshot(source)
    expect(shop.departmentMemory?.[prop.id]?.чай).toBe(other)
    expect(applyDepartment(shop, '买 咖啡', {})[prop.id]).toBe(other)
    await data.takeBack(added)
    expect(shop.departmentMemory?.[prop.id]).toEqual({ кофе: other })
    const old = parseSnapshot(JSON.stringify({ ...source, pages: source.pages.map(({ departmentMemory: _memory, ...p }) => p) }))
    expect(old.pages.find(p => p.id === shop.id)?.departmentMemory).toBeUndefined()
  })
})
