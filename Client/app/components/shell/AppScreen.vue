<script setup lang="ts">
// A screen: header, one scrolling area with soft fades (16px under the header, 20px above the composer), the dock.
// The notice slot is right above the dock's cards and composer, or the screen's foot when it has no dock.
// While a body on it has focus the edges are hard (v23, F6): no fade, the header and the bar's dock opaque.
// While the dock shows the guess line or the «@» row (v24, item 14) the list ends at a hard edge above it: the dock's top
// padding is open, so the list runs on under it to the guess line, and the dock's surface covers whatever that edge would cut.
// Preserves scroll position per history entry for Back/Forward navigation and resets to 0 on forward route switches.
import { computed, nextTick, onBeforeUnmount, provide, ref, useTemplateRef, watch } from 'vue'
import { useRoute } from '#imports'
import { useScroll } from '@vueuse/core'
import NoticeSlot from './NoticeSlot.vue'
import { useBodyEditing } from '~/composables/useBodyEditing'
import { coverHeight, DOCK_LINE } from '~/composables/useDockEdge'
import { useScreen } from '~/composables/useScreen'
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
const route = useRoute()
const scroller = useTemplateRef<HTMLElement>('scroller')
const { arrivedState, measure: measureEnds } = useScroll(scroller)
const side = useSide()
bindPopstate()

let atEnd = true
const endOf = (el: HTMLElement) => el.scrollTop + el.clientHeight >= el.scrollHeight - 2
let currentKey = historyKey(route.path)

watch(scroller, (el, _prev, onCleanup) => {
  if (!el) return
  atEnd = endOf(el)
  const onScroll = () => {
    atEnd = endOf(el)
    if (!side && !props.chat) saveScroll(currentKey, el.scrollTop)
  }
  el.addEventListener('scroll', onScroll, { passive: true })
  const resized = new ResizeObserver(() => {
    if (props.chat && atEnd) el.scrollTop = el.scrollHeight
    measureEnds()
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
  void nextTick(() => {
    const box = scroller.value
    if (!box) return
    if (saved !== undefined) {
      box.scrollTop = saved
      requestAnimationFrame(() => {
        if (scroller.value) scroller.value.scrollTop = saved
      })
    } else if (prevPath !== undefined) {
      box.scrollTop = 0
    }
  })
}, { immediate: true })

const body = useBodyEditing()
const hard = computed(() => body.on('main'))
const fadeTop = computed(() => !arrivedState.top && !hard.value)
const column = computed(() => props.wide ? 'lg:max-w-180' : props.chat ? 'lg:max-w-160' : 'lg:max-w-170')

// ---------- the dock's hard edge (v24, item 14) ----------

const dockLine = ref(false)
provide(DOCK_LINE, dockLine)
const { isDesktop } = useScreen()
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
})

defineExpose({ scroller })
</script>

<template>
  <div
    class="flex h-full min-h-0 min-w-0 flex-1 flex-col"
    :class="side ? 'bg-side' : 'bg-canvas'"
  >
    <slot name="header" />
    <div
      ref="scroller"
      class="scroll-fade min-h-0 flex-1 overflow-y-auto"
      :data-fade-top="fadeTop || undefined"
      :data-fade-bottom="($slots.dock && fadeBottom) || undefined"
    >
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
