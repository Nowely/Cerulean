// Single drag/tree-hold/keyboard-shift coordinator shared across all groups of ListLayout.
// Owns the RecordRow instance map, the single useDragSort scope, useListTreeHold, header freeze,
// nesting/outdenting/placement, and cancellation watchers.
import { computed, nextTick, watch, type ComputedRef, type ShallowRef } from 'vue'
import type { Id, Page, PropDef, Rec, StockConfig, ViewDef } from '~/domain/types'
import { useDataStore } from '~/stores/data'
import { useNotify } from '~/composables/useNotify'
import { useListTreeHold, type TreeDrop } from '~/composables/useListTreeHold'
import { useDragSort } from '~/composables/useDragSort'
import { hasOpenSwipe } from '~/composables/useSwipe'
import { useFreezeHeader } from '~/composables/useScreenHeader'
import { asListed, groupRecords, isManualOrder, type Group } from '~/domain/views'
import { needsRefill } from '~/domain/stock'
import { canPlaceListRoot, rootDropIndex, type TreeMatches, type VisibleListGroup } from './listTree'
import type RecordRow from '../../record/RecordRow.vue'

/** Moves and deletions keep their «Отменить» for 8 s */
const UNDO_MS = 8000

export interface ListDragOptions {
  page: () => Page
  view: () => ViewDef
  readonly: () => boolean | undefined
  selecting: () => boolean | undefined
  matches: () => TreeMatches | undefined
  isDesktop: () => boolean
  now: () => number
  root: Readonly<ShallowRef<HTMLElement | null>>
  groups: ComputedRef<Group[]>
  visibleGroups: ComputedRef<VisibleListGroup[]>
  groupProp: ComputedRef<PropDef | undefined>
  section: ComputedRef<StockConfig | undefined>
  hasSubitems: ComputedRef<boolean>
  stockSessions: Readonly<ShallowRef<{ size: number, has: (id: Id) => boolean }>>
  onPlaced: (id: Id) => void
  onOpen: (rec: Rec) => void
}

