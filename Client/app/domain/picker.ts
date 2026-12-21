// The page picker's list (for «Переместить» and choosing a target page). Without a query: «Открыто недавно»,
// then every section with the pages not shown yet, «Системные» last. Every page shows once (v22, U8, B31):
// the page the records are on keeps its place in its section, never among the recent, so it is marked once.
// With a query: «Найдено».
import type { Id, Page, Section, ViewDef } from './types'
import { fold } from './text'
import { onlyCollects } from './collect'

export interface PickGroup {
  label: string
  pages: Page[]
  /** Rows name their section on the right (mixed groups: recent, found) */
  where: boolean
}

export interface PickerInput {
  /** Live pages, in their order */
  pages: Page[]
  /** User sections, in their order */
  sections: Section[]
  query?: string
  /** The page the records are on: shown once, in its section */
  current?: Id
}

const RECENT = 3

/**
 * Pages a record can go to: user pages and Входящие (Сегодня has no records of its own, nor has a page whose every
 * view collects, v24)
 */
export const isChoosable = (p: Page | undefined) => !!p && !p.deletedAt && (p.kind === 'inbox' || (p.kind === 'page' && !onlyCollects(p)))
export const choosable = (pages: Page[]) => pages.filter(isChoosable)

/** Reading a page's existing records does not necessarily mean it can take a new one. */
export function collectingDestination(view: ViewDef, pages: Record<Id, Page>): Id | null {
  const id = view.from === 'pick' && view.pages?.length === 1 ? view.pages[0] : null
  return id && isChoosable(pages[id]) ? id : null
}

export function pickerGroups(o: PickerInput): PickGroup[] {
  const pages = choosable(o.pages)
  const query = fold(o.query?.trim() ?? '')
  if (query) {
    const found = pages.filter(p => fold(p.title).includes(query))
    return found.length ? [{ label: 'Найдено', pages: found, where: true }] : []
  }
  const shown = new Set<Id>()
  const take = (list: Page[]) => {
    for (const p of list) shown.add(p.id)
    return list
  }
  const free = (p: Page) => !shown.has(p.id) && p.id !== o.current
  const out: PickGroup[] = []

  const opened = take(pages.filter(p => p.kind === 'page' && free(p)).sort((a, b) => b.openedAt - a.openedAt).slice(0, RECENT))
  if (opened.length) out.push({ label: 'Открыто недавно', pages: opened, where: true })

  const known = new Set(o.sections.map(s => s.id))
  const own = (p: Page) => p.kind === 'page' && !shown.has(p.id)
  // Pages without a section, newest first by creation, as on Главная
  const loose = take(pages.filter(p => own(p) && (!p.sectionId || !known.has(p.sectionId))).sort((a, b) => b.createdAt - a.createdAt))
  if (loose.length) out.push({ label: 'Мои страницы', pages: loose, where: false })
  for (const s of o.sections) {
    const list = take(pages.filter(p => own(p) && p.sectionId === s.id))
    if (list.length) out.push({ label: s.name, pages: list, where: false })
  }
  const system = take(pages.filter(p => p.kind === 'inbox' && !shown.has(p.id)))
  if (system.length) out.push({ label: 'Системные', pages: system, where: false })
  return out
}
