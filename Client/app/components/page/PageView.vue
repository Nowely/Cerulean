<script setup lang="ts">
// One page, three containers: full (from navigation), preview (from a link: sheet or right panel)
// and glance (beside search results). Preview reads and ticks only: no composer, no swipe, no editing
// of the title. Glance is a look before opening: the first view as a plain list, no tabs.
import { computed, defineAsyncComponent, h, nextTick, onBeforeUnmount, onMounted, ref, useTemplateRef, watch } from 'vue'
import { createReusableTemplate, useOnline } from '@vueuse/core'
import { useRouter } from '#imports'
import type { Due, Id, Page, Rec, ViewDef } from '~/domain/types'
import type { RepeatSource } from '~/domain/repeat'
import { useDataStore } from '~/stores/data'
import { useJournalStore } from '~/stores/journal'
import { useShareStore } from '~/stores/share'
import { useUiStore } from '~/stores/ui'
import { useToday } from '~/composables/useNow'
import { useScreen } from '~/composables/useScreen'
import { useBodyEditing } from '~/composables/useBodyEditing'
import { takePlaceholder } from '~/composables/useCreatePage'
import { usePeek } from '~/composables/usePeek'
import { useNotify } from '~/composables/useNotify'
import { useRecordActions } from '~/composables/useRecordActions'
import { usePageSelection } from '~/composables/usePageSelection'
import { dueToday, overdue } from '~/domain/summary'
import { collected, collects, onlyCollects } from '~/domain/collect'
import { useCollecting } from '~/composables/useCollecting'
import { bodyOf, docText } from '~/domain/body'
import { filterRecords, listGroups, matchesQuery } from '~/domain/views'
import { doneViewOf, showsInlineDone, visiblePageViews } from '~/domain/migrate'
import { listView } from '~/domain/templates'
import { removePageView, undoPageView } from '~/domain/stock'
import { readLine } from '~/domain/auto'
import { departmentProp } from '~/domain/departmentMemory'
import type { CapturePreview } from '~/composables/useInlineCapture'
import { pageNamed } from '~/domain/rules'
import { pageColor } from '~/domain/look'
import { askIcon } from '~/domain/iconModel'
import { count, nb, RECORD_FORMS } from '~/domain/text'
import { useScreenScroll } from '~/composables/useBackLayer'
import { usePinHeader } from '~/composables/useScreenHeader'
import PageTile from '../common/PageTile.vue'
import TitleField from '../common/TitleField.vue'
import GlyphPicker from './GlyphPicker.vue'
import AddRow from '../common/AddRow.vue'
import ListLayout from './layouts/ListLayout.vue'
import TodayLayout from './layouts/TodayLayout.vue'
import { matchTree } from './layouts/listTree'
import ViewTabs from './ViewTabs.vue'
import PageSettingsOverlay from './PageSettingsOverlay.vue'
import { isUnconfiguredPage, listGroupLabel } from './viewTabsModel'
import RecordLinks from '../record/RecordLinks.vue'
import CollectRow from '../record/CollectRow.vue'
import PageNote from '../body/PageNote.vue'
import PageStarters from './PageStarters.vue'
import { type FilterField, removeFilter, resetFilters, viewFilters, viewSort } from './viewFilterModel'

// A list is what most pages show; non-list views preload on idle so switching tabs is instantaneous.
const loadBoard = () => import('./layouts/BoardLayout.vue')
const loadTable = () => import('./layouts/TableLayout.vue')
const loadCalendar = () => import('./layouts/CalendarLayout.vue')

const LayoutLoading = () => h('div', { 'class': 'px-4 py-6 text-meta text-toned lg:px-0', 'aria-busy': 'true' }, 'Загрузка вида…')

const BoardLayout = defineAsyncComponent({ loader: loadBoard, loadingComponent: LayoutLoading, delay: 150 })
const TableLayout = defineAsyncComponent({ loader: loadTable, loadingComponent: LayoutLoading, delay: 150 })
const CalendarLayout = defineAsyncComponent({ loader: loadCalendar, loadingComponent: LayoutLoading, delay: 150 })

