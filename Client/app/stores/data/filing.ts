// Sent rows, their template children and the journal entry form one undo/refinement boundary.
import type { Entry, Id, Rec } from '~/domain/types'
import { retitle, type Named } from '~/domain/mention'
import { allChildren, descendantsOf } from '~/domain/tree'
import { same } from './helpers'

export interface Sent {
  dataset: string | undefined
  entry: Entry
  rows: Rec[]
  mentions: Named[]
}

export interface FilingChange {
  entry: Entry
  rows: Rec[]
  remove: Id[]
}

function unchanged(original: Rec | Entry, current: Rec | Entry, sent: Sent, nameOf: (id: Id) => string) {
  if (same(original, current)) return true
  // A mention follows its target's name in both the entry and the record.
  let text = original.text
  for (const link of sent.mentions) {
    if (original.links?.includes(link.id)) text = retitle(text, link.name, nameOf(link.id))
  }
  return text !== original.text && same({ ...original, text, updatedAt: current.updatedAt }, current)
}

/** A late model answer replaces the whole send or nothing. Undo can retain a changed branch. */
export function planFiling(sent: Sent, replacement: Rec[] | null, entry: Entry | undefined, records: Record<Id, Rec>, nameOf: (id: Id) => string): FilingChange | null {
  if (!entry || !unchanged(sent.entry, entry, sent, nameOf)) return null
  const expected = new Map(sent.rows.map(r => [r.id, r]))
  const original = Object.fromEntries(expected)
  const previousChildren = allChildren(original)
  const children = allChildren(records)
  const keep: Id[] = []
  const remove: Id[] = []
  const next = new Set(replacement?.map(r => r.id))
  for (const id of entry.recordIds ?? []) {
    const branch = descendantsOf([id], records, children)
    const before = descendantsOf([id], original, previousChildren)
    const matches = branch.length === before.length && branch.length > 0 && branch.every((row) => {
      const was = expected.get(row.id)
      return was && unchanged(was, row, sent, nameOf)
    })
    if (!matches) {
      if (replacement) return null
      keep.push(id)
    } else {
      for (const row of branch) if (!next.has(row.id)) remove.push(row.id)
    }
  }
  if (replacement) {
    const pages = new Set(replacement.map(r => r.pageId))
    return {
      entry: { ...entry, recordIds: replacement.map(r => r.id), pageId: replacement[0]!.pageId, split: pages.size > 1 || undefined },
      rows: replacement,
      remove
    }
  }
  if (!remove.length) return null
  return {
    entry: keep.length ? { ...entry, recordIds: keep, pageId: records[keep[0]!]?.pageId } : { ...entry, kind: 'undone', recordIds: [], made: false },
    rows: [],
    remove
  }
}
