<script setup lang="ts">
// Sub-sheet for ViewSettings: property visibility toggles, search filter, drag-and-drop reordering,
// property editing drill-down, and creating a new property.
import { computed, ref, watch } from 'vue'
import type { Id, Page, ViewDef } from '~/domain/types'
import { useDataStore } from '~/stores/data'
import { LIFTED, useDragSort } from '~/composables/useDragSort'
import { fold } from '~/domain/text'
import { isPropShown, type ShownPropRow } from './viewPropsModel'

const props = defineProps<{
  page: Page
  view: ViewDef
  rows: ShownPropRow[]
  summary: string
}>()

const emit = defineEmits<{
  patch: [patch: Partial<ViewDef>]
  newProp: []
  editProp: [id: Id]
}>()

const data = useDataStore()

const isBoard = computed(() => props.view.layout === 'board')
const isTable = computed(() => props.view.layout === 'table')
const fieldsTitle = computed(() => isTable.value ? 'Колонки таблицы' : isBoard.value ? 'Показывать на карточке' : 'Показывать в строке')

const propQuery = ref('')
watch(() => props.page.id, () => {
  propQuery.value = ''
})

function onSearchEsc(e: KeyboardEvent) {
  if (!propQuery.value) return
  e.stopPropagation()
  propQuery.value = ''
}

const showPropSearch = computed(() => props.rows.length >= 6)
const isPropFiltered = computed(() => showPropSearch.value && Boolean(propQuery.value.trim()))
const filteredShownRows = computed(() => {
  if (!showPropSearch.value) return props.rows
  const q = fold(propQuery.value.trim())
  if (!q) return props.rows
  return props.rows.filter(r => fold(r.name).includes(q) || fold(r.type).includes(q))
})

const canReorder = computed(() => props.page.kind === 'page' && !isPropFiltered.value && props.rows.length > 1)
const propDrag = useDragSort({
  // The board omits built-ins, but moveProp addresses the full property list.
  onDrop: (id, _group, index) => {
    const target = props.rows[index]
    if (!target) return
    data.moveProp(props.page.id, id, target.index)
  },
  disabled: () => !canReorder.value
})
watch(canReorder, (on) => {
  if (!on) propDrag.cancel()
})

function isShown(key: string): boolean {
  return isPropShown(props.view, key)
}

function toggleShown(key: string, on: boolean) {
  if (key === 'note') return emit('patch', { noteOff: !on })
  if (isTable.value && key !== 'due') {
    const hidden = (props.view.hiddenCols ?? []).filter(k => k !== key)
    emit('patch', { hiddenCols: on ? hidden : [...hidden, key] })
    return
  }
  const shown = props.view.shown.filter(k => k !== key)
  if (!on && props.view.emptyCounters?.includes(key)) {
    const nextEmpty = props.view.emptyCounters.filter(k => k !== key)
    emit('patch', { shown, emptyCounters: nextEmpty.length ? nextEmpty : undefined })
    return
  }
  emit('patch', { shown: on ? [...shown, key] : shown })
}
</script>

