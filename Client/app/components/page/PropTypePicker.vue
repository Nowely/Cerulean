<script setup lang="ts">
// Notion-style 1-tap property type catalog: grouped into Basic and System (auto-computed) types, with search.
import { computed, nextTick, onMounted, ref, useTemplateRef } from 'vue'
import type { PropType } from '~/domain/types'
import { TYPE_CATALOG, type PropTypeMeta } from '~/domain/props'

const props = withDefaults(defineProps<{
  /** Currently selected type when used as a retype picker */
  current?: PropType
  /** Singleton types already present on the page (shown as «уже есть» and disabled) */
  disabledTypes?: PropType[]
  /** Focus the search field on mount (desktop) */
  autofocus?: boolean
}>(), { current: undefined, disabledTypes: () => [], autofocus: false })

const emit = defineEmits<{ pick: [meta: PropTypeMeta] }>()
const query = ref('')
const input = useTemplateRef<HTMLInputElement>('input')

const filtered = computed(() => {
  const q = query.value.trim().toLowerCase()
  if (!q) return TYPE_CATALOG
  return TYPE_CATALOG.filter(t =>
    t.label.toLowerCase().includes(q)
    || t.defaultName.toLowerCase().includes(q)
    || t.description.toLowerCase().includes(q)
  )
})
const basic = computed(() => filtered.value.filter(t => t.group === 'basic'))
const system = computed(() => filtered.value.filter(t => t.group === 'system'))
const isDisabled = (type: PropType) => props.disabledTypes.includes(type)

onMounted(async () => {
  if (!props.autofocus) return
  await nextTick()
  input.value?.focus()
})
</script>

<template>
  <div class="flex flex-col px-2 pb-2">
    <div class="mb-2 flex h-9.5 items-center gap-2 rounded-item bg-card px-2.5 ring-1 ring-inset ring-line focus-within:ring-accent">
      <UIcon
        name="i-lucide-search"
        class="size-4 shrink-0 text-dimmed"
      />
      <input
        ref="input"
        v-model="query"
        type="search"
        class="h-full min-w-0 flex-1 bg-transparent text-input text-highlighted outline-none placeholder:text-dimmed"
        placeholder="Найти тип свойства…"
        aria-label="Найти тип свойства"
      >
    </div>

    <template v-if="basic.length">
      <p class="px-2 pt-1 pb-1 text-xs font-medium text-dimmed">
        Базовые
      </p>
      <div class="flex flex-col gap-0.5">
        <button
          v-for="item in basic"
          :key="item.type"
          type="button"
          class="flex min-h-11 w-full cursor-pointer items-center gap-2.5 rounded-item px-2 py-1.5 text-left transition-colors hover:bg-hover active:bg-pressed lg:min-h-9.5"
          :aria-pressed="current === item.type"
          @click="emit('pick', item)"
        >
          <span class="flex size-7 shrink-0 items-center justify-center rounded-opt bg-card text-toned">
            <UIcon
              :name="item.icon"
              class="size-4"
            />
          </span>
          <span class="min-w-0 flex-1">
            <span class="block truncate text-sm text-highlighted">{{ item.label }}</span>
            <span class="block truncate text-xs text-dimmed">{{ item.description }}</span>
          </span>
          <UIcon
            v-if="current === item.type"
            name="i-lucide-check"
            class="size-4 shrink-0 text-accent"
          />
          <span
            v-else-if="item.quickCreate && !current"
            class="shrink-0 text-xs text-dimmed"
          >1 тап</span>
        </button>
      </div>
    </template>

    <template v-if="system.length">
      <p class="px-2 pt-3 pb-1 text-xs font-medium text-dimmed">
        Системные
      </p>
      <div class="flex flex-col gap-0.5">
        <button
          v-for="item in system"
          :key="item.type"
          type="button"
          :disabled="isDisabled(item.type)"
          class="flex min-h-11 w-full items-center gap-2.5 rounded-item px-2 py-1.5 text-left transition-colors lg:min-h-9.5"
          :class="isDisabled(item.type) ? 'cursor-default opacity-50' : 'cursor-pointer hover:bg-hover active:bg-pressed'"
          :aria-pressed="current === item.type"
          @click="!isDisabled(item.type) && emit('pick', item)"
        >
          <span class="flex size-7 shrink-0 items-center justify-center rounded-opt bg-card text-toned">
            <UIcon
              :name="item.icon"
              class="size-4"
            />
          </span>
          <span class="min-w-0 flex-1">
            <span class="block truncate text-sm text-highlighted">{{ item.label }}</span>
            <span class="block truncate text-xs text-dimmed">{{ item.description }}</span>
          </span>
          <UIcon
            v-if="current === item.type"
            name="i-lucide-check"
            class="size-4 shrink-0 text-accent"
          />
          <span
            v-else-if="isDisabled(item.type)"
            class="shrink-0 text-xs text-dimmed"
          >уже есть</span>
          <span
            v-else-if="!current"
            class="shrink-0 text-xs text-dimmed"
          >авто</span>
        </button>
      </div>
    </template>

    <p
      v-if="!basic.length && !system.length"
      class="px-2 py-6 text-center text-sm text-dimmed"
    >
      Ничего не найдено
    </p>
  </div>
</template>
