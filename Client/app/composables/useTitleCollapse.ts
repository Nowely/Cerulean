// The large title collapses (v23, B2, M6): once a page's title block (title, summary, tabs) or a record's title has
// scrolled under the header, the header names it. `mark` finds the element in the scroller whose `edge` ends the
// block: a page's rows start where its tabs end, a record's title row ends where its properties start.
// Desktop headers stay fixed-height, so toggling collapsed never mutates scrollTop.
import { nextTick, ref, watch, type Ref } from 'vue'
import { useEventListener } from '@vueuse/core'

export function useTitleCollapse(scroller: Ref<HTMLElement | null | undefined>, mark: string, edge: 'top' | 'bottom', key: () => unknown) {
  const collapsed = ref(false)

  function check() {
    const box = scroller.value
    const el = box?.querySelector(mark)
    if (!box || !el) {
      collapsed.value = false
      return
    }
    const r = el.getBoundingClientRect()
    // Hidden markers (e.g. lg:hidden on desktop) report an empty box and must not trigger collapse
    if (r.width === 0 && r.height === 0) {
      collapsed.value = false
      return
    }
    const inset = Number.parseFloat(getComputedStyle(box).getPropertyValue('--header-h')) || 0
    collapsed.value = (edge === 'top' ? r.top : r.bottom) <= box.getBoundingClientRect().top + inset + 0.5
  }

  useEventListener(scroller, 'scroll', check, { passive: true })
  useEventListener(typeof window === 'undefined' ? undefined : window, 'resize', check, { passive: true })
  // Another page in the same screen, or the screen mounted: the title is back on top
  watch([scroller, key], async () => {
    collapsed.value = false
    await nextTick()
    check()
  }, { immediate: true })

  return { collapsed, check }
}
