<script setup lang="ts">
// Unified page/view settings drill-down overlay and new-view picker for PageView:
// owns the settings navigation stack, Back-layer bindings (orders 2-4), lazy chunk preloading, and desktop popover anchors.
import { computed, defineAsyncComponent, nextTick, ref, watch } from 'vue'
import type { Id, Layout, Page, PropDef, ViewDef } from '~/domain/types'
import { useDataStore } from '~/stores/data'
import { useScreen } from '~/composables/useScreen'
import { useLater } from '~/composables/useLater'
import { useBackLayer } from '~/composables/useBackLayer'
import AdaptiveOverlay from '../overlay/AdaptiveOverlay.vue'
import NewViewTiles from './NewViewTiles.vue'
import { insertView } from './viewTabsModel'
import type { ViewSettingsScreen } from './ViewSettings.vue'
import type { FilterField } from './viewFilterModel'

const loadViewSettings = () => import('./ViewSettings.vue')
const loadViewFilter = () => import('./ViewFilter.vue')
const loadPropEditor = () => import('./PropEditor.vue')
const loadStockSetup = () => import('./StockSetup.vue')

const ViewSettings = defineAsyncComponent(loadViewSettings)
const ViewFilter = defineAsyncComponent(loadViewFilter)
const PropEditor = defineAsyncComponent(loadPropEditor)
const StockSetup = defineAsyncComponent(loadStockSetup)

export type PageSettingsScreen
  = | { kind: ViewSettingsScreen }
    | { kind: 'filter', field: FilterField | null }
    | { kind: 'prop-create' }
    | { kind: 'prop-edit', id: Id }
    | { kind: 'new-view' }
    | { kind: 'stock-setup' }

const props = defineProps<{
  page: Page
  view: ViewDef
  multiView: boolean
  filterLabel: string
}>()

const emit = defineEmits<{
  selectView: [id: Id]
  removeView: []
}>()

const data = useDataStore()
const later = useLater()
const { isDesktop } = useScreen()

const newViewOpen = ref(false)
const newViewAnchor = ref<HTMLElement | null>(null)
function openNewView(anchor: HTMLElement | null = null) {
  newViewAnchor.value = anchor
  newViewOpen.value = true
}

function addView(layout: Layout) {
  const result = insertView(props.page.views, props.view, layout)
  data.updatePage(props.page.id, { views: result.views })
  emit('selectView', result.view.id)
  newViewOpen.value = false
  settingsOpen.value = false
}

const settingsOpen = ref(false)
const settingsStack = ref<PageSettingsScreen[]>([{ kind: 'main' }])
const currentSettings = computed<PageSettingsScreen>(() => settingsStack.value.at(-1) ?? { kind: 'main' })
const propConfirming = ref(false)
const propPickingType = ref(false)
const propTypePickedOnce = ref(false)
watch(propPickingType, (picking) => {
  if (currentSettings.value.kind === 'prop-create' && !picking) propTypePickedOnce.value = true
})

function pushSettings(screen: PageSettingsScreen) {
  propConfirming.value = false
  propTypePickedOnce.value = false
  propPickingType.value = screen.kind === 'prop-create'
  if (screen.kind === 'prop-create' || screen.kind === 'prop-edit') void loadPropEditor()
  settingsStack.value = [...settingsStack.value, screen]
}

function setFilterField(field: FilterField | null) {
  const cur = currentSettings.value
  if (cur.kind !== 'filter') return
  settingsStack.value = [...settingsStack.value.slice(0, -1), { kind: 'filter', field }]
}

const propRepickingCreate = computed(() =>
  currentSettings.value.kind === 'prop-create' && propPickingType.value && propTypePickedOnce.value
)

const settingsBackAvailable = computed(() => {
  const cur = currentSettings.value
  if (cur.kind === 'filter' && cur.field) return true
  if (propRepickingCreate.value) return true
  if (cur.kind === 'prop-edit' && (propConfirming.value || propPickingType.value)) return true
  return settingsStack.value.length > 1
})

function settingsBack() {
  const cur = currentSettings.value
  if (cur.kind === 'filter' && cur.field) {
    setFilterField(null)
    return
  }
  if (propRepickingCreate.value) {
    propPickingType.value = false
    return
  }
  if (cur.kind === 'prop-edit' && propConfirming.value) {
    propConfirming.value = false
    return
  }
  if (cur.kind === 'prop-edit' && propPickingType.value) {
    propPickingType.value = false
    return
  }
  propConfirming.value = false
  propPickingType.value = false
  propTypePickedOnce.value = false
  if (settingsStack.value.length > 1) settingsStack.value = settingsStack.value.slice(0, -1)
}

