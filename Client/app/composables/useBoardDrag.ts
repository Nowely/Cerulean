// Pointer-driven Kanban drag-and-drop for BoardLayout (desktop 2D multi-column + mobile long-press reorder & stage pill drop).
// Supports dual-axis edge auto-scrolling, Escape cancellation before AppShell, and click suppression after drop.
import { nextTick, onBeforeUnmount, shallowRef } from 'vue'
import type { Id } from '~/domain/types'
import { swallowNextClick } from '~/utils/swallowClick'
import {
  hitTestBoardDesktop,
  hitTestBoardMobile,
  type BoardCardBox,
  type BoardColBox,
  type BoardDropTarget,
  type BoardPillBox
} from '~/domain/boardDrag'

export interface BoardDragState {
  id: Id
  fromColId: string
  x: number
  y: number
  width: number
  height: number
  offsetX: number
  offsetY: number
  target: BoardDropTarget | null
  mode: 'desktop' | 'mobile'
}

export interface BoardDragOptions {
  disabled: () => boolean
  isDesktop: () => boolean
  root: () => HTMLElement | null
  scroller: () => HTMLElement | null
  canDrop?: (recId: Id, fromColId: string, toColId: string) => boolean
  onDrop: (recId: Id, fromColId: string, toColId: string, index: number | null) => void
}

const DESKTOP_SLOP = 5
const MOBILE_SLOP = 8
const MOBILE_HOLD_MS = 280
const EDGE_X = 60
const EDGE_Y = 64

function sameTarget(a: BoardDropTarget | null, b: BoardDropTarget | null): boolean {
  if (a === b) return true
  if (!a || !b || a.kind !== b.kind || a.colId !== b.colId) return false
  return a.kind === 'pill' || (b.kind === 'column' && a.index === b.index)
}

