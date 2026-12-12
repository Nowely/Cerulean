<script setup lang="ts">
// Where a record goes, as the field shows it: sits as a quiet context selector right above the layered composer card
// (with the target page's glyph or sparkles when Авто chooses) and as a compact chip on AI multi-record split rows.
// The chip never takes the focus, so the phone keyboard stays up.
import { ref, watch } from 'vue'
import type { Glyph, PageColor } from '~/domain/types'
import PageTile from '../common/PageTile.vue'

const props = withDefaults(defineProps<{
  name: string
  /** Target page glyph (shown in the context header above the composer) */
  glyph?: Glyph | null
  color?: PageColor | null
  /** Show sparkles icon instead of a page glyph (Авто with no guess yet) */
  sparkles?: boolean
  /** Авто chose it */
  auto?: boolean
  /** A row of the field's multi-record split list: 30px, 14px, at most 132 */
  small?: boolean
}>(), { glyph: undefined, color: null, sparkles: false, auto: false, small: false })

/** A new key restarts the deepening each time the place changes */
const flash = ref(0)
watch(() => props.name, (now, before) => {
  if (props.auto && now !== before) flash.value++
})
</script>

<template>
  <button
    :key="auto ? flash : 'plain'"
    type="button"
    class="relative inline-flex max-w-full shrink-0 cursor-pointer items-center gap-1.5 whitespace-nowrap font-medium transition-colors after:absolute after:inset-x-0"
    :class="[
      small
        ? 'h-7.5 max-w-33 rounded-full pr-1.5 pl-2.25 text-sm after:-inset-y-1.75'
        : 'h-7.5 max-w-48 rounded-item pr-1.5 pl-2 text-13 after:-inset-y-1.75',
      auto
        ? 'bg-accent-soft text-accent-ink'
        : 'text-toned hover:bg-hover hover:text-highlighted active:bg-pressed',
      auto && flash ? 'place-flash' : ''
    ]"
    aria-haspopup="dialog"
    @pointerdown.prevent
    @mousedown.prevent
  >
    <UIcon
      v-if="!small && sparkles"
      name="i-lucide-sparkles"
      class="size-3.5 shrink-0 text-accent"
    />
    <PageTile
      v-else-if="!small && glyph !== undefined"
      :glyph="glyph"
      :color="color"
      :size="16"
      tint
      :accent="auto"
    />
    <span class="truncate">{{ name }}</span>
    <UIcon
      name="i-lucide-chevron-down"
      class="shrink-0"
      :class="[small ? 'size-3' : 'size-3.5', auto ? '' : 'text-dimmed']"
    />
  </button>
</template>
