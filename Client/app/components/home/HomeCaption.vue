<script setup lang="ts">
import { nextTick, onBeforeUnmount, ref, useTemplateRef, watch } from 'vue'
import { LazyUTooltip } from '#components'
import type { Section } from '~/domain/types'
import { useDataStore } from '~/stores/data'
import { useSide } from '~/composables/useSide'
import { useLater } from '~/composables/useLater'
import { Bare } from '../record/useRecordRowModel'
import SectionMenu from './SectionMenu.vue'

const props = defineProps<{
  id: string
  name: string
  folded: boolean
  count: number
  /** A user section: «⋯», rename */
  section?: Section
  editing?: boolean
}>()
const emit = defineEmits<{ toggle: [], done: [], add: [] }>()
const data = useDataStore()
/** In a computer's left column the caption lies on the column's surface */
const side = useSide()
const later = useLater()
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
onBeforeUnmount(() => {
  if (renaming.value) emit('done')
})
</script>

<template>
  <div
    class="group/cap sticky top-(--sticky-top,0px) z-2 mt-2 flex items-center transition-[top] duration-200 ease-out lg:mt-3"
    :class="[side ? 'bg-side' : 'bg-canvas', renaming ? 'min-h-10 py-0.5' : 'h-7 lg:h-7.5']"
  >
    <input
      v-if="renaming"
      ref="input"
      v-model="draft"
      class="h-9 min-w-0 flex-1 rounded-item bg-default px-2 text-input text-highlighted ring ring-accent outline-none"
      aria-label="Название секции"
      @keydown.enter.prevent="e => !e.isComposing && save()"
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
        class="hit-y-44 relative flex h-6 min-w-0 cursor-pointer items-center gap-1 rounded-item px-2.5 text-left text-cap text-toned transition-colors hover:text-highlighted"
        :aria-expanded="!folded"
        @click="emit('toggle')"
      >
        <span class="truncate">{{ name }}</span>
        <span
          v-if="folded"
          class="shrink-0 tabular-nums"
        >· {{ count }}</span>
        <UIcon
          name="i-lucide-chevron-down"
          class="size-3.5 shrink-0 text-dimmed transition-transform duration-150"
          :class="folded ? '-rotate-90' : ''"
        />
      </button>
    </h2>
    <SectionMenu
      v-if="!renaming && section"
      :section="section"
      :name="name"
      @rename="rename"
    />
    <component
      :is="side && later.ready.value ? LazyUTooltip : Bare"
      v-if="!renaming"
      text="Новая страница"
      :disabled="!side"
    >
      <button
        type="button"
        class="hit-y-44 relative flex h-8 w-9 shrink-0 cursor-pointer items-center justify-center rounded-item text-dimmed transition-colors hover:text-highlighted active:bg-pressed lg:w-8"
        :class="side ? 'hover:bg-side-hover' : 'hover:bg-hover'"
        aria-label="Новая страница"
        data-new-page
        @click="emit('add')"
      >
        <UIcon
          name="i-lucide-plus"
          class="size-4.25"
        />
      </button>
    </component>
  </div>
</template>
