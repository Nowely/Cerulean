<script setup lang="ts">
import type { Glyph, Page } from '~/domain/types'
import type { CardLine } from '~/domain/summary'
import { pageColor } from '~/domain/look'
import PageTile from '../common/PageTile.vue'
import CountBadge from '../common/CountBadge.vue'

defineProps<{
  page?: Page
  glyph: Glyph | null
  name: string
  card: CardLine
  compact?: boolean
  system?: boolean
  shared?: boolean
  late: { text: string, tone: 'warn' } | null
  side: boolean
  freshGlyph: boolean
  fading: boolean
}>()
</script>

<template>
  <template v-if="system">
    <span
      class="relative flex size-5 shrink-0 items-center justify-center"
      data-home-glyph
    >
      <PageTile
        :glyph="glyph"
        :color="pageColor(page)"
        :size="18"
        tint
        :accent="side && freshGlyph"
        :class="{ 'transition-colors duration-1000': side && fading }"
      />
    </span>
    <span
      class="min-w-0 flex-1 truncate text-row leading-5.5 font-normal text-highlighted"
      data-name
    >{{ name }}</span>
    <span
      v-if="late"
      class="shrink-0 rounded-opt bg-warn-soft px-1.75 py-0.5 text-xs font-medium text-warn-ink tabular-nums"
    >{{ late.text }}</span>
    <span
      v-else-if="card.open"
      class="shrink-0 text-xs leading-5 text-dimmed tabular-nums"
      data-open
    ><span class="sr-only">открытых: </span>{{ card.open }}</span>
  </template>
  <template v-else>
    <span
      class="relative flex size-5 shrink-0 items-center justify-center"
      data-home-glyph
    >
      <PageTile
        :glyph="glyph"
        :color="pageColor(page)"
        :size="18"
        tint
        :accent="side && freshGlyph"
        :class="{ 'transition-colors duration-1000': side && fading }"
      />
      <span
        v-if="compact && late"
        class="absolute -top-0.5 -right-0.75 size-2 rounded-full bg-warn ring-2"
        :class="side ? 'ring-side' : 'ring-canvas'"
        role="img"
        :aria-label="late.text"
      />
    </span>
    <span class="flex min-w-0 flex-1 flex-col gap-px">
      <span class="flex min-w-0 items-center gap-1.5">
        <span
          class="min-w-0 truncate text-row leading-5.5 text-highlighted"
          :class="{ 'text-dimmed': page && !page.title }"
          data-name
        >{{ name }}</span>
        <UIcon
          v-if="shared"
          name="i-lucide-users"
          class="size-3 shrink-0 text-dimmed"
          aria-label="Общая страница"
          data-home-shared
        />
        <template v-if="!compact">
          <CountBadge
            v-if="late"
            :badge="late"
          />
          <span
            v-else-if="card.open"
            class="shrink-0 text-xs leading-5 text-dimmed tabular-nums"
            data-open
          ><span class="sr-only">открытых: </span>{{ card.open }}</span>
        </template>
      </span>
      <span
        v-if="!compact && card.line"
        class="min-w-0 truncate text-meta leading-4.25 text-toned"
        data-line
      >{{ card.line }}</span>
    </span>
  </template>
</template>
