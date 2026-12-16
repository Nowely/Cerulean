import { shallowRef, watch } from 'vue'
import type { Id, Page, Rec, ViewDef } from '~/domain/types'
import { useDataStore } from '~/stores/data'

/** Filter and sort by the pre-edit record until its last stepper closes. Render live values throughout. */
export function useStockSessions(props: { page: Page, view: ViewDef, selecting?: boolean }) {
  const data = useDataStore()
  const stockSessions = shallowRef(new Map<Id, { snapshot: Rec, count: number }>())
  function stockOpen(id: Id, open: boolean) {
    const sessions = new Map(stockSessions.value)
    const current = sessions.get(id)
    if (open) {
      const rec = data.records[id]
      if (!rec) return
      if (current) sessions.set(id, { ...current, count: current.count + 1 })
      else sessions.set(id, {
        snapshot: { ...rec, values: { ...rec.values }, tags: [...rec.tags], due: rec.due && { ...rec.due }, stockBuy: rec.stockBuy && { ...rec.stockBuy } }, count: 1
      })
    } else if (current && current.count > 1) sessions.set(id, { ...current, count: current.count - 1 })
    else sessions.delete(id)
    stockSessions.value = sessions
  }
  watch([() => props.page.id, () => props.view.id, () => props.selecting], () => {
    stockSessions.value = new Map()
  }, { flush: 'sync' })
  function stockRecords(records: Rec[]) {
    return stockSessions.value.size ? records.map(r => stockSessions.value.get(r.id)?.snapshot ?? r) : records
  }
  function liveRecords(records: Rec[]) {
    return stockSessions.value.size ? records.map(r => data.records[r.id] ?? r) : records
  }
  return { stockSessions, stockOpen, stockRecords, liveRecords }
}