const props = withDefaults(defineProps<{ page: Page, container?: 'full' | 'glance', readonly?: boolean }>(), { container: 'full', readonly: false })
const emit = defineEmits<{ editing: [boolean], triage: [Rec[]] }>()

const data = useDataStore()
const journal = useJournalStore()
const share = useShareStore()
const notify = useNotify()
const recordActions = useRecordActions()
const ui = useUiStore()
const todayTs = useToday()
const online = useOnline()
const router = useRouter()
const peek = usePeek()
const { isDesktop } = useScreen()
const { session: bodySession } = useBodyEditing()

const full = computed(() => props.container === 'full')
const editable = computed(() => full.value && !props.readonly)
const records = computed(() => data.recordsOf(props.page.id))
const pageLinks = computed(() => props.page.kind === 'page' ? data.relatedOf(props.page.id) : [])
const backlinksOpen = ref(false)
watch(() => props.page.id, () => {
  backlinksOpen.value = false
})
const openInboxRecords = computed(() => props.page.kind === 'inbox' ? records.value.filter(r => !r.done && !r.parentId) : [])
const today = computed(() => props.page.kind === 'today')
/** Any record of its own, done or not: the page's views (its tabs) show from the first one (main flow, item 2) */
const hasOwn = computed(() => records.value.length > 0 || data.hasSubitems(props.page.id))
const gathers = computed(() => props.page.views.some(collects))
/**
 * A page with no records and no kind yet (no template) is its title and its text (main flow, item 16, as a
 * new page in Notion): the text fills the screen, and with nothing written «Начать с» offers a kind over the keyboard
 */
const autoApplied = ref(props.page.autoGlyph ? props.page.glyph : null)
const bodyText = computed(() => docText(bodyOf(props.page)).trim())
/** Keep the note and matching-title shortcut available even after configuring a list. */
const blank = computed(() =>
  editable.value && props.page.kind === 'page' && !hasOwn.value && !props.page.template
  && !gathers.value && !props.page.props.length && view.value.layout === 'list'
)
const undecided = computed(() => blank.value && isUnconfiguredPage(props.page))
/**
 * Under the title only the warn word «1 просрочено» (main flow, acceptance 1): no count and no source line. The list
 * shows itself, and the count is on Главная's card
 */
const late = computed(() => {
  if (collecting.value) return overdue(collectedAll.value, todayTs.value).length
  if (today.value) return overdue(dueToday(data.liveRecords, todayTs.value), todayTs.value).length
  return overdue(records.value, todayTs.value).length
})

// «Открыть» also works when renaming an existing page. Only «+» can leave a disposable placeholder.
const placeholder = full.value && takePlaceholder(props.page) ? { ...props.page } : null
function pristine(p: Page) {
  return isUnconfiguredPage(p) && p.favorite === null && !p.color
    && !Object.values(data.records).some(r => r.pageId === p.id)
}
function disposable(p: Page | undefined, title: string) {
  return !!p && !!placeholder && p.id === placeholder.id && (!p.title || p.title === title)
    && p.views === placeholder.views && p.sectionId === placeholder.sectionId
    && p.homeOrder === placeholder.homeOrder && p.glyph === autoApplied.value && pristine(p)
}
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
  if (!title.trim() || !journal.hasModel() || !online.value) return
  const glyph = page.glyph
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
  const title = titleDraft.value.replace(/\s+/g, ' ').trim()
  const discard = props.page.autoGlyph && disposable(props.page, title)
  const target = `/p/${p.id}`
  const failure = await router.replace(target)
  if (!failure && router.currentRoute.value.path === target && discard && disposable(data.pages[self], title)) data.purgePages([self])
}

// Opening a page clears its dot on Главная: what was written from elsewhere since the last visit takes the fresh tint
// here instead (main flow, item 10). A row written after this moment always shows
const openedAt = ref(Date.now())
const seen = ref(props.page.seenAt)
onMounted(() => {
  // Search orders page hits by openedAt. Previewing a hit must not move it under the cursor.
  if (full.value) seen.value = data.visitPage(props.page.id) || seen.value
})
watch(() => props.page.id, (id, old) => {
  if (!full.value || id === old) return
  openedAt.value = Date.now()
  seen.value = data.visitPage(id)
})

