<script setup lang="ts">
// Доска. Desktop renders horizontal Kanban columns with full pointer drag-and-drop (across columns and within columns),
// auto-scroll, drop indicators, and Alt+Arrow keyboard reordering. Phone renders one active column with a stage strip
// that pins to the top during long-press drag so cards can drop onto any stage pill or reorder in place.
// Supports both «Выбор» columns and «Срок» (due-date) columns.
import { computed, nextTick, onBeforeUnmount, ref, useTemplateRef, watch } from 'vue'
import type { Due, Id, Page, Rec, ViewDef } from '~/domain/types'
import { useDataStore } from '~/stores/data'
import { useShareStore } from '~/stores/share'
import { useToday } from '~/composables/useNow'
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
import { asListed, boardProp, filterRecords, sortRecords, type Group } from '~/domain/views'
import { DUE_COLUMNS, dueForBoardColumn, type DueBucket } from '~/domain/boardDrag'
import { nb } from '~/domain/text'
import { recordSummary } from '~/domain/summary'
import { isInventoryRecord } from '~/domain/stock'
import RecordMark from '../../common/RecordMark.vue'
import OptionPill from '../../common/OptionPill.vue'
import AddRow from '../../common/AddRow.vue'
import type { MenuItem } from '../../overlay/ActionMenu.vue'
import {
  boardColumnSeed, boardDropLine, buildBoardColumns, canDropInBoardColumn, hasBoardCardProps,
  isDropTargetBoardCol, nextBoardColumn, resolveBoardShownProps, type BoardColumn
} from './boardModel'
import BoardStageStrip from './BoardStageStrip.vue'
import BoardCard from './BoardCard.vue'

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
const share = useShareStore()
const today = useToday()
const { isDesktop } = useScreen()
const notify = useNotify()
const peek = usePeek()
const propSheets = usePropSheets()
const toggleRec = useToggleDone()
const actions = useRecordActions()
const templates = useTemplates()

const rootEl = useTemplateRef<HTMLElement>('rootEl')
const scrollerEl = useTemplateRef<HTMLElement>('scrollerEl')
const ghostEl = useTemplateRef<HTMLElement>('ghostEl')

function isCardReadonly(rec: Rec): boolean {
  return Boolean(props.readonly) || share.isReadonly(rec.pageId)
}

function toggle(rec: Rec) {
  toggleRec(rec, { page: props.page, view: props.view, readonly: isCardReadonly(rec), purchase: true })
}

const byDue = computed(() => props.view.groupBy === 'due')
const prop = computed(() => boardProp(props.page, props.view.groupBy))

