<script setup lang="ts">
// Desktop top bar of secondary settings screens: breadcrumb slot on the left, actions on the right.
import { useScreenHeader } from '~/composables/useScreenHeader'

const header = useScreenHeader()
</script>

<template>
  <header
    class="hidden h-12 shrink-0 transition-colors lg:block"
    :class="header?.scrolled.value ? 'border-b border-line' : ''"
  >
    <div class="mx-auto flex h-full w-full max-w-196 items-center gap-1.5 px-8">
      <div class="flex min-w-0 flex-1 items-center gap-1.5 text-sm text-toned">
        <slot />
      </div>
      <slot name="actions" />
    </div>
  </header>
</template>
