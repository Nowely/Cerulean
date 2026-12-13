<script setup lang="ts">
// Unified Notion-style «Настроить вид» panel: layout, organization (groups/sort/filter/source),
// properties (visibility + direct edit + drag reorder + creation), stock tracking, and views in one calm place.
import { computed, ref, watch } from 'vue'
import type { GroupBy, Id, Layout, Page, ViewDef, ViewSource } from '~/domain/types'
import { useDataStore } from '~/stores/data'
import { useNotify } from '~/composables/useNotify'
import { useScreen } from '~/composables/useScreen'
import { useBackLayer } from '~/composables/useBackLayer'
import { LIFTED, useDragSort } from '~/composables/useDragSort'
import { groupOptions } from '~/domain/views'
import { LAYOUT_NAMES, nameForLayout } from '~/domain/templates'
import { propList, TYPE_ICONS, TYPE_NAMES } from '~/domain/props'
import { collects, filterWords, SOURCES } from '~/domain/collect'
import { textW } from '~/domain/fit'
import { fold } from '~/domain/text'
import { uid } from '~/domain/ids'
import { restoreStockView, stockView as findStockView, type StockMode } from '~/domain/stock'
import SegmentedControl from '../common/SegmentedControl.vue'
import StockSetup from './StockSetup.vue'

const props = withDefaults(defineProps<{
  page: Page
  view: ViewDef
  multiView?: boolean
}>(), { multiView: false })

const emit = defineEmits<{
  remove: []
  add: []
  newProp: []
  editProp: [id: Id]
  filter: []
  pickPages: []
}>()
const data = useDataStore()
const notify = useNotify()
const { isDesktop } = useScreen()
const stockSetup = ref(false)
const showSource = ref(false)
useBackLayer(() => stockSetup.value, () => {
  stockSetup.value = false
}, 2)

/** By ids, from the store: «Отменить» may run after this sheet has gone */
function patchView(pageId: Id, viewId: Id, p: Partial<ViewDef>) {
  const page = data.pages[pageId]
  if (page) data.updatePage(pageId, { views: page.views.map(v => v.id === viewId ? { ...v, ...p } : v) })
}
function patch(p: Partial<ViewDef>) {
  patchView(props.page.id, props.view.id, p)
}

// ---------- «Откуда записи» ----------

const canFrom = computed(() => props.page.kind === 'page')
const from = computed({
  get: () => props.view.from ?? 'self',
  set: (v: ViewSource) => setFrom(v)
})
const sourceLabel = computed(() => SOURCES.find(s => s.value === from.value)?.label ?? 'Эта страница')

function setFrom(v: ViewSource) {
  if (v === from.value) return
  const { id: pageId } = props.page
  const { id: viewId, name } = props.view
  const before: Partial<ViewDef> = { from: props.view.from, pages: props.view.pages }
  const own = data.liveRecords.some(r => r.pageId === pageId)
  const first = v === 'pick' && !props.view.pages?.length
  patch({ from: v, ...(first ? { pages: own ? [pageId] : [] } : {}) })
  notify(`Вид «${name}»: ${SOURCES.find(s => s.value === v)!.notice}`, { label: 'Отменить', run: () => patchView(pageId, viewId, before) })
  if (first && !own) emit('pickPages')
}
const pickCount = computed(() => props.view.pages?.length ? String(props.view.pages.length) : 'не выбраны')
const collecting = computed(() => collects(props.view))

const LAYOUTS: { value: Layout, label: string, icon: string }[] = [
  { value: 'list', label: 'Список', icon: 'i-lucide-list' },
  { value: 'table', label: 'Таблица', icon: 'i-lucide-table-2' },
  { value: 'board', label: 'Доска', icon: 'i-lucide-columns-3' },
  { value: 'calendar', label: 'Календарь', icon: 'i-lucide-calendar' }
]

const GENERIC_LAYOUT_RE = new RegExp(`^(${Object.values(LAYOUT_NAMES).join('|')})(?: \\d+)?$`)

/** Only auto-rename when the view currently wears a generic layout name — never clobber semantic names like «Купить». */
function setLayout(v: Layout) {
  const generic = !props.view.named && GENERIC_LAYOUT_RE.test(props.view.name.trim())
  patch({ layout: v, ...(generic ? { name: nameForLayout(props.page.views, v, props.view.id) } : {}) })
}

