<script setup lang="ts">
// Collapsible completed section («Сделано» / «Куплено») at the bottom of open checkbox lists.
// Kept mounted by ListLayout so doneOpen survives transient empty counts and visible-ids stays in sync.
import { computed, ref, watch } from 'vue'
import type { Id, Page, Rec, ViewDef } from '~/domain/types'
import type { RepeatSource } from '~/domain/repeat'
import { useDataStore } from '~/stores/data'
import { isListPage } from '~/domain/props'
import { matchedRows, type TreeMatches } from './listTree'
import RecentDone from './RecentDone.vue'
import ActionMenu from '../../overlay/ActionMenu.vue'
import RecordRow from '../../record/RecordRow.vue'

const props = defineProps<{
  page: Page
  view: ViewDef
  doneRecords?: Rec[]
  repeatSource?: RepeatSource
  doneView?: ViewDef
  doneLabel?: string
  matches?: TreeMatches
  readonly?: boolean
  selecting?: boolean
  selectedIds?: Set<Id>
  isDesktop: boolean
  hasFocusedAddLine: () => boolean
}>()

const picking = defineModel<boolean>('picking', { required: true })
const emit = defineEmits<{
  'open': [rec: Rec]
  'start-select': [id: Id]
  'toggle-select': [id: Id, shiftKey: boolean]
  'clear-done': [ids: Id[]]
  'visible-ids': [ids: Id[]]
}>()

const data = useDataStore()

const doneOpen = ref(false)
const showAllDone = ref(false)
watch([() => props.page.id, () => props.view.id], () => {
  doneOpen.value = false
})

const inlineDone = computed(() => {
  const roots = props.doneRecords ?? []
  return props.matches ? matchedRows(roots, props.matches) : roots.map(rec => ({ rec, depth: 0 }))
})
const inlineDoneLabel = computed(() => props.doneLabel ?? (isListPage(props.page) ? 'Куплено' : 'Сделано'))
const showDoneRows = computed(() => !!props.matches || doneOpen.value)
const doneCount = computed(() => props.repeatSource?.records.length ?? inlineDone.value.length)

// The desktop add line submits on blur. Keep its draft while using the archive below it.
function keepDraft(event: MouseEvent) {
  if (props.repeatSource && props.isDesktop && props.hasFocusedAddLine()) event.preventDefault()
}

const recent = computed(() => {
  const source = props.repeatSource
  if (!source || !doneOpen.value || !source.records.length) return
  return showAllDone.value ? source.records : source.records.slice(0, 10)
})
watch(recent, (rows) => {
  if (rows) return
  showAllDone.value = false
  picking.value = false
})

const clearMenu = computed(() => {
  // The menu calls back after closing. Never sweep up records completed in the meantime.
  const records = props.repeatSource?.records ?? []
  return [[{
    label: `Очистить все · ${records.length}`,
    icon: 'i-lucide-trash-2',
    danger: true,
    onSelect: () => {
      const ids = new Set(records.map(r => r.id))
      emit('clear-done', props.repeatSource?.records.filter(r => ids.has(r.id)).map(r => r.id) ?? [])
    }
  }]]
})

const visibleDoneIds = computed<Id[]>(() => {
  if (recent.value) return recent.value.map(rec => rec.id)
  if (!props.repeatSource && showDoneRows.value) return inlineDone.value.map(row => row.rec.id)
  return []
})
watch(visibleDoneIds, ids => emit('visible-ids', ids), { immediate: true })

function disableLeaving(el: Element) {
  if (el instanceof HTMLElement) el.inert = true
}
function enableEntering(el: Element) {
  if (el instanceof HTMLElement) el.inert = false
}
</script>

<template>
  <section
    v-if="doneCount"
    class="mt-2 border-t border-line/70 pt-1.5 lg:mt-3 lg:pt-2"
    :aria-label="`${inlineDoneLabel}: ${doneCount}`"
    data-done-section
    @mousedown="keepDraft"
  >
    <div
      class="flex min-h-8 items-center gap-2 pr-3 pl-4 lg:min-h-9 lg:px-0"
      :class="{ 'sticky top-(--sticky-top,0px) z-1 bg-canvas transition-[top] duration-200 ease-out': recent }"
    >
      <span
        v-if="matches"
        class="flex items-center gap-1.5 text-cap text-toned"
      >
        {{ inlineDoneLabel }}
        <span class="font-normal text-dimmed tabular-nums">{{ doneCount }}</span>
      </span>
      <button
        v-else
        type="button"
        class="hit-44 relative flex min-w-0 cursor-pointer items-center gap-1.5 text-cap text-toned transition-colors hover:text-highlighted"
        :class="{ 'min-h-11': recent }"
        :aria-expanded="showDoneRows"
        data-done-toggle
        @click="doneOpen = !showDoneRows"
      >
        <UIcon
          name="i-lucide-chevron-down"
          class="size-3.5 shrink-0 text-dimmed transition-transform duration-150"
          :class="showDoneRows ? '' : '-rotate-90'"
        />
        <span class="truncate">{{ inlineDoneLabel }}</span>
        <span class="shrink-0 font-normal text-dimmed tabular-nums">
          {{ recent && recent.length < doneCount ? `${recent.length} из ${doneCount}` : doneCount }}
        </span>
      </button>
      <span class="flex-1" />
      <template v-if="recent">
        <button
          type="button"
          class="h-11 shrink-0 cursor-pointer px-1 text-13 font-medium text-accent-ink hover:underline"
          data-repeat-select
          :data-bulk-cancel="picking ? '' : undefined"
          @click="picking = !picking"
        >
          {{ picking ? 'Отмена' : 'Выбрать' }}
        </button>
        <ActionMenu
          v-if="!picking"
          label="Действия с завершёнными записями"
          :title="inlineDoneLabel"
          :items="clearMenu"
        />
      </template>
      <button
        v-else-if="showDoneRows && !matches && !readonly && !selecting"
        type="button"
        class="hit-44 relative cursor-pointer rounded-item px-2 py-1 text-xs text-toned transition-colors hover:bg-hover hover:text-highlighted active:bg-pressed"
        @click="emit('clear-done', inlineDone.map(row => row.rec.id))"
      >
        Очистить
      </button>
    </div>
    <RecentDone
      v-if="recent && repeatSource"
      v-model:picking="picking"
      :source="repeatSource"
      :records="recent"
      @open="emit('open', $event)"
      @more="showAllDone = true"
    />
    <Transition
      v-else
      name="mf3-fold"
      @before-enter="enableEntering"
      @before-leave="disableLeaving"
    >
      <ul
        v-if="showDoneRows"
        class="pt-0.5"
      >
        <li
          v-for="{ rec: r, depth } in inlineDone"
          :key="r.id"
          :style="{ paddingLeft: `${depth * 32}px` }"
        >
          <RecordRow
            :rec="r"
            :page="page"
            :view="doneView ?? view"
            :readonly="readonly"
            :selectable="!readonly"
            :selecting="selecting"
            :selected="Boolean(selecting && selectedIds?.has(r.id))"
            :leaving="r.id in data.leaving"
            @open="emit('open', r)"
            @select="emit('start-select', r.id)"
            @toggle-select="s => emit('toggle-select', r.id, s)"
          />
        </li>
      </ul>
    </Transition>
  </section>
</template>
