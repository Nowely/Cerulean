// Capture unambiguous URLs, unit-matched numbers and shopping quantities on the target page.
import type { Id, Page, Rec } from './types'
import { isNorm, isStockProperty, quantityProp, safeHref, shortUrl } from './props'
import { cleanRecordText, quantityTokens } from './parse'

export interface CapturedChip {
  propId: Id
  propName: string
  type: 'url' | 'number' | 'text'
  label: string
  /** The exact token typed, including the original unit and decimal separator. */
  raw: string
  value: string | number
}

export interface CaptureResult {
  values: Rec['values']
  chips: CapturedChip[]
  /** Title text with extracted tokens cleanly removed (falls back to original if stripping empties it) */
  rest: string
}

const URL_RE = /(?:^|\s)(https?:\/\/[^\s<>"{}|\\^`[\]]+)/gi

/** Strip sentence punctuation, but keep closing parentheses that belong to the URL. */
function urlToken(token: string): string {
  let end = token.length
  let extra = token.split(')').length - token.split('(').length
  while (end) {
    const last = token[end - 1]!
    if (last === ')' && extra > 0) extra--
    else if (!/[.,;:!?]/.test(last)) break
    end--
  }
  return token.slice(0, end)
}

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function unitPattern(unit: string): string {
  const u = unit.trim().toLowerCase()
  if (u === '₽' || u === 'руб' || u === 'руб.' || u === 'р' || u === 'р.') return '(?:₽|руб\\.?|р\\.)'
  if (u === '$' || u === 'usd') return '(?:\\$|usd)'
  if (u === '€' || u === 'eur') return '(?:€|eur)'
  return escapeRe(unit.trim())
}

export function extractCapture(text: string, page: Page | undefined, opts: {
  skip?: ReadonlySet<Id>
  includeQuantity?: boolean
  /** Recover the original dismissal when a second item was typed later. */
  firstMatch?: boolean
} = {}): CaptureResult {
  if (!page || page.kind !== 'page' || !text.trim()) return { values: {}, chips: [], rest: text }

  // Resolve both kinds of ambiguity before dismissals: one target per token and one token per target.
  const matches = new Map<number, CapturedChip | null>()
  const seen = new Set<Id>()
  const repeated = new Set<Id>()
  function offer(start: number, chip: CapturedChip) {
    if (seen.has(chip.propId)) {
      if (opts.firstMatch) return
      repeated.add(chip.propId)
    }
    seen.add(chip.propId)
    matches.set(start, matches.has(start) ? null : chip)
  }

  const urls = page.props.filter(p => p.type === 'url')
  if (urls.length === 1) {
    const prop = urls[0]!
    for (const m of text.matchAll(URL_RE)) {
      const raw = urlToken(m[1]!)
      if (!safeHref(raw)) continue
      offer(m.index + m[0].indexOf(raw), { propId: prop.id, propName: prop.name, type: 'url', label: shortUrl(raw), value: raw, raw })
    }
  }

  const quantity = quantityProp(page)
  for (const prop of page.props) {
    if (prop === quantity && opts.includeQuantity === false) continue
    if (prop.type === 'text' && prop === quantity) {
      // Protect URLs even when dismissed, and avoid reading the positive tail of a signed number.
      for (const { start, raw, qty } of quantityTokens(text)) {
        if (start && !/\s/.test(text[start - 1]!)) continue
        offer(start, { propId: prop.id, propName: prop.name, type: 'text', label: qty, value: qty, raw })
      }
    }
    if (prop.type !== 'number' || !prop.unit?.trim()) continue
    if (prop.normProp || isStockProperty(page, prop.id) || isNorm(page, prop)) continue
    const re = new RegExp(`(?:^|\\s)(-?\\d+(?:[.,]\\d+)?)\\s*(${unitPattern(prop.unit)})(?=[\\s,;:.!?)]|$)`, 'gi')
    for (const m of text.matchAll(re)) {
      const value = Number(m[1]!.replace(',', '.'))
      if (!Number.isFinite(value)) continue
      const raw = m[0].trimStart()
      const label = `${String(value).replace('.', ',')} ${prop.unit.trim()}`
      offer(m.index + m[0].length - raw.length, { propId: prop.id, propName: prop.name, type: 'number', label, value, raw })
    }
  }

  const values: Rec['values'] = {}
  const chips: CapturedChip[] = []
  let rest = text
  // Remove from the end so offsets in the original line stay valid.
  for (const [start, chip] of [...matches].sort(([a], [b]) => b - a)) {
    if (!chip || repeated.has(chip.propId) || opts.skip?.has(chip.propId)) continue
    values[chip.propId] = chip.value
    chips.unshift(chip)
    const candidate = `${rest.slice(0, start).trimEnd()} ${rest.slice(start + chip.raw.length).trimStart()}`.trimEnd()
    if (cleanRecordText(candidate)) rest = candidate
  }
  return { values, chips, rest: rest.trim() }
}
