<script setup lang="ts">
import { nextTick, ref, useTemplateRef, watch } from 'vue'
import type { Section } from '~/domain/types'
import type { Badge } from '~/domain/summary'
import { useDataStore } from '~/stores/data'
import { useSide } from '~/composables/useSide'
import SectionMenu from './SectionMenu.vue'

const props = defineProps<{
  id: string
  name: string
  folded: boolean
  count: number
  /** The strongest status of the folded pages */
  status?: Badge | null
  compact?: boolean
  /** Quick 1-tap toggle between summary and compact view (like Antigravity's Projects header) */
  showDensity?: boolean
  /** A user section: «⋯», rename */
  section?: Section
  editing?: boolean
}>()
const emit = defineEmits<{ toggle: [], done: [], add: [], toggleDensity: [] }>()
const data = useDataStore()
/** In a computer's left column the caption lies on the column's surface */
const side = useSide()
const renaming = ref(false)
const draft = ref(props.name)
const input = useTemplateRef<HTMLInputElement>('input')

async function rename() {
  draft.value = props.name
  renaming.value = true
  await nextTick()
  input.value?.select()
}
watch(() => props.editing, (v) => {
  if (v) void rename()
}, { immediate: true })

function save() {
  if (!renaming.value) return
  const n = draft.value.trim()
  if (n && props.section) data.updateSection(props.section.id, { name: n })
  renaming.value = false
  emit('done')
}
function cancel() {
  renaming.value = false
  emit('done')
}
</script>

<template>
  <div
    class="sticky top-0 z-2 mt-3.5 flex h-8 items-center"
    :class="side ? 'bg-side' : 'bg-canvas'"
  >
    <input
      v-if="renaming"
      ref="input"
      v-model="draft"
      class="h-9 min-w-0 flex-1 rounded-item bg-default px-2 text-input text-highlighted ring ring-accent outline-none"
      aria-label="Название секции"
      @keydown.enter.prevent="save"
      @keydown.esc="cancel"
      @blur="save"
    >
    <h2
      v-else
      :id="`cap-${id}`"
      class="flex min-w-0 flex-1"
    >
      <button
        type="button"
        class="hit-44 relative flex h-6 min-w-0 cursor-pointer items-center gap-1 rounded-item px-2 text-left text-cap text-toned transition-colors hover:text-highlighted"
        :aria-expanded="!folded"
        @click="emit('toggle')"
      >
        <span class="truncate">{{ name }}</span>
        <template v-if="folded">
          <span class="shrink-0 tabular-nums">· {{ count }}</span>
          <template v-if="status">
            <span
              v-if="compact"
              class="mx-0.5 size-1.5 shrink-0 rounded-full"
              :class="status.tone === 'warn' ? 'bg-warn' : 'bg-accent'"
              role="img"
              :aria-label="status.text"
            />
            <span
              v-else
              class="shrink-0 whitespace-nowrap tabular-nums"
              :class="status.tone === 'warn' ? 'text-warn' : 'text-accent-ink'"
            >· {{ status.text }}</span>
          </template>
        </template>
        <UIcon
          name="i-lucide-chevron-down"
          class="size-3.5 shrink-0 text-dimmed transition-transform duration-150"
          :class="folded ? '-rotate-90' : ''"
        />
      </button>
    </h2>
    <UTooltip
      v-if="showDensity && !renaming"
      :text="compact ? 'Со сводкой' : 'Компактный вид'"
      :disabled="!side"
    >
      <button
        type="button"
        class="relative flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-item transition-colors after:absolute after:-inset-x-1 after:-inset-y-1.5 hover:text-highlighted active:bg-pressed"
        :class="[compact ? 'text-accent-ink' : 'text-dimmed', side ? 'hover:bg-side-hover' : 'hover:bg-hover']"
        :aria-label="compact ? 'Переключить на вид со сводкой' : 'Переключить на компактный вид'"
        :aria-pressed="compact"
        data-density-toggle
        @click="emit('toggleDensity')"
      >
        <UIcon
          :name="compact ? 'i-lucide-rows-3' : 'i-lucide-rows-2'"
          class="size-4"
        />
      </button>
    </UTooltip>
    <SectionMenu
      v-if="!renaming"
      :section="section"
      :name="name"
      @rename="rename"
    />
    <UTooltip
      v-if="!renaming"
      text="Новая страница"
      :disabled="!side"
    >
      <button
        type="button"
        class="relative flex h-8 w-8.5 shrink-0 cursor-pointer items-center justify-center rounded-item text-toned transition-colors after:absolute after:-inset-x-1 after:-inset-y-1.5 hover:text-highlighted active:bg-pressed"
        :class="side ? 'hover:bg-side-hover' : 'hover:bg-hover'"
        aria-label="Новая страница"
        data-new-page
        @click="emit('add')"
      >
        <UIcon
          name="i-lucide-plus"
          class="size-4.75"
        />
      </button>
    </UTooltip>
  </div>
</template>
