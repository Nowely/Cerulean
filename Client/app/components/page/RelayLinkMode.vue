<script setup lang="ts">
defineProps<{ disabled: boolean }>()
const mode = defineModel<'view' | 'edit'>({ required: true })
</script>

<template>
  <div
    class="grid grid-cols-2 gap-1 rounded-item bg-canvas p-0.5"
    role="radiogroup"
    aria-label="Доступ по ссылке"
  >
    <button
      v-for="value in (['view', 'edit'] as const)"
      :key="value"
      type="button"
      role="radio"
      :aria-checked="mode === value"
      :disabled="disabled"
      class="hit-y-44 relative h-8 cursor-pointer rounded-opt text-xs font-medium transition-colors"
      :class="mode === value ? 'bg-seg-on text-highlighted shadow-seg' : 'text-toned hover:text-highlighted'"
      @click="mode = value"
    >
      {{ value === 'view' ? 'Только просмотр' : 'Редактирование' }}
    </button>
  </div>
</template>
