// The on-screen keyboard: iOS overlays it instead of resizing the page, so the shell follows the visual viewport
import { onMounted, onBeforeUnmount } from 'vue'

export function useViewport() {
  let frame = 0
  const update = () => {
    cancelAnimationFrame(frame)
    frame = requestAnimationFrame(() => {
      const vv = window.visualViewport
      if (!vv) return
      document.documentElement.style.setProperty('--vvh', `${vv.height}px`)
      // The keys are up: a dock sits 8 above them, not above the home indicator they cover (v24, item 14)
      document.documentElement.toggleAttribute('data-keyboard', window.innerHeight - vv.height * vv.scale > 120)
      // iOS scrolls the whole document (or shifts visualViewport.offsetTop) to show the focused field; undo that
      if (window.scrollY || vv.offsetTop > 0) window.scrollTo(0, 0)
    })
  }
  onMounted(() => {
    window.visualViewport?.addEventListener('resize', update)
    window.visualViewport?.addEventListener('scroll', update)
    update()
  })
  onBeforeUnmount(() => {
    cancelAnimationFrame(frame)
    window.visualViewport?.removeEventListener('resize', update)
    window.visualViewport?.removeEventListener('scroll', update)
  })
}