// Views: tabs appear only when a page has 2+ working views; plain done-archive views fold at the bottom of the list.
const TODAY_VIEW: ViewDef = listView('Сегодня и просрочено', { groupBy: 'due' })
const allViews = computed(() => today.value ? [TODAY_VIEW] : props.page.views.length ? props.page.views : [listView('Список')])
const views = computed(() => today.value ? [TODAY_VIEW] : visiblePageViews(props.page, allViews.value, viewId.value))
const multiView = computed(() => !today.value && views.value.length > 1)
const currentScroll = useScreenScroll()
const entry = full.value ? currentScroll() : undefined
if (entry?.viewId && !props.page.views.some(v => v.id === entry.viewId)) {
  // A deleted view's offset and expanded rows do not belong to the fallback.
  entry.viewId = undefined
  entry.listLimit = undefined
  entry.top = 0
}
const viewId = ref<Id | null>(entry?.viewId ?? null)
const view = computed(() => views.value.find(v => v.id === viewId.value) ?? views.value[0]!)
watch(() => view.value.id, (id, old) => {
  if (entry && !today.value && props.page.views.length) {
    entry.viewId = id
    if (old && old !== id) entry.listLimit = undefined
  }
}, { immediate: true })
const doneView = computed(() => doneViewOf(props.page))
const glance = computed(() => props.container === 'glance')
/** What the records area draws: a glance shows any view as a list */
const layout = computed(() => glance.value ? 'list' : view.value.layout)
const activeGroupLabel = computed(() => listGroupLabel(props.page, view.value))
const sort = computed(() => viewSort(props.page, view.value))
const activeSortLabel = computed(() => sort.value.active ? sort.value.summary : '')
watch(() => props.page.id, () => {
  viewId.value = null
})

/**
 * A view that collects records (v24, И10): one list by date from every page or the chosen ones, through its
 * «Фильтр»; the rows open as a preview over this page. The page's composer follows it (useCollecting)
 */
const collecting = computed(() => !today.value && collects(view.value))
const collectedAll = computed(() => collecting.value ? collected(view.value, data.liveRecords, todayTs.value, props.page, data.leaving) : [])
const collectedRows = computed(() => hasQuery.value ? collectedAll.value.filter(matchesOwnerQuery) : collectedAll.value)
const COLLECT_STEP = 100
const collectedLimit = ref(COLLECT_STEP)
const visibleCollectedRows = computed(() => collectedRows.value.length <= collectedLimit.value ? collectedRows.value : collectedRows.value.slice(0, collectedLimit.value))
const hiddenCollected = computed(() => collectedRows.value.length - visibleCollectedRows.value.length)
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
const settingsOverlay = useTemplateRef<InstanceType<typeof PageSettingsOverlay>>('settingsOverlay')
const settingsButton = useTemplateRef<HTMLElement>('settingsButton')
const customizeButton = useTemplateRef<HTMLElement>('customizeButton')

const filterLabel = computed(() => view.value.layout === 'calendar' ? 'Фильтр' : 'Фильтр и сортировка')
const filterChips = computed(() => viewFilters(props.page, view.value).chips)
const hasUserFilters = computed(() => filterChips.value.length > 0)
const hasFilterOrSortActive = computed(() => hasUserFilters.value || sort.value.active)
function clearFilters(field?: FilterField) {
  const page = data.pages[props.page.id]
  const current = page?.views.find(v => v.id === view.value.id)
  if (!page || !current) return
  data.updateView(page.id, current.id, field ? removeFilter(page, current, field) : resetFilters(page, current))
}

// Idle-preload non-list layouts present on this page so switching tabs is instantaneous
watch(() => props.page.views.map(v => v.layout).join(','), () => {
  if (!full.value) return
  for (const v of props.page.views) {
    if (v.layout === 'board') void loadBoard()
    else if (v.layout === 'table') void loadTable()
    else if (v.layout === 'calendar') void loadCalendar()
  }
}, { immediate: true })

