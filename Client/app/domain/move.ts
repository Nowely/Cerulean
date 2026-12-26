import type { Id, Page, PropDef, Rec } from './types'
import type { Learned } from './rules'
import { stems } from './text'
import { indexMoveProperties } from './props'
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
  const conflicts = new Set<string>()
  const linkedProps = moves.some(m => m.branch.some(r => r.valueOrigins)) ? indexMoveProperties(Object.values(hosts)) : undefined
  let learned: Learned | undefined
  const updates = moves.flatMap(({ branch, to }, i) => {
    const order = orders.get(to.id) ?? topOrder(roots.get(to.id)!)
    orders.set(to.id, triage ? order - 1 : order)
    if (to.kind === 'page') {
      learned ??= { ...words }
      for (const stem of stems(branch[0]!.text)) learned[stem] = to.id
    }
    return moveBranch(branch, hosts, linkedProps, to, triage ? order : order - moves.length + i + 1, conflicts)
  })
  return { page: moves[0]!.to, moving: moves.map(m => m.branch), updates, words: learned ?? words, conflicts }
}

function matchingOption(prop: PropDef, to: PropDef, value: Rec['values'][Id]) {
  if (prop.id === to.id && to.options?.some(o => o.id === value)) return value
  const name = prop.options?.find(o => o.id === value)?.name
  if (!name) return
  const exact = to.options?.filter(o => o.name === name)
  const matches = exact?.length ? exact : to.options?.filter(o => o.name.toLowerCase() === name.toLowerCase())
  return matches?.length === 1 ? matches[0]!.id : undefined
}

function copyValue(values: Rec['values'], prop: PropDef, to: PropDef, value: Rec['values'][Id] | undefined) {
  if (to.type !== prop.type || (to.unit ?? '') !== (prop.unit ?? '')) return false
  if (value === undefined) {
    delete values[to.id]
    return true
  }
  const mapped = prop.type === 'select' && value !== null ? matchingOption(prop, to, value) : value
  if (mapped === undefined) return false
  values[to.id] = mapped
  return true
}

/** Refresh linked values when leaving their editor, even if the next page has no such field. */
function moveValues(record: Rec, source: PropDef[], target: PropDef[], linkedProps: ReturnType<typeof indexMoveProperties> | undefined, conflicts: Set<string>) {
  const values = { ...record.values }
  const origins = { ...record.valueOrigins }
  const links = Object.entries(origins)
  for (const prop of source) {
    const value = record.values[prop.id]
    const origin = record.valueOrigins?.[prop.id] ?? prop.id
    const copies = links.filter(([, root]) => root === origin).map(([id]) => id)
    if (copies.length) {
      // Rebase on this field. Incompatible copies keep their values and become independent in both directions.
      delete origins[prop.id]
      if (origin !== prop.id) copies.push(origin)
      for (const id of copies) {
        if (id === prop.id) continue
        const sibling = linkedProps?.get(id)?.prop
        if (sibling && copyValue(values, prop, sibling, value)) origins[id] = prop.id
        else {
          delete origins[id]
          if (target.some(p => p.id === id)) conflicts.add(prop.name)
        }
      }
    }
    if (value === undefined) continue
    const shared = target.find(p => p.id === prop.id)
    if (shared) {
      if (!copyValue(values, prop, shared, value)) conflicts.add(prop.name)
      continue
    }
    if (target.some(p => copies.includes(p.id))) continue
    const matches = (p: PropDef) => p.name === prop.name && p.type === prop.type
    const candidates = target.filter(matches)
    const to = candidates[0]
    if (!to) continue
    if (candidates.length > 1 || to.id in values || to.id in origins || source.some(p => p.id !== prop.id && matches(p))
      || !copyValue(values, prop, to, value)) {
      conflicts.add(prop.name)
      continue
    }
    origins[to.id] = prop.id
  }
  return { values, valueOrigins: Object.keys(origins).length ? origins : undefined }
}

/** Preserve matching properties and drop incompatible stock bindings on every level. */
function moveBranch(branch: Rec[], hosts: Record<Id, Page>, linkedProps: ReturnType<typeof indexMoveProperties> | undefined, target: Page, order: number, conflicts: Set<string>) {
  const pageId = target.id
  const targetStockIds = new Set((target.stocks ?? []).flatMap(s => [s.amountProp, s.normProp]))
  const targetProps = target.props.filter(p => !targetStockIds.has(p.id))
  return branch.map((record, index): Rec => {
    const from = hosts[record.pageId]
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
    const sourceProps = from?.props.filter(p => !sourceStockIds.has(p.id)) ?? []
    const fields = moveValues(record, sourceProps, targetProps, linkedProps, conflicts)
    let clearStockMeta = false
    if (from?.id !== target.id) {
      for (const propId of sourceStockIds) {
        if (!sameStock(propId)) delete fields.values[propId]
      }
      if ((record.stockUnits && Object.keys(record.stockUnits).some(k => !sameStock(k)))
        || (record.stockBuy && Object.keys(record.stockBuy).some(k => !sameStock(k)))) {
        clearStockMeta = true
      }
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
      ...fields,
      ...(clearStockMeta ? { stockUnits: nextUnits && Object.keys(nextUnits).length ? nextUnits : undefined, stockBuy: nextBuy && Object.keys(nextBuy).length ? nextBuy : undefined } : {})
    }
  })
}
