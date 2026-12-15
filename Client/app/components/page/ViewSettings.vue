<script setup lang="ts">
// Compact Notion/Antigravity-style page & view settings hub: ordered from daily slicing to rare setup,
// with focused in-place drill-down sub-sheets (Layout, Grouping, Properties, Summary, Source, Page options).
import { computed, nextTick, ref, useTemplateRef, watch } from 'vue'
import type { Id, Layout, Page, ViewDef, ViewSource } from '~/domain/types'
import { useDataStore } from '~/stores/data'
import { useNotify } from '~/composables/useNotify'
import { LIFTED, useDragSort } from '~/composables/useDragSort'
import { boardProp, groupOptions } from '~/domain/views'
import { LAYOUT_NAMES, nameForLayout } from '~/domain/templates'
import { pageHasSubitems, propList, TYPE_ICONS, TYPE_NAMES } from '~/domain/props'
import { collects, doneChoice, filterWords, onlyCollects, SOURCES, togglePicked } from '~/domain/collect'
import { fold } from '~/domain/text'
import { uid } from '~/domain/ids'
import { disableStock, restoreStockView, stockView as findStockView, type StockMode } from '~/domain/stock'
import CheckBox from '../common/CheckBox.vue'
import PageTile from '../common/PageTile.vue'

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
const notify = useNotify()

/** By ids, from the store: «Отменить» may run after this sheet has gone */
function patchView(pageId: Id, viewId: Id, p: Partial<ViewDef>) {
  const page = data.pages[pageId]
  if (page) data.updatePage(pageId, { views: page.views.map(v => v.id === viewId ? { ...v, ...p } : v) })
}
function patch(p: Partial<ViewDef>) {
  patchView(props.page.id, props.view.id, p)
}

// ---------- Layout ----------

const LAYOUTS: { value: Layout, label: string, hint: string, icon: string }[] = [
  { value: 'list', label: 'Список', hint: 'Компактные строки с быстрым вводом', icon: 'i-lucide-list' },
  { value: 'table', label: 'Таблица', hint: 'Колонки свойств и быстрые ячейки', icon: 'i-lucide-table-2' },
  { value: 'board', label: 'Доска', hint: 'Карточки по колонкам и статусам', icon: 'i-lucide-columns-3' },
  { value: 'calendar', label: 'Календарь', hint: 'Записи со сроком по дням месяца', icon: 'i-lucide-calendar' }
]
const availableLayouts = computed(() =>
  collecting.value ? LAYOUTS.filter(l => l.value === 'list' || l.value === 'calendar') : LAYOUTS
)
const currentLayoutMeta = computed(() => LAYOUTS.find(l => l.value === props.view.layout) ?? LAYOUTS[0]!)

const GENERIC_LAYOUT_RE = new RegExp(`^(${Object.values(LAYOUT_NAMES).join('|')})(?: \\d+)?$`)