function openNewView(anchor?: HTMLElement) {
  settingsOverlay.value?.openNewView(anchor ?? tabs.value?.currentTab() ?? customizeButton.value ?? settingsButton.value ?? null)
}

/** «Удалить вид»: owned here so «Отменить» survives ViewTabs unmounting when dropping from 2 views to 1 */
function removeView(target?: ViewDef) {
  if (!multiView.value) return
  settingsOverlay.value?.close()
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
const [DefineTriage, TriageButton] = createReusableTemplate()
const query = ref('')
const hasQuery = computed(() => Boolean(query.value.trim()))
watch([() => props.page.id, () => view.value.id, query], () => {
  collectedLimit.value = COLLECT_STEP
})
function matchesOwnerQuery(r: Rec) {
  return !hasQuery.value || matchesQuery(r, query.value, data.pages[r.pageId], todayTs.value, data.nameOf)
}
const searchInput = useTemplateRef<HTMLInputElement>('searchInput')
async function toggleSearch() {
  searching.value = !searching.value
  query.value = ''
  if (searching.value) {
    await nextTick()
    searchInput.value?.focus()
  }
}

// Page multi-select & atomic bulk actions
const layoutVisibleIds = ref<Id[]>([])
const {
  selecting, selectedIds, canSelect, startSelect, exitSelection,
  toggleSelect, toggleSelectAll, bulk, bulkToggleDone, bulkSetDue, bulkMove, bulkRemove
} = usePageSelection({
  page: () => props.page,
  view: () => view.value,
  layout,
  full: editable,
  today,
  collecting,
  hasQuery,
  collectedRows: visibleCollectedRows,
  layoutVisibleIds
})
usePinHeader('page-active', () => selecting.value || searching.value)

const canTriage = computed(() => full.value && !selecting.value && openInboxRecords.value.length >= 2)
const triageInTitle = computed(() => canTriage.value && multiView.value && !isDesktop.value)
const toolSize = computed(() => multiView.value && !searching.value ? 'size-11 lg:size-8' : 'hit-y-44 relative size-9.5 lg:size-8')

const treeMatches = computed(() => {
  if (!hasQuery.value || collecting.value || (layout.value !== 'list' && layout.value !== 'table')) return
  return matchTree(records.value, data.subitemsOf, r => r.pageId === props.page.id && matchesOwnerQuery(r))
})
const shown = computed(() => {
  if (!hasQuery.value) return records.value
  const found = treeMatches.value
  return records.value.filter(r => found ? found.has(r.id) : matchesOwnerQuery(r))
})
const hasInlineDone = computed(() => showsInlineDone(props.page, view.value))
/** Completed items folded cleanly at the bottom of an open checkbox list view instead of a permanent tab */
const inlineDoneRecords = computed(() => {
  if (!hasInlineDone.value) return []
  const archive = doneView.value
  // The footer inherits the active filters, replacing only the open rule and the buy predicate.
  const filter = view.value.filter.filter(rule => rule.field !== 'done')
  filter.push(...(archive?.filter ?? [{ field: 'done', op: 'is' as const, value: true }]))
  const stock = view.value.stock
  if (stock?.mode === 'buy') filter.push({ field: stock.amountProp, op: 'empty' })
  const list = filterRecords(shown.value, { ...view.value, filter, stock: undefined }, data.leaving, todayTs.value, props.page)
  return [...list].sort((a, b) => (b.doneAt ?? b.tickedAt ?? b.addedAt) - (a.doneAt ?? a.tickedAt ?? a.addedAt))
})
const inlineDoneLabel = computed(() => doneView.value?.name || (props.page.template === 'shop' ? 'Куплено' : 'Сделано'))
const repeatSource = computed<RepeatSource | undefined>(() => {
  const active = view.value
  if (active.repeatDone !== true || !editable.value || !hasInlineDone.value || searching.value || selecting.value) return
  // The archive uses the old tick during a transition. Never reopen a stale row.
  const rows = inlineDoneRecords.value.filter(r => r.done && !(r.id in data.leaving) && !(r.id in data.waiting))
  return {
    page: props.page,
    view: active,
    records: rows,
    restore(ids, afterUndo) {
      if (repeatSource.value?.records !== rows) return false
      const requested = new Set(ids)
      const targets = rows.filter(r => requested.has(r.id))
      if (!targets.length || targets.length !== requested.size) return false
      const { applied, undo } = data.bulkToggleDone(targets, false)
      recordActions.undoNotice(`Возвращено: ${count(applied, RECORD_FORMS)}`, async () => {
        const restored = await undo()
        if (restored) afterUndo?.()
        return restored
      })
      return true
    }
  }
})

// Title: edited in place on the full page; a new page opens with it focused
const titleInput = useTemplateRef<InstanceType<typeof TitleField>>('titleInput')
const addRowOpen = ref(false)
watch(addRowOpen, () => {
  emit('editing', Boolean(addRowOpen.value))
})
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
  if (!editable.value || id !== props.page.id || !field) return
  ui.focusTitle = null
  await nextTick()
  field.focus()
}, { immediate: true })
watch(() => ui.openGlyph, (id) => {
  if (!editable.value || id !== props.page.id) return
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
  // Browser Back can skip blur. The child editor unmounts after this check.
  const session = bodySession.value
  if (editable.value && session?.owner.kind === 'page' && session.owner.id === props.page.id) session.flush()
  const typed = titleDraft.value.replace(/\s+/g, ' ').trim()
  if (editable.value && data.pages[props.page.id] && typed && typed !== props.page.title) data.updatePage(props.page.id, { title: typed })
  const p = data.pages[props.page.id]
  if (editable.value && p?.autoGlyph) data.updatePage(p.id, { autoGlyph: false })
  if (editable.value && p && !p.title.trim() && pristine(p)) data.purgePages([p.id])
})

