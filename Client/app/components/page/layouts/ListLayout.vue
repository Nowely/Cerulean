<script setup lang="ts">
// Список: rows, grouped when the view says so. A group caption folds its group («Хлеб и выпечка · 3 ›»), the fold
// is kept per view, and the caption sticks while its rows scroll. A row moves by drag (a long press on a phone,
// the ⋮⋮ handle on desktop), Alt+↑/↓, or «Выше»/«Ниже» for screen readers: a drop into another «Выбор» group sets
// its value, with «Яйца → Овощи и фрукты · Отменить». A long press that lets go without moving opens the row's
// «⋯». A view of ticked records ends with «Очистить купленное». A long page shows its first 100 rows and «Показать
// ещё»: 600 rows at once took seconds to open and to write to on a phone
import { computed, ref, useTemplateRef, watch } from 'vue'
import type { Due, Id, Page, Rec, ViewDef } from '~/domain/types'
import type { RepeatSource } from '~/domain/repeat'
import type { CapturePreview } from '~/composables/useInlineCapture'
import { useDataStore } from '~/stores/data'
import { useToday } from '~/composables/useNow'
import { useRecordActions } from '~/composables/useRecordActions'
import { useScreen } from '~/composables/useScreen'
import { useScreenScroll } from '~/composables/useBackLayer'
import { useStockSessions } from '~/composables/useStockSessions'
import { useViewFolded } from '~/composables/useViewFolded'
import { computeViewSummary, limitGroups, listGroups, type Group } from '~/domain/views'
import { stockSection } from '~/domain/stock'
import { isListPage, optionOf, pageHasSubitems } from '~/domain/props'
import { count, RECORD_FORMS } from '~/domain/text'
import { listTree, matchedRows, type TreeMatches, type VisibleListGroup } from './listTree'
import { useListDrag } from './useListDrag'
import ListGroupSection from './ListGroupSection.vue'
import ListDoneSection from './ListDoneSection.vue'
import SectionAdd from '../SectionAdd.vue'
import RecordRow from '../../record/RecordRow.vue'
import RecordHoldMenu from '../../record/RecordHoldMenu.vue'

const props = defineProps<{
  page: Page
  view: ViewDef
  records: Rec[]
  preview?: CapturePreview
  canAdd?: boolean
  /** Completed records folded quietly at the bottom of an open checkbox list view */
  doneRecords?: Rec[]
  repeatSource?: RepeatSource
  /** Canonical done view used to render completed rows without legacy stock chrome */
  doneView?: ViewDef
  /** Caption for the collapsible completed section («Сделано» or «Куплено») */
  doneLabel?: string
  matches?: TreeMatches
  /** The page was opened then: rows written since always show */
  since?: number
  readonly?: boolean
  /** When the page was opened before this visit: records written from elsewhere after it take the fresh tint */
  seen?: number
  /** Page multi-select mode is active */
  selecting?: boolean
  selectedIds?: Set<Id>
}>()
type AddSeed = { values?: Rec['values'], due?: Due, stockUnits?: Rec['stockUnits'] }
const emit = defineEmits<{
  'open': [rec: Rec]
  'add': [text: string, skippedProps?: ReadonlySet<Id>, seed?: AddSeed]
  'editing': [open: boolean]
  'start-select': [id: Id]
  'toggle-select': [id: Id, shiftKey: boolean]
  'visible-ids': [ids: Id[]]
}>()

const data = useDataStore()
const { undoNotice } = useRecordActions()
const today = useToday()
const { isDesktop } = useScreen()
// A date can change a row's group or filter just as a stock edit can. Keep its place until the editor closes.
const { stockSessions, stockOpen: inlineOpen, stockRecords, liveRecords } = useStockSessions(props)
const section = computed(() => stockSection(props.page, props.view))
const groups = computed(() => {
  const result = listGroups(props.page, stockRecords(props.records), props.view, today.value, data.leaving)
  return stockSessions.value.size ? result.map(g => ({ ...g, records: liveRecords(g.records) })) : result
})
const summary = computed(() => {
  if (!props.view.summary) return
  // The extra inventory rows don't change the buy view's totals.
  const roots = groups.value.flatMap(g => g.stock ? g.records.slice(0, g.replenishCount) : g.records)
  const records = props.matches ? matchedRows(roots, props.matches).map(row => row.rec) : roots
  return computeViewSummary(props.page, records, props.view.summary)
})

// ---------- folding (local-only so S3 LWW never clobbers remote page schema) ----------

const viewFolded = useViewFolded()
const folded = computed(() => props.matches ? new Set<string>() : viewFolded.get(props.page.id, props.view.id, props.view.folded))
function toggleFold(key: string) {
  viewFolded.toggle(props.page.id, props.view.id, key, props.view.folded)
}

// ---------- long pages ----------

