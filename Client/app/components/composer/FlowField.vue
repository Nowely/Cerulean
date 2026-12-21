<script setup lang="ts">
// The context-anchored layered composer: sits cleanly at the bottom of Главная (phone & desktop) and mobile pages.
// Above the card sits the active context selector («[icon] Покупки ⌄» or «✨ Авто ⌄»); tapping it switches context or
// creates a page, and tapping «+» on any page row on Главная immediately targets that page here. On a computer the
// left column starts each thought in Входящие, independent of the page on the right.
// Inside the crisp elevated card: title input (inline date highlights, «@» mentions), progressive-disclosure «+» menu
// (note line, quick due dates, mentions, templates), mic on phone when empty, and the accent circular send button.
// Beneath the white card, the soft outer tray adaptively shows active sub-context (shopping department,
// template, calendar/collecting day) with zero empty chrome at rest. No screen-dimming wash blocks the list above.
import { computed, inject, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, useTemplateRef, watch, watchEffect } from 'vue'
import { useRoute } from '#imports'
import { useOnline } from '@vueuse/core'
import type { Due, Id } from '~/domain/types'
import { useDataStore } from '~/stores/data'
import { useJournalStore, type BoardOption, type Filed } from '~/stores/journal'
import { useUiStore } from '~/stores/ui'
import { UNDO_MS, useNotify } from '~/composables/useNotify'
import { applyUpdate, bannerHidden, keepDraft, takeDraft, updateStale, useUpdateHold, type UpdateDraft } from '~/composables/useAppUpdate'
import { useNow } from '~/composables/useNow'
import { useSpeech } from '~/composables/useSpeech'
import { useScreen } from '~/composables/useScreen'
import { useCreatePage } from '~/composables/useCreatePage'
import { usePlaces } from '~/composables/usePlaces'
import { useRepeatSuggestions } from '~/composables/useRepeatSuggestions'
import { useBackLayer } from '~/composables/useBackLayer'
import { useRecordFrom } from '~/composables/useRightPage'
import { askModel, ModelError, type ModelResult } from '~/domain/model'
import { modelDateSpans, modelDue, readLine, readModel, type LineContext, type LineDraft } from '~/domain/auto'
import { dayAim, dayKey, dueChoices, formatDue, formatRepeat } from '~/domain/dates'
import { into } from '~/domain/text'
import { pageColor } from '~/domain/look'
import { departmentProp } from '~/domain/departmentMemory'
import { optionOf } from '~/domain/props'
import { DOCK_LINE } from '~/composables/useDockEdge'
import { useCollecting } from '~/composables/useCollecting'
import { useCalendarDay } from '~/composables/useCalendarDay'
import { useBoardStage } from '~/composables/useBoardStage'
import { collects, firstDay, onlyCollects } from '~/domain/collect'
import { collectingDestination, isChoosable } from '~/domain/picker'
import { visiblePageViews } from '~/domain/migrate'
import { boardProp } from '~/domain/views'
import { extractCapture } from '~/domain/capture'
import type { RepeatSource } from '~/domain/repeat'
import ComposerField from './ComposerField.vue'
import ComposerTray from './ComposerTray.vue'
import MentionRow from './MentionRow.vue'
import PlaceChip from './PlaceChip.vue'
import PlacesPopover from './PlacesPopover.vue'
import RepeatSuggestions from '~/components/common/RepeatSuggestions.vue'
import AdaptiveOverlay from '~/components/overlay/AdaptiveOverlay.vue'
import DatePicker from '~/components/record/DatePicker.vue'
import UpdateBanner from '~/components/shell/UpdateBanner.vue'

const props = withDefaults(defineProps<{
  /** home: Главная · page: a page's own field · today: Сегодня (Задачи, due today) */
  mode: 'home' | 'page' | 'today'
  pageId?: Id
  switchingPage?: boolean
  repeatSource?: RepeatSource
}>(), { pageId: undefined })

const route = useRoute()
const data = useDataStore()
const journal = useJournalStore()
const ui = useUiStore()
const notify = useNotify()
const now = useNow()
const online = useOnline()
const recordFrom = useRecordFrom()
const { list: listPage } = useCreatePage()
const { isDesktop } = useScreen()

const shell = useTemplateRef<HTMLElement>('shell')
const addMenuBox = useTemplateRef<HTMLElement>('addMenuBox')
const field = useTemplateRef<InstanceType<typeof ComposerField>>('field')
const noteEl = useTemplateRef<HTMLTextAreaElement>('noteEl')

// ---------- what is typed ----------

const open = ref(false)
const title = ref('')
/** What the title's «@» chips point at */
const links = ref<Id[]>([])
const note = ref('')
/** Progressive disclosure: note field stays hidden until requested via «+» or filled by AI/undo */
const noteOpen = ref(false)
/** The note line was filled by the model's reading, not typed: a new reading may replace it */
const noteBy = ref<'model' | null>(null)
/** A due date chosen explicitly from the «+» menu */
const manualDue = ref<Due | null>(null)
/** A dismissed model deadline belongs to the title it was read from. */
const noModelDue = ref<string | null>(null)
const desktopHome = computed(() => isDesktop.value && props.mode === 'home')
/** Phone Home remembers the destination. On desktop both a manual choice and Авто last one send. */
const picked = ref<Id | null>(props.mode === 'home' && !desktopHome.value ? ui.homePlace : null)
const auto = ref(false)
watch(picked, (id) => {
  if (props.mode === 'home' && !desktopHome.value) ui.homePlace = id
})

const todo = computed(() => data.livePages.find(p => p.kind === 'page' && p.template === 'todo' && !onlyCollects(p)))
// The right pane only determines whether a send needs a notice.
const rightPage = computed(() => {
  if (!desktopHome.value) return null
  const m = /^\/(p|r)\/([^/]+)/.exec(route.path)
  if (!m) return null
  if (m[1] === 'p') {
    const p = data.pages[m[2]!]
    return p && !p.deletedAt ? p : null
  }
  const rec = data.records[m[2]!]
  const top = rec?.parentId ? data.records[rec.parentId] : rec
  const p = recordFrom(top)
  return p && !p.deletedAt ? p : null
})

// ---------- a new version (update-banner.md, U1) ----------

