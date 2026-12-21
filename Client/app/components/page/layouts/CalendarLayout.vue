<script setup lang="ts">
// Календарь by «Срок». The month shows which days have records; a phone lists the selected day below it (only
// the time on its rows, the caption says the day), desktop writes the records into the days with accessible
// buttons, a clickable «+N» day popover listing all records for that day, and inline quick-add on any day.
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import type { Due, Id, Page, Rec, ViewDef } from '~/domain/types'
import { useToday } from '~/composables/useNow'
import { useScreen } from '~/composables/useScreen'
import { useCalendarDay } from '~/composables/useCalendarDay'
import type { CapturePreview } from '~/composables/useInlineCapture'
import { useStockSessions } from '~/composables/useStockSessions'
import { useDataStore } from '~/stores/data'
import { filterRecords, sortRecords } from '~/domain/views'
import { collects } from '~/domain/collect'
import { addDays, addMonths, dayKey, isOverdue, keyToDate, monthGrid, MONTHS_NOM } from '~/domain/dates'
import { capitalize } from '~/domain/text'
import { swallowNextClick } from '~/utils/swallowClick'
import RecordRow from '../../record/RecordRow.vue'
import AddRow from '../../common/AddRow.vue'
import AdaptiveOverlay from '../../overlay/AdaptiveOverlay.vue'

const props = withDefaults(defineProps<{ page: Page, view: ViewDef, records: Rec[], searching?: boolean, readonly?: boolean, canAdd?: boolean, preview?: CapturePreview }>(), { canAdd: true })
const emit = defineEmits<{ open: [rec: Rec], add: [text: string, skippedProps?: ReadonlySet<Id>, seed?: { due?: Due }] }>()
const todayTs = useToday()
const data = useDataStore()
const { isDesktop } = useScreen()

const WEEK = ['пн', 'вт', 'ср', 'чт', 'пт', 'сб', 'вс']
const STEP = 100
const today = computed(() => dayKey(todayTs.value))
const picked = ref(today.value)
const month = computed(() => picked.value.slice(0, 7))
// Keep the preferred day across shorter months (Jan 31 → Feb 28 → Mar 31).
let anchorDay = keyToDate(picked.value).getDate()
/** Folded to the selected week (a phone gives the day's list the screen) */
const week = ref(false)
const undatedLimit = ref(STEP)
/** Desktop day popover: opens when clicking «+N», «+», or an already-selected cell */
const daySheet = ref<string | null>(null)
const daySheetAnchor = ref<HTMLElement | null>(null)
const daySheetOpen = computed({
  get: () => !!daySheet.value,
  set: (v: boolean) => {
    if (!v) {
      daySheet.value = null
      daySheetAnchor.value = null
    }
  }
})
watch([() => props.page.id, () => props.view.id, () => props.searching, isDesktop], () => {
  daySheet.value = null
  daySheetAnchor.value = null
  undatedLimit.value = STEP
})

// The composer of this page writes on the selected day while the calendar is on screen
const aim = useCalendarDay()
watch([picked, () => props.page.id, () => props.readonly], ([date, pageId, ro]) => {
  if (ro) {
    if (aim.value?.pageId === pageId) aim.value = null
    return
  }
  aim.value = { pageId, date }
}, { immediate: true })
onBeforeUnmount(() => {
  if (aim.value?.pageId === props.page.id) aim.value = null
})

