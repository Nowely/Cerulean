<script setup lang="ts">
// One page, three containers: full (from navigation), preview (from a link: sheet or right panel)
// and glance (beside search results). Preview reads and ticks only: no composer, no swipe, no editing
// of the title. Glance is a look before opening: the first view as a plain list, no tabs.
import { computed, defineAsyncComponent, h, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, useTemplateRef, watch } from 'vue'
import { useOnline } from '@vueuse/core'
import { useRouter } from '#imports'
import type { Due, Id, Layout, Page, PropDef, Rec, ViewDef } from '~/domain/types'
import { useDataStore } from '~/stores/data'
import { useJournalStore } from '~/stores/journal'
import { useUiStore } from '~/stores/ui'
import { useNow } from '~/composables/useNow'
import { useScreen } from '~/composables/useScreen'
import { usePeek } from '~/composables/usePeek'
import { useNotify } from '~/composables/useNotify'
import { useRecordActions } from '~/composables/useRecordActions'
import { dueToday, dueThisWeek, overdue } from '~/domain/summary'
import { collected, collects, doneChoice, DUE_CHIPS, onlyCollects } from '~/domain/collect'
import { useCollecting } from '~/composables/useCollecting'
import { dayKey, formatDue, nextRepeatDate, weekday } from '~/domain/dates'
import { bodyOf, docText } from '~/domain/body'
import { asListed, filterRecords, groupByDue, matchesChips, matchesQuery } from '~/domain/views'
import { doneViewOf, showsInlineDone, visiblePageViews } from '~/domain/migrate'
import { listView } from '~/domain/templates'
import { purchaseStock, removePageView, undoPageView } from '~/domain/stock'
import { readLine } from '~/domain/auto'
import { pageNamed } from '~/domain/rules'
import { pageColor, suggestedGlyphs } from '~/domain/look'
import { askIcon } from '~/domain/iconModel'
import { clip, count, nb, RECORD_FORMS } from '~/domain/text'
import { useLater } from '~/composables/useLater'
import { useBackLayer } from '~/composables/useBackLayer'
import { usePinHeader } from '~/composables/useScreenHeader'
import type { MenuItem } from '../overlay/ActionMenu.vue'
import PageTile from '../common/PageTile.vue'
import TitleField from '../common/TitleField.vue'
import GlyphPicker from './GlyphPicker.vue'
import AddRow from '../common/AddRow.vue'
import AdaptiveOverlay from '../overlay/AdaptiveOverlay.vue'
import ListLayout from './layouts/ListLayout.vue'
import ViewTabs from './ViewTabs.vue'
import NewViewTiles from './NewViewTiles.vue'
import { insertView } from './viewTabsModel'
import RecordLine from '../record/RecordLine.vue'
import RecordLinks from '../record/RecordLinks.vue'
import CollectRow from '../record/CollectRow.vue'
import PageNote from '../body/PageNote.vue'
import PageStarters from './PageStarters.vue'
import type { ViewSettingsScreen } from './ViewSettings.vue'
import type { FilterField } from './ViewFilter.vue'

// A list is what most pages show; non-list views and overlay chunks preload on idle or before first open so
// popovers measure their real content height on frame 1 instead of jumping after mounting.
const loadBoard = () => import('./layouts/BoardLayout.vue')
const loadTable = () => import('./layouts/TableLayout.vue')
const loadCalendar = () => import('./layouts/CalendarLayout.vue')
const loadViewSettings = () => import('./ViewSettings.vue')
const loadViewFilter = () => import('./ViewFilter.vue')
const loadPropEditor = () => import('./PropEditor.vue')
const loadStockSetup = () => import('./StockSetup.vue')
const loadInboxTriage = () => import('./InboxTriageSheet.vue')

const LayoutLoading = () => h('div', { 'class': 'px-4 py-6 text-meta text-toned lg:px-0', 'aria-busy': 'true' }, 'Загрузка вида…')

const BoardLayout = defineAsyncComponent({ loader: loadBoard, loadingComponent: LayoutLoading, delay: 150 })
const TableLayout = defineAsyncComponent({ loader: loadTable, loadingComponent: LayoutLoading, delay: 150 })
const CalendarLayout = defineAsyncComponent({ loader: loadCalendar, loadingComponent: LayoutLoading, delay: 150 })
const ViewSettings = defineAsyncComponent(loadViewSettings)
const ViewFilter = defineAsyncComponent(loadViewFilter)
const PropEditor = defineAsyncComponent(loadPropEditor)
const StockSetup = defineAsyncComponent(loadStockSetup)
const InboxTriageSheet = defineAsyncComponent(loadInboxTriage)

const props = withDefaults(defineProps<{ page: Page, container?: 'full' | 'glance' }>(), { container: 'full' })
const emit = defineEmits<{ editing: [boolean] }>()

const data = useDataStore()
const journal = useJournalStore()
const notify = useNotify()
const recordActions = useRecordActions()
const ui = useUiStore()
const now = useNow()
const online = useOnline()
const router = useRouter()
const peek = usePeek()
const later = useLater()
const { isDesktop } = useScreen()

const full = computed(() => props.container === 'full')
const records = computed(() => data.recordsOf(props.page.id))
const pageLinks = computed(() => props.page.kind === 'page' ? data.relatedOf(props.page.id) : [])
const backlinksOpen = ref(false)
watch(() => props.page.id, () => {
  backlinksOpen.value = false
})
const triageOpen = ref(false)
const openInboxRecords = computed(() => props.page.kind === 'inbox' ? records.value.filter(r => !r.done && !r.parentId) : [])
const today = computed(() => props.page.kind === 'today')
/** Any record of its own, done or not: the page's views (its tabs) show from the first one (main flow, item 2) */
const hasOwn = computed(() => data.liveRecords.some(r => r.pageId === props.page.id))
const gathers = computed(() => props.page.views.some(collects))
/**
 * A page with no records and no kind yet (no template) is its title and its text (main flow, item 16, as a
 * new page in Notion): the text fills the screen, and with nothing written «Начать с» offers a kind over the keyboard
 */
const autoApplied = ref(props.page.autoGlyph ? props.page.glyph : null)
const bodyText = computed(() => docText(bodyOf(props.page)).trim())
/** Genuinely blank user page: offers inline starters while keeping toolbar, note, and record creation ready */
const blank = computed(() =>
  full.value && props.page.kind === 'page' && !hasOwn.value && !props.page.template
  && !gathers.value && !props.page.props.length && view.value.layout === 'list'
)
const undecided = computed(() => blank.value && !bodyText.value)
/**
 * Under the title only the warn word «1 просрочено» (main flow, acceptance 1): no count and no source line. The list
 * shows itself, and the count is on Главная's card
 */
const late = computed(() => {
  if (collecting.value) return overdue(collectedAll.value, now.value).length
  if (today.value) return overdue(dueToday(data.liveRecords, now.value), now.value).length
  return overdue(records.value, now.value).length
})