const STEP = 100
const currentScroll = useScreenScroll()
const entry = props.readonly ? undefined : currentScroll()
const limit = ref(entry?.listLimit ?? STEP)
watch(limit, (n) => {
  if (entry) entry.listLimit = n
})
const total = computed(() => groups.value.reduce((n, g) => n + g.records.length, 0))
const lastPlaced = ref<Id>()
const shown = computed(() => total.value <= limit.value
  ? groups.value
  : limitGroups(groups.value, limit.value, props.since, lastPlaced.value))
const hidden = computed(() => total.value - shown.value.reduce((n, g) => n + g.records.length, 0))
/** An ungrouped view of ticked records names itself above its rows: «Сделано» (v23); Покупки keeps its own words */
const doneCaption = computed(() => !isListPage(props.page) && total.value > 0 && groups.value.length === 1 && !groups.value[0]!.label
  && props.view.filter.some(r => r.field === 'done' && r.value === true))

watch([() => props.page.id, () => props.view.id], () => {
  lastPlaced.value = undefined
  limit.value = STEP
})

// ---------- grouping & drag coordinator ----------

/** The «Выбор» property the view groups by: dropping into its group sets the value */
const groupProp = computed(() => props.page.props.find(p => p.id === props.view.groupBy && p.type === 'select'))
/** A group of an option has its pill as the caption (v23); «Без отдела» stays a plain caption */
const pillOf = (g: Group) => optionOf(groupProp.value, g.stock || g.key === 'none' ? null : g.key)
const groupSizes = computed(() => new Map(groups.value.map(g => [g.key, g.records.length])))
const canAddHere = computed(() => props.canAdd && !props.readonly && !props.selecting && !props.matches && props.view.stock?.mode !== 'stock')
const emptyOptions = computed(() => groupProp.value?.options?.filter(o => !groupSizes.value.has(o.id)) ?? [])

function add(group: Group | undefined, text: string, skippedProps?: ReadonlySet<Id>, seed?: AddSeed) {
  const key = group?.key ?? (groupProp.value && seed?.values?.[groupProp.value.id])
  if (typeof key === 'string' && folded.value.has(key)) toggleFold(key)
  emit('add', text, skippedProps, seed)
}

const hasSubitems = computed(() => pageHasSubitems(props.page, data.liveRecords))
const visibleGroups = computed<VisibleListGroup[]>(() => {
  const foldedRecords = new Set(data.settings.folded)
  return shown.value.filter(g => !props.matches || g.records.length).map(g => ({
    ...g,
    addable: canAddHere.value && !!(g.stock || pillOf(g)),
    rows: props.matches
      ? matchedRows(g.records, props.matches)
      : folded.value.has(g.key) ? [] : listTree(g.records, data.subitemsOf, foldedRecords)
  }))
})
const ordinaryGroups = computed(() => visibleGroups.value.filter(g => !g.stock))
const stockGroup = computed(() => visibleGroups.value.find(g => g.stock))

const root = useTemplateRef<HTMLElement>('root')
const hasFocusedAddLine = () => Boolean(root.value?.querySelector('[data-add-line] input:focus'))

const controller = useListDrag({
  page: () => props.page,
  view: () => props.view,
  readonly: () => props.readonly,
  selecting: () => props.selecting,
  matches: () => props.matches,
  isDesktop: () => isDesktop.value,
  now: () => today.value,
  root,
  shown,
  visibleGroups,
  stockGroup,
  groupProp,
  section,
  hasSubitems,
  stockSessions,
  onPlaced: (id) => {
    lastPlaced.value = id
  },
  onOpen: rec => emit('open', rec)
})

// ---------- editing state, visible IDs & clearing done ----------

const picking = ref(false)
const childEditing = ref(false)
function setChildEditing(v: boolean) {
  childEditing.value = v
}
watch(() => childEditing.value || picking.value, v => emit('editing', v))

const doneCount = computed(() =>
  props.repeatSource?.records.length
  ?? (props.matches ? matchedRows(props.doneRecords ?? [], props.matches).length : (props.doneRecords?.length ?? 0))
)
const doneVisibleIds = ref<Id[]>([])
const visibleIds = computed<Id[]>(() => {
  const out: Id[] = []
  for (const g of visibleGroups.value) {
    for (const row of g.rows) out.push(row.rec.id)
  }
  out.push(...doneVisibleIds.value)
  return out
})
watch(visibleIds, ids => emit('visible-ids', ids), { immediate: true })

const clears = computed(() => !section.value && !props.matches && !props.readonly && !props.selecting && props.page.hasDone
  && props.view.filter.some(r => r.field === 'done' && r.value === true) && groups.value.some(g => g.records.some(r => r.done)))
/** Instant, to Корзина, with «Отменить» (medium weight: several records at once, nothing lost) */
function clearDone(ids?: Id[]) {
  const done = ids ? data.clearDoneIds(ids) : data.clearDone(props.page.id, props.view.id)
  if (done.count) undoNotice(`${count(done.count, RECORD_FORMS)} в Корзине`, done.undo)
}
</script>

