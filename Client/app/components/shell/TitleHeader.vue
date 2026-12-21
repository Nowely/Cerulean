<script setup lang="ts">
// Desktop top of Настройки: aligns to the shared 48px desktop bar height, showing the screen title cleanly.
import { useScreenHeader } from '~/composables/useScreenHeader'

defineProps<{ title: string }>()
const header = useScreenHeader()
</script>

<template>
  <header
    class="hidden h-12 shrink-0 transition-colors lg:block"
    :class="header?.scrolled.value ? 'border-b border-line' : ''"
  >
    <div class="mx-auto flex h-full w-full max-w-196 items-center px-8">
      <h1 class="min-w-0 flex-1 truncate text-sm font-medium text-highlighted">
        {{ title }}
      </h1>
    </div>
  </header>
</template>
