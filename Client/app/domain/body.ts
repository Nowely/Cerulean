// Bodies (v23): a record's or a page's short document, stored as the editor's JSON (ProseMirror). Everything here
// reads that JSON without the editor, so search, «Связано», export and the static view work before Tiptap loads.
import type { BodyDoc, BodyMark, BodyNode, Id } from './types'
import { capitalize, fold } from './text'

/** Something that has a body: a record or a page. `note` is the plain «Заметка» from before v23 */
export interface HasBody {
  body?: BodyDoc | null
  note?: string
}

/** Whose body it is: a record, a page, or a page's record template (v24) */
export interface BodyOwner {
  kind: 'record' | 'page' | 'template'
  id: Id
}

/** How a mention reads: the live name of what it points at, or the name it had when it was made */
export type NameOf = (id: Id, label?: string) => string

export const plainName: NameOf = (_id, label) => label ?? ''

/** A note from before v23 reads as a body: one paragraph per line (no migration step) */
export function noteDoc(note: string): BodyDoc | null {
  const lines = note.split('\n').map(l => l.trim()).filter(Boolean)
  if (!lines.length) return null
  return { type: 'doc', content: lines.map(text => ({ type: 'paragraph', content: [{ type: 'text', text }] })) }
}

export function bodyOf(x: HasBody | null | undefined): BodyDoc | null {
  if (!x) return null
  if (x.body !== undefined && x.body !== null) return x.body
  return x.note ? noteDoc(x.note) : null
}

/** Nothing worth keeping: no text, no mention, no divider */
export function isEmptyDoc(doc: BodyDoc | null | undefined): boolean {
  if (!doc) return true
  const full = (n: BodyNode): boolean =>
    (n.type === 'text' && !!n.text?.trim()) || n.type === 'mention' || n.type === 'horizontalRule' || (n.content ?? []).some(full)
  return !full(doc)
}

export type LineKind = 'p' | 'h' | 'ul' | 'ol' | 'todo' | 'q' | 'hr' | 'callout' | 'code' | 'toggle'

/** A body read as lines: each paragraph, heading, list item, checklist item, callout, code block, toggle header or quoted paragraph */
export interface Line {
  kind: LineKind
  /** Nesting of lists (0 at the top) */
  depth: number
  /** The number of a numbered list item */
  n?: number
  /** Checked state of a checklist item (`kind === 'todo'`) */
  checked?: boolean
  /** Optional language tag on a code block */
  lang?: string
  inline: BodyNode[]
}

export function linesOf(doc: BodyDoc | null | undefined): Line[] {
  const out: Line[] = []
  const walk = (nodes: BodyNode[], ctx: { kind: LineKind, depth: number, checked?: boolean }) => {
    for (const node of nodes) {
      switch (node.type) {
        case 'paragraph':
          out.push({ kind: ctx.kind, depth: ctx.depth, ...(ctx.kind === 'todo' ? { checked: !!ctx.checked } : {}), inline: node.content ?? [] })
          break
        case 'heading':
          out.push({ kind: 'h', depth: 0, inline: node.content ?? [] })
          break
        case 'horizontalRule':
          out.push({ kind: 'hr', depth: 0, inline: [] })
          break
        case 'blockquote':
          walk(node.content ?? [], { kind: 'q', depth: ctx.depth })
          break
        case 'callout':
          walk(node.content ?? [], { kind: 'callout', depth: ctx.depth })
          break
        case 'codeBlock': {
          const lang = typeof node.attrs?.language === 'string' && node.attrs.language ? node.attrs.language : undefined
          out.push({ kind: 'code', depth: 0, ...(lang ? { lang } : {}), inline: node.content ?? [] })
          break
        }
        case 'details':
          walk(node.content ?? [], ctx)
          break
        case 'detailsSummary':
          out.push({ kind: 'toggle', depth: ctx.depth, inline: node.content ?? [] })
          break
        case 'detailsContent':
          walk(node.content ?? [], { kind: 'p', depth: ctx.depth })
          break
        case 'bulletList':
        case 'orderedList':
        case 'taskList': {
          const kind: LineKind = node.type === 'bulletList' ? 'ul' : node.type === 'orderedList' ? 'ol' : 'todo'
          const depth = ctx.kind === 'ul' || ctx.kind === 'ol' || ctx.kind === 'todo' ? ctx.depth + 1 : 0
          let n = Number(node.attrs?.start ?? 1) || 1
          for (const item of node.content ?? []) {
            const first = out.length
            const checked = kind === 'todo' ? item.attrs?.checked === true : undefined
            walk(item.content ?? [], { kind, depth, checked })
            if (kind === 'ol' && out[first]) out[first]!.n = n
            n++
          }
          break
        }
        default:
          if (node.content) walk(node.content, ctx)
      }
    }
  }
  walk(doc?.content ?? [], { kind: 'p', depth: 0 })
  return out
}

