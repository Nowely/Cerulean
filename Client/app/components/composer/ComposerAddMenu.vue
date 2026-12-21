<script setup lang="ts">
// Progressive-disclosure «+» popover inside FlowField: note line, @ mention, quick due dates,
// full date/repeat picker trigger, and target-page record templates.
// Registers capture outside-click and Escape listeners only while mounted.
import { onBeforeUnmount, onMounted, useTemplateRef } from 'vue'
import type { Due, Id, RecTemplate } from '~/domain/types'

defineProps<{
  noteOpen: boolean
  hasNote: boolean
  due: Due | null
  quickDues: { key: string, label: string }[]
  targetTemplates: RecTemplate[]
  byTemplate: Id | null
}>()

const emit = defineEmits<{
  toggleNote: []
  insertMention: []
  pickQuickDue: [dateKey: string]
  openDuePicker: []
  pickTemplate: [id: Id]
  closeOutside: []
  closeEscape: []
}>()

const box = useTemplateRef<HTMLElement>('box')

function onOutside(e: PointerEvent) {
  const t = e.target as Element | null
  if (box.value?.contains(t) || t?.closest('[data-composer-add]')) return
  emit('closeOutside')
}

function onKey(e: KeyboardEvent) {
  if (e.key !== 'Escape') return
  e.stopPropagation()
  e.preventDefault()
  emit('closeEscape')
}

onMounted(() => {
  document.addEventListener('pointerdown', onOutside, true)
  document.addEventListener('keydown', onKey, true)
})

onBeforeUnmount(() => {
  document.removeEventListener('pointerdown', onOutside, true)
  document.removeEventListener('keydown', onKey, true)
})
</script>

<template>
  <div
    ref="box"
    class="absolute bottom-[calc(100%+8px)] left-0 z-20 max-h-[min(22rem,calc(var(--vvh,100dvh)-10rem))] w-62 overflow-y-auto rounded-card border border-line bg-elev p-1.5 shadow-float dark:border-line2"
    role="menu"
    aria-label="Дополнительно к записи"
    data-composer-add-menu
  >
    <button
      type="button"
      role="menuitem"
      class="flex min-h-11 w-full cursor-pointer items-center gap-2.5 rounded-chip px-2.5 text-left text-sm text-highlighted transition-colors hover:bg-hover active:bg-pressed lg:h-10 lg:min-h-10"
      @pointerdown.prevent
      @mousedown.prevent
      @click="emit('toggleNote')"
    >
      <UIcon
        name="i-lucide-align-left"
        class="size-4 shrink-0 text-toned"
      />
      <span class="min-w-0 flex-1 truncate">{{ noteOpen && !hasNote ? 'Убрать заметку' : noteOpen ? 'К заметке' : 'Добавить заметку' }}</span>
    </button>
    <button
      type="button"
      role="menuitem"
      class="flex min-h-11 w-full cursor-pointer items-center gap-2.5 rounded-chip px-2.5 text-left text-sm text-highlighted transition-colors hover:bg-hover active:bg-pressed lg:h-10 lg:min-h-10"
      @pointerdown.prevent
      @mousedown.prevent
      @click="emit('insertMention')"
    >
      <UIcon
        name="i-lucide-at-sign"
        class="size-4 shrink-0 text-toned"
      />
      <span class="min-w-0 flex-1 truncate">Упомянуть</span>
    </button>
    <div
      class="mx-1 my-1.5 h-px bg-line"
      role="separator"
    />
    <div
      class="px-2.5 pt-0.5 pb-1 text-xs font-medium text-dimmed"
      aria-hidden="true"
    >
      Срок
    </div>
    <div class="grid grid-cols-2 gap-1 px-1 pb-1">
      <button
        v-for="c in quickDues"
        :key="c.key"
        type="button"
        role="menuitem"
        class="flex h-10 min-w-0 cursor-pointer items-center justify-center gap-1 rounded-opt px-2 text-xs font-medium transition-colors lg:h-8.5"
        :class="due?.date === c.key ? 'bg-accent-soft text-accent-ink' : 'bg-card text-highlighted hover:bg-hover active:bg-pressed'"
        @pointerdown.prevent
        @mousedown.prevent
        @click="emit('pickQuickDue', c.key)"
      >
        <span class="truncate">{{ c.label }}</span>
      </button>
    </div>
    <button
      type="button"
      role="menuitem"
      class="flex min-h-11 w-full cursor-pointer items-center gap-2.5 rounded-chip px-2.5 text-left text-sm transition-colors hover:bg-hover active:bg-pressed lg:h-9.5 lg:min-h-9.5"
      :class="due?.repeat || due?.time ? 'bg-accent-soft text-accent-ink' : 'text-highlighted'"
      data-composer-date-picker-btn
      @pointerdown.prevent
      @mousedown.prevent
      @click="emit('openDuePicker')"
    >
      <UIcon
        name="i-lucide-calendar-clock"
        class="size-4 shrink-0"
        :class="due?.repeat || due?.time ? 'text-accent' : 'text-toned'"
      />
      <span class="min-w-0 flex-1 truncate">Выбрать дату и повтор…</span>
    </button>
    <template v-if="targetTemplates.length">
      <div
        class="mx-1 my-1.5 h-px bg-line"
        role="separator"
      />
      <div
        class="px-2.5 pt-0.5 pb-1 text-xs font-medium text-dimmed"
        aria-hidden="true"
      >
        Шаблон
      </div>
      <button
        v-for="tpl in targetTemplates"
        :key="tpl.id"
        type="button"
        role="menuitem"
        class="flex min-h-11 w-full cursor-pointer items-center gap-2.5 rounded-chip px-2.5 text-left text-sm transition-colors hover:bg-hover active:bg-pressed lg:h-9.5 lg:min-h-9.5"
        :class="byTemplate === tpl.id ? 'bg-accent-soft text-accent-ink' : 'text-highlighted'"
        @pointerdown.prevent
        @mousedown.prevent
        @click="emit('pickTemplate', tpl.id)"
      >
        <UIcon
          name="cer:stamp"
          class="size-4 shrink-0 text-toned"
        />
        <span class="min-w-0 flex-1 truncate">{{ tpl.name }}</span>
        <UIcon
          v-if="byTemplate === tpl.id"
          name="i-lucide-check"
          class="size-4 shrink-0 text-accent"
        />
      </button>
    </template>
  </div>
</template>
