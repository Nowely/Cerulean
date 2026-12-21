<script setup lang="ts">
// Доска. Desktop renders horizontal Kanban columns with full pointer drag-and-drop (across columns and within columns),
// auto-scroll, drop indicators, and Alt+Arrow keyboard reordering. Phone renders one active column with a stage strip
// that pins to the top during long-press drag so cards can drop onto any stage pill or reorder in place.
// Supports both «Выбор» columns and «Срок» (due-date) columns.
import { computed, nextTick, onBeforeUnmount, ref, useTemplateRef, watch } from 'vue'
import type { Due, Id, Page, PageColor, PropDef, Rec, StockConfig, ViewDef } from '~/domain/types'
import { useDataStore } from '~/stores/data'
import { useNow } from '~/composables/useNow'
import { useScreen } from '~/composables/useScreen'
import { useNotify } from '~/composables/useNotify'
import { usePeek } from '~/composables/usePeek'
import { usePropSheets } from '~/composables/usePropSheets'
import { useToggleDone } from '~/composables/useToggleDone'
import { useRecordActions } from '~/composables/useRecordActions'
import { useTemplates } from '~/composables/useTemplates'
import { useBoardStage } from '~/composables/useBoardStage'
import type { CapturePreview } from '~/composables/useInlineCapture'
import { useBoardDrag } from '~/composables/useBoardDrag'
import { useStockSessions } from '~/composables/useStockSessions'
import { useFreezeHeader } from '~/composables/useScreenHeader'
import { asListed, boardProp, filterRecords, noValueLabel, sortRecords, type Group } from '~/domain/views'
import { DUE_COLUMNS, dueBucketOf, dueForBoardColumn, type DueBucket } from '~/domain/boardDrag'
import { nb } from '~/domain/text'
import { recordSummary } from '~/domain/summary'
import { hasValue, isCounter, isNorm, isSystemPropType, optionColor, optionOf, quantityProp } from '~/domain/props'
import { isInventoryRecord } from '~/domain/stock'
import RecordMark from '../../common/RecordMark.vue'
import CheckBox from '../../common/CheckBox.vue'
import OptionPill from '../../common/OptionPill.vue'
import AddRow from '../../common/AddRow.vue'
import ActionMenu, { type MenuItem } from '../../overlay/ActionMenu.vue'
import DueButton from '../../record/DueButton.vue'
import InlinePropChip from '../../record/InlinePropChip.vue'
import QuantityChip from '../../record/QuantityChip.vue'
import StockStepper from '../../record/StockStepper.vue'

interface BoardColumn {
  id: string
  name: string
  color: PageColor | null
  tone?: 'warn'
  records: Rec[]
}

const props = withDefaults(defineProps<{
  page: Page
  view: ViewDef
  records: Rec[]
  matches?: (record: Rec) => boolean
  readonly?: boolean
  canAdd?: boolean
  preview?: CapturePreview
  selecting?: boolean
  selectedIds?: Set<Id>
}>(), { canAdd: true, selecting: false, selectedIds: undefined })
const emit = defineEmits<{
  'open': [rec: Rec]
  'add': [text: string, skippedProps?: ReadonlySet<Id>, seed?: { values?: Rec['values'], due?: Due }]
  'start-select': [id: Id]
  'toggle-select': [id: Id, shiftKey: boolean]
  'visible-ids': [ids: Id[]]
}>()

const data = useDataStore()
const now = useNow()
const { isDesktop } = useScreen()
const notify = useNotify()
const peek = usePeek()
const propSheets = usePropSheets()
const toggleRec = useToggleDone()
const actions = useRecordActions()
const templates = useTemplates()

const rootEl = useTemplateRef<HTMLElement>('rootEl')
const scrollerEl = useTemplateRef<HTMLElement>('scrollerEl')

function toggle(rec: Rec) {
  toggleRec(rec, { page: props.page, view: props.view, readonly: props.readonly, purchase: true })
}

const byDue = computed(() => props.view.groupBy === 'due')
const prop = computed(() => boardProp(props.page, props.view.groupBy))

