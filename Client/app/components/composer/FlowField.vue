<script setup lang="ts">
// The context-anchored layered composer: sits cleanly at the bottom of Главная (phone & desktop) and mobile pages.
// Above the card sits the active context selector («[icon] Покупки ⌄» or «✨ Авто ⌄»); tapping it switches context or
// creates a page, and tapping «+» on any page row on Главная immediately targets that page here. On a computer the
// left column starts each thought in Входящие, independent of the page on the right.
// Inside the crisp elevated card: title input (inline date highlights, «@» mentions), progressive-disclosure «+» menu
// (note line, quick due dates, mentions, templates), mic on phone when empty, and the accent circular send button.
// Beneath the white card, the soft outer tray adaptively shows active sub-context (shopping department,
// template, calendar/collecting day) with zero empty chrome at rest. No screen-dimming wash blocks the list above.
import { computed, inject, nextTick, onBeforeUnmount, ref, useTemplateRef, watch, watchEffect } from 'vue'
import { useRoute } from '#imports'
import { useOnline } from '@vueuse/core'
import type { Due, Id } from '~/domain/types'
import { useDataStore } from '~/stores/data'
import { useJournalStore } from '~/stores/journal'
import { useShareStore } from '~/stores/share'
import { useUiStore } from '~/stores/ui'
import { useNotify } from '~/composables/useNotify'
import { applyUpdate, bannerHidden, updateStale } from '~/composables/useAppUpdate'
import { useToday } from '~/composables/useNow'
import { useSpeech } from '~/composables/useSpeech'
import { useScreen } from '~/composables/useScreen'
import { useCreatePage } from '~/composables/useCreatePage'
import { usePlaces } from '~/composables/usePlaces'
import { useRepeatSuggestions } from '~/composables/useRepeatSuggestions'
import { useBackLayer } from '~/composables/useBackLayer'
import { useRecordFrom } from '~/composables/useRightPage'
import { useComposerReader } from '~/composables/useComposerReader'
import { useComposerSend } from '~/composables/useComposerSend'
import { readLine, type LineContext } from '~/domain/auto'
import { dayAim, dayKey, dueChoices, formatDue, formatRepeat } from '~/domain/dates'
import { pageColor } from '~/domain/look'
import { departmentProp } from '~/domain/departmentMemory'
import { optionOf } from '~/domain/props'
import { DOCK_LINE } from '~/composables/useDockEdge'
import { useCollecting } from '~/composables/useCollecting'
import { useCalendarDay } from '~/composables/useCalendarDay'
import { useBoardStage } from '~/composables/useBoardStage'
import { collects, firstDay } from '~/domain/collect'
import { collectingDestination, isChoosable } from '~/domain/picker'
import { extractCapture } from '~/domain/capture'
import type { RepeatSource } from '~/domain/repeat'
import ComposerAddMenu from './ComposerAddMenu.vue'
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
  showStarters?: boolean
  switchingPage?: boolean
  repeatSource?: RepeatSource
}>(), { pageId: undefined })

const route = useRoute()
const data = useDataStore()
const journal = useJournalStore()
const share = useShareStore()
const ui = useUiStore()
const notify = useNotify()
const today = useToday()
const online = useOnline()
const recordFrom = useRecordFrom()
const { list: listPage } = useCreatePage()
const { isDesktop } = useScreen()

const shell = useTemplateRef<HTMLElement>('shell')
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
/** Only a private destination is remembered on the phone. */
const picked = ref<Id | null>(props.mode === 'home' && !desktopHome.value ? journal.rememberedPlace(ui.homePlace) : null)
const auto = ref(false)
watch(picked, (id) => {
  if (props.mode === 'home' && !desktopHome.value) ui.homePlace = journal.rememberedPlace(id)
})

// A previously private destination may become shared while this field stays mounted.
watch([picked, () => picked.value && share.isShared(picked.value)], ([id, shared], [before, wasShared]) => {
  if (id === before && shared && !wasShared) picked.value = null
})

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
const pickedLive = computed(() => picked.value && isChoosable(data.pages[picked.value]) && !share.isReadonly(picked.value) ? picked.value : null)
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
  if (collectView.value) return firstDay(collectView.value, today.value)
  return null
})
/** The place the screen gives: the page itself, Задачи on Сегодня, single collected page, or the desktop Inbox default */
const home = computed<{ pageId: Id, by: 'page' } | null>(() => {
  if (desktopHome.value && !(auto.value && modelOn.value)) return { pageId: data.inbox.id, by: 'page' }
  const v = collectView.value
  if (v) {
    const pageId = collectingDestination(v, data.pages)
    return pageId && !share.isShared(pageId) ? { pageId, by: 'page' } : null
  }
  if (props.mode === 'page' && page.value && isChoosable(page.value) && !share.isReadonly(page.value.id)) return { pageId: page.value.id, by: 'page' }
  if (props.mode === 'today') return { pageId: journal.todayTarget.id, by: 'page' }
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
  choices: journal.choices,
  inboxId: data.inbox.id,
  now: today.value,
  place: place.value,
  rows: rows.value,
  noModelDue: manualDue.value ? title.value : noModelDue.value,
  today: props.mode === 'today',
  skippedProps: skippedProps.value,
  day: manualDue.value ? null : day.value,
  route: modelOn.value && data.settings.aiRoute !== false && props.mode !== 'today'
    && !(place.value && (desktopHome.value || share.isShared(place.value.pageId))),
  split: modelOn.value && data.settings.aiSplit !== false,
  department: modelOn.value && data.settings.aiDepartment !== false
}))