// A new page named like one there is says so under its title (v22, G3): «Открыть» goes to that page, and this one,
// still empty, goes away
const titleDraft = ref(props.page.title)
watch(() => props.page.title, (t) => {
  titleDraft.value = t
})
let iconTimer: ReturnType<typeof setTimeout> | undefined
let iconRequest: AbortController | undefined
let iconGeneration = 0
function cancelIcon() {
  iconGeneration++
  clearTimeout(iconTimer)
  iconRequest?.abort()
}
watch(() => props.page.id, (_id, oldId) => {
  cancelIcon()
  if (full.value && data.pages[oldId]?.autoGlyph) data.updatePage(oldId, { autoGlyph: false })
  autoApplied.value = props.page.autoGlyph ? props.page.glyph : null
  titleDraft.value = props.page.title
}, { flush: 'sync' })
watch([titleDraft, () => props.page.id, () => data.settings.aiIcon, () => data.settings.apiKey, () => data.settings.keyState, () => data.settings.provider, () => data.settings.baseUrl, () => data.settings.modelId, () => data.settings.model], () => {
  cancelIcon()
  const page = data.pages[props.page.id]
  if (!full.value || !page?.autoGlyph || page.deletedAt) return
  if (page.template || page.glyph !== autoApplied.value) {
    data.updatePage(page.id, { autoGlyph: false })
    return
  }
  if (data.settings.aiIcon === false) return
  const title = titleDraft.value
  const glyph = title.trim() ? suggestedGlyphs(title)[0] : null
  autoApplied.value = glyph
  if (page.glyph !== glyph) data.updatePage(page.id, { glyph })
  if (!title.trim() || !journal.hasModel() || !online.value) return
  const id = page.id
  const generation = iconGeneration
  const connection = { ...data.settings }
  iconTimer = setTimeout(() => {
    iconRequest = new AbortController()
    void askIcon(connection, title, iconRequest.signal).then((chosen) => {
      const current = data.pages[id]
      if (!chosen || generation !== iconGeneration || !current?.autoGlyph || current.deletedAt || current.template
        || current.glyph !== glyph || titleDraft.value !== title || data.settings.aiIcon === false || !journal.hasModel()) return
      autoApplied.value = chosen
      data.updatePage(id, { glyph: chosen })
    })
  }, 500)
}, { flush: 'sync' })
function changeGlyph(patch: { glyph?: Page['glyph'], color?: Page['color'] }) {
  if ('glyph' in patch) {
    cancelIcon()
    data.updatePage(props.page.id, { ...patch, autoGlyph: false })
  } else data.updatePage(props.page.id, patch)
}
const taken = computed(() => blank.value ? pageNamed(titleDraft.value, data.livePages.filter(p => p.id !== props.page.id)) : undefined)
const takenText = computed(() => {
  const p = taken.value
  const section = p?.sectionId ? data.sections[p.sectionId]?.name : undefined
  return p ? `Страница «${p.title.trim()}» уже есть${section ? ` в секции ${section}` : ''}.` : ''
})
async function openTaken() {
  const p = taken.value
  if (!p) return
  const self = props.page.id
  await router.replace(`/p/${p.id}`)
  if (data.pages[self] && !data.liveRecords.some(r => r.pageId === self)) data.purgePages([self])
}

// Opening a page clears its dot on Главная: what was written from elsewhere since the last visit takes the fresh tint
// here instead (main flow, item 10). A row written after this moment always shows
const openedAt = ref(Date.now())
const seen = ref(props.page.seenAt)
onMounted(() => {
  seen.value = data.visitPage(props.page.id) || seen.value
})
watch(() => props.page.id, (id, old) => {
  if (id === old) return
  openedAt.value = Date.now()
  seen.value = data.visitPage(id)
})

// Views: tabs appear only when a page has 2+ working views; plain done-archive views fold at the bottom of the list.
const TODAY_VIEW: ViewDef = listView('Сегодня и просрочено', { groupBy: 'due' })
const allViews = computed(() => today.value ? [TODAY_VIEW] : props.page.views.length ? props.page.views : [listView('Список')])
const views = computed(() => today.value ? [TODAY_VIEW] : visiblePageViews(props.page, allViews.value, viewId.value))
const multiView = computed(() => !today.value && views.value.length > 1)
const viewId = ref<Id | null>(null)
const view = computed(() => views.value.find(v => v.id === viewId.value) ?? views.value[0]!)
const doneView = computed(() => doneViewOf(props.page))
const glance = computed(() => props.container === 'glance')
/** What the records area draws: a glance shows any view as a list */
const layout = computed(() => glance.value ? 'list' : view.value.layout)
const activeGroupLabel = computed(() => {
  if (!view.value.groupBy || view.value.layout !== 'list') return ''
  if (view.value.groupBy === 'due') return 'По сроку'
  return props.page.props.find(p => p.id === view.value.groupBy)?.name ?? ''
})
const SORT_LABELS: Partial<Record<ViewDef['sort'], string>> = {
  due: 'По сроку',
  name: 'По названию',
  created: 'Сначала новые',
  updated: 'По изменению'
}
const activeSortLabel = computed(() => {
  const dirArrow = view.value.sortDir === 'desc' ? ' ↓' : view.value.sortDir === 'asc' ? ' ↑' : ''
  if (view.value.sortProp) {
    const p = props.page.props.find(x => x.id === view.value.sortProp)
    return p ? `${p.name}${dirArrow}` : ''
  }
  const base = SORT_LABELS[view.value.sort] ?? ''
  return base ? `${base}${view.value.sortDir ? dirArrow : ''}` : ''
})
watch(() => props.page.id, () => {
  viewId.value = null
})

/**
 * A view that collects records (v24, И10): one list by date from every page or the chosen ones, through its
 * «Фильтр»; the rows open as a preview over this page. The page's composer follows it (useCollecting)
 */
const collecting = computed(() => !today.value && collects(view.value))
const collectedAll = computed(() => collecting.value ? collected(view.value, data.liveRecords, now.value, data.leaving) : [])
const collectedRows = computed(() => query.value.trim() ? collectedAll.value.filter(r => matchesQuery(r, query.value, data.pages[r.pageId], now.value)) : collectedAll.value)
const collectingNow = useCollecting()
watch([() => props.page.id, () => view.value.id, collecting, full], ([pageId, id, on, isFull]) => {
  if (!isFull) return
  if (on) collectingNow.value = { pageId, viewId: id }
  else if (collectingNow.value?.pageId === pageId) collectingNow.value = null
}, { immediate: true })
onBeforeUnmount(() => {
  if (full.value && collectingNow.value?.pageId === props.page.id) collectingNow.value = null
})

const tabs = useTemplateRef<InstanceType<typeof ViewTabs>>('tabs')
const newViewOpen = ref(false)
const newViewAnchor = ref<HTMLElement | null>(null)
function openNewView(anchor?: HTMLElement) {
  newViewAnchor.value = anchor ?? tabs.value?.currentTab() ?? customizeButton.value ?? settingsButton.value ?? null
  newViewOpen.value = true
}
function addView(layout: Layout) {
  const result = insertView(props.page.views, view.value, layout)
  data.updatePage(props.page.id, { views: result.views })
  viewId.value = result.view.id
  newViewOpen.value = false
  settingsOpen.value = false
}

type SettingsScreen
  = | { kind: ViewSettingsScreen }
    | { kind: 'filter', field: FilterField | null }
    | { kind: 'prop-create' }
    | { kind: 'prop-edit', id: Id }
    | { kind: 'new-view' }
    | { kind: 'stock-setup' }

const settingsOpen = ref(false)
const barSettings = settingsOpen
const settingsStack = ref<SettingsScreen[]>([{ kind: 'main' }])
const currentSettings = computed<SettingsScreen>(() => settingsStack.value.at(-1) ?? { kind: 'main' })
const propConfirming = ref(false)
const propPickingType = ref(false)

function pushSettings(screen: SettingsScreen) {
  propConfirming.value = false
  propPickingType.value = screen.kind === 'prop-create'
  settingsStack.value = [...settingsStack.value, screen]
}

function setFilterField(field: FilterField | null) {
  const cur = currentSettings.value
  if (cur.kind !== 'filter') return
  settingsStack.value = [...settingsStack.value.slice(0, -1), { kind: 'filter', field }]
}

const settingsBackAvailable = computed(() => {
  const cur = currentSettings.value
  if (cur.kind === 'filter' && cur.field) return true
  if (cur.kind === 'prop-edit' && (propConfirming.value || propPickingType.value)) return true
  return settingsStack.value.length > 1
})

function settingsBack() {
  const cur = currentSettings.value
  if (cur.kind === 'filter' && cur.field) {
    setFilterField(null)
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
  if (settingsStack.value.length > 1) settingsStack.value = settingsStack.value.slice(0, -1)
}
const settingsSubOpen = computed(() => {
  const cur = currentSettings.value
  return (cur.kind === 'filter' && !!cur.field)
    || (cur.kind === 'prop-edit' && (propConfirming.value || propPickingType.value))
})
useBackLayer(() => settingsOpen.value && settingsStack.value.length > 1, settingsBack, 2)
useBackLayer(() => settingsOpen.value && settingsSubOpen.value, settingsBack, 3)

const filterTitle = computed(() => {
  const cur = currentSettings.value
  if (cur.kind !== 'filter' || !cur.field) return 'Фильтр и сортировка'
  const field = cur.field
  if (field.kind === 'sort') return 'Сортировка'
  if (field.kind === 'due') return 'Срок'
  if (field.kind === 'done') return props.page.template === 'shop' ? 'Куплено' : 'Сделано'
  if (field.kind === 'select' || field.kind === 'prop') return props.page.props.find(p => p.id === field.id)?.name ?? `Удалённое свойство: ${field.id}`
  return 'Фильтр и сортировка'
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
    if (propConfirming.value) return ''
    if (propPickingType.value) return 'Тип свойства'
    return props.page.props.find(p => p.id === cur.id)?.name || 'Свойство'
  }
  return SETTINGS_TITLES[cur.kind]
})

