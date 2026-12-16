<script setup lang="ts">
import type { CapturedChip } from '~/domain/capture'
import type { Id } from '~/domain/types'

defineProps<{ chips: CapturedChip[] }>()
const emit = defineEmits<{ drop: [propId: Id] }>()
</script>

<template>
  <div
    v-if="chips.length"
    class="flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-2 text-xs"
  >
    <button
      v-for="chip in chips"
      :key="chip.propId"
      type="button"
      class="relative inline-flex min-w-0 max-w-44 cursor-pointer items-center gap-1 rounded-item font-medium text-accent-ink hover:underline after:absolute after:-inset-x-1 after:-inset-y-2"
      :aria-label="`${chip.propName}: ${chip.label}. Оставить в названии`"
      data-captured-chip
      @pointerdown.prevent
      @mousedown.prevent
      @click="emit('drop', chip.propId)"
    >
      <UIcon
        :name="chip.type === 'url' ? 'i-lucide-link-2' : 'i-lucide-hash'"
        class="size-3.5 shrink-0"
      />
      <span class="truncate">{{ chip.propName }}: {{ chip.label }}</span>
      <UIcon
        name="i-lucide-x"
        class="size-3.25 shrink-0 opacity-75"
      />
    </button>
  </div>
</template>