const local = computed(() => readLine(title.value, note.value, ctx.value))

// ---------- the model reads after a pause in typing ----------

const { fresh, sharedRows, modelDrafts, schedule, clear: clearReading } = useComposerReader({
  title,
  note,
  noteOpen,
  noteBy,
  modelOn,
  ctx,
  placePageId: () => place.value?.pageId ?? null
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
const chipName = computed(() => chipSparkles.value ? 'Авто' : data.destinationName(chipPageObj.value))

const due = computed(() => manualDue.value ?? schedule.value?.due ?? null)
const dueText = computed(() => {
  if (!due.value) return props.mode === 'today' ? 'сегодня' : ''
  const base = formatDue(due.value, today.value)
  return due.value.repeat ? `${base} · ${formatRepeat(due.value.repeat)}` : base
})
const marks = computed(() => schedule.value?.spans ?? [])
const clearLabel = computed(() => {
  if (!due.value) return ''
  if (marks.value.length) return 'Оставить текстом'
  return props.mode === 'today' ? 'Вернуть на сегодня' : 'Без срока'
})
const quickDues = computed(() => dueChoices(today.value))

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
  return day.value ? dayAim(day.value, today.value) : null
})
/** Composer input is actively focused or interacting with its menus/dictation. */
const inputActive = computed(() => open.value || pop.value !== null || addMenu.value || duePickerOpen.value || mentionMoreOpen.value || speech.listening.value)
/** Stacked multi-row form layout while active, showing a split list, or holding an unsent note */
const expanded = computed(() => inputActive.value || !!list.value || !!(noteOpen.value || note.value.trim()))
const anyRecord = computed(() => data.liveRecords.some(r => !r.seed))
const hasWords = computed(() => !!title.value.trim())
const hasDraft = computed(() => hasWords.value || !!note.value.trim())
// A phone can return to Home with a sendable draft and the keyboard closed.
const showPlace = computed(() => {
  if (list.value) return false
  if (inputActive.value) return true
  const phoneHome = props.mode === 'home' && !isDesktop.value
  return hasDraft.value && !!(phoneHome || pickedLive.value || manualDue.value || template.value)
})
const showAiHint = computed(() => modelOn.value && chipAuto.value && hasWords.value && !due.value && !detectedDept.value && !captured.value.length && !template.value)
const showTray = computed(() => {
  if (!showPlace.value) return false
  if (template.value) return true
  return inputActive.value && !!(detectedDept.value || boardStageLabel.value || captured.value.length || screenDay.value || showAiHint.value)
})
const placeholder = computed(() => {
  if (props.showStarters && chipPage.value === props.pageId) return 'Добавить в список…'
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
function onAddMenuOutside() {
  addMenu.value = false
  void nextTick(() => {
    if (!shell.value?.contains(document.activeElement) && pop.value === null && !duePickerOpen.value && !mentionMoreOpen.value) open.value = false
  })
}
function onAddMenuEscape() {
  addMenu.value = false
  focusTitle()
}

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
    if (!d || !fresh.value) return
    if (share.isShared(id)) {
      sharedRows.value = { ...sharedRows.value, [at]: id }
    } else {
      const { [at]: _old, ...rest } = sharedRows.value
      sharedRows.value = rest
      rows.value = { ...rows.value, [d.text]: id }
    }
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
function dropTemplate() {
  byTemplate.value = null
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
onBeforeUnmount(() => {
  if (dockLine) dockLine.value = false
})

// ---------- send, draft persistence & outbox ----------

const { send } = useComposerSend({
  mode: () => props.mode,
  pageId: () => props.pageId,
  desktopHome,
  page,
  rightPage,
  pickedLive,
  collectView,
  day,
  place,
  modelOn,
  ctx,
  local,
  fresh,
  modelDrafts,
  template,
  hasDraft,
  open,
  title,
  links,
  note,
  noteOpen,
  noteBy,
  manualDue,
  noModelDue,
  picked,
  auto,
  byTemplate,
  rows,
  skippedProps,
  pop,
  addMenu,
  duePickerOpen,
  clearReading,
  stopSpeech: commit => speech.stop(commit),
  focusTitle
})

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
      <ComposerAddMenu
        v-if="addMenu"
        :note-open="noteOpen"
        :has-note="Boolean(note.trim())"
        :due="due"
        :quick-dues="quickDues"
        :target-templates="targetTemplates"
        :by-template="byTemplate"
        @toggle-note="toggleNoteField"
        @insert-mention="insertMention"
        @pick-quick-due="pickQuickDue"
        @open-due-picker="openDuePicker"
        @pick-template="pickTemplate"
        @close-outside="onAddMenuOutside"
        @close-escape="onAddMenuEscape"
      />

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
                >{{ formatDue(d.due, today) }}</span><template v-if="d.due && d.note"> · </template>{{ d.note }}</span>
              </span>
              <span class="relative -mt-0.75">
                <PlaceChip
                  :name="data.destinationName(data.pages[d.pageId])"
                  :auto="d.by === 'auto' && d.pageId !== data.inbox.id"
                  small
                  data-places-chip
                  data-chip="row"
                  :aria-label="`Куда: ${data.destinationName(data.pages[d.pageId])}. Выбрать другое место`"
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
          @drop-template="dropTemplate"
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
        :date="due?.date ?? day ?? (mode === 'today' ? dayKey(today) : null)"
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
