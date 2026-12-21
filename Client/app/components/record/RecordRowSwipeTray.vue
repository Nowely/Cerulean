<script setup lang="ts">
// Mobile swipe-left overlay action tray for RecordRow. Rendered as a sibling of the row surface
// inside `box` (never inside the swiped `el`) so row text never reflows or changes height.
import type { Rec } from '~/domain/types'

defineProps<{
  rec: Rec
  actionsWidth: number
  offset: number
  dragging: boolean
}>()

const emit = defineEmits<{
  more: []
  move: []
  remove: []
}>()
</script>

<template>
  <div
    class="absolute inset-y-0 right-1 z-2 overflow-hidden"
    :class="{ 'pointer-events-none': offset === 0 }"
    :style="{ width: `${actionsWidth}px` }"
    :aria-hidden="offset === 0"
  >
    <div
      class="flex h-full w-full items-center justify-end gap-1 bg-[var(--row-bg,var(--bg))] py-0.5 pl-1.5"
      :class="dragging ? 'will-change-transform' : 'transition-transform duration-200 ease-out-soft'"
      :style="{ transform: `translateX(${Math.max(0, actionsWidth + offset)}px)` }"
    >
      <button
        type="button"
        class="flex h-full max-h-11 w-13 shrink-0 cursor-pointer flex-col items-center justify-center gap-0.5 rounded-chip bg-card text-11 leading-none font-medium text-highlighted active:bg-pressed"
        :tabindex="offset === 0 ? -1 : 0"
        :aria-label="`Ещё: ${rec.text}`"
        @click="emit('more')"
      >
        <UIcon
          name="i-lucide-ellipsis"
          class="size-4"
        />Ещё
      </button>
      <button
        v-if="!rec.parentId"
        type="button"
        class="flex h-full max-h-11 w-19 shrink-0 cursor-pointer flex-col items-center justify-center gap-0.5 rounded-chip bg-card text-11 leading-none font-medium text-highlighted active:bg-pressed"
        :tabindex="offset === 0 ? -1 : 0"
        @click="emit('move')"
      >
        <UIcon
          name="i-lucide-folder-input"
          class="size-4"
        />Переместить
      </button>
      <button
        type="button"
        class="flex h-full max-h-11 w-15 shrink-0 cursor-pointer flex-col items-center justify-center gap-0.5 rounded-chip bg-warn-fill text-11 leading-none font-medium text-on-warn active:opacity-90"
        :tabindex="offset === 0 ? -1 : 0"
        @click="emit('remove')"
      >
        <UIcon
          name="i-lucide-trash-2"
          class="size-4"
        />Удалить
      </button>
    </div>
  </div>
</template>
