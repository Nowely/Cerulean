// Text quantities can carry a manually entered unit. Property units are display-only.

export interface ParsedQuantity {
  amount: number
  unit: string
}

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

/** Keep explicit suffixes, free-form text and the spelling of the number intact. */
export function formatTextQuantity(text: string, unit?: string): string {
  return unit?.trim() && parseQuantity(text)?.unit === '' ? `${text.trim()} ${unit.trim()}` : text
}

/** Keep the written fraction rather than exposing binary tails such as 2.3 − 1 = 1.2999999999999998. */
export function stepDecimal(amount: number, direction: -1 | 1): string | null {
  const next = amount + direction
  if (!Number.isFinite(next) || next === amount) return null
  const [whole, fraction] = String(amount).split('.')
  if (!fraction || fraction.includes('e')) return String(next)
  // Only crossing zero changes the fractional digits (−0.8 + 1 = 0.2).
  if ((amount < 0) !== (next < 0)) return next.toFixed(fraction.length)
  return `${next < 0 ? '-' : ''}${Math.abs(Number(whole) + direction)}.${fraction}`
}

/** Formats an amount and optional unit using a decimal comma. */
export function formatQuantity(amount: number | string, unit = ''): string {
  const num = String(amount).replace('.', ',')
  const u = unit.trim()
  return u ? `${num} ${u}` : num
}

/** Step by one without writing the property's display unit to the record. */
export function stepQuantity(raw: string | number | null | undefined, direction: -1 | 1): string | null {
  const parsed = parseQuantity(raw)
  if (!parsed && raw != null && String(raw).trim()) return null
  const next = stepDecimal(parsed?.amount ?? 0, direction)
  if (next === null) return null
  return formatQuantity(next.startsWith('-') ? 0 : next, parsed?.unit)
}
