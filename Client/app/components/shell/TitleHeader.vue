<script setup lang="ts">
// Desktop top of Настройки: aligns to the shared 48px desktop bar height, showing the screen title cleanly.
defineProps<{ title: string }>()
</script>

<template>
  <header class="hidden h-12 shrink-0 border-b border-default lg:block lg:px-8">
    <div class="mx-auto flex h-full w-full max-w-180 items-center">
      <h1 class="min-w-0 flex-1 truncate text-sm font-medium text-highlighted">
        {{ title }}
      </h1>
    </div>
  </header>
</template>
