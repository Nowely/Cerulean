import { expect, it } from 'vitest'
import { matchedRows, matchTree } from '~/components/page/layouts/listTree'
import { newPage, newRecord } from '~/domain/factory'
import { filterRecords, matchesQuery, sortRecords } from '~/domain/views'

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