function onLayoutKey(e: KeyboardEvent, index: number) {
  const dir = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : 0
  if (!dir) return
  e.preventDefault()
  const nextIndex = (index + dir + LAYOUTS.length) % LAYOUTS.length
  setLayout(LAYOUTS[nextIndex]!.value)
  const buttons = (e.currentTarget as HTMLElement)?.parentElement?.querySelectorAll<HTMLElement>('[role="radio"]')
  buttons?.[nextIndex]?.focus()
}

const name = computed({ get: () => props.view.name, set: (v: string) => patch({ name: v, named: true }) })

const supportsGrouping = computed(() => props.view.layout === 'list' || props.view.layout === 'board')
const groups = computed(() => groupOptions(props.page).map(o => ({ label: o.label, value: o.value ?? 'none' })))
const groupBy = computed({
  get: () => props.view.groupBy ?? 'none',
  set: (v: string) => patch({ groupBy: (v === 'none' ? null : v) as GroupBy })
})

const SORT_LABELS: Partial<Record<ViewDef['sort'], string>> = {
  due: 'По сроку',
  name: 'По названию',
  created: 'Сначала новые',
  updated: 'По изменению'
}
const sortSummary = computed(() => {
  if (props.view.layout === 'calendar') return ''
  if (collecting.value) return 'По сроку'
  const arrow = props.view.sortDir === 'desc' ? ' ↓' : props.view.sortDir === 'asc' ? ' ↑' : ''
  if (props.view.sortProp) {
    const p = props.page.props.find(x => x.id === props.view.sortProp)
    return p ? `${p.name}${arrow}` : ''
  }
  const base = SORT_LABELS[props.view.sort] ?? ''
  return base ? `${base}${props.view.sortDir ? arrow : ''}` : ''
})

const hasFilter = computed(() => props.page.kind !== 'today')
const filterText = computed(() => {
  const choices = Object.entries(props.view.selectFilters ?? {}).flatMap(([id, values]) => {
    if (!values.length) return []
    const property = props.page.props.find(p => p.id === id && p.type === 'select')
    const names = values.map(value => property?.options?.find(o => o.id === value)?.name ?? `удалённый вариант ${value}`)
    return [`${property?.name ?? `удалённое свойство ${id}`}: ${names.join(', ')}`]
  })
  return [filterWords(props.page, props.view), ...choices, sortSummary.value].filter(Boolean).join(' · ')
})
const filterStacked = computed(() => !isDesktop.value && textW(filterText.value, 15) > 190)

const numericProps = computed(() => props.page.props.filter(p => p.type === 'number' && !props.page.props.some(x => x.normProp === p.id)))
const summaryItems = computed(() => [
  { label: 'Не показывать', value: 'none' },
  ...numericProps.value.flatMap(p => [
    { label: `Сумма: ${p.name}`, value: `sum:${p.id}` },
    { label: `Среднее: ${p.name}`, value: `avg:${p.id}` }
  ])
])
const summaryKey = computed({
  get: () => props.view.summary ? `${props.view.summary.op}:${props.view.summary.propId}` : 'none',
  set: (v: string) => {
    if (v === 'none') return patch({ summary: null })
    const [op, propId] = v.split(':')
    if ((op === 'sum' || op === 'avg') && propId) patch({ summary: { op, propId } })
  }
})

const shownRows = computed(() => propList(props.page).map(p => ({
  key: p.key,
  name: p.name,
  type: TYPE_NAMES[p.type],
  icon: p.prop?.normProp ? 'i-lucide-package' : TYPE_ICONS[p.type],
  builtin: p.builtin
})))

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

const propDrag = useDragSort({
  onDrop: (id, _group, index) => data.moveProp(props.page.id, id, index),
  disabled: () => props.page.kind !== 'page' || isPropFiltered.value
})
watch(isPropFiltered, (on) => {
  if (on) propDrag.cancel()
})

const isTable = computed(() => props.view.layout === 'table')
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

function togglePageHasDone(on: boolean) {
  data.setPageHasDone(props.page.id, on)
}