/** The column a phone shows */
const stage = ref<string | null>(null)
const { stockSessions, stockOpen, stockRecords, liveRecords } = useStockSessions(props)
const columns = computed<BoardColumn[]>(() => {
  // Bucket using frozen stock/edit snapshots first, then map live records per column (matches ListLayout)
  const list = sortRecords(
    filterRecords(stockRecords(props.records), props.view, data.leaving, now.value, props.page),
    props.view.sort,
    { page: props.page, propId: props.view.sortProp, dir: props.view.sortDir }
  )
  const live = (recs: Rec[]) => stockSessions.value.size ? liveRecords(recs) : recs
  if (byDue.value) {
    const buckets: Record<DueBucket, Rec[]> = { late: [], today: [], tomorrow: [], week: [], later: [], none: [] }
    for (const r of list) buckets[dueBucketOf(r.due, now.value)].push(r)
    return DUE_COLUMNS
      .filter(col => col.id !== 'late' || buckets.late.length > 0 || (stage.value === 'late' && !isDesktop.value))
      .map(col => ({ id: col.id, name: col.name, color: null, tone: col.tone, records: live(buckets[col.id]) }))
  }
  if (!prop.value) return []
  const opts = prop.value.options ?? []
  const allowed = props.view.selectFilters?.[prop.value.id]
  const filteredOpts = allowed?.length ? opts.filter(o => allowed.includes(o.id)) : opts
  const activeOpts = filteredOpts.length ? filteredOpts : opts
  const filterExcludesNone = Boolean(allowed?.length && filteredOpts.length)
  // A column of an option is named by its pill (v23); «Без статуса» stays plain text
  const cols: BoardColumn[] = activeOpts.map(o => ({
    id: o.id,
    name: o.name,
    color: optionColor(opts, o) as PageColor | null,
    records: live(list.filter(r => r.values[prop.value!.id] === o.id))
  }))
  const none = live(list.filter(r => !opts.some(o => o.id === r.values[prop.value!.id])))
  // «Без статуса» shows while something has no value, and on a phone while it is the open column, even emptied
  return !filterExcludesNone && (none.length || (stage.value === 'none' && !isDesktop.value))
    ? [{ id: 'none', name: noValueLabel(prop.value), color: null, records: none }, ...cols]
    : cols
})

const groupsForPlace = computed<Group[]>(() =>
  columns.value.map(c => ({ key: c.id, label: c.name, ...(c.tone ? { tone: c.tone } : {}), records: c.records }))
)

// The open column stays put after a move, even when it is left empty (G7); only a column that goes away
// (a deleted option or cleared overdue bucket) gives its place to the first one with cards
watch(columns, (c) => {
  if (!c.some(x => x.id === stage.value)) stage.value = (c.find(x => x.records.length) ?? c[0])?.id ?? null
}, { immediate: true })

// Keep FlowField aware of the active stage on phone so new notes land in this column
const boardAim = useBoardStage()
watch([() => props.page.id, byDue, prop, stage, () => props.readonly, isDesktop, now], ([pageId, dueMode, p, col, ro, desk, ts]) => {
  if (ro || desk || (!dueMode && !p)) {
    if (boardAim.value?.pageId === pageId) boardAim.value = null
    return
  }
  if (dueMode) {
    const due = col ? dueForBoardColumn(col as DueBucket, null, ts) : null
    const colLabel = due ? DUE_COLUMNS.find(c => c.id === col)?.name : undefined
    boardAim.value = { pageId, label: colLabel, dueDate: due?.date ?? null }
    return
  }
  const opt = col && col !== 'none' ? p!.options?.find(o => o.id === col) : undefined
  boardAim.value = { pageId, label: opt?.name, propId: p!.id, optionId: opt?.id ?? null }
}, { immediate: true })
onBeforeUnmount(() => {
  if (boardAim.value?.pageId === props.page.id) boardAim.value = null
})

// Keep the full columns for placement and the composer's stage. Only rendering and selection use the hits.
const shown = computed(() => {
  const matches = props.matches
  if (!matches) return isDesktop.value ? columns.value : columns.value.filter(c => c.id === stage.value)
  return columns.value.map(c => ({ ...c, records: c.records.filter(matches) })).filter(c => c.records.length)
})

const qtyPropId = computed(() => {
  const q = quantityProp(props.page)
  return q && isCounter(props.page, q) ? q.id : undefined
})