const [DefineEmpty, EmptyRows] = createReusableTemplate()
const emptyText = computed(() => {
  if (hasQuery.value) return 'Ничего не нашлось'
  if (collecting.value) return 'Под этот фильтр пока ничего не подходит.'
  if (hasUserFilters.value) return 'По фильтру ничего не найдено.'
  if (layout.value === 'table') return editable.value && isDesktop.value && openView.value ? '' : 'Записей нет.'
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
const canAdd = computed(() => isDesktop.value && editable.value && !glance.value && !selecting.value && !query.value.trim() && (today.value || (layout.value === 'list' && !collecting.value && openView.value)))

/** The page fixes the destination of «Новая запись». «Сегодня» also supplies the day explicitly. */
const addTarget = computed(() => today.value
  ? data.livePages.find(p => p.kind === 'page' && p.template === 'todo' && !onlyCollects(p) && !share.isReadonly(p.id)) ?? data.inbox
  : props.page)

type AddSeed = { values?: Rec['values'], due?: Due, stockUnits?: Rec['stockUnits'] }

function readHere(to: Page, text: string, skippedProps?: ReadonlySet<Id>, seed?: AddSeed, at = Date.now()) {
  const department = departmentProp(to)
  return readLine(text, '', {
    pages: [to, data.inbox],
    inboxId: data.inbox.id,
    now: at,
    place: { pageId: to.id, by: 'page' },
    today: today.value,
    skippedProps,
    day: seed?.due?.date ?? null,
    department: journal.hasModel() && online.value && data.settings.aiDepartment !== false
      && !(department && seed?.values?.[department.id])
  })
}
const preview = computed<CapturePreview>(() => {
  const to = addTarget.value
  return (text, skippedProps) => readHere(to, text, skippedProps).capture?.chips ?? []
})

function addHere(text: string, skippedProps?: ReadonlySet<Id>, seed?: AddSeed) {
  const to = addTarget.value
  const at = Date.now()
  const { drafts } = readHere(to, text, skippedProps, seed, at)
  let order = data.recordsOf(to.id).reduce((m, r) => Math.max(m, r.order), -1) + 1
  for (const d of drafts) {
    const values = seed?.values ? { ...d.values, ...seed.values } : d.values
    const added = data.addRecord({
      pageId: to.id, text: d.text, due: d.due ?? seed?.due ?? null, values, order: order++, addedAt: at,
      ...(seed?.stockUnits && { stockUnits: seed.stockUnits })
    }, 'inline')
    if ((seed?.values || seed?.due) && (layout.value === 'list' || layout.value === 'board' || layout.value === 'calendar')) {
      const visible = layout.value === 'list'
        ? listGroups(to, [added], view.value, at).some(g => g.records.length)
        : filterRecords([added], view.value, undefined, at, to).length > 0
      if (!visible) notify('Запись добавлена, но скрыта фильтром')
    }
  }
}

/** «Начать с» picked a kind: the «+ Новая запись» line opens with the caret */
function startAdd() {
  void nextTick(() => adder.value?.start())
}

defineExpose({
  openSettings: () => void settingsOverlay.value?.openFromMenu(),
  toggleSearch: () => toggleSearch(),
  startSelect,
  exitSelection,
  toggleSelectAll,
  bulkToggleDone,
  bulkSetDue,
  bulkMove,
  bulkRemove,
  selecting,
  repeatSource,
  canSelect,
  bulk,
  wide,
  heading
})
</script>

<template>
  <DefineTriage>
    <button
      type="button"
      class="hit-44 relative inline-flex h-7.5 shrink-0 cursor-pointer items-center gap-1.5 rounded-chip bg-accent-soft px-2.5 text-13 font-medium text-accent-ink transition-colors hover:bg-accent/15 active:bg-accent/20"
      data-inbox-triage-btn
      @click="emit('triage', openInboxRecords)"
    >
      <UIcon
        :name="journal.hasModel() && online && data.settings.aiRoute !== false ? 'i-lucide-sparkles' : 'i-lucide-folder-input'"
        class="size-3.5 shrink-0"
      />
      <span>Разобрать</span>
    </button>
  </DefineTriage>
  <DefineEmpty>
    <div
      v-if="emptyText"
      class="px-5 py-6 lg:px-0"
    >
      <p class="text-meta text-toned">
        {{ emptyText }}
      </p>
      <button
        v-if="editable && hasUserFilters && !hasQuery"
        type="button"
        class="hit-44 relative -mx-2 mt-1.5 inline-flex h-8 cursor-pointer items-center rounded-chip px-2 text-sm font-medium text-accent-ink transition-colors hover:bg-hover active:bg-pressed"
        @click="clearFilters()"
      >
        Сбросить фильтры
      </button>
    </div>
  </DefineEmpty>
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
      <div
        class="flex items-center gap-2 lg:gap-1.5 lg:pl-1"
        :class="{ 'min-h-11': triageInTitle }"
      >
        <GlyphPicker
          v-if="editable && page.kind === 'page'"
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
          v-if="editable && page.kind === 'page'"
          ref="titleInput"
          :value="page.title"
          label="Название страницы"
          placeholder="Без названия"
          enter-key="next"
          @save="t => data.updatePage(page.id, { title: t })"
          @draft="t => titleDraft = t"
          @enter="titleEnter"
        />
        <h1
          v-else
          class="min-w-0 flex-1 text-title text-highlighted"
          :class="!full ? 'lg:text-xl' : ''"
        >
          {{ page.title || 'Без названия' }}
        </h1>
        <TriageButton v-if="triageInTitle && !searching" />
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
      :editable="editable"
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
          :views="views"
          :current="view"
          :readonly="!editable || today"
          @select="id => viewId = id"
          @settings="settingsOverlay?.openTab(tabs?.currentTab() ?? null)"
          @add="openNewView"
          @remove="removeView"
        />
        <div
          v-else-if="!today && editable"
          class="flex min-w-0 flex-1 items-center gap-1.5"
        >
          <button
            v-if="activeGroupLabel"
            type="button"
            class="inline-flex h-6.5 max-w-32 cursor-pointer items-center truncate rounded-opt bg-card px-2 text-xs text-toned transition-colors hover:bg-hover hover:text-highlighted"
            @click="settingsOverlay?.openDirect($event, 'start', { kind: 'group' })"
          >
            {{ activeGroupLabel }}
          </button>
          <button
            v-if="activeSortLabel"
            type="button"
            class="inline-flex h-6.5 max-w-32 cursor-pointer items-center truncate rounded-opt bg-card px-2 text-xs text-toned transition-colors hover:bg-hover hover:text-highlighted"
            @click="settingsOverlay?.openFilter($event, { kind: 'sort' })"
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
      <TriageButton
        v-if="canTriage && !triageInTitle && !searching"
        class="mr-1"
      />
      <button
        v-if="searching || !undecided"
        type="button"
        class="flex shrink-0 cursor-pointer items-center justify-center rounded-item text-toned transition-colors hover:bg-hover hover:text-highlighted active:bg-pressed"
        :class="toolSize"
        :aria-label="searching ? 'Закрыть поиск' : 'Найти на странице'"
        @click="toggleSearch"
      >
        <UIcon
          :name="searching ? 'i-lucide-x' : 'i-lucide-search'"
          class="size-4.5"
        />
      </button>
      <button
        v-if="!today && editable"
        ref="settingsButton"
        type="button"
        class="flex shrink-0 cursor-pointer items-center justify-center rounded-item transition-colors hover:bg-hover active:bg-pressed"
        :class="[toolSize, hasFilterOrSortActive ? 'text-accent-ink hover:text-accent-ink focus-visible:text-accent-ink' : 'text-toned hover:text-highlighted']"
        :aria-label="filterLabel"
        :aria-expanded="Boolean(settingsOverlay?.filterExpanded)"
        @click="settingsOverlay?.openFilter($event)"
      >
        <UIcon
          name="i-lucide-list-filter"
          class="size-4.5"
        />
      </button>
      <button
        v-if="!today && editable"
        ref="customizeButton"
        type="button"
        class="flex shrink-0 cursor-pointer items-center justify-center rounded-item text-toned transition-colors hover:bg-hover hover:text-highlighted active:bg-pressed"
        :class="toolSize"
        aria-label="Настройки страницы"
        :aria-expanded="Boolean(settingsOverlay?.settingsExpanded)"
        data-page-customize
        @click="settingsOverlay?.openDirect($event, 'end')"
      >
        <UIcon
          name="i-lucide-sliders-horizontal"
          class="size-4.5"
        />
      </button>
      <PageSettingsOverlay
        v-if="!today && editable"
        ref="settingsOverlay"
        :page="page"
        :view="view"
        :multi-view="multiView"
        :filter-label="filterLabel"
        @select-view="id => viewId = id"
        @remove-view="removeView()"
      />
    </div>

    <div
      v-if="bar && !today && editable && (filterChips.length || (multiView && (activeGroupLabel || activeSortLabel)))"
      class="flex flex-wrap items-center gap-1.5 px-4 pt-2.5 lg:px-0"
    >
      <button
        v-if="multiView && activeGroupLabel"
        type="button"
        class="inline-flex h-7.5 max-w-44 cursor-pointer items-center truncate rounded-full bg-card px-3 text-13 text-toned transition-colors hover:bg-hover hover:text-highlighted"
        @click="settingsOverlay?.openDirect($event, 'start', { kind: 'group' })"
      >
        {{ activeGroupLabel }}
      </button>
      <button
        v-if="multiView && activeSortLabel"
        type="button"
        class="inline-flex h-7.5 max-w-44 cursor-pointer items-center truncate rounded-full bg-card px-3 text-13 text-toned transition-colors hover:bg-hover hover:text-highlighted"
        @click="settingsOverlay?.openFilter($event, { kind: 'sort' })"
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
          @click="settingsOverlay?.openFilter($event, chip.field)"
        >
          {{ chip.label }}
        </button>
        <button
          type="button"
          class="flex size-7.5 shrink-0 cursor-pointer items-center justify-center rounded-full transition-colors hover:bg-accent/10"
          :aria-label="`Убрать фильтр ${chip.label}`"
          @click="clearFilters(chip.field)"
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
      <TodayLayout
        v-if="today"
        :full="full"
        :query="query"
      />
      <div
        v-else-if="collecting && layout === 'list'"
        :class="glance ? 'pt-3' : bar ? '' : 'lg:pt-1'"
      >
        <CollectRow
          v-for="r in visibleCollectedRows"
          :key="r.id"
          :rec="r"
          :view="view"
          :readonly="!editable"
          :selectable="editable"
          :selecting="selecting"
          :selected="Boolean(selecting && selectedIds.has(r.id))"
          @open="peek.peek({ kind: 'record', id: r.id })"
          @select="startSelect(r.id)"
          @toggle-select="s => toggleSelect(r.id, s)"
        />
        <button
          v-if="hiddenCollected > 0"
          type="button"
          class="hit-44 relative mx-2 mt-1 flex h-10 cursor-pointer items-center rounded-item px-3 text-sm text-accent-ink hover:bg-hover active:bg-pressed lg:mx-0 lg:h-9 lg:px-2.5"
          @click="collectedLimit += COLLECT_STEP * 2"
        >
          Показать ещё {{ hiddenCollected }}
        </button>
        <EmptyRows v-if="!collectedRows.length" />
      </div>
      <template v-else-if="layout === 'list'">
        <ListLayout
          :page="page"
          :view="view"
          :records="shown"
          :done-records="inlineDoneRecords"
          :repeat-source="repeatSource"
          :done-view="doneView"
          :done-label="inlineDoneLabel"
          :can-add="editable && !collecting && openView && !hasQuery"
          :preview="preview"
          :matches="treeMatches"
          :since="openedAt"
          :readonly="!editable"
          :seen="full ? seen : undefined"
          :selecting="selecting"
          :selected-ids="selectedIds"
          :class="glance ? 'pt-3' : bar ? '' : 'lg:pt-1'"
          @open="openRecord"
          @add="addHere"
          @editing="v => addRowOpen = v"
          @start-select="startSelect"
          @toggle-select="toggleSelect"
          @visible-ids="ids => layoutVisibleIds = ids"
        >
          <template #empty>
            <EmptyRows />
          </template>
          <template #after-active>
            <AddRow
              v-if="canAdd"
              ref="adder"
              label="Новая запись"
              :preview="preview"
              :repeat-source="repeatSource"
              :class="hasOwn ? '' : 'pt-1.5'"
              @add="addHere"
              @open="v => addRowOpen = v"
            />
          </template>
        </ListLayout>
      </template>
      <BoardLayout
        v-else-if="layout === 'board'"
        :matches="hasQuery ? matchesOwnerQuery : undefined"
        :page="page"
        :view="view"
        :records="collecting ? collectedAll : records"
        :readonly="!editable"
        :can-add="editable && !collecting && openView && !hasQuery"
        :preview="preview"
        :selecting="selecting"
        :selected-ids="selectedIds"
        @open="openRecord"
        @add="addHere"
        @start-select="startSelect"
        @toggle-select="toggleSelect"
        @visible-ids="ids => layoutVisibleIds = ids"
      >
        <EmptyRows />
      </BoardLayout>
      <TableLayout
        v-else-if="layout === 'table'"
        :matches="treeMatches"
        :since="openedAt"
        :page="page"
        :view="view"
        :records="collecting ? collectedRows : shown"
        :readonly="!editable"
        :can-add="editable && isDesktop && !collecting && openView && !hasQuery"
        :preview="preview"
        :selecting="selecting"
        :selected-ids="selectedIds"
        @open="openRecord"
        @add="addHere"
        @toggle-select="toggleSelect"
        @toggle-all="toggleSelectAll"
        @visible-ids="ids => layoutVisibleIds = ids"
      >
        <EmptyRows />
      </TableLayout>
      <CalendarLayout
        v-else-if="layout === 'calendar'"
        :searching="hasQuery"
        :page="page"
        :view="view"
        :records="collecting ? collectedRows : shown"
        :readonly="!editable"
        :can-add="editable && !collecting && openView && !hasQuery"
        :preview="preview"
        @open="openRecord"
        @add="addHere"
      >
        <EmptyRows />
      </CalendarLayout>
      <AddRow
        v-if="canAdd && (today || collecting || layout !== 'list')"
        ref="adder"
        label="Новая запись"
        :preview="preview"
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
          class="-mx-2 mt-0.5 lg:-ml-2.5"
        />
      </section>
    </div>
  </div>
</template>
