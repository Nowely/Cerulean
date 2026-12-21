<script setup lang="ts">
// A record on its page. Mobile: swipe left for «Переместить» and «Удалить»; a long press lifts the row (the list
// carries it) and letting go without moving opens its «⋯» sheet. Desktop: the same actions appear on hover after
// the row's values, a right click opens all of them, and a ⋮⋮ handle in the left gutter drags the row.
// The row is one Tab stop, its text: ↑/↓ between rows, Space ticks, Enter opens, Delete deletes,
// Shift+F10 opens «⋯», Alt+↑/↓ moves the row. The right side shows properties, never when it was made (v22); the
// quantity sits right after the name (Josh 28 Oct, 7). In Входящие every open row ends with a move button that opens the
// places list at the row (Josh 28 Oct, 10). A ticked row leaves its list after a moment, fading (Josh 28 Oct, 12).
import { computed, nextTick, onBeforeUnmount, onMounted, ref, useTemplateRef, watch, type FunctionalComponent } from 'vue'
import { LazyUContextMenu, LazyUDropdownMenu, LazyUTooltip } from '#components'
import type { Id, Page, PropDef, Rec, ViewDef } from '~/domain/types'
import { useDataStore } from '~/stores/data'
import { useJournalStore } from '~/stores/journal'
import { useNow } from '~/composables/useNow'
import { useScreen } from '~/composables/useScreen'
import { useSwipe } from '~/composables/useSwipe'
import { useRecordActions } from '~/composables/useRecordActions'
import { useTemplates } from '~/composables/useTemplates'
import { useLater } from '~/composables/useLater'
import { useToggleDone } from '~/composables/useToggleDone'
import { usePlaces } from '~/composables/usePlaces'
import { isOverdue } from '~/domain/dates'
import { nb } from '~/domain/text'
import { emptyListCounters, hasValue, isCounter, isListCounter, isNorm, isSystemPropType, optionOf, quantityProp } from '~/domain/props'
import { bodyOf, docText } from '~/domain/body'
import { isInventoryRecord } from '~/domain/stock'
import { asListed } from '~/domain/views'
import RecordMark from '../common/RecordMark.vue'
import { recordMarkKind } from '../common/recordMark'
import CheckBox from '../common/CheckBox.vue'
import ActionMenu, { type MenuItem } from '../overlay/ActionMenu.vue'
import PlacesPopover from '../composer/PlacesPopover.vue'
import StockStepper from './StockStepper.vue'
import DueButton from './DueButton.vue'
import InlinePropChip from './InlinePropChip.vue'
import QuantityChip from './QuantityChip.vue'
import CounterStart from './CounterStart.vue'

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
const journal = useJournalStore()
const now = useNow()
const { isDesktop } = useScreen()
const actions = useRecordActions()
const templates = useTemplates()
const el = useTemplateRef<HTMLElement>('el')
const actionsWidth = computed(() => props.rec.parentId ? 122 : 202)
const swipe = useSwipe(el, actionsWidth, useTemplateRef<HTMLElement>('box'))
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

// Until the menu code is in (useLater) the row, its hover buttons and «⋯» stand without their menus and
// tooltips; a phone never gets the right-click menu or the tooltips at all
const later = useLater()
const Bare: FunctionalComponent = (_, { slots }) => slots.default?.()
Bare.inheritAttrs = false
const hovering = ref(false)
// Keep a menu mounted after its first open so closing animations, focus and pending actions can finish.
const menuOpen = ref<boolean>()
const toolsReady = computed(() => (hovering.value || menuOpen.value !== undefined) && later.ready.value)
function openMenu() {
  menuOpen.value = true
  void later.load()
}