<template>
  <div class="flex flex-col px-2 pb-1 text-sm">
    <div
      v-if="summary"
      class="flex items-center justify-between px-0.5 pb-1.5"
    >
      <span class="text-xs text-toned">{{ fieldsTitle }}</span>
      <span class="text-xs text-dimmed tabular-nums">{{ summary }}</span>
    </div>
    <div
      v-if="showPropSearch"
      data-vaul-no-drag
      class="pb-1.5"
    >
      <div class="flex h-10 items-center gap-2 rounded-item bg-card px-2.5 ring-1 ring-inset ring-line focus-within:ring-accent lg:h-9">
        <UIcon
          name="i-lucide-search"
          class="size-3.75 shrink-0 text-dimmed"
        />
        <input
          v-model="propQuery"
          type="text"
          autocomplete="off"
          placeholder="Найти свойство…"
          aria-label="Найти свойство"
          class="h-full min-w-0 flex-1 bg-transparent text-input text-highlighted outline-none placeholder:text-dimmed lg:text-sm"
          @keydown.esc="onSearchEsc"
        >
        <button
          v-if="propQuery"
          type="button"
          class="hit-44 relative flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-full text-dimmed hover:text-highlighted"
          aria-label="Очистить поиск свойств"
          @click="propQuery = ''"
        >
          <UIcon
            name="i-lucide-x"
            class="size-3.5"
          />
        </button>
      </div>
    </div>
    <ul
      v-if="filteredShownRows.length"
      v-bind="propDrag.group('view-props')"
      class="divide-y divide-line"
      aria-label="Свойства страницы"
    >
      <li
        v-for="r in filteredShownRows"
        :key="r.key"
        v-bind="propDrag.item(r.key)"
        class="flex min-h-11 items-center gap-2 rounded-item lg:min-h-9.5"
        :class="LIFTED"
      >
        <button
          v-if="r.key !== 'note' && (page.kind === 'page' || page.kind === 'inbox')"
          type="button"
          class="-ml-1.5 flex min-h-10 min-w-0 flex-1 cursor-pointer items-center gap-2.5 rounded-item px-1.5 text-left transition-colors hover:bg-hover active:bg-pressed lg:min-h-9"
          :aria-label="`Изменить свойство «${r.name}»`"
          @click="emit('editProp', r.key)"
        >
          <UIcon
            :name="r.icon"
            class="size-4 shrink-0 text-toned"
          />
          <span class="min-w-0 flex-1 truncate text-highlighted">{{ r.name }}</span>
          <span
            v-if="view.layout === 'list' && view.stock?.mode !== 'stock' && isShown(r.key) && view.emptyCounters?.includes(r.key)"
            class="shrink-0 rounded-opt bg-chip px-1.5 py-0.5 text-11 leading-3.5 text-toned"
          >С плюсом</span>
          <span class="shrink-0 text-xs text-dimmed">{{ r.type }}</span>
          <UIcon
            name="i-lucide-chevron-right"
            class="size-3.5 shrink-0 text-dimmed"
          />
        </button>
        <div
          v-else
          class="flex min-w-0 flex-1 items-center gap-2.5 pr-1.5"
        >
          <UIcon
            :name="r.icon"
            class="size-4 shrink-0 text-toned"
          />
          <span class="min-w-0 flex-1 truncate text-highlighted">{{ r.name }}</span>
          <span class="shrink-0 text-xs text-dimmed">{{ r.type }}</span>
          <span
            class="w-3.5 shrink-0"
            aria-hidden="true"
          />
        </div>
        <USwitch
          v-if="r.canToggle"
          :model-value="isShown(r.key)"
          :aria-label="r.name"
          @update:model-value="v => toggleShown(r.key, v)"
        />
        <template v-if="canReorder">
          <button
            type="button"
            class="sr-only"
            tabindex="-1"
            @click="propDrag.move(r.key, -1)"
          >
            Выше: {{ r.name }}
          </button>
          <button
            type="button"
            class="sr-only"
            tabindex="-1"
            @click="propDrag.move(r.key, 1)"
          >
            Ниже: {{ r.name }}
          </button>
        </template>
      </li>
    </ul>
    <div
      v-else-if="isPropFiltered"
      class="flex items-center justify-between gap-2 py-2.5 text-sm text-toned"
    >
      <span>Свойств не найдено</span>
      <button
        type="button"
        class="hit-44 relative cursor-pointer text-accent-ink hover:underline"
        @click="propQuery = ''"
      >
        Сбросить
      </button>
    </div>

    <button
      v-if="page.kind === 'page'"
      type="button"
      class="-mx-1.5 mt-1 flex min-h-11 w-[calc(100%+0.75rem)] cursor-pointer items-center gap-2.5 rounded-item px-1.5 text-left text-highlighted transition-colors hover:bg-hover active:bg-pressed lg:min-h-9.5"
      aria-haspopup="dialog"
      @click="emit('newProp')"
    >
      <UIcon
        name="i-lucide-plus"
        class="size-4 shrink-0 text-toned"
      />Новое свойство
    </button>
  </div>
</template>