/** Over the resting field, where a notice shows, and gone while a notice holds the slot */
const banner = computed(() => updateStale.value && !bannerHidden.value && !open.value && !ui.notice && !data.unsaved)
const draftAt = () => props.mode === 'home' ? 'home' : `${props.mode}:${props.pageId ?? ''}`
/** Places picked on rows of the list, by the row's title */
const rows = ref<Record<string, Id>>({})
/** The places popover: over the chip, or over multi-record row `i`'s chip */
const pop = ref<'main' | number | null>(null)
/** Progressive-disclosure «+» popover inside the card */
const addMenu = ref(false)
/** Unified DatePicker overlay for custom date, exact time, and repeat rule */
const duePickerOpen = ref(false)
const duePickerUsed = ref(false)
/** «Ещё…» LinkPicker opened from MentionRow keeps the composer active while editor blurs */
const mentionMoreOpen = ref(false)
const mentionMoreMounted = ref(false)
watch(mentionMoreOpen, (v) => {
  if (v) mentionMoreMounted.value = true
})
watch(open, (v) => {
  if (!v) mentionMoreMounted.value = false
})
function onMentionMoreClosed() {
  mentionMoreMounted.value = false
  if (open.value) focusTitle()
}
/** Target-page property IDs whose offline capture chip the user explicitly dismissed with × */
const skippedProps = ref<Set<Id>>(new Set())
useBackLayer(() => !isDesktop.value && addMenu.value, () => {
  addMenu.value = false
}, 1)
// Only mobile pushes a history layer for field focus; desktop uses Escape directly without mutating browser history
useBackLayer(() => !isDesktop.value && open.value, close, 0, () => !!props.switchingPage)

watch(title, (t) => {
  if (!t.trim() && skippedProps.value.size) skippedProps.value = new Set()
  if (noteBy.value === 'model') {
    note.value = ''
    noteOpen.value = false
  }
  noteBy.value = null
}, { flush: 'sync' })

// ---------- where it goes ----------

const page = computed(() => props.pageId ? data.pages[props.pageId] : undefined)
const pickedLive = computed(() => picked.value && isChoosable(data.pages[picked.value]) ? picked.value : null)
/** The view this page shows while it collects from other pages (v24): Авто chooses, unless it collects from one page */
const collecting = useCollecting()
const collectView = computed(() => {
  const c = collecting.value
  if (!c || props.mode !== 'page' || pickedLive.value || c.pageId !== props.pageId) return null
  const v = data.pages[c.pageId]?.views.find(x => x.id === c.viewId)
  return v && collects(v) ? v : null
})
/** The page's calendar has a day selected: a record with no date of its own gets it (v22, G6) */
const calendar = useCalendarDay()
const boardStageAim = useBoardStage()
const activeBoardStage = computed(() => {
  if (desktopHome.value || props.mode !== 'page' || pickedLive.value) return null
  const b = boardStageAim.value
  return b && b.pageId === props.pageId ? b : null
})
const day = computed(() => {
  const c = calendar.value
  if (c && props.mode === 'page' && c.pageId === props.pageId && !pickedLive.value) return c.date
  if (activeBoardStage.value?.dueDate) return activeBoardStage.value.dueDate
  if (collectView.value) return firstDay(collectView.value, now.value)
  return null
})
/** The place the screen gives: the page itself, Задачи on Сегодня, single collected page, or the desktop Inbox default */
const home = computed<{ pageId: Id, by: 'page' } | null>(() => {
  if (desktopHome.value && !(auto.value && modelOn.value)) return { pageId: data.inbox.id, by: 'page' }
  const v = collectView.value
  if (v) {
    const pageId = collectingDestination(v, data.pages)
    return pageId ? { pageId, by: 'page' } : null
  }
  if (props.mode === 'page' && page.value && isChoosable(page.value)) return { pageId: page.value.id, by: 'page' }
  if (props.mode === 'today' && todo.value) return { pageId: todo.value.id, by: 'page' }
  return null
})
const place = computed<LineContext['place']>(() => pickedLive.value ? { pageId: pickedLive.value, by: 'user' } : home.value)

/** The places on offer: Входящие, then the pages as Главная lists them */
const places = usePlaces()

/** Selected record template from the composer's «+» menu */
const byTemplate = ref<Id | null>(null)

const modelOn = computed(() => journal.hasModel() && online.value)
const ctx = computed<LineContext>(() => ({
  pages: journal.targets(),
  inboxId: data.inbox.id,
  now: now.value,
  place: place.value,
  rows: rows.value,
  noModelDue: manualDue.value ? title.value : noModelDue.value,
  today: props.mode === 'today',
  skippedProps: skippedProps.value,
  day: manualDue.value ? null : day.value,
  route: modelOn.value && data.settings.aiRoute !== false && !(desktopHome.value && place.value),
  split: modelOn.value && data.settings.aiSplit !== false,
  department: modelOn.value && data.settings.aiDepartment !== false
}))

const local = computed(() => readLine(title.value, note.value, ctx.value))

// ---------- the model reads after a pause in typing ----------

const reading = shallowRef<{ stamp: string, result: ModelResult } | null>(null)
let timer: ReturnType<typeof setTimeout> | undefined
let reader: AbortController | null = null
/** What the person typed since the last reading: that reading is old, its list dims and its chips wait */
const fresh = computed(() => !!reading.value && reading.value.stamp === title.value)
const modelDrafts = computed(() => {
  if (!reading.value || !modelOn.value) return []
  const { result, stamp } = reading.value
  return readModel(result, stamp, noteBy.value === 'model' ? '' : note.value, ctx.value)
})
/** Only a fresh, single model result can annotate the title. A view day has no words. */
const schedule = computed(() => {
  if (!fresh.value || ctx.value.noModelDue === title.value || modelDrafts.value.length !== 1) return null
  const items = reading.value!.result.items
  if (items.length !== 1) return null
  const item = items[0]!
  const due = modelDue(title.value, item, ctx.value.now)
  return due ? { due, spans: modelDateSpans(title.value, item) } : null
})

watch(title, (t) => {
  clearTimeout(timer)
  if (!modelOn.value || !t.trim()) {
    reader?.abort()
    if (!t.trim()) reading.value = null
    return
  }
  timer = setTimeout(() => void read(t), 650)
})
watch([modelOn, () => data.settings.aiRoute, () => data.settings.aiSplit, () => data.settings.aiDepartment], () => {
  clearTimeout(timer)
  reader?.abort()
  reading.value = null
  if (modelOn.value && title.value.trim()) timer = setTimeout(() => void read(title.value), 650)
})
async function read(t: string) {
  reader?.abort()
  const mine = new AbortController()
  reader = mine
  try {
    const result = await askModel(data.settings, t, journal.targets(), Date.now(), mine.signal, place.value?.pageId ?? null)
    if (mine.signal.aborted || title.value !== t) return
    if (data.settings.keyState !== 'ok') data.setSettings({ keyState: 'ok' })
    reading.value = { stamp: t, result }
    fillFromReading()
  } catch (e) {
    const reason = e instanceof ModelError ? e.reason : 'other'
    if (reason === 'key' || reason === 'model') data.setSettings({ keyState: 'bad' })
  } finally {
    if (reader === mine) reader = null
  }
}
/** One record: the model fills the note line when it is empty or was its own; it never replaces what was typed */
function fillFromReading() {
  const d = modelDrafts.value
  if (d.length !== 1) return
  if (!note.value.trim() || noteBy.value === 'model') {
    note.value = d[0]!.note
    noteBy.value = d[0]!.note ? 'model' : null
    if (d[0]!.note) noteOpen.value = true
  }
}
onBeforeUnmount(() => {
  clearTimeout(timer)
  reader?.abort()
})