const subs = computed(() => data.subitemsOf(props.rec.id))
const subsDone = computed(() => subs.value.filter(s => s.done).length)
const subsFolded = computed(() => data.settings.folded.includes(`record:${props.rec.id}`))
// The rows of the latest send carry the fresh tint, which fades by itself (fresh-tint); nothing says «только что».
// «Быстрый старт» was made by the first run, not written, so it never lights up
const fresh = computed(() => (props.tint || (!props.rec.seed && Date.now() - props.rec.addedAt < 5000)) && !props.rec.done)
// A row just written here comes into view, wherever its group puts it (B4: a long page sorted by Отдел)
onMounted(() => {
  if (props.reveal && fresh.value) el.value?.scrollIntoView({ block: 'nearest' })
})
const late = computed(() => !props.rec.done && isOverdue(props.rec.due, now.value))
const inbox = computed(() => props.page.kind === 'inbox')
const moving = computed(() => inbox.value && !props.rec.done && !props.readonly && !props.selecting)
const inboxDue = computed(() => moving.value && props.view?.layout === 'list' && props.view.shown.includes('due'))
const addDue = computed(() => inboxDue.value || (props.showDuePicker && !props.rec.due && !props.readonly && !props.selecting && (props.view?.shown ?? ['due']).includes('due')))
const qtyProp = computed(() => {
  const prop = quantityProp(props.page)
  return prop && props.view?.shown.includes(prop.id) && isCounter(props.page, prop) ? prop : undefined
})
const canStart = computed(() => !props.readonly && !props.selecting && !props.rec.done && !props.rec.parentId)
const starting = ref<Id>()
const startingKeyboard = ref(false)
const counterStart = useTemplateRef<InstanceType<typeof CounterStart>>('counterStart')
const emptyFields = computed(() => canStart.value && props.view?.emptyCounters?.length
  ? emptyListCounters(props.page, props.view, props.rec)
  : [])
function startCounter(id: Id, keyboard = false) {
  // A menu choice may arrive after a sync changed the available fields.
  if (emptyFields.value.some(p => p.id === id)) {
    starting.value = id
    startingKeyboard.value = keyboard
  }
}
function showEmpty(id: Id) {
  return starting.value === id && emptyFields.value.some(p => p.id === id)
}
function counterOpen(propId: Id | undefined, id: Id, open: boolean, source: 'inline' | 'stock') {
  if (!open && (!propId || starting.value === propId)) {
    starting.value = undefined
    startingKeyboard.value = false
  }
  if (source === 'inline') emit('due-open', id, open)
  else emit('stock-open', id, open)
}
function restoreStarterFocus() {
  void nextTick(() => counterStart.value?.focus())
}
watch([() => props.rec.id, () => props.view?.id, canStart], () => {
  starting.value = undefined
  startingKeyboard.value = false
})
watch([() => props.page.props, () => props.view?.shown, () => props.page.stocks], () => {
  if (!starting.value) return
  const prop = props.page.props.find(p => p.id === starting.value)
  if (!prop || !props.view?.shown.includes(prop.id) || !isListCounter(props.page, prop)) {
    starting.value = undefined
    startingKeyboard.value = false
  }
})
const hasQtyValue = computed(() => {
  if (!qtyProp.value) return false
  const value = props.rec.values[qtyProp.value.id]
  return typeof value === 'string' ? value.trim().length > 0 : hasValue(value)
})
const showQuantity = computed(() => !!qtyProp.value && (hasQtyValue.value || showEmpty(qtyProp.value.id)))
const starters = computed(() => canStart.value && props.view?.layout !== 'list' && (props.view?.layout !== 'calendar' || isDesktop.value))
const primaryStock = computed(() => props.page.stocks?.find(s => props.view?.shown.includes(s.amountProp)) ?? props.page.stocks?.[0])
const primaryStockShown = computed(() => primaryStock.value && (props.view?.shown ?? []).includes(primaryStock.value.amountProp))

/** Interactive properties shown on the right of the row */
const right = computed(() => {
  const shown = props.view?.shown ?? ['due']
  const out: { key: string, due?: boolean, prop?: PropDef }[] = []
  for (const key of shown) {
    if (key === 'due') {
      const due = props.rec.due
      if (!due || inboxDue.value) continue
      if (late.value || !props.day || due.time || due.repeat) out.push({ key, due: true })
      continue
    }
    if (key === 'note') continue
    // List quantities keep their own stepper even when an inventory field shares the row.
    if (key === qtyProp.value?.id && (props.view?.layout === 'list' || !hasStock.value || !hasValue(props.rec.values[key]))) continue
    const prop = props.page.props.find(p => p.id === key)
    if (!prop) continue
    if (prop.type === 'number' && (prop.normProp || isNorm(props.page, prop))) continue // shown via StockStepper
    if (isSystemPropType(prop.type)) {
      out.push({ key, prop })
      continue
    }
    const value = props.rec.values[key]
    if (prop.type === 'checkbox') {
      if (!props.readonly || value === true) out.push({ key, prop })
      continue
    }
    if (!hasValue(value)) {
      if (prop.type === 'number' && isCounter(props.page, prop)
        && (starters.value || showEmpty(key))) out.push({ key, prop })
      continue
    }
    if (prop.type === 'select') {
      if (key === props.view?.groupBy && !props.inStockSection) continue
      if (optionOf(prop, value)) out.push({ key, prop })
    } else {
      out.push({ key, prop })
    }
  }
  return out
})

