<script setup lang="ts">
// Single square checkbox primitive across Cerulean: bulk selection, boolean properties, and sheet picklists.
// Matches RecordMark's 3:1 WCAG ring contrast (`border-[1.5px] border-ring bg-transparent`) so checkboxes stay
// legible on both light canvas and dark blue-graphite surfaces. Set `static` when embedded inside a row button
// that already owns `role="checkbox"`.
import { computed } from 'vue'

const props = withDefaults(defineProps<{
  checked: boolean
  indeterminate?: boolean
  label?: string
  /** `md` = 18px box (rows, cells, cards, sheets); `sm` = 16px box (dense inline chips) */
  size?: 'sm' | 'md'
  /** `accent` for selection & active properties; `toned` for muted neutral checks */
  tone?: 'accent' | 'toned'
  /** Touch hit area when interactive: `row` matches RecordMark (`size-9.5 lg:size-9`), `tight` = `size-9`, `none` = box only */
  hit?: 'row' | 'tight' | 'none'
  /** Render only the visual box (no inner `<button>`) when an enclosing button owns `role="checkbox"` */
  static?: boolean
  disabled?: boolean
  tabbable?: boolean
}>(), {
  indeterminate: false,
  label: '',
  size: 'md',
  tone: 'accent',
  hit: 'tight',
  static: false,
  disabled: false,
  tabbable: true
})

const emit = defineEmits<{ toggle: [event: MouseEvent] }>()

const active = computed(() => props.checked || props.indeterminate)
const boxClass = computed(() => [
  props.size === 'sm' ? 'size-4' : 'size-4.5',
  active.value
    ? props.tone === 'toned'
      ? 'border-toned bg-toned text-on-accent'
      : 'border-accent bg-accent text-on-accent'
    : 'border-ring bg-transparent group-hover/chk:border-toned group-active/chk:bg-pressed'
])
const iconClass = computed(() => props.size === 'sm' ? 'size-2.5' : 'size-3')
const hitClass = computed(() => {
  if (props.hit === 'row') return 'hit-44 relative size-9.5 lg:size-9'
  if (props.hit === 'tight') return 'hit-44 relative size-9'
  return ''
})
</script>

<template>
  <span
    v-if="static"
    class="inline-flex shrink-0 items-center justify-center rounded-tile-sm border-[1.5px] transition-colors duration-150"
    :class="boxClass"
    aria-hidden="true"
  >
    <svg
      v-if="indeterminate"
      :class="iconClass"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-width="3.25"
      stroke-linecap="round"
      aria-hidden="true"
    ><path d="M5 12h14" /></svg>
    <svg
      v-else-if="checked"
      :class="iconClass"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-width="3.25"
      stroke-linecap="round"
      stroke-linejoin="round"
      aria-hidden="true"
    ><path d="M20 6 9 17l-5-5" /></svg>
  </span>
  <button
    v-else
    type="button"
    role="checkbox"
    :aria-checked="indeterminate ? 'mixed' : checked"
    :aria-label="label"
    :disabled="disabled"
    :tabindex="tabbable ? undefined : -1"
    class="group/chk flex shrink-0 cursor-pointer items-center justify-center rounded-tile-sm disabled:cursor-default disabled:opacity-40"
    :class="hitClass"
    @click.stop="emit('toggle', $event)"
  >
    <span
      class="flex items-center justify-center rounded-tile-sm border-[1.5px] transition-colors duration-150"
      :class="boxClass"
    >
      <svg
        v-if="indeterminate"
        :class="iconClass"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        stroke-width="3.25"
        stroke-linecap="round"
        aria-hidden="true"
      ><path d="M5 12h14" /></svg>
      <svg
        v-else-if="checked"
        :class="iconClass"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        stroke-width="3.25"
        stroke-linecap="round"
        stroke-linejoin="round"
        aria-hidden="true"
      ><path d="M20 6 9 17l-5-5" /></svg>
    </span>
  </button>
</template>
