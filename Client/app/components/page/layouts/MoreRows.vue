<script setup lang="ts">
defineProps<{ hiddenCount: number }>()
const limit = defineModel<number>('limit', { required: true })
const batch = 200
</script>

<template>
  <button
    v-if="hiddenCount > 0"
    type="button"
    class="hit-44 relative mx-2 mt-1 flex h-10 cursor-pointer items-center rounded-item px-3 text-sm text-accent-ink hover:bg-hover active:bg-pressed lg:mx-0 lg:h-9 lg:px-2.5"
    @click="limit += batch"
  >
    Показать ещё · скрыто {{ hiddenCount }}
  </button>
</template>
