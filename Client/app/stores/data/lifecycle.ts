// Record completion/leaving state, bulk due/done actions, trash, restore, and permanent purge for useDataStore.
// Zero db/* imports: all persistence flows through structural callbacks from stores/data.ts.
import { ref, type ComputedRef, type Ref } from 'vue'
import type { Due, Id, Page, Rec, StockConfig } from '~/domain/types'
import type { Learned } from '~/domain/rules'
import type { SyncKind } from '~/domain/bucket'
import type { ImportData } from '~/domain/importUndo'
import { nextRepeatDate } from '~/domain/dates'
import { purchaseStock } from '~/domain/stock'
import { addLeaving, doneIn, leavingWithStock, withoutLeaving, type Leaving } from '~/domain/views'
import { recordDepth } from '~/domain/tree'
import {
  clonePlain, purchaseFields, same, tick, undoPurchase,
  type BatchWriter, type Purchase, type Staged, type SyncEntity, type Tick
} from './helpers'
import type { RecordChange, UndoField } from './move'

const TRASH_DAYS = 30

/** How long a ticked row stays in its list before it leaves (Josh 28 Oct, 12) */
export const LEAVE_MS = 1500

export type TrashItem = { kind: 'page', page: Page, at: number } | { kind: 'record', rec: Rec, at: number }

export interface LifecycleActionsContext {
  pages: Ref<Record<Id, Page>>
  records: Ref<Record<Id, Rec>>
  storedRecords: ComputedRef<Record<Id, Rec>>
  waiting: Ref<Record<Id, Rec | null>>
  inbox: ComputedRef<Page>
  recordsOf: (pageId: Id) => Rec[]
  descendants: (ids: Id[], source?: Record<Id, Rec>) => Rec[]
  hasStorage: () => boolean
  getDatasetId: () => string | undefined
  updateRecord: (id: Id, patch: Partial<Rec>) => void
  updateRecords: (patches: Map<Id, Partial<Rec>>) => void
  editable: (r: Rec | undefined) => r is Rec
  undoFields: (changes: Map<Id, UndoField>) => () => Promise<boolean>
  prepareRecordChange: (ids: Id[], change: RecordChange, scope: 'fields' | 'delete' | 'move' | { pageId: Id, action: 'edit' | 'undo' }) => () => Promise<boolean>
  drop: (kind: SyncKind, ids: Id[], writer?: BatchWriter | null, batch?: Pick<Staged, 'gone' | 'meta' | 'publish'>) => void
  onPurgePages: (ids: Id[], writer?: BatchWriter | null, batch?: Pick<Staged, 'meta' | 'shares' | 'shareState'>) => void
  take: (kind: SyncKind, id: Id, value: SyncEntity | undefined) => void
  datasetBatch: <T>(
    expected: string | undefined,
    apply: (here: ImportData, batch: Staged) => { result: T, learned: Learned },
    opts?: { readMarks?: boolean }
  ) => Promise<T>
  isReadonlyPage: (id: Id) => boolean
}

