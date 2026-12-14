// Provide/inject bridge between AppScreen and its header/children for mobile scroll-header coordination.
import { inject, onBeforeUnmount, watch, type ComputedRef, type InjectionKey, type Ref } from 'vue'

export interface ScreenHeaderContext {
  /** Whether the screen's header is currently auto-hidden on mobile */
  hidden: Readonly<Ref<boolean>>
  /** Whether the scroller has moved past the top hairline threshold */
  scrolled: Readonly<Ref<boolean>>
  /** Whether mobile overlay auto-hide layout is active on this screen */
  overlay: ComputedRef<boolean>
  /** Force the header visible while active (editing, searching, multi-select, open menu) */
  pin: (key: string, active: boolean) => void
  /** Pause hide/show transitions while active (touch drag-n-drop, scroll restore) */
  freeze: (key: string, active: boolean) => void
  /** Immediately reveal the header */
  reveal: () => void
  /** Smoothly scroll the screen back to top and reveal the header */
  scrollTop: () => void
}

export const SCREEN_HEADER_KEY: InjectionKey<ScreenHeaderContext> = Symbol('screen-header')

export function useScreenHeader(): ScreenHeaderContext | null {
  return inject(SCREEN_HEADER_KEY, null)
}

/** Pins the enclosing AppScreen header visible while `source` is truthy and releases on unmount */
export function usePinHeader(key: string, source: () => boolean) {
  const ctx = useScreenHeader()
  if (!ctx) return
  watch(source, active => ctx.pin(key, active), { immediate: true })
  onBeforeUnmount(() => ctx.pin(key, false))
}

/** Freezes enclosing AppScreen header hide/show transitions while `source` is truthy and releases on unmount */
export function useFreezeHeader(key: string, source: () => boolean) {
  const ctx = useScreenHeader()
  if (!ctx) return
  watch(source, active => ctx.freeze(key, active), { immediate: true })
  onBeforeUnmount(() => ctx.freeze(key, false))
}
