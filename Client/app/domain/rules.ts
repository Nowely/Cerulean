import type { Id, Page } from './types'
import { fold, stems } from './text'

/** Word keys taught by moving records or picking a page by hand. */
export type Learned = Record<string, Id>

/** Count each distinct word once, and only suggest pages still available. */
export function rank(text: string, pages: Page[], learned: Learned = {}) {
  const scores = new Map<Id, number>()
  for (const word of new Set(stems(text))) {
    const id = learned[word]
    if (id) scores.set(id, (scores.get(id) ?? 0) + 1)
  }
  return pages
    .filter(p => p.kind === 'page' && !p.deletedAt && scores.has(p.id))
    .map(p => ({ pageId: p.id, score: scores.get(p.id)! }))
    .sort((a, b) => b.score - a.score)
}

/** A tie leaves the Inbox row unchecked. */
export function classify(text: string, pages: Page[], learned: Learned = {}) {
  const [best, next] = rank(text, pages, learned)
  return { pageId: best && best.score !== next?.score ? best.pageId : null }
}

/** The page that already has this name, in any case */
export function pageNamed(name: string | null | undefined, pages: Page[]): Page | undefined {
  const n = fold(name?.trim() ?? '')
  return n ? pages.find(p => p.kind === 'page' && !p.deletedAt && fold(p.title.trim()) === n) : undefined
}

/** A manual destination teaches one word for later suggestions. */
export function learnWord(learned: Learned, title: string, pageId: Id): Learned {
  const stem = stems(title)[0]
  return stem ? { ...learned, [stem]: pageId } : learned
}
