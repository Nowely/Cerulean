<script setup lang="ts">
// Mounted only for the open counter. Listen in capture so a second chip can stop
// propagation and still receive the same click that dismissed the first one.
import { onBeforeUnmount, useTemplateRef, watch } from 'vue'
import { useEventListener } from '@vueuse/core'
import { useBackLayer } from '~/composables/useBackLayer'
import { useScreen } from '~/composables/useScreen'

const props = defineProps<{
  name?: string
  decrease: string
  edit: string
  increase: string
  editing: boolean
  empty?: boolean
}>()
const emit = defineEmits<{ step: [direction: -1 | 1], edit: [], close: [] }>()
const root = useTemplateRef<HTMLElement>('root')
const { isDesktop } = useScreen()
let timer: ReturnType<typeof setTimeout> | undefined

function touch() {
  clearTimeout(timer)
  if (!props.editing) timer = setTimeout(() => emit('close'), 3000)
}

watch(() => props.editing, touch, { immediate: true })
onBeforeUnmount(() => clearTimeout(timer))
useBackLayer(() => !isDesktop.value, () => emit('close'), 0)
useEventListener(document, 'click', (event) => {
  if (!props.editing && root.value && !event.composedPath().includes(root.value)) emit('close')
}, { capture: true })
useEventListener(document, 'keydown', (event) => {
  if (event.key !== 'Escape' || event.isComposing || props.editing) return
  event.preventDefault()
  emit('close')
}, { capture: true })
</script>

<template>
  <span
    ref="root"
    data-counter-open
    class="inline-flex items-center gap-0.5"
    @pointerdown="touch"
    @keydown="touch"
  >
    <button
      type="button"
      class="hit-44 relative flex h-7 w-7.5 cursor-pointer items-center justify-center rounded-item border border-line bg-chip text-sm text-highlighted transition-colors hover:bg-chip-pressed active:bg-pressed disabled:cursor-default disabled:opacity-40 dark:border-line2"
      :aria-label="decrease"
      :disabled="empty"
      @click="emit('step', -1)"
    >
      −
    </button>
    <button
      type="button"
      class="flex h-7 min-w-8 cursor-pointer flex-col items-center justify-center rounded-item bg-pressed px-1.5 text-center text-13 leading-none font-medium tabular-nums transition-colors hover:bg-chip-pressed active:bg-chip-pressed"
      :aria-label="edit"
      @click="emit('edit')"
    >
      <span
        class="-my-px max-w-20 truncate py-px text-11 text-accent-ink"
        :title="name"
      >{{ name }}</span>
      <slot />
    </button>
    <button
      type="button"
      class="hit-44 relative flex h-7 w-7.5 cursor-pointer items-center justify-center rounded-item border border-line bg-chip text-sm text-highlighted transition-colors hover:bg-chip-pressed active:bg-pressed dark:border-line2"
      :aria-label="increase"
      @click="emit('step', 1)"
    >
      +
    </button>
  </span>
</template>
