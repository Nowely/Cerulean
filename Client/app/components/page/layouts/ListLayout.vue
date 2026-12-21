<script setup lang="ts">
// Список: rows, grouped when the view says so. A group caption folds its group («Хлеб и выпечка · 3 ›»), the fold
// is kept per view, and the caption sticks while its rows scroll. A row moves by drag (a long press on a phone,
// the ⋮⋮ handle on desktop), Alt+↑/↓, or «Выше»/«Ниже» for screen readers: a drop into another «Выбор» group sets
// its value, with «Яйца → Овощи и фрукты · Отменить». A long press that lets go without moving opens the row's
// «⋯». A view of ticked records ends with «Очистить купленное». A long page shows its first 100 rows and «Показать
// ещё»: 600 rows at once took seconds to open and to write to on a phone
import { computed, nextTick, ref, useTemplateRef, watch } from 'vue'
import { createReusableTemplate } from '@vueuse/core'
import type { Due, Id, Page, Rec, ViewDef } from '~/domain/types'
import type { RepeatSource } from '~/domain/repeat'
import type { CapturePreview } from '~/composables/useInlineCapture'
import { useDataStore } from '~/stores/data'
import { useNow } from '~/composables/useNow'
import { useNotify } from '~/composables/useNotify'
import { useRecordActions } from '~/composables/useRecordActions'
import { useScreen } from '~/composables/useScreen'
import { useScreenScroll } from '~/composables/useBackLayer'
import { useStockSessions } from '~/composables/useStockSessions'
import { useListTreeHold, type TreeDrop } from '~/composables/useListTreeHold'
import { LIFTED, useDragSort } from '~/composables/useDragSort'
import { hasOpenSwipe } from '~/composables/useSwipe'
import { useViewFolded } from '~/composables/useViewFolded'
import { useFreezeHeader } from '~/composables/useScreenHeader'
import { asListed, computeViewSummary, groupRecords, limitGroups, listGroups, type Group } from '~/domain/views'
import { needsRefill, stockSection } from '~/domain/stock'
import { isListPage, optionOf, pageHasSubitems } from '~/domain/props'
import { count, RECORD_FORMS } from '~/domain/text'
import { canPlaceListRoot, listTree, matchedRows, type TreeMatches } from './listTree'
import RecentDone from './RecentDone.vue'
import ActionMenu from '../../overlay/ActionMenu.vue'
import SectionAdd from '../SectionAdd.vue'
import RecordRow from '../../record/RecordRow.vue'
import RecordHoldMenu from '../../record/RecordHoldMenu.vue'
import OptionPill from '../../common/OptionPill.vue'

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
const notify = useNotify()
const { undoNotice } = useRecordActions()
const now = useNow()
const { isDesktop } = useScreen()
// A date can change a row's group or filter just as a stock edit can. Keep its place until the editor closes.
const { stockSessions, stockOpen: inlineOpen, stockRecords, liveRecords } = useStockSessions(props)
const section = computed(() => stockSection(props.page, props.view))
const groups = computed(() => {
  const result = listGroups(props.page, stockRecords(props.records), props.view, now.value, data.leaving)
  return stockSessions.value.size ? result.map(g => ({ ...g, records: liveRecords(g.records) })) : result
})
const summary = computed(() => {
  if (!props.view.summary) return
  // The extra inventory rows don't change the buy view's totals.
  const roots = groups.value.flatMap(g => g.stock ? g.records.slice(0, g.replenishCount) : g.records)
  const records = props.matches ? matchedRows(roots, props.matches).map(row => row.rec) : roots
  return computeViewSummary(props.page, records, props.view.summary)
})
/** Moves and deletions keep their «Отменить» for 8 s */
const UNDO_MS = 8000

// ---------- folding (local-only so S3 LWW never clobbers remote page schema) ----------

const viewFolded = useViewFolded()
const folded = computed(() => props.matches ? new Set<string>() : viewFolded.get(props.page.id, props.view.id, props.view.folded))
function toggleFold(key: string) {
  viewFolded.toggle(props.page.id, props.view.id, key, props.view.folded)
}

