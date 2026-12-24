<script setup lang="ts">
// A record on its page. Mobile: swipe left for «Переместить» and «Удалить»; a long press lifts the row (the list
// carries it) and letting go without moving opens its «⋯» sheet. Desktop: the same actions appear on hover after
// the row's values, a right click opens all of them, and a ⋮⋮ handle in the left gutter drags the row.
// The row is one Tab stop, its text: ↑/↓ between rows, Space ticks, Enter opens, Delete deletes,
// Shift+F10 opens «⋯», Alt+↑/↓ moves the row. The right side shows properties, never when it was made (v22); the
// quantity sits right after the name (Josh 28 Oct, 7). In Входящие every open row ends with a move button that opens the
// places list at the row (Josh 28 Oct, 10). A ticked row leaves its list after a moment, fading (Josh 28 Oct, 12).
import { computed, nextTick, onBeforeUnmount, onMounted, ref, useTemplateRef, watch } from 'vue'
import { LazyUContextMenu, LazyUTooltip } from '#components'
import type { Id, Page, Rec, ViewDef } from '~/domain/types'
import { useDataStore } from '~/stores/data'
import { useShareStore } from '~/stores/share'
import { useScreen } from '~/composables/useScreen'
import { useSwipe } from '~/composables/useSwipe'
import { useRecordActions } from '~/composables/useRecordActions'
import { useLater } from '~/composables/useLater'
import { nb } from '~/domain/text'
import RecordMark from '../common/RecordMark.vue'
import { recordMarkKind } from '../common/recordMark'
import CheckBox from '../common/CheckBox.vue'
import StockStepper from './StockStepper.vue'
import DueButton from './DueButton.vue'
import InlinePropChip from './InlinePropChip.vue'
import QuantityChip from './QuantityChip.vue'
import CounterStart from './CounterStart.vue'
import RecordRowSwipeTray from './RecordRowSwipeTray.vue'
import RecordRowActions from './RecordRowActions.vue'
import { Bare, useRecordRowModel, type RecordRowMenu } from './useRecordRowModel'

const props = withDefaults(defineProps<{
  rec: Rec
  page: Page
  view?: ViewDef
  /** Preview keeps reading and ticking only: no swipe, no hover actions */
  readonly?: boolean
  selected?: boolean
  /** Offers «Выбрать» in the row menu to enter page multi-select */
  selectable?: boolean
  /** Page multi-select mode is active */
  selecting?: boolean
  /** Written while the page is open: the row comes into view when it appears */
  reveal?: boolean
  /** Under a calendar's selected day: the day goes without saying, so «Срок» shows only its time */
  day?: boolean
  /** Carried by a drag: the list draws the lift around the row, and the swipe and hover glyphs keep still */
  lifted?: boolean
  /** Desktop: the ⋮⋮ handle's bindings (`useDragSort().handle`) */
  grip?: (id: Id) => Record<string, unknown>
  /** Written from elsewhere since the page was last opened: the fresh tint as the page opens (main flow, item 10) */
  tint?: boolean
  /** A tick is taking the row out of its list: it fades in the moment's last 0.2 s */
  leaving?: boolean
  /** The list shows this record's children and can fold them. */
  treeFold?: boolean
  treeActions?: boolean
  nestUnder?: Rec
  purchase?: boolean
  inStockSection?: boolean
  dropTarget?: boolean
  /** Calendar undated rows: show 1-tap DueButton to schedule directly */
  showDuePicker?: boolean
  /** Collecting calendar rows: show host page badge under title */
  showOrigin?: boolean
}>(), { readonly: false, selected: false, selectable: false, selecting: false, reveal: false, day: false, lifted: false, grip: undefined, tint: false, leaving: false, showDuePicker: false, showOrigin: false })

const emit = defineEmits<{
  'open': []
  'shift': [by: -1 | 1]
  'nest': [parent: Rec]
  'outdent': []
  'stock-open': [id: Id, open: boolean]
  'due-open': [id: Id, open: boolean]
  'select': []
  'toggle-select': [shiftKey: boolean]
}>()

const data = useDataStore()
const share = useShareStore()
const { isDesktop } = useScreen()
const actions = useRecordActions()
const later = useLater()
const rowReadonly = computed(() => props.readonly || share.isReadonly(props.rec.pageId))

const box = useTemplateRef<HTMLElement>('box')
const el = useTemplateRef<HTMLElement>('el')
const text = useTemplateRef<HTMLElement>('text')
const counterStart = useTemplateRef<InstanceType<typeof CounterStart>>('counterStart')

