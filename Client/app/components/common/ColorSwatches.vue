<script setup lang="ts">
// Single colour-swatch selector shared by GlyphPicker, PropEditor, and OptionPicker.
// Keeps the active ring token valid (`var(--elev)` or `var(--surface)`) so no copy can break dark/light focus rings.
import { LazyUTooltip } from '#components'
import { COLOR_NAMES, PAGE_COLORS, type PageColor } from '~/domain/types'
import { useLater } from '~/composables/useLater'
import { Bare } from '../record/useRecordRowModel'

const props = withDefaults(defineProps<{
  modelValue: PageColor | null
  choices?: readonly (PageColor | null)[]
  /** Surface behind the swatches so the gap ring blends cleanly (`elev` in popovers/sheets, `surface` on recessed cards) */
  surface?: 'elev' | 'surface'
  /** `sm` for inline option editor; `md` for sheet/popover colour rows */
  size?: 'sm' | 'md'
  /** Wrap each swatch in a desktop tooltip */
  tooltips?: boolean
  label?: string
}>(), {
  choices: () => PAGE_COLORS,
  surface: 'elev',
  size: 'md',
  tooltips: false,
  label: 'Цвет'
})

const emit = defineEmits<{ 'update:modelValue': [value: PageColor | null] }>()
const later = useLater()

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
    :class="tooltips ? 'flex gap-0.5' : 'grid'"
    :style="tooltips ? undefined : { gridTemplateColumns: `repeat(${choices.length}, minmax(0, 1fr))` }"
    role="group"
    :aria-label="label"
  >
    <template
      v-for="c in choices"
      :key="c ?? 'none'"
    >
      <component
        :is="later.ready.value ? LazyUTooltip : Bare"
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
      </component>
      <button
        v-else
        type="button"
        class="flex w-full cursor-pointer items-center justify-center rounded-full hover:bg-hover active:bg-pressed"
        :class="size === 'sm' ? 'h-11 lg:h-7' : 'h-11 lg:h-10'"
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