const settingsSubOpen = computed(() => {
  const cur = currentSettings.value
  return (cur.kind === 'filter' && !!cur.field)
    || propRepickingCreate.value
    || (cur.kind === 'prop-edit' && (propConfirming.value || propPickingType.value))
})
useBackLayer(() => !isDesktop.value && settingsOpen.value && settingsStack.value.length >= 2, settingsBack, 2)
useBackLayer(() => !isDesktop.value && settingsOpen.value && settingsStack.value.length >= 3, settingsBack, 3)
useBackLayer(() => !isDesktop.value && settingsOpen.value && settingsSubOpen.value, settingsBack, 4)

const filterTitle = computed(() => {
  const cur = currentSettings.value
  if (cur.kind !== 'filter' || !cur.field) return props.filterLabel
  const field = cur.field
  if (field.kind === 'sort') return 'Сортировка'
  if (field.kind === 'due') return 'Срок'
  if (field.kind === 'done') return props.page.template === 'shop' ? 'Куплено' : 'Сделано'
  if (field.kind === 'select' || field.kind === 'prop') return props.page.props.find(p => p.id === field.id)?.name ?? 'Удалённое свойство'
  return props.filterLabel
})

const SETTINGS_TITLES: Record<ViewSettingsScreen, string> = {
  'main': 'Настройки страницы',
  'layout': 'Макет',
  'group': 'Группировка',
  'props': 'Поля и свойства',
  'summary': 'Итого внизу',
  'rename-view': 'Название вида',
  'page-options': 'Параметры страницы',
  'source': 'Источник записей'
}

const settingsTitle = computed(() => {
  const cur = currentSettings.value
  if (cur.kind === 'filter') return filterTitle.value
  if (cur.kind === 'new-view') return 'Новый вид'
  if (cur.kind === 'stock-setup') return 'Включить запасы'
  if (cur.kind === 'prop-create') return propPickingType.value ? 'Тип свойства' : 'Новое свойство'
  if (cur.kind === 'prop-edit') {
    if (cur.id === 'due') return 'Срок'
    if (propConfirming.value) return 'Удалить свойство'
    if (propPickingType.value) return 'Тип свойства'
    return props.page.props.find(p => p.id === cur.id)?.name || 'Свойство'
  }
  return SETTINGS_TITLES[cur.kind]
})

const settingsSubtitle = computed(() =>
  currentSettings.value.kind === 'main' && props.multiView ? props.view.name : undefined
)

/** Desktop: the page «⋯» it was opened from, where the popover stands; else the view bar's button */
const settingsAnchor = ref<HTMLElement | null>(null)
const settingsAlign = ref<'start' | 'end'>('end')

async function preloadSettingsChunks(screen: PageSettingsScreen['kind']) {
  const jobs: Promise<unknown>[] = [later.load()]
  if (screen === 'filter') jobs.push(loadViewFilter())
  else if (screen === 'prop-edit' || screen === 'prop-create') jobs.push(loadPropEditor())
  else if (screen === 'stock-setup') jobs.push(loadStockSetup())
  else jobs.push(loadViewSettings())
  await Promise.all(jobs)
}

async function openTab(anchor: HTMLElement | null) {
  settingsStack.value = [{ kind: 'main' }]
  settingsAnchor.value = anchor
  settingsAlign.value = 'start'
  await preloadSettingsChunks('main')
  settingsOpen.value = true
}

async function openDirect(event: Event, align: 'start' | 'end' = 'end', screen: PageSettingsScreen = { kind: 'main' }) {
  settingsStack.value = [screen]
  settingsAlign.value = align
  settingsAnchor.value = event.currentTarget instanceof HTMLElement ? event.currentTarget : null
  await preloadSettingsChunks(screen.kind)
  settingsOpen.value = true
}

/** «Настройки страницы» from the page «⋯»: on desktop at that «⋯», which has focus back once its menu is gone */
async function openFromMenu() {
  settingsStack.value = [{ kind: 'main' }]
  settingsAlign.value = 'end'
  if (isDesktop.value) {
    await nextTick()
    const el = document.activeElement
    settingsAnchor.value = el instanceof HTMLElement && el !== document.body && el.isConnected ? el.closest<HTMLElement>('button') : null
  }
  await preloadSettingsChunks('main')
  settingsOpen.value = true
}

