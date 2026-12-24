// Home page ordering, record/subtree placement, and board/list/calendar drop actions for useDataStore.
// Zero db/* imports: all persistence flows through the callbacks supplied by stores/data.ts.
import type { ComputedRef, Ref } from 'vue'
import type { Due, Id, Page, Rec, Section, ViewDef } from '~/domain/types'
import type { SyncKind } from '~/domain/bucket'
import { departmentProp } from '~/domain/departmentMemory'
import { dropOrder, dropPlace, groupRecords, type Group } from '~/domain/views'
import type { Save, SyncEntity } from './helpers'

export interface PlacementActionsContext {
  pages: Ref<Record<Id, Page>>
  records: Ref<Record<Id, Rec>>
  sections: Ref<Record<Id, Section>>
  byParent: ComputedRef<Map<Id, Rec[]>>
  homePages: (sectionId: Id | null) => Page[]
  recordsOf: (pageId: Id) => Rec[]
  subitemsOf: (parentId: Id) => Rec[]
  updateView: (pageId: Id, viewId: Id, patch: Partial<ViewDef>) => void
  updateRecord: (id: Id, patch: Partial<Rec>) => void
  updateRecords: (patches: Map<Id, Partial<Rec>>) => void
  saveMany: (kind: SyncKind, values: SyncEntity[], mode?: Save) => void
  teachDepartment: (
    id: Id,
    propId: Id,
    before: Rec['values'][string] | undefined,
    after: Rec['values'][string] | undefined
  ) => (() => void) | undefined
  isReadonlyPage: (id: Id) => boolean
}

