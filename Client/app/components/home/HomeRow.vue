<script setup lang="ts">
// A page on Главная (main flow, items 17, 18). «Со сводкой»: a card, like a letter in Mail or a chat in Telegram: the
// glyph on a 36px plate, the name with how many are open right after it (Josh 28 Oct, 7), and under it what is in the
// page, cut where the line ends. An empty page is its name alone. No dot for what is new (Josh 28 Oct, 2): the tint after
// a send says where it went. «Компактный»: a plain 44px list, glyph and name.
// The row's right end belongs to the page «⋯» (hover and keyboard focus on desktop); on a phone a long press opens it.
// On a computer the open card and hovered card use different surfaces; a fresh record accents the glyph without a plate.
import { computed, defineAsyncComponent, onBeforeUnmount, ref, watch } from 'vue'
import { useRouter } from '#imports'
import { LazyUTooltip } from '#components'
import type { Page, Rec } from '~/domain/types'
import { useDataStore } from '~/stores/data'
import { useShareStore } from '~/stores/share'
import { useUiStore } from '~/stores/ui'
import { useToday } from '~/composables/useNow'
import { useScreen } from '~/composables/useScreen'
import { useSide } from '~/composables/useSide'
import { useLater } from '~/composables/useLater'
import { useOpenCard } from '~/composables/useRightPage'
import { cardLine, type CardLine } from '~/domain/summary'
import { firstCollects, onlyCollects } from '~/domain/collect'
import { Bare } from '../record/useRecordRowModel'
import DotsButton from '../common/DotsButton.vue'
import PageMenu from '../page/PageMenu.vue'
import HomeRowContent from './HomeRowContent.vue'

const SectionSheet = defineAsyncComponent(() => import('../page/SectionSheet.vue'))
const PageShareSheet = defineAsyncComponent(() => import('../page/PageShareSheet.vue'))
const HomeHoldMenu = defineAsyncComponent(() => import('./HomeHoldMenu.vue'))

const props = defineProps<{
  page?: Page
  rec?: Rec
  compact?: boolean
  system?: boolean
  activeCtx?: boolean
  draggable?: boolean
  dragShift?: number
  dragging?: boolean
}>()
const emit = defineEmits<{
  dragStart: [page: Page, x: number, y: number, height: number]
  dragMove: [x: number, y: number]
  dragEnd: []
  dragCancel: []
  target: [page: Page]
}>()
const data = useDataStore()
const share = useShareStore()
const ui = useUiStore()
const today = useToday()
const router = useRouter()
const { isDesktop } = useScreen()
const side = useSide()
const later = useLater()
const openCard = useOpenCard()
/** The page or favourite record open on the right is marked, and stays so under the pointer */
const selected = computed(() => side && openCard.value === (props.page?.id ?? props.rec?.id))
const isSharedPage = computed(() => Boolean(props.page && share.isShared(props.page.id)))
const canTarget = computed(() => !!props.page && props.page.kind !== 'today' && !onlyCollects(props.page) && !share.isReadonly(props.page.id))

const to = computed(() => props.page ? `/p/${props.page.id}` : `/r/${props.rec!.id}`)
const name = computed(() => props.page ? props.page.title || 'Без названия' : props.rec!.text)
const glyph = computed(() => props.page ? props.page.glyph : props.rec!.glyph ?? 'doc')
// Keep an untouched page's summary stable when another page gains or loses a row.
const records = computed(() => props.page ? data.recordsOf(props.page.id) : data.subitemsOf(props.rec!.id))
const card = computed<CardLine>(() => {
  if (props.page) {
    const needsAll = props.page.kind === 'today' || firstCollects(props.page)
    return cardLine(props.page, records.value, today.value, needsAll ? data.liveRecords : [], props.compact)
  }
  // A starred record: its open subitems, as a page's records
  const open = records.value.filter(r => !r.done)
  return {
    line: props.compact ? '' : open.slice(0, 10).map(r => r.text).join(', '),
    open: open.length || null,
    isNew: false,
    late: 0
  }
})
/** Сегодня keeps today's warn signal for overdue, in the number's place */
const late = computed(() => card.value.late ? { text: `${card.value.late} просрочено`, tone: 'warn' as const } : null)

// ---------- the fresh tint after a send from Главная's field: 4 s, then a 1 s fade ----------

