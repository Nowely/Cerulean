import { expect, it } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { matchedRows, matchTree } from '~/components/page/layouts/listTree'
import { newPage, newRecord } from '~/domain/factory'
import { formatRecordProp } from '~/domain/props'
import { search } from '~/domain/search'
import { filterRecords, matchesQuery, sortRecords } from '~/domain/views'
import { useDataStore } from '~/stores/data'

it('finds saved URLs beyond identical chips, preserving search scope and compact results', () => {
  const link = { id: 'link', type: 'url', name: 'Ссылка' } as const
  const page = newPage({ props: [link], sectionId: 'books' })
  const prefix = 'https://www.example.test/guide/archive/summer/'
  const url = `${prefix}pioneer-8293?edition=2&lang=ru`
  const short = 'https://example.test/abc'
  const records = [url, `${prefix}pioneer-8294`, short].map((link, i) =>
    newRecord({ pageId: page.id, text: `Материал ${i}`, values: { link }, done: i === 1, addedAt: i }))
  const chip = formatRecordProp(link, records[0]!, Date.now())
  expect(chip.endsWith('…')).toBe(true)
  expect(formatRecordProp(link, records[1]!, Date.now())).toBe(chip)
  const opts = { sectionId: 'books', titlesOnly: false }
  const ids = (q: string) => search(q, [page], records, opts).map(h => h.kind === 'record' && h.rec.id)
  for (const [q, expected] of [
    [url, [0]], [url.slice(8), [0]], ['Pioneer-8293', [0]], ['?edition=2', [0]], ['lang=ru', [0]],
    [short, [2]], [chip, [0, 1]], ['https://', [2, 0, 1]], ['example.test', [2, 0, 1]]
  ] as const) {
    expect(ids(q), q).toEqual(expected.map(i => records[i]!.id))
    expect(records.filter(r => matchesQuery(r, q, page)).map(r => r.id).sort(), q).toEqual(ids(q).sort())
  }
  expect(search('pioneer-8293', [page], records, opts)[0]?.snippet?.mid).toBe('pioneer-8293')
  expect(search('example.test', [page], records, opts)[1]?.snippet?.post).toBe(chip.slice('example.test'.length))
  for (const scope of [{ titlesOnly: true }, { sectionId: 'other' }, { status: 'due' }, { status: 'open' }] as const) {
    expect(search('pioneer-8294', [page], records, { ...opts, ...scope })).toEqual([])
  }
})

it('searches the live mention name and missing-target label, without indexing hidden hrefs', async () => {
  setActivePinia(createPinia())
  const data = useDataStore()
  await data.init({ dbName: 'page-search-mention' })
  const page = data.createPage({ title: 'Чтение' })
  const target = data.addRecord({ pageId: page.id, text: 'Созвездие' })
  const source = data.addRecord({ pageId: page.id, text: 'Заметка' })
  data.setBody({ kind: 'record', id: source.id }, { type: 'doc', content: [{ type: 'paragraph', content: [
    { type: 'mention', attrs: { id: target.id, label: target.text } },
    { type: 'mention', attrs: { id: 'missing', label: 'Комета' } },
    { type: 'text', text: 'Каталог', marks: [{ type: 'link', attrs: { href: 'https://hidden.test' } }] }
  ] }] })
  data.updateRecord(target.id, { text: 'Полярная звезда' })
  for (const [q, found] of [['Полярная звезда', true], ['Созвездие', false], ['Комета', true], ['Каталог', true], ['hidden.test', false]] as const) {
    const hits = search(q, [page], [source, target], { titlesOnly: false, sectionId: null, nameOf: data.nameOf })
    expect(hits.some(h => h.kind === 'record' && h.rec.id === source.id), q).toBe(found)
    expect(matchesQuery(source, q, page, Date.now(), data.nameOf), q).toBe(found)
  }
  expect(source.body?.content?.[0]?.content?.[0]?.attrs?.label).toBe('Созвездие')
  expect(data.relatedOf(target.id)).toMatchObject([{ why: 'quote', hit: { kind: 'record', rec: { id: source.id } } }])
})

it('keeps folding independent of search and applies view rules to branches, selection to matches', () => {
  const page = newPage()
  const record = (text: string, parentId: string | null = null) => newRecord({ pageId: page.id, text, parentId })
  const root = record('Смета')
  const child = record('Налоги', root.id)
  const leaf = record('Проект будущего года', child.id)
  const other = record('Проект бюджета')
  const hidden = { ...record('Архив'), done: true }
  const children = new Map([
    [root.id, [child, record('Расходы', root.id)]],
    [child.id, [leaf]],
    [hidden.id, [record('Проект закрыт', hidden.id)]],
    [other.id, [record('Не совпадает', other.id)]]
  ])
  const roots = [root, hidden, other]
  const hits = matchTree(roots, id => children.get(id) ?? [], r => matchesQuery(r, 'проект', page))
  const filtered = sortRecords(filterRecords(roots, page.views[0]!), 'name')
  const rows = matchedRows(filtered, hits)
  expect(rows.map(row => [row.rec.id, row.depth])).toEqual([[other.id, 0], [leaf.id, 2]])
  expect(rows[1]!.rec.parentId).toBe(child.id)
  expect(matchedRows([hidden], hits).map(row => row.rec.text)).toEqual(['Проект закрыт'])
})

it('keeps just-ticked leaving records visible under open and due search status filters', () => {
  const page = newPage({ title: 'Задачи' })
  const rec = newRecord({ pageId: page.id, text: 'Купить билеты', done: true, due: { date: '2026-12-22' } })
  const leaving = { [rec.id]: false }
  expect(search('билеты', [page], [rec], { titlesOnly: false, sectionId: null, status: 'open' })).toEqual([])
  expect(search('билеты', [page], [rec], { titlesOnly: false, sectionId: null, status: 'due' })).toEqual([])
  expect(search('билеты', [page], [rec], { titlesOnly: false, sectionId: null, status: 'open', leaving })).toHaveLength(1)
  expect(search('билеты', [page], [rec], { titlesOnly: false, sectionId: null, status: 'due', leaving })).toHaveLength(1)
})