export function useListDrag(opts: ListDragOptions) {
  const data = useDataStore()
  const notify = useNotify()
  // Manual slots need the next hidden sibling. Switching a sort to manual only renumbers visible roots.
  const orderGroups = computed(() => isManualOrder(opts.view()) ? opts.groups.value : opts.visibleGroups.value)
  const stockGroup = computed(() => orderGroups.value.find(g => g.stock))

  const rows = new Map<Id, { group: string, el: InstanceType<typeof RecordRow> }>()
  function bindRow(group: string, id: Id, el: unknown) {
    if (el) rows.set(id, { group, el: el as InstanceType<typeof RecordRow> })
    else if (rows.get(id)?.group === group) rows.delete(id)
  }

  function undoPlacement(undo: () => 'restored' | 'partial' | 'conflict') {
    const result = undo()
    if (result === 'conflict') notify('Не удалось отменить: записи или порядок изменились.')
    else if (result === 'partial') notify('Отменено частично: более поздние изменения сохранены.')
  }

  function passive(rec: Rec) {
    return !!opts.section.value && !needsRefill(asListed(rec, data.leaving), opts.section.value)
  }

  function nest(rec: Rec, parent: Rec) {
    if (opts.stockSessions.value.size) return
    const placed = data.placeSubtree(rec.id, parent.id, data.subitemsOf(parent.id).length)
    if (!placed) return
    opts.onPlaced(rec.id)
    if (data.settings.folded.includes(`record:${parent.id}`)) data.toggleFolded(`record:${parent.id}`)
    notify(`Вложено в «${parent.text}»`, { label: 'Отменить', run: placed.undo }, UNDO_MS)
  }

  function outdent(rec: Rec) {
    if (opts.stockSessions.value.size) return
    const parent = rec.parentId ? data.records[rec.parentId] : undefined
    if (!parent) return
    const siblings = parent.parentId ? data.subitemsOf(parent.parentId) : [...data.recordsOf(parent.pageId)].sort((a, b) => a.order - b.order)
    const index = siblings.findIndex(r => r.id === parent.id)
    if (index < 0) return
    const placed = data.placeSubtree(rec.id, parent.parentId, index + 1)
    if (!placed) return
    opts.onPlaced(rec.id)
    notify(`Вынесено из «${parent.text}»`, { label: 'Отменить', run: placed.undo }, UNDO_MS)
  }

  /** Puts a row at `index` of a group as the list shows it; a new group or a new sort order says so with «Отменить» */
  function place(id: Id, to: string, index: number) {
    if (opts.stockSessions.value.size) return
    const rec = data.records[id]
    if (!rec || !canPlaceListRoot(stockGroup.value, rec, to, index, passive)) return
    const done = data.placeRecord(opts.page().id, opts.view().id, orderGroups.value, id, to, index)
    if (!done) return
    opts.onPlaced(id)
    if (done.into) notify(`${rec.text} → ${done.into.label}`, { label: 'Отменить', run: () => undoPlacement(done.undo) }, UNDO_MS)
    else if (done.manual) notify('Порядок: вручную', { label: 'Отменить', run: () => undoPlacement(done.undo) }, UNDO_MS)
  }

  /**
   * Alt+↑/↓, «Выше»/«Ниже»: one step within the group; past its edge into the next group, at the end nearest to the
   * row. The row keeps the focus when the list draws it in another group
   */
  function shift(rec: Rec, by: -1 | 1) {
    if (opts.matches() || opts.stockSessions.value.size) return
    const gi = orderGroups.value.findIndex(g => g.records.some(r => r.id === rec.id))
    const g = orderGroups.value[gi]
    if (!g) return
    const focused = document.activeElement
    const i = g.records.findIndex(r => r.id === rec.id)
    const next = orderGroups.value[gi + by]
    if (i + by >= 0 && i + by < g.records.length) place(rec.id, g.key, i + by)
    else if (next && opts.groupProp.value) place(rec.id, next.key, by < 0 ? next.records.length : 0)
    else return
    if (focused instanceof HTMLElement && focused.matches('[data-row-text]')) {
      void nextTick(() => {
        if (!focused.isConnected) opts.root.value?.querySelector<HTMLElement>(`[data-drag-id="${CSS.escape(rec.id)}"] [data-row-text]`)?.focus()
      })
    }
  }

  // A long press lifts a row on a phone; desktop drags by the ⋮⋮ handle only, so a slow click still opens the row
  const drag = useDragSort({
    onDrop(id, to, slot) {
      const visible = opts.visibleGroups.value.find(g => g.key === to)
      const target = orderGroups.value.find(g => g.key === to)
      if (visible && target) place(id, to, rootDropIndex(visible.records, target.records, id, slot))
    },
    onPress: id => rows.get(id)?.el.openMenu(),
    // Groups by date, and a list without groups, take no rows from another group: the row goes back
    accepts: (_id, from, to) => from === to || (!!opts.groupProp.value && from !== stockGroup.value?.key && to !== stockGroup.value?.key),
    disabled: () => !!opts.readonly() || !!opts.selecting() || !!opts.matches() || opts.stockSessions.value.size > 0
  })

  /** The row's own keys already move it (Alt+↑/↓ on its text), so the list leaves them alone */
  function item(id: Id) {
    const b = drag.item(id)
    return { ...b, onKeydown: undefined, onPointerdown: undefined }
  }

  function rowGroup(id: Id) {
    return opts.visibleGroups.value.find(g => g.rows.some(row => row.rec.id === id))
  }

  function treeDestination(drop: TreeDrop) {
    if (opts.matches() || opts.stockSessions.value.size) return null
    const page = opts.page()
    const view = opts.view()
    const rec = data.records[drop.id]
    const target = data.records[drop.target]
    const group = rowGroup(drop.target)
    const from = rowGroup(drop.id)
    if (!rec || !target || !group || !from || rec.id === target.id || rec.pageId !== page.id || target.pageId !== page.id) return null
    // The inventory key is neither a select option nor a due bucket. Only reorder its roots.
    if ((from.stock || group.stock) && (from !== group || rec.parentId || target.parentId || drop.zone === 'inside')) return null
    if (from.key !== group.key && !opts.groupProp.value && view.groupBy !== 'due') return null
    const badDue = !group.stock && view.groupBy === 'due' && groupRecords([rec], 'due', page, opts.now())[0]?.key !== group.key
    if (drop.zone === 'inside') {
      if (!opts.hasSubitems.value) return null
      if (!data.canPlaceSubtree(rec.id, target.id)) return null
      return { parentId: target.id, index: data.subitemsOf(target.id).filter(r => r.id !== rec.id).length, depth: 1, group, topLevel: false, badDue }
    }
    const visible = group.rows.find(row => row.rec.id === target.id)
    if (!visible) return null
    const left = opts.root.value?.getBoundingClientRect().left ?? 0
    const depth = Math.min(visible.depth, Math.max(0, Math.floor((drop.x - left - 48) / 32)))
    let anchor = target
    for (let d = visible.depth; d > depth; d--) {
      const parent = anchor.parentId && data.records[anchor.parentId]
      if (!parent) return null
      anchor = parent
    }
    const parentId = anchor.parentId
    const topLevel = !rec.parentId && !parentId
    if (anchor.id === rec.id || (!topLevel && !data.canPlaceSubtree(rec.id, parentId))) return null
    const siblings = parentId ? data.subitemsOf(parentId) : orderGroups.value.find(g => g.key === group.key)!.records
    const at = siblings.findIndex(r => r.id === anchor.id)
    if (at < 0) return null
    const lifted = siblings.findIndex(r => r.id === rec.id)
    const index = at + (drop.zone === 'after' ? 1 : 0) - (lifted >= 0 && lifted < at ? 1 : 0)
    if (topLevel && !canPlaceListRoot(stockGroup.value, rec, group.key, index, passive)) return null
    return { parentId, index, depth, group, topLevel, badDue }
  }

  function dropTree(drop: TreeDrop) {
    const dest = treeDestination(drop)
    const rec = data.records[drop.id]
    if (!dest || !rec) return
    if (dest.badDue) {
      notify('Нельзя переместить: срок записи не соответствует выбранной группе.')
      return
    }
    if (dest.topLevel) return place(rec.id, dest.group.key, dest.index)
    const previous = rec.parentId ? data.records[rec.parentId] : undefined
    const oldParent = rec.parentId
    const siblings = oldParent ? data.subitemsOf(oldParent) : [...data.recordsOf(rec.pageId)].sort((a, b) => a.order - b.order)
    if (oldParent === dest.parentId && siblings.findIndex(r => r.id === rec.id) === dest.index) return
    const result = data.placeTreeRecord(opts.page().id, opts.view().id, orderGroups.value, rec.id, dest.parentId, dest.group.key, dest.index, opts.now())
    if (!result.ok) {
      if (result.reason === 'due-group') notify('Нельзя переместить: срок записи не соответствует выбранной группе.')
      else if (result.reason === 'order-conflict') notify('Не удалось переместить: порядок записей нельзя сохранить.')
      return
    }
    opts.onPlaced(rec.id)
    if (dest.parentId !== oldParent) {
      const parent = dest.parentId && data.records[dest.parentId]
      if (parent && data.settings.folded.includes(`record:${parent.id}`)) data.toggleFolded(`record:${parent.id}`)
      const message = parent ? `Вложено в «${parent.text}»` : `Вынесено из «${previous?.text ?? ''}»`
      notify(result.manual ? `${message} · порядок: вручную` : message, { label: 'Отменить', run: () => undoPlacement(result.undo) }, UNDO_MS)
    } else if (result.manual) notify('Порядок: вручную', { label: 'Отменить', run: () => undoPlacement(result.undo) }, UNDO_MS)
  }

  const tree = useListTreeHold({
    disabled: id => !!opts.readonly() || !!opts.selecting() || opts.isDesktop() || hasOpenSwipe() || opts.stockSessions.value.has(id) || id in data.leaving,
    target: drop => !!treeDestination(drop),
    drop: dropTree
  })

  watch(opts.selecting, (on) => {
    if (on) {
      drag.cancel()
      tree.close()
    }
  })

  useFreezeHeader('list-drag', () => Boolean(drag.lifted.value || tree.held.value))

  const heldRecord = computed(() => tree.held.value ? data.records[tree.held.value.id] : undefined)
  const heldItems = computed(() => tree.held.value ? rows.get(tree.held.value.id)?.el.holdItems ?? [] : [])
  const treeLine = computed(() => {
    const dest = tree.over.value && tree.over.value.zone !== 'inside' ? treeDestination(tree.over.value) : null
    return dest?.badDue ? null : dest
  })
  const treeHighlight = computed(() => tree.over.value?.zone === 'inside' && !treeDestination(tree.over.value)?.badDue ? tree.over.value.target : null)

  watch(() => [opts.page().id, opts.view().id], tree.close, { flush: 'sync' })
  watch(() => heldRecord.value && [heldRecord.value.pageId, heldRecord.value.deletedAt], () => {
    if (tree.held.value && (!heldRecord.value || heldRecord.value.deletedAt || heldRecord.value.pageId !== opts.page().id)) tree.close()
  })

  function openHeld() {
    const rec = heldRecord.value
    tree.close()
    if (rec) opts.onOpen(rec)
  }

  return {
    drag,
    tree,
    item,
    bindRow,
    nest,
    outdent,
    shiftRow: shift,
    heldRecord,
    heldItems,
    treeLine,
    treeHighlight,
    openHeld
  }
}

export type ListDragController = ReturnType<typeof useListDrag>