/** Shown custom properties (excluding the grouping select column itself and stock norms) */
const shownProps = computed(() => {
  const out: { field: PropDef, stock?: StockConfig, qty: boolean }[] = []
  for (const key of props.view.shown) {
    if (key === 'due' || key === 'note') continue
    const p = props.page.props.find(x => x.id === key)
    if (!p || p.id === prop.value?.id || isNorm(props.page, p)) continue
    const stock = props.page.stocks?.find(s => s.amountProp === p.id && s.normProp === p.normProp)
    out.push({ field: p, stock, qty: !stock && p.id === qtyPropId.value })
  }
  return out
})

const isInv = (r: Rec) => isInventoryRecord(props.page, props.view, asListed(r, data.leaving))

function hasCardProps(r: Rec): boolean {
  const canStartDesktop = isDesktop.value && !props.readonly && !props.selecting && !r.done && !r.parentId
  for (const { field, stock, qty } of shownProps.value) {
    const val = r.values[field.id]
    if (stock) {
      if ((typeof val === 'number' && Number.isFinite(val)) || canStartDesktop) return true
      continue
    }
    if (qty) {
      const filled = typeof val === 'string' ? val.trim().length > 0 : hasValue(val)
      if (filled || canStartDesktop) return true
      continue
    }
    if (isSystemPropType(field.type)) return true
    if (field.type === 'checkbox') {
      if (!props.readonly || val === true) return true
      continue
    }
    if (field.type === 'select') {
      if (optionOf(field, val)) return true
      continue
    }
    if (field.type === 'number') {
      if (hasValue(val) || (canStartDesktop && isCounter(props.page, field))) return true
      continue
    }
    if (hasValue(val)) return true
  }
  return false
}

/** Subitems progress summary (independent of due date so subitems never hide the deadline) */
function subsOf(r: Rec): string | null {
  const subs = data.subitemsOf(r.id)
  if (!subs.length) return null
  const s = recordSummary(subs, now.value)
  return s.names ? `${s.lead} · ${s.names}` : s.lead
}

function undoPlacement(undo: () => 'restored' | 'partial' | 'conflict') {
  const result = undo()
  if (result === 'conflict') notify('Не удалось отменить: записи или порядок изменились.')
  else if (result === 'partial') notify('Отменено частично: более поздние изменения сохранены.')
}

function canDropInColumn(_recId: Id, fromColId: string, toColId: string): boolean {
  if (byDue.value && toColId === 'late' && fromColId !== 'late') return false
  return columns.value.some(c => c.id === toColId)
}

function placeCard(rec: Rec, fromColId: string, toColId: string, index: number | null) {
  if (!canDropInColumn(rec.id, fromColId, toColId)) return
  if (fromColId === toColId) {
    const col = columns.value.find(c => c.id === fromColId)
    const origIndex = col?.records.findIndex(r => r.id === rec.id) ?? -1
    if (origIndex === index) return
  }
  const dueTarget = byDue.value && fromColId !== toColId
    ? dueForBoardColumn(toColId as DueBucket, rec.due, now.value)
    : undefined
  if (byDue.value && fromColId !== toColId && dueTarget === undefined) return
  const result = data.placeRecord(
    props.page.id,
    props.view.id,
    groupsForPlace.value,
    rec.id,
    toColId,
    index,
    byDue.value
      ? { allowDueMove: true, due: dueTarget }
      : { propId: prop.value?.id }
  )
  if (!result) return
  if (result.into) {
    notify(`${rec.text} → ${result.into.label}`, { label: 'Отменить', run: () => undoPlacement(result.undo) }, 8000)
  } else if (result.manual) {
    notify('Порядок: вручную', { label: 'Отменить', run: () => undoPlacement(result.undo) }, 8000)
  }
}

function moveTo(rec: Rec, colId: string) {
  const from = columns.value.find(c => c.records.some(r => r.id === rec.id))
  if (!from || from.id === colId) return
  placeCard(rec, from.id, colId, null)
}

// ---------- pointer drag-and-drop ----------