/** The text of a line, a mention read as its name */
export function inlineText(inline: BodyNode[], name: NameOf = plainName): string {
  return inline.map(n => n.type === 'mention' ? mentionName(n, name) : n.type === 'text' ? n.text ?? '' : '').join('')
}

export function mentionName(node: BodyNode, name: NameOf = plainName): string {
  const id = String(node.attrs?.id ?? '')
  const label = typeof node.attrs?.label === 'string' ? node.attrs.label : undefined
  return name(id, label) || label || ''
}

/** The text of a body, a line per line */
export function docText(doc: BodyDoc | null | undefined, name: NameOf = plainName): string {
  return linesOf(doc).map(l => inlineText(l.inline, name)).filter(Boolean).join('\n')
}

/**
 * Bounded one-line preview of a body or legacy note, stopping once `maxChars` are collected.
 * Avoids building a BodyDoc for plain legacy notes and skips trailing blocks of large documents.
 */
export function previewText(x: HasBody | null | undefined, name: NameOf = plainName, maxChars = 200): string {
  if (!x || maxChars <= 0) return ''
  if (x.body === undefined || x.body === null) {
    const note = x.note
    if (!note) return ''
    let out = ''
    let start = 0
    while (start < note.length && out.length < maxChars) {
      let end = note.indexOf('\n', start)
      if (end < 0) end = note.length
      const line = note.slice(start, end).trim()
      if (line) {
        if (out) out += ' '
        const rem = maxChars - out.length
        out += line.length > rem ? line.slice(0, rem) : line
      }
      start = end + 1
    }
    return out
  }
  let out = ''
  const appendLine = (inline: BodyNode[] | undefined) => {
    if (!inline?.length || out.length >= maxChars) return
    const need = maxChars - out.length - (out ? 1 : 0)
    if (need <= 0) return
    let line = ''
    for (const n of inline) {
      const raw = n.type === 'mention' ? mentionName(n, name) : n.type === 'text' ? (n.text ?? '') : ''
      if (!raw) continue
      const chunk = raw.includes('\n') ? raw.replace(/[ \t]*\n\s*/g, ' ') : raw
      line += line ? chunk : chunk.trimStart()
      if (line.length >= need) break
    }
    const trimmed = line.trimEnd()
    if (!trimmed) return
    if (out) out += ' '
    out += trimmed.length > need ? trimmed.slice(0, need) : trimmed
  }
  const walk = (nodes: BodyNode[] | undefined) => {
    if (!nodes || out.length >= maxChars) return
    for (const node of nodes) {
      if (out.length >= maxChars) return
      switch (node.type) {
        case 'paragraph':
        case 'heading':
        case 'codeBlock':
        case 'detailsSummary':
          appendLine(node.content)
          break
        case 'horizontalRule':
          break
        default:
          if (node.content) walk(node.content)
      }
    }
  }
  walk(x.body.content)
  return out
}

/** The first words of a body, for the «Заметка к странице» row */
export function firstWords(text: string, n = 6): string {
  const words = text.split(/\s+/).filter(Boolean)
  return words.slice(0, n).join(' ')
}

/** What a body mentions, each once, in order */
export function mentionIds(doc: BodyDoc | null | undefined): Id[] {
  const out: Id[] = []
  const walk = (nodes: BodyNode[] | undefined) => {
    for (const n of nodes ?? []) {
      if (n.type === 'mention') {
        const id = String(n.attrs?.id ?? '')
        if (id && !out.includes(id)) out.push(id)
      }
      walk(n.content)
    }
  }
  walk(doc?.content)
  return out
}

/** The sentence of `text` that holds position `at` */
export function sentence(text: string, at: number): string {
  const re = /[^.!?…]+[.!?…]*\s*/g
  let m: RegExpExecArray | null
  while ((m = re.exec(text))) {
    if (at < m.index + m[0].length) return m[0].trim()
  }
  return text.trim()
}

/**
 * Why a body mentions `id`: the sentence around its first mention, shown in «Связано» of the other side. A mention that
 * is a sentence on its own gives its whole line, so the reason is never just the name
 */
