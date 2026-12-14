<script setup lang="ts">
// Retired legacy chat-bot Journal route: redirect old links cleanly to Главная.
import { navigateTo } from '#imports'

await navigateTo('/', { replace: true })
</script>

<template>
  <div />
</template>
