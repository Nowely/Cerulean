// Pure mobile scroll-header state machine (browser-bar auto-hide on scroll down, quick reveal on scroll up).
// Kept DOM-free so every guard (top pin, min overflow, bottom bounce, keyboard resize, pin/freeze) is unit-tested.

export interface ScrollHeaderConfig {
  /** Always reveal when scrollTop is within this distance from the top */
  topPin: number
  /** Minimum scrollable overflow (scrollHeight - clientHeight) required before hiding is allowed */
  minOverflow: number
  /** Cumulative downward travel needed to hide */
  hideThreshold: number
  /** Cumulative upward travel needed to reveal */
  showThreshold: number
  /** Ignore upward bounce jitter while within this distance of the bottom edge */
  bottomGuard: number
  /** Scroll offset past which the header shows its scrolled hairline */
  scrolledAt: number
}

export const SCROLL_HEADER_DEFAULTS: ScrollHeaderConfig = {
  topPin: 48,
  minOverflow: 96,
  hideThreshold: 44,
  showThreshold: 16,
  bottomGuard: 24,
  scrolledAt: 4
}

export interface ScrollHeaderState {
  hidden: boolean
  scrolled: boolean
  lastTop: number
  lastClientHeight: number
  downAccum: number
  upAccum: number
}

export interface ScrollHeaderInput {
  scrollTop: number
  scrollHeight: number
  clientHeight: number
  pinned?: boolean
  frozen?: boolean
}

export function createScrollHeaderState(): ScrollHeaderState {
  return {
    hidden: false,
    scrolled: false,
    lastTop: 0,
    lastClientHeight: 0,
    downAccum: 0,
    upAccum: 0
  }
}

export function resetScrollHeader(
  scrollTop = 0,
  clientHeight = 0,
  cfg: ScrollHeaderConfig = SCROLL_HEADER_DEFAULTS
): ScrollHeaderState {
  const top = Math.max(0, scrollTop)
  return {
    hidden: false,
    scrolled: top > cfg.scrolledAt,
    lastTop: top,
    lastClientHeight: Math.max(0, clientHeight),
    downAccum: 0,
    upAccum: 0
  }
}

export function syncScrollHeaderBaseline(
  state: ScrollHeaderState,
  input: Pick<ScrollHeaderInput, 'scrollTop' | 'scrollHeight' | 'clientHeight'>,
  cfg: ScrollHeaderConfig = SCROLL_HEADER_DEFAULTS
): ScrollHeaderState {
  const maxScroll = Math.max(0, input.scrollHeight - input.clientHeight)
  const top = Math.max(0, Math.min(input.scrollTop, maxScroll))
  return {
    hidden: state.hidden,
    scrolled: top > cfg.scrolledAt,
    lastTop: top,
    lastClientHeight: Math.max(0, input.clientHeight),
    downAccum: 0,
    upAccum: 0
  }
}

export function stepScrollHeader(
  state: ScrollHeaderState,
  input: ScrollHeaderInput,
  cfg: ScrollHeaderConfig = SCROLL_HEADER_DEFAULTS
): ScrollHeaderState {
  const maxScroll = Math.max(0, input.scrollHeight - input.clientHeight)
  const top = Math.max(0, Math.min(input.scrollTop, maxScroll))
  const scrolled = top > cfg.scrolledAt
  const clientHeight = Math.max(0, input.clientHeight)

  // Pinned states (editing body, searching, multi-select, open menu) force the header visible
  if (input.pinned) {
    return {
      hidden: false,
      scrolled,
      lastTop: top,
      lastClientHeight: clientHeight,
      downAccum: 0,
      upAccum: 0
    }
  }

  // Frozen states (active touch drag-n-drop, Back/Forward scroll restore) hold visibility steady
  if (input.frozen) {
    return {
      hidden: state.hidden,
      scrolled,
      lastTop: top,
      lastClientHeight: clientHeight,
      downAccum: 0,
      upAccum: 0
    }
  }

  // Viewport height changes (mobile keyboard opening/closing) must not trigger false hide/show
  if (state.lastClientHeight > 0 && Math.abs(clientHeight - state.lastClientHeight) > 1) {
    const rescue = maxScroll < cfg.minOverflow || top <= cfg.topPin
    return {
      hidden: rescue ? false : state.hidden,
      scrolled,
      lastTop: top,
      lastClientHeight: clientHeight,
      downAccum: 0,
      upAccum: 0
    }
  }

  // Always reveal near the top or once content becomes too short to justify auto-hiding
  if (maxScroll < cfg.minOverflow || top <= cfg.topPin) {
    return {
      hidden: false,
      scrolled,
      lastTop: top,
      lastClientHeight: clientHeight,
      downAccum: 0,
      upAccum: 0
    }
  }

  const delta = top - state.lastTop
  if (delta === 0) {
    return {
      ...state,
      scrolled,
      lastTop: top,
      lastClientHeight: clientHeight
    }
  }

  if (delta > 0) {
    const downAccum = state.downAccum + delta
    const hide = state.hidden || downAccum >= cfg.hideThreshold
    return {
      hidden: hide,
      scrolled,
      lastTop: top,
      lastClientHeight: clientHeight,
      downAccum: hide ? 0 : downAccum,
      upAccum: 0
    }
  }

  // Upward travel: ignore elastic bottom bounce-back while within bottomGuard of maxScroll
  if (state.hidden && maxScroll - top <= cfg.bottomGuard) {
    return {
      hidden: true,
      scrolled,
      lastTop: top,
      lastClientHeight: clientHeight,
      downAccum: 0,
      upAccum: 0
    }
  }

  const upAccum = state.upAccum + (-delta)
  const reveal = !state.hidden || upAccum >= cfg.showThreshold
  return {
    hidden: !reveal,
    scrolled,
    lastTop: top,
    lastClientHeight: clientHeight,
    downAccum: 0,
    upAccum: reveal ? 0 : upAccum
  }
}