export function mentionReason(doc: BodyDoc | null | undefined, id: Id, name: NameOf = plainName): string {
  for (const line of linesOf(doc)) {
    const text = inlineText(line.inline, name)
    let pos = 0
    for (const n of line.inline) {
      const own = n.type === 'mention' ? mentionName(n, name) : n.type === 'text' ? n.text ?? '' : ''
      if (n.type === 'mention' && String(n.attrs?.id ?? '') === id) {
        const why = sentence(text, pos)
        return why === own ? text.trim() : why
      }
      pos += own.length
    }
  }
  return ''
}

const sameMarks = (a: BodyMark[] | undefined, b: BodyMark[] | undefined) => JSON.stringify(a ?? []) === JSON.stringify(b ?? [])

/** Adjacent text nodes with the same marks become one */
function joinText(nodes: BodyNode[]): BodyNode[] {
  const out: BodyNode[] = []
  for (const n of nodes) {
    const last = out[out.length - 1]
    if (n.type === 'text' && !n.text) continue
    if (last && last.type === 'text' && n.type === 'text' && sameMarks(last.marks, n.marks)) out[out.length - 1] = { ...last, text: (last.text ?? '') + (n.text ?? '') }
    else out.push(n)
  }
  return out
}

/** Every mention of `id` turned back into plain words: the link it made goes, the words stay */
export function unmention(doc: BodyDoc, id: Id, name: NameOf = plainName): BodyDoc {
  const walk = (node: BodyNode): BodyNode => {
    if (!node.content) return node
    let hit = false
    const content = node.content.map((n) => {
      if (n.type === 'mention' && String(n.attrs?.id ?? '') === id) {
        hit = true
        return { type: 'text', text: mentionName(n, name) } as BodyNode
      }
      return walk(n)
    })
    return { ...node, content: hit ? joinText(content) : content }
  }
  return walk(doc) as BodyDoc
}

/** Mentions point at what their ids became (an import with ids taken here); a mention of something not brought goes to words */
export function remapMentions(doc: BodyDoc, to: (id: Id) => Id | undefined): BodyDoc {
  const walk = (node: BodyNode): BodyNode => {
    if (node.type === 'mention') {
      const id = to(String(node.attrs?.id ?? ''))
      return id ? { ...node, attrs: { ...node.attrs, id } } : { type: 'text', text: mentionName(node) }
    }
    return node.content ? { ...node, content: joinText(node.content.map(walk)) } : node
  }
  return walk(doc) as BodyDoc
}