// ---------- what the field shows ----------

const list = computed(() => modelDrafts.value.length > 1
  ? { drafts: modelDrafts.value, stale: !fresh.value }
  : null)
const single = computed(() => fresh.value && modelDrafts.value.length === 1
  ? modelDrafts.value[0]
  : local.value.drafts[0])
const chipPage = computed(() => place.value?.pageId ?? single.value?.pageId ?? data.inbox.id)
const chipPageObj = computed(() => data.pages[chipPage.value])
watch(chipPage, () => {
  if (skippedProps.value.size) skippedProps.value = new Set()
}, { flush: 'sync' })
const chipAuto = computed(() => !place.value && chipPage.value !== data.inbox.id)
const chipSparkles = computed(() => props.mode === 'home' && modelOn.value && !place.value && chipPage.value === data.inbox.id && !template.value)
/** With a model, Главная's list starts with «Авто»; it carries the tick while the model chooses */
const autoRow = computed(() => props.mode === 'home' && modelOn.value && pop.value === 'main' ? { on: !place.value } : null)
const targetTemplates = computed(() => chipPageObj.value?.templates ?? [])
const template = computed(() => targetTemplates.value.find(t => t.id === byTemplate.value) ?? null)
const chipName = computed(() => chipSparkles.value ? 'Авто' : chipPageObj.value?.title || 'Без названия')

const due = computed(() => manualDue.value ?? schedule.value?.due ?? null)
const dueText = computed(() => {
  if (!due.value) return props.mode === 'today' ? 'сегодня' : ''
  const base = formatDue(due.value, now.value)
  return due.value.repeat ? `${base} · ${formatRepeat(due.value.repeat)}` : base
})
const marks = computed(() => schedule.value?.spans ?? [])
const clearLabel = computed(() => {
  if (!due.value) return ''
  if (marks.value.length) return 'Оставить текстом'
  return props.mode === 'today' ? 'Вернуть на сегодня' : 'Без срока'
})
const quickDues = computed(() => dueChoices(now.value))

/** An automatic destination can have a different URL field from the initial page. */
const captured = computed(() => {
  if (list.value || !hasWords.value) return []
  if (chipPage.value === local.value.drafts[0]?.pageId) return local.value.capture?.chips ?? []
  return extractCapture(title.value, chipPageObj.value, { skip: skippedProps.value }).chips
})

/** Detected shopping department for the adaptive interior footer */
const detectedDept = computed(() => {
  if (list.value || !hasWords.value) return null
  const target = chipPageObj.value
  const d = single.value
  if (!target || !d) return null
  const prop = departmentProp(target)
  if (!prop) return null
  if (activeBoardStage.value?.pageId === target.id && activeBoardStage.value.propId === prop.id && activeBoardStage.value.optionId) return null
  return optionOf(prop, d.values[prop.id])?.name ?? null
})
/** Active mobile Board select column when writing on that board */
const boardStageLabel = computed(() => {
  if (list.value) return null
  const b = activeBoardStage.value
  if (!b?.propId || !b.optionId || !b.label) return null
  return chipPage.value === b.pageId ? b.label : null
})
/** Calendar or collecting-view day when no explicit due date is set */
const screenDay = computed(() => {
  if (due.value || list.value || props.mode === 'today') return null
  return day.value ? dayAim(day.value, now.value) : null
})
/** Composer input is actively focused or interacting with its menus/dictation. */
const inputActive = computed(() => open.value || pop.value !== null || addMenu.value || duePickerOpen.value || mentionMoreOpen.value || speech.listening.value)
/** Stacked multi-row form layout while active, showing a split list, or holding an unsent note */
const expanded = computed(() => inputActive.value || !!list.value || !!(noteOpen.value || note.value.trim()))
/** Adaptive interior metadata footer: appears only during active input when useful context is present */
const showAiHint = computed(() => modelOn.value && chipAuto.value && hasWords.value && !due.value && !detectedDept.value && !captured.value.length && !template.value)
const showTray = computed(() => inputActive.value && !list.value && !!(detectedDept.value || boardStageLabel.value || captured.value.length || template.value || screenDay.value || showAiHint.value))

const anyRecord = computed(() => data.liveRecords.some(r => !r.seed))
const hasWords = computed(() => !!title.value.trim())
const hasDraft = computed(() => hasWords.value || !!note.value.trim())
const showPlace = computed(() => !list.value && (inputActive.value || (desktopHome.value && pickedLive.value && hasDraft.value)))
const placeholder = computed(() => {
  if (props.mode === 'today' && !manualDue.value) return 'Записать на сегодня…'
  if (props.mode === 'home' && chipPage.value === data.inbox.id) {
    if (desktopHome.value && place.value) return 'Записать во Входящие…'
    if (!isDesktop.value && !anyRecord.value) return modelOn.value ? 'Купить хлеб и позвонить маме завтра' : 'Записать во Входящие…'
  }
  return isDesktop.value ? 'Записать…' : 'Новая запись…'
})

// ---------- open, close, target ----------

function openField(opts: { places?: boolean } = {}) {
  open.value = true
  addMenu.value = false
  if (opts.places) pop.value = 'main'
  focusTitle()
}
function tapResting(e: MouseEvent) {
  if (inputActive.value) return
  if ((e.target as Element | null)?.closest('button')) return
  openField()
}
function focusTitle() {
  field.value?.focus()
  void nextTick(() => field.value?.focus())
}
function close() {
  speech.stop()
  open.value = false
  pop.value = null
  addMenu.value = false
  duePickerOpen.value = false
  mentionMoreOpen.value = false
  field.value?.blur()
  noteEl.value?.blur()
}
function closePop() {
  pop.value = null
  void nextTick(() => {
    if (!shell.value?.contains(document.activeElement) && !addMenu.value && !duePickerOpen.value && !mentionMoreOpen.value) open.value = false
  })
}
function target(id: Id | null) {
  auto.value = false
  byTemplate.value = null
  pop.value = null
  addMenu.value = false
  duePickerOpen.value = false
  picked.value = id
  openField()
}
function focusOut(e: FocusEvent) {
  const to = e.relatedTarget as Node | null
  if (to && shell.value?.contains(to)) return
  if (pop.value !== null || addMenu.value || duePickerOpen.value || mentionMoreOpen.value) return
  open.value = false
}
function outsideAddMenu(e: PointerEvent) {
  if (!addMenu.value) return
  const t = e.target as Element | null
  if (addMenuBox.value?.contains(t) || t?.closest('[data-composer-add]')) return
  addMenu.value = false
  void nextTick(() => {
    if (!shell.value?.contains(document.activeElement) && pop.value === null && !duePickerOpen.value && !mentionMoreOpen.value) open.value = false
  })
}
function addMenuKey(e: KeyboardEvent) {
  if (!addMenu.value || e.key !== 'Escape') return
  e.stopPropagation()
  e.preventDefault()
  addMenu.value = false
  focusTitle()
}
onMounted(() => {
  document.addEventListener('pointerdown', outsideAddMenu, true)
  document.addEventListener('keydown', addMenuKey, true)
})
onBeforeUnmount(() => {
  document.removeEventListener('pointerdown', outsideAddMenu, true)
  document.removeEventListener('keydown', addMenuKey, true)
})

