<script setup lang="ts">
import { computed, nextTick, ref, useTemplateRef, watch } from 'vue'
import type { Id, Page, Rec, ViewDef } from '~/domain/types'
import type { ListedProp } from '~/domain/props'
import { useDataStore } from '~/stores/data'
import { useShareStore } from '~/stores/share'
import { useToday } from '~/composables/useNow'
import { usePropSheets } from '~/composables/usePropSheets'
import { useToggleDone } from '~/composables/useToggleDone'
import { useNotify } from '~/composables/useNotify'
import { useInlineCapture, type CapturePreview } from '~/composables/useInlineCapture'
import { useStockSessions } from '~/composables/useStockSessions'
import { asListed, computeViewSummary, filterRecords, sortRecords } from '~/domain/views'
import { isInventoryRecord } from '~/domain/stock'
import { propList, quantityProp, TYPE_ICONS } from '~/domain/props'
import { count, RECORD_FORMS } from '~/domain/text'
import RecordMark from '../../common/RecordMark.vue'
import CheckBox from '../../common/CheckBox.vue'
import CaptureChips from '../../common/CaptureChips.vue'
import AdaptiveOverlay from '../../overlay/AdaptiveOverlay.vue'
import TableCell from './TableCell.vue'
import TableNoteCell from './TableNoteCell.vue'
import { listTree, matchedRows, type TreeMatches } from './listTree'

const props = defineProps<{
  page: Page
  view: ViewDef
  records: Rec[]
  matches?: TreeMatches
  since?: number
  readonly?: boolean
  canAdd?: boolean
  preview?: CapturePreview
  selecting?: boolean
  selectedIds?: Set<Id>
}>()
const emit = defineEmits<{
  'open': [rec: Rec]
  'add': [text: string, skippedProps?: ReadonlySet<Id>]
  'toggle-select': [id: Id, shiftKey: boolean]
  'toggle-all': []
  'visible-ids': [ids: Id[]]
}>()
const data = useDataStore()
const share = useShareStore()
const today = useToday()
const propSheets = usePropSheets()
const toggleRec = useToggleDone()
const notify = useNotify()
const { stockOpen, stockRecords, liveRecords } = useStockSessions(props)

const colMenuKey = ref<string | null>(null)
let pendingColAction: (() => void) | null = null
const adding = ref(false)
let wasAddingOnDown = false
function onFootDown() {
  wasAddingOnDown = adding.value
}
function onFootClick() {
  if (!wasAddingOnDown && !adding.value) void startAdd()
}
const draft = ref('')
const addInput = useTemplateRef<HTMLInputElement>('addInput')
const { chips, skippedProps, drop, staysInside } = useInlineCapture(() => props.preview, draft, addInput)

function rowPage(rec: Rec): Page {
  return collecting.value ? (data.pages[rec.pageId] ?? props.page) : props.page
}
function isInv(rec: Rec): boolean {
  return isInventoryRecord(rowPage(rec), props.view, asListed(rec, data.leaving))
}
function toggle(rec: Rec) {
  toggleRec(rec, { page: rowPage(rec), view: props.view, readonly: props.readonly, purchase: true })
}

function patchView(patch: Partial<ViewDef>) {
  data.updateView(props.page.id, props.view.id, patch)
}

const collecting = computed(() => Boolean(props.view.from && props.view.from !== 'self'))
const showAddProp = computed(() => !props.readonly && !collecting.value)

function isColumnSorted(col: ListedProp): boolean {
  if (collecting.value) return false
  if (col.key === 'due') return !props.view.sortProp && props.view.sort === 'due'
  if (col.prop) return props.view.sortProp === col.prop.id || (!props.view.sortProp && ((col.type === 'created' && props.view.sort === 'created') || (col.type === 'updated' && props.view.sort === 'updated')))
  return false
}

function effectiveColumnDir(col: ListedProp): 'asc' | 'desc' {
  return props.view.sortDir ?? (col.type === 'created' || col.type === 'updated' ? 'desc' : 'asc')
}

function sortColumn(col: ListedProp, dir: 'asc' | 'desc') {
  colMenuKey.value = null
  if (collecting.value) return
  if (col.key === 'due') {
    patchView({ sort: 'due', sortProp: undefined, sortDir: dir })
  } else if (col.prop) {
    patchView({ sort: 'manual', sortProp: col.prop.id, sortDir: dir })
  }
}

