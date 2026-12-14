<script setup lang="ts">
// Inline status text on a title line («1 просрочено»), plain 13px medium tabular text without a fill.
import type { Badge } from '~/domain/summary'

defineProps<{ badge: Badge }>()
</script>

<template>
  <span
    class="shrink-0 whitespace-nowrap text-13 font-medium tabular-nums"
    :class="badge.tone === 'warn' ? 'text-warn' : 'text-accent-ink'"
  >{{ badge.text }}</span>
</template>