defineExpose({
  close,
  focus: () => openField(),
  target,
  isOpen: open,
  activePageId: computed(() => chipSparkles.value ? null : chipPage.value)
})

// The note line grows to five lines, then scrolls
function grow() {
  const el = noteEl.value
  if (!el) return
  el.style.height = 'auto'
  el.style.height = `${Math.min(el.scrollHeight, 110)}px`
}
watch(note, () => nextTick(grow))

// ---------- the chips & progressive-disclosure «+» menu ----------

function togglePlaces(at: 'main' | number) {
  if (list.value?.stale && at !== 'main') return
  addMenu.value = false
  pop.value = pop.value === at ? null : at
}
function toggleAddMenu() {
  pop.value = null
  addMenu.value = !addMenu.value
}
function pick(id: Id) {
  const at = pop.value
  pop.value = null
  if (typeof at === 'number') {
    const d = list.value?.drafts[at]
    if (d) rows.value = { ...rows.value, [d.text]: id }
  } else {
    auto.value = false
    byTemplate.value = null
    picked.value = home.value?.pageId === id ? null : id
  }
  focusTitle()
}
/** «Авто» hands the choice back to the model */
function pickAuto() {
  pop.value = null
  auto.value = true
  byTemplate.value = null
  picked.value = null
  focusTitle()
}
/** «Новая страница» in the list: a plain list under «Мои страницы» (or the page of that name), picked for the record */
function pickNew(name: string) {
  pick(listPage(name).id)
}
const popCurrent = computed(() => autoRow.value?.on ? null : typeof pop.value === 'number' ? list.value?.drafts[pop.value]?.pageId ?? chipPage.value : chipPage.value)
/** Clearing a manual or suggested date keeps these words, including across a pending reply. */
function dropDate() {
  noModelDue.value = title.value
  manualDue.value = null
  focusTitle()
}
async function toggleNoteField() {
  addMenu.value = false
  if (noteOpen.value && !note.value.trim()) {
    noteOpen.value = false
    focusTitle()
    return
  }
  noteOpen.value = true
  await nextTick()
  noteEl.value?.focus()
}
function dismissNote() {
  note.value = ''
  noteOpen.value = false
  noteBy.value = null
  focusTitle()
}
function pickQuickDue(dateKey: string) {
  addMenu.value = false
  if (manualDue.value?.date === dateKey && !manualDue.value.time && !manualDue.value.repeat) return dropDate()
  onDuePicked({ date: dateKey })
  focusTitle()
}
function onFieldClick(event: MouseEvent) {
  if ((event.target as Element).closest('.date-mark') && window.getSelection()?.isCollapsed) openDuePicker()
}
function openDuePicker() {
  addMenu.value = false
  pop.value = null
  duePickerUsed.value = true
  duePickerOpen.value = true
}
function onDuePicked(next: Due | null) {
  if (!next) {
    dropDate()
    return
  }
  manualDue.value = next
}
function dropCaptured(propId: Id) {
  const next = new Set(skippedProps.value)
  next.add(propId)
  skippedProps.value = next
  focusTitle()
}
function insertMention() {
  addMenu.value = false
  const t = title.value
  title.value = !t || /\s$/.test(t) ? `${t}@` : `${t} @`
  focusTitle()
}
function pickTemplate(id: Id) {
  addMenu.value = false
  byTemplate.value = byTemplate.value === id ? null : id
  focusTitle()
}

// ---------- dictation: the words go into the title line and are read like typed ones ----------

const speech = useSpeech((t) => {
  title.value = t
})
function dictate() {
  if (!online.value) {
    notify('Диктовка без сети не работает')
    return
  }
  if (speech.listening.value) return speech.stop()
  if (!open.value) openField()
  speech.start(title.value.trim())
}
watch(speech.error, (e) => {
  if (e) notify(e)
})

// ---------- «@» and completed records ----------

const mention = computed(() => field.value?.mention ?? null)
useBackLayer(() => !isDesktop.value && speech.listening.value, () => speech.stop(), 1)
useBackLayer(() => !isDesktop.value && open.value && !!mention.value && !mentionMoreOpen.value, () => field.value?.exitMention(), 1)
const { suggestions, repeat, dismiss, composing } = useRepeatSuggestions(() => {
  const source = props.repeatSource
  if (!source || !open.value || source.page.id !== place.value?.pageId) return
  if (pop.value !== null || addMenu.value || duePickerOpen.value || mentionMoreOpen.value || speech.listening.value) return
  if (mention.value || links.value.length || noteOpen.value || note.value || due.value || byTemplate.value) return
  if (list.value || captured.value.length || skippedProps.value.size) return
  return source
}, title, focusTitle)
useBackLayer(() => !isDesktop.value && !!suggestions.value, dismiss, 1)
const dockLine = inject(DOCK_LINE, null)
watchEffect(() => {
  if (dockLine) dockLine.value = !!mention.value || mentionMoreOpen.value || mentionMoreMounted.value
})
let alive = true
const activeWriteStops = new Set<() => void>()
onBeforeUnmount(() => {
  alive = false
  activeWriteStops.forEach(stop => stop())
  activeWriteStops.clear()
  if (dockLine) dockLine.value = false
})

// ---------- send ----------

/** The record shows visibly where it was written: on this page, on Сегодня when due today, or on desktop's open right page */
function here(d: LineDraft): boolean {
  if (props.mode === 'page') return !collectView.value && d.pageId === props.pageId
  if (props.mode === 'today') return !!d.due && d.due.date <= dayKey(Date.now())
  if (desktopHome.value && rightPage.value && collecting.value?.pageId !== rightPage.value.id) {
    if (rightPage.value.kind === 'today') return !!d.due && d.due.date <= dayKey(Date.now())
    return d.pageId === rightPage.value.id && !onlyCollects(rightPage.value)
  }
  return false
}

