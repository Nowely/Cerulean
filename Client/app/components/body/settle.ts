// Single source of truth for body text line metrics and clean mobile scroll settling (v23, F6):
// shared by BodyEditor, PageNote fold detection, and settleEdges so `<pre>` padding never creates phantom lines
// and the line height always comes from CSS (`--body-lh` / computed `lineHeight`).

interface Unit {
  top: number
  bottom: number
}

const BODY_BLOCKS = 'p, h2, hr, pre, .body-toggle-summary'

/** Effective CSS line-height of a body element, falling back to mobile's 22px baseline */
export function bodyLineHeight(el: Element | null | undefined): number {
  if (!el) return 22
  return parseFloat(getComputedStyle(el).lineHeight) || 22
}

/** Content height of a body block excluding vertical padding (critical for padded `<pre>` code blocks) */
function blockContentBox(el: Element): { top: number, height: number, lh: number } {
  const r = el.getBoundingClientRect()
  const cs = getComputedStyle(el)
  const lh = parseFloat(cs.lineHeight) || 22
  if (el.tagName === 'PRE') {
    const padTop = parseFloat(cs.paddingTop) || 0
    const padBottom = parseFloat(cs.paddingBottom) || 0
    return { top: r.top + padTop, height: Math.max(0, r.height - padTop - padBottom), lh }
  }
  return { top: r.top, height: r.height, lh }
}

/** Total rendered line count across all blocks inside a `.body-text` container (used by PageNote fold) */
export function measureBodyLines(root: Element): number {
  let count = 0
  root.querySelectorAll(BODY_BLOCKS).forEach((el) => {
    const r = el.getBoundingClientRect()
    if (!r.height) return
    if (el.tagName === 'HR') {
      count += 1
      return
    }
    const { height, lh } = blockContentBox(el)
    count += Math.max(1, Math.round(height / lh))
  })
  return count
}

/** The line boxes of a body's blocks: a paragraph of three lines gives three units */
function lines(root: Element, out: Unit[]) {
  root.querySelectorAll(BODY_BLOCKS).forEach((el) => {
    const r = el.getBoundingClientRect()
    if (!r.height) return
    if (el.tagName === 'HR') {
      out.push({ top: r.top - 8, bottom: r.bottom + 8 })
      return
    }
    const { top, height, lh } = blockContentBox(el)
    const n = Math.max(1, Math.round(height / lh))
    for (let i = 0; i < n; i++) out.push({ top: top + i * lh, bottom: top + (i + 1) * lh })
  })
}

const ROWS = 'li, h1, h2, dt, dd, p, button, textarea, input, [role="status"], [role="img"], svg, [data-settle]'

export function settleEdges(scroller: HTMLElement, caret: { top: number, bottom: number } | null) {
  const box = scroller.getBoundingClientRect()
  const topInset = Number.parseFloat(getComputedStyle(scroller).getPropertyValue('--sticky-top')) || 0
  const topEdge = box.top + topInset
  const units: Unit[] = []
  scroller.querySelectorAll('.body-text').forEach(el => lines(el, units))
  scroller.querySelectorAll(ROWS).forEach((el) => {
    if (el.closest('.body-text')) return
    const r = el.getBoundingClientRect()
    if (r.height > 0 && r.height <= 120 && r.bottom > topEdge - box.height && r.top < box.bottom + box.height) units.push({ top: r.top, bottom: r.bottom })
  })
  const cut = (d: number, edge: number) => units.filter(u => u.top - d < edge - 0.5 && u.bottom - d > edge + 0.5).length
  // A cut under the header weighs most: the dock can cover its own edge, the header cannot
  const cost = (d: number) => 100 * cut(d, topEdge) + cut(d, box.bottom)
  // How far it may go: within the scroll, and the caret's line never leaves the view
  let lo = -scroller.scrollTop
  let hi = scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop
  if (caret) {
    lo = Math.max(lo, Math.ceil(caret.bottom - box.bottom))
    hi = Math.min(hi, Math.floor(caret.top - topEdge))
  }
  let best = 0
  let least = cost(0)
  // The nearest clean stop, further on first; with none, the stop that cuts the fewest, the header's edge first
  for (let k = 1; least && k <= Math.max(-lo, hi); k++) {
    for (const d of [k, -k]) {
      if (d < lo || d > hi) continue
      const c = cost(d)
      if (c < least) {
        best = d
        least = c
        if (!c) break
      }
    }
  }
  if (best) scroller.scrollTop += best
}
