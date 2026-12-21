import type { Id, Page, Rec } from './types'
import type { Learned } from './rules'
import { stems } from './text'
import { topOrder } from './views'

/** Plan a checked selection against the same snapshot used to validate the move. */
export function planMove(selected: Rec[][], destination: Page | Map<Id, Id>, rows: Record<Id, Rec>, hosts: Record<Id, Page>, words: Learned) {
  const triage = destination instanceof Map
  const moves = selected.map(branch => ({ branch, to: triage ? hosts[destination.get(branch[0]!.id)!]! : destination }))
    .filter(({ branch, to }) => branch[0]!.pageId !== to.id)
  if (!moves.length) return

  // Gather live roots once, even when the selection goes to several pages.
  const roots = new Map<Id, Rec[]>()
  for (const { to } of moves) roots.set(to.id, [])
  for (const row of Object.values(rows)) {
    if (!row.parentId && !row.deletedAt) roots.get(row.pageId)?.push(row)
  }

  // Triage prepends one branch at a time (even A → B → A). A single picker
  // prepends the entire block. Learn in selection order in either case.
  const orders = new Map<Id, number>()
  let learned: Learned | undefined
  const updates = moves.flatMap(({ branch, to }, i) => {
    const order = orders.get(to.id) ?? topOrder(roots.get(to.id)!)
    orders.set(to.id, triage ? order - 1 : order)
    if (to.kind === 'page') {
      learned ??= { ...words }
      for (const stem of stems(branch[0]!.text)) learned[stem] = to.id
    }
    return moveBranch(branch, hosts, to, triage ? order : order - moves.length + i + 1)
  })
  return { page: moves[0]!.to, moving: moves.map(m => m.branch), updates, words: learned ?? words }
}

/** Preserve matching properties and drop incompatible stock bindings on every level. */
function moveBranch(branch: Rec[], hosts: Record<Id, Page>, target: Page, order: number) {
  const pageId = target.id
  const targetStockIds = new Set((target.stocks ?? []).flatMap(s => [s.amountProp, s.normProp]))
  return branch.map((record, index): Rec => {
    const from = hosts[record.pageId]
    const values: Rec['values'] = { ...record.values }
    const matchedStockIds = new Set(
      (from?.stocks ?? [])
        .filter(s => (target.stocks ?? []).some(t => t.amountProp === s.amountProp && t.normProp === s.normProp))
        .flatMap(s => [s.amountProp, s.normProp])
    )
    const sameStock = (propId: Id) => matchedStockIds.has(propId)
    const sourceStockIds = new Set([
      ...(from?.stocks ?? []).flatMap(s => [s.amountProp, s.normProp]),
      ...Object.keys(record.stockUnits ?? {}),
      ...Object.keys(record.stockBuy ?? {})
    ])
    let changedValues = false
    let clearStockMeta = false
    if (from?.id !== target.id) {
      for (const propId of sourceStockIds) {
        if (!sameStock(propId) && propId in values) {
          delete values[propId]
          changedValues = true
        }
      }
      if ((record.stockUnits && Object.keys(record.stockUnits).some(k => !sameStock(k)))
        || (record.stockBuy && Object.keys(record.stockBuy).some(k => !sameStock(k)))) {
        clearStockMeta = true
      }
    }
    for (const [propId, value] of Object.entries(record.values)) {
      if (sourceStockIds.has(propId)) continue
      const prop = from?.props.find(p => p.id === propId)
      const to = prop && target.props.find(p => !targetStockIds.has(p.id) && p.name === prop.name && p.type === prop.type)
      if (!prop || !to) continue
      if (prop.type === 'select') {
        if (to.id === propId && to.options?.some(o => o.id === value)) continue
        const srcName = prop.options?.find(option => option.id === value)?.name
        const mapped = srcName
          ? (to.options?.find(o => o.name === srcName) ?? to.options?.find(o => o.name.toLowerCase() === srcName.toLowerCase()))?.id
          : undefined
        if (mapped === undefined || (to.id !== propId && to.id in values)) continue
        values[to.id] = mapped
        changedValues = true
        continue
      }
      // Never overwrite an existing value belonging to another source property.
      if (to.id in values) continue
      values[to.id] = value
      changedValues = true
    }
    const nextUnits = clearStockMeta && record.stockUnits
      ? Object.fromEntries(Object.entries(record.stockUnits).filter(([k]) => sameStock(k)))
      : undefined
    const nextBuy = clearStockMeta && record.stockBuy
      ? Object.fromEntries(Object.entries(record.stockBuy).filter(([k]) => sameStock(k)))
      : undefined
    return {
      ...record,
      pageId,
      ...(index === 0 ? { order, tags: [], guesses: undefined, parentId: null } : {}),
      ...(changedValues ? { values } : {}),
      ...(clearStockMeta ? { stockUnits: nextUnits && Object.keys(nextUnits).length ? nextUnits : undefined, stockBuy: nextBuy && Object.keys(nextBuy).length ? nextBuy : undefined } : {})
    }
  })
}