/** «A, B и C» */
function namesOf(ids: Id[]): string {
  const names = ids.map(id => data.pages[id]?.title || 'Без названия')
  return names.length > 1 ? `${names.slice(0, -1).join(', ')} и ${names[names.length - 1]}` : names[0] ?? ''
}

/** The notice of the latest send, so leaving the screen takes it, and a late reading of the same send can follow it */
let sendNotice: { id: number, entryId: Id } | null = null
const NOTICE_MS = 6000

function snapshot(): UpdateDraft {
  return {
    where: draftAt(),
    title: title.value,
    links: links.value,
    note: note.value,
    noteOpen: noteOpen.value,
    noteBy: noteBy.value,
    manualDue: manualDue.value,
    noModelDue: noModelDue.value,
    picked: picked.value,
    auto: auto.value,
    byTemplate: byTemplate.value,
    rows: rows.value,
    skippedProps: [...skippedProps.value]
  }
}

function restore(draft: UpdateDraft) {
  title.value = draft.title
  links.value = draft.links
  note.value = draft.note
  noteOpen.value = draft.noteOpen || !!draft.note
  noteBy.value = draft.noteBy ?? null
  manualDue.value = draft.manualDue ?? null
  noModelDue.value = draft.noModelDue ?? null
  picked.value = draft.picked && isChoosable(data.pages[draft.picked]) ? draft.picked : null
  auto.value = !!draft.auto
  byTemplate.value = draft.byTemplate ?? null
  rows.value = draft.rows ?? {}
  skippedProps.value = new Set(draft.skippedProps)
}

/** A reload reopens the first visible view. The snapshot only carries explicit choices. */
function canRestoreContext() {
  const p = page.value
  if (props.mode !== 'page' || !p) return true
  const first = visiblePageViews(p, p.views)[0]
  if (!pickedLive.value) {
    const collector = collects(first) ? first : null
    if (collector?.id !== collectView.value?.id) return false
    if (!manualDue.value) {
      const initialDay = first?.layout === 'calendar' ? dayKey(now.value) : collector ? firstDay(collector, now.value) : null
      if (initialDay !== day.value) return false
    }
  }

  // Only records filed on this page inherit its column. A board reopens on the first column with cards.
  if (place.value && place.value.pageId !== p.id && !Object.values(rows.value).includes(p.id)) return true
  const stage = useBoardStage().value
  if (stage?.pageId === p.id && (stage.optionId || (stage.dueDate && !manualDue.value))) return false
  if (first?.layout !== 'board') return true
  return first.groupBy === 'due' ? !!manualDue.value : !boardProp(p, first.groupBy)
}

const kept = takeDraft(draftAt())
if (kept) restore(kept)
useUpdateHold(() => hasDraft.value, probe => canRestoreContext() && keepDraft(snapshot(), probe))

/** After a send: Главная's cards light up, and the notice names where the records went that do not show here */
function landed(f: Filed, drafts: LineDraft[], typed: UpdateDraft | null, late = false) {
  const away = drafts.filter(d => !here(d))
  if (props.mode === 'home') {
    const at = Date.now()
    ui.freshPages = { ...ui.freshPages, ...Object.fromEntries([...new Set(away.map(d => d.pageId))].map(id => [id, at])) }
  }
  if (late && (!sendNotice || sendNotice.entryId !== f.entryId || ui.notice?.id !== sendNotice.id)) return
  if (!away.length) {
    if (late && sendNotice && ui.notice?.id === sendNotice.id) ui.notice = null
    return
  }
  const id = notify(`Добавлено ${into(namesOf([...new Set(away.map(d => d.pageId))]))}`, { label: 'Отменить', run: () => undoSend(f, typed) }, NOTICE_MS)
  sendNotice = { id, entryId: f.entryId }
}

function undoSend(f: Filed, typed: UpdateDraft | null) {
  journal.undo(f.entryId)
  const tints = { ...ui.freshPages }
  for (const id of f.pages) delete tints[id]
  ui.freshPages = tints
  if (!typed || title.value || note.value) return // Search and newer drafts never give up the field.
  restore(typed)
  open.value = true
  focusTitle()
}
// Writing the next record puts the last send's notice away: its «Отменить» would give the words back over new ones
watch(title, (t) => {
  if (t.trim() && sendNotice && ui.notice?.id === sendNotice.id) ui.notice = null
})
onBeforeUnmount(() => {
  if (sendNotice && ui.notice?.id === sendNotice.id) ui.notice = null
})

/** Send what is typed; `stay` keeps the field focused and empty for the next record */
function send(stay = true) {
  const t = title.value.trim()
  if (!t) return
  speech.stop(true)
  pop.value = null
  addMenu.value = false
  duePickerOpen.value = false
  const ready = fresh.value && modelDrafts.value.length > 0
  let drafts = ready ? modelDrafts.value : local.value.drafts
  if (drafts.length === 1) {
    const draft = drafts[0]!
    const keepTitle = ready && noteBy.value !== 'model' && draft.note
    drafts = [{
      ...draft,
      text: keepTitle ? local.value.drafts[0]?.text ?? t : draft.text,
      note: note.value.trim(),
      due: manualDue.value ?? draft.due
    }]
  }
  const boardStage = desktopHome.value ? null : useBoardStage().value
  const column = boardStage?.propId && boardStage.optionId
    ? { pageId: boardStage.pageId, propId: boardStage.propId, optionId: boardStage.optionId }
    : undefined
  if (boardStage?.dueDate) {
    drafts = drafts.map(d => d.pageId === boardStage.pageId && !d.due
      ? { ...d, due: { date: boardStage.dueDate! } }
      : d)
  }
  if (!drafts.length) return
  const tpl = template.value
  const typedNote = note.value.trim()
  const lineCtx = ctx.value
  const typed = snapshot()
  const filed = file(t, drafts, typed, tpl?.id, column)
  const hasBoardStage = (column || boardStage?.dueDate) && drafts.some(d => d.pageId === boardStage?.pageId)
  if (modelOn.value && !ready && !tpl && !manualDue.value && !hasBoardStage && noModelDue.value !== title.value) {
    const keepTitle = (d: LineDraft): LineDraft => typedNote ? { ...d, text: drafts[0]!.text, note: typedNote } : d
    void journal.lateRead(filed, t, typedNote, lineCtx, { here, keepTitle }, (again) => {
      const read = again.ids.map(id => data.records[id]).filter(r => !!r).map(r => ({ pageId: r!.pageId, due: r!.due } as LineDraft))
      landed(again, read, typed, true)
    })
  }
  reset()
  if (!stay) return
  focusTitle()
}