function disableLeaving(el: Element) {
  if (el instanceof HTMLElement) el.inert = true
}
function enableEntering(el: Element) {
  if (el instanceof HTMLElement) el.inert = false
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

// ---------- moving a row ----------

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
const visibleGroups = computed(() => {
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
const [DefineGroup, ListGroup] = createReusableTemplate<{ g: typeof visibleGroups.value[number] }>({ inheritAttrs: false })

function nest(rec: Rec, parent: Rec) {
  if (stockSessions.value.size) return
  const placed = data.placeSubtree(rec.id, parent.id, data.subitemsOf(parent.id).length)
  if (!placed) return
  if (data.settings.folded.includes(`record:${parent.id}`)) data.toggleFolded(`record:${parent.id}`)
  notify(`Вложено в «${parent.text}»`, { label: 'Отменить', run: placed.undo }, UNDO_MS)
}

function outdent(rec: Rec) {
  if (stockSessions.value.size) return
  const parent = rec.parentId ? data.records[rec.parentId] : undefined
  if (!parent) return
  const siblings = parent.parentId ? data.subitemsOf(parent.parentId) : [...data.recordsOf(parent.pageId)].sort((a, b) => a.order - b.order)
  const index = siblings.findIndex(r => r.id === parent.id)
  if (index < 0) return
  const placed = data.placeSubtree(rec.id, parent.parentId, index + 1)
  if (placed) notify(`Вынесено из «${parent.text}»`, { label: 'Отменить', run: placed.undo }, UNDO_MS)
}

/** Puts a row at `index` of a group as the list shows it; a new group or a new sort order says so with «Отменить» */
function undoPlacement(undo: () => 'restored' | 'partial' | 'conflict') {
  const result = undo()
  if (result === 'conflict') notify('Не удалось отменить: записи или порядок изменились.')
  else if (result === 'partial') notify('Отменено частично: более поздние изменения сохранены.')
}
function passive(rec: Rec) {
  return !!section.value && !needsRefill(asListed(rec, data.leaving), section.value)
}
function place(id: Id, to: string, index: number) {
  if (stockSessions.value.size) return
  const rec = data.records[id]
  if (!rec || !canPlaceListRoot(stockGroup.value, rec, to, index, passive)) return
  const done = data.placeRecord(props.page.id, props.view.id, shown.value, id, to, index)
  if (!done) return
  lastPlaced.value = id
  if (done.into) notify(`${rec.text} → ${done.into.label}`, { label: 'Отменить', run: () => undoPlacement(done.undo) }, UNDO_MS)
  else if (done.manual) notify('Порядок: вручную', { label: 'Отменить', run: () => undoPlacement(done.undo) }, UNDO_MS)
}

/**
 * Alt+↑/↓, «Выше»/«Ниже»: one step within the group; past its edge into the next group, at the end nearest to the
 * row. The row keeps the focus when the list draws it in another group
 */
const root = useTemplateRef<HTMLElement>('root')
function shift(rec: Rec, by: -1 | 1) {
  if (props.matches || stockSessions.value.size) return
  const gi = shown.value.findIndex(g => g.records.some(r => r.id === rec.id))
  const g = shown.value[gi]
  if (!g) return
  const focused = document.activeElement
  const i = g.records.findIndex(r => r.id === rec.id)
  const next: Group | undefined = shown.value[gi + by]
  if (i + by >= 0 && i + by < g.records.length) place(rec.id, g.key, i + by)
  else if (next && groupProp.value) place(rec.id, next.key, by < 0 ? next.records.length : 0)
  else return
  if (focused instanceof HTMLElement && focused.matches('[data-row-text]')) {
    void nextTick(() => {
      if (!focused.isConnected) root.value?.querySelector<HTMLElement>(`[data-drag-id="${CSS.escape(rec.id)}"] [data-row-text]`)?.focus()
    })
  }
}

// A long press lifts a row on a phone; desktop drags by the ⋮⋮ handle only, so a slow click still opens the row
const rows = new Map<Id, InstanceType<typeof RecordRow>>()
const drag = useDragSort({
  onDrop: place,
  onPress: id => rows.get(id)?.openMenu(),
  // Groups by date, and a list without groups, take no rows from another group: the row goes back
  accepts: (_id, from, to) => from === to || (!!groupProp.value && from !== stockGroup.value?.key && to !== stockGroup.value?.key),
  disabled: () => !!props.readonly || !!props.selecting || !!props.matches || stockSessions.value.size > 0
})
/** The row's own keys already move it (Alt+↑/↓ on its text), so the list leaves them alone */
function item(id: Id) {
  const b = drag.item(id)
  return { ...b, onKeydown: undefined, onPointerdown: undefined }
}

function rowGroup(id: Id) {
  return visibleGroups.value.find(g => g.rows.some(row => row.rec.id === id))
}

function treeDestination(drop: TreeDrop) {
  if (props.matches || stockSessions.value.size) return null
  const rec = data.records[drop.id]
  const target = data.records[drop.target]
  const group = rowGroup(drop.target)
  const from = rowGroup(drop.id)
  if (!rec || !target || !group || !from || rec.id === target.id || rec.pageId !== props.page.id || target.pageId !== props.page.id) return null
  // The inventory key is neither a select option nor a due bucket. Only reorder its roots.
  if ((from.stock || group.stock) && (from !== group || rec.parentId || target.parentId || drop.zone === 'inside')) return null
  const badDue = !group.stock && props.view.groupBy === 'due' && groupRecords([rec], 'due', props.page, now.value)[0]?.key !== group.key
  if (drop.zone === 'inside') {
    if (!hasSubitems.value) return null
    if (!data.canPlaceSubtree(rec.id, target.id)) return null
    if (from.key !== group.key && !groupProp.value && props.view.groupBy !== 'due') return null
    return { parentId: target.id, index: data.subitemsOf(target.id).filter(r => r.id !== rec.id).length, depth: 1, group, topLevel: false, badDue }
  }
  const visible = group.rows.find(row => row.rec.id === target.id)
  if (!visible) return null
  const left = root.value?.getBoundingClientRect().left ?? 0
  const depth = Math.min(visible.depth, Math.max(0, Math.floor((drop.x - left - 48) / 32)))
  let anchor = target
  for (let d = visible.depth; d > depth; d--) {
    const parent = anchor.parentId && data.records[anchor.parentId]
    if (!parent) return null
    anchor = parent
  }
  const parentId = anchor.parentId
  const topLevel = !rec.parentId && !parentId
  if (topLevel) {
    if (from.key !== group.key && !groupProp.value && props.view.groupBy !== 'due') return null
    const siblings = group.records.filter(r => r.id !== rec.id)
    const at = siblings.findIndex(r => r.id === anchor.id)
    const index = at + (drop.zone === 'after' ? 1 : 0)
    if (at < 0 || !canPlaceListRoot(stockGroup.value, rec, group.key, index, passive)) return null
    return { parentId, index, depth, group, topLevel, badDue }
  }
  if ((from.key !== group.key && !groupProp.value && props.view.groupBy !== 'due') || !data.canPlaceSubtree(rec.id, parentId)) return null
  const siblings = (parentId ? data.subitemsOf(parentId) : group.records).filter(r => r.id !== rec.id)
  const at = siblings.findIndex(r => r.id === anchor.id)
  if (at < 0) return null
  return { parentId, index: at + (drop.zone === 'after' ? 1 : 0), depth, group, topLevel, badDue }
}

function dropTree(drop: TreeDrop) {
  const dest = treeDestination(drop)
  const rec = data.records[drop.id]
  if (!dest || !rec) return
  if (dest.badDue) {
    notify('Нельзя переместить: срок записи не соответствует выбранной группе.')
    return
  }
  if (dest.topLevel) return place(rec.id, dest.group.key, dest.index)
  const previous = rec.parentId ? data.records[rec.parentId] : undefined
  const oldParent = rec.parentId
  const siblings = oldParent ? data.subitemsOf(oldParent) : [...data.recordsOf(rec.pageId)].sort((a, b) => a.order - b.order)
  if (oldParent === dest.parentId && siblings.findIndex(r => r.id === rec.id) === dest.index) return
  const result = data.placeTreeRecord(props.page.id, props.view.id, shown.value, rec.id, dest.parentId, dest.group.key, dest.index, now.value)
  if (!result.ok) {
    if (result.reason === 'due-group') notify('Нельзя переместить: срок записи не соответствует выбранной группе.')
    else if (result.reason === 'order-conflict') notify('Не удалось переместить: порядок записей нельзя сохранить.')
    return
  }
  if (!dest.parentId) lastPlaced.value = rec.id
  if (dest.parentId !== oldParent) {
    const parent = dest.parentId && data.records[dest.parentId]
    if (parent && data.settings.folded.includes(`record:${parent.id}`)) data.toggleFolded(`record:${parent.id}`)
    const message = parent ? `Вложено в «${parent.text}»` : `Вынесено из «${previous?.text ?? ''}»`
    notify(result.manual ? `${message} · порядок: вручную` : message, { label: 'Отменить', run: () => undoPlacement(result.undo) }, UNDO_MS)
  } else if (result.manual) notify('Порядок: вручную', { label: 'Отменить', run: () => undoPlacement(result.undo) }, UNDO_MS)
}

const tree = useListTreeHold({
  disabled: id => !!props.readonly || !!props.selecting || isDesktop.value || hasOpenSwipe() || stockSessions.value.has(id) || id in data.leaving,
  target: drop => !!treeDestination(drop),
  drop: dropTree
})
watch(() => props.selecting, (on) => {
  if (on) {
    drag.cancel()
    tree.close()
  }
})
useFreezeHeader('list-drag', () => Boolean(drag.lifted.value || tree.held.value))
const heldRecord = computed(() => tree.held.value ? data.records[tree.held.value.id] : undefined)
const heldItems = computed(() => tree.held.value ? rows.get(tree.held.value.id)?.holdItems ?? [] : [])
const treeLine = computed(() => {
  const dest = tree.over.value && tree.over.value.zone !== 'inside' ? treeDestination(tree.over.value) : null
  return dest?.badDue ? null : dest
})
const treeHighlight = computed(() => tree.over.value?.zone === 'inside' && !treeDestination(tree.over.value)?.badDue ? tree.over.value.target : null)
watch(() => [props.page.id, props.view.id], tree.close, { flush: 'sync' })
watch(() => heldRecord.value && [heldRecord.value.pageId, heldRecord.value.deletedAt], () => {
  if (tree.held.value && (!heldRecord.value || heldRecord.value.deletedAt || heldRecord.value.pageId !== props.page.id)) tree.close()
})
function openHeld() {
  const rec = heldRecord.value
  tree.close()
  if (rec) emit('open', rec)
}

// ---------- «Очистить купленное» & inline collapsible «Сделано» ----------

const doneOpen = ref(false)
watch([() => props.page.id, () => props.view.id], () => {
  doneOpen.value = false
  lastPlaced.value = undefined
  limit.value = STEP
})
const inlineDone = computed(() => {
  const roots = props.doneRecords ?? []
  return props.matches ? matchedRows(roots, props.matches) : roots.map(rec => ({ rec, depth: 0 }))
})
const inlineDoneLabel = computed(() => props.doneLabel ?? (isListPage(props.page) ? 'Куплено' : 'Сделано'))
const showDoneRows = computed(() => !!props.matches || doneOpen.value)
const doneCount = computed(() => props.repeatSource?.records.length ?? inlineDone.value.length)
const showAllDone = ref(false)
const picking = ref(false)
const childEditing = ref(false)
function setChildEditing(v: boolean) {
  childEditing.value = v
}
watch(() => childEditing.value || picking.value, v => emit('editing', v))
// The desktop add line submits on blur. Keep its draft while using the archive below it.
function keepDraft(event: MouseEvent) {
  if (props.repeatSource && isDesktop.value && root.value?.querySelector('[data-add-line] input:focus')) event.preventDefault()
}
const recent = computed(() => {
  const source = props.repeatSource
  if (!source || !doneOpen.value || !source.records.length) return
  return showAllDone.value ? source.records : source.records.slice(0, 10)
})
watch(recent, (rows) => {
  if (rows) return
  showAllDone.value = false
  picking.value = false
})
const clearMenu = computed(() => {
  // The menu calls back after closing. Never sweep up records completed in the meantime.
  const records = props.repeatSource?.records ?? []
  return [[{
    label: `Очистить все · ${records.length}`,
    icon: 'i-lucide-trash-2',
    danger: true,
    onSelect: () => {
      const ids = new Set(records.map(r => r.id))
      clearDone(props.repeatSource?.records.filter(r => ids.has(r.id)).map(r => r.id) ?? [])
    }
  }]]
})

const visibleIds = computed<Id[]>(() => {
  const out: Id[] = []
  for (const g of visibleGroups.value) {
    for (const row of g.rows) out.push(row.rec.id)
  }
  if (recent.value) {
    for (const rec of recent.value) out.push(rec.id)
  } else if (!props.repeatSource && showDoneRows.value) {
    for (const row of inlineDone.value) out.push(row.rec.id)
  }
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
  <DefineGroup v-slot="{ g }">
    <section
      :aria-label="g.label || undefined"
      v-bind="drag.group(g.key)"
    >
      <h3
        v-if="g.label"
        class="sticky top-(--sticky-top,0px) z-1 flex items-center bg-[var(--row-bg,var(--bg))] transition-[top] duration-200 ease-out"
      >
        <span
          v-if="matches"
          class="flex min-h-8 items-center px-4 pt-2 pb-0.5 text-13 leading-5 font-medium tracking-normal lg:min-h-9 lg:px-0 lg:pt-3 lg:pb-1"
          :class="g.tone === 'warn' ? 'text-warn' : g.stock ? 'text-highlighted' : 'text-toned'"
        >{{ g.label }}</span>
        <button
          v-else
          type="button"
          class="flex min-w-0 cursor-pointer items-center gap-1 pl-4 text-left text-cap leading-5 lg:min-h-9 lg:pl-0"
          :class="[
            g.addable ? 'min-h-11 after:absolute after:inset-0' : 'hit-44 min-h-8 flex-1 pt-2 pr-4 pb-0.5 lg:pt-3 lg:pr-0 lg:pb-1',
            g.tone === 'warn' ? 'text-warn' : drag.joining.value === g.key && !pillOf(g) ? 'text-accent-ink' : 'text-toned hover:text-highlighted'
          ]"
          :aria-expanded="!folded.has(g.key)"
          @click="toggleFold(g.key)"
        >
          <UIcon
            name="i-lucide-chevron-down"
            class="size-3.5 shrink-0 text-dimmed transition-transform duration-150"
            :class="folded.has(g.key) ? '-rotate-90' : ''"
          />
          <!-- As a drop target the pill keeps its colours and takes the accent ring -->
          <OptionPill
            v-if="pillOf(g)"
            :name="g.label"
            :color="pillOf(g)!.color"
            :ring="drag.joining.value === g.key"
            class="mr-0.5"
          />
          <span
            v-else
            class="truncate text-13 tracking-normal"
            :class="{ 'text-highlighted': g.stock && drag.joining.value !== g.key }"
          >{{ g.label }}</span>
          <span class="shrink-0 font-normal text-dimmed tabular-nums">{{ groupSizes.get(g.key) }}</span>
        </button>
        <SectionAdd
          v-if="g.addable"
          :page="page"
          :view="view"
          :group="g"
          :preview="preview"
          @add="(text, skipped, seed) => add(g, text, skipped, seed)"
          @editing="setChildEditing"
        />
        <span
          v-if="g.stock && folded.has(g.key) && g.replenishCount"
          class="pointer-events-none ml-auto shrink-0 pr-4 text-cap font-normal text-toned tabular-nums lg:pr-0"
        >Пополнить {{ g.replenishCount }}</span>
      </h3>
      <Transition
        name="mf3-fold"
        @before-enter="enableEntering"
        @before-leave="disableLeaving"
      >
        <ul v-if="!folded.has(g.key)">
          <li
            v-for="row in g.rows"
            :key="row.rec.id"
            class="relative rounded-chip"
            :class="[LIFTED, { 'opacity-0': tree.held.value?.id === row.rec.id && tree.held.value.offset }]"
            :style="{ paddingLeft: `${row.depth * 32}px` }"
            :data-tree-row="row.rec.id"
            v-bind="readonly || selecting || matches || row.depth ? {} : item(row.rec.id)"
            @pointerdown="tree.down($event, row.rec.id)"
          >
            <span
              v-if="tree.over.value?.target === row.rec.id && treeLine"
              class="pointer-events-none absolute right-2 z-10 h-0.5 rounded-full bg-accent before:absolute before:top-1/2 before:-left-1 before:size-2 before:-translate-y-1/2 before:rounded-full before:bg-accent"
              :class="tree.over.value.zone === 'before' ? 'top-0' : 'bottom-0'"
              :style="{ left: `${44 + treeLine.depth * 32}px` }"
              data-tree-drop-line
            />
            <RecordRow
              :ref="(el) => el ? rows.set(row.rec.id, el as InstanceType<typeof RecordRow>) : rows.delete(row.rec.id)"
              :rec="row.rec"
              :page="page"
              :view="view"
              :in-stock-section="g.stock"
              :readonly="readonly"
              :selectable="!readonly"
              :selecting="selecting"
              :selected="Boolean(selecting && selectedIds?.has(row.rec.id))"
              :reveal="row.rec.addedAt >= (since ?? Number.POSITIVE_INFINITY)"
              :tint="seen !== undefined && row.rec.via === 'chat' && row.rec.addedAt > seen"
              :leaving="row.depth === 0 && row.rec.id in data.leaving"
              :lifted="drag.lifted.value === row.rec.id || tree.held.value?.id === row.rec.id"
              :drop-target="treeHighlight === row.rec.id"
              :grip="isDesktop && !readonly && !selecting && !matches && !row.depth ? drag.handle : undefined"
              :tree-fold="!matches && row.depth < 2"
              :nest-under="!matches && hasSubitems && (!g.stock || row.depth) ? row.previous : undefined"
              :tree-actions="!matches"
              :purchase="row.depth === 0 && !readonly && (!view.from || view.from === 'self')"
              @open="emit('open', row.rec)"
              @select="emit('start-select', row.rec.id)"
              @toggle-select="s => emit('toggle-select', row.rec.id, s)"
              @shift="by => shift(row.rec, by)"
              @nest="parent => nest(row.rec, parent)"
              @outdent="outdent(row.rec)"
              @stock-open="inlineOpen"
              @due-open="inlineOpen"
            />
            <!-- The long press for screen readers (keyboards have Alt+↑/↓ on the row) -->
            <template v-if="!readonly && !selecting && !matches && !row.depth">
              <button
                type="button"
                class="sr-only"
                tabindex="-1"
                @click="shift(row.rec, -1)"
              >
                Выше: {{ row.rec.text }}
              </button>
              <button
                type="button"
                class="sr-only"
                tabindex="-1"
                @click="shift(row.rec, 1)"
              >
                Ниже: {{ row.rec.text }}
              </button>
            </template>
          </li>
        </ul>
      </Transition>
    </section>
  </DefineGroup>
  <div ref="root">
    <h3
      v-if="doneCaption"
      class="flex min-h-8 items-center px-4 pt-2 pb-0.5 text-cap leading-5 text-toned lg:min-h-9 lg:px-0 lg:pt-3 lg:pb-1"
    >
      Сделано
    </h3>
    <ListGroup
      v-for="g in ordinaryGroups"
      :key="g.key"
      :g="g"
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
    <ListGroup
      v-if="stockGroup"
      :g="stockGroup"
    />
    <button
      v-if="hidden > 0"
      type="button"
      class="hit-44 relative mx-2 mt-1 flex h-10 cursor-pointer items-center rounded-item px-3 text-sm text-accent-ink hover:bg-muted active:bg-pressed lg:mx-0 lg:h-9 lg:px-2.5"
      @click="limit += STEP * 2"
    >
      Показать ещё {{ hidden }}
    </button>
    <button
      v-if="clears"
      type="button"
      class="hit-44 relative mx-1.5 mt-1 flex h-10 cursor-pointer items-center rounded-item px-2.5 text-sm text-accent-ink hover:bg-muted active:bg-pressed lg:mx-0 lg:h-9"
      @click="clearDone()"
    >
      {{ isListPage(page) ? 'Очистить купленное' : 'Очистить сделанное' }}
    </button>
    <!-- Collapsible completed section («Сделано» / «Куплено») at the bottom of open checkbox lists -->
    <section
      v-if="doneCount"
      class="mt-2 border-t border-line/70 pt-1.5 lg:mt-3 lg:pt-2"
      :aria-label="`${inlineDoneLabel}: ${doneCount}`"
      data-done-section
      @mousedown="keepDraft"
    >
      <div
        class="flex min-h-8 items-center gap-2 pr-3 pl-4 lg:min-h-9 lg:px-0"
        :class="{ 'sticky top-(--sticky-top,0px) z-1 bg-canvas transition-[top] duration-200 ease-out': recent }"
      >
        <span
          v-if="matches"
          class="flex items-center gap-1.5 text-cap text-toned"
        >
          {{ inlineDoneLabel }}
          <span class="font-normal text-dimmed tabular-nums">{{ doneCount }}</span>
        </span>
        <button
          v-else
          type="button"
          class="hit-44 relative flex min-w-0 cursor-pointer items-center gap-1.5 text-cap text-toned transition-colors hover:text-highlighted"
          :class="{ 'min-h-11': recent }"
          :aria-expanded="showDoneRows"
          data-done-toggle
          @click="doneOpen = !showDoneRows"
        >
          <UIcon
            name="i-lucide-chevron-down"
            class="size-3.5 shrink-0 text-dimmed transition-transform duration-150"
            :class="showDoneRows ? '' : '-rotate-90'"
          />
          <span class="truncate">{{ inlineDoneLabel }}</span>
          <span class="shrink-0 font-normal text-dimmed tabular-nums">
            {{ recent && recent.length < doneCount ? `${recent.length} из ${doneCount}` : doneCount }}
          </span>
        </button>
        <span class="flex-1" />
        <template v-if="recent">
          <button
            type="button"
            class="h-11 shrink-0 cursor-pointer px-1 text-13 font-medium text-accent-ink hover:underline"
            data-repeat-select
            :data-bulk-cancel="picking ? '' : undefined"
            @click="picking = !picking"
          >
            {{ picking ? 'Отмена' : 'Выбрать' }}
          </button>
          <ActionMenu
            v-if="!picking"
            label="Действия с завершёнными записями"
            :title="inlineDoneLabel"
            :items="clearMenu"
          />
        </template>
        <button
          v-else-if="showDoneRows && !matches && !readonly && !selecting"
          type="button"
          class="hit-44 relative cursor-pointer rounded-item px-2 py-1 text-xs text-toned transition-colors hover:bg-hover hover:text-highlighted active:bg-pressed"
          @click="clearDone(inlineDone.map(row => row.rec.id))"
        >
          Очистить
        </button>
      </div>
      <RecentDone
        v-if="recent && repeatSource"
        v-model:picking="picking"
        :source="repeatSource"
        :records="recent"
        @open="emit('open', $event)"
        @more="showAllDone = true"
      />
      <Transition
        v-else
        name="mf3-fold"
        @before-enter="enableEntering"
        @before-leave="disableLeaving"
      >
        <ul
          v-if="showDoneRows"
          class="pt-0.5"
        >
          <li
            v-for="{ rec: r, depth } in inlineDone"
            :key="r.id"
            :style="{ paddingLeft: `${depth * 32}px` }"
          >
            <RecordRow
              :rec="r"
              :page="page"
              :view="doneView ?? view"
              :readonly="readonly"
              :selectable="!readonly"
              :selecting="selecting"
              :selected="Boolean(selecting && selectedIds?.has(r.id))"
              :leaving="r.id in data.leaving"
              @open="emit('open', r)"
              @select="emit('start-select', r.id)"
              @toggle-select="s => emit('toggle-select', r.id, s)"
            />
          </li>
        </ul>
      </Transition>
    </section>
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
    v-if="tree.held.value && heldRecord"
    :title="heldRecord.text"
    :rect="tree.held.value.rect"
    :down="tree.held.value.down"
    :offset="tree.held.value.offset"
    :items="heldItems"
    @close="tree.close()"
    @open="openHeld"
  >
    <RecordRow
      :rec="heldRecord"
      :page="page"
      :view="view"
      :in-stock-section="stockGroup?.rows.some(row => row.rec.id === heldRecord?.id)"
      readonly
    />
  </RecordHoldMenu>
</template>