const actionsWidth = computed(() => props.rec.parentId ? 122 : 202)
const swipe = useSwipe(el, actionsWidth, box)
watch(() => props.lifted, (v) => {
  if (v) swipe.cancel()
})
const swipeClosing = ref(false)
let swipeFadeTimer: ReturnType<typeof setTimeout> | undefined
watch(() => swipe.offset.value, (next, prev) => {
  clearTimeout(swipeFadeTimer)
  if (next === 0 && (prev ?? 0) !== 0) {
    swipeClosing.value = true
    swipeFadeTimer = setTimeout(() => {
      swipeClosing.value = false
    }, 200)
  } else if (next !== 0) {
    swipeClosing.value = false
  }
})
onBeforeUnmount(() => clearTimeout(swipeFadeTimer))

const EMPTY_MENU: never[] = []
// Until the menu code is in (useLater) the row, its hover buttons and «⋯» stand without their menus and
// tooltips; a phone never gets the right-click menu or the tooltips at all
const hovering = ref(false)
// Keep a menu mounted after its first open so closing animations, focus and pending actions can finish.
const menuOpen = ref<boolean>()
const contextOpen = ref(false)
const moveOpen = ref(false)
const menuActive = computed(() => hovering.value || contextOpen.value || menuOpen.value !== undefined)
const toolsReady = computed(() => menuActive.value && later.ready.value)
function openMenu() {
  menuOpen.value = true
  void later.load()
}
function onRowPointerDown(e: PointerEvent) {
  if (isDesktop.value && e.button === 2) hovering.value = true
  if (!rowReadonly.value && !props.selecting) swipe.onStart(e)
}

/** A delete from the keyboard or the menu: the focus goes on to the next row (the one above after the last), not to the page */
function remove() {
  const rows = [...document.querySelectorAll<HTMLElement>('[data-row-text]')]
  const at = rows.indexOf(text.value!)
  const next = rows[at + 1] ?? rows[at - 1]
  actions.remove([props.rec.id])
  // After the menu's own focus return, which runs as it goes
  if (at >= 0) void nextTick(() => setTimeout(() => next?.focus()))
}
/** The menu went (Esc, or an action that stays here): the focus is back on the row, not on its hidden «⋯» */
function backToRow(e: Event) {
  e.preventDefault()
  text.value?.focus()
}
function restoreStarterFocus() {
  void nextTick(() => counterStart.value?.focus())
}

const {
  subs, subsDone, subsFolded, fresh, moving, addDue, qtyProp, starting, startingKeyboard,
  emptyFields, startCounter, counterOpen, showQuantity, primaryStock, right, stock,
  configuredStocks, hasStock, inventory, showMark, showQtyChip, noteLine, step, toggle, menu, sheet
} = useRecordRowModel({
  get rec() { return props.rec },
  get page() { return props.page },
  get view() { return props.view },
  get readonly() { return rowReadonly.value },
  get selectable() { return props.selectable },
  get selecting() { return props.selecting },
  get day() { return props.day },
  get tint() { return props.tint },
  get treeActions() { return props.treeActions },
  get nestUnder() { return props.nestUnder },
  get purchase() { return props.purchase },
  get inStockSection() { return props.inStockSection },
  get showDuePicker() { return props.showDuePicker }
}, {
  isDesktop,
  onOpen: () => emit('open'),
  onSelect: () => emit('select'),
  onNest: parent => emit('nest', parent),
  onOutdent: () => emit('outdent'),
  onRemove: remove,
  onDueOpen: (id, open) => emit('due-open', id, open),
  onStockOpen: (id, open) => emit('stock-open', id, open)
})
// Evaluate desktop menus only while active; keep the last snapshot during close animations so idle rows stay unsubscribed.
const activeMenu = computed<RecordRowMenu>(prev => toolsReady.value ? menu.value : (prev ?? EMPTY_MENU))

// A row just written here comes into view, wherever its group puts it (B4: a long page sorted by Отдел)
onMounted(() => {
  if (props.reveal && fresh.value) el.value?.scrollIntoView({ block: 'nearest' })
})

watch(() => props.selecting, (on) => {
  if (on) {
    swipe.close()
    if (menuOpen.value) menuOpen.value = false
  }
})

function onSwipeMore() {
  swipe.close()
  openMenu()
}
function onSwipeMove() {
  swipe.close()
  actions.move([props.rec.id])
}
function onSwipeRemove() {
  swipe.close()
  actions.remove([props.rec.id])
}

