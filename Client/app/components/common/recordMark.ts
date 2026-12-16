import type { Page, Rec } from '~/domain/types'

/** Space on a row must offer the same action as tapping its leading mark. */
export function recordMarkKind(rec: Rec, page?: Page) {
  if (rec.glyph) return 'tile'
  return rec.parentId || page?.hasDone ? 'check' : 'dot'
}
