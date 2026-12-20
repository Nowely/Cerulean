import { describe, expect, it } from 'vitest'
import { newPage, newRecord } from '~/domain/factory'
import { repeatDetail, repeatMatches, type RepeatSource } from '~/domain/repeat'

function setup() {
  const page = newPage({
    quantityPropId: 'size',
    props: [
      { id: 'flavor', name: 'Flavor', type: 'select', options: [{ id: 'aa', name: 'Cocoa' }] },
      { id: 'size', name: 'Size', type: 'text', unit: 'oz' }
    ]
  })
  const view = { ...page.views[0]!, repeatDone: true, shown: ['flavor', 'size'] }
  const source: RepeatSource = { page, view, records: [], restore: () => false }
  const row = (text: string, size?: string) => newRecord({
    pageId: page.id, text, done: true, note: 'Private', values: { flavor: 'aa', size: size ?? null }
  })
  return { source, row }
}

describe('repeat suggestions', () => {
  it('ranks titles before details and keeps both identical titles in archive order, without a display limit', () => {
    const { source, row } = setup()
    const first = row('Cocoa', '2')
    const second = row('COCOA', '1 box')
    const detail = row('Tea')
    const inside = row('Hot cocoa')
    const prefix = row('Cocoa butter')
    source.records = [detail, inside, first, prefix, second]
    expect(repeatMatches(source, ' C ')).toEqual([])
    expect(repeatMatches(source, ' COCoA ')).toEqual([first, second, prefix, inside, detail])
    expect(repeatMatches(source, 'Cocoa   2 oz')).toEqual([first])
    expect(repeatMatches(source, 'box')).toEqual([second])
    expect(repeatMatches(source, 'Private')).toEqual([])
    expect(source.records).toEqual([detail, inside, first, prefix, second])
  })

  it('prefers a configured visible counter and falls back to the formatted visible choice', () => {
    const { source, row } = setup()
    const rec = row('Tea', '1 box')
    source.records = [rec]
    expect(repeatDetail(source, rec)).toBe('1 box')
    expect(repeatDetail(source, row('Tea', '2'))).toBe('2 oz')
    source.view.shown = ['flavor']
    expect(repeatDetail(source, rec)).toBe('Cocoa')
    expect(repeatMatches(source, 'box')).toEqual([])
    source.view.shown = ['note']
    expect(repeatDetail(source, rec)).toBe('')
    expect(repeatMatches(source, 'cocoa')).toEqual([])
  })
})
