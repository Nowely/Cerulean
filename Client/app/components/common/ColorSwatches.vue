<script setup lang="ts">
// Single colour-swatch selector shared by GlyphPicker, PropEditor, and OptionPicker.
// Keeps the active ring token valid (`var(--elev)` or `var(--surface)`) so no copy can break dark/light focus rings.
import { COLOR_NAMES, PAGE_COLORS, type PageColor } from '~/domain/types'

const props = withDefaults(defineProps<{
  modelValue: PageColor | null
  choices?: readonly (PageColor | null)[]
  /** Surface behind the swatches so the gap ring blends cleanly (`elev` in popovers/sheets, `surface` on recessed cards) */
  surface?: 'elev' | 'surface'
  /** `sm` for inline option editor; `md` for sheet/popover colour rows */
  size?: 'sm' | 'md'
  /** Spread across available width on phone sheets */
  spread?: boolean
  /** Wrap each swatch in a desktop tooltip */
  tooltips?: boolean
  label?: string
}>(), {
  choices: () => PAGE_COLORS,
  surface: 'elev',
  size: 'md',
  spread: false,
  tooltips: false,
  label: 'Цвет'
})

const emit = defineEmits<{ 'update:modelValue': [value: PageColor | null] }>()

const swatchColor = (c: PageColor | null) => c ? `var(--c-${c})` : 'var(--muted)'
const swatchLabel = (c: PageColor | null) => c ? COLOR_NAMES[c] : 'Без цвета'
const ringGap = () => props.surface === 'surface' ? 'var(--surface)' : 'var(--elev)'

function dotStyle(c: PageColor | null) {
  const bg = swatchColor(c)
  const selected = c === props.modelValue
  const outer = props.size === 'sm' ? '3.5px' : '4px'
  return {
    background: bg,
    boxShadow: selected ? `0 0 0 2px ${ringGap()}, 0 0 0 ${outer} ${bg}` : undefined
  }
}
</script>

<template>
  <div
    class="flex"
    :class="spread ? 'justify-between' : size === 'sm' ? 'flex-wrap gap-0.5' : 'gap-0.5'"
    role="group"
    :aria-label="label"
  >
    <template
      v-for="c in choices"
      :key="c ?? 'none'"
    >
      <UTooltip
        v-if="tooltips"
        :text="swatchLabel(c)"
      >
        <button
          type="button"
          class="flex shrink-0 cursor-pointer items-center justify-center rounded-full hover:bg-hover"
          :class="size === 'sm' ? 'size-7' : 'size-9'"
          :aria-label="swatchLabel(c)"
          :aria-pressed="c === modelValue"
          @click="emit('update:modelValue', c)"
        >
          <span
            class="rounded-full"
            :class="size === 'sm' ? 'size-4.5' : 'size-5.5'"
            :style="dotStyle(c)"
          />
        </button>
      </UTooltip>
      <button
        v-else
        type="button"
        class="flex shrink-0 cursor-pointer items-center justify-center rounded-full hover:bg-hover active:bg-pressed"
        :class="size === 'sm' ? 'size-7' : 'size-10'"
        :aria-label="swatchLabel(c)"
        :aria-pressed="c === modelValue"
        @click="emit('update:modelValue', c)"
      >
        <span
          class="rounded-full"
          :class="size === 'sm' ? 'size-4.5' : 'size-5.5'"
          :style="dotStyle(c)"
        />
      </button>
    </template>
  </div>
</template>