const stock = computed(() => {
  const prop = props.page.props.find(p => p.type === 'number' && p.normProp && (props.view?.shown ?? []).includes(p.id)
    && !props.page.stocks?.some(s => s.amountProp === p.id))
  if (!prop) return null
  const value = props.rec.values[prop.id]
  if (typeof value !== 'number') return null
  const norm = props.rec.values[prop.normProp!]
  return { prop, value, norm: typeof norm === 'number' ? norm : null }
})
const configuredStocks = computed(() => (props.page.stocks ?? []).filter((s) => {
  const prop = props.page.props.find(p => p.id === s.amountProp)
  return (props.view?.shown ?? []).includes(s.amountProp) && prop?.type === 'number' && prop.normProp === s.normProp
    && ((typeof props.rec.values[s.amountProp] === 'number' && Number.isFinite(props.rec.values[s.amountProp]))
      || showEmpty(s.amountProp))
}))
const hasStock = computed(() => !!stock.value || configuredStocks.value.length > 0)
const inventory = computed(() => isInventoryRecord(props.page, props.view, asListed(props.rec, data.leaving)))
const showMark = computed(() => {
  if (inventory.value) return false
  // A preview can tick ordinary rows, but without a purchase context it would not refill stock.
  if (props.inStockSection && !props.rec.parentId) return props.purchase && !props.readonly
  return !stock.value || (props.purchase && props.view?.stock?.mode === 'buy')
})
const showQtyChip = computed(() => !hasStock.value && (
  showQuantity.value
  || (starters.value && (!!qtyProp.value || !!primaryStockShown.value))
))

/**
 * The record's text shows under the name, up to two lines and then «…» (main flow, item 12; Josh 28 Oct, 13, as in iOS
 * Mail and Telegram), its lines joined by a space: it replaces the note glyph of «Справа в строке», and the view can
 * still switch it off (v24 fixes, 14)
 */
const noteLine = computed(() => props.view?.noteOff ? '' : docText(bodyOf(props.rec), data.nameOf).split('\n').map(l => l.trim()).filter(Boolean).join(' '))

function step(by: number) {
  if (!stock.value) return
  data.updateRecord(props.rec.id, { values: { ...props.rec.values, [stock.value.prop.id]: Math.max(0, stock.value.value + by) } })
}

const menu = computed(() => {
  const tree = [
    ...(props.treeActions && props.nestUnder && data.canPlaceSubtree(props.rec.id, props.nestUnder.id) ? [{ label: `Вложить в «${props.nestUnder.text}»`, icon: 'i-lucide-indent-increase', onSelect: () => emit('nest', props.nestUnder!) }] : []),
    ...(props.treeActions && props.rec.parentId ? [{ label: 'Вынести из подпунктов', icon: 'i-lucide-indent-decrease', onSelect: () => emit('outdent') }] : [])
  ]
  const org = [
    { label: 'Открыть', icon: 'i-lucide-arrow-up-right', onSelect: () => emit('open') },
    ...(props.selectable && !props.readonly ? [{ label: 'Выбрать', icon: 'i-lucide-check-square', onSelect: () => emit('select') }] : []),
    actions.favoriteItem(() => props.rec),
    ...(props.rec.parentId ? [] : [{ label: 'Переместить на другую страницу', icon: 'i-lucide-folder-input', onSelect: () => actions.move([props.rec.id]) }])
  ]
  const tools = [
    ...(props.rec.parentId ? [] : [{ label: 'Сделать шаблоном', icon: 'cer:stamp', onSelect: () => templates.make(props.rec) }]),
    { label: 'Скопировать название', icon: 'i-lucide-copy', onSelect: () => actions.copy(props.rec) }
  ]
  return [
    ...(tree.length ? [tree] : []),
    org,
    tools,
    [{ label: 'Удалить', icon: 'i-lucide-trash-2', color: 'error' as const, onSelect: remove }]
  ]
})

