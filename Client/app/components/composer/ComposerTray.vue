<script setup lang="ts">
// Adaptive interior metadata footer inside FlowField: screen calendar day, AI department, captured property pills,
// active template, and desktop Enter hint. Hidden completely when empty.
import type { Id, RecTemplate } from '~/domain/types'
import type { CapturedChip } from '~/domain/capture'
import CaptureChips from '../common/CaptureChips.vue'

defineProps<{
  screenDay: string | null
  boardStage?: string | null
  detectedDept: string | null
  captured: CapturedChip[]
  template: RecTemplate | null
  showAiHint: boolean
  hasWords: boolean
}>()

const emit = defineEmits<{
  dropCaptured: [propId: Id]
  dropTemplate: []
}>()
</script>

<template>
  <div
    class="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 rounded-b-2xl border-t border-line bg-card/55 px-3 py-1.5 text-xs dark:border-line2/80"
    data-composer-tray
  >
    <div class="flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-1">
      <span
        v-if="screenDay"
        class="inline-flex items-center gap-1 text-toned"
      >
        <UIcon
          name="i-lucide-calendar"
          class="size-3.5 shrink-0 text-dimmed"
        />
        <span>На {{ screenDay }}</span>
      </span>
      <span
        v-if="boardStage"
        class="inline-flex items-center gap-1 text-toned"
        data-tray-stage
      >
        <UIcon
          name="i-lucide-columns-3"
          class="size-3.5 shrink-0 text-dimmed"
        />
        <span>В «{{ boardStage }}»</span>
      </span>
      <span
        v-if="detectedDept"
        class="inline-flex items-center gap-1 text-toned"
        data-tray-dept
      >
        <UIcon
          name="i-lucide-tag"
          class="size-3.5 shrink-0 text-dimmed"
        />
        <span>{{ detectedDept }}</span>
      </span>
      <CaptureChips
        :chips="captured"
        @drop="emit('dropCaptured', $event)"
      />
      <button
        v-if="template"
        type="button"
        class="relative inline-flex cursor-pointer items-center gap-1 font-medium text-accent-ink hover:underline after:absolute after:-inset-x-1 after:-inset-y-2"
        :aria-label="`Шаблон: ${template.name}. Убрать шаблон`"
        @pointerdown.prevent
        @mousedown.prevent
        @click="emit('dropTemplate')"
      >
        <UIcon
          name="cer:stamp"
          class="size-3.5 shrink-0"
        />
        <span>{{ template.name }}</span>
        <UIcon
          name="i-lucide-x"
          class="size-3.5 shrink-0 opacity-75"
        />
      </button>
      <span
        v-if="showAiHint"
        class="inline-flex items-center gap-1 text-toned"
      >
        <UIcon
          name="i-lucide-sparkles"
          class="size-3.5 shrink-0 text-accent"
        />
        <span>Подобрано ИИ</span>
      </span>
    </div>
    <span
      v-if="hasWords"
      class="hidden shrink-0 text-dimmed lg:inline"
      aria-hidden="true"
    >Enter ↵</span>
  </div>
</template>
