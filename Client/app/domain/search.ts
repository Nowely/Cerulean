// Поиск: pages and records by title, body, formatted properties, and due dates; recent groups
import type { Id, Page, Rec } from './types'
import { addDays, dayKey, formatDue } from './dates'
import { clip, fold } from './text'
import { plainName, searchText, snippet, type NameOf, type Snippet } from './body'
import { propSearchValues } from './props'
import { asListed, type Leaving } from './views'

/** A found page or record; `snippet` when it was found in its body or a property, not its name */
export type Hit = { kind: 'page', page: Page, snippet?: Snippet } | { kind: 'record', rec: Rec, snippet?: Snippet }

export type SearchStatus = 'all' | 'open' | 'due'

export interface SearchOptions {
  /** «Только названия»: skip bodies and properties */
  titlesOnly: boolean
  /** One section, or every section */
  sectionId: Id | null
  /** Optional record status filter ('all' | 'open' | 'due') */
  status?: SearchStatus
  /** Reference timestamp for formatting due dates & timestamps */
  now?: number
  /** How a mention in a body reads */
  nameOf?: NameOf
  /** Records currently in the 1.5s undo window keep their pre-toggle done state during search filtering */
  leaving?: Leaving
}

/** Allow 19 wide characters plus an ellipsis before the 320px phone row clips the match. */
function urlSnippet({ pre, mid, post }: Snippet): Snippet {
  const room = 19 - mid.length
  if (room < 0) return { pre: '', mid: `${mid.slice(0, 6)}…${mid.slice(-13)}`, post: '' }
  return {
    pre: pre.length > room ? `…${pre.slice(pre.length - room)}` : pre,
    mid,
    post: clip(post.replace(/[?&#].*$/, '…'), 32)
  }
}

/** Match custom properties or due date on a record, returning a clean highlighted snippet */
function propHit(rec: Rec, page: Page | undefined, q: string, now: number): Snippet | null {
  if (page) {
    for (const p of page.props) {
      for (const val of propSearchValues(p, rec, now)) {
        if (!val) continue
        const hit = snippet(`${p.name}: ${val}`, q)
        if (hit) return p.type === 'url' ? urlSnippet(hit) : hit
      }
    }
  }
  if (rec.due) {
    const hit = snippet(`Срок: ${formatDue(rec.due, now)}`, q)
    if (hit) return hit
  }
  return null
}

/** Names first (pages, then records), then body & property matches with snippets; a page note is read too */
export function search(q: string, pages: Page[], records: Rec[], opts: SearchOptions): Hit[] {
  const f = fold(q.trim())
  if (!f) return []
  const now = opts.now ?? Date.now()
  const name = opts.nameOf ?? plainName
  const status = opts.status ?? 'all'
  const pageById = new Map(pages.map(p => [p.id, p]))
  const inSection = (pageId: Id) => !opts.sectionId || pageById.get(pageId)?.sectionId === opts.sectionId
  const matchesStatus = (r: Rec) => {
    const listed = asListed(r, opts.leaving)
    return status === 'all' ? true : status === 'open' ? !listed.done : (!listed.done && !!listed.due)
  }
  const bodyHit = (x: Page | Rec) => opts.titlesOnly ? null : snippet(searchText(x, name), q)
  const pageHits: Hit[] = status !== 'all'
    ? []
    : pages
        .filter(p => fold(p.title).includes(f) && inSection(p.id))
        .sort((a, b) => b.openedAt - a.openedAt)
        .map(page => ({ kind: 'page', page }))
  const pageBody: Hit[] = status !== 'all'
    ? []
    : pages
        .filter(p => !fold(p.title).includes(f) && inSection(p.id))
        .map(page => ({ kind: 'page' as const, page, snippet: bodyHit(page) ?? undefined }))
        .filter(h => h.snippet)
  const scopedRecords = records.filter(r => inSection(r.pageId) && matchesStatus(r))
  const recHits: Hit[] = scopedRecords
    .filter(r => fold(r.text).includes(f))
    .sort((a, b) => Number(fold(b.text).startsWith(f)) - Number(fold(a.text).startsWith(f)) || Number(a.done) - Number(b.done) || b.addedAt - a.addedAt)
    .map(rec => ({ kind: 'record', rec }))
  const recDetail: Hit[] = scopedRecords
    .filter(r => !fold(r.text).includes(f))
    .map((rec) => {
      const snip = bodyHit(rec) ?? (opts.titlesOnly ? null : propHit(rec, pageById.get(rec.pageId), q, now))
      return { kind: 'record' as const, rec, snippet: snip ?? undefined }
    })
    .filter(h => h.snippet)
    .sort((a, b) => Number(a.rec.done) - Number(b.rec.done) || b.rec.addedAt - a.rec.addedAt)
  return [...pageHits, ...pageBody, ...recHits, ...recDetail]
}

export interface RecentGroup {
  label: string
  hits: Hit[]
}

/** «Открыто сегодня», «На этой неделе», «Раньше» («Сегодня» alone would read as the page) */
export function recent(pages: Page[], records: Rec[], now: number, limit = 12): RecentGroup[] {
  const today = dayKey(now)
  const weekAgo = addDays(today, -6)
  const items = [
    ...pages.filter(p => p.openedAt > 0).map(page => ({ at: page.openedAt, hit: { kind: 'page', page } as Hit })),
    ...records.filter(r => (r.openedAt ?? 0) > 0).map(rec => ({ at: rec.openedAt!, hit: { kind: 'record', rec } as Hit }))
  ].sort((a, b) => b.at - a.at).slice(0, limit)
  const groups: RecentGroup[] = [
    { label: 'Открыто сегодня', hits: [] },
    { label: 'На этой неделе', hits: [] },
    { label: 'Раньше', hits: [] }
  ]
  for (const { at, hit } of items) {
    const d = dayKey(at)
    groups[d === today ? 0 : d >= weekAgo ? 1 : 2]!.hits.push(hit)
  }
  return groups.filter(g => g.hits.length)
}
