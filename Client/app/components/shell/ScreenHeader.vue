<script setup lang="ts">
// Single collapsible top bar for pushed content screens (/p/[id], /r/[id], /t/[id]).
// Unifies phone safe-area height (`box-content h-11 pt-[env(safe-area-inset-top)]`), BackLink chrome,
// collapsed title reveal, desktop `h-15` bar with optional `data-record-back`, and right `[data-page-dots]` actions.
// Uses `isDesktop` so only one action menu instance mounts per screen.
import { useScreen } from '~/composables/useScreen'
import BackLink from './BackLink.vue'

withDefaults(defineProps<{
  backTo: string
  backLabel: string
  collapsed: boolean
  collapsedTitle?: string
  /** Show the «‹ <parent>» back link on desktop (records and templates; pages sit beside Главная so have none) */
  desktopBack?: boolean
  /** Cap mobile back label width when uncollapsed (records/templates whose parent title can be long) */
  capBack?: boolean
}>(), {
  collapsedTitle: '',
  desktopBack: false,
  capBack: false
})

const { isDesktop } = useScreen()
</script>

<template>
  <header
    v-if="!isDesktop"
    class="relative box-content flex h-11 shrink-0 items-center pt-[env(safe-area-inset-top)] pr-1.5 pl-1 transition-colors"
    :class="collapsed ? 'border-b border-line' : ''"
  >
    <BackLink
      v-slot="{ label }"
      :to="backTo"
      :label="backLabel"
      class="flex h-10 min-w-0 items-center gap-0.5 rounded-card pr-2.5 pl-1 text-sm font-medium text-accent-ink transition-colors active:bg-pressed"
      :class="collapsed ? 'max-w-[118px]' : capBack ? 'max-w-60' : ''"
    >
      <UIcon
        name="i-lucide-chevron-left"
        class="size-4.5 shrink-0"
      /><span class="truncate">{{ label }}</span>
    </BackLink>
    <span class="flex-1" />
    <span
      class="pointer-events-none absolute left-1/2 max-w-44 -translate-x-1/2 truncate text-sm font-semibold text-highlighted transition-[opacity,transform] duration-150"
      :class="collapsed ? 'opacity-100' : 'translate-y-0.5 opacity-0'"
      aria-hidden="true"
    >{{ collapsedTitle }}</span>
    <slot name="actions" />
  </header>
  <header
    v-else
    class="relative h-15 shrink-0 transition-colors"
    :class="[collapsed ? 'border-b border-line' : '', desktopBack ? 'px-8' : '']"
    :data-slim="collapsed || undefined"
  >
    <div
      v-if="desktopBack"
      class="mx-auto flex h-full w-full max-w-188 items-center"
    >
      <BackLink
        v-slot="{ label }"
        :to="backTo"
        :label="backLabel"
        class="flex h-9 min-w-0 max-w-60 items-center gap-0.5 rounded-card pr-2.5 pl-1 text-sm font-medium text-accent-ink transition-colors hover:bg-hover active:bg-pressed"
        data-record-back
      >
        <UIcon
          name="i-lucide-chevron-left"
          class="size-4.5 shrink-0"
        /><span class="truncate">{{ label }}</span>
      </BackLink>
    </div>
    <span
      class="pointer-events-none absolute top-1/2 left-1/2 flex max-w-90 -translate-x-1/2 -translate-y-1/2 items-center text-sm font-semibold text-highlighted transition-[opacity,transform] duration-150"
      :class="collapsed ? 'opacity-100' : 'translate-y-[-40%] opacity-0'"
      aria-hidden="true"
    ><span class="truncate">{{ collapsedTitle }}</span></span>
    <span
      class="absolute top-1/2 right-3 flex -translate-y-1/2 items-center gap-0.5"
      data-page-dots
    >
      <slot name="actions" />
    </span>
  </header>
</template>
