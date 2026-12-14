<script setup lang="ts">
// A screen: header, one scrolling area with soft fades (16px under the header, 20px above the composer), the dock.
// The notice slot is right above the dock's cards and composer, or the screen's foot when it has no dock.
// While a body on it has focus the edges are hard (v23, F6): no fade, the header and the bar's dock opaque.
// While the dock shows the guess line or the «@» row (v24, item 14) the list ends at a hard edge above it: the dock's top
// padding is open, so the list runs on under it to the guess line, and the dock's surface covers whatever that edge would cut.
// Preserves scroll position per history entry for Back/Forward navigation and resets to 0 on forward route switches.
import { computed, nextTick, onBeforeUnmount, provide, readonly, ref, useSlots, useTemplateRef, watch } from 'vue'
import { useRoute } from '#imports'
import { useScroll } from '@vueuse/core'
import NoticeSlot from './NoticeSlot.vue'
import { useBodyEditing } from '~/composables/useBodyEditing'
import { coverHeight, DOCK_LINE } from '~/composables/useDockEdge'
import { useScreen } from '~/composables/useScreen'
import { SCREEN_HEADER_KEY } from '~/composables/useScreenHeader'
import {
  createScrollHeaderState,
  resetScrollHeader,
  SCROLL_HEADER_DEFAULTS,
  stepScrollHeader,
  syncScrollHeaderBaseline
} from '~/composables/useScrollHeader'
import { useSide } from '~/composables/useSide'

// Shared per-history-position scroll memory for main screen scrollers (capped at 60 entries)
const scrollMemory = new Map<string, number>()
let popActive = false
let popTimer: ReturnType<typeof setTimeout> | undefined
let popBound = false

function bindPopstate() {
  if (popBound || typeof window === 'undefined') return
  popBound = true
  window.addEventListener('popstate', () => {
    popActive = true
    clearTimeout(popTimer)
    popTimer = setTimeout(() => {
      popActive = false
    }, 300)
  })
}

function historyKey(path: string): string {
  const pos = typeof window !== 'undefined' ? (window.history.state?.position ?? 0) : 0
  return `${pos}:${path}`
}

function saveScroll(key: string, top: number) {
  scrollMemory.delete(key)
  scrollMemory.set(key, top)
  if (scrollMemory.size > 60) {
    const oldest = scrollMemory.keys().next().value
    if (oldest !== undefined) scrollMemory.delete(oldest)
  }
}

/** The dock's column: Главная 720, Журнал 640, pages 680 */
const props = withDefaults(defineProps<{ wide?: boolean, chat?: boolean, home?: boolean }>(), { wide: false, chat: false, home: false })
const slots = useSlots()
const route = useRoute()
const scroller = useTemplateRef<HTMLElement>('scroller')
const headerBox = useTemplateRef<HTMLElement>('headerBox')
const { arrivedState, measure: measureEnds } = useScroll(scroller)
const side = useSide()
const { isDesktop } = useScreen()
bindPopstate()

// ---------- mobile auto-hiding overlay header (Approach 1B) ----------

const overlayHeader = computed(() => !side && !isDesktop.value && Boolean(slots.header) && !props.chat)
const headerHeight = ref(props.home ? 44 : 40)
const headerHidden = ref(false)
const headerScrolled = ref(false)
const pinKeys = new Set<string>()
const freezeKeys = new Set<string>()
const pinned = ref(false)
const frozen = ref(false)
let headerState = createScrollHeaderState()
let restoreFrame = 0

function syncHeaderState() {
  const el = scroller.value
  if (!overlayHeader.value || !el) {
    headerHidden.value = false
    headerScrolled.value = Boolean(el && el.scrollTop > SCROLL_HEADER_DEFAULTS.scrolledAt)
    return
  }
  headerState = stepScrollHeader(headerState, {
    scrollTop: el.scrollTop,
    scrollHeight: el.scrollHeight,
    clientHeight: el.clientHeight,
    pinned: pinned.value,
    frozen: frozen.value
  })
  headerHidden.value = headerState.hidden
  headerScrolled.value = headerState.scrolled
}

function revealHeader() {
  const el = scroller.value
  headerState = resetScrollHeader(el?.scrollTop ?? 0, el?.clientHeight ?? 0)
  headerHidden.value = false
  headerScrolled.value = headerState.scrolled
}

function pinHeader(key: string, active: boolean) {
  if (active) pinKeys.add(key)
  else pinKeys.delete(key)
  const next = pinKeys.size > 0
  if (pinned.value !== next) {
    pinned.value = next
    if (next) revealHeader()
    else syncHeaderState()
  }
}

