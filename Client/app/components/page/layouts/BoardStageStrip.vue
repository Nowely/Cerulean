<script setup lang="ts">
// Mobile board stage strip: flat stage pills that pin sticky at the top during mobile long-press drag
// so cards can drop onto any stage pill, plus discreet inline column creation on Select boards.
import { nextTick, ref, useTemplateRef } from 'vue'
import type { BoardDragState } from '~/composables/useBoardDrag'
import type { BoardColumn } from './boardModel'

defineProps<{
  columns: BoardColumn[]
  activeDrag: BoardDragState | null
  canAddCol: boolean
}>()
const stage = defineModel<string | null>('stage', { required: true })
const emit = defineEmits<{ 'add-col': [name: string] }>()

const addingCol = ref(false)
const newColName = ref('')
const newColInput = useTemplateRef<HTMLInputElement>('newColInput')

async function startAddColumn() {
  addingCol.value = true
  newColName.value = ''
  await nextTick()
  newColInput.value?.focus()
}

function submitColumn(raw = newColName.value) {
  addingCol.value = false
  newColName.value = ''
  emit('add-col', raw)
}
</script>

<template>
  <div
    class="flex flex-wrap items-center gap-x-1.5 gap-y-2 px-4 pt-2.5 pb-1.5 transition-colors"
    :class="activeDrag?.mode === 'mobile' ? 'sticky top-(--sticky-top,0px) z-20 border-b border-line bg-canvas/95 backdrop-blur-xs' : ''"
    role="tablist"
    aria-label="Колонки"
  >
    <button
      v-for="c in columns"
      :key="c.id"
      type="button"
      role="tab"
      :data-board-pill="c.id"
      :aria-selected="stage === c.id"
      class="hit-y-44 relative inline-flex min-h-9 max-w-full min-w-0 shrink-0 cursor-pointer items-center gap-1.5 rounded-chip px-2.5 text-sm transition-all"
      :class="[
        activeDrag?.target?.kind === 'pill' && activeDrag.target.colId === c.id
          ? 'scale-[1.03] bg-accent-soft font-medium text-accent-ink ring-2 ring-accent'
          : stage === c.id
            ? 'bg-elev font-medium shadow-card ring-1 ring-inset ring-line2'
            : 'bg-card active:bg-pressed',
        activeDrag?.target?.kind === 'pill' && activeDrag.target.colId === c.id
          ? ''
          : c.tone === 'warn'
            ? 'text-warn'
            : stage === c.id
              ? 'text-highlighted'
              : 'text-toned'
      ]"
      @click="stage = c.id"
    >
      <span
        v-if="c.color"
        class="size-2 shrink-0 rounded-full"
        :style="{ background: `var(--c-${c.color})` }"
        aria-hidden="true"
      />
      <span class="truncate">{{ c.name }}</span>
      <span class="text-xs text-dimmed tabular-nums">{{ c.records.length }}</span>
    </button>
    <template v-if="canAddCol && !activeDrag">
      <form
        v-if="addingCol"
        class="inline-flex items-center"
        @submit.prevent="submitColumn()"
      >
        <input
          ref="newColInput"
          v-model="newColName"
          type="text"
          placeholder="Новая колонка"
          aria-label="Название новой колонки"
          class="h-9 w-36 rounded-chip bg-elev px-2.5 text-input text-highlighted ring-1 ring-inset ring-accent outline-none placeholder:text-dimmed"
          @keydown.esc.prevent="addingCol = false"
          @blur="newColName.trim() ? submitColumn() : (addingCol = false)"
        >
      </form>
      <button
        v-else
        type="button"
        class="hit-y-44 relative inline-flex h-9 w-11 shrink-0 cursor-pointer items-center justify-center rounded-chip bg-card text-toned transition-colors active:bg-pressed"
        aria-label="Добавить колонку"
        data-board-add-col
        @click="startAddColumn"
      >
        <UIcon
          name="i-lucide-plus"
          class="size-4"
        />
      </button>
    </template>
  </div>
</template>