const settingsSubtitle = computed(() =>
  currentSettings.value.kind === 'main' && multiView.value ? view.value.name : undefined
)
const stockAmountIds = computed(() => new Set((props.page.stocks ?? []).map(s => s.amountProp)))
const defaultDone = computed<'open' | 'all'>(() =>
  view.value.stock?.mode === 'stock' ? 'all' : (props.page.hasDone || collecting.value) ? 'open' : 'all'
)
const filterChips = computed(() => {
  const chips: { key: string, label: string, field: FilterField }[] = []
  if ((props.page.hasDone || collecting.value) && !today.value) {
    const done = doneChoice(view.value)
    if (done !== defaultDone.value) {
      const shop = props.page.template === 'shop'
      const label = done === 'done'
        ? (shop ? 'Только купленные' : 'Только сделанные')
        : done === 'open'
          ? (shop ? 'Не купленные' : 'Не сделанные')
          : (shop ? 'Все (с купленными)' : 'Все (со сделанными)')
      chips.push({ key: 'done', label, field: { kind: 'done' } })
    }
  }
  for (const [id, values] of Object.entries(view.value.selectFilters ?? {})) {
    if (!values.length) continue
    const p = props.page.props.find(p => p.id === id && p.type === 'select')
    const names = values.map(value => p?.options?.find(o => o.id === value)?.name ?? `Удалённый вариант: ${value}`)
    chips.push({ key: `select:${id}`, label: `${p?.name ?? `Удалённое свойство: ${id}`}: ${names.join(', ')}`, field: { kind: 'select', id } })
  }
  for (const rule of view.value.filter) {
    if (rule.field === 'done' || rule.field === 'due') continue
    if (rule.op === 'empty' && stockAmountIds.value.has(rule.field)) continue
    const p = props.page.props.find(x => x.id === rule.field)
    if (!p) continue
    const val = p.type === 'checkbox'
      ? (rule.value === true ? 'отмечено' : 'не отмечено')
      : (p.type === 'created' || p.type === 'updated')
          ? (rule.value === 'today' ? 'сегодня' : 'на неделе')
          : rule.op === 'notEmpty'
            ? 'заполнено'
            : rule.op === 'empty'
              ? 'пусто'
              : rule.op === 'gt'
                ? `> ${rule.value}`
                : rule.op === 'lt'
                  ? `< ${rule.value}`
                  : rule.op === 'contains'
                    ? `«${rule.value}»`
                    : String(rule.value ?? '')
    chips.push({ key: `prop:${p.id}`, label: `${p.name}: ${val}`, field: { kind: 'prop', id: p.id } })
  }
  if (view.value.dues?.length) chips.push({ key: 'due', label: `Срок: ${DUE_CHIPS.filter(c => view.value.dues?.includes(c.key)).map(c => c.label).join(', ')}`, field: { kind: 'due' } })
  return chips
})
const hasUserFilters = computed(() => filterChips.value.length > 0)
const hasFilterOrSortActive = computed(() => hasUserFilters.value || Boolean(activeSortLabel.value))
function removeFilter(field: FilterField) {
  const page = data.pages[props.page.id]
  const current = page?.views.find(v => v.id === view.value.id)
  if (!page || !current) return
  if (field.kind === 'done') {
    const rest = current.filter.filter(r => r.field !== 'done' || r.op !== 'is' || typeof r.value !== 'boolean')
    const nextDone = defaultDone.value === 'open' ? [{ field: 'done', op: 'is' as const, value: false }] : []
    data.updateView(page.id, current.id, { filter: [...nextDone, ...rest] })
  } else if (field.kind === 'select') {
    const selectFilters = { ...current.selectFilters }
    delete selectFilters[field.id]
    data.updateView(page.id, current.id, { selectFilters })
  } else if (field.kind === 'prop') {
    data.updateView(page.id, current.id, { filter: current.filter.filter(r => r.field !== field.id || (r.op === 'empty' && stockAmountIds.value.has(r.field))) })
  } else if (field.kind === 'due') {
    data.updateView(page.id, current.id, { dues: [] })
  }
}
function resetAllFilters() {
  const page = data.pages[props.page.id]
  const current = page?.views.find(v => v.id === view.value.id)
  if (!page || !current) return
  const stockRules = current.filter.filter(r => r.op === 'empty' && stockAmountIds.value.has(r.field))
  const nextDone = defaultDone.value === 'open' ? [{ field: 'done', op: 'is' as const, value: false }] : []
  data.updateView(page.id, current.id, { selectFilters: {}, dues: [], filter: [...nextDone, ...stockRules] })
}
/** Desktop: the page «⋯» it was opened from, where the 420px popover stands (D1); else the view bar's button */
const settingsAnchor = ref<HTMLElement | null>(null)
const settingsAlign = ref<'start' | 'end'>('end')
const menuSlot = useTemplateRef<HTMLElement>('menuSlot')
const settingsButton = useTemplateRef<HTMLElement>('settingsButton')
const customizeButton = useTemplateRef<HTMLElement>('customizeButton')

// Idle-preload non-list layouts present on this page so switching tabs is instantaneous
watch(() => props.page.views.map(v => v.layout).join(','), () => {
  if (!full.value) return
  for (const v of props.page.views) {
    if (v.layout === 'board') void loadBoard()
    else if (v.layout === 'table') void loadTable()
    else if (v.layout === 'calendar') void loadCalendar()
  }
}, { immediate: true })

async function preloadSettingsChunks(screen: SettingsScreen['kind']) {
  const jobs: Promise<unknown>[] = [later.load()]
  if (screen === 'filter') jobs.push(loadViewFilter())
  else if (screen === 'prop-edit') jobs.push(loadPropEditor())
  else if (screen === 'stock-setup') jobs.push(loadStockSetup())
  else jobs.push(loadViewSettings())
  await Promise.all(jobs)
}

async function openTabSettings() {
  settingsStack.value = [{ kind: 'main' }]
  settingsAnchor.value = tabs.value?.currentTab() ?? null
  settingsAlign.value = 'start'
  await preloadSettingsChunks('main')
  settingsOpen.value = true
}

async function openSettingsDirect(event: Event, align: 'start' | 'end' = 'end', screen: SettingsScreen = { kind: 'main' }) {
  settingsStack.value = [screen]
  settingsAlign.value = align
  settingsAnchor.value = event.currentTarget instanceof HTMLElement ? event.currentTarget : null
  await preloadSettingsChunks(screen.kind)
  settingsOpen.value = true
}