const collecting = computed(() => collects(props.view))
const { stockSessions, stockOpen, stockRecords, liveRecords } = useStockSessions(props)
// Calendar rows can show the field that labels groups in the list.
const rowView = computed(() => props.view.groupBy ? { ...props.view, groupBy: null } : props.view)
const sorted = computed(() => {
  const filtered = filterRecords(stockRecords(props.records), props.view, data.leaving, todayTs.value, props.page)
  return sortRecords(filtered, 'due')
})
const list = computed(() => stockSessions.value.size ? liveRecords(sorted.value) : sorted.value)
const byDay = computed(() => {
  const m = new Map<string, Rec[]>()
  for (const r of sorted.value) {
    if (!r.due) continue
    const rows = m.get(r.due.date) ?? []
    rows.push(r)
    m.set(r.due.date, rows)
  }
  if (stockSessions.value.size) {
    for (const [date, rows] of m) m.set(date, liveRecords(rows))
  }
  return m
})
const undated = computed(() => {
  const rows = sorted.value.filter(r => !r.due)
  return stockSessions.value.size ? liveRecords(rows) : rows
})
const visibleUndated = computed(() => undated.value.length <= undatedLimit.value ? undated.value : undated.value.slice(0, undatedLimit.value))
const hiddenUndated = computed(() => undated.value.length - visibleUndated.value.length)

const folded = computed(() => week.value && !isDesktop.value)
const days = computed(() => {
  if (!folded.value) return monthGrid(month.value)
  const monday = addDays(picked.value, -((keyToDate(picked.value).getDay() + 6) % 7))
  return Array.from({ length: 7 }, (_, i) => addDays(monday, i))
})
const visibleDays = computed(() => new Set(days.value))
const offRangeOverdue = computed(() =>
  list.value.filter(r => !r.done && isOverdue(r.due, todayTs.value) && !visibleDays.value.has(r.due!.date))
)
const title = computed(() => {
  const d = keyToDate(picked.value)
  return `${MONTHS_NOM[d.getMonth()]} ${d.getFullYear()}`
})
/** ‹ › go by month, or by week while folded (the selected day moves with it) */
function step(n: number) {
  if (folded.value) pick(addDays(picked.value, 7 * n))
  else picked.value = addMonths(picked.value, n, anchorDay)
}
function pick(d: string) {
  picked.value = d
  anchorDay = keyToDate(d).getDate()
}
function openDaySheet(d: string, event: Event) {
  pick(d)
  daySheetAnchor.value = event.currentTarget instanceof HTMLElement ? event.currentTarget : null
  daySheet.value = d
}
function onDesktopCellClick(d: string, event: Event) {
  if (picked.value === d && ((byDay.value.get(d)?.length ?? 0) > 0 || (!props.readonly && props.canAdd))) {
    openDaySheet(d, event)
    return
  }
  pick(d)
}

// Horizontal swipe on mobile calendar card pages prev/next month or week
let swipeStart: { id: number, x: number, y: number } | null = null
function onGridDown(e: PointerEvent) {
  if (e.pointerType !== 'touch') return
  swipeStart = { id: e.pointerId, x: e.clientX, y: e.clientY }
}
function onGridUp(e: PointerEvent) {
  if (!swipeStart || e.pointerId !== swipeStart.id) return
  const dx = e.clientX - swipeStart.x
  const dy = e.clientY - swipeStart.y
  swipeStart = null
  if (Math.abs(dx) >= 48 && Math.abs(dx) > Math.abs(dy) * 1.4) {
    swallowNextClick(240)
    step(dx < 0 ? 1 : -1)
  }
}
function onGridCancel() {
  swipeStart = null
}

/** One dot a day: warn while something on it is overdue, as «было вчера» says everywhere else */
const late = (d: string) => (byDay.value.get(d) ?? []).some(r => !r.done && isOverdue(r.due, todayTs.value))
// Search spans the whole calendar without touching the composer's chosen day or month anchor.
const rowsByDay = computed<[string, Rec[]][]>(() => {
  if (props.searching) return [...byDay.value]
  if (isDesktop.value) return []
  return [[picked.value, byDay.value.get(picked.value) ?? []]]
})
const DATE_LABEL_FMT = new Intl.DateTimeFormat('ru-RU', { day: 'numeric', month: 'long', weekday: 'long' })
const DATE_LABEL_YEAR_FMT = new Intl.DateTimeFormat('ru-RU', { day: 'numeric', month: 'long', weekday: 'long', year: 'numeric' })
const DAY_SHEET_FMT = new Intl.DateTimeFormat('ru-RU', { day: 'numeric', month: 'long', weekday: 'short' })
const DAY_CELL_FMT = new Intl.DateTimeFormat('ru-RU', { day: 'numeric', month: 'long' })