function freezeHeader(key: string, active: boolean) {
  if (active) freezeKeys.add(key)
  else freezeKeys.delete(key)
  const next = freezeKeys.size > 0
  if (frozen.value !== next) {
    frozen.value = next
    if (!next) {
      const el = scroller.value
      if (el) {
        headerState = syncScrollHeaderBaseline(headerState, {
          scrollTop: el.scrollTop,
          scrollHeight: el.scrollHeight,
          clientHeight: el.clientHeight
        })
      }
      syncHeaderState()
    }
  }
}

function scrollToTop() {
  revealHeader()
  scroller.value?.scrollTo({ top: 0, behavior: 'smooth' })
}

function onHeaderFocusIn() {
  // Pointer-events are disabled while hidden, so focusin while hidden means keyboard/AT navigation
  if (overlayHeader.value && headerHidden.value) revealHeader()
}

watch([overlayHeader, headerBox], ([on, el], _prev, onCleanup) => {
  if (!on || !el) return
  const syncHeight = () => {
    const h = Math.round(el.getBoundingClientRect().height)
    if (h > 0) headerHeight.value = h
  }
  syncHeight()
  const ro = new ResizeObserver(syncHeight)
  ro.observe(el)
  onCleanup(() => ro.disconnect())
}, { immediate: true, flush: 'post' })

watch(overlayHeader, () => {
  revealHeader()
})

provide(SCREEN_HEADER_KEY, {
  hidden: readonly(headerHidden),
  scrolled: readonly(headerScrolled),
  overlay: overlayHeader,
  pin: pinHeader,
  freeze: freezeHeader,
  reveal: revealHeader,
  scrollTop: scrollToTop
})

const screenStyle = computed(() => overlayHeader.value
  ? {
      '--header-h': `${headerHeight.value}px`,
      '--sticky-top': headerHidden.value ? '0px' : `${headerHeight.value}px`
    }
  : undefined)

let atEnd = true
const endOf = (el: HTMLElement) => el.scrollTop + el.clientHeight >= el.scrollHeight - 2
let currentKey = historyKey(route.path)

watch([scroller, overlayHeader], ([el], _prev, onCleanup) => {
  if (!el) return
  atEnd = endOf(el)
  headerState = resetScrollHeader(el.scrollTop, el.clientHeight)
  headerHidden.value = false
  headerScrolled.value = headerState.scrolled
  const onScroll = () => {
    atEnd = endOf(el)
    if (!side && !props.chat) saveScroll(currentKey, el.scrollTop)
    syncHeaderState()
  }
  el.addEventListener('scroll', onScroll, { passive: true })
  const resized = new ResizeObserver(() => {
    if (props.chat && atEnd) el.scrollTop = el.scrollHeight
    measureEnds()
    syncHeaderState()
  })
  resized.observe(el)
  for (const child of el.children) resized.observe(child)
  onCleanup(() => {
    el.removeEventListener('scroll', onScroll)
    resized.disconnect()
  })
}, { immediate: true, flush: 'post' })

// Restore scroll position on Back/Forward and reset to top on forward navigation
watch(() => route.path, (nextPath, prevPath) => {
  if (side || props.chat) return
  const el = scroller.value
  if (prevPath !== undefined && el) saveScroll(currentKey, el.scrollTop)
  const key = historyKey(nextPath)
  currentKey = key
  const saved = popActive ? scrollMemory.get(key) : undefined
  if (popActive) popActive = false
  cancelAnimationFrame(restoreFrame)
  restoreFrame = 0
  if (saved !== undefined) freezeHeader('scroll-restore', true)
  else revealHeader()
  void nextTick(() => {
    const box = scroller.value
    if (!box) {
      freezeHeader('scroll-restore', false)
      return
    }
    if (saved !== undefined) {
      box.scrollTop = saved
      restoreFrame = requestAnimationFrame(() => {
        restoreFrame = 0
        if (scroller.value) scroller.value.scrollTop = saved
        freezeHeader('scroll-restore', false)
        revealHeader()
      })
    } else if (prevPath !== undefined) {
      box.scrollTop = 0
      revealHeader()
    }
  })
}, { immediate: true })

const body = useBodyEditing()
const hard = computed(() => body.on('main'))
watch(hard, active => pinHeader('body-edit', active), { immediate: true })
const fadeTop = computed(() => !arrivedState.top && !hard.value && (!overlayHeader.value || headerHidden.value))
const column = computed(() => props.wide ? 'lg:max-w-180' : props.chat ? 'lg:max-w-160' : 'lg:max-w-170')

// ---------- the dock's hard edge (v24, item 14) ----------