const dragDisabled = computed(() => Boolean(props.readonly || props.selecting || props.matches || stockSessions.value.size > 0))
const drag = useBoardDrag({
  disabled: () => dragDisabled.value,
  isDesktop: () => isDesktop.value,
  root: () => rootEl.value,
  scroller: () => scrollerEl.value,
  canDrop: (recId, fromColId, toColId) => canDropInColumn(recId, fromColId, toColId),
  onDrop: (recId, fromColId, toColId, index) => {
    const rec = data.records[recId]
    if (!rec) return
    placeCard(rec, fromColId, toColId, index)
  }
})
function onCardDown(e: PointerEvent, recId: Id, colId: string) {
  if (recId in data.leaving) return
  drag.onCardPointerDown(e, recId, colId)
}
watch(dragDisabled, (off) => {
  if (off) drag.cancel()
})
useFreezeHeader('board-drag', () => Boolean(drag.active.value))

// Discreet inline column creation on Select boards
const addingCol = ref(false)
const newColName = ref('')
const newColInput = useTemplateRef<HTMLInputElement>('newColInput')
async function startAddColumn() {
  addingCol.value = true
  newColName.value = ''
  await nextTick()
  newColInput.value?.focus()
}
function submitColumn(raw = newColName.value) {
  if (!prop.value) {
    addingCol.value = false
    return
  }
  const created = data.addPropOption(props.page.id, prop.value.id, raw)
  addingCol.value = false
  newColName.value = ''
  if (!created) return
  const currentFilter = props.view.selectFilters?.[prop.value.id]
  if (currentFilter?.length && !currentFilter.includes(created.id)) {
    data.updateView(props.page.id, props.view.id, {
      selectFilters: { ...props.view.selectFilters, [prop.value.id]: [...currentFilter, created.id] }
    })
  }
  if (!isDesktop.value) stage.value = created.id
}

const draggedRec = computed(() => drag.active.value ? data.records[drag.active.value.id] ?? null : null)
const ghostStyle = computed(() => {
  const cur = drag.active.value
  if (!cur) return undefined
  return {
    width: `${cur.width}px`,
    transform: `translate3d(${cur.x - cur.offsetX}px, ${cur.y - cur.offsetY}px, 0) scale(1.02)`
  }
})

function isDropTargetCol(colId: string): boolean {
  const t = drag.active.value?.target
  return Boolean(t && t.kind === 'column' && t.colId === colId)
}

function dropLineBefore(col: BoardColumn, recIndex: number): boolean {
  const cur = drag.active.value
  if (!cur || !isDropTargetCol(col.id)) return false
  const rec = col.records[recIndex]
  if (!rec || rec.id === cur.id) return false
  const othersIndex = col.records.slice(0, recIndex).filter(r => r.id !== cur.id).length
  if (cur.target!.index !== othersIndex) return false
  if (cur.fromColId === col.id) {
    const origIndex = col.records.findIndex(r => r.id === cur.id)
    if (origIndex === othersIndex) return false
  }
  return true
}

function dropLineAtEnd(col: BoardColumn): boolean {
  const cur = drag.active.value
  if (!cur || !isDropTargetCol(col.id)) return false
  const othersCount = col.records.filter(r => r.id !== cur.id).length
  if (cur.target!.index !== othersCount) return false
  if (cur.fromColId === col.id) {
    const origIndex = col.records.findIndex(r => r.id === cur.id)
    if (origIndex === othersCount) return false
  }
  return true
}

// ---------- keyboard reordering (Alt + Arrow keys) ----------

function onCardKeydown(e: KeyboardEvent, rec: Rec, col: BoardColumn, recIndex: number) {
  if (dragDisabled.value || !e.altKey) return
  const targetEl = e.target as Element | null
  if (targetEl?.closest('input, textarea, select')) return
  const refocus = () => void nextTick(() => {
    rootEl.value?.querySelector<HTMLElement>(`[data-board-card="${rec.id}"] [data-board-open]`)?.focus()
  })
  if (e.key === 'ArrowUp') {
    if (recIndex <= 0) return
    e.preventDefault()
    placeCard(rec, col.id, col.id, recIndex - 1)
    refocus()
  } else if (e.key === 'ArrowDown') {
    if (recIndex >= col.records.length - 1) return
    e.preventDefault()
    placeCard(rec, col.id, col.id, recIndex + 1)
    refocus()
  } else if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
    const step = e.key === 'ArrowLeft' ? -1 : 1
    const colIdx = columns.value.findIndex(c => c.id === col.id)
    for (let i = colIdx + step; i >= 0 && i < columns.value.length; i += step) {
      const dest = columns.value[i]!
      if (!canDropInColumn(rec.id, col.id, dest.id)) continue
      e.preventDefault()
      placeCard(rec, col.id, dest.id, null)
      if (!isDesktop.value) stage.value = dest.id
      refocus()
      return
    }
  }
}

