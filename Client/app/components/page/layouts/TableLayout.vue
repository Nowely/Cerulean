<script setup lang="ts">
import { computed, nextTick, ref, useTemplateRef, watch } from 'vue'
import type { Id, Page, Rec, ViewDef } from '~/domain/types'
import type { ListedProp } from '~/domain/props'
import { useDataStore } from '~/stores/data'
import { useNow } from '~/composables/useNow'
import { usePropSheets } from '~/composables/usePropSheets'
import { useToggleDone } from '~/composables/useToggleDone'
import { useNotify } from '~/composables/useNotify'
import { computeViewSummary, filterRecords, sortRecords } from '~/domain/views'
import { propList, TYPE_ICONS } from '~/domain/props'
import { count, RECORD_FORMS } from '~/domain/text'
import RecordMark from '../../common/RecordMark.vue'
import AdaptiveOverlay from '../../overlay/AdaptiveOverlay.vue'
import TableCell from './TableCell.vue'
import TableNoteCell from './TableNoteCell.vue'

const props = defineProps<{
  page: Page
  view: ViewDef
  records: Rec[]
  readonly?: boolean
  canAdd?: boolean
  selecting?: boolean
  selectedIds?: Set<Id>
}>()
const emit = defineEmits<{
  'open': [rec: Rec]
  'add': [text: string]
  'toggle-select': [id: Id, shiftKey: boolean]
  'toggle-all': []
  'visible-ids': [ids: Id[]]
}>()
const data = useDataStore()
const now = useNow()
const propSheets = usePropSheets()
const toggleRec = useToggleDone()
const notify = useNotify()

const colMenuKey = ref<string | null>(null)
const adding = ref(false)
const draft = ref('')
const addInput = useTemplateRef<HTMLInputElement>('addInput')

function toggle(rec: Rec) {
  toggleRec(rec, { page: props.page, view: props.view, readonly: props.readonly, purchase: true })
}

function patchView(patch: Partial<ViewDef>) {
  data.updateView(props.page.id, props.view.id, patch)
}

const collecting = computed(() => Boolean(props.view.from && props.view.from !== 'self'))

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

function editColumn(col: ListedProp) {
  colMenuKey.value = null
  if (!col.prop) return
  propSheets.edit(props.page.id, col.prop.id, { from: 'view' })
}

function hideColumn(col: ListedProp) {
  colMenuKey.value = null
  const pageId = props.page.id
  const viewId = props.view.id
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
}

