<script setup lang="ts">
// Desktop top bar of secondary settings screens: breadcrumb slot on the left, actions on the right.
</script>

<template>
  <header class="hidden h-12 shrink-0 items-center gap-1.5 border-b border-default pr-3 pl-3.5 lg:flex">
    <div class="flex min-w-0 flex-1 items-center gap-1.5 text-sm text-toned">
      <slot />
    </div>
    <slot name="actions" />
  </header>
</template>
