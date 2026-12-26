// Pure helpers for Board drag-and-drop and due-date column grouping.
// Zero DOM or Vue dependencies so hit-testing and due-bucket transitions are 100% unit-testable.
import type { Due, Id } from './types'
import { addDays, dayKey, dueWeekEnd } from './dates'

export type DueBucket = 'late' | 'today' | 'tomorrow' | 'week' | 'later' | 'none'

export interface DueColumnMeta {
  id: DueBucket
  name: string
  tone?: 'warn'
}

export const DUE_COLUMNS: DueColumnMeta[] = [
  { id: 'late', name: 'Просрочено', tone: 'warn' },
  { id: 'today', name: 'Сегодня' },
  { id: 'tomorrow', name: 'Завтра' },
  { id: 'week', name: 'На неделе' },
  { id: 'later', name: 'Позже' },
  { id: 'none', name: 'Без срока' }
]

/** Classifies a due date into the same buckets as `groupByDue` */
export function dueBucketOf(due: Due | null | undefined, now: number): DueBucket {
  const d = due?.date
  if (!d) return 'none'
  const today = dayKey(now)
  if (d < today) return 'late'
  if (d === today) return 'today'
  if (d === addDays(today, 1)) return 'tomorrow'
  if (d <= dueWeekEnd(today)) return 'week'
  return 'later'
}

/**
 * Target `Due` when moving or creating a record in a due-date board column.
 * Preserves existing time and repeat rules. Returns `undefined` for `'late'` (cannot drop into overdue),
 * and `null` for `'none'` (clears due date).
 */
export function dueForBoardColumn(bucket: DueBucket, existing: Due | null | undefined, now: number): Due | null | undefined {
  if (bucket === 'late') return undefined
  if (bucket === 'none') return null
  const today = dayKey(now)
  const date = bucket === 'today'
    ? today
    : bucket === 'tomorrow'
      ? addDays(today, 1)
      : bucket === 'week'
        ? addDays(today, 3)
        : addDays(today, 8)
  return {
    date,
    ...(existing?.time ? { time: existing.time } : {}),
    ...(existing?.repeat ? { repeat: existing.repeat } : {})
  }
}

export interface BoardCardBox {
  id: Id
  top: number
  bottom: number
}

export interface BoardColBox {
  id: string
  left: number
  right: number
  top: number
  bottom: number
  cards: BoardCardBox[]
}

export interface BoardPillBox {
  id: string
  left: number
  right: number
  top: number
  bottom: number
}

export interface BoardDropTarget {
  kind: 'column' | 'pill'
  colId: string
  index: number
}

function insertionIndex(y: number, cards: BoardCardBox[], draggedId: Id): number {
  const others = cards.filter(c => c.id !== draggedId)
  for (let i = 0; i < others.length; i++) {
    const c = others[i]!
    if (y < (c.top + c.bottom) / 2) return i
  }
  return others.length
}

/** Desktop multi-column hit test: matches horizontal column bounds (with 24px gap forgiveness) and card midpoint */
export function hitTestBoardDesktop(point: { x: number, y: number }, cols: BoardColBox[], draggedId: Id): BoardDropTarget | null {
  if (!cols.length) return null
  let col = cols.find(c => point.x >= c.left && point.x <= c.right)
  if (!col) {
    let bestDist = 28
    for (const c of cols) {
      const dist = point.x < c.left ? c.left - point.x : point.x > c.right ? point.x - c.right : 0
      if (dist < bestDist) {
        bestDist = dist
        col = c
      }
    }
  }
  if (!col) return null
  return {
    kind: 'column',
    colId: col.id,
    index: insertionIndex(point.y, col.cards, draggedId)
  }
}

/** Mobile single-column hit test: hovering another stage pill targets that stage; otherwise reorders in the active column */
export function hitTestBoardMobile(
  point: { x: number, y: number },
  pills: BoardPillBox[],
  activeCol: BoardColBox | null,
  draggedId: Id
): BoardDropTarget | null {
  const pad = 4
  const pill = pills.find(p =>
    point.x >= p.left - pad && point.x <= p.right + pad && point.y >= p.top - pad && point.y <= p.bottom + pad
  )
  if (pill && pill.id !== activeCol?.id) {
    return { kind: 'pill', colId: pill.id, index: 0 }
  }
  if (!activeCol) return null
  return {
    kind: 'column',
    colId: activeCol.id,
    index: insertionIndex(point.y, activeCol.cards, draggedId)
  }
}
