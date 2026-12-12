<script setup lang="ts">
import type { Layout } from '~/domain/types'

const emit = defineEmits<{ select: [layout: Layout] }>()
const layouts: { value: Layout, name: string, icon: string }[] = [
  { value: 'list', name: 'Список', icon: 'i-lucide-list' },
  { value: 'table', name: 'Таблица', icon: 'i-lucide-table' },
  { value: 'board', name: 'Доска', icon: 'i-lucide-columns-3' },
  { value: 'calendar', name: 'Календарь', icon: 'i-lucide-calendar-days' }
]
</script>

<template>
  <div class="grid grid-cols-4 gap-2 px-2 pt-1 pb-3">
    <button
      v-for="layout in layouts"
      :key="layout.value"
      type="button"
      class="flex h-21 min-w-0 cursor-pointer flex-col items-center justify-center gap-1.5 rounded-chip bg-btn px-1 text-center text-13 leading-tight text-default transition-colors hover:bg-btn-pressed active:bg-btn-pressed"
      @click="emit('select', layout.value)"
    >
      <UIcon
        :name="layout.icon"
        class="size-6 shrink-0 text-toned"
      />
      <span class="max-w-full truncate">{{ layout.name }}</span>
    </button>
  </div>
</template>