function clearSort() {
  colMenuKey.value = null
  patchView({ sort: 'manual', sortProp: undefined, sortDir: undefined })
}

function toggleNameSort() {
  if (props.readonly || collecting.value) return
  if (!props.view.sortProp && props.view.sort === 'name') {
    if (props.view.sortDir === 'desc') patchView({ sort: 'manual', sortDir: undefined })
    else patchView({ sort: 'name', sortDir: 'desc' })
  } else {
    patchView({ sort: 'name', sortProp: undefined, sortDir: 'asc' })
  }
}

function queueColAction(run: () => void) {
  pendingColAction = run
  colMenuKey.value = null
}

function runColAction() {
  const run = pendingColAction
  pendingColAction = null
  run?.()
}

function editColumn(col: ListedProp) {
  if (!col.prop) {
    colMenuKey.value = null
    return
  }
  const propId = col.prop.id
  queueColAction(() => propSheets.edit(props.page.id, propId, { from: 'view' }))
}

function hideColumn(col: ListedProp) {
  const pageId = props.page.id
  const viewId = props.view.id
  queueColAction(() => {
    if (col.key === 'due') {
      const prevShown = [...props.view.shown]
      patchView({ shown: prevShown.filter(k => k !== 'due') })
      notify(`Колонка «${col.name}» скрыта`, {
        label: 'Отменить',
        run: () => data.updateView(pageId, viewId, { shown: prevShown })
      })
      return
    }
    const prevHidden = [...(props.view.hiddenCols ?? [])]
    if (!prevHidden.includes(col.key)) patchView({ hiddenCols: [...prevHidden, col.key] })
    notify(`Колонка «${col.name}» скрыта`, {
      label: 'Отменить',
      run: () => data.updateView(pageId, viewId, { hiddenCols: prevHidden })
    })
  })
}

function hideNote() {
  const pageId = props.page.id
  const viewId = props.view.id
  queueColAction(() => {
    patchView({ noteOff: true })
    notify('Колонка «Заметка» скрыта', {
      label: 'Отменить',
      run: () => data.updateView(pageId, viewId, { noteOff: false })
    })
  })
}

async function startAdd() {
  if (props.readonly || !props.canAdd) return
  adding.value = true
  await nextTick()
  addInput.value?.focus()
}

function commitAdd(keepOpen: boolean) {
  const clean = draft.value.trim()
  if (clean) emit('add', clean, skippedProps.value)
  draft.value = ''
  if (!keepOpen) adding.value = false
  else void nextTick(() => addInput.value?.focus())
}

function cancelAdd() {
  draft.value = ''
  adding.value = false
}

const STEP = 100
const limit = ref(STEP)
watch([() => props.page.id, () => props.view.id], () => {
  limit.value = STEP
})

const topRecords = computed(() => sortRecords(
  filterRecords(stockRecords(props.records), props.view, data.leaving, today.value, props.page),
  props.view.sort,
  { page: props.page, propId: props.view.sortProp, dir: props.view.sortDir }
))
const liveTopRecords = computed(() => liveRecords(topRecords.value))
const rows = computed(() => {
  const records = liveTopRecords.value
  if (collecting.value) return records.map(rec => ({ rec, depth: 0 }))
  if (props.matches) return matchedRows(records, props.matches)
  return listTree(records, id => liveRecords(data.subitemsOf(id).filter(r => r.pageId === props.page.id)), new Set())
})
const visibleRows = computed(() => {
  const list = rows.value
  if (list.length <= limit.value) return list
  const head = list.slice(0, limit.value)
  if (!props.since) return head
  const tail = list.slice(limit.value).filter(r => r.rec.addedAt >= props.since!)
  return tail.length ? [...head, ...tail] : head
})
const hidden = computed(() => rows.value.length - visibleRows.value.length)
const summary = computed(() => props.view.summary && computeViewSummary(
  props.page, props.matches ? rows.value.map(row => row.rec) : liveTopRecords.value, props.view.summary
))
const selectableRows = computed(() => visibleRows.value.filter(r => !share.isReadonly(r.rec.pageId)))
watch(() => selectableRows.value.map(r => r.rec.id), ids => emit('visible-ids', ids), { immediate: true })
watch(() => props.selecting, (on) => {
  if (on) {
    pendingColAction = null
    colMenuKey.value = null
    cancelAdd()
  }
})
const allSelected = computed(() => selectableRows.value.length > 0 && selectableRows.value.every(r => props.selectedIds?.has(r.rec.id)))
const cols = computed(() => propList(props.page).filter(p =>
  p.key !== 'note'
  && (p.key !== 'due' || props.view.shown.includes('due'))
  && !(props.view.hiddenCols ?? []).includes(p.key)
))
const showNote = computed(() => !props.view.noteOff)
const quantityId = computed(() => quantityProp(props.page)?.id)
const totalCols = computed(() => 1 + cols.value.length + (showNote.value ? 1 : 0) + (showAddProp.value ? 1 : 0))

