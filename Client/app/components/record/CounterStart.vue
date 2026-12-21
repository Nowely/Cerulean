<script setup lang="ts">
defineProps<{ label: string }>()
</script>

<template>
  <button
    type="button"
    class="hit-44 relative inline-flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-item bg-card text-toned hover:bg-hover active:bg-pressed"
    :aria-label="label"
    data-row-count-start
  >
    <UIcon
      name="i-lucide-plus"
      class="size-3.5"
    />
  </button>
</template>
