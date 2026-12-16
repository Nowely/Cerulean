import { describe, expect, it } from 'vitest'
import { recordMarkKind } from '~/components/common/recordMark'
import { listTree } from '~/components/page/layouts/listTree'
import { newPage, newRecord } from '~/domain/factory'

describe('list rows', () => {
  const page = newPage({ hasDone: false })
  const first = newRecord({ pageId: page.id, text: 'First' })
  const second = newRecord({ pageId: page.id, text: 'Second' })
  const child = newRecord({ pageId: page.id, text: 'Child', parentId: first.id })

  it('only offers completion where the row has a checkbox', () => {
    expect(recordMarkKind(first, page)).toBe('dot')
    expect(recordMarkKind(child, page)).toBe('check')
    const tasks = { ...page, hasDone: true }
    expect(recordMarkKind(first, tasks)).toBe('check')
    expect(recordMarkKind({ ...first, glyph: 'star' }, tasks)).toBe('tile')
  })

  it('keeps nesting candidates at their sibling level through folding and grouping', () => {
    const sibling = newRecord({ pageId: page.id, text: 'Sibling', parentId: first.id })
    const leaf = newRecord({ pageId: page.id, text: 'Leaf', parentId: child.id })
    const children = new Map([[first.id, [child, sibling]], [child.id, [leaf]]])
    const childrenOf = (id: string) => children.get(id) ?? []
    const rows = listTree([first, second], childrenOf, new Set())
    expect(rows.map(r => [r.rec.text, r.depth, r.previous?.text])).toEqual([
      ['First', 0, undefined],
      ['Child', 1, undefined],
      ['Leaf', 2, undefined],
      ['Sibling', 1, 'Child'],
      ['Second', 0, 'First']
    ])
    expect(listTree([first, second], childrenOf, new Set([`record:${first.id}`]))).toEqual([rows[0], rows[4]])
    expect(listTree([second], childrenOf, new Set())[0]?.previous).toBeUndefined()
  })
})
