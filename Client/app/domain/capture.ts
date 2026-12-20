// One HTTP(S) link and one URL property make an unambiguous match.
import type { Id, Page, Rec } from './types'
import { safeHref, shortUrl } from './props'
import { cleanRecordText } from './parse'

export interface CapturedChip {
  propId: Id
  propName: string
  label: string
  raw: string
  value: string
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

export function extractCapture(text: string, page: Page | undefined, opts: {
  skip?: ReadonlySet<Id>
  /** Recover the original dismissal when a second item was typed later. */
  firstMatch?: boolean
} = {}): CaptureResult {
  const empty = { values: {}, chips: [], rest: text }
  if (page?.kind !== 'page') return empty
  const [prop, other] = page.props.filter(p => p.type === 'url')
  if (!prop || other || opts.skip?.has(prop.id)) return empty

  let found: CaptureResult | undefined
  for (const match of text.matchAll(URL_RE)) {
    const raw = urlToken(match[1]!)
    if (!safeHref(raw)) continue
    if (found) return empty
    const start = match.index + match[0].indexOf(raw)
    const rest = `${text.slice(0, start).trimEnd()} ${text.slice(start + raw.length).trimStart()}`.trim()
    found = {
      values: { [prop.id]: raw },
      chips: [{ propId: prop.id, propName: prop.name, label: shortUrl(raw), value: raw, raw }],
      rest: cleanRecordText(rest) ? rest : text.trim()
    }
    if (opts.firstMatch) break
  }
  return found ?? empty
}
