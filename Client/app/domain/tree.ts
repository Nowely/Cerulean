// Pure record-tree helpers (depth calculation, children index, and breadth-first descendant traversal).
// Framework-free single source of truth shared across stores/data, BodyEditor, and RecordView.
import type { Id, Rec } from './types'

/** Lists support at most 3 levels (depth 0 = top-level, 1 = subitem, 2 = nested subitem). */
export const MAX_RECORD_DEPTH = 2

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

/** Cycle-safe nesting depth of a record within a map (0 for top-level records). */
export function recordDepth(source: Record<Id, Rec>, id: Id): number {
  let depth = 0
  const seen = new Set<Id>([id])
  let parent = source[id]?.parentId ?? null
  while (parent && !seen.has(parent)) {
    seen.add(parent)
    depth++
    parent = source[parent]?.parentId ?? null
  }
  return depth
}
