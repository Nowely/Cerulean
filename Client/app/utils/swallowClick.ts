// Suppresses the synthetic click emitted right after a pointer drag or long-press release,
// while automatically disarming on the user's next real pointerdown so rapid follow-up taps are never lost.
export function swallowNextClick(timeoutMs = 350) {
  const clear = () => {
    clearTimeout(timer)
    window.removeEventListener('click', stop, true)
    window.removeEventListener('pointerdown', clear, true)
  }
  const stop = (e: Event) => {
    e.preventDefault()
    e.stopPropagation()
    clear()
  }
  window.addEventListener('click', stop, true)
  window.addEventListener('pointerdown', clear, true)
  const timer = setTimeout(clear, timeoutMs)
}
