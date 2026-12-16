import { beforeEach, describe, expect, it } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { useDataStore } from '~/stores/data'
import type { Page } from '~/domain/types'

function stockPage(prefix: string): Partial<Page> {
  return {
    title: prefix,
    props: [
      { id: `${prefix}-amount`, name: 'Осталось', type: 'number', normProp: `${prefix}-norm` },
      { id: `${prefix}-norm`, name: 'Норма', type: 'number' },
      { id: `${prefix}-ordinary`, name: 'Магазин', type: 'text' }
    ],
    stocks: [{ amountProp: `${prefix}-amount`, normProp: `${prefix}-norm`, buyViewId: `${prefix}-buy`, stockViewId: `${prefix}-stock` }]
  }
}

describe('moving stock records', () => {
  beforeEach(() => setActivePinia(createPinia()))

  it('moves gracefully across incompatible stock pages by stripping source stock metadata, preserves identical pairs, and undoes cleanly', async () => {
    const data = useDataStore()
    const source = data.createPage(stockPage('from'))
    const target = data.createPage(stockPage('to'))
    const init = { values: { 'from-amount': 0.5, 'from-norm': 5, 'from-ordinary': 'рынок' }, stockUnits: { 'from-amount': 'уп' }, stockBuy: { 'from-amount': true } }
    const root = data.addRecord({ pageId: source.id, text: 'Молоко', ...init })
    const child = data.addRecord({ pageId: source.id, parentId: root.id, text: 'Вложенное', ...init })
    const existing = data.addRecord({ pageId: target.id, text: 'Молоко', values: { 'to-amount': 2, 'to-norm': 4 }, stockUnits: { 'to-amount': 'л' }, stockBuy: { 'to-amount': false } })
    const compatible = data.createPage(stockPage('from'))
    const originalPage = JSON.stringify(data.pages[target.id])
    const originalExisting = JSON.stringify(existing)

    // Cross-page move to a different stock schema succeeds without blocking and strips incompatible source stock fields
    const movedOther = await data.prepareMove([root.id]).run({ page: target, create: false })
    if (typeof movedOther === 'string') throw new Error(movedOther)
    expect(movedOther.moved).toBe(2)
    for (const rec of [root, child]) {
      expect(rec.pageId).toBe(target.id)
      expect(rec.values['from-amount']).toBeUndefined()
      expect(rec.values['from-norm']).toBeUndefined()
      expect(rec.values['to-ordinary']).toBe('рынок')
      expect(rec.stockUnits).toBeUndefined()
      expect(rec.stockBuy).toBeUndefined()
    }
    expect(JSON.stringify(existing)).toBe(originalExisting)
    expect(JSON.stringify(data.pages[target.id])).toBe(originalPage)
    expect(await movedOther.undo()).toBe(true)
    for (const rec of [root, child]) {
      expect(rec.pageId).toBe(source.id)
      expect(rec.values).toEqual(init.values)
      expect(rec.stockUnits).toEqual(init.stockUnits)
      expect(rec.stockBuy).toEqual(init.stockBuy)
    }

    // Identical stock pair preserves values, units, and buy flags verbatim
    const result = await data.prepareMove([root.id]).run({ page: compatible, create: false })
    if (typeof result === 'string') throw new Error(result)
    expect(result.moved).toBe(2)
    for (const rec of [root, child]) {
      expect(rec.pageId).toBe(compatible.id)
      expect(rec.values).toEqual(init.values)
      expect(rec.stockUnits).toEqual(init.stockUnits)
      expect(rec.stockBuy).toEqual(init.stockBuy)
    }
    expect(await result.undo()).toBe(true)
    expect([root, child].every(r => r.pageId === source.id)).toBe(true)
    expect(child.parentId).toBe(root.id)
  })

  it('moves records with unconfigured legacy stock metadata cleanly without mapping into target stock properties by name', async () => {
    const data = useDataStore()
    const source = data.createPage({ props: [
      { id: 'ordinary', name: 'Осталось', type: 'number' },
      { id: 'legacy', name: 'Норма', type: 'number' }
    ] })
    const target = data.createPage(stockPage('to'))
    const rec = data.addRecord({ pageId: source.id, text: 'x', values: { ordinary: 2, legacy: 9 }, stockUnits: { legacy: 'уп' }, stockBuy: { legacy: true } })
    expect(await data.prepareMove([rec.id]).run({ page: target, create: false })).toMatchObject({ moved: 1 })
    expect(rec.pageId).toBe(target.id)
    expect(rec.values['to-amount']).toBeUndefined()
    expect(rec.values['to-norm']).toBeUndefined()
    expect(rec.stockUnits).toBeUndefined()
    expect(rec.stockBuy).toBeUndefined()
    const ordinary = data.addRecord({ pageId: source.id, text: 'ordinary', values: { ordinary: 2, legacy: 9 } })
    expect(await data.prepareMove([ordinary.id]).run({ page: target, create: false })).toMatchObject({ moved: 1 })
    expect(ordinary.pageId).toBe(target.id)
  })

  it('moves cleanly to a destination without stock, stripping source stock metadata and preserving regular fields', async () => {
    const data = useDataStore()
    const source = data.createPage(stockPage('from'))
    const target = data.createPage({ props: [
      { id: 'ordinary-amount', name: 'Осталось', type: 'number' },
      { id: 'ordinary-norm', name: 'Норма', type: 'number' },
      { id: 'ordinary-shop', name: 'Магазин', type: 'text' }
    ] })
    const rec = data.addRecord({ pageId: source.id, text: 'x', values: { 'from-amount': 1, 'from-norm': 3, 'from-ordinary': 'рынок' }, stockUnits: { 'from-amount': 'л' } })
    expect(await data.prepareMove([rec.id]).run({ page: target, create: false })).toMatchObject({ moved: 1 })
    expect(rec.pageId).toBe(target.id)
    expect(rec.values['from-amount']).toBeUndefined()
    expect(rec.values['from-norm']).toBeUndefined()
    expect(rec.values['ordinary-shop']).toBe('рынок')
    expect(rec.stockUnits).toBeUndefined()
  })

  it('keeps identical explicit stock IDs available without creating aliases', async () => {
    const data = useDataStore()
    const source = data.createPage(stockPage('shared'))
    const target = data.createPage(stockPage('shared'))
    const rec = data.addRecord({ pageId: source.id, text: 'x', values: { 'shared-amount': 1, 'shared-norm': 2 }, stockUnits: { 'shared-amount': 'л' }, stockBuy: { 'shared-amount': true } })
    await data.prepareMove([rec.id]).run({ page: target, create: false })
    expect(rec).toMatchObject({ pageId: target.id, values: { 'shared-amount': 1, 'shared-norm': 2 }, stockUnits: { 'shared-amount': 'л' }, stockBuy: { 'shared-amount': true } })
  })

  it('strips stock metadata on partial ID collision when normProp differs', async () => {
    const data = useDataStore()
    const source = data.createPage(stockPage('from'))
    const target = data.createPage({
      props: [{ id: 'from-amount', name: 'Осталось', type: 'number' }, { id: 'other-norm', name: 'Норма', type: 'number' }],
      stocks: [{ amountProp: 'from-amount', normProp: 'other-norm', buyViewId: 'buy', stockViewId: 'stock' }]
    })
    const root = data.addRecord({ pageId: source.id, text: 'parent' })
    const child = data.addRecord({ pageId: source.id, parentId: root.id, text: 'child', values: { 'from-amount': 2, 'from-norm': 4 } })
    const another = data.addRecord({ pageId: source.id, text: 'another' })
    expect(await data.prepareMove([another.id, root.id]).run({ page: target, create: false })).toMatchObject({ moved: 3 })
    expect(child.pageId).toBe(target.id)
    expect(another.pageId).toBe(target.id)
    expect(child.values['from-amount']).toBeUndefined()
    expect(child.values['from-norm']).toBeUndefined()
  })
})
