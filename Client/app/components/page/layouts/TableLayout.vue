<script setup lang="ts">
import { computed, nextTick, ref, useTemplateRef } from 'vue'
import type { Page, Rec, ViewDef } from '~/domain/types'
import type { ListedProp } from '~/domain/props'
import { useDataStore } from '~/stores/data'
import { useNow } from '~/composables/useNow'
import { usePropSheets } from '~/composables/usePropSheets'
import { useNotify } from '~/composables/useNotify'
import { filterRecords, sortRecords } from '~/domain/views'
import { propList, TYPE_ICONS } from '~/domain/props'
import RecordMark from '../../common/RecordMark.vue'
import AdaptiveOverlay from '../../overlay/AdaptiveOverlay.vue'
import TableCell from './TableCell.vue'
import TableNoteCell from './TableNoteCell.vue'

const props = defineProps<{ page: Page, view: ViewDef, records: Rec[], readonly?: boolean, canAdd?: boolean }>()
const emit = defineEmits<{ open: [rec: Rec], add: [text: string] }>()
const data = useDataStore()
const now = useNow()
const propSheets = usePropSheets()
const notify = useNotify()

const colMenuKey = ref<string | null>(null)
const adding = ref(false)
const draft = ref('')
const addInput = useTemplateRef<HTMLInputElement>('addInput')

function toggle(rec: Rec) {
  const context = !props.readonly && !rec.parentId && (!props.view.from || props.view.from === 'self')
    ? { pageId: props.page.id, viewId: props.view.id }
    : undefined
  const result = data.toggleDone(rec.id, context)
  if (result === 'invalid-norm') notify('Укажите неотрицательную норму запаса перед покупкой')
  else if (result === 'conflict') notify('Запись изменилась. Обновите её и попробуйте снова')
}

function patchView(patch: Partial<ViewDef>) {
  const page = data.pages[props.page.id]
  if (!page) return
  data.updatePage(page.id, { views: page.views.map(v => v.id === props.view.id ? { ...v, ...patch } : v) })
}

function sortKeyFor(col: ListedProp): ViewDef['sort'] | null {
  if (col.key === 'due') return 'due'
  if (col.type === 'created') return 'created'
  if (col.type === 'updated') return 'updated'
  return null
}