/** Only auto-rename when the view currently wears a generic layout name — never clobber semantic names like «Купить». */
function setLayout(v: Layout) {
  const generic = !props.view.named && GENERIC_LAYOUT_RE.test(props.view.name.trim())
  patch({ layout: v, ...(generic ? { name: nameForLayout(props.page.views, v, props.view.id) } : {}) })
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
const name = computed({ get: () => props.view.name, set: (v: string) => patch({ name: v, named: true }) })
watch(() => props.screen, async (s) => {
  if (s !== 'rename-view') return
  await nextTick()
  nameInput.value?.focus()
  nameInput.value?.select()
})

const collecting = computed(() => collects(props.view))

// ---------- Grouping ----------

const supportsGrouping = computed(() => !collecting.value && (props.view.layout === 'list' || props.view.layout === 'board'))
const groups = computed(() => groupOptions(props.page).filter(g => props.view.layout !== 'board' || g.value !== null))
const groupBy = computed(() => {
  const { layout, groupBy } = props.view
  return layout === 'board' && groupBy !== 'due' ? boardProp(props.page, groupBy)?.id ?? null : groupBy
})
const groupLabel = computed(() => groups.value.find(g => g.value === groupBy.value)?.label ?? (props.view.layout === 'board' ? 'Не выбрано' : 'Без групп'))

// ---------- Filter & sort summary ----------

const SORT_LABELS: Partial<Record<ViewDef['sort'], string>> = {
  due: 'По сроку',
  name: 'По названию',
  created: 'Сначала новые',
  updated: 'По изменению'
}
const sortSummary = computed(() => {
  if (props.view.layout === 'calendar') return ''
  const arrow = props.view.sortDir === 'desc' ? ' ↓' : props.view.sortDir === 'asc' ? ' ↑' : ''
  if (!collecting.value && props.view.sortProp) {
    const p = props.page.props.find(x => x.id === props.view.sortProp)
    return p ? `${p.name}${arrow}` : ''
  }
  const effSort = collecting.value && props.view.sort === 'manual' ? 'due' : props.view.sort
  const base = SORT_LABELS[effSort] ?? ''
  return base ? `${base}${props.view.sortDir ? arrow : ''}` : ''
})

const hasFilter = computed(() => props.page.kind !== 'today')
const stockAmountIds = computed(() => new Set((props.page.stocks ?? []).map(s => s.amountProp)))
const defaultDone = computed<'open' | 'all'>(() =>
  props.view.stock?.mode === 'stock' ? 'all' : (props.page.hasDone || collecting.value) ? 'open' : 'all'
)
const hasActiveFilterOrSort = computed(() => {
  const defaultCollectSort = collecting.value && (props.view.sort === 'manual' || props.view.sort === 'due') && !props.view.sortDir
  if (sortSummary.value && !defaultCollectSort) return true
  if (Object.values(props.view.selectFilters ?? {}).some(v => v.length)) return true
  if (props.view.dues?.length) return true
  if ((props.page.hasDone || collecting.value) && doneChoice(props.view) !== defaultDone.value) return true
  return props.view.filter.some(r => r.field !== 'done' && r.field !== 'due' && !(r.op === 'empty' && stockAmountIds.value.has(r.field)))
})
const filterText = computed(() => {
  const choices = collecting.value
    ? []
    : Object.entries(props.view.selectFilters ?? {}).flatMap(([id, values]) => {
        if (!values.length) return []
        const property = props.page.props.find(p => p.id === id && p.type === 'select')
        const names = values.map(value => property?.options?.find(o => o.id === value)?.name ?? `удалённый вариант ${value}`)
        return [`${property?.name ?? `удалённое свойство ${id}`}: ${names.join(', ')}`]
      })
  const text = [filterWords(props.page, props.view), ...choices, sortSummary.value].filter(Boolean).join(' · ')
  return text || 'По умолчанию'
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

// ---------- Source («Откуда записи») ----------

const canFrom = computed(() => props.page.kind === 'page')
const from = computed(() => props.view.from ?? 'self')
const SOURCE_HINTS: Record<ViewSource, string> = {
  self: 'Только записи этой страницы',
  pick: 'Собирать с выбранных страниц',
  all: 'Собирать со всех страниц'
}
const sourceLabel = computed(() => {
  if (from.value === 'pick') {
    const n = props.view.pages?.length ?? 0
    return n ? `${n} стр.` : 'Выбранные'
  }
  return SOURCES.find(s => s.value === from.value)?.label ?? 'Эта страница'
})
const pickablePages = computed(() =>
  data.livePages.filter(p => (p.kind === 'page' && !onlyCollects(p)) || p.kind === 'inbox')
)
const pickedPageSet = computed(() => new Set(props.view.pages ?? []))

function toggleSourcePage(pageId: Id) {
  patch({ pages: togglePicked(props.view, pageId) })
}

function setFrom(v: ViewSource) {
  if (v === from.value) return
  const { id: pageId } = props.page
  const { id: viewId, name } = props.view
  const before: Partial<ViewDef> = { from: props.view.from, pages: props.view.pages, layout: props.view.layout }
  const own = data.liveRecords.some(r => r.pageId === pageId)
  const first = v === 'pick' && !props.view.pages?.length
  // Collecting views support List and Calendar cleanly across heterogeneous pages
  const fixLayout = v !== 'self' && (props.view.layout === 'board' || props.view.layout === 'table') ? { layout: 'list' as const } : {}
  patch({ from: v, ...fixLayout, ...(first ? { pages: own ? [pageId] : [] } : {}) })
  notify(`Вид «${name}»: ${SOURCES.find(s => s.value === v)!.notice}`, { label: 'Отменить', run: () => patchView(pageId, viewId, before) })
}

// ---------- Properties visibility & order ----------

const isBoard = computed(() => props.view.layout === 'board')
const isTable = computed(() => props.view.layout === 'table')
const fieldsTitle = computed(() => isTable.value ? 'Колонки таблицы' : isBoard.value ? 'Показывать на карточке' : 'Показывать в строке')
const shownRows = computed(() => propList(props.page).map((p, index) => ({
  index,
  key: p.key,
  name: p.name,
  type: TYPE_NAMES[p.type],
  icon: p.prop?.normProp ? 'i-lucide-package' : TYPE_ICONS[p.type],
  builtin: p.builtin,
  // Keep the grouping property in the editor and drag order, but its value already labels the group.
  canToggle: !supportsGrouping.value || p.type !== 'select' || p.key !== groupBy.value
})).filter(r => !isBoard.value || !r.builtin))

const hasProperties = computed(() => !collecting.value && (props.page.kind === 'page' || shownRows.value.length > 0))
// Returning from the editor after deleting the last Inbox column can leave this sheet empty.
watch(() => props.screen === 'props' && !hasProperties.value, (empty) => {
  if (empty) emit('back')
}, { immediate: true })

const propQuery = ref('')
watch(() => props.page.id, () => {
  propQuery.value = ''
})
const showPropSearch = computed(() => shownRows.value.length >= 6)
const isPropFiltered = computed(() => showPropSearch.value && Boolean(propQuery.value.trim()))
const filteredShownRows = computed(() => {
  if (!showPropSearch.value) return shownRows.value
  const q = fold(propQuery.value.trim())
  if (!q) return shownRows.value
  return shownRows.value.filter(r => fold(r.name).includes(q) || fold(r.type).includes(q))
})

const canReorder = computed(() => props.page.kind === 'page' && !isPropFiltered.value && shownRows.value.length > 1)
const propDrag = useDragSort({
  // The board omits built-ins, but moveProp addresses the full property list.
  onDrop: (id, _group, index) => data.moveProp(props.page.id, id, shownRows.value[index]!.index),
  disabled: () => !canReorder.value
})
watch(canReorder, (on) => {
  if (!on) propDrag.cancel()
})

function isShown(key: string): boolean {
  if (key === 'note') return !props.view.noteOff
  if (isTable.value && key !== 'due') return !(props.view.hiddenCols ?? []).includes(key)
  return props.view.shown.includes(key)
}
function toggleShown(key: string, on: boolean) {
  if (key === 'note') return patch({ noteOff: !on })
  if (isTable.value && key !== 'due') {
    const hidden = (props.view.hiddenCols ?? []).filter(k => k !== key)
    patch({ hiddenCols: on ? hidden : [...hidden, key] })
    return
  }
  const shown = props.view.shown.filter(k => k !== key)
  patch({ shown: on ? [...shown, key] : shown })
}

const propsSummary = computed(() => {
  const fields = shownRows.value.filter(r => r.canToggle)
  if (!fields.length) return ''
  const visible = fields.filter(r => isShown(r.key)).length
  return `${visible} из ${fields.length}`
})

// ---------- Page capabilities (hasDone, hasSubitems, stocks) ----------

function togglePageHasDone(on: boolean) {
  data.setPageHasDone(props.page.id, on)
}

const subitemsEnabled = computed(() => pageHasSubitems(props.page, data.liveRecords))
function togglePageSubitems(on: boolean) {
  data.updatePage(props.page.id, { hasSubitems: on })
}

const missingStockViews = computed(() => (props.page.stocks ?? []).flatMap(s => (['buy', 'stock'] as const)
  .filter(mode => !findStockView(props.page, s, mode))
  .map(mode => ({ config: s, mode, label: `Вернуть вид «${mode === 'buy' ? 'Купить' : 'Запасы'}»${(props.page.stocks?.length ?? 0) > 1 ? ` · ${props.page.props.find(p => p.id === s.amountProp)?.name ?? s.amountProp}` : ''}` }))))

const pageOptionsSummary = computed(() => {
  const parts: string[] = []
  if (props.page.hasDone) parts.push('Флажки')
  if (subitemsEnabled.value) parts.push('Подпункты')
  if (props.page.stocks?.length) parts.push('Запасы')
  return parts.length ? parts.join(' · ') : 'Базовые'
})

function restore(amountProp: Id, normProp: Id, mode: StockMode) {
  const page = data.pages[props.page.id]
  const config = page?.stocks?.find(s => s.amountProp === amountProp && s.normProp === normProp)
  const next = page && config && restoreStockView(page, config, mode, uid('v'))
  if (!page || !next) return
  data.updatePage(page.id, { views: next.views, stocks: next.stocks })
  notify(`Вид «${next.views.at(-1)!.name}» добавлен`)
}

function turnOffStocks() {
  const page = data.pages[props.page.id]
  if (!page || !page.stocks?.length) return
  const snapshot = JSON.parse(JSON.stringify({
    props: page.props,
    views: page.views,
    stocks: page.stocks
  })) as Pick<Page, 'props' | 'views' | 'stocks'>
  const next = disableStock(page)
  data.updatePage(page.id, { props: next.props, views: next.views, stocks: next.stocks })
  notify('Запасы выключены · числа сохранены в свойствах', {
    label: 'Отменить',
    run: () => data.updatePage(page.id, snapshot)
  }, 8000)
}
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
      class="mx-2 my-1 border-t border-default"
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
        class="mx-2 my-1 border-t border-default"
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
        class="mx-2 my-1 border-t border-default"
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
      v-model="name"
      type="text"
      autocomplete="off"
      placeholder="Название вида"
      aria-label="Название вида"
      class="h-10.5 w-full rounded-item bg-default px-3 text-input text-highlighted ring-1 ring-inset ring-line outline-none placeholder:text-dimmed focus:ring-accent lg:h-9.5 lg:text-sm"
      @keydown.enter.prevent="emit('back')"
    >
    <div class="flex justify-end">
      <UButton
        color="primary"
        variant="solid"
        size="sm"
        @click="emit('back')"
      >
        Готово
      </UButton>
    </div>
  </div>

  <!-- Sub-sheet: Properties (visibility + search + drag reorder + edit + create) -->
  <div
    v-else-if="screen === 'props'"
    class="flex flex-col px-2 pb-1 text-sm"
  >
    <div
      v-if="propsSummary"
      class="flex items-center justify-between px-0.5 pb-1.5"
    >
      <span class="text-xs text-toned">{{ fieldsTitle }}</span>
      <span class="text-xs text-dimmed tabular-nums">{{ propsSummary }}</span>
    </div>
    <div
      v-if="showPropSearch"
      data-vaul-no-drag
      class="pb-1.5"
    >
      <div class="flex h-9 items-center gap-2 rounded-item bg-card px-2.5 ring-1 ring-inset ring-line focus-within:ring-accent">
        <UIcon
          name="i-lucide-search"
          class="size-3.75 shrink-0 text-dimmed"
        />
        <input
          v-model="propQuery"
          type="text"
          autocomplete="off"
          placeholder="Найти свойство…"
          aria-label="Найти свойство"
          class="h-full min-w-0 flex-1 bg-transparent text-input text-highlighted outline-none placeholder:text-dimmed lg:text-sm"
          @keydown.esc="(e) => { if (propQuery) { e.stopPropagation(); propQuery = '' } }"
        >
        <button
          v-if="propQuery"
          type="button"
          class="flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-full text-dimmed hover:text-highlighted"
          aria-label="Очистить поиск свойств"
          @click="propQuery = ''"
        >
          <UIcon
            name="i-lucide-x"
            class="size-3.5"
          />
        </button>
      </div>
    </div>
    <ul
      v-if="filteredShownRows.length"
      v-bind="propDrag.group('view-props')"
      class="divide-y divide-default"
      aria-label="Свойства страницы"
    >
      <li
        v-for="r in filteredShownRows"
        :key="r.key"
        v-bind="propDrag.item(r.key)"
        class="flex min-h-11 items-center gap-2 rounded-item lg:min-h-9.5"
        :class="LIFTED"
      >
        <button
          v-if="!r.builtin && (page.kind === 'page' || page.kind === 'inbox')"
          type="button"
          class="-ml-1.5 flex min-h-10 min-w-0 flex-1 cursor-pointer items-center gap-2.5 rounded-item px-1.5 text-left transition-colors hover:bg-hover active:bg-pressed lg:min-h-9"
          :aria-label="`Изменить свойство «${r.name}»`"
          @click="emit('editProp', r.key)"
        >
          <UIcon
            :name="r.icon"
            class="size-4 shrink-0 text-toned"
          />
          <span class="min-w-0 flex-1 truncate text-highlighted">{{ r.name }}</span>
          <span class="shrink-0 text-xs text-dimmed">{{ r.type }}</span>
          <UIcon
            name="i-lucide-chevron-right"
            class="size-3.5 shrink-0 text-dimmed"
          />
        </button>
        <div
          v-else
          class="flex min-w-0 flex-1 items-center gap-2.5 pr-1.5"
        >
          <UIcon
            :name="r.icon"
            class="size-4 shrink-0 text-toned"
          />
          <span class="min-w-0 flex-1 truncate text-highlighted">{{ r.name }}</span>
          <span class="shrink-0 text-xs text-dimmed">{{ r.type }}</span>
          <span
            class="w-3.5 shrink-0"
            aria-hidden="true"
          />
        </div>
        <USwitch
          v-if="r.canToggle"
          :model-value="isShown(r.key)"
          :aria-label="r.name"
          @update:model-value="v => toggleShown(r.key, v)"
        />
        <template v-if="canReorder">
          <button
            type="button"
            class="sr-only"
            tabindex="-1"
            @click="propDrag.move(r.key, -1)"
          >
            Выше: {{ r.name }}
          </button>
          <button
            type="button"
            class="sr-only"
            tabindex="-1"
            @click="propDrag.move(r.key, 1)"
          >
            Ниже: {{ r.name }}
          </button>
        </template>
      </li>
    </ul>
    <div
      v-else-if="isPropFiltered"
      class="flex items-center justify-between gap-2 py-2.5 text-sm text-toned"
    >
      <span>Свойств не найдено</span>
      <button
        type="button"
        class="hit-44 relative cursor-pointer text-accent-ink hover:underline"
        @click="propQuery = ''"
      >
        Сбросить
      </button>
    </div>

    <button
      v-if="page.kind === 'page'"
      type="button"
      class="-mx-1.5 mt-1 flex min-h-11 w-[calc(100%+0.75rem)] cursor-pointer items-center gap-2.5 rounded-item px-1.5 text-left text-highlighted transition-colors hover:bg-hover active:bg-pressed lg:min-h-9.5"
      aria-haspopup="dialog"
      @click="emit('newProp')"
    >
      <UIcon
        name="i-lucide-plus"
        class="size-4 shrink-0 text-toned"
      />Новое свойство
    </button>
  </div>

  <!-- Sub-sheet: Page capabilities (rare one-time setup) -->
  <div
    v-else-if="screen === 'page-options'"
    class="flex flex-col px-1 pb-1 text-sm"
  >
    <div class="flex min-h-12 items-center gap-2.5 px-2.5 py-1.5">
      <UIcon
        name="i-lucide-circle-check"
        class="size-4 shrink-0 text-toned"
      />
      <span class="flex min-w-0 flex-1 flex-col">
        <span class="text-highlighted">Флажки выполнения</span>
        <span class="text-xs text-toned">Отмечать записи сделанными</span>
      </span>
      <USwitch
        :model-value="page.hasDone"
        aria-label="Флажки выполнения"
        @update:model-value="togglePageHasDone"
      />
    </div>

    <div class="flex min-h-12 items-center gap-2.5 px-2.5 py-1.5">
      <UIcon
        name="i-lucide-list-tree"
        class="size-4 shrink-0 text-toned"
      />
      <span class="flex min-w-0 flex-1 flex-col">
        <span class="text-highlighted">Подпункты</span>
        <span class="text-xs text-toned">Вложенные записи и свойство на карточке</span>
      </span>
      <USwitch
        :model-value="subitemsEnabled"
        aria-label="Подпункты"
        @update:model-value="togglePageSubitems"
      />
    </div>

    <div
      class="mx-2 my-1 border-t border-default"
      role="separator"
    />

    <button
      v-if="!page.stocks?.length"
      type="button"
      class="flex min-h-12 w-full cursor-pointer items-center gap-2.5 rounded-item px-2.5 py-1.5 text-left transition-colors hover:bg-hover active:bg-pressed"
      aria-label="Включить запасы"
      @click="emit('navigate', 'stock-setup')"
    >
      <UIcon
        name="i-lucide-package"
        class="size-4 shrink-0 text-toned"
      />
      <span class="flex min-w-0 flex-1 flex-col">
        <span class="text-highlighted">Включить запасы</span>
        <span class="text-xs text-toned">Счётчик остатка, норма и возврат в покупки</span>
      </span>
      <UIcon
        name="i-lucide-chevron-right"
        class="size-4 shrink-0 text-dimmed"
      />
    </button>
    <template v-else>
      <div class="flex min-h-12 items-center gap-2.5 px-2.5 py-1.5">
        <UIcon
          name="i-lucide-package"
          class="size-4 shrink-0 text-accent-ink"
        />
        <span class="flex min-w-0 flex-1 flex-col">
          <span class="text-highlighted">Запасы включены</span>
          <span class="text-xs text-toned">Счётчик остатка и возврат в покупки</span>
        </span>
        <button
          type="button"
          class="hit-44 relative shrink-0 cursor-pointer rounded-item px-2.5 py-1 text-13 font-medium text-warn-ink transition-colors hover:bg-hover active:bg-pressed"
          @click="turnOffStocks"
        >
          Выключить
        </button>
      </div>
      <button
        v-for="item in missingStockViews"
        :key="`${item.config.amountProp}:${item.config.normProp}:${item.mode}`"
        type="button"
        class="flex min-h-11 w-full cursor-pointer items-center gap-2.5 rounded-item px-2.5 text-left text-highlighted transition-colors hover:bg-hover active:bg-pressed lg:min-h-9.5"
        @click="restore(item.config.amountProp, item.config.normProp, item.mode)"
      >
        <UIcon
          name="i-lucide-rotate-ccw"
          class="size-4 shrink-0 text-toned"
        />
        <span class="min-w-0 flex-1 truncate">{{ item.label }}</span>
      </button>
    </template>
  </div>

  <!-- Sub-sheet: Record source («Откуда записи») -->
  <div
    v-else-if="screen === 'source'"
    class="flex flex-col px-1 pb-1 text-sm"
  >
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
        class="mx-2 my-1.5 border-t border-default"
        role="separator"
      />
      <div class="px-2.5 pb-1 text-xs font-medium text-dimmed">
        Выбранные страницы
      </div>
      <div
        class="flex max-h-56 flex-col gap-0.5 overflow-y-auto"
        data-vaul-no-drag
      >
        <button
          v-for="p in pickablePages"
          :key="p.id"
          type="button"
          role="checkbox"
          :aria-checked="pickedPageSet.has(p.id)"
          class="flex min-h-10.5 w-full cursor-pointer items-center gap-2.5 rounded-item px-2.5 text-left transition-colors hover:bg-hover active:bg-pressed lg:min-h-9.5"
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
