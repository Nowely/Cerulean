import { formatDue } from './dates'
import { formatRecordProp, isCounter } from './props'
import { normalize } from './text'
import type { Id, Page, Rec, ViewDef } from './types'

export interface RepeatSource {
  page: Page
  view: ViewDef
  /** Eligible roots from the inline archive, newest completion first. */
  records: Rec[]
  restore: (ids: Id[], afterUndo?: () => void) => boolean
}

/** One visible value to distinguish identical titles, preferring a filled counter. */
export function repeatDetail({ page, view }: RepeatSource, rec: Rec): string {
  const now = Date.now()
  let first = ''
  for (const id of view.shown) {
    if (id === 'due' && rec.due) first ||= formatDue(rec.due, now)
    const prop = page.props.find(p => p.id === id)
    if (!prop) continue
    const value = formatRecordProp(prop, rec, now).trim()
    if (value && isCounter(page, prop)) return value
    first ||= value
  }
  return first
}

/** Keep archive order within each rank. Only the UI limits how many to show. */
export function repeatMatches(source: RepeatSource, query: string): Rec[] {
  const q = normalize(query)
  if ([...q].length < 2) return []
  const exact: Rec[] = []
  const prefix: Rec[] = []
  const inside: Rec[] = []
  const detail: Rec[] = []
  for (const rec of source.records) {
    const title = normalize(rec.text)
    if (title === q) exact.push(rec)
    else if (title.startsWith(q)) prefix.push(rec)
    else if (title.includes(q)) inside.push(rec)
    else if (`${title} ${normalize(repeatDetail(source, rec))}`.includes(q)) detail.push(rec)
  }
  return [...exact, ...prefix, ...inside, ...detail]
}