export function createPlacementActions(ctx: PlacementActionsContext) {
  const { pages, records, sections, byParent, homePages, recordsOf, subitemsOf, updateView, updateRecord, updateRecords, saveMany, teachDepartment, isReadonlyPage } = ctx

  /** Move relative to a page in the destination; only the two affected lists get positions. */
  function placeHomePage(id: Id, sectionId: Id | null, before: Id | null) {
    const page = pages.value[id]
    if (!page || page.deletedAt || page.kind !== 'page' || (sectionId !== null && !sections.value[sectionId])) return null
    const from = page.sectionId && sections.value[page.sectionId] ? page.sectionId : null
    const source = homePages(from)
    const target = from === sectionId ? source : homePages(sectionId)
    const dest = target.filter(p => p.id !== id)
    const index = before === null ? dest.length : dest.findIndex(p => p.id === before)
    if (index < 0) return null
    dest.splice(index, 0, page)
    if (from === sectionId && source.every((p, i) => p.id === dest[i]?.id)) return null
    const affected = (from === sectionId ? dest : [...source.filter(p => p.id !== id), ...dest]).filter(p => p.kind === 'page')
    const old = affected.map(p => ({ id: p.id, sectionId: p.sectionId, homeOrder: p.homeOrder ? { ...p.homeOrder } : undefined }))
    const changed: Page[] = []
    const write = (list: Page[], section: Id | null) => list.forEach((p, position) => {
      if (p.kind !== 'page') return
      if (p.sectionId === section && p.homeOrder?.sectionId === section && p.homeOrder.position === position && p.homeOrder.importGroup === undefined) return
      Object.assign(p, { sectionId: section, homeOrder: { sectionId: section, position } })
      changed.push(p)
    })
    if (from !== sectionId) write(source.filter(p => p.id !== id), from)
    write(dest, sectionId)
    if (changed.length) saveMany('pages', changed, 'edit')
    const written = new Map(affected.map(p => [p.id, { sectionId: p.sectionId, homeOrder: p.homeOrder ? { ...p.homeOrder } : undefined }]))
    return {
      from,
      undo: () => {
        const restored: Page[] = []
        for (const previous of old) {
          const current = pages.value[previous.id]
          const after = written.get(previous.id)!
          if (previous.sectionId === after.sectionId && previous.homeOrder?.sectionId === after.homeOrder?.sectionId
            && previous.homeOrder?.position === after.homeOrder?.position && previous.homeOrder?.importGroup === after.homeOrder?.importGroup) continue
          if (!current || current.deletedAt || current.sectionId !== after.sectionId
            || current.homeOrder?.sectionId !== after.homeOrder?.sectionId || current.homeOrder?.position !== after.homeOrder?.position
            || current.homeOrder?.importGroup !== after.homeOrder?.importGroup) continue
          Object.assign(current, { sectionId: previous.sectionId, homeOrder: previous.homeOrder })
          restored.push(current)
        }
        if (restored.length) saveMany('pages', restored, 'edit')
      }
    }
  }

  /** Uses cached `byParent` index (O(subtree) instead of O(all records)) so ListLayout renders stay O(rows). */
  function canPlaceSubtree(id: Id, parentId: Id | null) {
    const rec = records.value[id]
    const parent = parentId ? records.value[parentId] : null
    if (!rec || rec.deletedAt || isReadonlyPage(rec.pageId) || (parentId && (!parent || parent.deletedAt || parent.pageId !== rec.pageId))) return false
    let depth = 0
    const ancestors = new Set<Id>()
    for (let at = parent; at; at = at.parentId ? records.value[at.parentId] : undefined) {
      if (ancestors.has(at.id) || at.deletedAt || at.pageId !== rec.pageId) return false
      ancestors.add(at.id)
      depth++
      if (at.parentId && !records.value[at.parentId]) return false
    }
    const map = byParent.value
    let maxSub = 0
    const seen = new Set<Id>([id])
    const queue: [Id, number][] = [[id, 0]]
    for (let i = 0; i < queue.length; i++) {
      const [cur, d] = queue[i]!
      if (d > maxSub) maxSub = d
      for (const child of map.get(cur) ?? []) {
        if (child.id === parentId) return false
        if (seen.has(child.id)) continue
        seen.add(child.id)
        queue.push([child.id, d + 1])
      }
    }
    return depth + maxSub <= 2
  }

  /** Change a subtree's parent and position without creating cycles or a fourth list level. */
  function placeSubtree(id: Id, parentId: Id | null, index: number) {
    const rec = records.value[id]
    if (!rec || isReadonlyPage(rec.pageId) || !canPlaceSubtree(id, parentId)) return null
    const siblings = (parentId ? subitemsOf(parentId) : recordsOf(rec.pageId))
      .filter(r => r.id !== id).sort((a, b) => a.order - b.order)
    const at = Math.max(0, Math.min(index, siblings.length))
    const before = siblings[at - 1]
    const after = siblings[at]
    const order = before && after ? (before.order + after.order) / 2 : before ? before.order + 1 : after ? after.order - 1 : 0
    const previous = { parentId: rec.parentId, order: rec.order }
    updateRecord(id, { parentId, order })
    return {
      undo: () => {
        if (canPlaceSubtree(id, previous.parentId)) updateRecord(id, previous)
      }
    }
  }

  /** Apply the other visible rows' positions only after validating the drop. Check all of them before undo. */
  function applyDropOrder(pageId: Id, viewId: Id, moved: Id, { positions, previousSort }: ReturnType<typeof dropOrder>) {
    if (isReadonlyPage(pageId)) return { conflict: () => false, restore: () => true }
    const changes: { id: Id, parentId: Id | null, before: number, after: number }[] = []
    const patches = new Map<Id, Partial<Rec>>()
    for (const [id, after] of positions) {
      const other = records.value[id]
      if (!other || id === moved || other.order === after || isReadonlyPage(other.pageId)) continue
      changes.push({ id, parentId: other.parentId, before: other.order, after })
      patches.set(id, { order: after })
    }
    if (patches.size) updateRecords(patches)
    if (previousSort) updateView(pageId, viewId, { sort: 'manual', sortProp: undefined, sortDir: undefined })

    function conflict() {
      return changes.some((change) => {
        const other = records.value[change.id]
        return !other || !!other.deletedAt || other.pageId !== pageId || other.parentId !== change.parentId || other.order !== change.after
      })
    }
    function restore() {
      const undoPatches = new Map<Id, Partial<Rec>>()
      for (const change of changes) undoPatches.set(change.id, { order: change.before })
      if (undoPatches.size) updateRecords(undoPatches)
      if (!previousSort) return true
      const page = pages.value[pageId]
      if (!page || (previousSort.sortProp && !page.props.some(p => p.id === previousSort.sortProp))) return false
      const current = page.views.find(v => v.id === viewId)
      if (current?.sort === 'manual' && !current.sortProp && !current.sortDir) {
        updateView(pageId, viewId, previousSort)
        return true
      }
      return current?.sort === previousSort.sort && current.sortProp === previousSort.sortProp && current.sortDir === previousSort.sortDir
    }
    return { conflict, restore }
  }

  /** A tree drop in a view: parent, group and manual order are one undoable action. */
  function placeTreeRecord(pageId: Id, viewId: Id, groups: Group[], id: Id, parentId: Id | null, groupKey: string, index: number, now: number) {
    const page = pages.value[pageId]
    const view = page?.views.find(v => v.id === viewId)
    const rec = records.value[id]
    const targetGroup = groups.find(g => g.key === groupKey)
    if (!page || !view || !rec || rec.pageId !== pageId || !targetGroup || !canPlaceSubtree(id, parentId)) return { ok: false as const, reason: 'invalid' as const }
    function rootOf(r: Rec): Rec | undefined {
      const seen = new Set<Id>()
      let current = r
      while (current.parentId) {
        if (seen.has(current.id)) return
        seen.add(current.id)
        const parent = records.value[current.parentId]
        if (!parent || parent.deletedAt || parent.pageId !== pageId) return
        current = parent
      }
      return current
    }
    const originalRoot = rootOf(rec)
    const sourceGroup = originalRoot && groups.find(g => g.records.some(r => r.id === originalRoot.id))
    const targetRoot = parentId ? rootOf(records.value[parentId]!) : undefined
    if (!sourceGroup || (parentId && (!targetRoot || !targetGroup.records.some(r => r.id === targetRoot.id)))) return { ok: false as const, reason: 'invalid' as const }
    if (view.groupBy === 'due' && groupRecords([rec], 'due', page, now)[0]?.key !== groupKey) return { ok: false as const, reason: 'due-group' as const }
    const prop = page.props.find(p => p.id === view.groupBy && p.type === 'select')
    if (sourceGroup.key !== groupKey && !prop && view.groupBy !== 'due') return { ok: false as const, reason: 'invalid' as const }
    const plan = dropOrder(view, groups, index)
    const orderOf = (r: Rec) => plan.positions.get(r.id) ?? r.order
    const siblings = (parentId ? subitemsOf(parentId) : targetGroup.records).filter(r => r.id !== id)
    const at = Math.max(0, Math.min(index, siblings.length))
    const before = siblings[at - 1]
    const after = siblings[at]
    // Child lists are always manual; visible roots take their current sorted order when the view becomes manual.
    const beforeOrder = before && (parentId ? before.order : orderOf(before))
    const afterOrder = after && (parentId ? after.order : orderOf(after))
    let order = 0
    if (beforeOrder !== undefined && afterOrder !== undefined) order = beforeOrder + (afterOrder - beforeOrder) / 2
    else if (beforeOrder !== undefined) order = beforeOrder + 1
    else if (afterOrder !== undefined) order = afterOrder - 1
    if (!Number.isFinite(order) || (beforeOrder !== undefined && order <= beforeOrder) || (afterOrder !== undefined && order >= afterOrder)) return { ok: false as const, reason: 'order-conflict' as const }
    const old = { parentId: rec.parentId, order: rec.order, hasGroup: !!prop && Object.hasOwn(rec.values, prop.id), group: prop ? rec.values[prop.id] : undefined }
    const oldOption = prop?.options?.some(option => option.id === old.group) ?? false
    const nextGroup = prop && (parentId === null || sourceGroup.key !== groupKey) ? (groupKey === 'none' ? null : groupKey) : undefined
    const changeGroup = !!prop && nextGroup !== undefined && (!old.hasGroup || old.group !== nextGroup)
    const ordering = applyDropOrder(pageId, viewId, id, plan)
    updateRecord(id, { parentId, order, ...(changeGroup && prop ? { values: { ...rec.values, [prop.id]: nextGroup! } } : {}) })
    const undoDepartment = changeGroup && prop ? teachDepartment(id, prop.id, old.group, nextGroup) : undefined
    const departmentVersion = changeGroup && prop && departmentProp(page)?.id === prop.id ? { stamp: page.updatedAt } : undefined
    let undone = false
    const undo = () => {
      if (undone) return 'restored' as const
      const current = records.value[id]
      if (!pages.value[pageId] || pages.value[pageId]?.deletedAt || !current || current.deletedAt || current.pageId !== pageId || current.parentId !== parentId || current.order !== order || !canPlaceSubtree(id, old.parentId)) return 'conflict' as const
      if (ordering.conflict()) return 'conflict' as const
      undone = true
      let partial = false
      let values: Rec['values'] | undefined
      const currentProp = prop && pages.value[pageId]?.props.find(p => p.id === prop.id && p.type === 'select')
      const optionKept = !oldOption || !!currentProp?.options?.some(option => option.id === old.group)
      const departmentUnchanged = !departmentVersion || pages.value[pageId]?.updatedAt === departmentVersion.stamp
      if (changeGroup && currentProp && optionKept && departmentUnchanged && current.values[currentProp.id] === nextGroup) {
        values = { ...current.values }
        if (old.hasGroup) values[currentProp.id] = old.group!
        else delete values[currentProp.id]
      } else if (changeGroup) partial = true
      updateRecord(id, { parentId: old.parentId, order: old.order, ...(values ? { values } : {}) })
      if (values) undoDepartment?.()
      if (!ordering.restore()) partial = true
      return partial ? 'partial' as const : 'restored' as const
    }
    return { ok: true as const, undo, manual: Boolean(plan.previousSort), into: sourceGroup.key !== groupKey ? targetGroup : null }
  }

  /**
   * Drag and Alt+↑/↓ (v22, Josh #3): puts a record at `index` of a group as `groups` show it. A view sorted by a
   * property turns «Вручную» first, the rows keeping the order they had on screen; a drop into another group of
   * a «Выбор» property sets that value. Returns the group it joined (null within its own), whether the sort
   * changed, and how to take it all back; null when it cannot go there. A null index only requests a column.
   */
  function placeRecord(
    pageId: Id,
    viewId: Id,
    groups: Group[],
    recId: Id,
    to: string,
    index: number | null,
    opts?: { propId?: Id, due?: Due | null, allowDueMove?: boolean }
  ) {
    const page = pages.value[pageId]
    const view = page?.views.find(v => v.id === viewId)
    const rec = records.value[recId]
    if (!page || !view || !rec || isReadonlyPage(pageId) || isReadonlyPage(rec.pageId)) return null
    const propId = opts?.propId ?? (view.groupBy && view.groupBy !== 'due' ? view.groupBy : undefined)
    const prop = propId ? page.props.find(p => p.id === propId && p.type === 'select') : undefined
    const allowDueMove = Boolean(opts?.allowDueMove && opts.due !== undefined)
    const plan = dropOrder(view, groups, index)

    // Equal-order tie protection: if target column has equal orders among neighbours in manual mode, normalize it cleanly
    const targetGroup = groups.find(g => g.key === to)
    if (!plan.previousSort && plan.index !== null && targetGroup) {
      const others = targetGroup.records.filter(r => r.id !== recId)
      const hasTie = others.some((r, i) => i > 0 && others[i - 1]!.order >= r.order)
      if (hasTie) {
        const base = others.reduce((m, r) => Math.min(m, r.order), 0)
        others.forEach((r, i) => plan.positions.set(r.id, base + i * 2))
      }
    }

    const orders = (r: Rec) => plan.positions.get(r.id) ?? r.order
    const place = dropPlace(groups, prop, rec, to, plan.index, orders, allowDueMove)
    if (!place) return null
    const dueChanged = Boolean(place.into && allowDueMove)
    const nextDue = dueChanged ? opts!.due! : rec.due
    const old = {
      parentId: rec.parentId,
      order: rec.order,
      hasGroup: !!prop && Object.hasOwn(rec.values, prop.id),
      group: prop ? rec.values[prop.id] : undefined,
      due: rec.due
    }
    const oldOption = prop?.options?.some(option => option.id === old.group) ?? false
    const nextGroup = place.into && prop ? place.values[prop.id] : undefined
    const ordering = applyDropOrder(pageId, viewId, recId, plan)
    updateRecord(recId, {
      order: place.order,
      values: place.values,
      ...(dueChanged ? { due: nextDue } : {})
    })
    const undoDepartment = place.into && prop ? teachDepartment(recId, prop.id, old.group, nextGroup) : undefined
    const departmentVersion = place.into && prop && departmentProp(page)?.id === prop.id ? { stamp: page.updatedAt } : undefined
    let undone = false
    const undo = () => {
      if (undone) return 'restored' as const
      const current = records.value[recId]
      if (!pages.value[pageId] || pages.value[pageId]?.deletedAt || !current || current.deletedAt || current.pageId !== pageId || current.parentId !== old.parentId || current.order !== place.order) return 'conflict' as const
      if (ordering.conflict()) return 'conflict' as const
      undone = true
      let partial = false
      let values: Rec['values'] | undefined
      let restoreDue = false
      const currentProp = prop && pages.value[pageId]?.props.find(p => p.id === prop.id && p.type === 'select')
      const optionKept = !oldOption || !!currentProp?.options?.some(option => option.id === old.group)
      const departmentUnchanged = !departmentVersion || pages.value[pageId]?.updatedAt === departmentVersion.stamp
      if (dueChanged) {
        if (JSON.stringify(current.due) === JSON.stringify(nextDue)) restoreDue = true
        else partial = true
      } else if (place.into && currentProp && optionKept && departmentUnchanged && current.values[currentProp.id] === nextGroup) {
        values = { ...current.values }
        if (old.hasGroup) values[currentProp.id] = old.group!
        else delete values[currentProp.id]
      } else if (place.into) partial = true
      updateRecord(recId, {
        order: old.order,
        ...(values ? { values } : {}),
        ...(restoreDue ? { due: old.due } : {})
      })
      if (values) undoDepartment?.()
      if (!ordering.restore()) partial = true
      return partial ? 'partial' as const : 'restored' as const
    }
    return { into: place.into, manual: Boolean(plan.previousSort), undo }
  }

  return {
    placeHomePage,
    canPlaceSubtree,
    placeSubtree,
    placeTreeRecord,
    placeRecord
  }
}
