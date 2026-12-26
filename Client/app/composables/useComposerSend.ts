// Draft snapshot/reload preservation, send & outbox filing, late AI refinement, write-failure rollback/retry,
// and undo notices for FlowField. Call AFTER FlowField's sync title & chipPage watchers are registered.
import { onBeforeUnmount, watch, type ComputedRef, type Ref } from 'vue'
import type { Due, Id, Page, RecTemplate, ViewDef } from '~/domain/types'
import { useDataStore } from '~/stores/data'
import { useJournalStore, type BoardOption, type Filed } from '~/stores/journal'
import { useUiStore } from '~/stores/ui'
import { UNDO_MS, useNotify } from '~/composables/useNotify'
import { keepDraft, takeDraft, useUpdateHold, type UpdateDraft } from '~/composables/useAppUpdate'
import { useCollecting } from '~/composables/useCollecting'
import { useBoardStage } from '~/composables/useBoardStage'
import { readLine, type LineContext, type LineDraft } from '~/domain/auto'
import { dayKey } from '~/domain/dates'
import { into } from '~/domain/text'
import { collects, firstDay, onlyCollects } from '~/domain/collect'
import { isChoosable } from '~/domain/picker'
import { visiblePageViews } from '~/domain/migrate'
import { useScreenScroll } from '~/composables/useBackLayer'
import { boardProp, visibleAfterAdd } from '~/domain/views'

export interface ComposerSendContext {
  mode: () => 'home' | 'page' | 'today'
  pageId: () => Id | undefined
  desktopHome: ComputedRef<boolean>
  page: ComputedRef<Page | undefined>
  rightPage: ComputedRef<Page | null>
  pickedLive: ComputedRef<Id | null>
  collectView: ComputedRef<ViewDef | null>
  day: ComputedRef<string | null>
  place: ComputedRef<LineContext['place']>
  modelOn: ComputedRef<boolean>
  ctx: ComputedRef<LineContext>
  local: ComputedRef<ReturnType<typeof readLine>>
  fresh: ComputedRef<boolean>
  modelDrafts: ComputedRef<LineDraft[]>
  template: ComputedRef<RecTemplate | null>
  hasDraft: ComputedRef<boolean>
  open: Ref<boolean>
  title: Ref<string>
  links: Ref<Id[]>
  note: Ref<string>
  noteOpen: Ref<boolean>
  noteBy: Ref<'model' | null>
  manualDue: Ref<Due | null>
  noModelDue: Ref<string | null>
  picked: Ref<Id | null>
  auto: Ref<boolean>
  byTemplate: Ref<Id | null>
  rows: Ref<Record<string, Id>>
  skippedProps: Ref<Set<Id>>
  pop: Ref<'main' | number | null>
  addMenu: Ref<boolean>
  duePickerOpen: Ref<boolean>
  clearReading: () => void
  stopSpeech: (commit?: boolean) => void
  focusTitle: () => void
}

const NOTICE_MS = 6000

