<script setup lang="ts">
// Compact Notion/Antigravity-style page & view settings hub: ordered from daily slicing to rare setup,
// with focused in-place drill-down sub-sheets (Layout, Grouping, Properties, Summary, Source, Page options).
import { computed, nextTick, ref, useTemplateRef, watch } from 'vue'
import type { Id, Layout, Page, ViewDef } from '~/domain/types'
import { useDataStore } from '~/stores/data'
import { boardProp, groupOptions } from '~/domain/views'
import { showsInlineDone } from '~/domain/migrate'
import { pageHasSubitems } from '~/domain/props'
import { collects, filterWords, SOURCES } from '~/domain/collect'
import { stockSectionOwner } from '~/domain/stock'
import { layoutPatch, LAYOUTS } from './viewTabsModel'
import { viewFilters, viewSort } from './viewFilterModel'
import { propsSummaryText, shownPropRows } from './viewPropsModel'
import ViewSettingsProps from './ViewSettingsProps.vue'
import ViewSettingsPageOptions from './ViewSettingsPageOptions.vue'
import ViewSettingsSource from './ViewSettingsSource.vue'

export type ViewSettingsScreen = 'main' | 'group' | 'props' | 'summary' | 'layout' | 'rename-view' | 'page-options' | 'source'

const props = withDefaults(defineProps<{
  page: Page
  view: ViewDef
  filterLabel: string
  multiView?: boolean
  screen?: ViewSettingsScreen
}>(), { multiView: false, screen: 'main' })

const emit = defineEmits<{
  navigate: [screen: ViewSettingsScreen | 'filter' | 'new-view' | 'stock-setup']
  back: []
  remove: []
  newProp: []
  editProp: [id: Id]
}>()

const data = useDataStore()

function patch(p: Partial<ViewDef>) {
  data.updateView(props.page.id, props.view.id, p)
}

// ---------- Layout ----------

const collecting = computed(() => collects(props.view))
const availableLayouts = computed(() =>
  collecting.value ? LAYOUTS.filter(l => l.canCollect) : LAYOUTS
)
const currentLayoutMeta = computed(() => LAYOUTS.find(l => l.value === props.view.layout) ?? LAYOUTS[0]!)

function setLayout(v: Layout) {
  patch(layoutPatch(props.page.views, props.view, v))
}

function onLayoutKey(e: KeyboardEvent, index: number) {
  const list = availableLayouts.value
  const dir = e.key === 'ArrowDown' || e.key === 'ArrowRight' ? 1 : e.key === 'ArrowUp' || e.key === 'ArrowLeft' ? -1 : 0
  if (!dir || !list.length) return
  e.preventDefault()
  const nextIndex = (index + dir + list.length) % list.length
  setLayout(list[nextIndex]!.value)
  const buttons = (e.currentTarget as HTMLElement)?.parentElement?.querySelectorAll<HTMLElement>('[role="radio"]')
  buttons?.[nextIndex]?.focus()
}

// ---------- View name ----------

const nameInput = useTemplateRef<HTMLInputElement>('nameInput')
const nameDraft = ref(props.view.name)
watch([() => props.screen, () => props.view.name], async ([s, current], [prevS]) => {
  if (s === 'rename-view' && (prevS !== 'rename-view' || document.activeElement !== nameInput.value)) {
    nameDraft.value = current
  }
  if (s !== 'rename-view' || prevS === 'rename-view') return
  await nextTick()
  nameInput.value?.focus()
  nameInput.value?.select()
})
function commitViewName(close = false) {
  const clean = nameDraft.value.trim()
  if (clean) {
    if (clean !== props.view.name || !props.view.named) patch({ name: clean, named: true })
    nameDraft.value = clean
  } else {
    nameDraft.value = props.view.name
  }
  if (close) emit('back')
}

// ---------- Grouping ----------