const text = useTemplateRef<HTMLElement>('text')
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

/** The same actions as the phone's «⋯» sheet, opened by a long press that lets go without moving */
const sheet = computed<MenuItem[][]>(() => menu.value.map(g => g.map(i => ({ label: i.label, icon: i.icon, danger: 'color' in i, onSelect: i.onSelect }))))
defineExpose({ openMenu, holdItems: sheet })

/** ⋮⋮: two columns of three dots */
const GRIP = [[9, 6], [15, 6], [9, 12], [15, 12], [9, 18], [15, 18]] as const

// Keys on the row's text, its one Tab stop
function onKey(e: KeyboardEvent) {
  if (props.readonly) return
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

// ---------- Входящие: the move button (Josh 28 Oct, 10; Todoist «Move to…», Things «Move») ----------

const toggleRec = useToggleDone()
function toggle() {
  if (!showMark.value) return
  toggleRec(props.rec, { page: props.page, view: props.view, readonly: props.readonly, purchase: props.purchase })
}
const allPlaces = usePlaces()
const movePop = ref<ReturnType<typeof actions.prepareInboxMove> | null>(null)
function moveTo(choice: { pageId: Id } | { newList: string }) {
  const move = movePop.value
  movePop.value = null
  void move?.(choice)
}
watch(() => props.selecting, (on) => {
  if (on) {
    swipe.close()
    movePop.value = null
    if (menuOpen.value) menuOpen.value = false
  }
})
watch(() => swipe.dragging.value, (dragging) => {
  if (dragging) movePop.value = null
})
/** Every page but Входящие (and never Сегодня), then «Новая страница» */
const movePlaces = computed(() => allPlaces.value.filter(p => p.kind !== 'inbox'))
/** With a model its place is the list's first row, tinted like the field's chip (Apple Mail's suggested mailbox) */
const suggested = computed(() => movePop.value && journal.hasModel() ? journal.guessesFor(props.rec, false)[0] ?? null : null)
</script>

<template>
  <!-- The move list rises over the rows and the add row below, even from a row that is still tinted (an isolated layer) -->
  <div
    ref="box"
    class="relative"
    :class="{ 'z-5': movePop, 'mf3-row-enter': reveal && fresh }"
  >
    <!-- Swipe actions slide over the right edge of the row without reflowing text or changing row height -->
    <div
      v-if="!readonly && !isDesktop && !selecting && (swipe.offset.value !== 0 || swipeClosing)"
      class="absolute inset-y-0 right-1 z-2 overflow-hidden"
      :class="{ 'pointer-events-none': swipe.offset.value === 0 }"
      :style="{ width: `${actionsWidth}px` }"
      :aria-hidden="swipe.offset.value === 0"
    >
      <div
        class="flex h-full w-full items-center justify-end gap-1 bg-[var(--row-bg,var(--bg))] py-0.5 pl-1.5"
        :class="swipe.dragging.value ? 'will-change-transform' : 'transition-transform duration-200 ease-out-soft'"
        :style="{ transform: `translateX(${Math.max(0, actionsWidth + swipe.offset.value)}px)` }"
      >
        <button
          type="button"
          class="flex h-full max-h-11 w-13 shrink-0 cursor-pointer flex-col items-center justify-center gap-0.5 rounded-chip bg-card text-11 leading-none font-medium text-highlighted active:bg-pressed"
          :tabindex="swipe.offset.value === 0 ? -1 : 0"
          :aria-label="`Ещё: ${rec.text}`"
          @click="swipe.close(); openMenu()"
        >
          <UIcon
            name="i-lucide-ellipsis"
            class="size-4"
          />Ещё
        </button>
        <button
          v-if="!rec.parentId"
          type="button"
          class="flex h-full max-h-11 w-19 shrink-0 cursor-pointer flex-col items-center justify-center gap-0.5 rounded-chip bg-card text-11 leading-none font-medium text-highlighted active:bg-pressed"
          :tabindex="swipe.offset.value === 0 ? -1 : 0"
          @click="swipe.close(); actions.move([rec.id])"
        >
          <UIcon
            name="i-lucide-folder-input"
            class="size-4"
          />Переместить
        </button>
        <button
          type="button"
          class="flex h-full max-h-11 w-15 shrink-0 cursor-pointer flex-col items-center justify-center gap-0.5 rounded-chip bg-warn-fill text-11 leading-none font-medium text-on-warn active:opacity-90"
          :tabindex="swipe.offset.value === 0 ? -1 : 0"
          @click="swipe.close(); actions.remove([rec.id])"
        >
          <UIcon
            name="i-lucide-trash-2"
            class="size-4"
          />Удалить
        </button>
      </div>
    </div>

    <component
      :is="isDesktop && later.ready.value ? LazyUContextMenu : Bare"
      :items="isDesktop && later.ready.value ? menu : undefined"
      :disabled="readonly || selecting"
    >
      <div
        ref="el"
        class="group/row relative mx-1 flex min-h-10.5 items-start rounded-chip pr-2.5 lg:mx-0 lg:min-h-10 lg:pr-1.5"
        :class="[
          dropTarget ? 'bg-accent-soft ring-2 ring-inset ring-accent' : selected ? 'bg-sel' : lifted ? '' : menuOpen ? 'bg-[var(--row-bg,var(--bg))] lg:bg-hover' : 'bg-[var(--row-bg,var(--bg))] lg:hover:bg-hover lg:focus-within:bg-hover',
          // A computer marks «new» with a bar at the left edge, as a filled row means «open» there (computer delta, item 13)
          { 'fresh-tint': fresh && !isDesktop, 'fresh-bar': fresh && isDesktop, 'animate-leave': leaving, 'swipe-fade': swipe.offset.value !== 0 || swipeClosing },
          // The browser keeps vertical scroll and leaves the sideways drag to the swipe (no pointercancel)
          readonly || selecting ? '' : 'touch-pan-y'
        ]"
        :style="swipe.offset.value ? { '--swipe-cut': `${Math.min(actionsWidth, -swipe.offset.value)}px` } : undefined"
        @pointerenter="isDesktop && (hovering = true)"
        @pointerleave="hovering = false"
        @pointerdown.capture="!readonly && !selecting && swipe.onStart($event)"
        @pointermove="!readonly && !selecting && !lifted && swipe.onMove($event)"
        @pointerup="swipe.onEnd($event)"
        @pointercancel="swipe.onEnd($event)"
        @click.capture="swipe.swallowClick"
      >
        <!-- Desktop: the ⋮⋮ handle in the gutter left of the row, on hover and keyboard focus, so the text never moves -->
        <component
          :is="toolsReady ? LazyUTooltip : Bare"
          v-if="grip && isDesktop && !readonly && !selecting"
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
          :tabbable="readonly"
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
            :readonly="readonly || selecting"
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
              :readonly="readonly || selecting"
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
          :readonly="readonly || selecting"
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
          :readonly="readonly || selecting || (leaving && purchase && view?.stock?.mode === 'buy')"
          @open-change="(id, open) => counterOpen(config.amountProp, id, open, 'stock')"
          @escape-close="restoreStarterFocus"
        />

        <!-- Older pages without an explicit stock configuration keep their existing stepper. -->
        <span
          v-if="stock"
          class="mt-1.25 ml-1 flex shrink-0 items-center gap-1.5 lg:mt-1"
          :class="{ 'pointer-events-none opacity-65': selecting }"
        >
          <button
            type="button"
            class="hit-44 relative flex size-8 cursor-pointer items-center justify-center rounded-tile-md border border-default bg-default text-highlighted active:bg-pressed"
            :aria-label="`Меньше: ${rec.text}`"
            :disabled="selecting"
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
            class="hit-44 relative flex size-8 cursor-pointer items-center justify-center rounded-tile-md border border-default bg-default text-highlighted active:bg-pressed"
            :aria-label="`Больше: ${rec.text}`"
            :disabled="selecting"
            @click="step(1)"
          >
            <UIcon
              name="i-lucide-plus"
              class="size-4"
            />
          </button>
        </span>

        <!-- Входящие: the move button ends every open row; the places list opens right at it. A computer shows it on hover,
             on keyboard focus and while its list is open (computer delta, item 19) -->
        <span
          v-if="moving"
          class="relative -mr-1.5 ml-0.5 flex shrink-0 lg:mt-0.5 lg:mr-0"
        >
          <component
            :is="isDesktop && toolsReady && !movePop ? LazyUTooltip : Bare"
            text="Переместить"
          >
            <button
              type="button"
              class="hit-44 relative mt-0.25 flex size-10 cursor-pointer items-center justify-center rounded-chip text-toned active:bg-pressed lg:mt-0 lg:size-9 lg:hover:bg-hover"
              :class="{ 'lg:opacity-0 lg:group-hover/row:opacity-100 lg:group-focus-within/row:opacity-100 lg:focus-visible:opacity-100': !movePop }"
              :aria-label="`Переместить «${rec.text}»`"
              aria-haspopup="dialog"
              :aria-expanded="!!movePop"
              data-places-chip
              data-move
              @click="movePop = movePop ? null : actions.prepareInboxMove(rec.id)"
            >
              <UIcon
                name="i-lucide-folder-input"
                class="size-4.5"
              />
            </button>
          </component>
          <PlacesPopover
            v-if="movePop"
            :pages="movePlaces"
            :suggested="suggested"
            below
            label="Куда переместить"
            @pick="id => moveTo({ pageId: id })"
            @create="name => moveTo({ newList: name })"
            @close="movePop = null"
          />
        </span>

        <!-- Desktop: hover actions sit in a dedicated trailing flex slot so they never overlap steppers, +1, or move buttons -->
        <span
          v-if="!readonly && !selecting && isDesktop && !lifted"
          class="ml-1 flex shrink-0 items-center gap-0.5 self-start pt-1 transition-opacity duration-120"
          :class="menuOpen ? 'pointer-events-auto opacity-100' : 'pointer-events-none opacity-0 group-hover/row:pointer-events-auto group-hover/row:opacity-100 group-focus-within/row:pointer-events-auto group-focus-within/row:opacity-100'"
        >
          <!-- In Входящие the move button is the row's own; subitems cannot move independently -->
          <component
            :is="toolsReady ? LazyUTooltip : Bare"
            v-if="!moving && !rec.parentId"
            text="Переместить"
          >
            <UButton
              icon="i-lucide-arrow-right"
              variant="ghost"
              square
              size="sm"
              tabindex="-1"
              :aria-label="`Переместить «${rec.text}»`"
              @click="actions.move([rec.id])"
            />
          </component>
          <component
            :is="toolsReady ? LazyUTooltip : Bare"
            text="Удалить"
          >
            <UButton
              icon="i-lucide-trash-2"
              variant="ghost"
              square
              size="sm"
              tabindex="-1"
              :aria-label="`Удалить «${rec.text}»`"
              @click="actions.remove([rec.id])"
            />
          </component>
          <component
            :is="toolsReady ? LazyUDropdownMenu : Bare"
            v-model:open="menuOpen"
            :items="menu"
            :content="{ align: 'end', onCloseAutoFocus: backToRow }"
          >
            <component
              :is="toolsReady ? LazyUTooltip : Bare"
              text="Все действия"
            >
              <UButton
                icon="i-lucide-ellipsis"
                variant="ghost"
                square
                size="sm"
                tabindex="-1"
                :aria-label="`Действия: ${rec.text}`"
                @click="!toolsReady && openMenu()"
              />
            </component>
          </component>
        </span>
        <!-- Phone: «⋯» is a sheet, opened by a long press that lets go without moving, and by screen readers -->
        <template v-else-if="!readonly && !selecting && !isDesktop">
          <button
            type="button"
            class="sr-only"
            tabindex="-1"
            :aria-label="`Действия: ${rec.text}`"
            @click="openMenu()"
          />
          <ActionMenu
            v-if="menuOpen !== undefined"
            v-model:open="menuOpen"
            :items="sheet"
            :title="rec.text"
            :label="`Действия: ${rec.text}`"
            bare
          />
        </template>
      </div>
    </component>
  </div>
</template>
