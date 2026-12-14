import { describe, expect, it } from 'vitest'
import {
  createScrollHeaderState,
  resetScrollHeader,
  stepScrollHeader,
  syncScrollHeaderBaseline
} from '~/composables/useScrollHeader'

const TALL = { scrollHeight: 1600, clientHeight: 600 } // maxScroll = 1000

describe('useScrollHeader state machine', () => {
  it('stays visible within topPin and on short screens below minOverflow', () => {
    let s = resetScrollHeader(0, 600)
    // Scroll down 48px: still inside topPin
    s = stepScrollHeader(s, { ...TALL, scrollTop: 48 })
    expect(s.hidden).toBe(false)
    expect(s.scrolled).toBe(true)

    // Short screen with only 80px overflow (< 96px minOverflow)
    let short = resetScrollHeader(0, 600)
    short = stepScrollHeader(short, { scrollTop: 80, scrollHeight: 680, clientHeight: 600 })
    expect(short.hidden).toBe(false)
  })

  it('hides after crossing downward hideThreshold past topPin and reveals quickly on upward travel', () => {
    let s = resetScrollHeader(0, 600)
    // Enter scrollable region past topPin
    s = stepScrollHeader(s, { ...TALL, scrollTop: 40 })
    expect(s.hidden).toBe(false)

    // Down 30px (< 44px threshold) -> stays visible
    s = stepScrollHeader(s, { ...TALL, scrollTop: 70 })
    expect(s.hidden).toBe(false)

    // Down another 20px (total 50px >= 44px) -> hides
    s = stepScrollHeader(s, { ...TALL, scrollTop: 90 })
    expect(s.hidden).toBe(true)

    // Tiny upward jitter (10px < 16px) -> stays hidden
    s = stepScrollHeader(s, { ...TALL, scrollTop: 80 })
    expect(s.hidden).toBe(true)

    // Continue upward another 10px (total 20px >= 16px) -> reveals
    s = stepScrollHeader(s, { ...TALL, scrollTop: 70 })
    expect(s.hidden).toBe(false)
  })

  it('resets opposite accumulator on direction reversals', () => {
    let s = resetScrollHeader(100, 600)
    s = stepScrollHeader(s, { ...TALL, scrollTop: 130 }) // +30 down
    expect(s.hidden).toBe(false)
    s = stepScrollHeader(s, { ...TALL, scrollTop: 125 }) // -5 up resets downAccum
    expect(s.hidden).toBe(false)
    s = stepScrollHeader(s, { ...TALL, scrollTop: 155 }) // +30 down (< 44)
    expect(s.hidden).toBe(false)
    s = stepScrollHeader(s, { ...TALL, scrollTop: 170 }) // +45 down total -> hides
    expect(s.hidden).toBe(true)
  })

  it('clamps iOS negative top overscroll cleanly', () => {
    const initial = createScrollHeaderState()
    expect(initial.hidden).toBe(false)
    expect(initial.scrolled).toBe(false)

    let s = resetScrollHeader(0, 600)
    s = stepScrollHeader(s, { ...TALL, scrollTop: -35 })
    expect(s.hidden).toBe(false)
    expect(s.scrolled).toBe(false)
    expect(s.lastTop).toBe(0)
  })

  it('ignores elastic upward bounce within bottomGuard but reveals once scrolling past it', () => {
    let s = resetScrollHeader(500, 600)
    // Scroll down to bottom -> hidden
    s = stepScrollHeader(s, { ...TALL, scrollTop: 1000 })
    expect(s.hidden).toBe(true)

    // Elastic bounce up by 20px (still within 24px of maxScroll=1000) -> stays hidden
    s = stepScrollHeader(s, { ...TALL, scrollTop: 980 })
    expect(s.hidden).toBe(true)

    // Intentional upward scroll past bottomGuard (980 -> 950, delta -30 >= 16) -> reveals
    s = stepScrollHeader(s, { ...TALL, scrollTop: 950 })
    expect(s.hidden).toBe(false)
  })

  it('rescues hidden header when content shrinks below minOverflow or into topPin', () => {
    let s = resetScrollHeader(100, 600)
    s = stepScrollHeader(s, { ...TALL, scrollTop: 220 })
    expect(s.hidden).toBe(true)

    // Filtering/folding shrinks content so overflow is only 40px
    s = stepScrollHeader(s, { scrollTop: 40, scrollHeight: 640, clientHeight: 600 })
    expect(s.hidden).toBe(false)
  })

  it('ignores viewport clientHeight resizes (mobile keyboard open/close) without false toggles', () => {
    let s = resetScrollHeader(100, 600)
    s = stepScrollHeader(s, { ...TALL, scrollTop: 260 })
    expect(s.hidden).toBe(true)

    // Keyboard opens: clientHeight shrinks 600 -> 340 and browser shifts scrollTop up 30px
    s = stepScrollHeader(s, { scrollTop: 230, scrollHeight: 1600, clientHeight: 340 })
    expect(s.hidden).toBe(true)

    // Keyboard closes: clientHeight grows 340 -> 600
    s = stepScrollHeader(s, { scrollTop: 230, scrollHeight: 1600, clientHeight: 600 })
    expect(s.hidden).toBe(true)

    // Now visible header stays visible when keyboard shrinks viewport and shifts scrollTop down
    let visible = resetScrollHeader(100, 600)
    visible = stepScrollHeader(visible, { scrollTop: 180, scrollHeight: 1600, clientHeight: 340 })
    expect(visible.hidden).toBe(false)
  })

  it('respects pinned and frozen overrides and avoids jumps after baseline sync', () => {
    let s = resetScrollHeader(100, 600)
    s = stepScrollHeader(s, { ...TALL, scrollTop: 200 })
    expect(s.hidden).toBe(true)

    // Pinning (editing, search, multi-select, menu) reveals immediately and holds across scrolls
    s = stepScrollHeader(s, { ...TALL, scrollTop: 300, pinned: true })
    expect(s.hidden).toBe(false)

    // Freezing (drag-n-drop) preserves visibility across scroll changes
    s = stepScrollHeader(s, { ...TALL, scrollTop: 450, frozen: true })
    expect(s.hidden).toBe(false)

    // Resync baseline after unfreezing so small subsequent scroll doesn't count drag travel
    s = syncScrollHeaderBaseline(s, { ...TALL, scrollTop: 450 })
    s = stepScrollHeader(s, { ...TALL, scrollTop: 470 }) // +20 < 44
    expect(s.hidden).toBe(false)
  })
})
