import type { Id, Rec } from '~/domain/types'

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

export type TreeMatches = Map<Id, ReturnType<typeof listTree>>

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
