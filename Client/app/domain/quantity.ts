// Parsing, formatting, and stepping human quantities like «2 л», «10 шт», «1,5 кг», or «3».
// Keeps the existing text representation intact so legacy «Количество» values work seamlessly.

export interface ParsedQuantity {
  amount: number
  unit: string
}

export const COMMON_UNITS = ['шт', 'кг', 'г', 'л', 'мл', 'уп', 'пач'] as const

const QTY_RE = /^(\d+(?:[.,]\d+)?)\s*(.*)$/

/** Parses a leading non-negative number and optional unit («2 л» → { amount: 2, unit: 'л' }). */
export function parseQuantity(raw: string | number | null | undefined): ParsedQuantity | null {
  if (typeof raw === 'number') return Number.isFinite(raw) && raw >= 0 ? { amount: raw, unit: '' } : null
  if (typeof raw !== 'string') return null
  const text = raw.trim()
  if (!text) return null
  const match = QTY_RE.exec(text)
  if (!match) return null
  const amount = Number(match[1]!.replace(',', '.'))
  if (!Number.isFinite(amount) || amount < 0) return null
  return { amount, unit: match[2]!.trim() }
}

/** Formats an amount and optional unit using Russian decimal comma («1,5 кг», «2 шт»). */
export function formatQuantity(amount: number, unit = ''): string {
  const rounded = Math.round(amount * 1000) / 1000
  const num = String(rounded).replace('.', ',')
  const u = unit.trim()
  return u ? `${num} ${u}` : num
}

/**
 * Steps a quantity string by +1 or -1 while keeping its unit.
 * Uses unit-aware step sizes for grams/ml (100) when >= 100, else 1; never goes below 0.
 */
export function stepQuantity(raw: string | number | null | undefined, direction: -1 | 1, defaultUnit = 'шт'): string {
  const parsed = parseQuantity(raw)
  if (!parsed) {
    return direction > 0 ? formatQuantity(1, defaultUnit) : formatQuantity(0, defaultUnit)
  }
  const smallUnit = /^(г|гр|мл)$/i.test(parsed.unit)
  const delta = smallUnit && (parsed.amount >= 100 || (direction > 0 && parsed.amount === 0)) ? 100 : 1
  const next = Math.max(0, Math.round((parsed.amount + direction * delta) * 1000) / 1000)
  return formatQuantity(next, parsed.unit)
}
