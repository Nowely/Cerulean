<script setup lang="ts">
// Single collapsible top bar for pushed content screens (/p/[id], /r/[id], /t/[id]).
// Safe-area inset is handled by AppScreen's opaque cap; this bar stays a crisp 40px on phone and 48px on desktop,
// with neutral back navigation, non-overlapping flex breadcrumbs when collapsed, and tap-to-top on the collapsed title.
// Uses `isDesktop` so only one action menu instance mounts per screen.
import { useScreen } from '~/composables/useScreen'
import { useScreenHeader } from '~/composables/useScreenHeader'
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
const header = useScreenHeader()
</script>

<template>
  <header
    v-if="!isDesktop"
    class="relative flex h-10 shrink-0 items-center bg-canvas px-1.5 transition-colors"
    :class="collapsed ? 'border-b border-line' : ''"
  >
    <BackLink
      v-slot="{ label }"
      :to="backTo"
      :label="backLabel"
      class="hit-44 relative flex h-8.5 shrink-0 items-center rounded-item text-toned transition-colors hover:text-highlighted active:bg-pressed"
      :class="collapsed
        ? 'w-8 justify-center'
        : ['min-w-0 pr-2 text-sm font-normal', capBack ? 'max-w-56' : '']"
    >
      <span class="flex size-8 shrink-0 items-center justify-center">
        <UIcon
          name="i-lucide-chevron-left"
          class="size-4.5"
        />
      </span>
      <span
        v-if="!collapsed"
        class="truncate"
      >{{ label }}</span>
    </BackLink>
    <Transition
      enter-active-class="transition-opacity duration-150"
      enter-from-class="opacity-0"
    >
      <button
        v-if="collapsed && collapsedTitle"
        type="button"
        class="min-w-0 flex-1 cursor-pointer truncate rounded-item py-1 pr-2 text-left text-sm font-medium text-highlighted transition-colors active:bg-pressed"
        aria-label="Наверх"
        data-collapsed-title
        @click="header?.scrollTop()"
      >
        {{ collapsedTitle }}
      </button>
    </Transition>
    <span
      v-if="!(collapsed && collapsedTitle)"
      class="flex-1"
    />
    <span
      class="flex shrink-0 items-center gap-0.5"
      data-page-dots
    >
      <slot name="actions" />
    </span>
  </header>
  <header
    v-else
    class="relative flex h-12 shrink-0 items-center transition-colors"
    :class="collapsed ? 'border-b border-line' : ''"
    :data-slim="collapsed || undefined"
  >
    <div class="mx-auto flex h-full w-full max-w-204 min-w-0 items-center gap-1.5 pr-14 pl-8">
      <BackLink
        v-if="desktopBack"
        v-slot="{ label }"
        :to="backTo"
        :label="backLabel"
        class="flex h-8 min-w-0 shrink-0 items-center gap-0.5 rounded-item pr-2 pl-1 text-sm font-normal text-toned transition-colors hover:bg-hover hover:text-highlighted active:bg-pressed"
        :class="collapsed ? 'max-w-44' : 'max-w-60'"
        data-record-back
      >
        <UIcon
          name="i-lucide-chevron-left"
          class="size-4.5 shrink-0"
        /><span class="truncate">{{ label }}</span>
      </BackLink>
      <span
        v-if="desktopBack && collapsed && collapsedTitle"
        class="shrink-0 text-sm text-dimmed"
        aria-hidden="true"
      >/</span>
      <Transition
        enter-active-class="transition-opacity duration-150"
        enter-from-class="opacity-0"
      >
        <button
          v-if="collapsed && collapsedTitle"
          type="button"
          class="min-w-0 cursor-pointer truncate rounded-item px-1 py-0.5 text-left text-sm font-medium text-highlighted transition-colors hover:bg-hover"
          aria-label="Наверх"
          data-collapsed-title
          @click="header?.scrollTop()"
        >
          {{ collapsedTitle }}
        </button>
      </Transition>
    </div>
    <span
      class="absolute top-1/2 right-3 flex -translate-y-1/2 items-center gap-0.5"
      data-page-dots
    >
      <slot name="actions" />
    </span>
  </header>
</template>