export function createLifecycleActions(ctx: LifecycleActionsContext) {
  const {
    pages, records, storedRecords, waiting, inbox, recordsOf, descendants,
    hasStorage, getDatasetId, updateRecord, updateRecords, editable, undoFields,
    prepareRecordChange, drop, onPurgePages, take, datasetBatch, isReadonlyPage
  } = ctx

  function changeDue(r: Rec, due: Due | null, tickPatch?: Tick): UndoField {
    const before = clonePlain(r.due)
    const after = clonePlain(due)
    updateRecord(r.id, { ...tickPatch, due: clonePlain(due) })
    return current => same(current.due, after) ? { due: before } : undefined
  }

  function bulkSetDue(targets: Rec[], due: Due | null) {
    const patches = new Map<Id, Partial<Rec>>()
    const changes = new Map<Id, UndoField>()
    for (const r of targets) {
      if (isReadonlyPage(r.pageId)) continue
      const next = due && !due.time && !due.repeat ? { ...r.due, date: due.date } : due
      const before = clonePlain(r.due)
      const after = clonePlain(next)
      patches.set(r.id, { due: clonePlain(next) })
      changes.set(r.id, current => same(current.due, after) ? { due: before } : undefined)
    }
    updateRecords(patches)
    return undoFields(changes)
  }

  function bulkToggleDone(targets: Rec[], markDone: boolean, stock?: StockConfig) {
    const ts = Date.now()
    const patches = new Map<Id, Partial<Rec>>()
    const changes = new Map<Id, UndoField>()
    for (const r of targets) {
      if (isReadonlyPage(r.pageId)) continue
      if (markDone && !r.parentId && stock && typeof r.values[stock.amountProp] === 'number') {
        const next = purchaseStock(r, stock, ts)
        if (!next) continue
        const before = purchaseFields(r)
        const after = purchaseFields(next)
        const { amountProp } = stock
        patches.set(r.id, { ...tick(next), values: next.values, stockBuy: next.stockBuy })
        changes.set(r.id, current => current.pageId === before.pageId && !current.parentId
          ? undoPurchase(current, before, after, amountProp)
          : undefined)
      } else if (markDone && r.due?.repeat) {
        const next = { ...r.due, date: nextRepeatDate(r.due, ts) }
        const before = clonePlain(r.due)
        const after = clonePlain(next)
        patches.set(r.id, { due: clonePlain(next) })
        changes.set(r.id, current => same(current.due, after) ? { due: before } : undefined)
      } else {
        const before = tick(r)
        const after = markDone ? { done: true, doneAt: ts, tickedAt: ts } : { done: false, doneAt: undefined, tickedAt: undefined }
        patches.set(r.id, after)
        changes.set(r.id, current => same(tick(current), after) ? before : undefined)
      }
    }
    updateRecords(patches)
    return { applied: changes.size, undo: undoFields(changes) }
  }

  /**
   * Rows a tick is taking out of their list (Josh 28 Oct, 12): struck at once, they leave after LEAVE_MS (the last 0.2 s
   * a fade); a second tap before that takes the tick back and the row stays. Kept for this tab only, never saved
   */
  const leaving = ref<Leaving>({})
  const leaveTimers = new Map<Id, ReturnType<typeof setTimeout>>()
  const purchases = new Map<Id, {
    pageId: Id
    viewId: Id
    amountProp: Id
    before: Purchase
    after: Purchase
  }>()
  type RepeatUndo = () => Promise<boolean>
  const repeats = new Map<Id, RepeatUndo>()
  let startupPurge = false

  function toggleDone(id: Id, context?: { pageId: Id, viewId: Id }):
    | 'invalid-norm' | 'conflict' | undefined
    | { kind: 'repeated', next: Due, undo: RepeatUndo }
    | { kind: 'undoRepeat', result: Promise<boolean>, undo: RepeatUndo } {
    const rec = records.value[id]
    if (!rec || isReadonlyPage(rec.pageId)) return
    const pendingRepeat = repeats.get(id)
    if (pendingRepeat) return { kind: 'undoRepeat', result: pendingRepeat(), undo: pendingRepeat }
    const pending = purchases.get(id)
    if (pending && context?.pageId === pending.pageId && context.viewId === pending.viewId) {
      const { before, after, amountProp } = pending
      if (rec.deletedAt || rec.pageId !== pending.pageId || rec.parentId || id in waiting.value) return 'conflict'
      const patch = undoPurchase(rec, before, after, amountProp)
      if (!patch) return 'conflict'
      clearTimeout(leaveTimers.get(id))
      leaveTimers.delete(id)
      purchases.delete(id)
      leaving.value = withoutLeaving(leaving.value, id)
      updateRecord(id, patch)
      return
    }

    const page = context && pages.value[context.pageId]
    const view = page?.views.find(v => v.id === context?.viewId)
    if (context && !view) return
    const configs = view ? page?.stocks?.filter(s => s.buyViewId === view.id && s.amountProp === view.stock?.amountProp && s.normProp === view.stock?.normProp) ?? [] : []
    const candidate = page && !page.deletedAt && page.kind === 'page' && rec.pageId === page.id && !rec.deletedAt && !rec.parentId
      && view?.stock?.mode === 'buy' && (!view.from || view.from === 'self') && configs.length === 1
      ? configs[0]
      : undefined
    const relevant = candidate && page?.stocks?.filter(s => s.amountProp === candidate.amountProp || s.normProp === candidate.amountProp
      || s.amountProp === candidate.normProp || s.normProp === candidate.normProp)
    const amounts = page?.props.filter(p => p.id === candidate?.amountProp) ?? []
    const norms = page?.props.filter(p => p.id === candidate?.normProp) ?? []
    const stock = candidate && candidate.amountProp !== candidate.normProp && relevant?.length === 1 && amounts.length === 1
      && norms.length === 1 && amounts[0]?.type === 'number' && amounts[0].normProp === candidate.normProp && norms[0]?.type === 'number'
      ? candidate
      : undefined
    const amount = stock && rec.values[stock.amountProp]
    const tracked = amount !== undefined && amount !== null && amount !== ''
    const now = Date.now()
    const bought = stock && tracked && !rec.done && !(id in leaving.value) ? purchaseStock(rec, stock, now) : undefined
    if (stock && tracked && !rec.done && !(id in leaving.value)) {
      if (id in waiting.value) return 'conflict'
      if (!bought) return 'invalid-norm'
    }
    const recurring = !bought && !rec.done && !(id in leaving.value) && !!rec.due?.repeat
    clearTimeout(leaveTimers.get(id))
    leaveTimers.delete(id)
    purchases.delete(id)
    repeats.delete(id)
    if (recurring && rec.due) {
      const next = { ...rec.due, date: nextRepeatDate(rec.due, now) }
      const restore = undoFields(new Map([[id, changeDue(rec, next, { done: false, doneAt: undefined, tickedAt: now })]]))
      const finish = () => {
        if (repeats.get(id) !== undo) return
        clearTimeout(leaveTimers.get(id))
        leaveTimers.delete(id)
        repeats.delete(id)
        leaving.value = withoutLeaving(leaving.value, id)
      }
      const undo = () => {
        finish()
        return restore()
      }
      repeats.set(id, undo)
      leaving.value = addLeaving(leaving.value, id, false)
      leaveTimers.set(id, setTimeout(finish, LEAVE_MS))
      return { kind: 'repeated', next, undo }
    }
    if (id in leaving.value) {
      leaving.value = withoutLeaving(leaving.value, id)
    } else {
      leaving.value = addLeaving(leaving.value, id, rec.done)
      if (bought && stock) leaving.value = leavingWithStock(leaving.value, id, rec, stock.amountProp)
      leaveTimers.set(id, setTimeout(() => {
        leaveTimers.delete(id)
        purchases.delete(id)
        repeats.delete(id)
        leaving.value = withoutLeaving(leaving.value, id)
      }, LEAVE_MS))
    }
    if (bought && stock && context) {
      const before = purchaseFields(rec)
      const patch: Partial<Rec> = { done: bought.done, doneAt: bought.doneAt, tickedAt: bought.tickedAt, values: bought.values }
      if (rec.stockBuy && stock.amountProp in rec.stockBuy) patch.stockBuy = bought.stockBuy
      updateRecord(id, patch)
      purchases.set(id, { ...context, amountProp: stock.amountProp, before, after: purchaseFields(rec) })
    } else updateRecord(id, rec.done ? { done: false, doneAt: undefined, tickedAt: now } : { done: true, doneAt: now, tickedAt: now })
  }

  function removeRecords(ids: Id[]) {
    let now = Date.now()
    const used = new Set(Object.values(records.value).map(r => r.deletedAt).filter((at): at is number => !!at))
    while (used.has(now)) now++
    const removed = descendants(ids).filter(r => !r.deletedAt && !isReadonlyPage(r.pageId)).map(r => r.id)
    updateRecords(new Map(removed.map(id => [id, { deletedAt: now }])))
    return prepareRecordChange(removed, (rows, hosts) => {
      const restore = new Set(removed.filter(id => editable(rows[id]) && rows[id]?.deletedAt === now))
      const fallback = Object.values(hosts).find(p => p.kind === 'inbox' && !p.deletedAt)
      const home = (r: Rec) => hosts[r.pageId] && !hosts[r.pageId]!.deletedAt ? r.pageId : fallback?.id
      const updates: Rec[] = []
      for (const id of restore) {
        const r = rows[id]!
        const pageId = home(r)
        if (!pageId) continue
        const parent = r.parentId && rows[r.parentId]
        const attached = parent && (restore.has(parent.id) ? home(parent) : !parent.deletedAt && parent.pageId) === pageId
        updates.push({ ...r, deletedAt: null, pageId, parentId: attached ? r.parentId : null })
      }
      return { updates }
    }, 'delete')
  }

  function restoreRecords(ids: Id[]) {
    const picked = new Set(ids)
    const roots = [...picked].filter((id) => {
      const rec = records.value[id]
      if (!rec?.deletedAt) return false
      const host = pages.value[rec.pageId]
      if (host && !host.deletedAt && isReadonlyPage(rec.pageId)) return false
      const seen = new Set<Id>([id])
      let p = rec.parentId
      while (p && !seen.has(p)) {
        seen.add(p)
        if (picked.has(p) && records.value[p]?.deletedAt === rec.deletedAt) return false
        p = records.value[p]?.parentId ?? null
      }
      return true
    }).sort((a, b) => recordDepth(records.value, a) - recordDepth(records.value, b))

    const patches = new Map<Id, Partial<Rec>>()
    for (const id of roots) {
      const rec = records.value[id]
      if (!rec || patches.has(id)) continue
      const at = rec.deletedAt
      if (!at) continue
      const host = pages.value[rec.pageId]
      const targetPageId = host && !host.deletedAt ? rec.pageId : inbox.value.id
      const rehomed = targetPageId !== rec.pageId
      const parentRec = rec.parentId ? records.value[rec.parentId] : undefined
      const parentAlive = !!parentRec && (!parentRec.deletedAt || patches.has(parentRec.id)) && !rehomed
      for (const child of descendants([id])) {
        if (child.deletedAt !== at || patches.has(child.id)) continue
        const patch: Partial<Rec> = { deletedAt: null }
        if (rehomed) patch.pageId = targetPageId
        if (child.id === id && rec.parentId && !parentAlive) patch.parentId = null
        patches.set(child.id, patch)
      }
    }
    updateRecords(patches)
  }

  /** «Очистить купленное» (v22, N9): the ticked records a view shows go to Корзина at once, and «Отменить» brings them back */
  function clearDone(pageId: Id, viewId: Id) {
    const page = pages.value[pageId]
    const view = page?.views.find(v => v.id === viewId)
    const ids = page && view ? doneIn(recordsOf(pageId), view, page, leaving.value).map(r => r.id) : []
    return clearDoneIds(ids)
  }

  /** Clears a specific list of ticked records (used by the inline collapsible «Сделано» / «Куплено» section). */
  function clearDoneIds(ids: Id[]) {
    const valid = ids.filter((id) => {
      const row = records.value[id]
      return row?.done && !row.deletedAt && !isReadonlyPage(row.pageId)
    })
    return { count: valid.length, undo: removeRecords(valid) }
  }

  /** Gone for good: used by «Отменить» in a receipt and by automatic expiry */
  function purgeRecords(ids: Id[], writer?: BatchWriter) {
    if (!ids.length) return
    const rows = storedRecords.value
    const all = new Set([...ids, ...descendants(ids, rows).map(r => r.id)])
    const purge = [...all].filter((id) => {
      const row = rows[id]
      return !row || !pages.value[row.pageId] || !isReadonlyPage(row.pageId)
    })
    for (const id of purge) delete records.value[id]
    if (purge.length) drop('records', purge, writer)
  }

  function purgePages(ids: Id[], writer?: BatchWriter) {
    if (!ids.length) return
    const recs = Object.values(storedRecords.value).filter(r => ids.includes(r.pageId)).map(r => r.id)
    onPurgePages(ids, writer)
    for (const id of ids) delete pages.value[id]
    drop('pages', ids, writer)
    purgeRecords(recs, writer)
  }

  /** The question covers only this snapshot, including nested and separately deleted children. */
  function preparePurge(item: TrashItem | 'all') {
    const dataset = getDatasetId()
    function scope(hosts: Record<Id, Page>, rows: Record<Id, Rec>) {
      const removed = Object.values(hosts).filter(p => p.deletedAt && (
        (item === 'all' && p.kind !== 'template')
        || (item !== 'all' && item.kind === 'page' && p.id === item.page.id && p.deletedAt === item.at)
      ))
      const pageIds = new Set(removed.map(p => p.id))
      const roots = Object.values(rows).filter(r => pageIds.has(r.pageId) || (r.deletedAt && !isReadonlyPage(r.pageId) && (item === 'all'
        || (item.kind === 'record' && r.id === item.rec.id && r.deletedAt === item.at
          && hosts[r.pageId] && !hosts[r.pageId]?.deletedAt))))
      return {
        pages: Object.fromEntries(removed.map(p => [p.id, p])),
        records: Object.fromEntries(descendants(roots.map(r => r.id), rows).map(r => [r.id, r]))
      }
    }
    const expected = clonePlain(scope(pages.value, records.value))
    const pageIds = Object.keys(expected.pages)
    const recordIds = Object.keys(expected.records)
    return async () => {
      if ((!pageIds.length && !recordIds.length) || dataset !== getDatasetId() || !same(expected, scope(pages.value, records.value))) return false
      if (!hasStorage()) {
        purgePages(pageIds)
        purgeRecords(recordIds.filter(id => records.value[id]))
        return true
      }
      return datasetBatch(dataset, (here, batch) => {
        const hosts = Object.fromEntries(here.pages.map(p => [p.id, p]))
        const rows = Object.fromEntries(here.records.map(r => [r.id, r]))
        const current = scope(hosts, rows)
        if (!same(expected, current)) {
          // A delayed tab signal should not leave the next confirmation looking at stale rows.
          const affected = new Set([...pageIds, ...Object.keys(current.pages)])
          for (const id of new Set([...recordIds, ...Object.keys(current.records)])) {
            const row = rows[id]
            if (row) affected.add(row.pageId)
            if (!(id in waiting.value) && !same(records.value[id], row)) take('records', id, row)
          }
          for (const id of affected) if (!same(pages.value[id], hosts[id])) take('pages', id, hosts[id])
          return { result: false, learned: here.learned }
        }
        drop('pages', pageIds, batch.writer, batch)
        if (pageIds.length) onPurgePages(pageIds, batch.writer, batch)
        drop('records', recordIds, batch.writer, batch)
        return { result: true, learned: here.learned }
      })
    }
  }

  /** One startup cleanup, deferred for connected browsers until the first successful bucket read. */
  function purgeOld(writer?: BatchWriter) {
    if (!startupPurge) return false
    startupPurge = false
    const limit = Date.now() - TRASH_DAYS * 86400000
    const pagesDue = Object.values(pages.value).filter(p => p.deletedAt && p.deletedAt < limit)
    purgePages(pagesDue.map(p => p.id), writer)
    const recordsDue = Object.values(storedRecords.value).filter(r => r.deletedAt && r.deletedAt < limit && !isReadonlyPage(r.pageId))
    purgeRecords(recordsDue.map(r => r.id), writer)
    return pagesDue.length > 0 || recordsDue.length > 0
  }

  function armStartupPurge() {
    startupPurge = true
  }

  function reset() {
    startupPurge = false
    for (const timer of leaveTimers.values()) clearTimeout(timer)
    leaveTimers.clear()
    purchases.clear()
    repeats.clear()
    leaving.value = {}
  }

  return {
    leaving,
    bulkSetDue,
    bulkToggleDone,
    toggleDone,
    removeRecords,
    restoreRecords,
    clearDone,
    clearDoneIds,
    purgeRecords,
    purgePages,
    preparePurge,
    purgeOld,
    // Internal store hooks
    armStartupPurge,
    reset
  }
}
