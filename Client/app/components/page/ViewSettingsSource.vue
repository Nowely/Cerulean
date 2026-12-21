<script setup lang="ts">
// Sub-sheet for ViewSettings: view record source («Эта страница» / «Выбранные» / «Все страницы») and page checklist.
import { computed } from 'vue'
import type { Id, Page, ViewDef, ViewSource } from '~/domain/types'
import { useDataStore } from '~/stores/data'
import { useNotify } from '~/composables/useNotify'
import { SOURCES, togglePicked } from '~/domain/collect'
import { isChoosable } from '~/domain/picker'
import CheckBox from '../common/CheckBox.vue'
import PageTile from '../common/PageTile.vue'
import { layoutPatch, LAYOUTS, undoSourcePatch } from './viewTabsModel'

const props = defineProps<{
  page: Page
  view: ViewDef
}>()

const emit = defineEmits<{
  patch: [patch: Partial<ViewDef>]
}>()

const data = useDataStore()
const notify = useNotify()

const SOURCE_HINTS: Record<ViewSource, string> = {
  self: 'Только записи этой страницы',
  pick: 'Собирать с выбранных страниц',
  all: 'Собирать со всех страниц'
}

const from = computed(() => props.view.from ?? 'self')
const currentLayoutMeta = computed(() => LAYOUTS.find(l => l.value === props.view.layout) ?? LAYOUTS[0]!)
const hasOwnRecords = computed(() => data.liveRecords.some(r => r.pageId === props.page.id))
const pickedPageSet = computed(() => new Set(props.view.pages ?? []))
const pickablePages = computed(() => {
  // Keep the page's own records selectable even after its last view starts collecting.
  const live = data.livePages.filter(p => isChoosable(p) || pickedPageSet.value.has(p.id)
    || (p.id === props.page.id && hasOwnRecords.value))
  const missing = [...pickedPageSet.value].filter(id => !data.pages[id] || data.pages[id].deletedAt)
  return [...live, ...missing.map(id => ({ id, title: 'Недоступная страница', glyph: null }))]
})

function toggleSourcePage(pageId: Id) {
  emit('patch', { pages: togglePicked(props.view, pageId) })
}

function setFrom(v: ViewSource) {
  if (v === from.value) return
  const { id: pageId } = props.page
  const before = props.view
  const first = v === 'pick' && !props.view.pages?.length
  const fixLayout = v !== 'self' && !currentLayoutMeta.value.canCollect ? layoutPatch(props.page.views, props.view, 'list') : {}
  emit('patch', { from: v, ...fixLayout, ...(first ? { pages: hasOwnRecords.value ? [pageId] : [] } : {}) })
  notify(`Вид «${fixLayout.name ?? before.name}»: ${SOURCES.find(s => s.value === v)!.notice}`, {
    label: 'Отменить',
    run: () => {
      const current = data.pages[pageId]?.views.find(view => view.id === before.id)
      if (current) data.updateView(pageId, before.id, undoSourcePatch(before, current, fixLayout.layout))
    }
  })
}
</script>

<template>
  <div class="flex flex-col px-1 pb-1 text-sm">
    <div
      class="flex flex-col gap-0.5"
      role="radiogroup"
      aria-label="Откуда записи"
    >
      <button
        v-for="s in SOURCES"
        :key="s.value"
        type="button"
        role="radio"
        :aria-checked="from === s.value"
        :aria-label="s.label"
        class="flex min-h-12 w-full cursor-pointer items-center gap-3 rounded-item px-2.5 py-1.5 text-left transition-colors"
        :class="from === s.value ? 'bg-accent-soft text-accent-ink' : 'text-highlighted hover:bg-hover active:bg-pressed'"
        @click="setFrom(s.value)"
      >
        <span class="min-w-0 flex-1">
          <span class="block font-medium">{{ s.label }}</span>
          <span
            class="block text-xs"
            :class="from === s.value ? 'text-accent-ink/80' : 'text-toned'"
          >{{ SOURCE_HINTS[s.value] }}</span>
        </span>
        <UIcon
          v-if="from === s.value"
          name="i-lucide-check"
          class="size-4 shrink-0 text-accent-ink"
        />
      </button>
    </div>
    <template v-if="from === 'pick'">
      <div
        class="mx-2 my-1.5 border-t border-line"
        role="separator"
      />
      <div class="px-2.5 pb-1 text-xs font-medium text-dimmed">
        Выбранные страницы
      </div>
      <div
        class="flex max-h-56 flex-col gap-0.5 overflow-y-auto overscroll-contain"
        data-vaul-no-drag
      >
        <button
          v-for="p in pickablePages"
          :key="p.id"
          type="button"
          role="checkbox"
          :aria-checked="pickedPageSet.has(p.id)"
          class="flex min-h-11 w-full cursor-pointer items-center gap-2.5 rounded-item px-2.5 text-left transition-colors hover:bg-hover active:bg-pressed lg:min-h-9.5"
          @click="toggleSourcePage(p.id)"
        >
          <CheckBox
            :checked="pickedPageSet.has(p.id)"
            size="sm"
            static
          />
          <PageTile
            :glyph="p.glyph"
            :size="16"
          />
          <span class="min-w-0 flex-1 truncate text-highlighted">{{ p.title || 'Без названия' }}</span>
        </button>
      </div>
    </template>
  </div>
</template>
