// Shared search metadata, status chips, hit keys, and empty-state copy across FindOverlay (desktop) and FindScreen (phone).
import type { Page, Rec } from '~/domain/types'
import type { Hit, SearchStatus } from '~/domain/search'
import { useDataStore } from '~/stores/data'
import { useToday } from '~/composables/useNow'
import { formatDue, isOverdue } from '~/domain/dates'

export const FIND_STATUSES: { value: SearchStatus, label: string }[] = [
  { value: 'all', label: 'Все' },
  { value: 'open', label: 'Открытые' },
  { value: 'due', label: 'Со сроком' }
]

export function findHitKey(h: Hit): string {
  return `${h.kind}:${h.kind === 'page' ? h.page.id : h.rec.id}`
}

export function findEmptyMessage(opts: { hasQuery: boolean, sectionName?: string, status: SearchStatus }): string {
  if (opts.hasQuery) {
    if (opts.sectionName) return `Поиск идёт только в секции «${opts.sectionName}». Выберите «Все секции», чтобы искать везде.`
    if (opts.status !== 'all') return 'Попробуйте переключить фильтр статуса на «Все».'
    return 'Попробуйте другое слово или начало слова.'
  }
  if (opts.status === 'due') return 'Нет недавних записей со сроком.'
  if (opts.status === 'open') return 'Нет недавних открытых записей.'
  if (opts.sectionName) return `В секции «${opts.sectionName}» пока ничего не открывали.`
  return 'Пока ничего не открывали. Начните вводить запрос.'
}

export function useFindRows() {
  const data = useDataStore()
  const today = useToday()

  function pageLine(p: Page): string {
    if (p.kind === 'inbox') return ''
    return p.sectionId ? data.sections[p.sectionId]?.name ?? '' : 'Мои страницы'
  }

  function recLine(r: Rec): string {
    const place = data.placeOf(r).title
    const due = r.due ? `${!r.done && isOverdue(r.due, today.value) ? 'было ' : ''}${formatDue(r.due, today.value)}` : ''
    return [place, due].filter(Boolean).join(' · ')
  }

  return { pageLine, recLine }
}