// «Записать «гараж»» in Поиск: writes a standalone record to Авто / Входящие without touching any unsent draft or desktop page/collecting context
function sendOutbox(raw: string) {
  const t = raw.trim()
  if (!t) return
  const outboxCtx: LineContext = {
    pages: journal.targets(),
    inboxId: data.inbox.id,
    now: now.value,
    place: null,
    rows: {},
    today: false,
    day: null,
    route: modelOn.value && data.settings.aiRoute !== false,
    split: modelOn.value && data.settings.aiSplit !== false,
    department: modelOn.value && data.settings.aiDepartment !== false
  }
  const drafts = readLine(t, '', outboxCtx).drafts
  if (!drafts.length) return
  const filed = file(t, drafts, null)
  if (modelOn.value) {
    void journal.lateRead(filed, t, '', outboxCtx, { here, keepTitle: d => d }, (again) => {
      const read = again.ids.map(id => data.records[id]).filter(r => !!r).map(r => ({ pageId: r!.pageId, due: r!.due } as LineDraft))
      landed(again, read, null, true)
    })
  }
}

watch(() => ui.outbox, (t) => {
  if (!t || props.mode !== 'home') return
  ui.outbox = null
  sendOutbox(t)
}, { immediate: true })

function reset() {
  title.value = ''
  links.value = []
  note.value = ''
  noteOpen.value = false
  noteBy.value = null
  manualDue.value = null
  noModelDue.value = null
  rows.value = {}
  if (props.mode !== 'home' || desktopHome.value) picked.value = null
  auto.value = false
  byTemplate.value = null
  skippedProps.value = new Set()
  reading.value = null
}

// Each send owns just the writes queued now. An edit made after this flush belongs to its editor.
function file(text: string, drafts: LineDraft[], typed: UpdateDraft | null, templateId?: Id, column?: BoardOption): Filed {
  data.clearWriteFailed()
  const filed = journal.write(text, drafts, { here, links: typed?.links, column })
  const children = templateId ? filed.ids.flatMap(id => data.fillFromTemplate(id, templateId)) : []
  if (modelOn.value) for (const d of drafts) if (d.by === 'user') data.teach(d.text, d.pageId)
  landed(filed, drafts, typed)
  const cleanup = () => {
    stop()
    activeWriteStops.delete(cleanup)
  }
  const stop = watch(() => data.writeFailed, (failure) => {
    if (!alive || !failure || !filed.ids.some(id => failure.ids.includes(id))) return
    cleanup()
    if (!filed.ids.some(id => data.records[id])) return // Already undone.
    const empty = !title.value && !note.value && !manualDue.value && !byTemplate.value && !auto.value
      && picked.value === (props.mode === 'home' && !desktopHome.value ? typed?.picked : null)
    const back = empty ? typed : null
    undoSend(filed, back)
    const retry = () => {
      if (back && JSON.stringify(snapshot()) === JSON.stringify(back)) send(false)
      else file(text, drafts, typed, templateId, column)
    }
    notify(failure.reason === 'quota' ? 'Не сохранилось: в браузере нет места' : 'Не сохранилось', { label: 'Повторить', run: retry }, UNDO_MS)
  }, { flush: 'sync' })
  activeWriteStops.add(cleanup)
  void data.flush().then(() => {
    if (!alive) return
    // A missing subitem retries in place. Only a failed root gets the whole draft back.
    if (sendNotice?.entryId === filed.entryId && ui.notice?.id === sendNotice.id && data.hasUnsavedRecords(children)) {
      ui.notice = null
    }
  }).finally(cleanup)
  return filed
}

function noteKey(e: KeyboardEvent) {
  if (e.key === 'Escape') {
    if (addMenu.value || duePickerOpen.value) {
      e.stopPropagation()
      addMenu.value = false
      duePickerOpen.value = false
      return
    }
    close()
    return
  }
  if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && !e.isComposing) {
    e.preventDefault()
    send()
  }
}
function titleKey(e: KeyboardEvent) {
  if (e.key === 'Escape' && !e.isComposing) {
    if (addMenu.value || duePickerOpen.value) {
      e.stopPropagation()
      addMenu.value = false
      duePickerOpen.value = false
      return
    }
    close()
  }
}
</script>

