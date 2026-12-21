// Pure state, comparison, tree-walk, and purchase-undo helpers shared across stores/data.ts and its submodules.
// Zero db/* imports so the single persistence boundary in stores/data.ts remains intact.
import type { Id, Rec } from '~/domain/types'

/** Fields that can change in another tab without anything to show on the record's page (the sync stamp among them) */
export const QUIET_FIELDS = new Set(['openedAt', 'order', 'updatedAt'])

/** Plain JSON clone suitable for snapshotting reactive objects without touching db/idb. */
export function clonePlain<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T
}

/** Same plain data, whatever the key order (a stored copy and Object.assign order keys differently) */
export function same(a: unknown, b: unknown, top = false): boolean {
  if (a === b) return true
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false
  const x = a as Record<string, unknown>
  const y = b as Record<string, unknown>
  let count = 0
  for (const k of Object.keys(x)) {
    if (x[k] === undefined || (top && QUIET_FIELDS.has(k))) continue
    if (!same(x[k], y[k])) return false
    count++
  }
  for (const k of Object.keys(y)) {
    if (y[k] !== undefined && !(top && QUIET_FIELDS.has(k))) count--
  }
  return count === 0
}

/** Another tab's version goes into the object already on screen, so whatever holds that object keeps it */
export function refill<T extends object>(here: T, value: T) {
  for (const k of Object.keys(here)) if (!(k in value)) delete (here as Record<string, unknown>)[k]
  Object.assign(here, value)
}

export function into<T extends { id: Id }>(map: Record<Id, T>, id: Id, value: T | undefined) {
  const here = map[id]
  if (!value) delete map[id]
  else if (here) refill(here, value)
  else map[id] = value
}

/** Settings that follow the person to other devices (sync): every one but the connection and the keeping fields */
export const LOCAL_SETTINGS = new Set<string>([
  'provider', 'apiKey', 'baseUrl', 'modelId', 'keyState', 'copiedAt', 'copyHiddenAt', 'startedAt', 'persistAsked'
])

/** Only fold the sample branches at creation. Reopening respects the user’s choice. */
export function quickStartFolds(records: Rec[]): string[] {
  return [...new Set(records.flatMap(r => r.parentId ? ['record:' + r.parentId] : []))]
}

/** On a computer «Быстрый старт» points to the list on the right. */
export const madeOnDesk = () => typeof window !== 'undefined' && !!window.matchMedia?.('(min-width: 56.25rem)').matches

/** Unlike byParent, include trash. Build once when inspecting multiple branches. */
export function allChildren(source: Record<Id, Rec>): Map<Id, Rec[]> {
  const children = new Map<Id, Rec[]>()
  for (const rec of Object.values(source)) {
    if (!rec.parentId) continue
    const list = children.get(rec.parentId) ?? []
    list.push(rec)
    children.set(rec.parentId, list)
  }
  return children
}

/** Walk all descendants, including trash, independently of object insertion order. */
export function descendantsOf(ids: Id[], source: Record<Id, Rec>, children: Map<Id, Rec[]>): Rec[] {
  const seen = new Set<Id>()
  const result: Rec[] = []
  const queue = [...ids]
  for (let i = 0; i < queue.length; i++) {
    const id = queue[i]!
    if (seen.has(id)) continue
    seen.add(id)
    const rec = source[id]
    if (!rec) continue
    result.push(rec)
    for (const child of children.get(id) ?? []) queue.push(child.id)
  }
  return result
}

export type Tick = Pick<Rec, 'done' | 'doneAt' | 'tickedAt'>

export function tick({ done, doneAt, tickedAt }: Tick): Tick {
  return { done, doneAt, tickedAt }
}

export function purchaseFields(r: Rec) {
  return { ...tick(r), pageId: r.pageId, values: { ...r.values }, stockBuy: r.stockBuy && { ...r.stockBuy } }
}

export type Purchase = ReturnType<typeof purchaseFields>

export function undoPurchase(rec: Rec, before: Purchase, after: Purchase, amountProp: Id): Partial<Rec> | undefined {
  const changed = (key: 'done' | 'doneAt' | 'tickedAt') => !Object.is(before[key], after[key])
  const amountChanged = !Object.is(before.values[amountProp], after.values[amountProp]) || (amountProp in before.values) !== (amountProp in after.values)
  const buyChanged = (amountProp in (before.stockBuy ?? {})) !== (amountProp in (after.stockBuy ?? {}))
    || !Object.is(before.stockBuy?.[amountProp], after.stockBuy?.[amountProp])
  if ((['done', 'doneAt', 'tickedAt'] as const).some(key => changed(key) && !Object.is(rec[key], after[key]))
    || (amountChanged && (!Object.is(rec.values[amountProp], after.values[amountProp]) || (amountProp in rec.values) !== (amountProp in after.values)))
    || (buyChanged && (!Object.is(rec.stockBuy?.[amountProp], after.stockBuy?.[amountProp]) || (amountProp in (rec.stockBuy ?? {})) !== (amountProp in (after.stockBuy ?? {}))))) {
    return undefined
  }
  const patch: Partial<Rec> = {}
  if (changed('done')) patch.done = before.done
  if (changed('doneAt')) patch.doneAt = before.doneAt
  if (changed('tickedAt')) patch.tickedAt = before.tickedAt
  if (amountChanged) {
    const values = { ...rec.values }
    if (amountProp in before.values) values[amountProp] = before.values[amountProp]!
    else delete values[amountProp]
    patch.values = values
  }
  if (buyChanged) {
    const stockBuy = { ...rec.stockBuy }
    if (before.stockBuy && amountProp in before.stockBuy) stockBuy[amountProp] = before.stockBuy[amountProp]!
    else delete stockBuy[amountProp]
    patch.stockBuy = !before.stockBuy && !Object.keys(stockBuy).length ? undefined : stockBuy
  }
  return patch
}