/** Export: the body as Markdown, a mention as [[Name]]; supports nested blocks, callouts, fenced code and toggles */
export function bodyMarkdown(doc: BodyDoc | null | undefined, name: NameOf = plainName): string {
  const inline = (nodes: BodyNode[]) => nodes.map((n) => {
    if (n.type === 'mention') return `[[${mentionName(n, name)}]]`
    if (n.type !== 'text') return ''
    let t = n.text ?? ''
    const marks = n.marks ?? []
    if (marks.some(m => m.type === 'bold')) t = `**${t}**`
    if (marks.some(m => m.type === 'italic')) t = `*${t}*`
    const link = marks.find(m => m.type === 'link')
    if (link?.attrs?.href) t = `[${t}](${link.attrs.href})`
    return t
  }).join('')

  const renderNode = (node: BodyNode, listDepth: number): string => {
    switch (node.type) {
      case 'paragraph':
        return inline(node.content ?? [])
      case 'heading':
        return `## ${inline(node.content ?? [])}`
      case 'horizontalRule':
        return '---'
      case 'blockquote': {
        const inner = renderBlocks(node.content ?? [], 0, true)
        return inner.split('\n').map(l => l ? `> ${l}` : '>').join('\n')
      }
      case 'callout': {
        const inner = renderBlocks(node.content ?? [], 0, false)
        const lines = inner ? inner.split('\n').map(l => l ? `> ${l}` : '>') : ['>']
        return ['> [!NOTE]', ...lines].join('\n')
      }
      case 'codeBlock': {
        const raw = inlineText(node.content ?? [], plainName)
        let longest = 0
        for (const match of raw.matchAll(/`+/g)) {
          if (match[0].length > longest) longest = match[0].length
        }
        const fence = '`'.repeat(Math.max(3, longest + 1))
        const lang = typeof node.attrs?.language === 'string' ? node.attrs.language.trim() : ''
        return `${fence}${lang}\n${raw}\n${fence}`
      }
      case 'details': {
        const summaryNode = (node.content ?? []).find(c => c.type === 'detailsSummary')
        const contentNode = (node.content ?? []).find(c => c.type === 'detailsContent')
        const summary = inline(summaryNode?.content ?? [])
        const inner = renderBlocks(contentNode?.content ?? [], 0, false)
        return inner
          ? `<details>\n<summary>${summary}</summary>\n\n${inner}\n</details>`
          : `<details>\n<summary>${summary}</summary>\n</details>`
      }
      case 'bulletList':
      case 'orderedList':
      case 'taskList': {
        const ordered = node.type === 'orderedList'
        const task = node.type === 'taskList'
        let n = Number(node.attrs?.start ?? 1) || 1
        const pad = '  '.repeat(listDepth)
        const lines: string[] = []
        for (const item of node.content ?? []) {
          const prefix = task
            ? `${pad}- [${item.attrs?.checked === true ? 'x' : ' '}] `
            : ordered
              ? `${pad}${n}. `
              : `${pad}- `
          const kids = item.content ?? []
          if (!kids.length) {
            lines.push(prefix.trimEnd())
          } else {
            const first = kids[0]!
            if (first.type === 'paragraph') {
              lines.push(`${prefix}${inline(first.content ?? [])}`)
              for (const rest of kids.slice(1)) {
                if (rest.type === 'bulletList' || rest.type === 'orderedList' || rest.type === 'taskList') {
                  lines.push(renderNode(rest, listDepth + 1))
                } else {
                  const sub = renderNode(rest, listDepth + 1)
                  if (sub) lines.push(sub.split('\n').map(l => l ? `${pad}  ${l}` : '').join('\n'))
                }
              }
            } else {
              lines.push(`${prefix}${renderBlocks(kids, listDepth + 1, false)}`)
            }
          }
          n++
        }
        return lines.join('\n')
      }
      default:
        return node.content ? renderBlocks(node.content, listDepth, false) : ''
    }
  }

  const renderBlocks = (nodes: BodyNode[], listDepth: number, tightParagraphs: boolean): string => {
    const out: string[] = []
    for (const node of nodes) {
      const rendered = renderNode(node, listDepth)
      if (!rendered && node.type !== 'paragraph') continue
      out.push(rendered)
    }
    return out.join(tightParagraphs ? '\n' : '\n\n')
  }

  return renderBlocks(doc?.content ?? [], 0, false)
}

export interface Snippet {
  pre: string
  mid: string
  post: string
}

/** A one-line snippet around `q` for Поиск: from a word before the match («…» when cut), the match, the rest */
export function snippet(text: string, q: string): Snippet | null {
  const query = q.trim()
  if (!query) return null
  const k = fold(text).indexOf(fold(query))
  if (k < 0) return null
  let from = Math.max(0, k - 24)
  if (from > 0) {
    const sp = text.indexOf(' ', from)
    if (sp >= 0 && sp < k) from = sp + 1
  }
  return { pre: (from > 0 ? '…' : '') + text.slice(from, k), mid: text.slice(k, k + query.length), post: text.slice(k + query.length) }
}

/** The body as one line of text, for search and snippets */
export function searchText(x: HasBody, name: NameOf = plainName): string {
  return docText(bodyOf(x), name).replace(/\n/g, ' ')
}

// ---------- «Сделать подпунктом» ----------

/**
 * Where the line closes up after the selected words leave it. `before` and `after` are the line's text on either side of
 * the selection. A whole sentence takes its full stop with it, no space is left before punctuation, and words at the
 * start of the line leave the next one capitalised. Returns how many characters go at the end of `before` and at the
 * start of `after`, what goes between, and whether the first letter left after is capitalised.
 */
export function closeUp(before: string, after: string): { cutBefore: number, cutAfter: number, join: string, capital: boolean } {
  const lead = !before.trim()
  let rest = after
  if (lead || /[.!?…]\s*$/.test(before)) rest = rest.replace(/^\s*[.!?…]+/, '')
  if (lead) rest = rest.replace(/^[\s,;:]+/, '')
  const restTrim = rest.replace(/^\s+/, '')
  const cutAfter = after.length - restTrim.length
  const kept = lead ? '' : before.replace(/\s+$/, '')
  const cutBefore = before.length - kept.length
  const join = !kept || !restTrim || /^[,.;:!?…)]/.test(restTrim) ? '' : ' '
  return { cutBefore, cutAfter, join, capital: lead && !!restTrim }
}

/** The subitem the selected words make: plain words, the first letter capitalised, no punctuation at the ends */
export function subText(selected: string): string {
  return capitalize(selected.replace(/\s+/g, ' ').replace(/^[\s,;:.!?…]+|[\s,;:.!?…]+$/g, ''))
}

// ---------- «@»: what to offer ----------

export interface MentionTarget {
  id: Id
  kind: 'record' | 'page'
  name: string
  done?: boolean
  /** A record's page */
  pageId?: Id
  /** A page: last opened */
  openedAt?: number
}

const WORD = /[^\p{L}\p{M}\p{N}]+/u

/**
 * Up to `limit` things to mention. Without a query: records and pages whose names share a word with the record (or page)
 * and the line, records on pages named so, those pages, then what it is linked to already, then pages opened lately.
 * With a query: names that start with it, then names with a word that starts with it (open records, then pages)
 */
export function mentionOptions(opts: {
  query: string
  context: string
  records: MentionTarget[]
  pages: MentionTarget[]
  linked: Id[]
  limit?: number
}): MentionTarget[] {
  const limit = opts.limit ?? 3
  const out: MentionTarget[] = []
  const push = (x: MentionTarget | undefined) => {
    if (x && out.length < limit && !out.some(y => y.id === x.id)) out.push(x)
  }
  const q = fold(opts.query.trim())
  if (q) {
    const hasSpace = q.includes(' ')
    const score = (x: MentionTarget): 0 | 1 | 2 => {
      const n = fold(x.name)
      if (n.startsWith(q)) return 0
      if (hasSpace && n.includes(q)) return 1
      return n.split(WORD).some(w => w && w.startsWith(q)) ? 1 : 2
    }
    const r1: MentionTarget[] = []
    for (const x of opts.records) {
      if (x.done) continue
      const s = score(x)
      if (s === 0) {
        push(x)
        if (out.length >= limit) return out
      } else if (s === 1 && r1.length < limit && !r1.some(y => y.id === x.id)) {
        r1.push(x)
      }
    }
    const p1: MentionTarget[] = []
    for (const x of opts.pages) {
      const s = score(x)
      if (s === 0) {
        push(x)
        if (out.length >= limit) return out
      } else if (s === 1 && p1.length < limit && !p1.some(y => y.id === x.id)) {
        p1.push(x)
      }
    }
    for (const x of r1) push(x)
    if (out.length >= limit) return out
    for (const x of p1) push(x)
    return out
  }
  const words = fold(opts.context).split(WORD).filter(w => w.length > 3).map(w => w.slice(0, 4))
  const near = (name: string) => {
    if (!words.length) return false
    const n = fold(name)
    return words.some(w => n.includes(w))
  }
  const nearPages = opts.pages.filter(x => near(x.name))
  for (const x of opts.records) {
    if (near(x.name)) {
      push(x)
      if (out.length >= limit) return out
    }
  }
  if (nearPages.length) {
    const nearPageIds = new Set(nearPages.map(p => p.id))
    for (const x of opts.records) {
      if (!x.done && x.pageId && nearPageIds.has(x.pageId)) {
        push(x)
        if (out.length >= limit) return out
      }
    }
    for (const p of nearPages) {
      push(p)
      if (out.length >= limit) return out
    }
  }
  if (opts.linked.length) {
    for (const id of opts.linked) {
      push(opts.records.find(x => x.id === id) ?? opts.pages.find(x => x.id === id))
      if (out.length >= limit) return out
    }
  }
  ;[...opts.pages].sort((a, b) => (b.openedAt ?? 0) - (a.openedAt ?? 0)).forEach(push)
  return out
}

/** Immutably flips `attrs.checked` on the `taskItem` located at a BodyView dot-path (e.g. "2.0"). */
export function toggleTaskAt(doc: BodyDoc, path: string): BodyDoc {
  const steps = path.split('.').map(Number)
  if (!steps.length || steps.some(n => !Number.isInteger(n) || n < 0)) return doc
  const walk = (node: BodyNode, depth: number): BodyNode => {
    if (depth === steps.length) {
      if (node.type !== 'taskItem') return node
      return { ...node, attrs: { ...node.attrs, checked: !(node.attrs?.checked === true) } }
    }
    const idx = steps[depth]!
    const children = node.content
    if (!children || idx >= children.length) return node
    const updated = walk(children[idx]!, depth + 1)
    if (updated === children[idx]) return node
    const next = children.slice()
    next[idx] = updated
    return { ...node, content: next }
  }
  return walk(doc, 0) as BodyDoc
}