const supportsGrouping = computed(() => !collecting.value && (props.view.layout === 'list' || props.view.layout === 'board'))
const groups = computed(() => groupOptions(props.page).filter(g => props.view.layout !== 'board' || g.value !== null))
const groupBy = computed(() => {
  const { layout, groupBy } = props.view
  return layout === 'board' && groupBy !== 'due' ? boardProp(props.page, groupBy)?.id ?? null : groupBy
})
const groupLabel = computed(() => groups.value.find(g => g.value === groupBy.value)?.label ?? (props.view.layout === 'board' ? 'Не выбрано' : 'Без групп'))
const supportsStockSection = computed(() => !!stockSectionOwner(props.page, props.view))
const hasStockSection = computed(() => supportsStockSection.value && props.view.stock?.section === true)

function toggleStockSection(section: boolean) {
  const stock = props.view.stock
  if (supportsStockSection.value && stock) patch({ stock: { ...stock, section } })
}

// ---------- Filter & sort summary ----------

const hasFilter = computed(() => props.page.kind !== 'today')
const sort = computed(() => viewSort(props.page, props.view))
const filters = computed(() => viewFilters(props.page, props.view))
const hasActiveFilterOrSort = computed(() => sort.value.active || filters.value.chips.length > 0)
const filterText = computed(() => {
  const properties = filters.value.chips.filter(c => c.field.kind === 'select' || c.field.kind === 'prop')
  return [filterWords(props.page, props.view), ...properties.map(c => c.label), sort.value.summary].filter(Boolean).join(' · ')
})

// ---------- Summary (numeric footer) ----------

const numericProps = computed(() => props.page.props.filter(p => p.type === 'number' && !props.page.props.some(x => x.normProp === p.id)))
const hasSummary = computed(() => !collecting.value && numericProps.value.length > 0 && (props.view.layout === 'list' || props.view.layout === 'table'))
const summaryItems = computed(() => [
  { label: 'Не показывать', value: 'none' },
  ...numericProps.value.flatMap(p => [
    { label: `Сумма: ${p.name}`, value: `sum:${p.id}` },
    { label: `Среднее: ${p.name}`, value: `avg:${p.id}` }
  ])
])
const summaryKey = computed(() => props.view.summary ? `${props.view.summary.op}:${props.view.summary.propId}` : 'none')
const summaryLabel = computed(() => {
  if (!props.view.summary) return 'Нет'
  return summaryItems.value.find(i => i.value === summaryKey.value)?.label ?? 'Нет'
})
function setSummary(v: string) {
  if (v === 'none') return patch({ summary: null })
  const [op, propId] = v.split(':')
  if ((op === 'sum' || op === 'avg') && propId) patch({ summary: { op, propId } })
}

// ---------- Hub summaries for delegated sub-sheets ----------

const canFrom = computed(() => props.page.kind === 'page')
const from = computed(() => props.view.from ?? 'self')
const sourceLabel = computed(() => {
  if (from.value === 'pick') {
    const n = props.view.pages?.length ?? 0
    return n ? `${n} стр.` : 'Выбранные'
  }
  return SOURCES.find(s => s.value === from.value)?.label ?? 'Эта страница'
})

const shownRows = computed(() => shownPropRows(props.page, props.view, supportsGrouping.value, groupBy.value, hasStockSection.value))
const hasProperties = computed(() => !collecting.value && (props.page.kind === 'page' || shownRows.value.length > 0))
// Returning from the editor after deleting the last Inbox column can leave this sheet empty.
watch(() => props.screen === 'props' && !hasProperties.value, (empty) => {
  if (empty) emit('back')
}, { immediate: true })
const propsSummary = computed(() => propsSummaryText(shownRows.value, props.view))

const subitemsEnabled = computed(() => pageHasSubitems(props.page, data.liveRecords))
const pageOptionsSummary = computed(() => {
  const parts: string[] = []
  if (props.page.hasDone) parts.push('Флажки')
  if (subitemsEnabled.value) parts.push('Подпункты')
  if (props.page.stocks?.length) parts.push('Запасы')
  return parts.length ? parts.join(' · ') : 'Базовые'
})
</script>