function toggleColumnSort(col: ListedProp) {
  const target = sortKeyFor(col)
  colMenuKey.value = null
  if (!target) return
  patchView({ sort: props.view.sort === target ? 'manual' : target })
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
      run: () => {
        const page = data.pages[pageId]
        if (page) data.updatePage(pageId, { views: page.views.map(v => v.id === viewId ? { ...v, shown: prevShown } : v) })
      }
    })
    return
  }
  const prevHidden = [...(props.view.hiddenCols ?? [])]
  if (!prevHidden.includes(col.key)) patchView({ hiddenCols: [...prevHidden, col.key] })
  notify(`Колонка «${col.name}» скрыта`, {
    label: 'Отменить',
    run: () => {
      const page = data.pages[pageId]
      if (page) data.updatePage(pageId, { views: page.views.map(v => v.id === viewId ? { ...v, hiddenCols: prevHidden } : v) })
    }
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

const rows = computed(() => {
  const records = sortRecords(filterRecords(props.records, props.view, data.leaving, now.value), props.view.sort)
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
  if (col.type === 'checkbox') return 96
  if (col.prop?.normProp) return 120
  if (col.prop?.name === 'Количество') return 124
  if (col.type === 'select') return 156
  if (col.type === 'number') return 112
  if (col.type === 'relation') return 120
  return 184
}
</script>

<template>
  <div
    class="mt-1 max-w-full overflow-x-auto border-y border-line"
    data-phone-table
  >
    <table
      class="w-full table-fixed border-separate border-spacing-0 text-15 tabular-nums"
      :style="{ minWidth: `${176 + cols.reduce((sum, col) => sum + width(col), 0) + (showNote ? 176 : 0) + (readonly ? 0 : 44)}px` }"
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
        <tr class="bg-side text-left text-13 text-toned">
          <th class="sticky left-0 z-10 h-9 min-w-44 border-r border-b border-line bg-side px-3 font-medium">
            <span class="inline-flex items-center gap-1.5">
              <UIcon
                name="i-lucide-type"
                class="size-3.5 shrink-0 text-dimmed"
              />
              Название
            </span>
          </th>
          <th
            v-for="c in cols"
            :key="c.key"
            class="h-9 border-r border-b border-line bg-side p-0 font-medium"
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
                  class="flex h-full w-full cursor-pointer items-center gap-1.5 px-3 text-left transition-colors hover:bg-hover hover:text-highlighted"
                  :aria-expanded="colMenuKey === c.key"
                  data-table-col
                >
                  <UIcon
                    :name="c.prop?.normProp ? 'i-lucide-package' : TYPE_ICONS[c.type]"
                    class="size-3.5 shrink-0 text-dimmed"
                  />
                  <span class="truncate">{{ c.name }}</span>
                </button>
              </template>
              <div class="flex flex-col pb-1">
                <button
                  v-if="c.prop"
                  type="button"
                  class="flex min-h-10 w-full cursor-pointer items-center gap-2.5 rounded-chip px-3 text-left text-15 text-highlighted transition-colors hover:bg-hover active:bg-pressed"
                  @click="editColumn(c)"
                >
                  <UIcon
                    name="i-lucide-sliders-horizontal"
                    class="size-4 shrink-0 text-toned"
                  />
                  <span>Изменить свойство</span>
                </button>
                <button
                  v-if="sortKeyFor(c)"
                  type="button"
                  class="flex min-h-10 w-full cursor-pointer items-center gap-2.5 rounded-chip px-3 text-left text-15 text-highlighted transition-colors hover:bg-hover active:bg-pressed"
                  :aria-pressed="view.sort === sortKeyFor(c)"
                  @click="toggleColumnSort(c)"
                >
                  <UIcon
                    name="i-lucide-arrow-up-down"
                    class="size-4 shrink-0 text-toned"
                  />
                  <span class="min-w-0 flex-1 truncate">Сортировать</span>
                  <UIcon
                    v-if="view.sort === sortKeyFor(c)"
                    name="i-lucide-check"
                    class="size-4 shrink-0 text-accent"
                  />
                </button>
                <button
                  type="button"
                  class="flex min-h-10 w-full cursor-pointer items-center gap-2.5 rounded-chip px-3 text-left text-15 text-toned transition-colors hover:bg-hover hover:text-highlighted active:bg-pressed"
                  @click="hideColumn(c)"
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
              class="flex h-full items-center gap-1.5 px-3"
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
            class="h-9 min-w-44 border-r border-b border-line bg-side px-3 font-medium"
          >
            <span class="inline-flex items-center gap-1.5">
              <UIcon
                name="i-lucide-text"
                class="size-3.5 shrink-0 text-dimmed"
              />
              Заметка
            </span>
          </th>
          <th
            v-if="!readonly"
            class="h-9 border-b border-line bg-side p-0"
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
        <tr
          v-for="{ rec: r, depth } in rows"
          :key="r.id"
          class="group/trow transition-colors hover:bg-card"
        >
          <td
            class="sticky left-0 z-10 h-11 border-r border-b border-default bg-canvas p-0 transition-colors group-hover/trow:bg-card"
            :class="{ 'group-last/trow:border-b-0': !canAdd || readonly }"
          >
            <div
              class="flex w-full min-w-44 items-center"
              :style="{ paddingLeft: `${depth * 20}px` }"
            >
              <RecordMark
                :rec="r"
                :page="page"
                area="tight"
                @toggle="toggle(r)"
              />
              <button
                type="button"
                class="h-[43px] min-w-0 flex-1 cursor-pointer truncate pr-2 text-left text-highlighted hover:underline"
                :class="{ 'text-dimmed line-through': r.done }"
                @click="emit('open', r)"
              >
                {{ r.text }}
              </button>
            </div>
          </td>
          <td
            v-for="c in cols"
            :key="c.key"
            class="h-11 border-r border-b border-default p-0 align-middle"
            :class="{ 'group-last/trow:border-b-0': !canAdd || readonly }"
          >
            <TableCell
              :page="page"
              :rec="r"
              :column="c"
              :readonly="readonly"
            />
          </td>
          <td
            v-if="showNote"
            class="h-11 border-r border-b border-default px-3 text-toned"
            :class="{ 'group-last/trow:border-b-0': !canAdd || readonly }"
          >
            <TableNoteCell
              :rec="r"
              :readonly="readonly"
              @open="emit('open', r)"
            />
          </td>
          <td
            v-if="!readonly"
            class="border-b border-default"
            :class="{ 'group-last/trow:border-b-0': !canAdd || readonly }"
          />
        </tr>
      </tbody>
      <tfoot v-if="canAdd && !readonly">
        <tr class="transition-colors hover:bg-hover">
          <td class="sticky left-0 z-10 h-10 bg-canvas p-0">
            <div
              v-if="adding"
              class="flex h-full min-w-44 items-center px-3"
            >
              <input
                ref="addInput"
                v-model="draft"
                type="text"
                autocomplete="off"
                placeholder="Новая запись…"
                aria-label="Новая запись в таблице"
                class="h-8 w-full bg-transparent text-15 text-highlighted outline-none placeholder:text-dimmed"
                @keydown.enter.prevent="commitAdd(true)"
                @keydown.esc.stop="cancelAdd"
                @blur="commitAdd(false)"
              >
            </div>
            <button
              v-else
              type="button"
              class="flex h-full w-full min-w-44 cursor-pointer items-center gap-2 px-3 text-left text-13 text-toned transition-colors hover:text-highlighted"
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
</template>