export function useComposerSend(opts: ComposerSendContext) {
  const data = useDataStore()
  const journal = useJournalStore()
  const ui = useUiStore()
  const notify = useNotify()
  const collecting = useCollecting()
  const currentScroll = useScreenScroll()
  const boardStageAim = useBoardStage()

  let alive = true
  const activeWriteStops = new Set<() => void>()
  /** The notice of the latest send, so leaving the screen takes it, and a late reading of the same send can follow it */
  let sendNotice: { id: number, entryId: Id } | null = null

  const draftAt = () => opts.mode() === 'home' ? 'home' : `${opts.mode()}:${opts.pageId() ?? ''}`

  /** The record shows visibly where it was written: on this page, on Сегодня when due today, or on desktop's open right page */
  function here(d: LineDraft): boolean {
    if (opts.mode() === 'page') return !opts.collectView.value && d.pageId === opts.pageId()
    if (opts.mode() === 'today') return !!d.due && d.due.date <= dayKey(Date.now())
    if (opts.desktopHome.value && opts.rightPage.value && collecting.value?.pageId !== opts.rightPage.value.id) {
      if (opts.rightPage.value.kind === 'today') return !!d.due && d.due.date <= dayKey(Date.now())
      return d.pageId === opts.rightPage.value.id && !onlyCollects(opts.rightPage.value)
    }
    return false
  }

  /** «A, B и C» */
  function namesOf(ids: Id[]): string {
    const names = ids.map(id => data.pageLabel(data.pages[id]))
    return names.length > 1 ? `${names.slice(0, -1).join(', ')} и ${names[names.length - 1]}` : names[0] ?? ''
  }

  function snapshot(): UpdateDraft {
    return {
      where: draftAt(),
      dataset: data.getDatasetId() ?? null,
      title: opts.title.value,
      links: opts.links.value,
      note: opts.note.value,
      noteOpen: opts.noteOpen.value,
      noteBy: opts.noteBy.value,
      manualDue: opts.manualDue.value,
      noModelDue: opts.noModelDue.value,
      picked: opts.picked.value,
      auto: opts.auto.value,
      byTemplate: opts.byTemplate.value,
      rows: opts.rows.value,
      skippedProps: [...opts.skippedProps.value]
    }
  }

  function restore(draft: UpdateDraft) {
    opts.title.value = draft.title
    opts.links.value = draft.links
    opts.note.value = draft.note
    opts.noteOpen.value = draft.noteOpen || !!draft.note
    opts.noteBy.value = draft.noteBy ?? null
    opts.manualDue.value = draft.manualDue ?? null
    opts.noModelDue.value = draft.noModelDue ?? null
    // Assign picked BEFORE skippedProps so FlowField's sync chipPage watcher runs before restored skippedProps apply.
    opts.picked.value = draft.picked && isChoosable(data.pages[draft.picked]) ? draft.picked : null
    opts.auto.value = !!draft.auto
    opts.byTemplate.value = draft.byTemplate ?? null
    opts.rows.value = draft.rows ?? {}
    opts.skippedProps.value = new Set(draft.skippedProps)
  }

  /** A reload reopens the first visible view. The snapshot only carries explicit choices. */
  function canRestoreContext() {
    // A fresh model response after reload cannot identify the exact shared row again.
    if (opts.modelDrafts.value.length > 1 && opts.modelDrafts.value.some(d => d.by === 'user' && data.shareOf(d.pageId))) return false
    const p = opts.page.value
    if (opts.mode() !== 'page' || !p) return true
    const first = visiblePageViews(p, p.views)[0]
    if (!opts.pickedLive.value) {
      const collector = collects(first) ? first : null
      if (collector?.id !== opts.collectView.value?.id) return false
      if (!opts.manualDue.value) {
        const at = Date.now()
        const initialDay = first?.layout === 'calendar' ? dayKey(at) : collector ? firstDay(collector, at) : null
        if (initialDay !== opts.day.value) return false
      }
    }

    // Only records filed on this page inherit its column. A board reopens on the first column with cards.
    if (opts.place.value && opts.place.value.pageId !== p.id && !Object.values(opts.rows.value).includes(p.id)) return true
    const stage = boardStageAim.value
    if (stage?.pageId === p.id && (stage.optionId || (stage.dueDate && !opts.manualDue.value))) return false
    if (first?.layout !== 'board') return true
    return first.groupBy === 'due' ? !!opts.manualDue.value : !boardProp(p, first.groupBy)
  }

  const home = opts.mode() === 'home'
  const kept = takeDraft(draftAt()) ?? (home ? ui.homeDraft : null)
  if (home) ui.homeDraft = null
  if (kept && (kept.dataset === undefined || kept.dataset === (data.getDatasetId() ?? null))) restore(kept)
  useUpdateHold(() => opts.hasDraft.value, probe => canRestoreContext() && keepDraft(snapshot(), probe))

  /** After a send: Главная's cards light up, and the notice names where the records went that do not show here */
  function landed(f: Filed, drafts: LineDraft[], typed: UpdateDraft | null, late = false) {
    const away = drafts.filter(d => !here(d))
    if (opts.mode() === 'home') {
      const at = Date.now()
      ui.freshPages = { ...ui.freshPages, ...Object.fromEntries([...new Set(away.map(d => d.pageId))].map(id => [id, at])) }
    }
    if (late && (!sendNotice || sendNotice.entryId !== f.entryId || ui.notice?.id !== sendNotice.id)) return
    const current = opts.mode() === 'page' ? opts.page.value : opts.rightPage.value
    const active = current?.views.find(v => v.id === currentScroll()?.viewId)
    const hidden = current && active && !collects(active) && f.ids.some((id) => {
      const row = data.records[id]
      return row?.pageId === current.id && !visibleAfterAdd(current, active, row, Date.now())
    })
    if (!away.length && !hidden) {
      if (late && sendNotice && ui.notice?.id === sendNotice.id) ui.notice = null
      return
    }
    const message = away.length
      ? `Добавлено ${into(namesOf([...new Set(away.map(d => d.pageId))]))}`
      : 'Запись добавлена, но скрыта фильтром'
    const id = notify(message, { label: 'Отменить', run: () => undoSend(f, typed) }, NOTICE_MS)
    sendNotice = { id, entryId: f.entryId }
  }

  async function undoSend(f: Filed, typed: UpdateDraft | null) {
    try {
      if (!await journal.undo(f)) {
        notify('Изменённые записи сохранены')
        return
      }
      if (alive) returnDraft(f, typed)
    } catch {
      notify('Не удалось отменить отправку', { label: 'Повторить', run: () => undoSend(f, typed) }, UNDO_MS)
    }
  }

  function returnDraft(f: Filed, typed: UpdateDraft | null) {
    const tints = { ...ui.freshPages }
    for (const id of f.pages) delete tints[id]
    ui.freshPages = tints
    if (!typed || opts.hasDraft.value || opts.manualDue.value || opts.byTemplate.value) return // Search and newer drafts never give up the field.
    restore(typed)
    opts.open.value = true
    opts.focusTitle()
  }

  // Writing the next record puts the last send's notice away: its «Отменить» would give the words back over new ones
  watch(opts.title, (t) => {
    if (t.trim() && sendNotice && ui.notice?.id === sendNotice.id) ui.notice = null
  })

  function afterSend(picked: Id | null) {
    return opts.mode() === 'home' && !opts.desktopHome.value ? journal.rememberedPlace(picked) : null
  }

  function reset() {
    opts.title.value = ''
    opts.links.value = []
    opts.note.value = ''
    opts.noteOpen.value = false
    opts.noteBy.value = null
    opts.manualDue.value = null
    opts.noModelDue.value = null
    opts.rows.value = {}
    opts.picked.value = afterSend(opts.picked.value)
    opts.auto.value = false
    opts.byTemplate.value = null
    opts.skippedProps.value = new Set()
    opts.clearReading()
  }

  let dataset = data.getDatasetId()
  watch(() => data.pages, () => {
    if (data.getDatasetId() === dataset) return
    dataset = data.getDatasetId()
    reset()
    opts.picked.value = null
  })

  // Each send owns just the writes queued now. An edit made after this flush belongs to its editor.
  function file(text: string, drafts: LineDraft[], typed: UpdateDraft | null, templateId?: Id, column?: BoardOption): Filed | null {
    if (!drafts.every(journal.canFile) || drafts.some(d => d.by === 'page' && d.pageId !== opts.pageId() && data.shareOf(d.pageId))) {
      notify('Доступ изменился. Выберите страницу ещё раз.')
      return null
    }
    data.clearWriteFailed()
    const filed = journal.write(text, drafts, { here, links: typed?.links, column, templateId })
    const children = filed.sent.rows.filter(r => r.parentId).map(r => r.id)
    if (opts.modelOn.value) for (const d of drafts) if (d.by === 'user') data.teach(d.text, d.pageId)
    landed(filed, drafts, typed)
    const cleanup = () => {
      stop()
      activeWriteStops.delete(cleanup)
    }
    const stop = watch(() => data.writeFailed, (failure) => {
      if (!alive || !failure || !filed.ids.some(id => failure.ids.includes(id))) return
      cleanup()
      if (!filed.ids.some(id => data.records[id])) return // Already undone.
      const empty = !opts.title.value && !opts.note.value && !opts.manualDue.value && !opts.byTemplate.value && !opts.auto.value
        && opts.picked.value === afterSend(typed?.picked ?? null)
      const back = empty ? typed : null
      if (!data.discardRefusedFiling(filed.sent)) return
      returnDraft(filed, back)
      const retry = () => {
        if (data.getDatasetId() !== filed.sent.dataset) {
          notify('Данные изменились. Проверьте, куда добавить запись')
          return
        }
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

  /** Send what is typed; `stay` keeps the field focused and empty for the next record */
  function send(stay = true) {
    const t = opts.title.value.trim()
    if (!t) return
    opts.stopSpeech(true)
    opts.pop.value = null
    opts.addMenu.value = false
    opts.duePickerOpen.value = false
    const ready = opts.fresh.value && opts.modelDrafts.value.length > 0
    let drafts = ready ? opts.modelDrafts.value : opts.local.value.drafts
    if (drafts.length === 1) {
      const draft = drafts[0]!
      const keepTitle = ready && opts.noteBy.value !== 'model' && draft.note
      drafts = [{
        ...draft,
        text: keepTitle ? opts.local.value.drafts[0]?.text ?? t : draft.text,
        note: opts.note.value.trim(),
        due: opts.manualDue.value ?? draft.due
      }]
    }
    const boardStage = opts.desktopHome.value ? null : boardStageAim.value
    const column = boardStage?.propId && boardStage.optionId
      ? { pageId: boardStage.pageId, propId: boardStage.propId, optionId: boardStage.optionId }
      : undefined
    if (boardStage?.dueDate) {
      drafts = drafts.map(d => d.pageId === boardStage.pageId && !d.due
        ? { ...d, due: { date: boardStage.dueDate! } }
        : d)
    }
    if (!drafts.length) return
    const tpl = opts.template.value
    const typedNote = opts.note.value.trim()
    const lineCtx = { ...opts.ctx.value, now: Date.now() }
    const typed = snapshot()
    const filed = file(t, drafts, typed, tpl?.id, column)
    if (!filed) return
    const hasBoardStage = (column || boardStage?.dueDate) && drafts.some(d => d.pageId === boardStage?.pageId)
    if (opts.modelOn.value && !ready && !tpl && !opts.manualDue.value && !hasBoardStage && opts.noModelDue.value !== opts.title.value) {
      const keepTitle = (d: LineDraft): LineDraft => typedNote ? { ...d, text: drafts[0]!.text, note: typedNote } : d
      void journal.lateRead(filed, t, typedNote, lineCtx, { here, keepTitle }, (again) => {
        const read = again.ids.map(id => data.records[id]).filter(r => !!r).map(r => ({ pageId: r!.pageId, due: r!.due } as LineDraft))
        landed(again, read, typed, true)
      })
    }
    reset()
    if (!stay) return
    opts.focusTitle()
  }

  // «Записать «гараж»» in Поиск: writes a standalone record to Авто / Входящие without touching any unsent draft or desktop page/collecting context
  function sendOutbox(raw: string) {
    const t = raw.trim()
    if (!t) return
    const outboxCtx: LineContext = {
      pages: journal.targets(),
      inboxId: data.inbox.id,
      now: Date.now(),
      place: null,
      rows: {},
      today: false,
      day: null,
      route: opts.modelOn.value && data.settings.aiRoute !== false,
      split: opts.modelOn.value && data.settings.aiSplit !== false,
      department: opts.modelOn.value && data.settings.aiDepartment !== false
    }
    const drafts = readLine(t, '', outboxCtx).drafts
    if (!drafts.length) return
    const filed = file(t, drafts, null)
    if (!filed) return
    if (opts.modelOn.value) {
      void journal.lateRead(filed, t, '', outboxCtx, { here, keepTitle: d => d }, (again) => {
        const read = again.ids.map(id => data.records[id]).filter(r => !!r).map(r => ({ pageId: r!.pageId, due: r!.due } as LineDraft))
        landed(again, read, null, true)
      })
    }
  }

  watch(() => ui.outbox, (t) => {
    if (!t || opts.mode() !== 'home') return
    ui.outbox = null
    sendOutbox(t)
  }, { immediate: true })

  onBeforeUnmount(() => {
    if (home && opts.hasDraft.value && data.getDatasetId() === dataset) ui.homeDraft = snapshot()
    alive = false
    activeWriteStops.forEach(stop => stop())
    activeWriteStops.clear()
    if (sendNotice && ui.notice?.id === sendNotice.id) ui.notice = null
  })

  return {
    send
  }
}