const dateLabel = (d: string) => capitalize((props.searching ? DATE_LABEL_YEAR_FMT : DATE_LABEL_FMT).format(keyToDate(d)))
const daySheetRecords = computed(() => daySheet.value ? (byDay.value.get(daySheet.value) ?? []) : [])
const daySheetTitle = computed(() => daySheet.value ? capitalize(DAY_SHEET_FMT.format(keyToDate(daySheet.value))) : '')
const dayLabel = (d: string) => {
  const n = byDay.value.get(d)?.length ?? 0
  return `${DAY_CELL_FMT.format(keyToDate(d))}${d === today.value ? ', сегодня' : ''}${n ? `, записей: ${n}` : ''}`
}
</script>

<template>
  <div class="pt-3 lg:px-0">
    <div
      v-if="!searching"
      class="flex items-center gap-0.5 pr-2 pb-1 pl-4 lg:px-0 lg:pb-2"
    >
      <h3 class="min-w-0 flex-1 truncate text-record font-medium text-highlighted lg:font-semibold">
        {{ title }}
      </h3>
      <UButton
        icon="i-lucide-chevron-left"
        variant="ghost"
        square
        :aria-label="folded ? 'Предыдущая неделя' : 'Предыдущий месяц'"
        @click="step(-1)"
      />
      <UButton
        variant="ghost"
        class="hit-y-44 relative text-sm"
        :class="picked === today ? 'font-normal text-toned' : 'font-medium text-accent-ink'"
        @click="pick(today)"
      >
        Сегодня
      </UButton>
      <UButton
        icon="i-lucide-chevron-right"
        variant="ghost"
        square
        :aria-label="folded ? 'Следующая неделя' : 'Следующий месяц'"
        @click="step(1)"
      />
    </div>

    <div
      v-if="!searching && offRangeOverdue.length"
      class="px-4 pb-1.5 lg:px-0 lg:pb-2"
    >
      <button
        type="button"
        class="hit-y-44 relative inline-flex h-7.5 cursor-pointer items-center gap-1.5 rounded-chip bg-warn-soft px-2.5 text-xs font-medium text-warn-ink transition-opacity hover:opacity-90 active:opacity-80"
        data-calendar-overdue-jump
        @click="pick(offRangeOverdue[0]!.due!.date)"
      >
        <UIcon
          name="i-lucide-alert-circle"
          class="size-3.5 shrink-0"
        />
        <span>Просрочено · {{ offRangeOverdue.length }}</span>
      </button>
    </div>

    <!-- Phone: one crisp surface card without inner lines; swipe left/right to page month/week -->
    <template v-if="!searching && !isDesktop">
      <div
        class="mx-4 mt-1 grid grid-cols-7 touch-pan-y rounded-2xl border border-line bg-card px-1.5 py-1.5 tabular-nums"
        @pointerdown="onGridDown"
        @pointerup="onGridUp"
        @pointercancel="onGridCancel"
      >
        <span
          v-for="w in WEEK"
          :key="w"
          class="pt-0.5 pb-1 text-center text-xs text-toned"
        >{{ w }}</span>
        <button
          v-for="d in days"
          :key="d"
          type="button"
          class="relative flex h-11 cursor-pointer flex-col items-center justify-center pb-1.5"
          :aria-label="dayLabel(d)"
          :aria-pressed="picked === d"
          @click="pick(d)"
        >
          <span
            class="flex size-7 items-center justify-center rounded-full text-sm"
            :class="picked === d
              ? 'bg-accent font-medium text-on-accent'
              : d === today
                ? 'font-medium text-accent-ink ring-[1.5px] ring-accent ring-inset'
                : d.slice(0, 7) !== month ? 'text-dimmed' : 'text-highlighted'"
          >{{ keyToDate(d).getDate() }}</span>
          <span
            v-if="byDay.get(d)?.length"
            class="absolute bottom-1 size-1 rounded-full"
            :class="late(d) ? 'bg-warn' : 'bg-ring'"
          />
        </button>
      </div>
      <button
        type="button"
        class="hit-44 relative flex h-9 w-full cursor-pointer items-center justify-center gap-1 text-13 text-toned"
        :aria-expanded="!week"
        @click="week = !week"
      >
        {{ week ? 'Показать месяц' : 'Свернуть до недели' }}
        <UIcon
          name="i-lucide-chevron-down"
          class="size-3 transition-transform duration-150"
          :class="week ? '' : 'rotate-180'"
        />
      </button>
    </template>
    <slot v-if="searching && !list.length" />
    <template
      v-for="[date, dayRows] in rowsByDay"
      :key="date"
    >
      <h3 class="px-4 pt-1 text-cap leading-6 text-toned lg:px-0">
        {{ dateLabel(date) }}
      </h3>
      <RecordRow
        v-for="r in dayRows"
        :key="r.id"
        :rec="r"
        :page="data.pages[r.pageId] ?? page"
        :view="rowView"
        :readonly="readonly"
        :purchase="!readonly && (!view.from || view.from === 'self')"
        :leaving="r.id in data.leaving"
        :show-origin="collecting && r.pageId !== page.id"
        day
        @stock-open="stockOpen"
        @due-open="stockOpen"
        @open="emit('open', r)"
      />
      <p
        v-if="!dayRows.length"
        class="px-4 py-2 text-meta text-toned"
      >
        На этот день ничего нет.
      </p>
    </template>

    <!-- Desktop: semantic grid cells with accessible buttons, clickable «+N» day popover, and quick-add -->
    <div
      v-if="!searching && isDesktop"
      role="grid"
      :aria-label="title"
      class="grid grid-cols-7 gap-px overflow-hidden rounded-card border border-line bg-line tabular-nums"
    >
      <span
        v-for="w in WEEK"
        :key="w"
        role="columnheader"
        class="bg-side py-1.5 text-center text-xs font-medium text-toned"
      >{{ w }}</span>
      <div
        v-for="d in days"
        :key="d"
        role="gridcell"
        class="group/day flex min-h-26 flex-col items-stretch gap-1 p-1.5 text-left transition-colors hover:bg-hover/60"
        :class="d.slice(0, 7) !== month ? 'bg-side text-dimmed' : 'bg-canvas'"
        @click="onDesktopCellClick(d, $event)"
      >
        <div class="flex items-center justify-between gap-1">
          <button
            type="button"
            class="flex size-6.5 cursor-pointer items-center justify-center rounded-full text-13 transition-colors"
            :class="picked === d
              ? 'bg-accent font-semibold text-on-accent'
              : d === today
                ? 'font-semibold text-accent-ink ring-[1.5px] ring-accent ring-inset'
                : d.slice(0, 7) !== month ? 'text-dimmed hover:bg-hover' : 'text-highlighted hover:bg-hover'"
            :aria-label="dayLabel(d)"
            :aria-pressed="picked === d"
            @click.stop="onDesktopCellClick(d, $event)"
          >
            {{ keyToDate(d).getDate() }}
          </button>
          <button
            v-if="!readonly && canAdd"
            type="button"
            class="flex size-5.5 cursor-pointer items-center justify-center rounded-item text-dimmed opacity-0 transition-opacity hover:bg-hover hover:text-highlighted focus-visible:opacity-100 group-hover/day:opacity-100 [@media(pointer:coarse)]:opacity-100"
            :aria-label="`Добавить на ${dayLabel(d)}`"
            @click.stop="openDaySheet(d, $event)"
          >
            <UIcon
              name="i-lucide-plus"
              class="size-3.5"
            />
          </button>
        </div>
        <button
          v-for="r in (byDay.get(d) ?? []).slice(0, 3)"
          :key="r.id"
          type="button"
          class="flex w-full cursor-pointer items-start gap-1 rounded-opt px-1.5 py-0.5 text-left text-xs leading-tight transition-colors hover:opacity-85"
          :class="[
            !r.done && isOverdue(r.due, todayTs) ? 'bg-warn-soft text-warn-ink' : 'bg-card text-highlighted',
            { 'line-through opacity-60': r.done }
          ]"
          @click.stop="emit('open', r)"
        >
          <span
            v-if="r.due?.time"
            class="shrink-0 font-medium opacity-75 tabular-nums"
          >{{ r.due.time }}</span>
          <span class="line-clamp-2 min-w-0 flex-1">{{ r.text }}</span>
          <UIcon
            v-if="r.due?.repeat"
            name="i-lucide-repeat"
            class="mt-0.5 size-3 shrink-0 opacity-70"
            aria-hidden="true"
          />
        </button>
        <button
          v-if="(byDay.get(d)?.length ?? 0) > 3"
          type="button"
          class="w-fit cursor-pointer rounded-opt px-1.5 py-0.5 text-xs font-medium text-accent-ink transition-colors hover:bg-accent-soft"
          :aria-label="`Показать все записи на ${dayLabel(d)}`"
          @click.stop="openDaySheet(d, $event)"
        >
          +{{ byDay.get(d)!.length - 3 }} ещё
        </button>
      </div>
    </div>

    <AdaptiveOverlay
      v-if="!searching && isDesktop"
      v-model:open="daySheetOpen"
      :title="daySheetTitle"
      :anchor="daySheetAnchor"
      width="w-88"
      align="start"
      :keep-open="stockSessions.size > 0"
      nestable
    >
      <div class="raised flex max-h-96 flex-col overflow-y-auto pb-1">
        <RecordRow
          v-for="r in daySheetRecords"
          :key="r.id"
          :rec="r"
          :page="data.pages[r.pageId] ?? page"
          :view="rowView"
          :readonly="readonly"
          :purchase="!readonly && (!view.from || view.from === 'self')"
          :leaving="r.id in data.leaving"
          :show-origin="collecting && r.pageId !== page.id"
          day
          @stock-open="stockOpen"
          @due-open="stockOpen"
          @open="daySheet = null; daySheetAnchor = null; emit('open', r)"
        />
        <p
          v-if="!daySheetRecords.length"
          class="px-3 py-2 text-13 text-toned"
        >
          На этот день ничего нет.
        </p>
        <AddRow
          v-if="!readonly && canAdd && daySheet"
          label="Новая запись"
          :preview="preview"
          class="px-1 pt-1"
          @add="(text, skipped) => emit('add', text, skipped, { due: { date: daySheet! } })"
        />
      </div>
    </AdaptiveOverlay>

    <template v-if="undated.length">
      <h3 class="px-4 pt-4 text-cap leading-6 text-toned lg:px-0 lg:pb-1">
        Без срока
      </h3>
      <RecordRow
        v-for="r in visibleUndated"
        :key="r.id"
        :rec="r"
        :page="data.pages[r.pageId] ?? page"
        :view="rowView"
        :readonly="readonly"
        :purchase="!readonly && (!view.from || view.from === 'self')"
        :leaving="r.id in data.leaving"
        :show-origin="collecting && r.pageId !== page.id"
        show-due-picker
        @stock-open="stockOpen"
        @due-open="stockOpen"
        @open="emit('open', r)"
      />
      <button
        v-if="hiddenUndated > 0"
        type="button"
        class="hit-44 relative mx-2 mt-1 flex h-10 cursor-pointer items-center rounded-item px-3 text-sm text-accent-ink hover:bg-hover active:bg-pressed lg:mx-0 lg:h-9 lg:px-2.5"
        @click="undatedLimit += STEP * 2"
      >
        Показать ещё {{ hiddenUndated }}
      </button>
    </template>
  </div>
</template>
