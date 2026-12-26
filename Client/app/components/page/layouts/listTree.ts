import type { Id, Rec } from '~/domain/types'
import type { Group } from '~/domain/views'

/** Desktop drag reports a slot among mounted roots, excluding the lifted row.
 * A fresh root can appear after a gap. Anchor the slot to the row just crossed. */
export function rootDropIndex(visible: Rec[], roots: Rec[], id: Id, slot: number) {
  if (visible === roots) return slot
  // Within a group the original (pre-lift) index of the crossed row is the new slot.
  const after = slot > 0 && !visible.some(r => r.id === id)
  const anchor = visible[after ? slot - 1 : slot]
  if (!anchor) return slot
  const at = roots.findIndex(r => r.id === anchor.id)
  return after ? at + 1 : at
}

/** Reordering never assigns the synthetic stock key to a select property or crosses the replenishment boundary. */
export function canPlaceListRoot(stock: Group | undefined, rec: Rec, to: string, index: number, passive: (rec: Rec) => boolean) {
  if (!stock) return true
  const inStock = stock.records.some(r => r.id === rec.id)
  if (to !== stock.key) return !inStock
  // The slot after removing the dragged row corresponds to the last row it passes in the original order.
  const across = stock.records[index]
  return inStock && !!across && passive(rec) === passive(across)
}

/** One group's display order, shared by rendering, selection and drag targets.
 * The nesting candidate is the previous sibling, never its last visible child. */
export function listTree(roots: Rec[], childrenOf: (id: Id) => Rec[], folded: Set<string>) {
  const rows: { rec: Rec, depth: number, previous?: Rec }[] = []
  const seen = new Set<Id>()
  function visit(siblings: Rec[], depth: number) {
    for (const [index, rec] of siblings.entries()) {
      if (seen.has(rec.id)) continue
      seen.add(rec.id)
      rows.push({ rec, depth, previous: siblings[index - 1] })
      if (depth < 2 && !folded.has(`record:${rec.id}`)) visit(childrenOf(rec.id), depth + 1)
    }
  }
  visit(roots, 0)
  return rows
}

export type ListTreeRow = ReturnType<typeof listTree>[number]
export type VisibleListGroup = Group & { addable: boolean, rows: ListTreeRow[] }
export type TreeMatches = Map<Id, ListTreeRow[]>

/** Filters and sorting still operate on roots. Only matching rows, at their own depth, are selectable. */
export function matchTree(roots: Rec[], childrenOf: (id: Id) => Rec[], matches: (rec: Rec) => boolean): TreeMatches {
  const found: TreeMatches = new Map()
  const unfolded = new Set<string>()
  for (const root of roots) {
    const rows = listTree([root], childrenOf, unfolded).filter(row => matches(row.rec))
    if (rows.length) found.set(root.id, rows)
  }
  return found
}

export function matchedRows(roots: Rec[], found: TreeMatches) {
  return roots.flatMap(root => found.get(root.id) ?? [])
}

interface ListLimitOptions {
  limit: number
  childrenOf: (id: Id) => Rec[]
  foldedRecords: Set<string>
  foldedGroups?: Set<string>
  matches?: TreeMatches
  since?: number
  lastPlaced?: Id
}

/** Preserve the path to a fresh or moved row without disclosing the entire gap above it. */
function limitRows(rows: ListTreeRow[], limit: number, { since = Infinity, lastPlaced }: ListLimitOptions) {
  const keep = new Set<Id>()
  for (let i = rows.length - 1; i >= limit; i--) {
    const { rec } = rows[i]!
    if (rec.addedAt >= since || rec.id === lastPlaced || keep.has(rec.id)) {
      keep.add(rec.id)
      if (rec.parentId) keep.add(rec.parentId)
    }
  }
  const shown = rows.slice(0, limit)
  if (!keep.size) return shown
  const previous = new Map(shown.map(({ rec }) => [rec.parentId, rec]))
  for (let i = limit; i < rows.length; i++) {
    const row = rows[i]!
    if (!keep.has(row.rec.id)) continue
    shown.push({ ...row, previous: previous.get(row.rec.parentId) })
    previous.set(row.rec.parentId, row.rec)
  }
  return shown
}

/** Count actual expanded rows. The drag coordinator also needs their roots and the first hidden order. */
export function limitGroups(groups: Group[], opts: ListLimitOptions) {
  const shown: (Group & { rows: ListTreeRow[] })[] = []
  let remaining = opts.limit
  let hidden = 0
  for (const group of groups) {
    if (opts.matches && !group.records.length) continue
    if (opts.foldedGroups?.has(group.key)) {
      shown.push({ ...group, rows: [] })
      continue
    }
    const all = opts.matches
      ? matchedRows(group.records, opts.matches)
      : listTree(group.records, opts.childrenOf, opts.foldedRecords)
    if (all.length <= remaining) {
      shown.push({ ...group, rows: all })
      remaining -= all.length
      continue
    }
    const rows = limitRows(all, remaining, opts)
    remaining = 0
    hidden += all.length - rows.length
    if (!rows.length && (!group.stock || opts.matches)) continue
    const visible = new Set(rows.map(row => row.rec.id))
    const records: Rec[] = []
    let minHiddenOrder = Infinity
    for (const rec of group.records) {
      if (visible.has(rec.id)) records.push(rec)
      else minHiddenOrder = Math.min(minHiddenOrder, rec.order)
    }
    shown.push({ ...group, records, rows, minHiddenOrder })
  }
  return { shown, hidden }
}
