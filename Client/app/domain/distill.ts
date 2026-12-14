// Explicit note distillation: converts a record or page note (bullet lists, numbered lines, paragraphs)
// into clean, reviewable task/record candidates with parsed due dates — zero silent magic, 100% offline capable.
import type { BodyDoc, Due } from './types'
import { docText, isEmptyDoc, linesOf, inlineText, plainName, type NameOf } from './body'
import { cleanRecordText, parseDue } from './parse'

export interface DistillCandidate {
  text: string
  due: Due | null
}

const LEAD_MARK = /^(?:[-*•–—]\s+|\d+[.)]\s+|\[\s?\]\s*)/
const DONE_MARK = /^\[[xXхХ]\]\s*/

export function canDistill(doc: BodyDoc | null | undefined): boolean {
  return !isEmptyDoc(doc) && !!docText(doc).trim()
}

export function distillOffline(doc: BodyDoc | null | undefined, nameOf: NameOf = plainName, now = Date.now()): DistillCandidate[] {
  if (!doc) return []
  const out: DistillCandidate[] = []
  const seen = new Set<string>()
  for (const line of linesOf(doc)) {
    if (line.kind === 'h' || line.kind === 'code' || line.kind === 'hr') continue
    if (line.kind === 'todo' && line.checked) continue
    const raw = inlineText(line.inline, nameOf).trim()
    if (!raw || DONE_MARK.test(raw)) continue
    // Split multi-sentence pasted lines only on explicit newlines; bullets/paragraphs stay one item each
    for (const seg of raw.split(/\n+/)) {
      const stripped = seg.trim().replace(LEAD_MARK, '').trim()
      if (!stripped || DONE_MARK.test(stripped)) continue
      const { due, rest } = parseDue(stripped, now)
      const text = cleanRecordText(rest || stripped)
      if (!text) continue
      const key = text.toLowerCase()
      if (seen.has(key)) continue
      seen.add(key)
      out.push({ text, due })
    }
  }
  return out
}
