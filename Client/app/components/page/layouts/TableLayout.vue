<script setup lang="ts">
import { computed } from 'vue'
import type { Page, Rec, ViewDef } from '~/domain/types'
import type { ListedProp } from '~/domain/props'
import { useDataStore } from '~/stores/data'
import { useNow } from '~/composables/useNow'
import { usePropSheets } from '~/composables/usePropSheets'
import { useNotify } from '~/composables/useNotify'
import { filterRecords, sortRecords } from '~/domain/views'
import { formatAdded } from '~/domain/dates'
import { propList, TYPE_ICONS } from '~/domain/props'
import RecordMark from '../../common/RecordMark.vue'
import TableCell from './TableCell.vue'
import TableNoteCell from './TableNoteCell.vue'

const props = defineProps<{ page: Page, view: ViewDef, records: Rec[], readonly?: boolean }>()
const emit = defineEmits<{ open: [rec: Rec] }>()
const data = useDataStore()
const now = useNow()
const propSheets = usePropSheets()
const notify = useNotify()

function toggle(rec: Rec) {
  const context = !props.readonly && !rec.parentId && (!props.view.from || props.view.from === 'self')
    ? { pageId: props.page.id, viewId: props.view.id }
    : undefined
  const result = data.toggleDone(rec.id, context)
  if (result === 'invalid-norm') notify('Укажите неотрицательную норму запаса перед покупкой')
  else if (result === 'conflict') notify('Запись изменилась. Обновите её и попробуйте снова')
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
const showAdded = computed(() => !(props.view.hiddenCols ?? []).includes('added'))

function width(col: ListedProp): number {
  if (col.key === 'due' || col.type === 'date') return 160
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
      :style="{ minWidth: `${176 + cols.reduce((sum, col) => sum + width(col), 0) + (showNote ? 176 : 0) + (showAdded ? 132 : 0) + (readonly ? 0 : 44)}px` }"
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
          v-if="showAdded"
          style="width: 132px"
        >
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
            <button
              v-if="!readonly && !c.builtin && c.prop"
              type="button"
              class="flex h-full w-full cursor-pointer items-center gap-1.5 px-3 text-left transition-colors hover:bg-hover hover:text-highlighted"
              :title="`Настроить свойство «${c.name}»`"
              @click="propSheets.edit(page.id, c.prop.id, { from: 'view' })"
            >
              <UIcon
                :name="c.prop.normProp ? 'i-lucide-package' : TYPE_ICONS[c.type]"
                class="size-3.5 shrink-0 text-dimmed"
              />
              <span class="truncate">{{ c.name }}</span>
            </button>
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
            v-if="showAdded"
            class="h-9 min-w-33 whitespace-nowrap border-b border-line bg-side px-3 font-medium"
          >
            <span class="inline-flex items-center gap-1.5">
              <UIcon
                name="i-lucide-clock-3"
                class="size-3.5 shrink-0 text-dimmed"
              />
              Добавлено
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
          <td class="sticky left-0 z-10 h-11 border-r border-b border-default bg-canvas p-0 transition-colors group-hover/trow:bg-card group-last/trow:border-b-0">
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
            class="h-11 border-r border-b border-default p-0 align-middle group-last/trow:border-b-0"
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
            class="h-11 border-r border-b border-default px-3 text-toned group-last/trow:border-b-0"
          >
            <TableNoteCell
              :rec="r"
              :readonly="readonly"
              @open="emit('open', r)"
            />
          </td>
          <td
            v-if="showAdded"
            class="h-11 whitespace-nowrap border-b border-default px-3 text-toned group-last/trow:border-b-0"
          >
            {{ formatAdded(r.addedAt, now) }}
          </td>
          <td
            v-if="!readonly"
            class="border-b border-default group-last/trow:border-b-0"
          />
        </tr>
      </tbody>
    </table>
  </div>
</template>
