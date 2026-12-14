// Swipe a row left to show «Переместить» and «Удалить». Horizontal drags only; vertical scroll and right-edge back win.
import { onBeforeUnmount, ref, watch, type Ref } from 'vue'

const open = ref<symbol | null>(null)

export function hasOpenSwipe() {
  return open.value !== null
}

export function useSwipe(el: Ref<HTMLElement | null>, width: number | Ref<number>, area: Ref<HTMLElement | null> = el) {
  const maxW = () => typeof width === 'number' ? width : width.value
  const id = Symbol('row')
  const offset = ref(0)
  const dragging = ref(false)
  let x0 = 0
  let y0 = 0
  let lastX = 0
  let lastT = 0
  let velocity = 0
  let base = 0
  let axis: 'x' | 'y' | null = null
  let activePointer: number | null = null
  let swallowNext = false

  const isOpen = () => open.value === id

  function onStart(e: PointerEvent) {
    swallowNext = false
    if (e.pointerType === 'mouse') return
    activePointer = e.pointerId
    x0 = e.clientX
    y0 = e.clientY
    lastX = e.clientX
    lastT = performance.now()
    velocity = 0
    base = isOpen() ? -maxW() : 0
    axis = null
    if (open.value && open.value !== id) open.value = null
  }

  function onMove(e: PointerEvent) {
    if (activePointer !== e.pointerId || e.pointerType === 'mouse' || (e.buttons === 0 && e.pointerType !== 'touch')) return
    const dx = e.clientX - x0
    const dy = e.clientY - y0
    if (!axis) {
      if (Math.abs(dx) < 8 && Math.abs(dy) < 8) return
      // Never hijack rightward swipes on a closed row (keeps OS edge-back gestures clean)
      if (base === 0 && dx > 0) {
        axis = 'y'
        return
      }
      axis = Math.abs(dx) > Math.abs(dy) ? 'x' : 'y'
      if (axis === 'x') {
        dragging.value = true
        try {
          el.value?.setPointerCapture(e.pointerId)
        } catch { /* ignore detached pointer */ }
      }
    }
    if (axis !== 'x') return
    const now = performance.now()
    const dt = now - lastT
    if (dt > 0) {
      velocity = (e.clientX - lastX) / dt
      lastX = e.clientX
      lastT = now
    }
    offset.value = Math.min(0, Math.max(-maxW() - 24, base + dx))
  }

  function onEnd(e?: PointerEvent) {
    if (axis === 'x') {
      const w = maxW()
      const dx = e ? e.clientX - x0 : offset.value - base
      const flickOpen = dx < -24 && velocity < -0.45
      const flickClose = dx > 24 && velocity > 0.45
      const shouldOpen = flickClose ? false : (offset.value < -w / 2 || flickOpen)
      offset.value = shouldOpen ? -w : 0
      open.value = shouldOpen ? id : (isOpen() ? null : open.value)
      if (!shouldOpen) swallowNext = true
    } else if ((!e || activePointer === e.pointerId) && isOpen()) {
      close()
      swallowNext = true
    }
    activePointer = null
    dragging.value = false
    axis = null
    velocity = 0
  }

  function cancel() {
    activePointer = null
    dragging.value = false
    axis = null
    velocity = 0
    if (offset.value !== 0) close()
  }

  function close() {
    offset.value = 0
    if (isOpen()) open.value = null
  }

  /** A tap right after a drag or a tap that closed the open actions must not open the record */
  function swallowClick(e: MouseEvent) {
    if (offset.value !== 0 || swallowNext) {
      swallowNext = false
      e.preventDefault()
      e.stopPropagation()
      close()
    }
  }

  // Opening another row closes this one
  watch(open, (v) => {
    if (v !== id && !dragging.value) offset.value = 0
  })

  // A tap anywhere outside the row and its actions (a «⋯», the composer) closes it, so no row stays open under a
  // sheet (v23, F18)
  function outside(e: PointerEvent) {
    if (!area.value?.contains(e.target as Node)) close()
  }
  watch(() => offset.value !== 0 && !dragging.value, (on) => {
    if (on) document.addEventListener('pointerdown', outside, true)
    else document.removeEventListener('pointerdown', outside, true)
  })
  onBeforeUnmount(() => {
    document.removeEventListener('pointerdown', outside, true)
    if (isOpen()) open.value = null
  })

  return { offset, dragging, onStart, onMove, onEnd, cancel, close, swallowClick, isOpen: () => open.value === id && offset.value !== 0, openId: open, id }
}
