<script setup lang="ts">
// Adaptive interior metadata footer inside FlowField: surfaces parsed due date (with repeat indicator),
// screen calendar day, AI department, deterministic offline captured property pills (removable with ×),
// active template, and desktop Enter hint. Hidden completely when empty.
import type { Due, Id, RecTemplate } from '~/domain/types'
import type { CapturedChip } from '~/domain/capture'

defineProps<{
  due: Due | null
  dueText: string
  screenDay: string | null
  detectedDept: string | null
  captured: CapturedChip[]
  template: RecTemplate | null
  showAiHint: boolean
  hasWords: boolean
}>()

const emit = defineEmits<{
  editDue: []
  dropDue: []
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
        v-if="due"
        class="inline-flex items-center gap-0.5 font-medium whitespace-nowrap text-accent-ink"
        data-date-chip
      >
        <button
          type="button"
          class="relative inline-flex cursor-pointer items-center gap-1 rounded-item hover:underline after:absolute after:-inset-x-1 after:-inset-y-2"
          :aria-label="`Срок: ${dueText}. Изменить срок`"
          @pointerdown.prevent
          @mousedown.prevent
          @click="emit('editDue')"
        >
          <UIcon
            :name="due.repeat ? 'i-lucide-repeat' : 'i-lucide-calendar'"
            class="size-3.5 shrink-0"
          />
          <span>{{ dueText }}</span>
        </button>
        <button
          type="button"
          class="relative inline-flex size-5 cursor-pointer items-center justify-center rounded-item opacity-75 transition-opacity hover:opacity-100 after:absolute after:-inset-1.5"
          :aria-label="`Убрать срок ${dueText}`"
          data-date-chip-clear
          @pointerdown.prevent
          @mousedown.prevent
          @click="emit('dropDue')"
        >
          <UIcon
            name="i-lucide-x"
            class="size-3.5 shrink-0"
          />
        </button>
      </span>
      <span
        v-else-if="screenDay"
        class="inline-flex items-center gap-1 text-toned"
      >
        <UIcon
          name="i-lucide-calendar"
          class="size-3.5 shrink-0 text-dimmed"
        />
        <span>На {{ screenDay }}</span>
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
      <button
        v-for="chip in captured"
        :key="chip.propId"
        type="button"
        class="relative inline-flex max-w-44 cursor-pointer items-center gap-1 rounded-item font-medium text-accent-ink hover:underline after:absolute after:-inset-x-1 after:-inset-y-2"
        :aria-label="`${chip.propName}: ${chip.label}. Оставить в названии`"
        data-captured-chip
        @pointerdown.prevent
        @mousedown.prevent
        @click="emit('dropCaptured', chip.propId)"
      >
        <UIcon
          :name="chip.type === 'url' ? 'i-lucide-link-2' : 'i-lucide-hash'"
          class="size-3.5 shrink-0"
        />
        <span class="truncate">{{ chip.propName }}: {{ chip.label }}</span>
        <UIcon
          name="i-lucide-x"
          class="size-3.25 shrink-0 opacity-75"
        />
      </button>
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