/** «Настройки страницы» from the page «⋯»: on desktop at that «⋯», which has focus back once its menu is gone */
async function openSettingsFromMenu() {
  settingsStack.value = [{ kind: 'main' }]
  settingsAlign.value = 'end'
  if (isDesktop.value) {
    await nextTick()
    const el = document.activeElement
    const dots = el instanceof HTMLElement && el !== document.body && el.isConnected ? el.closest<HTMLElement>('button') : null
    settingsAnchor.value = dots ?? menuSlot.value?.querySelector<HTMLElement>('button') ?? null
  }
  await preloadSettingsChunks('main')
  barSettings.value = true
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

async function openFilterDirect(event: Event, field: FilterField | null = null) {
  settingsAnchor.value = event.currentTarget instanceof HTMLElement ? event.currentTarget : null
  settingsAlign.value = field ? 'start' : 'end'
  settingsStack.value = [{ kind: 'filter', field }]
  await preloadSettingsChunks('filter')
  settingsOpen.value = true
}

/** In-place drill-down inside the single ViewSettings overlay — zero close/reopen sheet flicker. */
let afterSettings: (() => void) | null = null
function newProp() {
  pushSettings({ kind: 'prop-create' })
}
function editProp(propId: Id) {
  pushSettings({ kind: 'prop-edit', id: propId })
}
function onInlinePropCreated(prop: PropDef) {
  const page = data.pages[props.page.id]
  const viewId = view.value.id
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
  const run = afterSettings
  afterSettings = null
  propConfirming.value = false
  propPickingType.value = false
  if (run) {
    run()
    return
  }
  settingsStack.value = [{ kind: 'main' }]
  settingsAnchor.value = null
}
/** «Удалить вид»: owned here so «Отменить» survives ViewTabs unmounting when dropping from 2 views to 1 */
function removeView(target?: ViewDef) {
  if (!multiView.value) return
  settingsOpen.value = false
  const pageId = props.page.id
  const page = data.pages[pageId]
  const gone = target ?? view.value
  const result = page && removePageView(page, gone.id)
  if (!result) return
  data.updatePage(pageId, { views: result.page.views, stocks: result.page.stocks })
  if (viewId.value === gone.id || view.value.id === gone.id) viewId.value = null
  notify(`Вид «${gone.name}» удалён`, { label: 'Отменить', run: () => {
    const current = data.pages[pageId]
    const restored = current && undoPageView(current, result.removed)
    if (!restored) return
    data.updatePage(pageId, { views: restored.views, stocks: restored.stocks })
    if (props.page.id === pageId) viewId.value = gone.id
  } })
}
/** Board, table, and calendar want the whole width of the main column on desktop */
const wide = computed(() => view.value.layout === 'board' || view.value.layout === 'table' || view.value.layout === 'calendar')
/** What the header names once the title block has scrolled under it (v23, B2, F14): the open tab only when multi-view */
const heading = computed(() => nb(`${props.page.title || 'Без названия'}${multiView.value && hasOwn.value ? ` · ${view.value.name}` : ''}`))

// Search inside the page
const searching = ref(false)
/**
 * The view bar (tabs or unified customize control, search, filter); Сегодня shows it only while searching; a collecting page always.
 */
const bar = computed(() => !glance.value && (!today.value || searching.value))
const query = ref('')
const searchInput = useTemplateRef<HTMLInputElement>('searchInput')
async function toggleSearch() {
  searching.value = !searching.value
  query.value = ''
  if (searching.value) {
    await nextTick()
    searchInput.value?.focus()
  }
}
const shown = computed(() => query.value.trim() ? records.value.filter(r => matchesQuery(r, query.value, props.page, now.value)) : records.value)
/** Completed items folded cleanly at the bottom of an open checkbox list view instead of a permanent tab */
const inlineDoneRecords = computed(() => {
  if (!showsInlineDone(props.page, view.value)) return []
  const archive = doneView.value
  const stockAmountProp = view.value.stock?.mode === 'buy' ? view.value.stock.amountProp : undefined
  const notTrackedStock = (r: Rec) => {
    if (!stockAmountProp) return true
    const val = asListed(r, data.leaving).values[stockAmountProp]
    return val === null || val === undefined || val === ''
  }
  const list = archive
    ? filterRecords(shown.value, archive, data.leaving, now.value).filter(r => notTrackedStock(r) && matchesChips(asListed(r, data.leaving), view.value, now.value))
    : shown.value.filter((r) => {
        const listed = asListed(r, data.leaving)
        return listed.done && notTrackedStock(r) && matchesChips(listed, view.value, now.value)
      })
  return [...list].sort((a, b) => (b.doneAt ?? b.tickedAt ?? b.addedAt) - (a.doneAt ?? a.tickedAt ?? a.addedAt))
})
const inlineDoneLabel = computed(() => doneView.value?.name || (props.page.template === 'shop' ? 'Куплено' : 'Сделано'))
const todayGroups = computed(() => groupByDue(dueToday(data.liveRecords, now.value, data.leaving).filter(r => matchesQuery(r, query.value)), now.value))
const todayDoneOpen = ref(false)
const todayDone = computed(() => {
  if (!today.value) return []
  const key = dayKey(now.value)
  return data.liveRecords
    .filter(r => !r.parentId && r.done && !(r.id in data.leaving) && r.doneAt && dayKey(r.doneAt) === key && matchesQuery(r, query.value))
    .sort((a, b) => (b.doneAt ?? b.addedAt) - (a.doneAt ?? a.addedAt))
})
const todayDoneVisible = computed(() => todayDoneOpen.value || Boolean(query.value.trim()))
function rescueOverdue() {
  const lateGroup = todayGroups.value.find(g => g.key === 'late')
  if (!lateGroup?.records.length) return
  const key = dayKey(now.value)
  const snapshot = lateGroup.records.map(r => ({ id: r.id, due: r.due ? { ...r.due } : null }))
  for (const item of snapshot) {
    if (!item.due) continue
    data.updateRecord(item.id, { due: { ...item.due, date: key } })
  }
  notify(`Перенесено на сегодня: ${snapshot.length}`, {
    label: 'Отменить',
    run: () => {
      for (const item of snapshot) {
        if (data.records[item.id]) data.updateRecord(item.id, { due: item.due })
      }
    }
  }, 8000)
}
/**
 * Сегодня (v23, B4, M15): after today the folding «На неделе», the six days after it. It starts folded, or open when
 * nothing is due today, and then stays as it was left (kept with the other folds in settings)
 */
const week = computed(() => today.value ? dueThisWeek(data.liveRecords, now.value, data.leaving).filter(r => matchesQuery(r, query.value)) : [])
const WEEK = 'today-week:'
const weekOpen = computed(() => {
  const left = data.settings.folded.find(k => k.startsWith(WEEK))
  return left ? left === `${WEEK}open` : !todayGroups.value.length
})
function toggleWeek() {
  data.setSettings({ folded: [...data.settings.folded.filter(k => !k.startsWith(WEEK)), `${WEEK}${weekOpen.value ? 'folded' : 'open'}`] })
}

// Title: edited in place on the full page; a new page opens with it focused
const titleInput = useTemplateRef<InstanceType<typeof TitleField>>('titleInput')
const titleFocused = ref(false)
const addRowOpen = ref(false)
watch(addRowOpen, () => {
  emit('editing', Boolean(addRowOpen.value))
})
function onTitleFocus(v: boolean) {
  titleFocused.value = v
}
/** Enter in the title focuses the note on a blank page, or starts adding a record on list pages */
function titleEnter() {
  if (blank.value && !bodyText.value) note.value?.focus()
  else if (canAdd.value && !hasOwn.value) adder.value?.start()
}
const glyphOpen = ref(false)
/** Desktop: «Значок и цвет» opened from the page «⋯» stands at that «⋯» */
const glyphAnchor = ref<HTMLElement | null>(null)
// «Переименовать» and «Значок и цвет» from a «⋯», here or on Главная
// It waits for the field itself: a page opened in the same tap mounts after its setup has run
watch([() => ui.focusTitle, titleInput], async ([id, field]) => {
  if (!full.value || id !== props.page.id || !field) return
  ui.focusTitle = null
  await nextTick()
  field.focus()
}, { immediate: true })
watch(() => ui.openGlyph, (id) => {
  if (!full.value || id !== props.page.id) return
  ui.openGlyph = null
  // The menu has closed and given focus back to its «⋯»
  glyphAnchor.value = document.activeElement instanceof HTMLElement && document.activeElement !== document.body ? document.activeElement : null
  glyphOpen.value = true
}, { immediate: true })
watch(glyphOpen, (v) => {
  if (!v) glyphAnchor.value = null
})
// «Сделать записью» on the note (v24): the new record is the newest of the first view, so that view shows
watch(() => ui.firstView, (id) => {
  if (!full.value || id !== props.page.id) return
  ui.firstView = null
  viewId.value = null
}, { immediate: true })

function openRecord(rec: Rec) {
  if (full.value) void router.push(`/r/${rec.id}`)
  else peek.peek({ kind: 'record', id: rec.id })
}

// A page with no title, no text and no records goes away on leaving it, silently, as in Notion (main flow, item 16). A
// title still being typed is kept: this runs before the field's own blur would save it
onBeforeUnmount(() => {
  cancelIcon()
  const typed = titleDraft.value.replace(/\s+/g, ' ').trim()
  if (full.value && data.pages[props.page.id] && typed && typed !== props.page.title) data.updatePage(props.page.id, { title: typed })
  const p = data.pages[props.page.id]
  if (full.value && p?.autoGlyph) data.updatePage(p.id, { autoGlyph: false })
  const pristine = !!p
    && p.kind === 'page'
    && !p.title.trim()
    && !p.description.trim()
    && !docText(bodyOf(p)).trim()
    && !p.template
    && p.favorite === null
    && !p.props.length
    && !p.templates?.length
    && !p.stocks?.length
    && p.views.length <= 2
    && (p.views[0]?.layout ?? 'list') === 'list'
    && !p.views.some(v => v.from && v.from !== 'self')
    && !Object.values(data.records).some(r => r.pageId === p.id)
  if (full.value && pristine) data.purgePages([p.id])
})

/** Nothing describes an empty page (main flow, item 2): only search, active filters or a view of ticked records says it found nothing */
const emptyText = computed(() => {
  if (query.value.trim()) return 'Ничего не нашлось'
  if (hasUserFilters.value) return 'По фильтру ничего не найдено.'
  const done = view.value.filter.find(r => r.field === 'done')
  if (done?.value === true) return records.value.length ? 'Пока ничего не отмечено.' : ''
  if (done?.value === false && records.value.length) return 'Всё сделано.'
  if (!full.value) return 'Нет записей'
  return ''
})

// ---------- «+ Новая запись»: inline on desktop (phone keeps the docked FlowField without duplicating an add row) ----------

const adder = useTemplateRef<InstanceType<typeof AddRow>>('adder')
const note = useTemplateRef<InstanceType<typeof PageNote>>('note')
const openView = computed(() => !view.value.filter.some(r => r.field === 'done' && r.value === true))
const canAdd = computed(() => isDesktop.value && full.value && !glance.value && !selecting.value && !query.value.trim() && (today.value || (layout.value === 'list' && !collecting.value && openView.value)))

// ---------- «Сегодня» contextual row menu ----------

function todayMenu(r: Rec): MenuItem[][] {
  const hostPage = data.pages[r.pageId]
  const openGroup: MenuItem[] = [
    { label: 'Открыть запись', icon: 'i-lucide-arrow-up-right', onSelect: () => void router.push(`/r/${r.id}`) },
    ...(hostPage && !hostPage.deletedAt
      ? [{ label: `Открыть страницу «${clip(hostPage.title || 'Без названия', 24)}»`, icon: 'i-lucide-file-text', onSelect: () => void router.push(`/p/${hostPage.id}`) }]
      : [])
  ]
  const orgGroup: MenuItem[] = [
    { label: r.favorite === null ? 'Добавить в избранное' : 'Убрать из избранного', icon: 'i-lucide-star', onSelect: () => recordActions.favorite(r) },
    ...(r.parentId ? [] : [{ label: 'Переместить на другую страницу', icon: 'i-lucide-folder-input', onSelect: () => recordActions.move([r.id]) }])
  ]
  return [
    openGroup,
    orgGroup,
    [{ label: 'Удалить', icon: 'i-lucide-trash-2', danger: true, onSelect: () => recordActions.remove([r.id]) }]
  ]
}

// ---------- Page multi-select & atomic bulk actions ----------

const selecting = ref(false)
const selectedIds = shallowRef<Set<Id>>(new Set())
const lastSelectedId = ref<Id | null>(null)
const layoutVisibleIds = ref<Id[]>([])
const visibleIds = computed<Id[]>(() => {
  if (!full.value || today.value || layout.value === 'calendar') return []
  if (collecting.value && layout.value === 'list') return collectedRows.value.map(r => r.id)
  return layoutVisibleIds.value
})
const canSelect = computed(() => full.value && !today.value && layout.value !== 'calendar' && visibleIds.value.length > 0)

function startSelect(initialId?: Id) {
  if (!full.value || today.value || layout.value === 'calendar') return
  const active = document.activeElement
  if (active instanceof HTMLElement && active.closest('input, textarea, [contenteditable="true"]')) active.blur()
  selecting.value = true
  selectedIds.value = initialId ? new Set([initialId]) : new Set()
  lastSelectedId.value = initialId ?? null
}

function exitSelection() {
  if (!selecting.value && !selectedIds.value.size) return
  selecting.value = false
  selectedIds.value = new Set()
  lastSelectedId.value = null
}

useBackLayer(() => !isDesktop.value && selecting.value, exitSelection, 0)
usePinHeader('page-active', () => selecting.value || searching.value)
watch(() => [props.page.id, view.value.id, layout.value], exitSelection)
watch(visibleIds, (ids) => {
  if (!selecting.value || !selectedIds.value.size) return
  const allowed = new Set(ids)
  const next = new Set([...selectedIds.value].filter(id => allowed.has(id)))
  if (next.size !== selectedIds.value.size) selectedIds.value = next
})

function toggleSelect(id: Id, shiftKey = false) {
  const next = new Set(selectedIds.value)
  if (shiftKey && lastSelectedId.value && visibleIds.value.length) {
    const a = visibleIds.value.indexOf(lastSelectedId.value)
    const b = visibleIds.value.indexOf(id)
    if (a >= 0 && b >= 0) {
      const [lo, hi] = a <= b ? [a, b] : [b, a]
      for (let i = lo; i <= hi; i++) next.add(visibleIds.value[i]!)
      selectedIds.value = next
      lastSelectedId.value = id
      return
    }
  }
  if (next.has(id)) next.delete(id)
  else next.add(id)
  selectedIds.value = next
  lastSelectedId.value = id
}

function toggleSelectAll() {
  const all = visibleIds.value
  if (all.length && all.every(id => selectedIds.value.has(id))) selectedIds.value = new Set()
  else selectedIds.value = new Set(all)
}

const selectedRecords = computed(() =>
  [...selectedIds.value].map(id => data.records[id]).filter((r): r is Rec => Boolean(r && !r.deletedAt))
)
const buyStockConfig = computed(() => !collecting.value && view.value.stock?.mode === 'buy'
  ? (props.page.stocks ?? []).find(s => s.amountProp === view.value.stock?.amountProp && s.normProp === view.value.stock?.normProp)
  : undefined)

function isCompletable(r: Rec): boolean {
  if (view.value.stock?.mode === 'stock') {
    return typeof r.values[view.value.stock.amountProp] !== 'number'
  }
  if (r.parentId) return true
  return collecting.value ? Boolean(data.pages[r.pageId]?.hasDone) : props.page.hasDone
}

const bulkCompletable = computed(() => selectedRecords.value.filter(isCompletable))
const bulk = computed(() => ({
  count: selectedRecords.value.length,
  total: visibleIds.value.length,
  canDone: selectedRecords.value.length
    ? bulkCompletable.value.length > 0
    : (view.value.stock?.mode !== 'stock' && (props.page.hasDone || collecting.value)),
  allDone: bulkCompletable.value.length > 0 && bulkCompletable.value.every(r => r.done)
}))

function bulkToggleDone() {
  const markDone = !bulk.value.allDone
  const targets = bulkCompletable.value.filter(r => markDone ? !r.done : r.done)
  if (!targets.length) return
  const ts = Date.now()
  const snaps: { id: Id, done: boolean, doneAt: number | undefined, tickedAt: number | undefined, due: Due | null, values: Rec['values'], stockBuy?: Rec['stockBuy'] }[] = []
  let skipped = 0
  for (const r of targets) {
    const snap = {
      id: r.id,
      done: r.done,
      doneAt: r.doneAt,
      tickedAt: r.tickedAt,
      due: r.due ? { ...r.due, repeat: r.due.repeat ? { ...r.due.repeat } : undefined } : null,
      values: { ...r.values },
      stockBuy: r.stockBuy ? { ...r.stockBuy } : undefined
    }
    if (markDone && !r.parentId && buyStockConfig.value && typeof r.values[buyStockConfig.value.amountProp] === 'number') {
      const next = purchaseStock(r, buyStockConfig.value, ts)
      if (!next) {
        skipped++
        continue
      }
      snaps.push(snap)
      data.updateRecord(r.id, { done: next.done, doneAt: next.doneAt, tickedAt: next.tickedAt, values: next.values, stockBuy: next.stockBuy })
    } else if (markDone && r.due?.repeat) {
      snaps.push(snap)
      data.updateRecord(r.id, { due: { ...r.due, date: nextRepeatDate(r.due, ts) }, done: false })
    } else {
      snaps.push(snap)
      data.updateRecord(r.id, markDone ? { done: true, doneAt: ts, tickedAt: ts } : { done: false, doneAt: undefined, tickedAt: undefined })
    }
  }
  exitSelection()
  if (!snaps.length) {
    if (skipped) notify('Не удалось отметить: не задана норма запаса', undefined, 4000)
    return
  }
  const verb = markDone ? (props.page.template === 'shop' ? 'Куплено' : 'Отмечено') : 'Возвращено'
  const extra = skipped ? ` (пропущено: ${skipped})` : ''
  notify(`${verb}: ${count(snaps.length, RECORD_FORMS)}${extra}`, {
    label: 'Отменить',
    run: () => {
      for (const s of snaps) {
        if (!data.records[s.id]) continue
        data.updateRecord(s.id, { done: s.done, doneAt: s.doneAt, tickedAt: s.tickedAt, due: s.due, values: s.values, stockBuy: s.stockBuy })
      }
    }
  }, 8000)
}

function bulkSetDue(due: Due | null) {
  const targets = selectedRecords.value
  if (!targets.length) return
  const snaps = targets.map(r => ({
    id: r.id,
    due: r.due ? { ...r.due, repeat: r.due.repeat ? { ...r.due.repeat } : undefined } : null
  }))
  for (const r of targets) {
    data.updateRecord(r.id, { due: due ? { ...due } : null })
  }
  exitSelection()
  const label = due ? `Срок «${formatDue(due, now.value)}»: ${count(snaps.length, RECORD_FORMS)}` : `Срок убран: ${count(snaps.length, RECORD_FORMS)}`
  notify(label, {
    label: 'Отменить',
    run: () => {
      for (const s of snaps) {
        if (data.records[s.id]) data.updateRecord(s.id, { due: s.due })
      }
    }
  }, 8000)
}

function bulkMove() {
  const ids = selectedRecords.value.map(r => r.id)
  if (!ids.length) return
  recordActions.move(ids, { onMoved: exitSelection })
}

function bulkRemove() {
  const ids = selectedRecords.value.map(r => r.id)
  if (!ids.length) return
  exitSelection()
  recordActions.remove(ids)
}

/** On the page, at the end of its list; on Сегодня into Задачи, due today, so it shows where it was written */
/**
 * «+ Новая запись» reads the line as the field does (acceptance 1): the date becomes Срок, a quantity the quantity, a
 * thing to buy gets its department, and with a model a list splits. The place is always this page; on Сегодня, Задачи
 * with today
 */
function addHere(text: string, seed?: { values?: Rec['values'], due?: Due }) {
  const to = today.value ? data.livePages.find(p => p.kind === 'page' && p.template === 'todo' && !onlyCollects(p)) ?? data.inbox : props.page
  const now = Date.now()
  const modelOn = journal.hasModel() && online.value
  const { drafts } = readLine(text, '', {
    pages: [to, ...journal.targets().filter(p => p.id !== to.id)],
    inboxId: data.inbox.id,
    learned: data.learned,
    recent: data.recent,
    now,
    place: { pageId: to.id, by: 'page' },
    today: today.value,
    day: seed?.due?.date ?? null,
    split: modelOn && data.settings.aiSplit !== false,
    department: modelOn && data.settings.aiDepartment !== false
  })
  let order = data.recordsOf(to.id).reduce((m, r) => Math.max(m, r.order), -1) + 1
  for (const d of drafts) {
    const mergedValues = seed?.values ? { ...seed.values, ...d.values } : d.values
    data.addRecord({ pageId: to.id, text: d.text, due: d.due ?? seed?.due ?? null, values: mergedValues, order: order++, addedAt: now })
  }
}

/** «Начать с» picked a kind: the «+ Новая запись» line opens with the caret */
function startAdd() {
  void nextTick(() => adder.value?.start())
}

defineExpose({
  openSettings: () => void openSettingsFromMenu(),
  toggleSearch: () => toggleSearch(),
  startAdd,
  startSelect,
  exitSelection,
  toggleSelectAll,
  bulkToggleDone,
  bulkSetDue,
  bulkMove,
  bulkRemove,
  selecting,
  canSelect,
  bulk,
  wide,
  heading,
  undecided
})
</script>

<template>
  <div
    class="pb-4 max-lg:sunk"
    :style="!full ? '--row-bg: var(--ui-bg)' : undefined"
  >
    <!-- Title -->
    <div
      class="pt-1 pr-4 pl-2 lg:px-0"
      :class="!full ? 'lg:px-4' : 'lg:pt-px'"
      data-title-block
    >
      <!-- The page glyph keeps its slot over the check circles without a permanent plate. -->
      <div class="flex items-center gap-2 lg:gap-1.5 lg:pl-1">
        <GlyphPicker
          v-if="full && page.kind === 'page'"
          v-model:open="glyphOpen"
          :glyph="page.glyph"
          :color="pageColor(page)"
          :title="titleDraft || 'Без названия'"
          :anchor="glyphAnchor"
          @change="changeGlyph"
        >
          <button
            type="button"
            class="relative flex size-7.5 shrink-0 cursor-pointer items-center justify-center rounded-tile-md active:bg-pressed lg:size-7 lg:hover:bg-hover after:absolute after:-inset-y-2 after:-left-4 after:right-0 after:content-['']"
            aria-label="Значок страницы"
          >
            <PageTile
              :glyph="page.glyph"
              :color="pageColor(page)"
              :size="22"
              tint
            />
          </button>
        </GlyphPicker>
        <span
          v-else-if="page.glyph"
          class="flex size-7.5 shrink-0 items-center justify-center lg:size-7"
        >
          <PageTile
            :glyph="page.glyph"
            :color="pageColor(page)"
            :size="22"
            tint
          />
        </span>
        <TitleField
          v-if="full && page.kind === 'page'"
          ref="titleInput"
          :value="page.title"
          label="Название страницы"
          placeholder="Без названия"
          enter-key="next"
          @save="t => data.updatePage(page.id, { title: t })"
          @focus="onTitleFocus"
          @draft="t => titleDraft = t"
          @enter="titleEnter"
        />
        <h1
          v-else
          class="min-w-0 flex-1 text-title text-highlighted"
          :class="!full ? 'lg:text-28' : ''"
        >
          {{ page.title || 'Без названия' }}
        </h1>
        <!-- Desktop: «⋯» ends the title row (a phone has it in the header) -->
        <span
          v-if="full && $slots.menu"
          ref="menuSlot"
          class="hidden shrink-0 self-start lg:block"
        >
          <slot name="menu" />
        </span>
      </div>
      <p
        v-if="taken"
        class="mt-0.5 pl-2 text-meta text-toned lg:mt-1.5 lg:pl-0 lg:text-sm"
        role="status"
      >
        {{ takenText }} <button
          type="button"
          class="hit-44 cursor-pointer font-medium text-accent-ink hover:underline"
          @pointerdown.prevent
          @click="openTaken"
        >
          Открыть
        </button>
      </p>
      <p
        v-else-if="late && !today"
        class="mt-0.5 pl-2 text-meta font-medium text-warn lg:mt-1.5 lg:pl-0 lg:text-sm"
      >
        {{ late }} просрочено
      </p>
    </div>

    <!-- Inline starters for a genuinely blank page (phone & desktop); FlowField and + Новая запись stay ready -->
    <PageStarters
      v-if="undecided && !taken"
      class="pt-2.5 pb-1"
      :page="page"
      @picked="focusAdd => focusAdd && startAdd()"
    />

    <!-- The page's text (v23 «Заметка к странице»): calm compact canvas on blank pages, folds over 4 lines once filled -->
    <PageNote
      v-if="page.kind === 'page'"
      ref="note"
      :page="page"
      :editable="full"
      :fill="blank && !taken"
    />

    <!-- Clean Notion toolbar: tabs appear only when 2+ working views exist; single-view pages keep a calm customize strip -->
    <div
      v-if="bar"
      class="mt-1.5 flex items-center gap-0.5 pr-2 pl-4 lg:px-0"
      :class="[
        !full ? 'lg:mx-4' : '',
        multiView && !searching ? 'min-h-10.5 border-b border-line' : 'min-h-9'
      ]"
      data-page-bar
    >
      <template v-if="!searching">
        <ViewTabs
          v-if="multiView"
          ref="tabs"
          :page="page"
          :views="views"
          :current="view"
          :readonly="!full || today"
          @select="id => viewId = id"
          @settings="openTabSettings"
          @add="openNewView"
          @remove="removeView"
        />
        <div
          v-else-if="!today && full"
          class="flex min-w-0 flex-1 items-center gap-1.5"
        >
          <button
            v-if="activeGroupLabel"
            type="button"
            class="inline-flex h-6.5 max-w-32 cursor-pointer items-center truncate rounded-opt bg-card px-2 text-xs text-toned transition-colors hover:bg-hover hover:text-highlighted"
            @click="openSettingsDirect($event, 'start', { kind: 'group' })"
          >
            {{ activeGroupLabel }}
          </button>
          <button
            v-if="activeSortLabel"
            type="button"
            class="inline-flex h-6.5 max-w-32 cursor-pointer items-center truncate rounded-opt bg-card px-2 text-xs text-toned transition-colors hover:bg-hover hover:text-highlighted"
            @click="openFilterDirect($event, { kind: 'sort' })"
          >
            {{ activeSortLabel }}
          </button>
        </div>
        <span
          v-else
          class="flex-1"
        />
      </template>
      <div
        v-else
        class="flex h-10 min-w-0 flex-1 items-center gap-2"
      >
        <UIcon
          name="i-lucide-search"
          class="size-4.5 shrink-0 text-toned"
        />
        <input
          ref="searchInput"
          v-model="query"
          class="h-full min-w-0 flex-1 bg-transparent text-input text-highlighted outline-none placeholder:text-dimmed"
          placeholder="Найти на странице"
          aria-label="Найти на странице"
          @keydown.esc="toggleSearch"
        >
      </div>
      <button
        v-if="full && !searching && page.kind === 'inbox' && openInboxRecords.length >= 2"
        type="button"
        class="hit-44 relative mr-1 inline-flex h-7.5 shrink-0 cursor-pointer items-center gap-1.5 rounded-chip bg-accent-soft px-2.5 text-13 font-medium text-accent-ink transition-colors hover:bg-accent/15 active:bg-accent/20"
        data-inbox-triage-btn
        @click="triageOpen = true"
      >
        <UIcon
          :name="journal.hasModel() && online ? 'i-lucide-sparkles' : 'i-lucide-folder-input'"
          class="size-3.5 shrink-0"
        />
        <span>Разобрать</span>
      </button>
      <button
        type="button"
        class="hit-44 relative flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-item text-toned transition-colors hover:bg-hover hover:text-highlighted active:bg-pressed"
        :aria-label="searching ? 'Закрыть поиск' : 'Найти на странице'"
        @click="toggleSearch"
      >
        <UIcon
          :name="searching ? 'i-lucide-x' : 'i-lucide-search'"
          class="size-4.5"
        />
      </button>
      <button
        v-if="!today && full"
        ref="settingsButton"
        type="button"
        class="hit-44 relative flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-item transition-colors hover:bg-hover active:bg-pressed"
        :class="hasFilterOrSortActive ? 'text-accent-ink hover:text-accent-ink focus-visible:text-accent-ink' : 'text-toned hover:text-highlighted'"
        aria-label="Фильтр и сортировка"
        :aria-expanded="barSettings && currentSettings.kind === 'filter'"
        @click="openFilterDirect($event)"
      >
        <UIcon
          name="i-lucide-list-filter"
          class="size-4.5"
        />
      </button>
      <button
        v-if="!today && full"
        ref="customizeButton"
        type="button"
        class="hit-44 relative flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-item text-toned transition-colors hover:bg-hover hover:text-highlighted active:bg-pressed"
        aria-label="Настройки страницы"
        :aria-expanded="barSettings && currentSettings.kind !== 'filter'"
        data-page-customize
        @click="openSettingsDirect($event, 'end')"
      >
        <UIcon
          name="i-lucide-sliders-horizontal"
          class="size-4.5"
        />
      </button>
      <AdaptiveOverlay
        v-if="!today && full"
        v-model:open="barSettings"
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
          @close="settingsOpen = false"
        />
        <PropEditor
          v-else-if="currentSettings.kind === 'prop-create' || currentSettings.kind === 'prop-edit'"
          :key="`${page.id}:${currentSettings.kind === 'prop-edit' ? currentSettings.id : 'new'}`"
          v-model:confirming="propConfirming"
          v-model:picking-type="propPickingType"
          :page="page"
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
          embedded
          @close="settingsBack"
        />
        <ViewSettings
          v-else
          :page="page"
          :view="view"
          :multi-view="multiView"
          :screen="currentSettings.kind"
          @navigate="onSettingsNavigate"
          @back="settingsBack"
          @remove="removeView()"
          @new-prop="newProp"
          @edit-prop="editProp"
        />
      </AdaptiveOverlay>
      <AdaptiveOverlay
        v-if="!today && full"
        v-model:open="newViewOpen"
        title="Новый вид"
        align="start"
        :anchor="newViewAnchor"
      >
        <NewViewTiles @select="addView" />
      </AdaptiveOverlay>
      <InboxTriageSheet
        v-if="full && page.kind === 'inbox' && triageOpen"
        v-model:open="triageOpen"
        :records="openInboxRecords"
      />
    </div>

    <div
      v-if="bar && !today && full && (filterChips.length || (multiView && (activeGroupLabel || activeSortLabel)))"
      class="flex flex-wrap items-center gap-1.5 px-4 pt-2.5 lg:px-0"
    >
      <button
        v-if="multiView && activeGroupLabel"
        type="button"
        class="inline-flex h-7.5 max-w-44 cursor-pointer items-center truncate rounded-full bg-card px-3 text-13 text-toned transition-colors hover:bg-hover hover:text-highlighted"
        @click="openSettingsDirect($event, 'start', { kind: 'group' })"
      >
        {{ activeGroupLabel }}
      </button>
      <button
        v-if="multiView && activeSortLabel"
        type="button"
        class="inline-flex h-7.5 max-w-44 cursor-pointer items-center truncate rounded-full bg-card px-3 text-13 text-toned transition-colors hover:bg-hover hover:text-highlighted"
        @click="openFilterDirect($event, { kind: 'sort' })"
      >
        {{ activeSortLabel }}
      </button>
      <div
        v-for="chip in filterChips"
        :key="chip.key"
        class="inline-flex h-7.5 max-w-full items-center rounded-full bg-accent-soft text-13 font-medium text-accent-ink"
      >
        <button
          type="button"
          class="min-w-0 cursor-pointer truncate pl-3"
          @click="openFilterDirect($event, chip.field)"
        >
          {{ chip.label }}
        </button>
        <button
          type="button"
          class="flex size-7.5 shrink-0 cursor-pointer items-center justify-center rounded-full transition-colors hover:bg-accent/10"
          :aria-label="`Убрать фильтр ${chip.label}`"
          @click="removeFilter(chip.field)"
        >
          <UIcon
            name="i-lucide-x"
            class="size-3.5"
          />
        </button>
      </div>
    </div>

    <!-- Records: the title block ends where they start (data-rows, the large-title collapse) -->
    <div
      :class="!full ? 'lg:px-2' : ''"
      data-rows
    >
      <template v-if="today">
        <section
          v-for="g in todayGroups"
          :key="g.key"
          :aria-label="g.label"
        >
          <div class="flex items-center justify-between gap-2 px-4 pt-3 lg:px-0 lg:pt-4 lg:pb-1">
            <h3
              class="text-cap leading-6 lg:leading-5"
              :class="g.tone === 'warn' ? 'text-warn' : 'text-toned'"
            >
              {{ g.label }}
            </h3>
            <button
              v-if="full && g.key === 'late' && g.records.length"
              type="button"
              class="hit-44 relative cursor-pointer rounded-item px-2 py-0.5 text-13 font-medium text-accent-ink transition-colors hover:bg-hover active:bg-pressed"
              @click="rescueOverdue"
            >
              Перенести на сегодня
            </button>
          </div>
          <RecordLine
            v-for="r in g.records"
            :key="r.id"
            :rec="r"
            brief
            :due-edit="full"
            :menu="full ? todayMenu(r) : undefined"
            density="list"
            class="mx-1 lg:mx-0"
            @open="peek.peek({ kind: 'record', id: r.id })"
          />
        </section>
        <section
          v-if="week.length"
          aria-label="На неделе"
        >
          <h3 class="px-4 pt-3 text-cap leading-6 lg:px-0 lg:pt-4 lg:pb-1 lg:leading-5">
            <button
              type="button"
              class="hit-44 flex cursor-pointer items-center gap-1 text-toned hover:text-highlighted"
              :aria-expanded="weekOpen"
              @click="toggleWeek"
            >
              На неделе
              <span
                v-if="!weekOpen"
                class="font-normal text-dimmed tabular-nums"
              >· {{ week.length }}</span>
              <UIcon
                name="i-lucide-chevron-down"
                class="size-3 shrink-0 text-dimmed transition-transform duration-150"
                :class="weekOpen ? '' : '-rotate-90'"
              />
            </button>
          </h3>
          <template v-if="weekOpen">
            <RecordLine
              v-for="r in week"
              :key="r.id"
              :rec="r"
              :end="full ? '' : weekday(r.due!.date, now)"
              :due-edit="full"
              :menu="full ? todayMenu(r) : undefined"
              density="list"
              class="mx-1 lg:mx-0"
              @open="peek.peek({ kind: 'record', id: r.id })"
            />
          </template>
        </section>
        <p
          v-if="!todayGroups.length && !week.length && !todayDone.length"
          class="px-5 py-6 text-meta text-toned lg:px-0"
        >
          {{ query.trim() ? 'Ничего не нашлось' : 'На сегодня ничего не запланировано.' }}
        </p>
        <p
          v-else-if="!todayGroups.length && todayDone.length && !query.trim()"
          class="px-5 pt-4 pb-1 text-meta text-toned lg:px-0"
        >
          На сегодня всё сделано.
        </p>
        <section
          v-if="todayDone.length"
          aria-label="Выполнено сегодня"
        >
          <h3 class="px-4 pt-3 text-cap leading-6 lg:px-0 lg:pt-4 lg:pb-1 lg:leading-5">
            <button
              type="button"
              class="hit-44 flex cursor-pointer items-center gap-1 text-toned hover:text-highlighted"
              :aria-expanded="todayDoneVisible"
              @click="todayDoneOpen = !todayDoneOpen"
            >
              Выполнено сегодня
              <span class="font-normal text-dimmed tabular-nums">· {{ todayDone.length }}</span>
              <UIcon
                name="i-lucide-chevron-down"
                class="size-3 shrink-0 text-dimmed transition-transform duration-150"
                :class="todayDoneVisible ? '' : '-rotate-90'"
              />
            </button>
          </h3>
          <template v-if="todayDoneVisible">
            <RecordLine
              v-for="r in todayDone"
              :key="r.id"
              :rec="r"
              :menu="full ? todayMenu(r) : undefined"
              density="list"
              class="mx-1 opacity-75 lg:mx-0"
              @open="peek.peek({ kind: 'record', id: r.id })"
            />
          </template>
        </section>
      </template>
      <div
        v-else-if="collecting && layout === 'list'"
        :class="glance ? 'pt-3' : bar ? '' : 'lg:pt-1'"
      >
        <CollectRow
          v-for="r in collectedRows"
          :key="r.id"
          :rec="r"
          :view="view"
          :readonly="!full"
          :selectable="full"
          :selecting="selecting"
          :selected="Boolean(selecting && selectedIds.has(r.id))"
          @open="peek.peek({ kind: 'record', id: r.id })"
          @select="startSelect(r.id)"
          @toggle-select="s => toggleSelect(r.id, s)"
        />
        <div
          v-if="!collectedRows.length"
          class="px-5 py-6 lg:px-0"
        >
          <p class="text-meta text-toned">
            {{ query.trim() ? 'Ничего не нашлось' : 'Под этот фильтр пока ничего не подходит.' }}
          </p>
          <button
            v-if="hasUserFilters && !query.trim()"
            type="button"
            class="hit-44 relative -mx-2 mt-1.5 inline-flex h-8 cursor-pointer items-center rounded-chip px-2 text-sm font-medium text-accent-ink transition-colors hover:bg-hover active:bg-pressed"
            @click="resetAllFilters"
          >
            Сбросить фильтры
          </button>
        </div>
      </div>
      <template v-else-if="layout === 'list'">
        <ListLayout
          :page="page"
          :view="view"
          :records="shown"
          :done-records="inlineDoneRecords"
          :done-view="doneView"
          :done-label="inlineDoneLabel"
          :searching="!!query.trim()"
          :since="openedAt"
          :readonly="!full"
          :clearable="!query.trim()"
          :seen="full ? seen : undefined"
          :selecting="selecting"
          :selected-ids="selectedIds"
          :class="glance ? 'pt-3' : bar ? '' : 'lg:pt-1'"
          @open="openRecord"
          @start-select="startSelect"
          @toggle-select="toggleSelect"
          @visible-ids="ids => layoutVisibleIds = ids"
        >
          <template #empty>
            <div
              v-if="emptyText"
              class="px-5 py-6 lg:px-0"
            >
              <p class="text-meta text-toned">
                {{ emptyText }}
              </p>
              <button
                v-if="hasUserFilters && !query.trim()"
                type="button"
                class="hit-44 relative -mx-2 mt-1.5 inline-flex h-8 cursor-pointer items-center rounded-chip px-2 text-sm font-medium text-accent-ink transition-colors hover:bg-hover active:bg-pressed"
                @click="resetAllFilters"
              >
                Сбросить фильтры
              </button>
            </div>
          </template>
          <template #after-active>
            <AddRow
              v-if="canAdd"
              ref="adder"
              label="Новая запись"
              :class="hasOwn ? '' : 'pt-1.5'"
              @add="addHere"
              @open="v => addRowOpen = v"
            />
          </template>
        </ListLayout>
      </template>
      <BoardLayout
        v-else-if="layout === 'board'"
        :page="page"
        :view="view"
        :records="collecting ? collectedRows : shown"
        :readonly="!full"
        :can-add="full && !glance && !collecting && openView && !query.trim()"
        :selecting="selecting"
        :selected-ids="selectedIds"
        @open="openRecord"
        @add="(text, seed) => addHere(text, seed)"
        @start-select="startSelect"
        @toggle-select="toggleSelect"
        @visible-ids="ids => layoutVisibleIds = ids"
      />
      <TableLayout
        v-else-if="layout === 'table'"
        :page="page"
        :view="view"
        :records="collecting ? collectedRows : shown"
        :readonly="!full"
        :can-add="full && isDesktop && !glance && !collecting && openView && !query.trim()"
        :selecting="selecting"
        :selected-ids="selectedIds"
        @open="openRecord"
        @add="addHere"
        @toggle-select="toggleSelect"
        @toggle-all="toggleSelectAll"
        @visible-ids="ids => layoutVisibleIds = ids"
      />
      <CalendarLayout
        v-else
        :page="page"
        :view="view"
        :records="collecting ? collectedRows : shown"
        :readonly="!full"
        :can-add="full && !glance && !collecting && openView && !query.trim()"
        @open="openRecord"
        @add="(text, due) => addHere(text, { due })"
      />
      <AddRow
        v-if="canAdd && (today || collecting || layout !== 'list')"
        ref="adder"
        label="Новая запись"
        :class="today ? 'pt-1' : hasOwn ? '' : 'pt-1.5'"
        @add="addHere"
        @open="v => addRowOpen = v"
      />
      <section
        v-if="full && page.kind === 'page' && pageLinks.length"
        class="mt-5 px-4 lg:px-0"
        data-page-backlinks
      >
        <button
          type="button"
          class="-ml-2 inline-flex min-h-9 cursor-pointer items-center gap-1.5 rounded-item px-2 text-meta text-toned transition-colors hover:bg-hover hover:text-highlighted active:bg-pressed"
          :aria-expanded="backlinksOpen"
          @click="backlinksOpen = !backlinksOpen"
        >
          <UIcon
            name="i-lucide-chevron-down"
            class="size-3.5 transition-transform duration-150"
            :class="{ '-rotate-90': !backlinksOpen }"
          />
          <UIcon
            name="i-lucide-link"
            class="size-3.5 text-dimmed"
          />
          <span>Связано · {{ pageLinks.length }}</span>
        </button>
        <RecordLinks
          v-if="backlinksOpen"
          :target-id="page.id"
          readonly
          class="-mx-2 mt-0.5 lg:-ml-2.5"
        />
      </section>
    </div>
  </div>
</template>
