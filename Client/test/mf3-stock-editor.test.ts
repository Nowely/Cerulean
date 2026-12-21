import { describe, expect, it } from 'vitest'
import { newRecord } from '../app/domain/factory'
import type { Rec, StockConfig } from '../app/domain/types'
import { newStockDraft, newStockSeed, stepStockInput, stockDraft, stockEditorPatch } from '../app/components/record/stock-editor'

const stock: StockConfig = { amountProp: 'amount', normProp: 'norm', buyViewId: 'buy', stockViewId: 'stock' }
const record = (values: Rec['values'] = {}): Rec => newRecord({ id: 'r', pageId: 'p', text: 'Молоко', values }, 1)

describe('new stock item', () => {
  it('starts low, leaves the unit to the property and accepts an explicit unit without a norm', () => {
    const draft = newStockDraft()
    expect(newStockSeed(stock, draft)).toEqual({ values: { amount: 0, norm: 1 } })
    const custom = { amountProp: 'a', normProp: 'n' }
    expect(newStockSeed(custom, { amount: '1,5', norm: '', unit: ' 桶 ' }))
      .toEqual({ values: { a: 1.5, n: null }, stockUnits: { a: '桶' } })
    expect(newStockSeed(custom, { amount: '8', norm: '6', unit: ' ' })).toEqual({ values: { a: 8, n: 6 } })
  })

  it('requires an amount and rejects the whole draft if either number is invalid', () => {
    const draft = newStockDraft()
    expect(newStockSeed(stock, { ...draft, amount: ' ' })).toBeNull()
    for (const invalid of ['-1', 'Infinity', '1e309', '1,2,3']) {
      expect(newStockSeed(stock, { ...draft, amount: invalid })).toBeNull()
      expect(newStockSeed(stock, { ...draft, norm: invalid })).toBeNull()
    }
  })
})

describe('stock editor draft and patch', () => {
  it('distinguishes empty from zero and accepts comma, fractions and large finite numbers', () => {
    const rec = record({ amount: 0, norm: null })
    const initial = stockDraft(rec, stock)
    expect(initial).toEqual({ amount: '0', norm: '', unit: '' })
    expect(stockEditorPatch(rec, stock, initial, { ...initial, amount: '', norm: '0,5' }))
      .toEqual({ values: { amount: null, norm: 0.5 } })
    expect(stockEditorPatch(rec, stock, initial, { ...initial, amount: '1e308', norm: '0' }))
      .toEqual({ values: { amount: 1e308, norm: 0 } })
  })

  it('steps empty and valid stock inputs using the same syntax as save', () => {
    expect(stepStockInput(' ', -1)).toBeNull()
    expect(stepStockInput('', -1)).toBeNull()
    expect(stepStockInput('', 1)).toBe(1)
    expect(stepStockInput(' 2,3 ', -1)).toBe(1.3)
    expect(stepStockInput(' 0.5 ', 1)).toBe(1.5)
    const rec = record()
    const initial = stockDraft(rec, stock)
    for (const [amount, value] of [['1e3', 1000], ['1,5', 1.5], ['.5', 0.5], ['+2', 2], ['2.', 2], ['0', 0]] as const) {
      expect(stockEditorPatch(rec, stock, initial, { ...initial, amount })).toEqual({ values: { amount: value } })
      expect(stepStockInput(amount, 1)).toBe(value + 1)
    }
  })

  it('rejects the entire edit for invalid or non-finite changed numbers', () => {
    const rec = record({ amount: 1, norm: 2 })
    const initial = stockDraft(rec, stock)
    for (const invalid of ['-1', '−1', 'NaN', 'Infinity', '1e309', '1,2,3', 'abc', '.', '0x10']) {
      expect(stockEditorPatch(rec, stock, initial, { ...initial, amount: invalid, unit: 'л' })).toBeNull()
      expect(stockEditorPatch(rec, stock, initial, { ...initial, norm: invalid, unit: 'л' })).toBeNull()
      expect(stepStockInput(invalid, 1)).toBeNull()
    }
    expect(rec).toEqual(record({ amount: 1, norm: 2 }))
  })

  it('preserves unchanged legacy negatives and large numbers while changing another field', () => {
    const rec = record({ amount: -1234, norm: Number.MAX_VALUE })
    const initial = stockDraft(rec, stock)
    expect(stockEditorPatch(rec, stock, initial, { ...initial, unit: 'уп' })).toEqual({ stockUnits: { amount: 'уп' } })
    expect(stockEditorPatch(rec, stock, initial, { ...initial, norm: '5' })).toEqual({ values: { amount: -1234, norm: 5 } })
    expect(stockEditorPatch(rec, stock, initial, { ...initial, amount: '-1234,0' })).toBeNull()
  })

  it('clears an override without changing numbers, and leaves an unchanged form alone', () => {
    const rec = { ...record({ amount: 3, norm: 5 }), stockUnits: { amount: 'л', other: 'кг' } }
    const initial = stockDraft(rec, stock)
    expect(stockEditorPatch(rec, stock, initial, initial)).toEqual({})
    expect(stockEditorPatch(rec, stock, initial, { ...initial, unit: ' ' })).toEqual({ stockUnits: { other: 'кг' } })
  })

  it('merges edited fields into the latest record and applies domain low-stock behavior', () => {
    const original = { ...record({ amount: 5, norm: 5, other: 1 }), done: true, stockUnits: { amount: 'л', other: 'кг' } }
    const initial = stockDraft(original, stock)
    const current = { ...original, values: { amount: 8, norm: 8, other: 99 }, stockUnits: { amount: 'уп', other: 'м' }, text: 'Новое имя' }
    expect(stockEditorPatch(current, stock, initial, { ...initial, amount: '0,5' })).toEqual({
      values: { amount: 0.5, norm: 8, other: 99 }, done: false
    })
    expect(stockEditorPatch(current, stock, initial, { ...initial, unit: 'шт' })).toEqual({ stockUnits: { amount: 'шт', other: 'м' } })
    expect(stockEditorPatch(current, stock, initial, initial)).toEqual({})
  })
})
