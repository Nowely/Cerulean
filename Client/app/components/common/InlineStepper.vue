<script setup lang="ts">
// Shared inline − / value / + stepper primitive across rows, cards, and table cells.
// Uses vertical-only `hit-y-44` so adjacent buttons never steal taps horizontally, renders micro-labels with
// descender-safe `leading-3.5` (14px >= 13.85px Onest glyph box), keeps neutral ink across all amounts,
// and keeps table cells zero-reflow on touch & hover.
import { useTemplateRef } from 'vue'

const props = withDefaults(defineProps<{
  value: string
  label?: string
  variant?: 'pill' | 'card' | 'cell'
  empty?: boolean
  minusLabel: string
  editLabel: string
  plusLabel: string
  /** Exposes `data-row-qty` on the value span (used by shopping/quantity row selectors). */
  qtyAttr?: boolean
  /** Exposes `data-counter-open` on the value button (used by counter mode selectors). */
  counterOpenAttr?: boolean
}>(), {
  label: undefined,
  variant: 'pill',
  empty: false,
  qtyAttr: false,
  counterOpenAttr: false
})

const emit = defineEmits<{
  step: [direction: -1 | 1]
  edit: []
}>()

const plusBtn = useTemplateRef<HTMLButtonElement>('plusBtn')
defineExpose({
  focusPlus: () => plusBtn.value?.focus({ preventScroll: true })
})

const stepBtn = 'hit-y-44 relative flex shrink-0 cursor-pointer items-center justify-center rounded-item border border-line bg-chip text-sm text-highlighted transition-colors hover:bg-chip-pressed active:bg-pressed disabled:cursor-default disabled:opacity-40 dark:border-line2'
</script>

<template>
  <!-- Table cell variant: value uses full cell width at rest on desktop; hover −/+ overlays cleanly at right edge with 0px shift -->
  <div
    v-if="props.variant === 'cell'"
    class="relative flex h-full w-full min-w-0 items-center gap-1 tabular-nums"
  >
    <button
      type="button"
      class="h-full min-w-0 flex-1 cursor-pointer truncate text-left text-highlighted tabular-nums"
      :aria-label="props.editLabel"
      @click="emit('edit')"
    >
      {{ props.value }}
    </button>
    <span class="flex shrink-0 items-center gap-1 transition-opacity lg:pointer-events-none lg:absolute lg:inset-y-0 lg:right-0 lg:bg-card lg:pl-1.5 lg:opacity-0 lg:group-hover/cell:pointer-events-auto lg:group-hover/cell:opacity-100 lg:group-focus-within/cell:pointer-events-auto lg:group-focus-within/cell:opacity-100">
      <button
        type="button"
        class="hit-y-44 relative flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-item border border-line bg-chip text-xs text-highlighted transition-colors hover:bg-chip-pressed active:bg-pressed disabled:cursor-default disabled:opacity-40 dark:border-line2"
        :aria-label="props.minusLabel"
        :disabled="props.empty"
        @click.stop="emit('step', -1)"
      >
        −
      </button>
      <button
        ref="plusBtn"
        type="button"
        class="hit-y-44 relative flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-item border border-line bg-chip text-xs text-highlighted transition-colors hover:bg-chip-pressed active:bg-pressed dark:border-line2"
        :aria-label="props.plusLabel"
        @click.stop="emit('step', 1)"
      >
        +
      </button>
    </span>
  </div>

  <!-- Record card variant (PropValue inside RecordView property table) -->
  <template v-else-if="props.variant === 'card'">
    <button
      type="button"
      class="size-8"
      :class="stepBtn"
      :aria-label="props.minusLabel"
      :disabled="props.empty"
      @click="emit('step', -1)"
    >
      −
    </button>
    <button
      type="button"
      class="hit-y-44 relative flex min-h-8 min-w-0 cursor-pointer items-center gap-1.5 rounded-item px-2 text-left text-sm text-highlighted transition-colors hover:bg-hover active:bg-pressed lg:text-15"
      :aria-label="props.editLabel"
      @click="emit('edit')"
    >
      <span class="truncate">{{ props.value }}</span>
    </button>
    <button
      ref="plusBtn"
      type="button"
      class="size-8"
      :class="stepBtn"
      :aria-label="props.plusLabel"
      @click="emit('step', 1)"
    >
      +
    </button>
  </template>

  <!-- Inline row pill variant (CounterSteps -> StockStepper, QuantityChip, InlinePropChip) -->
  <template v-else>
    <button
      type="button"
      class="h-7.5 w-8"
      :class="stepBtn"
      :aria-label="props.minusLabel"
      :disabled="props.empty"
      @click="emit('step', -1)"
    >
      −
    </button>
    <button
      type="button"
      class="hit-y-44 relative flex h-7.5 min-w-9 cursor-pointer flex-col items-center justify-center rounded-item px-1.5 text-center font-medium text-highlighted transition-colors hover:bg-hover active:bg-pressed"
      :aria-label="props.editLabel"
      :data-counter-open="props.counterOpenAttr ? '' : undefined"
      @click="emit('edit')"
    >
      <span
        v-if="props.label"
        class="max-w-22 truncate text-11 leading-3.5 text-accent-ink"
        :title="props.label"
      >{{ props.label }}</span>
      <span
        class="max-w-28 truncate text-13 leading-4 tabular-nums"
        :data-row-qty="props.qtyAttr ? '' : undefined"
      >{{ props.value }}</span>
    </button>
    <button
      ref="plusBtn"
      type="button"
      class="h-7.5 w-8"
      :class="stepBtn"
      :aria-label="props.plusLabel"
      @click="emit('step', 1)"
    >
      +
    </button>
  </template>
</template>