defineExpose({ openMenu, holdItems: sheet })

/** ⋮⋮: two columns of three dots */
const GRIP = [[9, 6], [15, 6], [9, 12], [15, 12], [9, 18], [15, 18]] as const

// Keys on the row's text, its one Tab stop
function onKey(e: KeyboardEvent) {
  if (rowReadonly.value) return
  if (props.selecting) {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      const rows = [...document.querySelectorAll<HTMLElement>('[data-row-text]')]
      rows[rows.indexOf(e.currentTarget as HTMLElement) + (e.key === 'ArrowUp' ? -1 : 1)]?.focus()
    } else if (e.key === ' ' || e.key === 'Enter') {
      e.preventDefault()
      emit('toggle-select', e.shiftKey)
    }
    return
  }
  if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && e.altKey) {
    e.preventDefault()
    emit('shift', e.key === 'ArrowUp' ? -1 : 1)
  } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    e.preventDefault()
    const rows = [...document.querySelectorAll<HTMLElement>('[data-row-text]')]
    rows[rows.indexOf(e.currentTarget as HTMLElement) + (e.key === 'ArrowUp' ? -1 : 1)]?.focus()
  } else if (e.key === ' ') {
    e.preventDefault()
    if (showMark.value && recordMarkKind(props.rec, props.page) === 'check') toggle()
  } else if (e.key === 'Delete' || e.key === 'Backspace') {
    e.preventDefault()
    remove()
  } else if (e.key === 'ContextMenu' || (e.key === 'F10' && e.shiftKey)) {
    e.preventDefault()
    openMenu()
  }
}
</script>