const lit = ref(false)
const freshGlyph = ref(false)
let timers: ReturnType<typeof setTimeout>[] = []
function clear() {
  timers.forEach(clearTimeout)
  timers = []
}
watch(() => props.page ? ui.freshPages[props.page.id] : undefined, (at) => {
  clear()
  const gone = at ? Date.now() - at : Infinity
  lit.value = gone < 5000
  freshGlyph.value = gone < 4000
  if (lit.value) timers.push(setTimeout(() => lit.value = false, 5000 - gone))
  if (freshGlyph.value) timers.push(setTimeout(() => freshGlyph.value = false, 4000 - gone))
}, { immediate: true })
onBeforeUnmount(clear)
/** In the left column the glyph fades over the second after its fresh state (4 s + 1 s). */
const fading = computed(() => lit.value && !freshGlyph.value)

/** Only pages with an actual preview line need two-line card height; empty/single-line pages keep tight 38px rhythm */
const twoLine = computed(() => !props.system && !props.compact && Boolean(card.value.line))

const menuOpen = ref(false)
const holdOpen = ref(false)
const moving = ref(false)
const sectionSheetUsed = ref(false)
const sharing = ref(false)
const shareSheetUsed = ref(false)
const holdRect = ref<DOMRect | null>(null)
function moveSection() {
  holdOpen.value = false
  sectionSheetUsed.value = true
  moving.value = true
}
function shareFromHold() {
  holdOpen.value = false
  shareSheetUsed.value = true
  sharing.value = true
}
function targetFromHold() {
  holdOpen.value = false
  if (props.page && canTarget.value) emit('target', props.page)
}
let timer: ReturnType<typeof setTimeout> | undefined
let pressed = false
let start: { x: number, y: number, pointerId: number } | null = null
const offset = ref<{ x: number, y: number } | null>(null)
function unbindPointer() {
  window.removeEventListener('pointermove', move)
  window.removeEventListener('pointerup', up)
  window.removeEventListener('pointercancel', cancel)
}
function closeHold() {
  clearTimeout(timer)
  timer = undefined
  start = null
  pressed = false
  unbindPointer()
  if (offset.value) {
    emit('dragCancel')
    offset.value = null
  }
  holdOpen.value = false
}
function down(e: PointerEvent) {
  clearTimeout(timer)
  timer = undefined
  pressed = false
  if (isDesktop.value || !props.page || e.pointerType === 'mouse' || start) return
  start = { x: e.clientX, y: e.clientY, pointerId: e.pointerId }
  const row = (e.currentTarget as HTMLElement).parentElement
  window.addEventListener('pointermove', move)
  window.addEventListener('pointerup', up)
  window.addEventListener('pointercancel', cancel)
  timer = setTimeout(() => {
    timer = undefined
    if (!row || !start) return
    pressed = true
    holdRect.value = row.getBoundingClientRect()
    holdOpen.value = true
    navigator.vibrate?.(10)
  }, 400)
}
function move(e: PointerEvent) {
  if (!start || e.pointerId !== start.pointerId) return
  const dx = e.clientX - start.x
  const dy = e.clientY - start.y
  const distance = Math.hypot(dx, dy)
  if (!pressed && distance > 8) {
    clearTimeout(timer)
    timer = undefined
    start = null
    unbindPointer()
    return
  }
  if (!pressed || !props.draggable || props.page?.kind !== 'page' || (distance <= 6 && !offset.value)) return
  if (!offset.value) emit('dragStart', props.page, e.clientX, e.clientY, holdRect.value?.height ?? 0)
  offset.value = { x: dx, y: dy }
  emit('dragMove', e.clientX, e.clientY)
}
function up(e: PointerEvent) {
  if (start && e.pointerId !== start.pointerId) return
  clearTimeout(timer)
  timer = undefined
  start = null
  unbindPointer()
  if (offset.value) {
    emit('dragEnd')
    offset.value = null
    holdOpen.value = false
    pressed = false
  }
}
function cancel(e: PointerEvent) {
  if (start && e.pointerId !== start.pointerId) return
  clearTimeout(timer)
  timer = undefined
  start = null
  unbindPointer()
  if (offset.value) {
    emit('dragCancel')
    offset.value = null
    holdOpen.value = false
    pressed = false
  }
}
function click(e: MouseEvent) {
  e.preventDefault()
  if (pressed) {
    pressed = false
    return
  }
  void router.push(to.value)
}
onBeforeUnmount(() => {
  clearTimeout(timer)
  timer = undefined
  start = null
  unbindPointer()
  if (offset.value) {
    emit('dragCancel')
    offset.value = null
    holdOpen.value = false
  }
})
</script>

