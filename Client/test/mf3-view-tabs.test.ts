import { describe, expect, it } from 'vitest'
import { insertView, isUnconfiguredPage, layoutPatch, LAYOUTS, listGroupLabel, undoSourcePatch } from '~/components/page/viewTabsModel'
import { newPage } from '~/domain/factory'
import { visiblePageViews } from '~/domain/migrate'
import { listView } from '~/domain/templates'
import type { Layout, ViewDef } from '~/domain/types'

describe('mf3 view tabs', () => {
  it('distinguishes a new list with its folded archive from configured pages', () => {
    const page = newPage({ title: 'Чтение' })
    expect(isUnconfiguredPage(page)).toBe(true)
    expect(isUnconfiguredPage({ ...page, dueDisplay: 'nonEmpty' })).toBe(true)
    for (const dueDisplay of ['always', 'never'] as const) {
      expect(isUnconfiguredPage({ ...page, title: '', dueDisplay })).toBe(false)
    }
    const changes: Partial<ViewDef>[] = [
      { named: true }, { name: 'Планы' }, { layout: 'table' }, { filter: [] }, { dues: ['today'] },
      { groupBy: 'due' }, { sort: 'name' }, { from: 'all' }, { from: 'self', pages: ['ideas'] },
      { noteOff: true }, { shown: [] }, { repeatDone: true }
    ]
    for (const change of changes) {
      for (const index of [0, 1]) {
        const views = page.views.map((v, i) => i === index ? { ...v, ...change } : v)
        expect(isUnconfiguredPage({ ...page, views }), JSON.stringify({ index, change })).toBe(false)
      }
    }
    expect(isUnconfiguredPage({ ...page, views: [...page.views, listView('Список 2')] })).toBe(false)
    expect(isUnconfiguredPage({ ...page, body: { type: 'doc', content: [{ type: 'horizontalRule' }] } })).toBe(false)
  })

  it.each<Layout>(['list', 'table', 'board', 'calendar'])('inserts a %s view after the current one with only its done filter', (layout) => {
    const before = listView('Купить', { filter: [{ field: 'done', op: 'is', value: false }, { field: 'due', op: 'is', value: 'today' }] })
    const after = listView('Куплено', { filter: [{ field: 'done', op: 'is', value: true }] })
    const result = insertView([before, after], before, layout)
    expect(result.views.map(v => v.id)).toEqual([before.id, result.view.id, after.id])
    expect(result.view.layout).toBe(layout)
    expect(result.view.filter).toEqual([{ field: 'done', op: 'is', value: false }])
    expect(result.view.filter[0]).not.toBe(before.filter[0])
  })

  it('limits only collecting views to list and calendar', () => {
    expect(LAYOUTS.filter(l => l.canCollect).map(l => l.value)).toEqual(['list', 'calendar'])
    const current = listView('Список', { from: 'all' })
    const { view } = insertView([current], current, 'board')
    expect(view.layout).toBe('board')
    expect(view.from).toBeUndefined()
  })

  it.each(['due', 'stage'])('shows the %s grouping shortcut only on the local list', (groupBy) => {
    const page = newPage({ props: [{ id: 'stage', name: 'Этап', type: 'select' }] })
    const view = listView('Планы', { groupBy })
    const label = groupBy === 'due' ? 'По сроку' : 'Этап'
    expect(listGroupLabel(page, view)).toBe(label)
    for (const { value: layout } of LAYOUTS) {
      expect(listGroupLabel(page, { ...view, layout })).toBe(layout === 'list' ? label : '')
    }
    for (const from of ['all', 'pick'] as const) {
      const collected = { ...view, from }
      expect(listGroupLabel(page, collected)).toBe('')
      expect(listGroupLabel(page, { ...collected, from: 'self' })).toBe(label)
    }
  })

  it.each([undefined, 'unknown'])('keeps the calendar fallback for a saved layout of %s without rewriting it', (layout) => {
    const saved = { ...listView('Архив', { from: 'all' }), layout } as ViewDef
    const next = listView('Список')
    const views = visiblePageViews(newPage(), [saved, next])
    expect(views.map(view => view.layout)).toEqual(['calendar', 'list'])
    expect(saved.layout).toBe(layout)
    expect(undoSourcePatch(views[0]!, { ...saved, from: 'self' })).toEqual({ from: 'all', pages: saved.pages })
  })

  it('follows layout changes for numbered defaults but keeps typed and semantic names', () => {
    const board = listView('Доска 2', { layout: 'board' })
    const views = [listView('Список'), board]
    expect(layoutPatch(views, board, 'list')).toEqual({ layout: 'list', name: 'Список 2' })
    expect(layoutPatch(views, { ...board, named: true }, 'list')).toEqual({ layout: 'list' })
    expect(layoutPatch(views, { ...board, name: 'Купить' }, 'list')).toEqual({ layout: 'list' })
  })

  it('restores a collecting layout and picked pages without overwriting a later rename', () => {
    const before = listView('Список 2', { from: 'pick', pages: ['ideas'] })
    const board = listView('Доска', { from: 'self', layout: 'board' })
    const restored = { from: 'pick', pages: ['ideas'], layout: 'list' }
    expect(undoSourcePatch(before, board)).toEqual({ ...restored, name: 'Список 2' })
    expect(undoSourcePatch(before, { ...board, named: true })).toEqual(restored)
    expect(undoSourcePatch(before, { ...board, name: 'Планы' })).toEqual(restored)
  })

  it('names duplicate layouts and preserves a done-only view', () => {
    const before = listView('Таблица', { filter: [{ field: 'done', op: 'is', value: true }] })
    const result = insertView([before], before, 'table')
    expect(result.view.name).toBe('Таблица 2')
    expect(result.view.filter).toEqual(before.filter)
  })
})