/** The column a phone shows */
const stage = ref<string | null>(null)
const { stockSessions, stockOpen, stockRecords, liveRecords } = useStockSessions(props)
const columns = computed<BoardColumn[]>(() => {
  // Bucket using frozen stock/edit snapshots first, then map live records per column (matches ListLayout)
  const list = sortRecords(
    filterRecords(stockRecords(props.records), props.view, data.leaving, today.value, props.page),
    props.view.sort,
    { page: props.page, propId: props.view.sortProp, dir: props.view.sortDir }
  )
  const live = (recs: Rec[]) => stockSessions.value.size ? liveRecords(recs) : recs
  return buildBoardColumns({
    list, live, byDue: byDue.value, prop: prop.value, view: props.view,
    stage: stage.value, isDesktop: isDesktop.value, now: today.value
  })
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
watch([() => props.page.id, byDue, prop, stage, () => props.readonly, isDesktop, today], ([pageId, dueMode, p, col, ro, desk, ts]) => {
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

const shownProps = computed(() => resolveBoardShownProps(props.page, props.view, prop.value?.id))
const isInv = (r: Rec) => isInventoryRecord(props.page, props.view, asListed(r, data.leaving))
const hasCardProps = (r: Rec) => hasBoardCardProps(props.page, r, shownProps.value, {
  isDesktop: isDesktop.value, readonly: isCardReadonly(r), selecting: props.selecting && !isCardReadonly(r)
})

/** Subitems progress summary (independent of due date so subitems never hide the deadline) */
function subsOf(r: Rec): string | null {
  const subs = data.subitemsOf(r.id)
  if (!subs.length) return null
  const s = recordSummary(subs, today.value)
  return s.names ? `${s.lead} · ${s.names}` : s.lead
}

function undoPlacement(undo: () => 'restored' | 'partial' | 'conflict') {
  const result = undo()
  if (result === 'conflict') notify('Не удалось отменить: записи или порядок изменились.')
  else if (result === 'partial') notify('Отменено частично: более поздние изменения сохранены.')
}

function canDropInColumn(recId: Id, fromColId: string, toColId: string): boolean {
  const rec = data.records[recId]
  if (!rec || isCardReadonly(rec)) return false
  return canDropInBoardColumn(columns.value, byDue.value, fromColId, toColId)
}

function placeCard(rec: Rec, fromColId: string, toColId: string, index: number | null) {
  if (isCardReadonly(rec) || !canDropInColumn(rec.id, fromColId, toColId)) return
  if (fromColId === toColId) {
    const col = columns.value.find(c => c.id === fromColId)
    const origIndex = col?.records.findIndex(r => r.id === rec.id) ?? -1
    if (origIndex === index) return
  }
  const dueTarget = byDue.value && fromColId !== toColId
    ? dueForBoardColumn(toColId as DueBucket, rec.due, today.value)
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
  const rec = data.records[recId]
  if (!rec || isCardReadonly(rec) || recId in data.leaving) return
  drag.onCardPointerDown(e, recId, colId)
}
watch(dragDisabled, (off) => {
  if (off) drag.cancel()
})
useFreezeHeader('board-drag', () => Boolean(drag.active.value))

function submitColumn(raw: string) {
  if (!prop.value) return
  const created = data.addPropOption(props.page.id, prop.value.id, raw)
  if (!created) return
  const currentFilter = props.view.selectFilters?.[prop.value.id]
  if (currentFilter?.length && !currentFilter.includes(created.id)) {
    data.updateView(props.page.id, props.view.id, {
      selectFilters: { ...props.view.selectFilters, [prop.value.id]: [...currentFilter, created.id] }
    })
  }
  if (!isDesktop.value) stage.value = created.id
}

const dropLine = computed(() => boardDropLine(drag.active.value, shown.value))
const draggedRec = computed(() => drag.active.value ? data.records[drag.active.value.id] ?? null : null)
const ghostStyle = computed(() => {
  const cur = drag.active.value
  return cur ? { width: `${cur.width}px` } : undefined
})
watch([ghostEl, drag.ghostPos], ([el, pos]) => {
  const cur = drag.active.value
  if (!el || !cur || !pos) return
  el.style.transform = `translate3d(${pos.x - cur.offsetX}px, ${pos.y - cur.offsetY}px, 0) scale(1.02)`
}, { immediate: true, flush: 'post' })

// ---------- keyboard reordering (Alt + Arrow keys) ----------

function onCardKeydown(e: KeyboardEvent, rec: Rec, col: BoardColumn, recIndex: number) {
  if (dragDisabled.value || isCardReadonly(rec) || !e.altKey) return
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

const nextOf = (colId: string) => nextBoardColumn(columns.value, byDue.value, colId)

watch(() => shown.value.flatMap(c => c.records.filter(r => !isCardReadonly(r)).map(r => r.id)), ids => emit('visible-ids', ids), { immediate: true })

const menuFor = (rec: Rec, colId: string): MenuItem[][] => {
  if (isCardReadonly(rec)) return []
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
    <BoardStageStrip
      v-if="!isDesktop && !matches"
      v-model:stage="stage"
      :columns="columns"
      :active-drag="drag.active.value"
      :can-add-col="Boolean(!byDue && prop && !readonly && !selecting)"
      @add-col="submitColumn"
    />

    <div
      ref="scrollerEl"
      class="flex flex-col gap-2 px-4 pt-2 lg:flex-row lg:items-start lg:gap-3 lg:overflow-x-auto lg:overflow-y-hidden lg:overscroll-x-contain lg:px-0 lg:pt-3.5 lg:pb-2"
    >
      <section
        v-for="c in shown"
        :key="c.id"
        :data-board-col="c.id"
        class="flex min-w-0 flex-col gap-2 transition-colors lg:w-68 lg:shrink-0 lg:gap-2 lg:rounded-card lg:p-2"
        :class="isDropTargetBoardCol(drag.active.value, c.id) && drag.active.value?.fromColId !== c.id ? 'lg:bg-accent-soft/55 lg:ring-2 lg:ring-inset lg:ring-accent' : 'lg:bg-card/65'"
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
            v-if="dropLine?.colId === c.id && dropLine.index === idx"
            data-board-drop-line
            class="pointer-events-none absolute -top-1.25 inset-x-0 z-10 flex items-center"
            aria-hidden="true"
          >
            <span class="-ml-0.5 size-1.5 shrink-0 rounded-full bg-accent" />
            <span class="h-0.5 flex-1 rounded-full bg-accent" />
          </div>
          <BoardCard
            :rec="r"
            :page="page"
            :view="view"
            :col-id="c.id"
            :shown-props="shownProps"
            :next-col="nextOf(c.id)"
            :menu-for="menuFor"
            :subs-text="subsOf(r)"
            :inventory="isInv(r)"
            :has-card-props="hasCardProps(r)"
            :leaving="r.id in data.leaving"
            :lifted="drag.active.value?.id === r.id"
            :drag-disabled="dragDisabled || isCardReadonly(r)"
            :readonly="readonly"
            :selecting="selecting"
            :selected="Boolean(selecting && selectedIds?.has(r.id))"
            :is-desktop="isDesktop"
            @pointerdown="(e: PointerEvent) => onCardDown(e, r.id, c.id)"
            @keydown="(e: KeyboardEvent) => onCardKeydown(e, r, c, idx)"
            @open="emit('open', r)"
            @toggle="toggle(r)"
            @toggle-select="s => emit('toggle-select', r.id, s)"
            @move-next="nextOf(c.id) && moveTo(r, nextOf(c.id)!.id)"
            @stock-open="stockOpen"
          />
          <div
            v-if="idx === c.records.length - 1 && dropLine?.colId === c.id && dropLine.index === c.records.length"
            data-board-drop-line
            class="pointer-events-none absolute -bottom-1.25 inset-x-0 z-10 flex items-center"
            aria-hidden="true"
          >
            <span class="-ml-0.5 size-1.5 shrink-0 rounded-full bg-accent" />
            <span class="h-0.5 flex-1 rounded-full bg-accent" />
          </div>
        </div>

        <div
          v-if="!c.records.length && dropLine?.colId === c.id"
          data-board-drop-line
          class="pointer-events-none flex items-center py-1"
          aria-hidden="true"
        >
          <span class="-ml-0.5 size-1.5 shrink-0 rounded-full bg-accent" />
          <span class="h-0.5 flex-1 rounded-full bg-accent" />
        </div>

        <p
          v-if="!c.records.length && dropLine?.colId !== c.id"
          class="px-2 pt-2.5 pb-3 text-meta text-toned"
        >
          Нет записей
        </p>

        <AddRow
          v-if="!readonly && !selecting && canAdd && isDesktop && (prop || (byDue && c.id !== 'late'))"
          label="Новая запись"
          :preview="preview"
          class="pt-0.5"
          @add="(text, skipped) => emit('add', text, skipped, boardColumnSeed(c, byDue, prop, today))"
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
        ref="ghostEl"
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