<template>
  <!-- Calm Notion-like list item: clean at rest, hover-revealed actions on desktop, long-press menu on touch -->
  <div
    role="listitem"
    class="group/row relative flex items-center rounded-card transition-colors motion-safe:transition-[transform,background-color] motion-safe:duration-180"
    :class="[
      !side
        ? menuOpen ? 'bg-hover' : 'hover:bg-hover has-focus-visible:bg-hover'
        : selected
          ? 'bg-side-sel'
          : menuOpen ? 'bg-side-hover' : 'hover:bg-side-hover has-focus-visible:bg-side-hover',
      { 'fresh-tint': lit && !side, 'opacity-0': dragging }
    ]"
    :data-fresh="lit || undefined"
    :data-home-page="page?.id"
    :data-active-context="activeCtx || undefined"
    :style="dragShift ? { transform: `translateY(${dragShift}px)` } : undefined"
    :aria-current="selected ? 'page' : undefined"
  >
    <a
      :href="to"
      class="flex min-w-0 flex-1 select-none items-center gap-2.5 rounded-card px-2.5 text-left [-webkit-touch-callout:none] active:bg-pressed"
      :class="compact ? 'min-h-9 py-1' : twoLine ? 'min-h-12 py-1.5' : 'min-h-9.5 py-1.5'"
      @click="click"
      @pointerdown="down"
      @contextmenu="page && !isDesktop && $event.preventDefault()"
    >
      <HomeRowContent
        :page="page"
        :glyph="glyph"
        :name="name"
        :card="card"
        :compact="compact"
        :system="system"
        :shared="isSharedPage"
        :late="late"
        :side="side"
        :fresh-glyph="freshGlyph"
        :fading="fading"
      />
    </a>
    <!-- Desktop hover/focus actions float over the trailing edge so hovering never reflows titles or counts -->
    <div
      v-if="page && isDesktop && (page.kind !== 'today' || canTarget)"
      class="absolute top-1/2 right-1 z-1 flex -translate-y-1/2 items-center gap-0.5 rounded-chip pl-1.5 transition-opacity duration-120"
      :class="[
        selected ? 'bg-side-sel' : 'bg-side-hover',
        menuOpen ? 'pointer-events-auto opacity-100' : 'pointer-events-none opacity-0 group-hover/row:pointer-events-auto group-hover/row:opacity-100 group-has-focus-visible/row:pointer-events-auto group-has-focus-visible/row:opacity-100'
      ]"
    >
      <PageMenu
        v-if="page.kind !== 'today'"
        v-model:open="menuOpen"
        :page="page"
        home
      >
        <DotsButton
          label="Действия со страницей"
          class="hover:bg-pressed"
        />
      </PageMenu>
      <component
        :is="later.ready.value ? LazyUTooltip : Bare"
        v-if="canTarget"
        :text="`Записать в «${name}»`"
      >
        <button
          type="button"
          class="flex size-7.5 shrink-0 cursor-pointer items-center justify-center rounded-item transition-colors active:bg-pressed"
          :class="activeCtx
            ? 'bg-accent-soft text-accent-ink'
            : 'text-dimmed hover:bg-pressed hover:text-highlighted'"
          :aria-label="`Записать в «${name}»`"
          :aria-pressed="activeCtx || undefined"
          data-target-context
          @pointerdown.prevent
          @mousedown.prevent
          @click.stop="emit('target', page)"
        >
          <UIcon
            name="i-lucide-pen-line"
            class="size-4"
          />
        </button>
      </component>
    </div>
    <HomeHoldMenu
      v-if="page && holdOpen && holdRect"
      :page="page"
      :rect="holdRect"
      :to="to"
      :compact="compact"
      :two-line="twoLine"
      :can-target="canTarget"
      :offset="offset"
      @close="closeHold"
      @move="moveSection"
      @share="shareFromHold"
      @target="targetFromHold"
    >
      <HomeRowContent
        :page="page"
        :glyph="glyph"
        :name="name"
        :card="card"
        :compact="compact"
        :system="system"
        :shared="isSharedPage"
        :late="late"
        :side="side"
        :fresh-glyph="freshGlyph"
        :fading="fading"
      />
    </HomeHoldMenu>
    <SectionSheet
      v-if="page && sectionSheetUsed"
      v-model:open="moving"
      :page="page"
    />
    <PageShareSheet
      v-if="page && shareSheetUsed"
      v-model:open="sharing"
      :page="page"
    />
  </div>
</template>
