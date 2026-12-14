<script setup lang="ts">
// Retired legacy /chat route: redirect cleanly to Главная.
import { navigateTo } from '#imports'

await navigateTo('/', { replace: true })
</script>

<template>
  <div />
</template>