export function useBoardDrag(opts: BoardDragOptions) {
  const active = shallowRef<BoardDragState | null>(null)
  const ghostPos = shallowRef<{ x: number, y: number } | null>(null)

  let pending: {
    id: Id
    fromColId: string
    cardEl: HTMLElement
    pointerId: number
    startX: number
    startY: number
    lastX: number
    lastY: number
    /** Layout geometry: multi-column board (>= 900px) vs single-column + sticky stage pills (< 900px) */
    mode: 'desktop' | 'mobile'
    /** Input modality: touch requires long-press hold; mouse/pen starts after drag slop */
    hold: boolean
    timer?: ReturnType<typeof setTimeout>
  } | null = null

  let curX = 0
  let curY = 0
  let raf = 0
  let remeasureRaf = 0
  let lastPillId: string | null = null
  let cachedCols: BoardColBox[] | null = null
  let cachedPills: BoardPillBox[] | null = null

  function measureCols(root: HTMLElement): BoardColBox[] {
    const out: BoardColBox[] = []
    root.querySelectorAll<HTMLElement>('[data-board-col]').forEach((colEl) => {
      const id = colEl.dataset.boardCol
      if (!id) return
      const rect = colEl.getBoundingClientRect()
      const cards: BoardCardBox[] = []
      colEl.querySelectorAll<HTMLElement>('[data-board-card]').forEach((cardEl) => {
        const cid = cardEl.dataset.boardCard
        if (!cid) return
        const cr = cardEl.getBoundingClientRect()
        cards.push({ id: cid, top: cr.top, bottom: cr.bottom })
      })
      out.push({ id, left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom, cards })
    })
    return out
  }

  function measurePills(root: HTMLElement): BoardPillBox[] {
    const out: BoardPillBox[] = []
    root.querySelectorAll<HTMLElement>('[data-board-pill]').forEach((pillEl) => {
      const id = pillEl.dataset.boardPill
      if (!id) return
      const rect = pillEl.getBoundingClientRect()
      out.push({ id, left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom })
    })
    return out
  }

  function refreshGeometry() {
    const root = opts.root()
    if (!root) return
    cachedCols = measureCols(root)
    cachedPills = active.value?.mode === 'mobile' ? measurePills(root) : null
  }

  function onResize() {
    if (!active.value) return
    updateHit(curX, curY, true)
  }

  function updateHit(x: number, y: number, remeasure = false) {
    const cur = active.value
    const root = opts.root()
    if (!cur || !root) return
    curX = x
    curY = y
    ghostPos.value = { x, y }
    if (remeasure || !cachedCols) cachedCols = measureCols(root)
    const cols = cachedCols
    let target: BoardDropTarget | null
    if (cur.mode === 'desktop') {
      target = hitTestBoardDesktop({ x, y }, cols, cur.id)
    } else {
      if (remeasure || !cachedPills) cachedPills = measurePills(root)
      const activeCol = cols[0] ?? null
      target = hitTestBoardMobile({ x, y }, cachedPills, activeCol, cur.id)
    }
    if (target && opts.canDrop && !opts.canDrop(cur.id, cur.fromColId, target.colId)) {
      target = null
    }
    if (cur.mode === 'mobile') {
      const pillId = target?.kind === 'pill' ? target.colId : null
      if (pillId && pillId !== lastPillId) navigator.vibrate?.(5)
      lastPillId = pillId
    }
    if (!sameTarget(cur.target, target)) {
      active.value = { ...cur, x, y, target }
    }
  }

  function tickScroll() {
    raf = 0
    const cur = active.value
    if (!cur) return
    let moved = false
    const horiz = opts.scroller()
    if (cur.mode === 'desktop' && horiz && horiz.scrollWidth > horiz.clientWidth) {
      const r = horiz.getBoundingClientRect()
      if (curX < r.left + EDGE_X) {
        const ratio = Math.min(1, (r.left + EDGE_X - curX) / EDGE_X)
        const prev = horiz.scrollLeft
        horiz.scrollLeft -= Math.ceil(14 * ratio)
        if (horiz.scrollLeft !== prev) moved = true
      } else if (curX > r.right - EDGE_X) {
        const ratio = Math.min(1, (curX - (r.right - EDGE_X)) / EDGE_X)
        const prev = horiz.scrollLeft
        horiz.scrollLeft += Math.ceil(14 * ratio)
        if (horiz.scrollLeft !== prev) moved = true
      }
    }
    const vert = opts.root()?.closest('.overflow-y-auto') as HTMLElement | null
    if (vert && vert.scrollHeight > vert.clientHeight) {
      const r = vert.getBoundingClientRect()
      if (curY < r.top + EDGE_Y) {
        const ratio = Math.min(1, (r.top + EDGE_Y - curY) / EDGE_Y)
        const prev = vert.scrollTop
        vert.scrollTop -= Math.ceil(12 * ratio)
        if (vert.scrollTop !== prev) moved = true
      } else if (curY > r.bottom - EDGE_Y) {
        const ratio = Math.min(1, (curY - (r.bottom - EDGE_Y)) / EDGE_Y)
        const prev = vert.scrollTop
        vert.scrollTop += Math.ceil(12 * ratio)
        if (vert.scrollTop !== prev) moved = true
      }
    }
    if (moved) updateHit(curX, curY, true)
    raf = requestAnimationFrame(tickScroll)
  }

  function lift() {
    if (!pending) return
    const p = pending
    clearTimeout(p.timer)
    p.timer = undefined
    const rect = p.cardEl.getBoundingClientRect()
    if (p.hold) {
      navigator.vibrate?.(10)
      ;(document.activeElement as HTMLElement | null)?.blur?.()
    }
    window.getSelection()?.removeAllRanges()
    lastPillId = null
    curX = p.lastX
    curY = p.lastY
    ghostPos.value = { x: p.lastX, y: p.lastY }
    active.value = {
      id: p.id,
      fromColId: p.fromColId,
      x: p.lastX,
      y: p.lastY,
      width: rect.width,
      height: rect.height,
      offsetX: Math.max(12, Math.min(rect.width - 12, p.startX - rect.left)),
      offsetY: Math.max(12, Math.min(rect.height - 12, p.startY - rect.top)),
      target: null,
      mode: p.mode
    }
    document.addEventListener('keydown', onKeyDown, true)
    window.addEventListener('resize', onResize)
    refreshGeometry()
    updateHit(p.lastX, p.lastY)
    // Remeasure after Vue flushes the sticky mobile stage strip onto the DOM
    if (p.mode === 'mobile') {
      void nextTick(() => {
        remeasureRaf = requestAnimationFrame(() => {
          remeasureRaf = 0
          if (active.value) updateHit(curX, curY, true)
        })
      })
    }
    raf = requestAnimationFrame(tickScroll)
  }

  function preventContext(e: Event) {
    e.preventDefault()
  }

  function onTouchMove(e: TouchEvent) {
    if (active.value && e.cancelable) e.preventDefault()
  }

  function onPointerMove(e: PointerEvent) {
    if (!pending || e.pointerId !== pending.pointerId) return
    pending.lastX = e.clientX
    pending.lastY = e.clientY
    if (!active.value) {
      const dist = Math.hypot(e.clientX - pending.startX, e.clientY - pending.startY)
      if (!pending.hold) {
        if (dist >= DESKTOP_SLOP) lift()
      } else if (dist > MOBILE_SLOP) {
        cancel()
      }
      return
    }
    e.preventDefault()
    updateHit(e.clientX, e.clientY)
  }

  function onPointerUp(e: PointerEvent) {
    if (!pending || e.pointerId !== pending.pointerId) return
    const cur = active.value
    cleanup()
    if (!cur) return
    swallowNextClick(240)
    const target = cur.target
    if (target) opts.onDrop(cur.id, cur.fromColId, target.colId, target.kind === 'pill' ? null : target.index)
  }

  function onPointerCancel(e: PointerEvent) {
    if (!pending || e.pointerId !== pending.pointerId) return
    const wasActive = Boolean(active.value)
    cleanup()
    if (wasActive) swallowNextClick(240)
  }

  function onKeyDown(e: KeyboardEvent) {
    if (e.key !== 'Escape' || !active.value) return
    e.preventDefault()
    e.stopPropagation()
    cancel()
  }

  function cleanup() {
    if (pending?.timer) clearTimeout(pending.timer)
    pending = null
    cachedCols = null
    cachedPills = null
    if (raf) {
      cancelAnimationFrame(raf)
      raf = 0
    }
    if (remeasureRaf) {
      cancelAnimationFrame(remeasureRaf)
      remeasureRaf = 0
    }
    lastPillId = null
    ghostPos.value = null
    active.value = null
    window.removeEventListener('pointermove', onPointerMove)
    window.removeEventListener('pointerup', onPointerUp)
    window.removeEventListener('pointercancel', onPointerCancel)
    window.removeEventListener('touchmove', onTouchMove)
    window.removeEventListener('resize', onResize)
    window.removeEventListener('contextmenu', preventContext, true)
    document.removeEventListener('keydown', onKeyDown, true)
  }

  function cancel() {
    cleanup()
  }

  function onCardPointerDown(e: PointerEvent, recId: Id, colId: string) {
    if (opts.disabled() || pending || active.value) return
    const isTouch = e.pointerType === 'touch'
    if (!isTouch && e.button !== 0) return
    const targetEl = e.target as Element | null
    if (targetEl?.closest('[data-board-no-drag], input, textarea, select, a')) return
    const cardEl = e.currentTarget as HTMLElement | null
    if (!cardEl) return

    const mode: 'desktop' | 'mobile' = opts.isDesktop() ? 'desktop' : 'mobile'
    const hold = isTouch
    pending = {
      id: recId,
      fromColId: colId,
      cardEl,
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      lastX: e.clientX,
      lastY: e.clientY,
      mode,
      hold
    }
    window.addEventListener('pointermove', onPointerMove, { passive: false })
    window.addEventListener('pointerup', onPointerUp)
    window.addEventListener('pointercancel', onPointerCancel)
    if (hold) {
      window.addEventListener('contextmenu', preventContext, true)
      window.addEventListener('touchmove', onTouchMove, { passive: false })
      pending.timer = setTimeout(lift, MOBILE_HOLD_MS)
    }
  }

  onBeforeUnmount(cleanup)

  return {
    active,
    ghostPos,
    onCardPointerDown,
    cancel
  }
}