<template>
  <!-- The move list rises over the rows and the add row below, even from a row that is still tinted (an isolated layer) -->
  <div
    ref="box"
    class="relative"
    :class="{ 'z-5': moveOpen, 'mf3-row-enter': reveal && fresh }"
  >
    <!-- Swipe actions slide over the right edge of the row without reflowing text or changing row height -->
    <RecordRowSwipeTray
      v-if="!rowReadonly && !isDesktop && !selecting && (swipe.offset.value !== 0 || swipeClosing)"
      :rec="rec"
      :actions-width="actionsWidth"
      :offset="swipe.offset.value"
      :dragging="swipe.dragging.value"
      @more="onSwipeMore"
      @move="onSwipeMove"
      @remove="onSwipeRemove"
    />

    <component
      :is="isDesktop && later.ready.value ? LazyUContextMenu : Bare"
      :items="isDesktop && later.ready.value ? activeMenu : EMPTY_MENU"
      :disabled="rowReadonly || selecting"
      @update:open="(v: boolean) => { contextOpen = v }"
    >
      <div
        ref="el"
        class="group/row relative mx-1 flex min-h-10.5 items-start rounded-chip pr-2.5 lg:mx-0 lg:min-h-10 lg:pr-1.5"
        :class="[
          dropTarget ? 'bg-accent-soft ring-2 ring-inset ring-accent' : selected ? 'bg-sel' : lifted ? '' : menuOpen ? 'bg-[var(--row-bg,var(--bg))] lg:bg-hover' : 'bg-[var(--row-bg,var(--bg))] lg:hover:bg-hover lg:focus-within:bg-hover',
          // A computer marks «new» with a bar at the left edge, as a filled row means «open» there (computer delta, item 13)
          { 'fresh-tint': fresh && !isDesktop, 'fresh-bar': fresh && isDesktop, 'animate-leave': leaving, 'swipe-fade': swipe.offset.value !== 0 || swipeClosing },
          // The browser keeps vertical scroll and leaves the sideways drag to the swipe (no pointercancel)
          rowReadonly || selecting ? '' : 'touch-pan-y'
        ]"
        :style="swipe.offset.value ? { '--swipe-cut': `${Math.min(actionsWidth, -swipe.offset.value)}px` } : undefined"
        @pointerenter="isDesktop && (hovering = true)"
        @pointerleave="hovering = false"
        @contextmenu.capture="isDesktop && (hovering = true)"
        @pointerdown.capture="onRowPointerDown"
        @pointermove="!rowReadonly && !selecting && !lifted && swipe.onMove($event)"
        @pointerup="swipe.onEnd($event)"
        @pointercancel="swipe.onEnd($event)"
        @click.capture="swipe.swallowClick"
      >
        <!-- Desktop: the ⋮⋮ handle in the gutter left of the row, on hover and keyboard focus, so the text never moves -->
        <component
          :is="toolsReady ? LazyUTooltip : Bare"
          v-if="grip && isDesktop && !rowReadonly && !selecting"
          text="Перетащить"
        >
          <span
            v-bind="grip(rec.id)"
            class="absolute top-1 -left-6.5 h-8 w-6 items-center justify-center rounded-item"
            :class="lifted ? 'flex text-toned' : 'hidden text-dimmed group-hover/row:flex group-focus-within/row:flex hover:bg-hover hover:text-highlighted'"
            aria-hidden="true"
          >
            <svg
              class="size-4"
              viewBox="0 0 24 24"
              fill="currentColor"
            >
              <circle
                v-for="(c, i) in GRIP"
                :key="i"
                :cx="c[0]"
                :cy="c[1]"
                r="1.5"
              />
            </svg>
          </span>
        </component>
        <!-- Multi-select checkbox replaces the leading mark (and stock gutter) while selecting -->
        <CheckBox
          v-if="selecting"
          :checked="selected"
          :label="`Выбрать «${rec.text}»`"
          hit="row"
          class="mt-0.25 lg:mt-0.5"
          @toggle="e => emit('toggle-select', e.shiftKey)"
        />
        <!-- Запасы (MobileStock): no tick, the text on the gutter and the norm under it -->
        <RecordMark
          v-else-if="showMark"
          :rec="rec"
          :page="page"
          :readonly="rowReadonly"
          :tabbable="false"
          class="mt-0.25 lg:mt-0.5 lg:size-9"
          @toggle="toggle"
        />
        <span
          v-else
          class="w-2.5 shrink-0 lg:w-2"
        />
        <!-- The name and its interactive inline values. Titles wrap naturally up to 3 lines -->
        <div class="group/fields flex min-w-0 flex-1 flex-wrap items-start gap-x-2">
          <button
            ref="text"
            type="button"
            data-row-text
            class="flex min-h-10 min-w-0 flex-1 cursor-pointer flex-col justify-center gap-0.5 rounded-item py-1.25 pr-1 pl-0.5 text-left group-has-[[data-counter-open]]/fields:basis-16 lg:min-h-10 lg:py-2"
            :class="hasStock ? 'basis-16' : 'basis-40'"
            @click="selecting ? emit('toggle-select', $event.shiftKey) : emit('open')"
            @keydown="onKey"
          >
            <span
              class="line-clamp-3 break-words text-record"
              :class="rec.done && !inventory ? 'text-dimmed line-through' : 'text-highlighted'"
            >{{ nb(rec.text) }}</span>
            <span
              v-if="showOrigin && page.title"
              class="truncate text-caption text-dimmed"
            >{{ page.title }}</span>
            <span
              v-if="noteLine"
              class="text-meta leading-4.25 break-words text-toned"
              :class="hasStock ? 'line-clamp-1 lg:line-clamp-2' : 'line-clamp-2'"
              data-row-note
            >{{ noteLine }}</span>
            <span
              v-if="stock && stock.norm !== null"
              class="text-13 text-toned"
            >норма {{ stock.norm }}</span>
          </button>

          <!-- Keep the stock slot and let the selected quantity wrap below the title on narrow rows. -->
          <QuantityChip
            v-if="hasStock && view?.layout === 'list' && showQuantity"
            class="max-w-full self-start wrap-anywhere"
            :page="page"
            :rec="rec"
            :prop="qtyProp"
            :readonly="rowReadonly || selecting"
            @open-change="(id, open) => counterOpen(qtyProp?.id ?? starting, id, open, 'stock')"
          />

          <!-- On a phone, 26px controls plus 18px between lines keep the 44px hit areas apart. -->
          <span
            v-if="subs.length || right.length || addDue"
            class="mt-2 flex max-w-full shrink-0 flex-wrap items-center gap-x-1.5 self-start pl-0.5 text-meta text-toned tabular-nums max-lg:min-h-6.5 max-lg:gap-y-4.5 lg:mt-1.75 lg:gap-y-1.5"
            :class="{ 'pointer-events-none': selecting }"
          >
            <button
              v-if="subs.length && treeFold && !selecting"
              type="button"
              class="hit-44 relative flex cursor-pointer items-center gap-1 rounded-item text-toned max-lg:min-h-6.5"
              :aria-label="`Подпункты ${rec.text}: ${subsDone} из ${subs.length}`"
              :aria-expanded="!subsFolded"
              @pointerdown.stop
              @click.stop="data.toggleFolded(`record:${rec.id}`)"
            >
              {{ subsDone }}/{{ subs.length }}
              <UIcon
                name="i-lucide-chevron-down"
                class="size-3.5 transition-transform duration-150"
                :class="{ '-rotate-90': subsFolded }"
              />
            </button>
            <span
              v-else-if="subs.length"
              :aria-label="`подпункты: ${subsDone} из ${subs.length}`"
            >{{ subsDone }}/{{ subs.length }}</span>
            <InlinePropChip
              v-for="r in right"
              :key="r.key"
              class="max-w-full wrap-anywhere max-lg:min-h-6.5"
              :page="page"
              :rec="rec"
              :prop="r.prop"
              :due="r.due"
              :day="day"
              :readonly="rowReadonly || selecting"
              :start-empty="starting === r.key"
              :auto-focus="starting === r.key && startingKeyboard"
              @open-change="(id, open) => counterOpen(r.key, id, open, 'inline')"
              @escape-close="restoreStarterFocus"
            />
            <DueButton
              v-if="addDue"
              :rec="rec"
              @open-change="open => emit('due-open', rec.id, open)"
            />
          </span>
        </div>

        <CounterStart
          v-if="!starting && emptyFields.length"
          ref="counterStart"
          class="mt-2 ml-1.5 self-start lg:mt-1.75"
          :fields="emptyFields"
          :title="rec.text"
          @choose="startCounter"
        />

        <QuantityChip
          v-if="showQtyChip"
          class="ml-1.5 self-start"
          :class="{ 'pointer-events-none': selecting }"
          :page="page"
          :rec="rec"
          :prop="qtyProp"
          :stock="primaryStock"
          :start-empty="!!qtyProp && starting === qtyProp.id"
          :auto-focus="!!qtyProp && starting === qtyProp.id && startingKeyboard"
          :readonly="rowReadonly || selecting"
          @open-change="(id, open) => counterOpen(qtyProp?.id ?? starting, id, open, 'stock')"
          @escape-close="restoreStarterFocus"
        />

        <StockStepper
          v-for="config in configuredStocks"
          :key="config.amountProp"
          class="mt-2 ml-1.5 self-start lg:mt-1.75"
          :page="page"
          :rec="rec"
          :stock="config"
          :start-empty="starting === config.amountProp"
          :auto-focus="starting === config.amountProp && startingKeyboard"
          :readonly="rowReadonly || selecting || (leaving && purchase && view?.stock?.mode === 'buy')"
          @open-change="(id, open) => counterOpen(config.amountProp, id, open, 'stock')"
          @escape-close="restoreStarterFocus"
        />

        <!-- Older pages without an explicit stock configuration keep their existing stepper. -->
        <span
          v-if="stock"
          class="mt-1.25 ml-1 flex shrink-0 items-center gap-1.5 lg:mt-1"
          :class="{ 'pointer-events-none opacity-65': selecting || rowReadonly }"
        >
          <button
            type="button"
            class="hit-44 relative flex size-8 cursor-pointer items-center justify-center rounded-tile-md border border-line bg-default text-highlighted active:bg-pressed"
            :aria-label="`Меньше: ${rec.text}`"
            :disabled="selecting || rowReadonly"
            @click="step(-1)"
          >
            <UIcon
              name="i-lucide-minus"
              class="size-4"
            />
          </button>
          <span
            class="w-7 text-center text-body text-highlighted"
            aria-live="polite"
          >{{ stock.value }}</span>
          <button
            type="button"
            class="hit-44 relative flex size-8 cursor-pointer items-center justify-center rounded-tile-md border border-line bg-default text-highlighted active:bg-pressed"
            :aria-label="`Больше: ${rec.text}`"
            :disabled="selecting || rowReadonly"
            @click="step(1)"
          >
            <UIcon
              name="i-lucide-plus"
              class="size-4"
            />
          </button>
        </span>

        <RecordRowActions
          v-model:menu-open="menuOpen"
          v-model:move-open="moveOpen"
          :rec="rec"
          :moving="moving"
          :readonly="rowReadonly"
          :selecting="selecting"
          :lifted="lifted"
          :is-desktop="isDesktop"
          :tools-ready="toolsReady"
          :menu="activeMenu"
          :sheet="menuOpen !== undefined ? sheet : EMPTY_MENU"
          :swipe-dragging="swipe.dragging.value"
          :on-close-auto-focus="backToRow"
          @open-menu="openMenu"
        />
      </div>
    </component>
  </div>
</template>