<template>
  <!-- Level 0: Compact hub ordered by relevance (daily slicing -> view structure -> page setup) -->
  <div
    v-if="screen === 'main'"
    class="flex flex-col px-1 pb-1 text-sm"
  >
    <!-- 1. Daily display & slicing -->
    <div class="flex flex-col">
      <button
        v-if="hasFilter"
        type="button"
        class="flex min-h-11 w-full cursor-pointer items-center gap-2.5 rounded-item px-2.5 text-left transition-colors hover:bg-hover active:bg-pressed lg:min-h-9.5"
        aria-haspopup="dialog"
        :aria-label="`${filterLabel}: ${filterText}`"
        @click="emit('navigate', 'filter')"
      >
        <UIcon
          name="i-lucide-list-filter"
          class="size-4 shrink-0"
          :class="hasActiveFilterOrSort ? 'text-accent-ink' : 'text-toned'"
        />
        <span class="shrink-0 text-highlighted">{{ filterLabel }}</span>
        <span
          class="min-w-0 flex-1 truncate text-right text-13"
          :class="hasActiveFilterOrSort ? 'font-medium text-accent-ink' : 'text-toned'"
        >{{ filterText }}</span>
        <UIcon
          name="i-lucide-chevron-right"
          class="size-4 shrink-0 text-dimmed"
        />
      </button>

      <button
        v-if="supportsGrouping"
        type="button"
        class="flex min-h-11 w-full cursor-pointer items-center gap-2.5 rounded-item px-2.5 text-left transition-colors hover:bg-hover active:bg-pressed lg:min-h-9.5"
        aria-haspopup="dialog"
        :aria-label="`Группировка: ${groupLabel}`"
        @click="emit('navigate', 'group')"
      >
        <UIcon
          name="i-lucide-layers"
          class="size-4 shrink-0"
          :class="groupBy ? 'text-accent-ink' : 'text-toned'"
        />
        <span class="flex-1 text-highlighted">Группировка</span>
        <span
          class="max-w-[45%] truncate text-right text-13"
          :class="groupBy ? 'font-medium text-accent-ink' : 'text-toned'"
        >{{ groupLabel }}</span>
        <UIcon
          name="i-lucide-chevron-right"
          class="size-4 shrink-0 text-dimmed"
        />
      </button>

      <div
        v-if="supportsStockSection"
        class="flex min-h-11 items-center gap-2.5 px-2.5 lg:min-h-9.5"
      >
        <UIcon
          name="i-lucide-package"
          class="size-4 shrink-0 text-toned"
        />
        <span class="flex-1 text-highlighted">Раздел «Запасы»</span>
        <USwitch
          :model-value="hasStockSection"
          aria-label="Раздел «Запасы»"
          @update:model-value="toggleStockSection"
        />
      </div>

      <div
        v-if="showsInlineDone(page, view)"
        class="flex min-h-11 items-center gap-2.5 px-2.5 lg:min-h-9.5"
      >
        <UIcon
          name="i-lucide-history"
          class="size-4 shrink-0 text-toned"
        />
        <span class="flex-1 text-highlighted">Повторное добавление</span>
        <USwitch
          data-repeat-toggle
          :model-value="view.repeatDone === true"
          aria-label="Повторное добавление"
          @update:model-value="patch({ repeatDone: $event })"
        />
      </div>

      <button
        v-if="hasProperties"
        type="button"
        class="flex min-h-11 w-full cursor-pointer items-center gap-2.5 rounded-item px-2.5 text-left transition-colors hover:bg-hover active:bg-pressed lg:min-h-9.5"
        aria-haspopup="dialog"
        :aria-label="propsSummary ? `Поля и свойства: ${propsSummary}` : 'Поля и свойства'"
        @click="emit('navigate', 'props')"
      >
        <UIcon
          name="i-lucide-list"
          class="size-4 shrink-0 text-toned"
        />
        <span class="flex-1 text-highlighted">Поля и свойства</span>
        <span
          v-if="propsSummary"
          class="shrink-0 text-13 text-toned tabular-nums"
        >{{ propsSummary }}</span>
        <UIcon
          name="i-lucide-chevron-right"
          class="size-4 shrink-0 text-dimmed"
        />
      </button>

      <button
        v-if="hasSummary"
        type="button"
        class="flex min-h-11 w-full cursor-pointer items-center gap-2.5 rounded-item px-2.5 text-left transition-colors hover:bg-hover active:bg-pressed lg:min-h-9.5"
        aria-haspopup="dialog"
        :aria-label="`Итого внизу: ${summaryLabel}`"
        @click="emit('navigate', 'summary')"
      >
        <UIcon
          name="i-lucide-sigma"
          class="size-4 shrink-0"
          :class="view.summary ? 'text-accent-ink' : 'text-toned'"
        />
        <span class="flex-1 text-highlighted">Итого внизу</span>
        <span
          class="max-w-[45%] truncate text-right text-13"
          :class="view.summary ? 'font-medium text-accent-ink' : 'text-toned'"
        >{{ summaryLabel }}</span>
        <UIcon
          name="i-lucide-chevron-right"
          class="size-4 shrink-0 text-dimmed"
        />
      </button>
    </div>

    <!-- 2. View structure (set occasionally) -->
    <div
      class="mx-2 my-1 border-t border-line"
      role="separator"
    />
    <div class="flex flex-col">
      <button
        type="button"
        class="flex min-h-11 w-full cursor-pointer items-center gap-2.5 rounded-item px-2.5 text-left transition-colors hover:bg-hover active:bg-pressed lg:min-h-9.5"
        aria-haspopup="dialog"
        :aria-label="`Макет: ${currentLayoutMeta.label}`"
        @click="emit('navigate', 'layout')"
      >
        <UIcon
          :name="currentLayoutMeta.icon"
          class="size-4 shrink-0 text-toned"
        />
        <span class="flex-1 text-highlighted">Макет</span>
        <span class="shrink-0 text-13 text-toned">{{ currentLayoutMeta.label }}</span>
        <UIcon
          name="i-lucide-chevron-right"
          class="size-4 shrink-0 text-dimmed"
        />
      </button>

      <button
        v-if="multiView"
        type="button"
        class="flex min-h-11 w-full cursor-pointer items-center gap-2.5 rounded-item px-2.5 text-left transition-colors hover:bg-hover active:bg-pressed lg:min-h-9.5"
        aria-haspopup="dialog"
        :aria-label="`Название вида: ${view.name}`"
        @click="emit('navigate', 'rename-view')"
      >
        <UIcon
          name="i-lucide-pencil"
          class="size-4 shrink-0 text-toned"
        />
        <span class="flex-1 text-highlighted">Название вида</span>
        <span class="max-w-[45%] truncate text-right text-13 text-toned">{{ view.name }}</span>
        <UIcon
          name="i-lucide-chevron-right"
          class="size-4 shrink-0 text-dimmed"
        />
      </button>

      <!-- View-level record source (this page / all pages / picked pages) -->
      <button
        v-if="canFrom"
        type="button"
        class="flex min-h-11 w-full cursor-pointer items-center gap-2.5 rounded-item px-2.5 text-left transition-colors hover:bg-hover active:bg-pressed lg:min-h-9.5"
        aria-haspopup="dialog"
        :aria-label="`Источник записей: ${sourceLabel}`"
        @click="emit('navigate', 'source')"
      >
        <UIcon
          name="i-lucide-folder-symlink"
          class="size-4 shrink-0"
          :class="collecting ? 'text-accent-ink' : 'text-toned'"
        />
        <span class="flex-1 text-highlighted">Источник записей</span>
        <span
          class="max-w-[45%] truncate text-right text-13"
          :class="collecting ? 'font-medium text-accent-ink' : 'text-toned'"
        >{{ sourceLabel }}</span>
        <UIcon
          name="i-lucide-chevron-right"
          class="size-4 shrink-0 text-dimmed"
        />
      </button>

      <button
        type="button"
        class="flex min-h-11 w-full cursor-pointer items-center gap-2.5 rounded-item px-2.5 text-left transition-colors hover:bg-hover active:bg-pressed lg:min-h-9.5"
        aria-haspopup="dialog"
        @click="emit('navigate', 'new-view')"
      >
        <UIcon
          name="i-lucide-layout-grid"
          class="size-4 shrink-0 text-toned"
        />
        <span class="flex-1 text-highlighted">Новый вид</span>
        <UIcon
          name="i-lucide-chevron-right"
          class="size-4 shrink-0 text-dimmed"
        />
      </button>
    </div>

    <!-- 3. One-time page capabilities (user pages only) -->
    <template v-if="page.kind === 'page'">
      <div
        class="mx-2 my-1 border-t border-line"
        role="separator"
      />
      <button
        type="button"
        class="flex min-h-11 w-full cursor-pointer items-center gap-2.5 rounded-item px-2.5 text-left transition-colors hover:bg-hover active:bg-pressed lg:min-h-9.5"
        aria-haspopup="dialog"
        :aria-label="`Параметры страницы: ${pageOptionsSummary}`"
        @click="emit('navigate', 'page-options')"
      >
        <UIcon
          name="i-lucide-settings-2"
          class="size-4 shrink-0 text-toned"
        />
        <span class="flex-1 text-highlighted">Параметры страницы</span>
        <span class="max-w-[45%] truncate text-right text-13 text-toned">{{ pageOptionsSummary }}</span>
        <UIcon
          name="i-lucide-chevron-right"
          class="size-4 shrink-0 text-dimmed"
        />
      </button>
    </template>

    <!-- 4. Destructive view action (multi-view only) -->
    <template v-if="multiView">
      <div
        class="mx-2 my-1 border-t border-line"
        role="separator"
      />
      <button
        type="button"
        class="flex min-h-11 w-full cursor-pointer items-center gap-2.5 rounded-item px-2.5 text-left text-warn-ink transition-colors hover:bg-hover active:bg-pressed lg:min-h-9.5"
        @click="emit('remove')"
      >
        <UIcon
          name="i-lucide-trash-2"
          class="size-4 shrink-0"
        />
        <span>Удалить вид</span>
      </button>
    </template>
  </div>

  <!-- Sub-sheet: Layout picker -->
  <div
    v-else-if="screen === 'layout'"
    class="flex flex-col gap-1 px-1 pb-1"
    role="radiogroup"
    aria-label="Макет"
  >
    <button
      v-for="(item, idx) in availableLayouts"
      :key="item.value"
      type="button"
      role="radio"
      :aria-checked="view.layout === item.value"
      :aria-label="item.label"
      :tabindex="view.layout === item.value ? 0 : -1"
      class="flex min-h-12 w-full cursor-pointer items-center gap-3 rounded-item px-2.5 py-1.5 text-left transition-colors"
      :class="view.layout === item.value ? 'bg-accent-soft text-accent-ink' : 'text-highlighted hover:bg-hover active:bg-pressed'"
      @click="setLayout(item.value)"
      @keydown="onLayoutKey($event, idx)"
    >
      <UIcon
        :name="item.icon"
        class="size-4.5 shrink-0"
        :class="view.layout === item.value ? 'text-accent-ink' : 'text-toned'"
      />
      <span class="min-w-0 flex-1">
        <span class="block text-sm font-medium">{{ item.label }}</span>
        <span
          class="block text-xs"
          :class="view.layout === item.value ? 'text-accent-ink/80' : 'text-toned'"
        >{{ item.hint }}</span>
      </span>
      <UIcon
        v-if="view.layout === item.value"
        name="i-lucide-check"
        class="size-4 shrink-0 text-accent-ink"
      />
    </button>
  </div>

  <!-- Sub-sheet: Grouping -->
  <div
    v-else-if="screen === 'group'"
    class="flex flex-col px-1 pb-1 text-sm"
    role="radiogroup"
    aria-label="Группировка"
  >
    <button
      v-for="g in groups"
      :key="g.value ?? 'none'"
      type="button"
      role="radio"
      :aria-checked="groupBy === g.value"
      class="flex min-h-11 w-full cursor-pointer items-center gap-2.5 rounded-item px-2.5 text-left transition-colors hover:bg-hover active:bg-pressed lg:min-h-9.5"
      @click="patch({ groupBy: g.value })"
    >
      <span
        class="min-w-0 flex-1 truncate"
        :class="groupBy === g.value ? 'font-medium text-accent-ink' : 'text-highlighted'"
      >{{ g.label }}</span>
      <UIcon
        v-if="groupBy === g.value"
        name="i-lucide-check"
        class="size-4 shrink-0 text-accent-ink"
      />
    </button>
  </div>

  <!-- Sub-sheet: Summary (footer aggregate) -->
  <div
    v-else-if="screen === 'summary'"
    class="flex flex-col px-1 pb-1 text-sm"
    role="radiogroup"
    aria-label="Итого внизу"
  >
    <button
      v-for="s in summaryItems"
      :key="s.value"
      type="button"
      role="radio"
      :aria-checked="summaryKey === s.value"
      class="flex min-h-11 w-full cursor-pointer items-center gap-2.5 rounded-item px-2.5 text-left transition-colors hover:bg-hover active:bg-pressed lg:min-h-9.5"
      @click="setSummary(s.value)"
    >
      <span
        class="min-w-0 flex-1 truncate"
        :class="summaryKey === s.value ? 'font-medium text-accent-ink' : 'text-highlighted'"
      >{{ s.label }}</span>
      <UIcon
        v-if="summaryKey === s.value"
        name="i-lucide-check"
        class="size-4 shrink-0 text-accent-ink"
      />
    </button>
  </div>

  <!-- Sub-sheet: Rename view -->
  <div
    v-else-if="screen === 'rename-view'"
    class="flex flex-col gap-2.5 px-2 pt-1 pb-2"
  >
    <input
      ref="nameInput"
      v-model="nameDraft"
      type="text"
      autocomplete="off"
      placeholder="Название вида"
      aria-label="Название вида"
      class="h-11 w-full rounded-item bg-default px-3 text-input text-highlighted ring-1 ring-inset ring-line outline-none placeholder:text-dimmed focus:ring-accent lg:h-9.5 lg:text-sm"
      @blur="commitViewName(false)"
      @keydown.enter.prevent="commitViewName(true)"
    >
    <div class="flex justify-end">
      <UButton
        color="primary"
        variant="solid"
        size="lg"
        class="lg:h-9 lg:text-sm"
        @click="commitViewName(true)"
      >
        Готово
      </UButton>
    </div>
  </div>

  <!-- Sub-sheet: Properties (visibility + search + drag reorder + edit + create) -->
  <ViewSettingsProps
    v-else-if="screen === 'props'"
    :page="page"
    :view="view"
    :rows="shownRows"
    :summary="propsSummary"
    @patch="patch"
    @new-prop="emit('newProp')"
    @edit-prop="id => emit('editProp', id)"
  />

  <!-- Sub-sheet: Page capabilities (rare one-time setup) -->
  <ViewSettingsPageOptions
    v-else-if="screen === 'page-options'"
    :page="page"
    @stock-setup="emit('navigate', 'stock-setup')"
  />

  <!-- Sub-sheet: Record source («Откуда записи») -->
  <ViewSettingsSource
    v-else-if="screen === 'source'"
    :page="page"
    :view="view"
    @patch="patch"
  />
</template>
