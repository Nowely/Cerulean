// Swipe a row left to show «Переместить» and «Удалить». Horizontal drags only; vertical scroll wins.
import { onBeforeUnmount, ref, watch, type Ref } from 'vue'

const open = ref<symbol | null>(null)

export function useSwipe(el: Ref<HTMLElement | null>, width: number, area: Ref<HTMLElement | null> = el) {
  const id = Symbol('row')
  const offset = ref(0)
  const dragging = ref(false)
  let x0 = 0
  let y0 = 0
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
    base = isOpen() ? -width : 0
    axis = null
    if (open.value && open.value !== id) open.value = null
  }

  function onMove(e: PointerEvent) {
    if (activePointer !== e.pointerId || e.pointerType === 'mouse' || (e.buttons === 0 && e.pointerType !== 'touch')) return
    const dx = e.clientX - x0
    const dy = e.clientY - y0
    if (!axis) {
      if (Math.abs(dx) < 8 && Math.abs(dy) < 8) return
      axis = Math.abs(dx) > Math.abs(dy) ? 'x' : 'y'
      if (axis === 'x') {
        dragging.value = true
        el.value?.setPointerCapture(e.pointerId)
      }
    }
    if (axis !== 'x') return
    offset.value = Math.min(0, Math.max(-width - 24, base + dx))
  }

  function onEnd(e?: PointerEvent) {
    if (axis === 'x') {
      const shouldOpen = offset.value < -width / 2
      offset.value = shouldOpen ? -width : 0
      open.value = shouldOpen ? id : (isOpen() ? null : open.value)
      if (!shouldOpen) swallowNext = true
    } else if ((!e || activePointer === e.pointerId) && isOpen()) {
      close()
      swallowNext = true
    }
    activePointer = null
    dragging.value = false
    axis = null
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

  return { offset, dragging, onStart, onMove, onEnd, close, swallowClick, isOpen: () => open.value === id && offset.value !== 0, openId: open, id }
}