function removeView() {
  if (props.multiView) emit('remove')
}

const missingStockViews = computed(() => (props.page.stocks ?? []).flatMap(s => (['buy', 'stock'] as const)
  .filter(mode => !findStockView(props.page, s, mode))
  .map(mode => ({ config: s, mode, label: `Вернуть вид «${mode === 'buy' ? 'Купить' : 'Запасы'}»${(props.page.stocks?.length ?? 0) > 1 ? ` · ${props.page.props.find(p => p.id === s.amountProp)?.name ?? s.amountProp}` : ''}` }))))

function restore(amountProp: Id, normProp: Id, mode: StockMode) {
  const page = data.pages[props.page.id]
  const config = page?.stocks?.find(s => s.amountProp === amountProp && s.normProp === normProp)
  const next = page && config && restoreStockView(page, config, mode, uid('v'))
  if (!page || !next) return
  data.updatePage(page.id, { views: next.views, stocks: next.stocks })
  notify(`Вид «${next.views.at(-1)!.name}» добавлен`)
}
</script>

<template>
  <StockSetup
    v-if="stockSetup"
    :page-id="page.id"
    :view-id="view.id"
    @close="stockSetup = false"
  />
  <div
    v-else
    class="flex flex-col gap-1 px-2 pb-2"
  >
    <!-- Visual 4-tile layout switcher with roving tabindex and arrow keys -->
    <div class="pt-1">
      <p class="pb-1.5 text-cap text-toned">
        Макет
      </p>
      <div
        class="grid grid-cols-4 gap-1.5"
        role="radiogroup"
        aria-label="Как показывать"
      >
        <button
          v-for="(item, idx) in LAYOUTS"
          :key="item.value"
          type="button"
          role="radio"
          :aria-checked="view.layout === item.value"
          :tabindex="view.layout === item.value ? 0 : -1"
          class="flex cursor-pointer flex-col items-center justify-center gap-1 rounded-chip py-2.25 text-xs transition-colors"
          :class="view.layout === item.value
            ? 'bg-accent-soft font-medium text-accent-ink ring-1 ring-inset ring-accent/60'
            : 'bg-btn text-toned hover:bg-btn-pressed hover:text-highlighted active:bg-pressed'"
          @click="setLayout(item.value)"
          @keydown="onLayoutKey($event, idx)"
        >
          <UIcon
            :name="item.icon"
            class="size-4.5"
          />
          <span class="truncate">{{ item.label }}</span>
        </button>
      </div>
    </div>

    <!-- Rename view (shown when there are multiple view tabs) -->
    <label
      v-if="multiView"
      class="block pt-2.5"
    >
      <span class="block pb-1 text-cap text-toned">Название вида</span>
      <UInput
        v-model="name"
        class="w-full"
      />
    </label>

    <!-- Organization: groups, unified filter & sort, summary, source -->
    <div class="mt-2 divide-y divide-default">
      <label
        v-if="supportsGrouping"
        class="flex min-h-11.5 items-center gap-3 lg:min-h-10.5"
      >
        <span class="flex-1 text-15 text-highlighted">Группировка</span>
        <USelect
          v-model="groupBy"
          :items="groups"
          variant="ghost"
          class="min-w-36"
          :ui="{ base: 'text-toned justify-end pe-5', trailing: 'pe-0' }"
        />
      </label>

      <button
        v-if="hasFilter"
        type="button"
        class="-mx-2 flex min-h-11.5 w-[calc(100%+1rem)] cursor-pointer items-center gap-1.5 rounded-item px-2 text-left transition-colors hover:bg-hover active:bg-pressed lg:min-h-10.5"
        :class="{ 'py-2': filterStacked }"
        aria-haspopup="dialog"
        :aria-label="`Фильтр и сортировка: ${filterText}`"
        @click="emit('filter')"
      >
        <span
          class="flex min-w-0 flex-1"
          :class="filterStacked ? 'flex-col gap-0.5' : 'items-center gap-3'"
        >
          <span class="text-15 text-highlighted">Фильтр и сортировка</span>
          <span
            class="min-w-0 text-sm text-toned"
            :class="{ 'flex-1 truncate text-right': !filterStacked }"
          >{{ filterText }}</span>
        </span>
        <UIcon
          name="i-lucide-chevron-right"
          class="size-4 shrink-0 text-dimmed"
        />
      </button>

      <label
        v-if="numericProps.length && (view.layout === 'list' || view.layout === 'table')"
        class="flex min-h-11.5 items-center gap-3 lg:min-h-10.5"
      >
        <span class="flex-1 text-15 text-highlighted">Итого внизу</span>
        <USelect
          v-model="summaryKey"
          :items="summaryItems"
          variant="ghost"
          class="min-w-36"
          :ui="{ base: 'text-toned justify-end pe-5', trailing: 'pe-0' }"
        />
      </label>

      <template v-if="canFrom">
        <button
          type="button"
          class="-mx-2 flex min-h-11.5 w-[calc(100%+1rem)] cursor-pointer items-center gap-1.5 rounded-item px-2 text-left transition-colors hover:bg-hover active:bg-pressed lg:min-h-10.5"
          :aria-expanded="showSource || collecting"
          @click="showSource = !showSource"
        >
          <span class="flex-1 text-15 text-highlighted">Источник записей</span>
          <span class="text-sm text-toned">{{ sourceLabel }}</span>
          <UIcon
            name="i-lucide-chevron-down"
            class="size-4 shrink-0 text-dimmed transition-transform duration-150"
            :class="{ 'rotate-180': showSource || collecting }"
          />
        </button>
        <div
          v-if="showSource || collecting"
          class="py-2.5"
        >
          <SegmentedControl
            v-model="from"
            :options="SOURCES"
            label="Откуда записи"
          />
          <button
            v-if="from === 'pick'"
            type="button"
            class="-mx-2 mt-2 flex min-h-10 w-[calc(100%+1rem)] cursor-pointer items-center gap-3 rounded-item px-2 text-left transition-colors hover:bg-hover active:bg-pressed"
            aria-haspopup="dialog"
            @click="emit('pickPages')"
          >
            <span class="flex-1 text-sm text-highlighted">Выбранные страницы</span>
            <span class="text-sm text-toned">{{ pickCount }}</span>
            <UIcon
              name="i-lucide-chevron-right"
              class="size-4 shrink-0 text-dimmed"
            />
          </button>
        </div>
      </template>
    </div>

    <!-- Unified Properties: visibility toggle + in-place edit drill-down + drag reorder -->
    <div class="flex items-center justify-between pt-3.5 pb-1">
      <p class="text-cap text-toned">
        Поля и свойства
      </p>
      <span class="text-xs text-dimmed">
        {{ isTable ? 'Колонки' : 'В строке' }}
      </span>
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
          class="h-full min-w-0 flex-1 bg-transparent text-15 text-highlighted outline-none placeholder:text-dimmed lg:text-sm"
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
        class="flex min-h-11.5 items-center gap-2 rounded-item lg:min-h-10.5"
        :class="LIFTED"
      >
        <button
          v-if="!r.builtin && page.kind === 'page'"
          type="button"
          class="-ml-2 flex min-h-10 min-w-0 flex-1 cursor-pointer items-center gap-2.5 rounded-item px-2 text-left transition-colors hover:bg-hover active:bg-pressed"
          :aria-label="`Изменить свойство «${r.name}»`"
          @click="emit('editProp', r.key)"
        >
          <UIcon
            :name="r.icon"
            class="size-4 shrink-0 text-toned"
          />
          <span class="min-w-0 flex-1 truncate text-15 text-highlighted">{{ r.name }}</span>
          <span class="shrink-0 text-xs text-dimmed">{{ r.type }}</span>
          <UIcon
            name="i-lucide-chevron-right"
            class="size-3.5 shrink-0 text-dimmed"
          />
        </button>
        <div
          v-else
          class="flex min-w-0 flex-1 items-center gap-2.5 pr-2"
        >
          <UIcon
            :name="r.icon"
            class="size-4 shrink-0 text-toned"
          />
          <span class="min-w-0 flex-1 truncate text-15 text-highlighted">{{ r.name }}</span>
          <span class="shrink-0 text-xs text-dimmed">{{ r.type }}</span>
          <span
            class="w-3.5 shrink-0"
            aria-hidden="true"
          />
        </div>
        <USwitch
          :model-value="isShown(r.key)"
          :aria-label="r.name"
          @update:model-value="v => toggleShown(r.key, v)"
        />
        <template v-if="page.kind === 'page' && !isPropFiltered">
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
      v-else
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
      class="-mx-2 mt-0.5 flex min-h-11 w-[calc(100%+1rem)] cursor-pointer items-center gap-2.5 rounded-item px-2 text-left text-15 text-highlighted transition-colors hover:bg-hover active:bg-pressed lg:min-h-9.5"
      aria-haspopup="dialog"
      @click="emit('newProp')"
    >
      <UIcon
        name="i-lucide-plus"
        class="size-4.5 shrink-0 text-toned"
      />Новое свойство
    </button>

    <!-- Page-level settings: completion checkboxes, stock tracking, view tabs -->
    <div class="mt-2 flex flex-col gap-0.5 border-t border-line pt-2.5">
      <p class="pb-1 text-cap text-toned">
        Страница и виды
      </p>

      <div
        v-if="page.kind === 'page'"
        class="flex min-h-11 items-center gap-2.5 lg:min-h-10"
      >
        <UIcon
          name="i-lucide-circle-check"
          class="size-4.5 shrink-0 text-toned"
        />
        <span class="flex min-w-0 flex-1 flex-col">
          <span class="text-15 text-highlighted">Флажки выполнения</span>
          <span class="text-xs text-toned">Отмечать записи сделанными</span>
        </span>
        <USwitch
          :model-value="page.hasDone"
          aria-label="Флажки выполнения"
          @update:model-value="togglePageHasDone"
        />
      </div>

      <button
        v-if="page.kind === 'page' && !page.stocks?.length"
        type="button"
        class="-mx-2 flex min-h-11 w-[calc(100%+1rem)] cursor-pointer items-center gap-2.5 rounded-item px-2 py-1.5 text-left transition-colors hover:bg-hover active:bg-pressed lg:min-h-9.5"
        aria-label="Включить запасы"
        @click="stockSetup = true"
      >
        <UIcon
          name="i-lucide-package"
          class="size-4.5 shrink-0 text-toned"
        />
        <span class="flex min-w-0 flex-1 flex-col">
          <span class="text-15 text-highlighted">Включить запасы</span>
          <span class="text-xs text-toned">Счётчик остатка, норма и возврат в покупки</span>
        </span>
      </button>

      <button
        v-for="item in missingStockViews"
        :key="`${item.config.amountProp}:${item.config.normProp}:${item.mode}`"
        type="button"
        class="-mx-2 flex min-h-11 w-[calc(100%+1rem)] cursor-pointer items-center gap-2.5 rounded-item px-2 text-left text-15 text-highlighted transition-colors hover:bg-hover active:bg-pressed lg:min-h-9.5"
        @click="restore(item.config.amountProp, item.config.normProp, item.mode)"
      >
        <UIcon
          name="i-lucide-rotate-ccw"
          class="size-4.5 shrink-0 text-toned"
        />{{ item.label }}
      </button>

      <button
        type="button"
        class="-mx-2 flex min-h-11 w-[calc(100%+1rem)] cursor-pointer items-center gap-2.5 rounded-item px-2 text-left text-15 text-highlighted transition-colors hover:bg-hover active:bg-pressed lg:min-h-9.5"
        @click="emit('add')"
      >
        <UIcon
          name="i-lucide-layout-grid"
          class="size-4.5 shrink-0 text-toned"
        />Добавить вкладку вида
      </button>
    </div>

    <div
      v-if="multiView"
      class="mt-1 border-t border-line pt-1"
    >
      <button
        type="button"
        class="-mx-2 flex min-h-11 w-[calc(100%+1rem)] cursor-pointer items-center gap-2.5 rounded-item px-2 text-left text-15 text-warn-ink transition-colors hover:bg-hover active:bg-pressed lg:min-h-9.5"
        @click="removeView"
      >
        <UIcon
          name="i-lucide-trash-2"
          class="size-4.5 shrink-0"
        />Удалить вид
      </button>
    </div>
  </div>
</template>
