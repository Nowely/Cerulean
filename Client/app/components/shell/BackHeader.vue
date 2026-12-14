<script setup lang="ts">
// Top of a pushed settings/utility screen on a phone (Настройки, Корзина, Что класть на страницы):
// neutral «‹ <parent>» and optional actions on the right. Safe-area inset is handled by AppScreen.
import { useScreenHeader } from '~/composables/useScreenHeader'

defineProps<{ to: string, label: string, title?: string, bordered?: boolean }>()
const header = useScreenHeader()
</script>

<template>
  <header
    class="relative flex h-10 shrink-0 items-center bg-canvas px-1.5 transition-colors lg:hidden"
    :class="bordered || header?.scrolled.value ? 'border-b border-line' : ''"
  >
    <NuxtLink
      :to="to"
      class="hit-44 relative flex h-8.5 min-w-0 shrink-0 items-center rounded-item pr-2 text-sm font-normal text-toned transition-colors hover:text-highlighted active:bg-pressed"
    >
      <span class="flex size-8 shrink-0 items-center justify-center">
        <UIcon
          name="i-lucide-chevron-left"
          class="size-4.5"
        />
      </span>
      <span class="truncate">{{ label }}</span>
    </NuxtLink>
    <span
      v-if="title"
      class="min-w-0 flex-1 truncate text-center text-sm font-medium text-highlighted"
      aria-hidden="true"
    >{{ title }}</span>
    <span
      v-else
      class="flex-1"
    />
    <slot />
  </header>
</template>
