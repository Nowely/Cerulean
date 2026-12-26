// Page multi-select state, shift-range selection, and atomic bulk actions (done, due, move, remove) for PageView.
import { computed, ref, shallowRef, watch, type ComputedRef } from 'vue'
import type { Due, Id, Layout, Page, Rec, ViewDef } from '~/domain/types'
import { useDataStore } from '~/stores/data'
import { useShareStore } from '~/stores/share'
import { useToday } from '~/composables/useNow'
import { useNotify } from '~/composables/useNotify'
import { useScreen } from '~/composables/useScreen'
import { useRecordActions } from '~/composables/useRecordActions'
import { useBackLayer } from '~/composables/useBackLayer'
import { formatDue } from '~/domain/dates'
import { isInventoryRecord } from '~/domain/stock'
import { count, RECORD_FORMS } from '~/domain/text'

export interface PageSelectionContext {
  page: () => Page
  view: () => ViewDef
  layout: ComputedRef<Layout>
  full: ComputedRef<boolean>
  today: ComputedRef<boolean>
  collecting: ComputedRef<boolean>
  hasQuery: ComputedRef<boolean>
  collectedRows: ComputedRef<Rec[]>
}

export function usePageSelection(ctx: PageSelectionContext) {
  const data = useDataStore()
  const share = useShareStore()
  const today = useToday()
  const notify = useNotify()
  const recordActions = useRecordActions()
  const { isDesktop } = useScreen()

  const selecting = ref(false)
  const selectedIds = shallowRef<Set<Id>>(new Set())
  const lastSelectedId = ref<Id | null>(null)
  const layoutVisibleIds = shallowRef<Id[]>([])

  function isWritableId(id: Id): boolean {
    const rec = data.records[id]
    return Boolean(rec && !rec.deletedAt && !share.isReadonly(rec.pageId))
  }

  const visibleIds = computed<Id[]>(() => {
    if (!ctx.full.value || ctx.today.value || ctx.layout.value === 'calendar') return []
    const raw = ctx.collecting.value && ctx.layout.value === 'list'
      ? ctx.collectedRows.value.map(r => r.id)
      : layoutVisibleIds.value
    return raw.filter(isWritableId)
  })
  const canSelect = computed(() => visibleIds.value.length > 0)

  function startSelect(initialId?: Id) {
    if (!canSelect.value || (initialId && !visibleIds.value.includes(initialId))) return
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
  watch([() => ctx.page().id, () => ctx.view().id, ctx.layout, ctx.collecting], () => {
    exitSelection()
    // An async table or board may still be loading when the page menu opens.
    layoutVisibleIds.value = []
  })
  watch(visibleIds, (ids) => {
    if (!selecting.value || !selectedIds.value.size) return
    const allowed = new Set(ids)
    const next = new Set([...selectedIds.value].filter(id => allowed.has(id)))
    if (next.size !== selectedIds.value.size) selectedIds.value = next
  })

  function toggleSelect(id: Id, shiftKey = false) {
    if (!isWritableId(id)) return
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
    [...selectedIds.value]
      .map(id => data.records[id])
      .filter((r): r is Rec => Boolean(r && !r.deletedAt && !share.isReadonly(r.pageId)))
  )
  const buyStockConfig = computed(() => !ctx.collecting.value && ctx.view().stock?.mode === 'buy'
    ? (ctx.page().stocks ?? []).find(s => s.amountProp === ctx.view().stock?.amountProp && s.normProp === ctx.view().stock?.normProp)
    : undefined)

  function isCompletable(r: Rec): boolean {
    if (isInventoryRecord(ctx.page(), ctx.view(), r)) return false
    if (r.parentId) return true
    return ctx.collecting.value ? Boolean(data.pages[r.pageId]?.hasDone) : ctx.page().hasDone
  }

  const bulkCompletable = computed(() => selectedRecords.value.filter(isCompletable))
  const extraSubitems = computed(() => {
    const selected = selectedRecords.value
    if (!selected.length) return 0
    const { total, trashed } = data.recordScope(selected.map(r => r.id))
    return total - trashed - selected.length
  })

  const bulk = computed(() => ({
    count: selectedRecords.value.length,
    total: visibleIds.value.length,
    extraSubitems: extraSubitems.value,
    columnOnly: ctx.layout.value === 'board' && !isDesktop.value && !ctx.hasQuery.value,
    canDone: selectedRecords.value.length
      ? bulkCompletable.value.length > 0
      : (ctx.view().stock?.mode !== 'stock' && (ctx.page().hasDone || ctx.collecting.value)),
    allDone: bulkCompletable.value.length > 0 && bulkCompletable.value.every(r => r.done)
  }))

  function bulkToggleDone() {
    const markDone = !bulk.value.allDone
    const targets = bulkCompletable.value.filter(r => markDone ? !r.done : r.done)
    if (!targets.length) return
    const { applied, undo } = data.bulkToggleDone(targets, markDone, buyStockConfig.value)
    const skipped = targets.length - applied
    exitSelection()
    if (!applied) {
      if (skipped) notify('Не удалось отметить: не задана норма запаса', undefined, 4000)
      return
    }
    const verb = markDone ? (ctx.page().template === 'shop' ? 'Куплено' : 'Отмечено') : 'Возвращено'
    const extra = skipped ? ` (пропущено: ${skipped})` : ''
    recordActions.undoNotice(`${verb}: ${count(applied, RECORD_FORMS)}${extra}`, undo)
  }

  function bulkSetDue(due: Due | null) {
    const targets = selectedRecords.value
    if (!targets.length) return
    const undo = data.bulkSetDue(targets, due)
    exitSelection()
    const label = due ? `Срок «${formatDue(due, today.value)}»: ${count(targets.length, RECORD_FORMS)}` : `Срок убран: ${count(targets.length, RECORD_FORMS)}`
    recordActions.undoNotice(label, undo)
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

  return {
    layoutVisibleIds,
    selecting,
    selectedIds,
    canSelect,
    startSelect,
    exitSelection,
    toggleSelect,
    toggleSelectAll,
    bulk,
    bulkToggleDone,
    bulkSetDue,
    bulkMove,
    bulkRemove
  }
}
