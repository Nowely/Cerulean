<script setup lang="ts">
// Root overview screen of ViewFilter: active filter summary + reset, sort trigger + direction toggle,
// searchable field list (Сделано, Срок, select properties, custom/system properties, orphaned filters).
import { computed } from 'vue'
import type { DueChip, Id, PropDef, ViewDef } from '~/domain/types'
import { TYPE_ICONS } from '~/domain/props'
import { fold, plural } from '~/domain/text'
import {
  propRuleWords, selectFilterWords,
  type FilterField, type viewFilters, type viewSort
} from './viewFilterModel'

const props = defineProps<{
  view: ViewDef
  sort: ReturnType<typeof viewSort>
  isSorted: boolean
  filters: ReturnType<typeof viewFilters>
  hasDone: boolean
  shop: boolean
  doneLabel?: string
  dues: DueChip[]
  dueWords: string
  selections: Record<Id, Id[]>
  selectProps: PropDef[]
  otherProps: PropDef[]
  orphanFields: [Id, Id[]][]
}>()

const query = defineModel<string>('query', { required: true })
const emit = defineEmits<{
  'open': [field: FilterField]
  'reset': []
  'toggle-dir': []
}>()

const filterCount = computed(() => props.filters.chips.length)
const showPropSearch = computed(() =>
  Number(props.hasDone) + props.selectProps.length + props.otherProps.length + props.orphanFields.length + 1 >= 6
)
const foldedQuery = computed(() => showPropSearch.value ? fold(query.value.trim()) : '')
const matchLabel = (label: string) => !foldedQuery.value || fold(label).includes(foldedQuery.value)
const showDoneRow = computed(() => props.hasDone && matchLabel(props.shop ? 'Куплено' : 'Сделано'))
const filteredSelectProps = computed(() => foldedQuery.value ? props.selectProps.filter(p => fold(p.name).includes(foldedQuery.value)) : props.selectProps)
const filteredOtherProps = computed(() => foldedQuery.value ? props.otherProps.filter(p => fold(p.name).includes(foldedQuery.value)) : props.otherProps)
const filteredOrphanFields = computed(() => foldedQuery.value ? props.orphanFields.filter(() => fold('Удалённое свойство').includes(foldedQuery.value)) : props.orphanFields)
const showDueRow = computed(() => matchLabel('Срок'))
const hasFilteredRows = computed(() =>
  showDoneRow.value
  || filteredSelectProps.value.length > 0
  || filteredOtherProps.value.length > 0
  || filteredOrphanFields.value.length > 0
  || showDueRow.value
)

function onSearchEsc(e: KeyboardEvent) {
  if (!query.value) return
  e.stopPropagation()
  query.value = ''
}
</script>

