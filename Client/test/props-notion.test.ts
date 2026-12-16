import { describe, expect, it, beforeEach } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import type { Page, PropDef, Rec } from '~/domain/types'
import {
  convertValues,
  formatRecordProp,
  formatValue,
  hasValue,
  isSystemPropType,
  pageHasSubitems,
  propDisplayOf,
  safeHref,
  shortUrl,
  subitemsDisplayOf,
  TYPE_CATALOG,
  uniquePropName
} from '~/domain/props'
import { sortRecords } from '~/domain/views'
import { parseSnapshot, toJSON, toMarkdown } from '~/domain/export'
import { applyTemplate, listView } from '~/domain/templates'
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
    expect(propDisplayOf({ id: 'a', name: 'Создано', type: 'created' })).toBe('always')
    expect(propDisplayOf({ id: 'b', name: 'Изменено', type: 'updated' })).toBe('always')
    expect(propDisplayOf({ id: 'c', name: 'Важно', type: 'checkbox' })).toBe('always')
    expect(propDisplayOf({ id: 'd', name: 'Ссылка', type: 'url' })).toBe('nonEmpty')
    expect(propDisplayOf({ id: 'e', name: 'Ссылка', type: 'url', display: 'always' })).toBe('always')
    expect(propDisplayOf({ id: 'f', name: 'Создано', type: 'created', display: 'never' })).toBe('never')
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

  it('normalizes safe URLs, blocks unsafe protocols, and shortens display labels', () => {
    expect(safeHref('notion.so/help')).toBe('https://notion.so/help')
    expect(safeHref('https://example.com/a/b')).toBe('https://example.com/a/b')
    expect(safeHref('mailto:test@example.com')).toBe('mailto:test@example.com')
    expect(safeHref('javascript:alert(1)')).toBeNull()
    expect(safeHref('data:text/html,hi')).toBeNull()
    expect(safeHref('   ')).toBeNull()
    expect(shortUrl('https://www.notion.so/help/')).toBe('notion.so/help')
    expect(shortUrl('https://example.com/very/long/path/that/exceeds/thirty-two/chars').endsWith('…')).toBe(true)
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
    const toCheckbox = convertValues(textProp, 'checkbox', [['a', 'да'], ['b', '1'], ['c', 'нет']], NOW, nextId)
    expect([...toCheckbox.values]).toEqual([['a', true], ['b', true], ['c', null]])
    // '1' is truthy in TRUTHY_TEXT
    const toCb2 = convertValues(textProp, 'checkbox', [['a', 'yes'], ['b', '✓'], ['c', 'nope']], NOW, nextId)
    expect([...toCb2.values]).toEqual([['a', true], ['b', true], ['c', null]])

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

describe('Data store inline option creation and page hasDone toggle', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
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
    expect(pageHasSubitems(base, [])).toBe(false)
    expect(pageHasSubitems({ ...base, hasSubitems: true }, [])).toBe(true)
    // Legacy page without hasSubitems flag but with existing live subitem stays enabled losslessly
    const sub = makeRec('s1', { pageId: 'p1', parentId: 'r1' })
    expect(pageHasSubitems(base, [sub])).toBe(true)
    // Deleted subitems do not turn subitems back on
    expect(pageHasSubitems(base, [{ ...sub, deletedAt: NOW }])).toBe(false)
    // Goal template enables subitems by default; todo leaves it opt-in
    expect(applyTemplate(base, 'goal').hasSubitems).toBe(true)
    expect(applyTemplate(base, 'todo').hasSubitems).toBeUndefined()
    // subitemsDisplay defaults to nonEmpty and respects explicit overrides
    expect(subitemsDisplayOf(base)).toBe('nonEmpty')
    expect(subitemsDisplayOf({ ...base, subitemsDisplay: 'always' })).toBe('always')
    expect(subitemsDisplayOf({ ...base, subitemsDisplay: 'never' })).toBe('never')
  })
})
