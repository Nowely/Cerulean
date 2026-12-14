<script setup lang="ts">
// A row of a collecting view: shows the record with its home page subtitle, optional due date on the right,
// and the same calm contextual «⋯» menu as «Сегодня» (plus desktop right-click context menu).
import { computed, type FunctionalComponent } from 'vue'
import { LazyUContextMenu } from '#components'
import type { Rec, ViewDef } from '~/domain/types'
import { useNow } from '~/composables/useNow'
import { useScreen } from '~/composables/useScreen'
import { useLater } from '~/composables/useLater'
import { useRecordActions } from '~/composables/useRecordActions'
import { rowEnd } from '~/domain/collect'
import RecordLine from './RecordLine.vue'
import type { MenuItem } from '../overlay/ActionMenu.vue'

const props = defineProps<{
  rec: Rec
  view: ViewDef
  readonly?: boolean
  selectable?: boolean
  selecting?: boolean
  selected?: boolean
}>()
const emit = defineEmits<{ 'open': [], 'select': [], 'toggle-select': [shiftKey: boolean] }>()
const now = useNow()
const { isDesktop } = useScreen()
const later = useLater()
const actions = useRecordActions()

const end = computed(() => props.view.shown.includes('due') ? rowEnd(props.rec, props.view, now.value) : { text: '', late: false })
const fresh = computed(() => Date.now() - props.rec.addedAt < 5000 && !props.rec.done)

const items = computed<MenuItem[][]>(() => [
  [
    { label: 'Открыть', icon: 'i-lucide-arrow-up-right', onSelect: () => emit('open') },
    ...(props.selectable && !props.readonly ? [{ label: 'Выбрать', icon: 'i-lucide-check-square', onSelect: () => emit('select') }] : []),
    ...(props.rec.parentId ? [] : [{ label: 'Переместить на другую страницу', icon: 'i-lucide-folder-input', opens: true, onSelect: () => actions.move([props.rec.id]) }]),
    { label: props.rec.favorite === null ? 'Добавить в избранное' : 'Убрать из избранного', icon: 'i-lucide-star', onSelect: () => actions.favorite(props.rec) },
    { label: 'Скопировать текст', icon: 'i-lucide-copy', onSelect: () => actions.copy(props.rec) }
  ],
  [{ label: 'Удалить', icon: 'i-lucide-trash-2', danger: true, onSelect: () => actions.remove([props.rec.id]) }]
])
const desk = computed(() => items.value.map(g => g.map(i => ({ label: i.label, icon: i.icon, onSelect: i.onSelect, ...(i.danger ? { color: 'error' as const } : {}) }))))

const Bare: FunctionalComponent = (_, { slots }) => slots.default?.()
Bare.inheritAttrs = false
</script>

<template>
  <component
    :is="later.ready.value && isDesktop && !readonly && !selecting ? LazyUContextMenu : Bare"
    :items="desk"
  >
    <div
      class="relative mx-1 rounded-chip lg:mx-0"
      :class="{ 'fresh-bar': fresh && isDesktop, 'fresh-tint': fresh && !isDesktop }"
      data-collect-row
    >
      <RecordLine
        :rec="rec"
        :end="end.text"
        :end-late="end.late"
        :selecting="selecting"
        :selected="selected"
        :menu="!readonly ? items : undefined"
        aside
        :note="!view.noteOff"
        density="list"
        @open="emit('open')"
        @toggle-select="s => emit('toggle-select', s)"
      />
    </div>
  </component>
</template>