<template>
  <div
    v-if="filterCount"
    class="flex items-center justify-between px-2.5 pb-1 text-xs text-toned"
  >
    <span>{{ filterCount }} {{ plural(filterCount, ['фильтр', 'фильтра', 'фильтров']) }}</span>
    <button
      type="button"
      class="-mr-2 inline-flex min-h-11 cursor-pointer items-center rounded-item px-2 font-medium text-accent-ink hover:underline lg:min-h-8"
      @click="emit('reset')"
    >
      Сбросить
    </button>
  </div>
  <template v-if="view.layout !== 'calendar'">
    <div class="flex items-center gap-1">
      <button
        type="button"
        class="flex min-h-11 min-w-0 flex-1 cursor-pointer items-center gap-2.5 rounded-item px-2.5 text-left transition-colors hover:bg-hover active:bg-pressed lg:min-h-9.5"
        aria-haspopup="dialog"
        :aria-label="`Сортировка: ${sort.label}`"
        @click="emit('open', { kind: 'sort' })"
      >
        <UIcon
          name="i-lucide-arrow-up-down"
          class="size-4 shrink-0"
          :class="isSorted ? 'text-accent-ink' : 'text-dimmed'"
        />
        <span class="flex-1 text-highlighted">Сортировка</span>
        <span
          class="max-w-[50%] truncate text-right text-13"
          :class="isSorted ? 'font-medium text-accent-ink' : 'text-toned'"
        >{{ sort.label }}</span>
        <UIcon
          name="i-lucide-chevron-right"
          class="size-4 shrink-0 text-dimmed"
        />
      </button>
      <button
        v-if="isSorted"
        type="button"
        class="flex size-11 shrink-0 cursor-pointer items-center justify-center rounded-item text-toned transition-colors hover:bg-hover hover:text-highlighted active:bg-pressed lg:size-8"
        :aria-label="sort.dir === 'asc' ? 'По возрастанию. Переключить на убывание' : 'По убыванию. Переключить на возрастание'"
        @click="emit('toggle-dir')"
      >
        <UIcon
          :name="sort.dir === 'asc' ? 'i-lucide-arrow-up' : 'i-lucide-arrow-down'"
          class="size-4"
        />
      </button>
    </div>
    <div
      class="mx-2 my-1 border-t border-line"
      role="separator"
    />
  </template>
  <p
    class="px-2.5 pb-1 text-cap text-toned"
    :class="view.layout === 'calendar' ? 'pt-0.5' : 'pt-1'"
  >
    Фильтр
  </p>
  <div
    v-if="showPropSearch"
    data-vaul-no-drag
    class="px-1.5 pb-1.5"
  >
    <div class="flex h-10 items-center gap-2 rounded-item bg-card px-2.5 ring-1 ring-inset ring-line focus-within:ring-accent lg:h-9">
      <UIcon
        name="i-lucide-search"
        class="size-3.75 shrink-0 text-dimmed"
      />
      <input
        v-model="query"
        type="text"
        autocomplete="off"
        placeholder="Найти поле…"
        aria-label="Найти поле фильтра"
        class="h-full min-w-0 flex-1 bg-transparent text-input text-highlighted outline-none placeholder:text-dimmed lg:text-sm"
        @keydown.esc="onSearchEsc"
      >
      <button
        v-if="query"
        type="button"
        class="hit-44 relative flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-full text-dimmed hover:text-highlighted"
        aria-label="Очистить поиск полей"
        @click="query = ''"
      >
        <UIcon
          name="i-lucide-x"
          class="size-3.5"
        />
      </button>
    </div>
  </div>
  <button
    v-if="showDoneRow"
    type="button"
    class="flex min-h-11 w-full cursor-pointer items-center gap-2.5 rounded-item px-2.5 text-left transition-colors hover:bg-hover active:bg-pressed lg:min-h-9.5"
    @click="emit('open', { kind: 'done' })"
  >
    <UIcon
      name="i-lucide-circle-check"
      class="size-4 shrink-0"
      :class="filters.nonDefaultDone ? 'text-accent-ink' : 'text-dimmed'"
    />
    <span class="flex-1 text-highlighted">{{ shop ? 'Куплено' : 'Сделано' }}</span>
    <span
      class="text-13"
      :class="filters.nonDefaultDone ? 'font-medium text-accent-ink' : 'text-toned'"
    >{{ doneLabel }}</span>
    <UIcon
      name="i-lucide-chevron-right"
      class="size-4 shrink-0 text-dimmed"
    />
  </button>
  <button
    v-if="showDueRow"
    type="button"
    class="flex min-h-11 w-full cursor-pointer items-center gap-2.5 rounded-item px-2.5 text-left transition-colors hover:bg-hover active:bg-pressed lg:min-h-9.5"
    @click="emit('open', { kind: 'due' })"
  >
    <UIcon
      name="i-lucide-calendar"
      class="size-4 shrink-0"
      :class="dues.length ? 'text-accent-ink' : 'text-dimmed'"
    />
    <span class="flex-1 text-highlighted">Срок</span>
    <span
      class="min-w-0 truncate text-13"
      :class="dues.length ? 'font-medium text-accent-ink' : 'text-toned'"
    >{{ dueWords }}</span>
    <UIcon
      name="i-lucide-chevron-right"
      class="size-4 shrink-0 text-dimmed"
    />
  </button>
  <button
    v-for="p in filteredSelectProps"
    :key="p.id"
    type="button"
    class="flex min-h-11 w-full cursor-pointer items-center gap-2.5 rounded-item px-2.5 text-left transition-colors hover:bg-hover active:bg-pressed lg:min-h-9.5"
    @click="emit('open', { kind: 'select', id: p.id })"
  >
    <UIcon
      :name="TYPE_ICONS.select"
      class="size-4 shrink-0"
      :class="selections[p.id]?.length ? 'text-accent-ink' : 'text-dimmed'"
    />
    <span class="flex-1 truncate text-highlighted">{{ p.name }}</span>
    <span
      class="min-w-0 truncate text-13"
      :class="selections[p.id]?.length ? 'font-medium text-accent-ink' : 'text-toned'"
    >{{ selectFilterWords(selectProps, selections, p.id) }}</span>
    <UIcon
      name="i-lucide-chevron-right"
      class="size-4 shrink-0 text-dimmed"
    />
  </button>
  <button
    v-for="p in filteredOtherProps"
    :key="p.id"
    type="button"
    class="flex min-h-11 w-full cursor-pointer items-center gap-2.5 rounded-item px-2.5 text-left transition-colors hover:bg-hover active:bg-pressed lg:min-h-9.5"
    @click="emit('open', { kind: 'prop', id: p.id })"
  >
    <UIcon
      :name="TYPE_ICONS[p.type]"
      class="size-4 shrink-0"
      :class="filters.rules.has(p.id) ? 'text-accent-ink' : 'text-dimmed'"
    />
    <span class="flex-1 truncate text-highlighted">{{ p.name }}</span>
    <span
      class="min-w-0 truncate text-13"
      :class="filters.rules.has(p.id) ? 'font-medium text-accent-ink' : 'text-toned'"
    >{{ propRuleWords(p, filters.rules.get(p.id)) }}</span>
    <UIcon
      name="i-lucide-chevron-right"
      class="size-4 shrink-0 text-dimmed"
    />
  </button>
  <button
    v-for="[id] in filteredOrphanFields"
    :key="id"
    type="button"
    class="flex min-h-11 w-full cursor-pointer items-center gap-2.5 rounded-item px-2.5 text-left text-toned transition-colors hover:bg-hover active:bg-pressed lg:min-h-9.5"
    @click="emit('open', { kind: 'select', id })"
  >
    <UIcon
      name="i-lucide-circle-alert"
      class="size-4 shrink-0 text-dimmed"
    />
    <span class="flex-1 truncate">Удалённое свойство</span>
    <UIcon
      name="i-lucide-chevron-right"
      class="size-4 shrink-0 text-dimmed"
    />
  </button>
  <div
    v-if="!hasFilteredRows"
    class="flex items-center justify-between gap-2 px-2.5 py-2.5 text-sm text-toned"
  >
    <span>Полей не найдено</span>
    <button
      type="button"
      class="hit-44 relative cursor-pointer text-accent-ink hover:underline"
      @click="query = ''"
    >
      Сбросить
    </button>
  </div>
</template>
