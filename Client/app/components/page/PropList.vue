<script setup lang="ts">
// Unified page property manager list (used inside PropSheets): matches ViewSettings' compact 44px/14px Notion rhythm,
// search input when ≥6 properties, and drag-to-reorder disabled while filtered.
import { computed, ref, watch } from 'vue'
import type { Id, Page } from '~/domain/types'
import { useDataStore } from '~/stores/data'
import { propList, TYPE_ICONS, TYPE_NAMES } from '~/domain/props'
import { fold } from '~/domain/text'
import { LIFTED, useDragSort } from '~/composables/useDragSort'

const props = defineProps<{ page: Page }>()
const emit = defineEmits<{ edit: [id: Id], create: [] }>()
const data = useDataStore()
const rows = computed(() => propList(props.page))

const query = ref('')
watch(() => props.page.id, () => {
  query.value = ''
})
const showSearch = computed(() => rows.value.length >= 6)
const isFiltered = computed(() => showSearch.value && Boolean(query.value.trim()))
const filteredRows = computed(() => {
  if (!isFiltered.value) return rows.value
  const q = fold(query.value.trim())
  return rows.value.filter(p => fold(p.name).includes(q) || fold(TYPE_NAMES[p.type]).includes(q))
})

const drag = useDragSort({
  onDrop: (id, _group, index) => data.moveProp(props.page.id, id, index),
  disabled: () => isFiltered.value
})
watch(isFiltered, (on) => {
  if (on) drag.cancel()
})

function onSearchEsc(e: KeyboardEvent) {
  if (query.value) {
    e.stopPropagation()
    query.value = ''
  }
}
</script>

<template>
  <div class="flex flex-col px-1 pb-1 text-sm">
    <div
      v-if="showSearch"
      class="px-1.5 pb-1.5"
      data-vaul-no-drag
    >
      <UInput
        v-model="query"
        icon="i-lucide-search"
        variant="soft"
        size="md"
        placeholder="Найти свойство"
        aria-label="Найти свойство"
        class="w-full"
        @keydown.esc="onSearchEsc"
      >
        <template
          v-if="query"
          #trailing
        >
          <UButton
            icon="i-lucide-x"
            variant="ghost"
            square
            size="xs"
            class="hit-44 relative"
            aria-label="Очистить"
            @click="query = ''"
          />
        </template>
      </UInput>
    </div>
    <ul
      v-bind="drag.group('props')"
      aria-label="Свойства страницы"
    >
      <li
        v-for="p in filteredRows"
        :key="p.key"
        v-bind="drag.item(p.key)"
        class="rounded-item"
        :class="LIFTED"
      >
        <div
          v-if="p.key === 'note'"
          class="flex min-h-11 w-full items-center gap-2.5 rounded-item px-2.5 text-left lg:min-h-9.5"
        >
          <UIcon
            :name="TYPE_ICONS[p.type]"
            class="size-4 shrink-0 text-toned"
          />
          <span class="min-w-0 flex-1 truncate text-highlighted">{{ p.name }}</span>
          <span class="shrink-0 text-13 text-toned">встроенное</span>
          <span class="w-4 shrink-0" />
        </div>
        <button
          v-else
          type="button"
          class="flex min-h-11 w-full cursor-pointer items-center gap-2.5 rounded-item px-2.5 text-left transition-colors hover:bg-hover active:bg-pressed lg:min-h-9.5"
          :aria-label="`Изменить «${p.name}»`"
          @click="emit('edit', p.key)"
        >
          <UIcon
            :name="p.prop?.normProp ? 'i-lucide-package' : TYPE_ICONS[p.type]"
            class="size-4 shrink-0 text-toned"
          />
          <span class="min-w-0 flex-1 truncate text-highlighted">{{ p.name }}</span>
          <span class="shrink-0 text-13 text-toned">{{ p.builtin ? 'встроенное' : TYPE_NAMES[p.type] }}</span>
          <UIcon
            name="i-lucide-chevron-right"
            class="size-4 shrink-0 text-dimmed"
          />
        </button>
        <button
          type="button"
          class="sr-only"
          tabindex="-1"
          @click="drag.move(p.key, -1)"
        >
          Выше: {{ p.name }}
        </button>
        <button
          type="button"
          class="sr-only"
          tabindex="-1"
          @click="drag.move(p.key, 1)"
        >
          Ниже: {{ p.name }}
        </button>
      </li>
    </ul>
    <div
      v-if="isFiltered && !filteredRows.length"
      class="flex items-center justify-between gap-2 px-2.5 py-1.5"
    >
      <p class="text-sm text-toned">
        Свойств не найдено
      </p>
      <button
        type="button"
        class="min-h-11 shrink-0 cursor-pointer rounded-chip px-2.5 text-sm font-medium text-accent-ink hover:bg-hover active:bg-pressed lg:min-h-8"
        @click="query = ''"
      >
        Сбросить
      </button>
    </div>
    <div
      class="mx-2 my-1 border-t border-line"
      role="separator"
    />
    <button
      type="button"
      class="flex min-h-11 w-full cursor-pointer items-center gap-2.5 rounded-item px-2.5 text-left font-medium text-accent-ink transition-colors hover:bg-hover active:bg-pressed lg:min-h-9.5"
      aria-haspopup="dialog"
      @click="emit('create')"
    >
      <UIcon
        name="i-lucide-plus"
        class="size-4 shrink-0"
      />Новое свойство
    </button>
  </div>
</template>