<template>
  <div ref="root">
    <h3
      v-if="doneCaption"
      class="flex min-h-8 items-center px-4 pt-2 pb-0.5 text-cap leading-5 text-toned lg:min-h-9 lg:px-0 lg:pt-3 lg:pb-1"
    >
      Сделано
    </h3>
    <ListGroupSection
      v-for="g in ordinaryGroups"
      :key="g.key"
      :group="g"
      :page="page"
      :view="view"
      :group-size="groupSizes.get(g.key)"
      :pill="pillOf(g)"
      :folded="folded.has(g.key)"
      :has-subitems="hasSubitems"
      :matches="matches"
      :preview="preview"
      :readonly="readonly"
      :since="since"
      :seen="seen"
      :selecting="selecting"
      :selected-ids="selectedIds"
      :is-desktop="isDesktop"
      :controller="controller"
      @toggle-fold="toggleFold"
      @add="add"
      @editing="setChildEditing"
      @open="emit('open', $event)"
      @start-select="emit('start-select', $event)"
      @toggle-select="(id, shift) => emit('toggle-select', id, shift)"
      @inline-open="inlineOpen"
    />
    <slot
      v-if="!total && !doneCount"
      name="empty"
    />
    <SectionAdd
      v-if="canAddHere && emptyOptions.length"
      :page="page"
      :view="view"
      :options="emptyOptions"
      :preview="preview"
      @add="(text, skipped, seed) => add(undefined, text, skipped, seed)"
      @editing="setChildEditing"
    />
    <slot name="after-active" />
    <ListGroupSection
      v-if="stockGroup"
      :group="stockGroup"
      :page="page"
      :view="view"
      :group-size="groupSizes.get(stockGroup.key)"
      :pill="pillOf(stockGroup)"
      :folded="folded.has(stockGroup.key)"
      :has-subitems="hasSubitems"
      :matches="matches"
      :preview="preview"
      :readonly="readonly"
      :since="since"
      :seen="seen"
      :selecting="selecting"
      :selected-ids="selectedIds"
      :is-desktop="isDesktop"
      :controller="controller"
      @toggle-fold="toggleFold"
      @add="add"
      @editing="setChildEditing"
      @open="emit('open', $event)"
      @start-select="emit('start-select', $event)"
      @toggle-select="(id, shift) => emit('toggle-select', id, shift)"
      @inline-open="inlineOpen"
    />
    <button
      v-if="hidden > 0"
      type="button"
      class="hit-44 relative mx-2 mt-1 flex h-10 cursor-pointer items-center rounded-item px-3 text-sm text-accent-ink hover:bg-hover active:bg-pressed lg:mx-0 lg:h-9 lg:px-2.5"
      @click="limit += STEP * 2"
    >
      Показать ещё {{ hidden }}
    </button>
    <button
      v-if="clears"
      type="button"
      class="hit-44 relative mx-1.5 mt-1 flex h-10 cursor-pointer items-center rounded-item px-2.5 text-sm text-accent-ink hover:bg-hover active:bg-pressed lg:mx-0 lg:h-9"
      @click="clearDone()"
    >
      {{ isListPage(page) ? 'Очистить купленное' : 'Очистить сделанное' }}
    </button>
    <ListDoneSection
      v-model:picking="picking"
      :page="page"
      :view="view"
      :done-records="doneRecords"
      :repeat-source="repeatSource"
      :done-view="doneView"
      :done-label="doneLabel"
      :matches="matches"
      :readonly="readonly"
      :selecting="selecting"
      :selected-ids="selectedIds"
      :is-desktop="isDesktop"
      :has-focused-add-line="hasFocusedAddLine"
      @open="emit('open', $event)"
      @start-select="emit('start-select', $event)"
      @toggle-select="(id, shift) => emit('toggle-select', id, shift)"
      @clear-done="clearDone"
      @visible-ids="ids => (doneVisibleIds = ids)"
    />
    <div
      v-if="summary"
      class="mt-2 flex items-center justify-between gap-2 border-t border-line px-4 pt-2.5 pb-1 text-13 text-toned tabular-nums lg:px-0"
      data-view-summary
    >
      <span class="font-medium text-highlighted">{{ summary.label }}</span>
      <span class="text-dimmed">{{ count(summary.count, RECORD_FORMS) }}</span>
    </div>
  </div>
  <RecordHoldMenu
    v-if="controller.tree.held.value && controller.heldRecord.value"
    :title="controller.heldRecord.value.text"
    :rect="controller.tree.held.value.rect"
    :down="controller.tree.held.value.down"
    :offset="controller.tree.held.value.offset"
    :items="controller.heldItems.value"
    @close="controller.tree.close()"
    @open="controller.openHeld"
  >
    <RecordRow
      :rec="controller.heldRecord.value"
      :page="page"
      :view="view"
      :in-stock-section="stockGroup?.rows.some(row => row.rec.id === controller.heldRecord.value?.id)"
      readonly
    />
  </RecordHoldMenu>
</template>
