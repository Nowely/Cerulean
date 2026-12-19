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

/** Formats an amount and optional unit using a decimal comma. */
export function formatQuantity(amount: number, unit = ''): string {
  const rounded = Math.round(amount * 1000) / 1000
  const num = String(rounded).replace('.', ',')
  const u = unit.trim()
  return u ? `${num} ${u}` : num
}

/** Step by one without writing the property's display unit to the record. */
export function stepQuantity(raw: string | number | null | undefined, direction: -1 | 1): string {
  const parsed = parseQuantity(raw)
  return formatQuantity(Math.max(0, (parsed?.amount ?? 0) + direction), parsed?.unit)
}