function columnSeed(col: BoardColumn): { values?: Rec['values'], due?: Due } | undefined {
  if (byDue.value) {
    const due = dueForBoardColumn(col.id as DueBucket, null, now.value)
    return due ? { due } : undefined
  }
  if (!prop.value || col.id === 'none') return undefined
  return { values: { [prop.value.id]: col.id } }
}

/** «Добавить свойство» without columns: the editor with «Выбор» chosen; the new property becomes this view's columns */
function addProp() {
  const pageId = props.page.id
  const viewId = props.view.id
  propSheets.create(pageId, {
    from: 'board',
    type: 'select',
    onCreate: (p) => {
      if (p.type === 'select') data.updateView(pageId, viewId, { groupBy: p.id })
    }
  })
}

const nextOf = (colId: string) => {
  const idx = columns.value.findIndex(c => c.id === colId)
  if (idx < 0) return undefined
  for (let i = idx + 1; i < columns.value.length; i++) {
    const candidate = columns.value[i]!
    if (!byDue.value || candidate.id !== 'late') return candidate
  }
  return undefined
}

watch(() => shown.value.flatMap(c => c.records.map(r => r.id)), ids => emit('visible-ids', ids), { immediate: true })

const menuFor = (rec: Rec, colId: string): MenuItem[][] => {
  const moves = columns.value
    .filter(c => c.id !== colId && canDropInColumn(rec.id, colId, c.id))
    .map(c => ({ label: `В «${c.name}»`, icon: 'i-lucide-arrow-right', pill: c.color ? { name: c.name, color: c.color } : undefined, onSelect: () => moveTo(rec, c.id) }))
  return [
    [
      { label: 'Открыть', icon: 'i-lucide-arrow-up-right', onSelect: () => peek.peek({ kind: 'record', id: rec.id }) },
      ...(props.readonly ? [] : [{ label: 'Выбрать', icon: 'i-lucide-check-square', onSelect: () => emit('start-select', rec.id) }])
    ],
    ...(moves.length ? [moves] : []),
    [
      actions.favoriteItem(() => rec),
      { label: 'Переместить на другую страницу', icon: 'i-lucide-folder-input', onSelect: () => actions.move([rec.id]) }
    ],
    [
      ...(rec.parentId ? [] : [{ label: 'Сделать шаблоном', icon: 'cer:stamp', onSelect: () => templates.make(rec) }]),
      { label: 'Скопировать название', icon: 'i-lucide-copy', onSelect: () => actions.copy(rec) }
    ],
    [{ label: 'Удалить', icon: 'i-lucide-trash-2', danger: true, onSelect: () => actions.remove([rec.id]) }]
  ]
}
</script>

