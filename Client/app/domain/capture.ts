// Deterministic offline schema-aware capture when typing into a target page:
// extracts unambiguous URLs into `url` properties and unit-matched numbers (`1450 ₽`, `8 км`, `30 мин`)
// into `number` properties that explicitly define a `unit`. Never guesses departments or routes pages without AI.
import type { Id, Page, PropDef, Rec } from './types'
import { isNorm, safeHref, shortUrl } from './props'
import { cleanRecordText } from './parse'

export interface CapturedChip {
  propId: Id
  propName: string
  type: 'url' | 'number'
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

const URL_RE = /(?:^|\s)(https?:\/\/[^\s<>"{}|\\^`[\]]+)/i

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

function stripRange(source: string, start: number, end: number): string {
  return `${source.slice(0, start)} ${source.slice(end)}`.replace(/\s+/g, ' ').trim()
}

export function extractCapture(text: string, page: Page | undefined, opts: { skip?: ReadonlySet<Id> } = {}): CaptureResult {
  if (!page || page.kind !== 'page' || !text.trim()) return { values: {}, chips: [], rest: text }
  const skip = opts.skip
  const values: Rec['values'] = {}
  const chips: CapturedChip[] = []
  let rest = text

  // 1. Unambiguous http(s) URL -> first `url` property on the target page
  const urlProp = page.props.find(p => p.type === 'url' && !skip?.has(p.id))
  if (urlProp) {
    const m = URL_RE.exec(rest)
    if (m?.[1]) {
      const rawUrl = m[1].replace(/[.,;:!?)]+$/, '')
      const safe = safeHref(rawUrl)
      if (safe) {
        const tokenStart = m.index + m[0].indexOf(m[1])
        const candidate = stripRange(rest, tokenStart, tokenStart + rawUrl.length)
        values[urlProp.id] = rawUrl
        chips.push({ propId: urlProp.id, propName: urlProp.name, type: 'url', label: shortUrl(rawUrl), value: rawUrl, raw: rawUrl })
        if (cleanRecordText(candidate)) rest = candidate
      }
    }
  }

  // 2. Unit-matched numbers -> `number` properties with an explicit non-empty `unit` (skipping norms & Количество)
  const unitProps: PropDef[] = page.props.filter(p =>
    p.type === 'number'
    && !!p.unit?.trim()
    && p.name !== 'Количество'
    && !isNorm(page, p)
    && !skip?.has(p.id)
  )
  for (const prop of unitProps) {
    const uPat = unitPattern(prop.unit!)
    const re = new RegExp(`(?:^|\\s)(-?\\d+(?:[.,]\\d+)?)\\s*(${uPat})(?=[\\s,;:.!?)]|$)`, 'i')
    const m = re.exec(rest)
    if (!m?.[1]) continue
    const num = Number(m[1].replace(',', '.'))
    if (!Number.isFinite(num)) continue
    const fullMatch = m[0].trimStart()
    const tokenStart = m.index + (m[0].length - fullMatch.length)
    const candidate = stripRange(rest, tokenStart, tokenStart + fullMatch.length)
    values[prop.id] = num
    const formatted = `${String(num).replace('.', ',')} ${prop.unit!.trim()}`
    chips.push({ propId: prop.id, propName: prop.name, type: 'number', label: formatted, value: num, raw: fullMatch })
    if (cleanRecordText(candidate)) rest = candidate
  }

  return { values, chips, rest }
}
