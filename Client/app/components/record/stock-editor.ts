import { readNumberInput } from '../../domain/props'
import { editStock, stepStockNumber, validStockNumber } from '../../domain/stock'
import type { Rec, StockConfig } from '../../domain/types'

export interface StockDraft {
  amount: string
  norm: string
  unit: string
}

export const newStockDraft = (): StockDraft => ({ amount: '0', norm: '1', unit: '' })

/** A new stock item needs an amount to appear in the section. A blank norm means no replenishment. */
export function newStockSeed(stock: StockConfig, draft: StockDraft): Pick<Rec, 'values' | 'stockUnits'> | null {
  const amount = readNumberInput(draft.amount)
  const norm = readNumberInput(draft.norm)
  if (amount == null || !validStockNumber(amount) || norm === undefined || (norm !== null && !validStockNumber(norm))) return null
  const values = { [stock.amountProp]: amount, [stock.normProp]: norm }
  const unit = draft.unit.trim()
  return unit ? { values, stockUnits: { [stock.amountProp]: unit } } : { values }
}

export function stockDraft(rec: Rec, stock: StockConfig): StockDraft {
  const text = (value: Rec['values'][string] | undefined) => (value == null || typeof value === 'boolean') ? '' : String(value).replace('.', ',')
  return {
    amount: text(rec.values[stock.amountProp]),
    norm: text(rec.values[stock.normProp]),
    unit: rec.stockUnits?.[stock.amountProp] ?? ''
  }
}

export function stepStockInput(text: string, delta: -1 | 1): number | null {
  const value = readNumberInput(text)
  if (value === undefined) return null
  if (value === null) return delta < 0 ? null : delta
  return stepStockNumber(value, delta)
}

/** Null means invalid input; an empty patch means nothing was edited. */
export function stockEditorPatch(rec: Rec, stock: StockConfig, initial: StockDraft, draft: StockDraft): Partial<Rec> | null {
  const edit: { amount?: number | null, norm?: number | null, unit?: string } = {}
  if (draft.amount !== initial.amount) {
    const amount = readNumberInput(draft.amount)
    if (amount === undefined) return null
    edit.amount = amount
  }
  if (draft.norm !== initial.norm) {
    const norm = readNumberInput(draft.norm)
    if (norm === undefined) return null
    edit.norm = norm
  }
  if (draft.unit !== initial.unit) edit.unit = draft.unit
  if (!Object.keys(edit).length) return {}
  const next = editStock(rec, stock, edit)
  if (!next) return null
  const patch: Partial<Rec> = {}
  if (edit.amount !== undefined || edit.norm !== undefined) patch.values = next.values
  if (edit.unit !== undefined) patch.stockUnits = next.stockUnits
  if (next.done !== rec.done) patch.done = next.done
  return patch
}