function width(col: ListedProp): number {
  if (col.key === 'due' || col.type === 'date') return 160
  if (col.type === 'created' || col.type === 'updated') return 148
  if (col.type === 'checkbox') return 108
  if (col.prop?.normProp) return 120
  if (col.key === quantityId.value) return 144
  if (col.type === 'select') return 156
  if (col.type === 'number') return 136
  return 184
}
</script>

<template>
  <div
    class="mt-1 max-w-full overflow-x-auto overflow-y-hidden overscroll-x-contain border-y border-line"
    data-phone-table
  >
    <table
      class="w-full table-fixed border-separate border-spacing-0 text-record tabular-nums"
      :style="{ minWidth: `${164 + cols.reduce((sum, col) => sum + width(col), 0) + (showNote ? 176 : 0) + (showAddProp ? 44 : 0)}px` }"
    >
      <colgroup>
        <col>
        <col
          v-for="c in cols"
          :key="c.key"
          :style="{ width: `${width(c)}px` }"
        >
        <col v-if="showNote">
        <col
          v-if="showAddProp"
          style="width: 44px"
        >
      </colgroup>
      <thead>
        <tr class="bg-side text-left text-xs text-toned lg:text-13">
          <th class="sticky left-0 z-10 h-10 min-w-38 border-r border-b border-line bg-side p-0 font-medium lg:h-9 lg:min-w-44">
            <button
              v-if="selecting"
              type="button"
              role="checkbox"
              :aria-checked="allSelected"
              aria-label="Выбрать все строки"
              class="group/chk flex h-full w-full cursor-pointer items-center gap-2 px-2.5 text-left transition-colors hover:bg-hover hover:text-highlighted"
              @click="emit('toggle-all')"
            >
              <CheckBox
                :checked="allSelected"
                static
              />
              <span class="truncate">Название</span>
            </button>
            <button
              v-else
              type="button"
              class="flex h-full w-full cursor-pointer items-center gap-1.5 px-2.5 text-left transition-colors hover:bg-hover hover:text-highlighted disabled:cursor-default disabled:hover:bg-transparent lg:px-3"
              :disabled="readonly || collecting"
              @click="toggleNameSort"
            >
              <UIcon
                name="i-lucide-type"
                class="size-3.5 shrink-0 text-dimmed"
              />
              <span class="truncate">Название</span>
              <UIcon
                v-if="!collecting && !view.sortProp && view.sort === 'name'"
                :name="view.sortDir === 'desc' ? 'i-lucide-arrow-down' : 'i-lucide-arrow-up'"
                class="ml-auto size-3.5 shrink-0 text-accent-ink"
              />
            </button>
          </th>
          <th
            v-for="c in cols"
            :key="c.key"
            class="h-10 border-r border-b border-line bg-side p-0 font-medium lg:h-9"
            :style="{ minWidth: `${width(c)}px` }"
          >
            <AdaptiveOverlay
              v-if="!readonly && !selecting"
              :open="colMenuKey === c.key"
              :title="c.name"
              width="w-56"
              align="start"
              @update:open="v => colMenuKey = v ? c.key : null"
              @closed="runColAction"
            >
              <template #trigger>
                <button
                  type="button"
                  class="flex h-full w-full cursor-pointer items-center gap-1.5 px-2.5 text-left transition-colors hover:bg-hover hover:text-highlighted lg:px-3"
                  :aria-expanded="colMenuKey === c.key"
                  data-table-col
                >
                  <UIcon
                    :name="c.prop?.normProp ? 'i-lucide-package' : TYPE_ICONS[c.type]"
                    class="size-3.5 shrink-0 text-dimmed"
                  />
                  <span class="truncate">{{ c.name }}</span>
                  <UIcon
                    v-if="isColumnSorted(c)"
                    :name="effectiveColumnDir(c) === 'desc' ? 'i-lucide-arrow-down' : 'i-lucide-arrow-up'"
                    class="ml-auto size-3.5 shrink-0 text-accent-ink"
                  />
                </button>
              </template>
              <div class="flex flex-col pb-1">
                <button
                  v-if="c.prop"
                  type="button"
                  class="flex min-h-11 w-full cursor-pointer items-center gap-2.5 rounded-chip px-3 text-left text-sm text-highlighted transition-colors hover:bg-hover active:bg-pressed lg:min-h-9.5"
                  @click="editColumn(c)"
                >
                  <UIcon
                    name="i-lucide-sliders-horizontal"
                    class="size-4 shrink-0 text-toned"
                  />
                  <span>Изменить свойство</span>
                </button>
                <div
                  v-if="!collecting"
                  :class="c.prop ? 'mt-1 border-t border-line pt-1' : ''"
                >
                  <button
                    type="button"
                    class="flex min-h-11 w-full cursor-pointer items-center gap-2.5 rounded-chip px-3 text-left text-sm text-highlighted transition-colors hover:bg-hover active:bg-pressed lg:min-h-9.5"
                    @click="sortColumn(c, 'asc')"
                  >
                    <UIcon
                      name="i-lucide-arrow-up"
                      class="size-4 shrink-0 text-toned"
                    />
                    <span class="min-w-0 flex-1 truncate">По возрастанию</span>
                    <UIcon
                      v-if="isColumnSorted(c) && effectiveColumnDir(c) === 'asc'"
                      name="i-lucide-check"
                      class="size-4 shrink-0 text-accent"
                    />
                  </button>
                  <button
                    type="button"
                    class="flex min-h-11 w-full cursor-pointer items-center gap-2.5 rounded-chip px-3 text-left text-sm text-highlighted transition-colors hover:bg-hover active:bg-pressed lg:min-h-9.5"
                    @click="sortColumn(c, 'desc')"
                  >
                    <UIcon
                      name="i-lucide-arrow-down"
                      class="size-4 shrink-0 text-toned"
                    />
                    <span class="min-w-0 flex-1 truncate">По убыванию</span>
                    <UIcon
                      v-if="isColumnSorted(c) && effectiveColumnDir(c) === 'desc'"
                      name="i-lucide-check"
                      class="size-4 shrink-0 text-accent"
                    />
                  </button>
                  <button
                    v-if="isColumnSorted(c)"
                    type="button"
                    class="flex min-h-11 w-full cursor-pointer items-center gap-2.5 rounded-chip px-3 text-left text-sm text-toned transition-colors hover:bg-hover hover:text-highlighted active:bg-pressed lg:min-h-9.5"
                    @click="clearSort"
                  >
                    <UIcon
                      name="i-lucide-x"
                      class="size-4 shrink-0"
                    />
                    <span>Сбросить сортировку</span>
                  </button>
                </div>
                <div :class="(c.prop || !collecting) ? 'mt-1 border-t border-line pt-1' : ''">
                  <button
                    type="button"
                    class="flex min-h-11 w-full cursor-pointer items-center gap-2.5 rounded-chip px-3 text-left text-sm text-toned transition-colors hover:bg-hover hover:text-highlighted active:bg-pressed lg:min-h-9.5"
                    @click="hideColumn(c)"
                  >
                    <UIcon
                      name="i-lucide-eye-off"
                      class="size-4 shrink-0"
                    />
                    <span>Скрыть в таблице</span>
                  </button>
                </div>
              </div>
            </AdaptiveOverlay>
            <span
              v-else
              class="flex h-full items-center gap-1.5 px-2.5 lg:px-3"
            >
              <UIcon
                :name="c.prop?.normProp ? 'i-lucide-package' : TYPE_ICONS[c.type]"
                class="size-3.5 shrink-0 text-dimmed"
              />
              <span class="truncate">{{ c.name }}</span>
            </span>
          </th>
          <th
            v-if="showNote"
            class="h-10 min-w-44 border-r border-b border-line bg-side p-0 font-medium lg:h-9"
          >
            <AdaptiveOverlay
              v-if="!readonly && !selecting"
              :open="colMenuKey === 'note'"
              title="Заметка"
              width="w-56"
              align="start"
              @update:open="v => colMenuKey = v ? 'note' : null"
              @closed="runColAction"
            >
              <template #trigger>
                <button
                  type="button"
                  class="flex h-full w-full cursor-pointer items-center gap-1.5 px-2.5 text-left transition-colors hover:bg-hover hover:text-highlighted lg:px-3"
                  :aria-expanded="colMenuKey === 'note'"
                >
                  <UIcon
                    name="i-lucide-text"
                    class="size-3.5 shrink-0 text-dimmed"
                  />
                  <span class="truncate">Заметка</span>
                </button>
              </template>
              <div class="flex flex-col pb-1">
                <button
                  type="button"
                  class="flex min-h-11 w-full cursor-pointer items-center gap-2.5 rounded-chip px-3 text-left text-sm text-toned transition-colors hover:bg-hover hover:text-highlighted active:bg-pressed lg:min-h-9.5"
                  @click="hideNote"
                >
                  <UIcon
                    name="i-lucide-eye-off"
                    class="size-4 shrink-0"
                  />
                  <span>Скрыть в таблице</span>
                </button>
              </div>
            </AdaptiveOverlay>
            <span
              v-else
              class="inline-flex h-full items-center gap-1.5 px-2.5 lg:px-3"
            >
              <UIcon
                name="i-lucide-text"
                class="size-3.5 shrink-0 text-dimmed"
              />
              Заметка
            </span>
          </th>
          <th
            v-if="showAddProp"
            class="h-10 border-b border-line bg-side p-0 lg:h-9"
          >
            <button
              type="button"
              class="flex h-full w-full cursor-pointer items-center justify-center text-dimmed transition-colors hover:bg-hover hover:text-highlighted active:bg-pressed disabled:cursor-default disabled:opacity-40 disabled:hover:bg-transparent"
              aria-label="Новое свойство"
              :disabled="selecting"
              @click="propSheets.create(page.id, { from: 'view' })"
            >
              <UIcon
                name="i-lucide-plus"
                class="size-4.5"
              />
            </button>
          </th>
        </tr>
      </thead>
      <tbody>
        <tr
          v-for="{ rec: r, depth } in visibleRows"
          :key="r.id"
          class="group/trow transition-colors"
          :class="[selecting && !share.isReadonly(r.pageId) && selectedIds?.has(r.id) ? 'bg-sel' : 'hover:bg-card', { 'animate-leave': r.id in data.leaving }]"
        >
          <td
            class="sticky left-0 z-10 h-11 border-r border-b border-line p-0 transition-colors lg:h-10"
            :class="[
              selecting && !share.isReadonly(r.pageId) && selectedIds?.has(r.id) ? 'bg-sel' : 'bg-canvas group-hover/trow:bg-card',
              { 'group-last/trow:border-b-0': !canAdd || readonly || selecting }
            ]"
          >
            <div
              class="flex h-[43px] w-full min-w-38 items-center overflow-hidden lg:h-[39px] lg:min-w-44"
              :style="{ paddingLeft: `${depth * 20}px` }"
            >
              <CheckBox
                v-if="selecting && !share.isReadonly(r.pageId)"
                :checked="Boolean(selectedIds?.has(r.id))"
                :label="`Выбрать «${r.text}»`"
                hit="tight"
                @toggle="e => emit('toggle-select', r.id, e.shiftKey)"
              />
              <RecordMark
                v-else-if="!isInv(r)"
                :rec="r"
                :page="rowPage(r)"
                :readonly="readonly || share.isReadonly(r.pageId)"
                area="tight"
                @toggle="toggle(r)"
              />
              <span
                v-else
                class="w-3 shrink-0"
              />
              <button
                type="button"
                class="h-[43px] min-w-0 flex-1 cursor-pointer truncate pr-2 text-left text-highlighted lg:h-[39px]"
                :class="[selecting && !share.isReadonly(r.pageId) ? '' : 'hover:underline', { 'text-dimmed line-through': r.done && !isInv(r) }]"
                @click="selecting && !share.isReadonly(r.pageId) ? emit('toggle-select', r.id, $event.shiftKey) : emit('open', r)"
              >
                {{ r.text }}
              </button>
            </div>
          </td>
          <td
            v-for="c in cols"
            :key="c.key"
            class="h-11 border-r border-b border-line p-0 align-middle lg:h-10"
            :class="{ 'group-last/trow:border-b-0': !canAdd || readonly || selecting }"
          >
            <TableCell
              :page="page"
              :rec="r"
              :column="c"
              :readonly="readonly || share.isReadonly(r.pageId) || selecting || (collecting && c.key !== 'due' && r.pageId !== page.id) || (view.stock?.mode === 'buy' && c.key === view.stock.amountProp && r.id in data.leaving)"
              @open-change="open => stockOpen(r.id, open)"
            />
          </td>
          <td
            v-if="showNote"
            class="h-11 border-r border-b border-line px-3 text-toned lg:h-10"
            :class="{ 'group-last/trow:border-b-0': !canAdd || readonly || selecting }"
          >
            <TableNoteCell
              :rec="r"
              :readonly="readonly || share.isReadonly(r.pageId) || selecting"
              @open="selecting && !share.isReadonly(r.pageId) ? emit('toggle-select', r.id, false) : emit('open', r)"
              @open-change="open => stockOpen(r.id, open)"
            />
          </td>
          <td
            v-if="showAddProp"
            class="border-b border-line"
            :class="{ 'group-last/trow:border-b-0': !canAdd || readonly || selecting }"
          />
        </tr>
      </tbody>
      <tfoot v-if="canAdd && !readonly && !selecting">
        <tr class="group/tfoot transition-colors hover:bg-hover">
          <td class="sticky left-0 z-10 h-11 bg-canvas p-0 transition-colors group-hover/tfoot:bg-hover lg:h-10">
            <div
              v-if="adding"
              class="flex min-h-11 flex-col justify-center px-3 lg:min-h-10"
              @focusout="!staysInside($event) && commitAdd(false)"
              @keydown.esc.stop="cancelAdd"
            >
              <input
                ref="addInput"
                v-model="draft"
                type="text"
                autocomplete="off"
                placeholder="Новая запись…"
                aria-label="Новая запись в таблице"
                class="h-8 w-full bg-transparent text-input text-highlighted outline-none placeholder:text-dimmed lg:text-15"
                @keydown.enter="!$event.isComposing && commitAdd(true)"
              >
              <CaptureChips
                :chips="chips"
                class="pt-1 pb-2"
                @drop="drop"
              />
            </div>
            <button
              v-else
              type="button"
              class="flex h-full w-full min-w-38 cursor-pointer items-center gap-2 px-3 text-left text-13 text-toned transition-colors hover:text-highlighted lg:min-w-44"
              data-table-add-row
              @click="startAdd"
            >
              <UIcon
                name="i-lucide-plus"
                class="size-4 shrink-0"
              />
              <span>Новая запись</span>
            </button>
          </td>
          <td
            v-if="totalCols > 1"
            :colspan="totalCols - 1"
            class="h-11 cursor-pointer lg:h-10"
            @pointerdown="onFootDown"
            @click="onFootClick"
          />
        </tr>
      </tfoot>
    </table>
  </div>
  <button
    v-if="hidden > 0"
    type="button"
    class="hit-44 relative mx-2 mt-1 flex h-10 cursor-pointer items-center rounded-item px-3 text-sm text-accent-ink hover:bg-hover active:bg-pressed lg:mx-0 lg:h-9 lg:px-2.5"
    @click="limit += STEP * 2"
  >
    Показать ещё {{ hidden }}
  </button>
  <slot v-if="!rows.length" />
  <div
    v-if="summary"
    class="flex items-center justify-between gap-2 px-4 pt-2 pb-1 text-13 text-toned tabular-nums lg:px-0"
    data-view-summary
  >
    <span class="font-medium text-highlighted">{{ summary.label }}</span>
    <span class="text-dimmed">{{ count(summary.count, RECORD_FORMS) }}</span>
  </div>
</template>