const dockLine = ref(false)
provide(DOCK_LINE, dockLine)
/** On a computer the notice shows above Главная's field only; the open page on the right has no slot of its own */
const notices = computed(() => side || !isDesktop.value)
/** The dock's surface reaches up: over the guess line's edge, or over the editing bar's on a phone */
const covering = computed(() => dockLine.value || (hard.value && !isDesktop.value))
const fadeBottom = computed(() => !arrivedState.bottom && !hard.value && !dockLine.value)
/** How far the dock's surface reaches up over the list */
const cover = ref(0)
let frame = 0
function measure() {
  cancelAnimationFrame(frame)
  frame = requestAnimationFrame(() => {
    const el = scroller.value
    cover.value = el && covering.value ? coverHeight(el) : 0
  })
}
watch([covering, scroller], ([on, el], _prev, onCleanup) => {
  if (!on || !el) {
    cover.value = 0
    return
  }
  el.addEventListener('scroll', measure, { passive: true })
  // The body grows and shrinks as it is typed in, the scroll area with the keys
  const sized = new ResizeObserver(measure)
  sized.observe(el)
  for (const child of el.children) sized.observe(child)
  void nextTick(measure)
  onCleanup(() => {
    el.removeEventListener('scroll', measure)
    sized.disconnect()
  })
})
onBeforeUnmount(() => {
  if (!side && !props.chat && scroller.value) saveScroll(currentKey, scroller.value.scrollTop)
  cancelAnimationFrame(frame)
  cancelAnimationFrame(restoreFrame)
})

defineExpose({ scroller, pinHeader, freezeHeader, revealHeader, scrollToTop })
</script>

<template>
  <div
    class="relative flex h-full min-h-0 min-w-0 flex-1 flex-col overflow-hidden"
    :class="side ? 'bg-side' : 'bg-canvas'"
    :style="screenStyle"
  >
    <!-- Opaque cap over env(safe-area-inset-top) so scrolling content never peeks behind the notch/Dynamic Island -->
    <div
      v-if="overlayHeader"
      class="relative z-25 h-[env(safe-area-inset-top)] shrink-0"
      :class="side ? 'bg-side' : 'bg-canvas'"
      aria-hidden="true"
    />
    <div
      v-if="$slots.header"
      ref="headerBox"
      :class="overlayHeader
        ? [
          'absolute inset-x-0 top-[env(safe-area-inset-top)] z-15 transition-transform duration-200 ease-out',
          side ? 'bg-side' : 'bg-canvas',
          headerHidden ? '-translate-y-full pointer-events-none' : ''
        ]
        : 'shrink-0'"
      :data-header-hidden="overlayHeader && headerHidden ? '' : undefined"
      @focusin="onHeaderFocusIn"
    >
      <slot name="header" />
    </div>
    <div
      ref="scroller"
      class="scroll-fade relative z-0 min-h-0 flex-1 overflow-y-auto [scroll-padding-top:var(--sticky-top,0px)]"
      :data-fade-top="fadeTop || undefined"
      :data-fade-bottom="($slots.dock && fadeBottom) || undefined"
    >
      <div
        v-if="overlayHeader"
        class="shrink-0"
        :style="{ height: 'var(--header-h, 0px)' }"
        aria-hidden="true"
        data-header-spacer
      />
      <slot />
      <!-- Room under the last row while a body has focus, so the edges can settle on whole lines at the end too -->
      <div
        v-if="hard"
        class="h-10 lg:hidden"
        aria-hidden="true"
      />
    </div>
    <div
      v-if="$slots.dock"
      class="relative shrink-0 pt-1.5"
      :class="[
        side ? 'px-3 pb-3.5' : 'px-3.5 pb-[max(env(safe-area-inset-bottom),0.875rem)] max-lg:[[data-keyboard]_&]:pb-2 lg:px-8 lg:pb-5',
        dockLine ? 'z-3 -mt-1.5' : covering ? 'z-3' : ''
      ]"
    >
      <div
        v-if="covering && cover"
        class="pointer-events-none absolute inset-x-0"
        :class="[side ? 'bg-side' : 'bg-canvas', dockLine ? 'bottom-[calc(100%-6px)]' : 'bottom-full']"
        :style="{ height: `${cover}px` }"
        aria-hidden="true"
        data-dock-cover
      />
      <div
        class="mx-auto w-full"
        :class="side ? '' : column"
      >
        <NoticeSlot v-if="notices" />
        <div class="flex flex-col gap-2">
          <slot name="dock" />
        </div>
      </div>
    </div>
    <div
      v-else-if="notices"
      class="shrink-0 px-4 lg:px-8"
    >
      <NoticeSlot
        place="bare"
        class="mx-auto w-full"
        :class="column"
      />
    </div>
  </div>
</template>