async function openFilter(event: Event, field: FilterField | null = null) {
  settingsAnchor.value = event.currentTarget instanceof HTMLElement ? event.currentTarget : null
  settingsAlign.value = field ? 'start' : 'end'
  settingsStack.value = [{ kind: 'filter', field }]
  await preloadSettingsChunks('filter')
  settingsOpen.value = true
}

function onSettingsNavigate(screen: ViewSettingsScreen | 'filter' | 'new-view' | 'stock-setup') {
  if (screen === 'filter') {
    void loadViewFilter()
    pushSettings({ kind: 'filter', field: null })
  } else {
    if (screen === 'stock-setup') void loadStockSetup()
    pushSettings({ kind: screen })
  }
}

/** In-place drill-down inside the single ViewSettings overlay — zero close/reopen sheet flicker. */
function newProp() {
  void loadPropEditor()
  pushSettings({ kind: 'prop-create' })
}
function editProp(propId: Id) {
  void loadPropEditor()
  pushSettings({ kind: 'prop-edit', id: propId })
}

function onInlinePropCreated(prop: PropDef) {
  const page = data.pages[props.page.id]
  const viewId = props.view.id
  if (page) {
    data.updatePage(page.id, {
      views: page.views.map(v => v.id === viewId
        ? {
            ...v,
            shown: v.shown.includes(prop.id) ? v.shown : [...v.shown, prop.id],
            hiddenCols: (v.hiddenCols ?? []).filter(k => k !== prop.id)
          }
        : v)
    })
  }
  settingsBack()
}

function settingsClosed() {
  propConfirming.value = false
  propPickingType.value = false
  propTypePickedOnce.value = false
  settingsStack.value = [{ kind: 'main' }]
  settingsAnchor.value = null
}

function close() {
  settingsOpen.value = false
}

const filterExpanded = computed(() => settingsOpen.value && currentSettings.value.kind === 'filter')
const settingsExpanded = computed(() => settingsOpen.value && currentSettings.value.kind !== 'filter')

defineExpose({
  openTab,
  openDirect,
  openFromMenu,
  openFilter,
  openNewView,
  close,
  filterExpanded,
  settingsExpanded
})
</script>

<template>
  <AdaptiveOverlay
    v-model:open="settingsOpen"
    :title="settingsTitle"
    :subtitle="settingsSubtitle"
    width="w-88"
    :align="settingsAlign"
    :anchor="settingsAnchor"
    :back="settingsBackAvailable ? settingsBack : undefined"
    @closed="settingsClosed"
  >
    <ViewFilter
      v-if="currentSettings.kind === 'filter'"
      :page="page"
      :view="view"
      :field="currentSettings.field"
      @open="setFilterField"
    />
    <PropEditor
      v-else-if="currentSettings.kind === 'prop-create' || currentSettings.kind === 'prop-edit'"
      :key="`${page.id}:${currentSettings.kind === 'prop-edit' ? currentSettings.id : 'new'}`"
      v-model:confirming="propConfirming"
      v-model:picking-type="propPickingType"
      :page="page"
      :view="view"
      :prop-id="currentSettings.kind === 'prop-edit' ? currentSettings.id : null"
      @back="settingsBack"
      @created="onInlinePropCreated"
    />
    <NewViewTiles
      v-else-if="currentSettings.kind === 'new-view'"
      @select="addView"
    />
    <StockSetup
      v-else-if="currentSettings.kind === 'stock-setup'"
      :page-id="page.id"
      :view-id="view.id"
      @close="settingsBack"
    />
    <ViewSettings
      v-else
      :page="page"
      :view="view"
      :filter-label="filterLabel"
      :multi-view="multiView"
      :screen="currentSettings.kind"
      @navigate="onSettingsNavigate"
      @back="settingsBack"
      @remove="emit('removeView')"
      @new-prop="newProp"
      @edit-prop="editProp"
    />
  </AdaptiveOverlay>
  <AdaptiveOverlay
    v-model:open="newViewOpen"
    title="Новый вид"
    align="start"
    :anchor="newViewAnchor"
  >
    <NewViewTiles @select="addView" />
  </AdaptiveOverlay>
</template>