<template>
  <div
    ref="shell"
    class="relative"
    @focusout="focusOut"
  >
    <MentionRow
      v-if="(mention && open) || mentionMoreOpen || mentionMoreMounted"
      v-model:more="mentionMoreOpen"
      class="relative z-10"
      :mention="mention"
      @pick="t => field?.pick(t)"
      @closed="onMentionMoreClosed"
    />

    <UpdateBanner
      v-if="banner"
      @update="applyUpdate"
    />

    <!-- Wrapper keeps addMenu anchored cleanly above both the active context bar and the composer card -->
    <div class="relative">
      <div
        v-if="addMenu"
        ref="addMenuBox"
        class="absolute bottom-[calc(100%+8px)] left-0 z-20 max-h-[min(22rem,calc(var(--vvh,100dvh)-10rem))] w-62 overflow-y-auto rounded-card border border-line bg-elev p-1.5 shadow-float dark:border-line2"
        role="menu"
        aria-label="Дополнительно к записи"
        data-composer-add-menu
      >
        <button
          type="button"
          role="menuitem"
          class="flex min-h-11 w-full cursor-pointer items-center gap-2.5 rounded-chip px-2.5 text-left text-sm text-highlighted transition-colors hover:bg-hover active:bg-pressed lg:h-10 lg:min-h-10"
          @pointerdown.prevent
          @mousedown.prevent
          @click="toggleNoteField"
        >
          <UIcon
            name="i-lucide-align-left"
            class="size-4 shrink-0 text-toned"
          />
          <span class="min-w-0 flex-1 truncate">{{ noteOpen && !note.trim() ? 'Убрать заметку' : noteOpen ? 'К заметке' : 'Добавить заметку' }}</span>
        </button>
        <button
          type="button"
          role="menuitem"
          class="flex min-h-11 w-full cursor-pointer items-center gap-2.5 rounded-chip px-2.5 text-left text-sm text-highlighted transition-colors hover:bg-hover active:bg-pressed lg:h-10 lg:min-h-10"
          @pointerdown.prevent
          @mousedown.prevent
          @click="insertMention"
        >
          <UIcon
            name="i-lucide-at-sign"
            class="size-4 shrink-0 text-toned"
          />
          <span class="min-w-0 flex-1 truncate">Упомянуть</span>
        </button>
        <div
          class="mx-1 my-1.5 h-px bg-line"
          role="separator"
        />
        <div
          class="px-2.5 pt-0.5 pb-1 text-xs font-medium text-dimmed"
          aria-hidden="true"
        >
          Срок
        </div>
        <div class="grid grid-cols-2 gap-1 px-1 pb-1">
          <button
            v-for="c in quickDues"
            :key="c.key"
            type="button"
            role="menuitem"
            class="flex h-10 min-w-0 cursor-pointer items-center justify-center gap-1 rounded-opt px-2 text-xs font-medium transition-colors lg:h-8.5"
            :class="due?.date === c.key ? 'bg-accent-soft text-accent-ink' : 'bg-card text-highlighted hover:bg-hover active:bg-pressed'"
            @pointerdown.prevent
            @mousedown.prevent
            @click="pickQuickDue(c.key)"
          >
            <span class="truncate">{{ c.label }}</span>
          </button>
        </div>
        <button
          type="button"
          role="menuitem"
          class="flex min-h-11 w-full cursor-pointer items-center gap-2.5 rounded-chip px-2.5 text-left text-sm transition-colors hover:bg-hover active:bg-pressed lg:h-9.5 lg:min-h-9.5"
          :class="due?.repeat || due?.time ? 'bg-accent-soft text-accent-ink' : 'text-highlighted'"
          data-composer-date-picker-btn
          @pointerdown.prevent
          @mousedown.prevent
          @click="openDuePicker"
        >
          <UIcon
            name="i-lucide-calendar-clock"
            class="size-4 shrink-0"
            :class="due?.repeat || due?.time ? 'text-accent' : 'text-toned'"
          />
          <span class="min-w-0 flex-1 truncate">Выбрать дату и повтор…</span>
        </button>
        <template v-if="targetTemplates.length">
          <div
            class="mx-1 my-1.5 h-px bg-line"
            role="separator"
          />
          <div
            class="px-2.5 pt-0.5 pb-1 text-xs font-medium text-dimmed"
            aria-hidden="true"
          >
            Шаблон
          </div>
          <button
            v-for="tpl in targetTemplates"
            :key="tpl.id"
            type="button"
            role="menuitem"
            class="flex min-h-11 w-full cursor-pointer items-center gap-2.5 rounded-chip px-2.5 text-left text-sm transition-colors hover:bg-hover active:bg-pressed lg:h-9.5 lg:min-h-9.5"
            :class="byTemplate === tpl.id ? 'bg-accent-soft text-accent-ink' : 'text-highlighted'"
            @pointerdown.prevent
            @mousedown.prevent
            @click="pickTemplate(tpl.id)"
          >
            <UIcon
              name="cer:stamp"
              class="size-4 shrink-0 text-toned"
            />
            <span class="min-w-0 flex-1 truncate">{{ tpl.name }}</span>
            <UIcon
              v-if="byTemplate === tpl.id"
              name="i-lucide-check"
              class="size-4 shrink-0 text-accent"
            />
          </button>
        </template>
      </div>

      <!-- A desktop draft can be sent without focusing it again. Keep its manual destination visible. -->
      <div
        v-if="showPlace"
        class="relative mb-1.5 flex items-center gap-2 pl-2 text-13 font-medium text-toned"
        data-context-bar
      >
        <PlaceChip
          :name="chipName"
          :glyph="chipPageObj?.glyph ?? null"
          :color="pageColor(chipPageObj)"
          :sparkles="chipSparkles"
          :auto="chipAuto && !template"
          data-places-chip
          data-chip="main"
          :aria-label="`Куда: ${chipName}. Выбрать другое место`"
          :aria-expanded="pop === 'main'"
          @click="togglePlaces('main')"
        />
        <template v-if="dueText && !field?.hasDateMark">
          <span
            class="mr-1.5 size-0.75 shrink-0 rounded-full bg-faint"
            aria-hidden="true"
          />
          <span
            class="inline-flex max-w-[65%] min-w-0 items-center"
            data-date-chip
          >
            <button
              type="button"
              class="relative inline-flex h-7.5 min-w-0 cursor-pointer items-center gap-1.5 rounded-item hover:text-highlighted after:absolute after:inset-x-0 after:-inset-y-1.75"
              :aria-label="`Срок: ${dueText}. Изменить срок`"
              aria-haspopup="dialog"
              @pointerdown.prevent
              @mousedown.prevent
              @click="openDuePicker"
            >
              <UIcon
                :name="due?.repeat ? 'i-lucide-repeat' : 'i-lucide-calendar'"
                class="size-3.5 shrink-0"
              />
              <span class="truncate">{{ dueText }}</span>
            </button>
            <button
              v-if="due"
              type="button"
              class="relative inline-flex h-7.5 w-11 shrink-0 cursor-pointer items-center justify-center rounded-item hover:text-highlighted after:absolute after:inset-x-0 after:-inset-y-1.75"
              :aria-label="`Убрать срок ${dueText}`"
              data-date-chip-clear
              @pointerdown.prevent
              @mousedown.prevent
              @click="dropDate"
            >
              <UIcon
                name="i-lucide-x"
                class="size-3.5"
              />
            </button>
          </span>
        </template>
        <PlacesPopover
          v-if="pop === 'main'"
          :pages="places"
          :current="popCurrent"
          :auto="autoRow"
          @pick="pick"
          @auto="pickAuto"
          @create="pickNew"
          @back="focusTitle"
          @close="closePop"
        />
      </div>

      <!-- Single-surface Notion-minimal chat composer card (zero double-border tray shell) -->
      <div
        class="relative rounded-2xl border border-line bg-elev shadow-card transition-colors focus-within:border-ring dark:border-line2 dark:focus-within:border-ring"
        :data-field="open ? 'open' : 'closed'"
        data-composer
      >
        <form
          class="relative flex px-3"
          :class="expanded ? 'flex-col gap-0.5 pt-2 pb-1.5' : [hasWords ? 'items-end' : 'items-center', 'gap-1.5 py-1.5']"
          @click="tapResting"
          @submit.prevent="send()"
          @keydown.esc.capture="dismiss"
        >
          <ComposerField
            ref="field"
            v-model="title"
            v-model:links="links"
            label="Запись"
            :placeholder="placeholder"
            :class="expanded ? '' : 'min-w-0 flex-1'"
            field-class="px-0.5 py-0.5"
            text-class="text-input leading-5.5"
            :marks="marks"
            @click="onFieldClick"
            @enter="send()"
            @keydown="titleKey"
            @focus="v => v && (open = true)"
            @compositionstart="composing = true"
            @compositionend="composing = false"
          />
          <RepeatSuggestions
            v-if="suggestions"
            v-bind="suggestions"
            class="order-first -mx-3 -mt-2 mb-1 overflow-hidden rounded-t-2xl border-b border-line"
            @repeat="repeat"
            @dismiss="dismiss"
          />

          <!-- Progressive-disclosure note field -->
          <div
            v-if="!list && (noteOpen || note)"
            class="mt-0.5 flex items-start gap-1"
          >
            <textarea
              ref="noteEl"
              v-model="note"
              rows="1"
              class="no-scrollbar block max-h-27.5 min-h-6 flex-1 resize-none overflow-y-auto bg-transparent px-0.5 py-0.5 text-input leading-5 text-toned caret-accent outline-none placeholder:text-dimmed"
              placeholder="Подробности или заметка…"
              aria-label="Заметка"
              autocomplete="off"
              autocapitalize="sentences"
              @input="noteBy = null"
              @focus="open = true"
              @keydown="noteKey"
            />
            <button
              v-if="!note.trim()"
              type="button"
              class="hit-y-44 relative flex h-7 w-9 shrink-0 cursor-pointer items-center justify-center rounded-item text-dimmed transition-colors hover:bg-hover hover:text-highlighted"
              aria-label="Скрыть заметку"
              @pointerdown.prevent
              @mousedown.prevent
              @click="dismissNote"
            >
              <UIcon
                name="i-lucide-x"
                class="size-3.5"
              />
            </button>
          </div>

          <!-- Multi-record AI split preview -->
          <ul
            v-if="list"
            class="mt-1.5 flex flex-col border-t border-line transition-opacity duration-150 dark:border-line2"
            :class="{ 'pointer-events-none opacity-50': list.stale }"
            :aria-label="`Будет добавлено: ${list.drafts.length}`"
          >
            <li
              v-for="(d, i) in list.drafts"
              :key="i"
              class="rise-in relative flex min-h-11 items-start gap-2.5 py-2 pr-0 pl-0.5 not-first:border-t not-first:border-line dark:not-first:border-line2"
            >
              <span
                class="mx-1 mt-2 size-1.5 shrink-0 rounded-full bg-faint"
                aria-hidden="true"
              />
              <span class="flex min-w-0 flex-1 flex-col gap-px">
                <span class="text-record leading-5 break-words text-highlighted">{{ d.text }}</span>
                <span
                  v-if="d.due || d.note"
                  class="text-meta leading-4.25 break-words text-toned"
                ><span
                  v-if="d.due"
                  class="text-accent-ink"
                >{{ formatDue(d.due, now) }}</span><template v-if="d.due && d.note"> · </template>{{ d.note }}</span>
              </span>
              <span class="relative -mt-0.75">
                <PlaceChip
                  :name="data.pages[d.pageId]?.title || 'Без названия'"
                  :auto="d.by === 'auto' && d.pageId !== data.inbox.id"
                  small
                  data-places-chip
                  data-chip="row"
                  :aria-label="`Куда: ${data.pages[d.pageId]?.title || 'Без названия'}. Выбрать другое место`"
                  :aria-expanded="pop === i"
                  @click="togglePlaces(i)"
                />
              </span>
            </li>
          </ul>

          <!-- Action bar: inline at rest (mic/send only); bottom bar (+ on left, mic/send on right) during active input -->
          <div
            class="relative flex items-center gap-1"
            :class="expanded ? (noteOpen || note ? 'mt-2' : 'mt-1') : 'shrink-0'"
          >
            <button
              v-if="inputActive && !list"
              type="button"
              class="hit-44 relative flex size-7.5 shrink-0 cursor-pointer items-center justify-center rounded-item transition-colors hover:bg-hover active:bg-pressed"
              :class="addMenu ? 'bg-accent-soft text-accent-ink' : 'text-toned'"
              aria-label="Дополнительно"
              aria-haspopup="menu"
              :aria-expanded="addMenu"
              data-composer-add
              @pointerdown.prevent
              @mousedown.prevent
              @click="toggleAddMenu"
            >
              <UIcon
                name="i-lucide-plus"
                class="size-4.25"
              />
            </button>

            <span
              v-if="expanded"
              class="flex-1"
            />

            <!-- Offline the mic is faint and a tap says why; desktop has no mic -->
            <button
              v-if="speech.supported && !isDesktop && (!hasWords || speech.listening.value)"
              type="button"
              class="hit-y-44 relative flex size-9 shrink-0 cursor-pointer items-center justify-center rounded-full transition-colors active:bg-pressed lg:size-8"
              :class="speech.listening.value ? 'bg-accent-soft text-accent-ink' : online ? 'text-toned hover:bg-hover' : 'text-dimmed'"
              :aria-label="speech.listening.value ? 'Остановить диктовку' : online ? 'Надиктовать' : 'Надиктовать: без сети не работает'"
              :aria-disabled="!online || undefined"
              :aria-pressed="speech.listening.value"
              @pointerdown.prevent
              @mousedown.prevent
              @click="dictate"
            >
              <UIcon
                name="i-lucide-mic"
                class="size-4.25"
              />
            </button>

            <button
              type="submit"
              class="hit-y-44 relative flex h-9 shrink-0 cursor-pointer items-center justify-center rounded-full transition-colors disabled:cursor-default lg:h-8"
              :class="[
                hasWords ? 'bg-accent text-on-accent hover:bg-accent/90 active:bg-accent/85' : 'bg-hover text-dimmed',
                suggestions ? 'gap-1.5 px-3 text-13 font-medium' : 'w-9 lg:w-8'
              ]"
              :disabled="!hasWords"
              :aria-label="suggestions ? 'Создать' : 'Записать'"
              @pointerdown.prevent
              @mousedown.prevent
            >
              <span v-if="suggestions">Создать</span>
              <UIcon
                name="i-lucide-arrow-right"
                class="size-4.25"
              />
            </button>
          </div>
        </form>

        <PlacesPopover
          v-if="typeof pop === 'number'"
          :pages="places"
          :current="popCurrent"
          end
          :auto="autoRow"
          @pick="pick"
          @auto="pickAuto"
          @create="pickNew"
          @back="focusTitle"
          @close="closePop"
        />

        <!-- Adaptive interior metadata footer inside the single card (hidden when empty) -->
        <ComposerTray
          v-if="showTray"
          :screen-day="screenDay"
          :board-stage="boardStageLabel"
          :detected-dept="detectedDept"
          :captured="captured"
          :template="template"
          :show-ai-hint="showAiHint"
          :has-words="hasWords"
          @drop-captured="dropCaptured"
          @drop-template="byTemplate = null; focusTitle()"
        />
      </div>
    </div>

    <AdaptiveOverlay
      v-if="duePickerUsed"
      v-model:open="duePickerOpen"
      title="Срок и повтор"
      width="w-84"
      side="top"
      align="start"
      :anchor="shell"
      @closed="open && focusTitle()"
    >
      <DatePicker
        :date="due?.date ?? day ?? (mode === 'today' ? dayKey(now) : null)"
        :time="due?.time"
        :repeat="due?.repeat"
        :clear-label="clearLabel"
        show-time
        show-repeat
        @change="onDuePicked"
        @close="duePickerOpen = false"
      />
    </AdaptiveOverlay>
  </div>
</template>