function hideNote() {
  colMenuKey.value = null
  const pageId = props.page.id
  const viewId = props.view.id
  patchView({ noteOff: true })
  notify('Колонка «Заметка» скрыта', {
    label: 'Отменить',
    run: () => data.updateView(pageId, viewId, { noteOff: false })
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
  if (clean) emit('add', clean)
  draft.value = ''
  if (!keepOpen) adding.value = false
  else void nextTick(() => addInput.value?.focus())
}

function cancelAdd() {
  draft.value = ''
  adding.value = false
}

const topRecords = computed(() => sortRecords(
  filterRecords(props.records, props.view, data.leaving, now.value, props.page),
  props.view.sort,
  { page: props.page, propId: props.view.sortProp, dir: props.view.sortDir }
))
const summary = computed(() => computeViewSummary(props.page, topRecords.value, props.view.summary))
const rows = computed(() => {
  const records = topRecords.value
  if (props.view.from && props.view.from !== 'self') return records.map(rec => ({ rec, depth: 0 }))
  const result: { rec: Rec, depth: number }[] = []
  const seen = new Set<string>()
  function visit(rec: Rec, depth: number) {
    if (seen.has(rec.id)) return
    seen.add(rec.id)
    result.push({ rec, depth })
    if (depth >= 2) return
    for (const child of data.subitemsOf(rec.id)) {
      if (child.pageId === props.page.id) visit(child, depth + 1)
    }
  }
  for (const rec of records) visit(rec, 0)
  return result
})
watch(() => rows.value.map(r => r.rec.id), ids => emit('visible-ids', ids), { immediate: true })
watch(() => props.selecting, (on) => {
  if (on) {
    colMenuKey.value = null
    cancelAdd()
  }
})
const allSelected = computed(() => rows.value.length > 0 && rows.value.every(r => props.selectedIds?.has(r.rec.id)))
const cols = computed(() => propList(props.page).filter(p =>
  p.key !== 'note'
  && (p.key !== 'due' || props.view.shown.includes('due'))
  && !(props.view.hiddenCols ?? []).includes(p.key)
))
const showNote = computed(() => !props.view.noteOff)
const totalCols = computed(() => 1 + cols.value.length + (showNote.value ? 1 : 0) + (props.readonly ? 0 : 1))

function width(col: ListedProp): number {
  if (col.key === 'due' || col.type === 'date') return 160
  if (col.type === 'created' || col.type === 'updated') return 148
  if (col.type === 'checkbox') return 108
  if (col.prop?.normProp) return 120
  if (col.prop?.name === 'Количество') return 124
  if (col.type === 'select') return 156
  if (col.type === 'number') return 112
  return 184
}
</script>

<template>
  <div
    class="mt-1 max-w-full overflow-x-auto border-y border-line"
    data-phone-table
  >
    <table
      class="w-full table-fixed border-separate border-spacing-0 text-sm tabular-nums lg:text-15"
      :style="{ minWidth: `${164 + cols.reduce((sum, col) => sum + width(col), 0) + (showNote ? 176 : 0) + (readonly ? 0 : 44)}px` }"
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
          v-if="!readonly"
          style="width: 44px"
        >
      </colgroup>
      <thead>
        <tr class="bg-side text-left text-xs text-toned lg:text-13">
          <th class="sticky left-0 z-10 h-8.5 min-w-38 border-r border-b border-line bg-side p-0 font-medium lg:h-9 lg:min-w-44">
            <button
              v-if="selecting"
              type="button"
              role="checkbox"
              :aria-checked="allSelected"
              aria-label="Выбрать все строки"
              class="flex h-full w-full cursor-pointer items-center gap-2 px-2.5 text-left transition-colors hover:bg-hover hover:text-highlighted"
              @click="emit('toggle-all')"
            >
              <span
                class="flex size-4.5 shrink-0 items-center justify-center rounded-[5px] border transition-colors"
                :class="allSelected ? 'border-accent bg-accent text-on-accent' : 'border-line2 bg-default'"
              >
                <UIcon
                  v-if="allSelected"
                  name="i-lucide-check"
                  class="size-3 stroke-[2.5]"
                />
              </span>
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
            class="h-8.5 border-r border-b border-line bg-side p-0 font-medium lg:h-9"
            :style="{ minWidth: `${width(c)}px` }"
          >
            <AdaptiveOverlay
              v-if="!readonly"
              :open="colMenuKey === c.key"
              :title="c.name"
              width="w-56"
              align="start"
              @update:open="v => colMenuKey = v ? c.key : null"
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
                  class="flex min-h-9.5 w-full cursor-pointer items-center gap-2.5 rounded-chip px-3 text-left text-sm text-highlighted transition-colors hover:bg-hover active:bg-pressed"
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
                  :class="c.prop ? 'mt-1 border-t border-default pt-1' : ''"
                >
                  <button
                    type="button"
                    class="flex min-h-9.5 w-full cursor-pointer items-center gap-2.5 rounded-chip px-3 text-left text-sm text-highlighted transition-colors hover:bg-hover active:bg-pressed"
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
                    class="flex min-h-9.5 w-full cursor-pointer items-center gap-2.5 rounded-chip px-3 text-left text-sm text-highlighted transition-colors hover:bg-hover active:bg-pressed"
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
                    class="flex min-h-9.5 w-full cursor-pointer items-center gap-2.5 rounded-chip px-3 text-left text-sm text-toned transition-colors hover:bg-hover hover:text-highlighted active:bg-pressed"
                    @click="clearSort"
                  >
                    <UIcon
                      name="i-lucide-x"
                      class="size-4 shrink-0"
                    />
                    <span>Сбросить сортировку</span>
                  </button>
                </div>
                <div :class="(c.prop || !collecting) ? 'mt-1 border-t border-default pt-1' : ''">
                  <button
                    type="button"
                    class="flex min-h-9.5 w-full cursor-pointer items-center gap-2.5 rounded-chip px-3 text-left text-sm text-toned transition-colors hover:bg-hover hover:text-highlighted active:bg-pressed"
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
            class="h-8.5 min-w-44 border-r border-b border-line bg-side p-0 font-medium lg:h-9"
          >
            <AdaptiveOverlay
              v-if="!readonly"
              :open="colMenuKey === 'note'"
              title="Заметка"
              width="w-56"
              align="start"
              @update:open="v => colMenuKey = v ? 'note' : null"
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
                  class="flex min-h-9.5 w-full cursor-pointer items-center gap-2.5 rounded-chip px-3 text-left text-sm text-toned transition-colors hover:bg-hover hover:text-highlighted active:bg-pressed"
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
            v-if="!readonly"
            class="h-8.5 border-b border-line bg-side p-0 lg:h-9"
          >
            <button
              type="button"
              class="hit-44 relative mx-auto flex size-8 cursor-pointer items-center justify-center rounded-item text-dimmed transition-colors hover:bg-hover hover:text-highlighted"
              aria-label="Новое свойство"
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
        <tr v-if="!rows.length && (!canAdd || readonly)">
          <td
            :colspan="totalCols"
            class="px-4 py-6 text-center text-meta text-toned"
          >
            Записей нет.
          </td>
        </tr>
        <tr
          v-for="{ rec: r, depth } in rows"
          :key="r.id"
          class="group/trow transition-colors"
          :class="selecting && selectedIds?.has(r.id) ? 'bg-sel' : 'hover:bg-card'"
        >
          <td
            class="sticky left-0 z-10 h-10 border-r border-b border-default p-0 transition-colors lg:h-11"
            :class="[
              selecting && selectedIds?.has(r.id) ? 'bg-sel' : 'bg-canvas group-hover/trow:bg-card',
              { 'group-last/trow:border-b-0': !canAdd || readonly || selecting }
            ]"
          >
            <div
              class="flex w-full min-w-38 items-center lg:min-w-44"
              :style="{ paddingLeft: `${depth * 20}px` }"
            >
              <button
                v-if="selecting"
                type="button"
                role="checkbox"
                :aria-checked="Boolean(selectedIds?.has(r.id))"
                :aria-label="`Выбрать «${r.text}»`"
                class="flex size-9 shrink-0 cursor-pointer items-center justify-center"
                @click="emit('toggle-select', r.id, $event.shiftKey)"
              >
                <span
                  class="flex size-4.5 items-center justify-center rounded-[5px] border transition-colors"
                  :class="selectedIds?.has(r.id) ? 'border-accent bg-accent text-on-accent' : 'border-line2 bg-default'"
                >
                  <UIcon
                    v-if="selectedIds?.has(r.id)"
                    name="i-lucide-check"
                    class="size-3 stroke-[2.5]"
                  />
                </span>
              </button>
              <RecordMark
                v-else
                :rec="r"
                :page="page"
                area="tight"
                @toggle="toggle(r)"
              />
              <button
                type="button"
                class="h-[39px] min-w-0 flex-1 cursor-pointer truncate pr-2 text-left text-highlighted lg:h-[43px]"
                :class="[selecting ? '' : 'hover:underline', { 'text-dimmed line-through': r.done }]"
                @click="selecting ? emit('toggle-select', r.id, $event.shiftKey) : emit('open', r)"
              >
                {{ r.text }}
              </button>
            </div>
          </td>
          <td
            v-for="c in cols"
            :key="c.key"
            class="h-10 border-r border-b border-default p-0 align-middle lg:h-11"
            :class="{ 'group-last/trow:border-b-0': !canAdd || readonly || selecting }"
          >
            <TableCell
              :page="page"
              :rec="r"
              :column="c"
              :readonly="readonly || selecting"
            />
          </td>
          <td
            v-if="showNote"
            class="h-10 border-r border-b border-default px-3 text-toned lg:h-11"
            :class="{ 'group-last/trow:border-b-0': !canAdd || readonly || selecting }"
          >
            <TableNoteCell
              :rec="r"
              :readonly="readonly || selecting"
              @open="selecting ? emit('toggle-select', r.id, false) : emit('open', r)"
            />
          </td>
          <td
            v-if="!readonly"
            class="border-b border-default"
            :class="{ 'group-last/trow:border-b-0': !canAdd || readonly || selecting }"
          />
        </tr>
      </tbody>
      <tfoot v-if="canAdd && !readonly && !selecting">
        <tr class="transition-colors hover:bg-hover">
          <td class="sticky left-0 z-10 h-10 bg-canvas p-0">
            <div
              v-if="adding"
              class="flex h-full min-w-38 items-center px-3 lg:min-w-44"
            >
              <input
                ref="addInput"
                v-model="draft"
                type="text"
                autocomplete="off"
                placeholder="Новая запись…"
                aria-label="Новая запись в таблице"
                class="h-8 w-full bg-transparent text-input text-highlighted outline-none placeholder:text-dimmed lg:text-15"
                @keydown.enter.prevent="commitAdd(true)"
                @keydown.esc.stop="cancelAdd"
                @blur="commitAdd(false)"
              >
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
            class="h-10 cursor-pointer"
            @click="!adding && startAdd()"
          />
        </tr>
      </tfoot>
    </table>
  </div>
  <div
    v-if="summary"
    class="flex items-center justify-between gap-2 px-4 pt-2 pb-1 text-13 text-toned tabular-nums lg:px-0"
    data-view-summary
  >
    <span class="font-medium text-highlighted">{{ summary.label }}</span>
    <span class="text-dimmed">{{ count(summary.count, RECORD_FORMS) }}</span>
  </div>
</template>