<template>
  <slot v-if="matches && !shown.length" />
  <div
    v-else-if="!columns.length"
    class="mx-4 mt-4 rounded-card bg-card p-4 text-sm text-toned lg:mx-0"
  >
    <template v-if="readonly">
      На доске пока нет колонок.
    </template>
    <template v-else-if="prop">
      У свойства «{{ prop.name }}» пока нет вариантов для колонок.
    </template>
    <template v-else>
      Разделите записи на колонки по сроку или по вариантам свойства «Выбор».
    </template>
    <div
      v-if="!readonly"
      class="mt-3 flex flex-wrap gap-2"
    >
      <UButton
        class="h-11 lg:h-9"
        @click="data.updateView(page.id, view.id, { groupBy: 'due' })"
      >
        По сроку
      </UButton>
      <UButton
        class="h-11 lg:h-9"
        aria-haspopup="dialog"
        @click="prop ? propSheets.edit(page.id, prop.id, { from: 'view' }) : addProp()"
      >
        {{ prop ? 'Добавить варианты' : 'Добавить свойство' }}
      </UButton>
    </div>
  </div>
  <div
    v-else
    ref="rootEl"
    :class="{ 'select-none': Boolean(drag.active.value) }"
  >
    <!-- Stage strip: single flat pill per stage; pins sticky at top during mobile long-press drag so pills act as drop targets -->
    <div
      v-if="!isDesktop && !matches"
      class="flex flex-wrap items-center gap-x-1.5 gap-y-2 px-4 pt-2.5 pb-1.5 transition-colors"
      :class="drag.active.value?.mode === 'mobile' ? 'sticky top-(--sticky-top,0px) z-20 border-b border-line bg-canvas/95 backdrop-blur-xs' : ''"
      role="tablist"
      aria-label="Колонки"
    >
      <button
        v-for="c in columns"
        :key="c.id"
        type="button"
        role="tab"
        :data-board-pill="c.id"
        :aria-selected="stage === c.id"
        class="hit-y-44 relative inline-flex min-h-9 max-w-full min-w-0 shrink-0 cursor-pointer items-center gap-1.5 rounded-chip px-2.5 text-sm transition-all"
        :class="[
          drag.active.value?.target?.kind === 'pill' && drag.active.value.target.colId === c.id
            ? 'scale-[1.03] bg-accent-soft font-medium text-accent-ink ring-2 ring-accent'
            : stage === c.id
              ? 'bg-elev font-medium shadow-card ring-1 ring-inset ring-line2'
              : 'bg-card active:bg-pressed',
          drag.active.value?.target?.kind === 'pill' && drag.active.value.target.colId === c.id
            ? ''
            : c.tone === 'warn'
              ? 'text-warn'
              : stage === c.id
                ? 'text-highlighted'
                : 'text-toned'
        ]"
        @click="stage = c.id"
      >
        <span
          v-if="c.color"
          class="size-2 shrink-0 rounded-full"
          :style="{ background: `var(--c-${c.color})` }"
          aria-hidden="true"
        />
        <span class="truncate">{{ c.name }}</span>
        <span class="text-xs text-dimmed tabular-nums">{{ c.records.length }}</span>
      </button>
      <template v-if="!byDue && prop && !readonly && !selecting && !drag.active.value">
        <form
          v-if="addingCol"
          class="inline-flex items-center"
          @submit.prevent="submitColumn()"
        >
          <input
            ref="newColInput"
            v-model="newColName"
            type="text"
            placeholder="Новая колонка"
            aria-label="Название новой колонки"
            class="h-9 w-36 rounded-chip bg-elev px-2.5 text-input text-highlighted ring-1 ring-inset ring-accent outline-none placeholder:text-dimmed"
            @keydown.esc.prevent="addingCol = false"
            @blur="newColName.trim() ? submitColumn() : (addingCol = false)"
          >
        </form>
        <button
          v-else
          type="button"
          class="hit-y-44 relative inline-flex h-9 w-11 shrink-0 cursor-pointer items-center justify-center rounded-chip bg-card text-toned transition-colors active:bg-pressed"
          aria-label="Добавить колонку"
          data-board-add-col
          @click="startAddColumn"
        >
          <UIcon
            name="i-lucide-plus"
            class="size-4"
          />
        </button>
      </template>
    </div>

    <div
      ref="scrollerEl"
      class="flex flex-col gap-2 px-4 pt-2 lg:flex-row lg:items-start lg:gap-3 lg:overflow-x-auto lg:overflow-y-hidden lg:overscroll-x-contain lg:px-0 lg:pt-3.5 lg:pb-2"
    >
      <section
        v-for="c in shown"
        :key="c.id"
        :data-board-col="c.id"
        class="flex min-w-0 flex-col gap-2 transition-colors lg:w-68 lg:shrink-0 lg:gap-2 lg:rounded-card lg:p-2"
        :class="isDropTargetCol(c.id) && drag.active.value?.fromColId !== c.id ? 'lg:bg-accent-soft/55 lg:ring-2 lg:ring-inset lg:ring-accent' : 'lg:bg-card/65'"
        :aria-label="`${c.name}, ${c.records.length}`"
      >
        <h3
          class="min-h-6 items-center gap-2 px-1 pb-0.5 text-xs font-medium tracking-wide lg:flex"
          :class="[matches ? 'flex' : 'hidden', c.tone === 'warn' ? 'text-warn' : 'text-toned']"
        >
          <OptionPill
            v-if="c.color"
            :name="c.name"
            :color="c.color"
          />
          <template v-else>
            {{ c.name }}
          </template>
          <span class="font-normal text-dimmed tabular-nums">{{ c.records.length }}</span>
        </h3>

        <div
          v-for="(r, idx) in c.records"
          :key="r.id"
          class="relative"
        >
          <div
            v-if="dropLineBefore(c, idx)"
            data-board-drop-line
            class="pointer-events-none absolute -top-1.25 inset-x-0 z-10 flex items-center"
            aria-hidden="true"
          >
            <span class="-ml-0.5 size-1.5 shrink-0 rounded-full bg-accent" />
            <span class="h-0.5 flex-1 rounded-full bg-accent" />
          </div>
          <article
            :data-board-card="r.id"
            class="raised group/row flex min-h-13.5 flex-wrap items-start rounded-card border py-0.5 pr-1 shadow-card transition-[opacity,border-color,background-color] lg:min-h-0 lg:p-0"
            :class="[
              selecting && selectedIds?.has(r.id) ? 'border-accent bg-sel ring-1 ring-inset ring-accent' : 'border-line bg-elev dark:border-line2',
              drag.active.value?.id === r.id ? 'opacity-35' : '',
              r.id in data.leaving ? 'animate-leave' : '',
              !dragDisabled ? 'select-none [-webkit-touch-callout:none] max-lg:touch-pan-y lg:cursor-grab lg:active:cursor-grabbing' : ''
            ]"
            @pointerdown="e => onCardDown(e, r.id, c.id)"
            @keydown="e => onCardKeydown(e, r, c, idx)"
          >
            <span
              v-if="selecting"
              data-board-no-drag
              class="mt-0.5 shrink-0"
            >
              <CheckBox
                :checked="Boolean(selectedIds?.has(r.id))"
                :label="`Выбрать «${r.text}»`"
                hit="tight"
                @toggle="e => emit('toggle-select', r.id, e.shiftKey)"
              />
            </span>
            <span
              v-else-if="!isInv(r)"
              data-board-no-drag
              class="mt-0.5 shrink-0"
            >
              <RecordMark
                :rec="r"
                :page="page"
                area="tight"
                @toggle="toggle(r)"
              />
            </span>
            <span
              v-else
              class="w-2.5 shrink-0 lg:w-2"
            />
            <div class="flex min-w-0 flex-1 flex-col py-1.25 pr-1 lg:py-1.5">
              <button
                type="button"
                data-board-open
                class="flex min-h-7.5 w-full min-w-0 cursor-pointer flex-col justify-center gap-0.5 py-0.5 text-left wrap-anywhere lg:min-h-8"
                :aria-label="selecting ? `Выбрать «${r.text}»` : `Открыть «${r.text}»`"
                @click="selecting ? emit('toggle-select', r.id, $event.shiftKey) : emit('open', r)"
              >
                <span
                  class="text-record"
                  :class="r.done && !isInv(r) ? 'text-dimmed line-through' : 'text-highlighted'"
                >{{ nb(r.text) }}</span>
                <span
                  v-if="subsOf(r)"
                  class="text-meta text-toned"
                >{{ subsOf(r) }}</span>
              </button>
              <div
                v-if="r.due || hasCardProps(r)"
                data-board-no-drag
                class="flex min-h-7.5 min-w-0 flex-wrap items-center gap-x-2 gap-y-4.5 pt-1 pb-0.5 text-meta text-toned lg:gap-y-1 lg:pt-1 lg:pb-0"
                :class="{ 'pointer-events-none': selecting }"
              >
                <DueButton
                  v-if="r.due"
                  :rec="r"
                  variant="line"
                  :readonly="readonly || selecting"
                  @open-change="open => stockOpen(r.id, open)"
                />
                <template
                  v-for="{ field, stock, qty } in shownProps"
                  :key="field.id"
                >
                  <StockStepper
                    v-if="stock"
                    :page="page"
                    :rec="r"
                    :stock="stock"
                    :readonly="readonly || selecting || (view.stock?.mode === 'buy' && r.id in data.leaving)"
                    :hide-empty="!isDesktop"
                    flush
                    @open-change="stockOpen"
                  />
                  <QuantityChip
                    v-else-if="qty"
                    :page="page"
                    :rec="r"
                    :prop="field"
                    :readonly="readonly || selecting"
                    :hide-empty="!isDesktop"
                    flush
                    @open-change="stockOpen"
                  />
                  <InlinePropChip
                    v-else
                    :page="page"
                    :rec="r"
                    :prop="field"
                    :readonly="readonly || selecting"
                    :hide-empty="!isDesktop"
                    @open-change="stockOpen"
                  />
                </template>
              </div>
            </div>
            <span
              v-if="!readonly && !selecting"
              data-board-no-drag
              class="order-1 pt-0.5 lg:pt-1 lg:pr-1 lg:opacity-0 lg:transition-opacity lg:group-hover/row:opacity-100 lg:group-focus-within/row:opacity-100 lg:has-[[aria-expanded=true]]:opacity-100"
            >
              <ActionMenu
                :items="menuFor(r, c.id)"
                :title="r.text"
                :label="`Действия: ${r.text}`"
              />
            </span>
            <!-- Quick 1-tap next-column action on phone (where only one column is visible); desktop uses direct drag-and-drop & «⋯» -->
            <div
              v-if="!readonly && !selecting && nextOf(c.id)"
              class="order-2 basis-full pb-1 lg:hidden"
              :class="isInv(r) ? 'pl-2.5' : 'pl-9.5'"
            >
              <button
                type="button"
                data-board-no-drag
                class="hit-y-44 relative mt-1.5 inline-flex min-h-8.5 cursor-pointer items-center gap-1.5 text-meta font-medium text-accent-ink"
                @click="moveTo(r, nextOf(c.id)!.id)"
              >
                В «{{ nextOf(c.id)!.name }}»<UIcon
                  name="i-lucide-arrow-right"
                  class="size-3.75"
                />
              </button>
            </div>
          </article>
          <div
            v-if="idx === c.records.length - 1 && dropLineAtEnd(c)"
            data-board-drop-line
            class="pointer-events-none absolute -bottom-1.25 inset-x-0 z-10 flex items-center"
            aria-hidden="true"
          >
            <span class="-ml-0.5 size-1.5 shrink-0 rounded-full bg-accent" />
            <span class="h-0.5 flex-1 rounded-full bg-accent" />
          </div>
        </div>

        <div
          v-if="!c.records.length && dropLineAtEnd(c)"
          data-board-drop-line
          class="pointer-events-none flex items-center py-1"
          aria-hidden="true"
        >
          <span class="-ml-0.5 size-1.5 shrink-0 rounded-full bg-accent" />
          <span class="h-0.5 flex-1 rounded-full bg-accent" />
        </div>

        <p
          v-if="!c.records.length && !dropLineAtEnd(c)"
          class="px-2 pt-2.5 pb-3 text-meta text-toned"
        >
          Нет записей
        </p>

        <AddRow
          v-if="!readonly && !selecting && canAdd && isDesktop && (prop || (byDue && c.id !== 'late'))"
          label="Новая запись"
          :preview="preview"
          class="pt-0.5"
          @add="(text, skipped) => emit('add', text, skipped, columnSeed(c))"
        />
      </section>

      <div
        v-if="!byDue && prop && !readonly && !selecting && !matches && isDesktop"
        class="w-56 shrink-0 pt-1"
      >
        <AddRow
          label="Новая колонка"
          @add="text => submitColumn(text)"
        />
      </div>
    </div>

    <!-- Floating dragged card ghost -->
    <Teleport
      v-if="drag.active.value && draggedRec"
      to="body"
    >
      <div
        data-board-ghost
        class="pointer-events-none fixed top-0 left-0 z-50 rounded-card border border-line2 bg-elev py-1.5 pr-3 shadow-float ring ring-ring"
        :style="ghostStyle"
        aria-hidden="true"
      >
        <div class="flex items-start">
          <span
            v-if="!isInv(draggedRec)"
            class="shrink-0"
          >
            <RecordMark
              :rec="draggedRec"
              :page="page"
              area="tight"
              :tabbable="false"
            />
          </span>
          <div
            class="min-w-0 flex-1 pt-1.5"
            :class="isInv(draggedRec) ? 'pl-3' : ''"
          >
            <div class="truncate text-record text-highlighted">
              {{ nb(draggedRec.text) }}
            </div>
            <div
              v-if="subsOf(draggedRec)"
              class="truncate text-meta text-toned"
            >
              {{ subsOf(draggedRec) }}
            </div>
          </div>
        </div>
      </div>
    </Teleport>
  </div>
</template>
