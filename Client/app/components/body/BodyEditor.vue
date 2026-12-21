<script setup lang="ts">
// The editor of one body (v23), Tiptap with only what item 3 allows. Loaded on first use by BodyField. At rest it looks
// exactly like the text (BodyView draws it until the editor is ready); focused, the editing bar takes the composer's slot
// of its surface (useBodyEditing) and drives it through `actions`. Every change saves, debounced; leaving the text saves
// at once. Mentions feed «Связано» through the store.
import { computed, nextTick, onBeforeUnmount, onMounted, ref, useTemplateRef, watch } from 'vue'
import { EditorContent, useEditor } from '@tiptap/vue-3'
import type { Editor, Range } from '@tiptap/core'
import type { Node as PMNode } from '@tiptap/pm/model'
import { TextSelection } from '@tiptap/pm/state'
import { exitSuggestion, type SuggestionProps } from '@tiptap/suggestion'
import type { BodyDoc } from '~/domain/types'
import { closeUp, isEmptyDoc, mentionOptions, subText, type BodyOwner, type MentionTarget } from '~/domain/body'
import { safeHref, shortUrl } from '~/domain/props'
import { useDataStore } from '~/stores/data'
import { useUiStore } from '~/stores/ui'
import { useFind } from '~/composables/useFind'
import { useNotify } from '~/composables/useNotify'
import { useScreen } from '~/composables/useScreen'
import { useBackLayer } from '~/composables/useBackLayer'
import { useBodyEditing, type BodyActions, type BodyKind, type BodySession, type SlashItem } from '~/composables/useBodyEditing'
import { bodyExtensions, INPUT_RULES, MENTION_KEY, SLASH_KEY } from './extensions'
import { bodyLineHeight, settleEdges } from './settle'
import BodyView from './BodyView'

const props = defineProps<{
  owner: BodyOwner
  doc: BodyDoc | null
  placeholder: string
  /** What the «@» face ranks by besides the line: the record's or the page's name */
  context: string
  label: string
  /** Take the focus as soon as the editor is ready */
  autofocus?: 'start' | 'end' | null
}>()
const emit = defineEmits<{ focus: [boolean] }>()

const data = useDataStore()
const ui = useUiStore()
const find = useFind()
const notify = useNotify()
const { isDesktop } = useScreen()
const body = useBodyEditing()

// ---------- what to mention ----------

const targets = computed(() => ({
  records: data.liveRecords
    .filter(r => !r.parentId && r.id !== props.owner.id)
    .map(r => ({ id: r.id, kind: 'record' as const, name: r.text, done: r.done, pageId: r.pageId })),
  pages: data.livePages
    .filter(p => p.kind === 'page' && p.title.trim() && p.id !== props.owner.id)
    .map(p => ({ id: p.id, kind: 'page' as const, name: p.title, openedAt: p.openedAt }))
}))

function rank(query: string): MentionTarget[] {
  const ed = editor.value
  const line = ed ? ed.state.selection.$from.parent.textContent : ''
  const linked = props.owner.kind === 'record' ? data.linksOf(props.owner.id).map(h => h.kind === 'page' ? h.page.id : h.rec.id) : []
  return mentionOptions({ query, context: `${props.context} ${line}`, ...targets.value, linked })
}

// ---------- saving ----------

/** What the store holds as far as this editor knows: a change from elsewhere (undo, another tab) is anything else */
let stored = JSON.stringify(props.doc ?? null)
let pending = false
let latestDirty: BodyDoc | null | undefined
let timer: ReturnType<typeof setTimeout> | undefined

function scheduleSave(ed?: Editor) {
  pending = true
  if (ed && !ed.isDestroyed) {
    const json = ed.getJSON() as BodyDoc
    latestDirty = isEmptyDoc(json) ? null : json
  }
  clearTimeout(timer)
  timer = setTimeout(flush, 400)
}

function flush() {
  clearTimeout(timer)
  timer = undefined
  if (!pending) return
  pending = false
  const ed = editor.value
  let next: BodyDoc | null
  if (ed && !ed.isDestroyed) {
    const json = ed.getJSON() as BodyDoc
    next = isEmptyDoc(json) ? null : json
  } else if (latestDirty !== undefined) {
    next = latestDirty
  } else {
    return
  }
  latestDirty = undefined
  const text = JSON.stringify(next)
  if (text === stored) return
  stored = text
  data.setBody(props.owner, next)
}

function onHide() {
  if (document.visibilityState === 'hidden') flush()
}
function onPageHide() {
  flush()
}

// Register unmount cleanup BEFORE useEditor() so Vue runs finish() while Tiptap is still alive.
onMounted(() => {
  document.addEventListener('visibilitychange', onHide)
  window.addEventListener('pagehide', onPageHide)
})
onBeforeUnmount(() => {
  document.removeEventListener('visibilitychange', onHide)
  window.removeEventListener('pagehide', onPageHide)
  finish()
})

watch(() => props.doc, (doc) => {
  const text = JSON.stringify(doc ?? null)
  if (text === stored || pending) return
  const ed = editor.value
  if (!ed || ed.isDestroyed || ed.view.composing) return
  stored = text
  takeIn(ed, doc ?? null)
})

/**
 * A change from elsewhere («В заметку», another tab) replaces only what differs, so ↶ takes back just that and the caret
 * maps across it. `history: false` keeps it out of the editor's undo (the words a cut's «Отменить» puts back)
 */
function takeIn(ed: Editor, doc: BodyDoc | null, history = true) {
  const { state } = ed
  let next: PMNode
  try {
    next = doc ? state.schema.nodeFromJSON(doc) : state.schema.topNodeType.createAndFill()!
  } catch {
    ed.chain().setMeta('addToHistory', history).setContent(doc ?? '', { emitUpdate: false }).run()
    return
  }
  const start = state.doc.content.findDiffStart(next.content)
  if (start === null) return
  let { a, b } = state.doc.content.findDiffEnd(next.content)!
  const overlap = start - Math.min(a, b)
  if (overlap > 0) {
    a += overlap
    b += overlap
  }
  ed.view.dispatch(state.tr.replace(start, a, next.slice(start, b)).setMeta('addToHistory', history).setMeta('preventUpdate', true))
}

// ---------- the editor ----------

let mentionProps: SuggestionProps<MentionTarget> | null = null
let slashProps: SuggestionProps<SlashItem> | null = null
/** The selection face's «@»: the selected words are the query, and the chip takes their place */
let seeded: Range | null = null
let linkRange: Range | null = null
const ready = ref(false)
const slashList = useTemplateRef<HTMLElement>('slashList')

const mine = () => body.session.value === session

const editor = useEditor({
  content: props.doc ?? '',
  extensions: bodyExtensions({
    placeholder: props.placeholder,
    nameOf: (id, label) => data.nameOf(id, label),
    mentionItems: query => rank(query),
    onMention: (p) => {
      mentionProps = p
      if (mine()) body.mention.value = p ? { query: p.query, items: p.items, hi: 0 } : seeded ? body.mention.value : null
    },
    onMentionKey: ({ event }) => {
      const m = body.mention.value
      if (!m || !isDesktop.value) return false
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        const n = m.items.length
        if (n) body.mention.value = { ...m, hi: (m.hi + (event.key === 'ArrowDown' ? 1 : n - 1)) % n }
        return true
      }
      if (event.key === 'Enter' && m.items[m.hi]) {
        pickMention(m.items[m.hi]!)
        return true
      }
      return false
    },
    slash: () => isDesktop.value,
    onSlash: (p) => {
      slashProps = p
      if (!mine()) return
      const rect = p?.clientRect?.()
      const was = body.slash.value
      body.slash.value = p && p.items.length && rect
        ? { items: p.items, hi: was && was.items.length === p.items.length ? was.hi : 0, rect: { left: rect.left, top: rect.top, bottom: rect.bottom } }
        : null
    },
    onSlashKey: ({ event }) => {
      const m = body.slash.value
      if (!m) return false
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        const n = m.items.length
        body.slash.value = { ...m, hi: (m.hi + (event.key === 'ArrowDown' ? 1 : n - 1)) % n }
        return true
      }
      if (event.key === 'Enter') {
        pickSlash(m.items[m.hi]!)
        return true
      }
      return false
    },
    pickSlash: (ed, range, item) => {
      ed.chain().focus().deleteRange(range).run()
      applyKind(item.kind)
    },
    onEscape: () => {
      if (linkPop.value) {
        linkPop.value = null
        return true
      }
      if (mentionProps || slashProps) return false
      if (seeded) {
        clearSeeded()
        return true
      }
      done()
      return true
    },
    onUndo: () => undoCut(),
    onModK: () => {
      const ed = editor.value
      if (!ed) return false
      // Nothing selected: «Найти», whose field takes the focus and so ends the editing. The text keeps the focus until
      // then, which keeps the shell's own Ctrl K (a toggle) out of this key press
      if (!ed.state.selection.empty) link()
      else find.open()
      return true
    }
  }),
  // body.css carries what ProseMirror needs; Tiptap's own CSS would wrap lines differently from the text at rest
  injectCSS: false,
  enableInputRules: INPUT_RULES,
  enablePasteRules: ['link'],
  editorProps: {
    attributes: { 'class': 'body-text', 'aria-label': props.label, 'aria-multiline': 'true', 'role': 'textbox' },
    // The caret's line and one line of context above it stay in view
    scrollMargin: { top: 32, bottom: 12, left: 0, right: 0 },
    scrollThreshold: { top: 32, bottom: 12, left: 0, right: 0 }
  },
  onCreate: ({ editor: ed }) => {
    session.root = ed.view.dom
    // Normalize baseline from Tiptap's schema defaults so read-only blurs never trigger spurious saves
    if (!pending) {
      const json = ed.getJSON() as BodyDoc
      stored = JSON.stringify(isEmptyDoc(json) ? null : json)
    }
    ready.value = true
    if (props.autofocus) void nextTick(() => ed.commands.focus(props.autofocus!))
  },
  onFocus: () => onFocus(),
  onBlur: () => onBlur(),
  onUpdate: ({ editor: ed }) => {
    linkPop.value = null
    scheduleSave(ed)
  },
  onTransaction: () => onTransaction()
})

// ---------- the bar ----------

function kindAt(ed: Editor): BodyKind | null {
  const $from = ed.state.selection.$from
  for (let d = $from.depth; d > 0; d--) {
    const name = $from.node(d).type.name
    if (name === 'heading') return 'heading'
    if (name === 'codeBlock') return 'code'
    if (name === 'taskList') return 'todo'
    if (name === 'bulletList') return 'bullet'
    if (name === 'orderedList') return 'ordered'
    if (name === 'blockquote') return 'quote'
    if (name === 'callout') return 'callout'
    if (name === 'details') return 'toggle'
  }
  return null
}

function refresh() {
  const ed = editor.value
  if (!ed || !mine()) return
  const sel = ed.state.selection
  const next = {
    canUndo: ed.can().undo() || cutLive(),
    selected: !sel.empty && sel instanceof TextSelection,
    kind: kindAt(ed),
    bold: ed.isActive('bold'),
    italic: ed.isActive('italic')
  }
  const cur = body.state.value
  if (cur.canUndo === next.canUndo && cur.selected === next.selected && cur.kind === next.kind && cur.bold === next.bold && cur.italic === next.italic) return
  body.state.value = next
}

function applyKind(kind: BodyKind | 'mention' | 'hr') {
  const ed = editor.value
  if (!ed) return
  const chain = ed.chain().focus()
  if (kind === 'heading') chain.toggleHeading({ level: 2 }).run()
  else if (kind === 'todo') chain.toggleTaskList().run()
  else if (kind === 'bullet') chain.toggleBulletList().run()
  else if (kind === 'ordered') chain.toggleOrderedList().run()
  else if (kind === 'quote') chain.toggleBlockquote().run()
  else if (kind === 'callout') chain.toggleCallout().run()
  else if (kind === 'code') chain.toggleCodeBlock().run()
  else if (kind === 'toggle') chain.toggleDetails().run()
  else if (kind === 'hr') chain.setHorizontalRule().run()
  else startMention()
}

function pickSlash(item: SlashItem) {
  const ed = editor.value
  const range = slashProps?.range
  if (!ed || !range) return
  exitSuggestion(ed.view, SLASH_KEY)
  ed.chain().focus().deleteRange(range).run()
  applyKind(item.kind)
}

function clearSeeded() {
  seeded = null
  if (!mentionProps && mine()) body.mention.value = null
}

function cancelMention() {
  seeded = null
  if (!mine()) return
  const ed = editor.value
  if (ed && !ed.isDestroyed && mentionProps) exitSuggestion(ed.view, MENTION_KEY)
  body.mention.value = null
  if (ed && !ed.isDestroyed) ed.commands.focus()
}

/** The caret face types «@» (after a space); the selection face makes the selected words the query */
function startMention() {
  const ed = editor.value
  if (!ed) return
  const { from, to, empty, $from } = ed.state.selection
  if (!empty) {
    seeded = { from, to }
    const query = ed.state.doc.textBetween(from, to, ' ')
    body.mention.value = { query, items: rank(query), hi: 0 }
    return
  }
  const before = $from.parentOffset ? ed.state.doc.textBetween(from - 1, from, '', '\uFFFC') : ' '
  ed.chain().focus().insertContent(/\s/.test(before) ? '@' : ' @').run()
}

function pickMention(t: MentionTarget) {
  const ed = editor.value
  if (!ed) return
  const attrs = { id: t.id, label: t.name }
  if (mentionProps) {
    mentionProps.command(attrs)
    return
  }
  if (seeded) {
    const at = seeded
    clearSeeded()
    ed.chain().focus().insertContentAt(at, [{ type: 'mention', attrs: { ...attrs, mentionSuggestionChar: '@' } }, { type: 'text', text: ' ' }]).run()
    return
  }
  // Returning from «Ещё…» after the suggestion plugin exited: replace the trailing «@query» before the caret
  const { $from } = ed.state.selection
  const before = $from.parent.textBetween(0, $from.parentOffset, undefined, '\uFFFC')
  const matchAt = before.search(/@[^\s@]*$/)
  const from = matchAt >= 0 ? $from.pos - (before.length - matchAt) : $from.pos
  clearSeeded()
  ed.chain().focus().insertContentAt({ from, to: $from.pos }, [
    { type: 'mention', attrs: { ...attrs, mentionSuggestionChar: '@' } },
    { type: 'text', text: ' ' }
  ]).run()
}

function link() {
  const ed = editor.value
  if (!ed) return
  linkPop.value = null
  const { from, to } = ed.state.selection
  linkRange = { from, to }
  body.linking.value = { href: String(ed.getAttributes('link').href ?? '') }
}

function applyLink(href: string) {
  const ed = editor.value
  const range = linkRange
  if (!ed || !range) {
    linkRange = null
    body.linking.value = null
    return
  }
  const url = href.trim()
  if (!url) {
    linkRange = null
    body.linking.value = null
    ed.chain().focus().setTextSelection(range).extendMarkRange('link').unsetLink().run()
    return
  }
  const safe = safeHref(url)
  if (!safe) {
    // Keep link input open so the person can fix a typo instead of losing what they typed
    notify('Введите корректный адрес (https://…, mailto:… или домен)', undefined, 3000)
    return
  }
  linkRange = null
  body.linking.value = null
  ed.chain().focus().setTextSelection(range).extendMarkRange('link').setLink({ href: safe }).run()
}

function cancelLink() {
  const range = linkRange
  linkRange = null
  if (!mine()) return
  body.linking.value = null
  const ed = editor.value
  if (!ed || ed.isDestroyed) return
  const chain = ed.chain().focus()
  if (range) chain.setTextSelection(range)
  chain.run()
}

/**
 * The selected words leave their line (v23, A6, S1): the line closes up (a whole sentence takes its full stop, no space
 * before punctuation, a line left empty goes) and the caret stays where the words were. Returns the words as a row
 * names them and the body before the cut, for the undo; null when nothing is selected
 */
function cutSelection(): { text: string, before: BodyDoc } | null {
  const ed = editor.value
  if (!ed) return null
  const { state } = ed
  const sel = state.selection
  const $from = sel.$from
  if (sel.empty || !$from.parent.isTextblock) return null
  const start = $from.start()
  const end = $from.end()
  const from = sel.from
  const to = Math.min(sel.to, end)
  const words = state.doc.textBetween(from, to, ' ', n => n.type.name === 'mention' ? data.nameOf(String(n.attrs.id), n.attrs.label) : '')
  const text = subText(words)
  if (!text) return null
  const leaf = () => '￼'
  const c = closeUp(state.doc.textBetween(start, from, '', leaf), state.doc.textBetween(to, end, '', leaf))
  if (pending) flush()
  const before = ed.getJSON() as BodyDoc
  const tr = state.tr
  const a = from - c.cutBefore
  if (c.join) tr.insertText(c.join, a, to + c.cutAfter)
  else tr.delete(a, to + c.cutAfter)
  let caret = a + c.join.length
  if (c.capital) {
    const ch = tr.doc.textBetween(caret, caret + 1)
    if (ch && ch !== ch.toUpperCase()) tr.insertText(ch.toUpperCase(), caret, caret + 1)
  }
  // A line left empty goes, with the list item or quote that held only it (never a required toggle summary)
  const $a = tr.doc.resolve(Math.min(caret, tr.doc.content.size))
  if ($a.parent.isTextblock && !$a.parent.content.size && $a.parent.type.name !== 'detailsSummary') {
    let d = $a.depth
    while (d > 1 && $a.node(d - 1).childCount === 1) d--
    if (d > 1 || tr.doc.childCount > 1) {
      const at = $a.before(d)
      tr.delete(at, $a.after(d))
      caret = Math.max(0, at - 1)
    }
  }
  tr.setSelection(TextSelection.near(tr.doc.resolve(Math.min(caret, tr.doc.content.size))))
  // Not a step of the editor's undo: the words went to a row, and only the cut's own undo brings them back with it gone
  tr.setMeta('addToHistory', false)
  ed.view.dispatch(tr)
  pending = true
  flush()
  return { text, before }
}

/**
 * The ring of the selection face. On a record «Сделать подпунктом» (v23): the words become the record's last subitem.
 * On a page note «Сделать записью» (v24, И9): they become the newest record of the page, in its first view, with no
 * group and no date (reading dates is Авто's job). Both are medium: the toast puts the words back and takes the row away
 */
function recordDepth(id: string): number {
  let d = 0
  const seen = new Set<string>([id])
  let p = data.records[id]?.parentId ?? null
  while (p && !seen.has(p)) {
    seen.add(p)
    d++
    p = data.records[p]?.parentId ?? null
  }
  return d
}

function toSub() {
  const owner = { ...props.owner }
  const rec = owner.kind === 'record' ? data.records[owner.id] : undefined
  const page = owner.kind === 'page' ? data.pages[owner.id] : undefined
  if ((!rec && !page) || (rec && recordDepth(rec.id) >= 2)) return
  const cut = cutSelection()
  if (!cut) return
  const made = data.addRecord({ pageId: rec?.pageId ?? owner.id, parentId: rec?.id ?? null, text: cut.text }, 'inline')
  if (rec) {
    const host = data.pages[rec.pageId]
    if (host && host.kind === 'page' && !host.hasSubitems) data.updatePage(host.id, { hasSubitems: true })
  }
  if (page) ui.firstView = page.id
  // The new row scrolls into view as it mounts; the edges settle after that
  void nextTick(settleSoon)
  const expectedDoc = editor.value!.state.doc
  const expectedRec = JSON.stringify(data.records[made.id])
  const undo = () => {
    lastCut = null
    const ed = editor.value
    const docIntact = !ed || ed.isDestroyed || ed.state.doc.eq(expectedDoc)
    const recIntact = JSON.stringify(data.records[made.id]) === expectedRec
    if (!docIntact || !recIntact) {
      notify('Нельзя отменить — текст уже изменился', undefined, 3000)
      return
    }
    data.purgeRecords([made.id])
    // The words come back outside the editor's undo, as they left: ↶ never cuts them again with no row to hold them
    if (ed && !ed.isDestroyed) {
      takeIn(ed, cut.before, false)
      stored = JSON.stringify(cut.before)
    }
    data.setBody(owner, cut.before)
  }
  const id = notify(rec ? 'Строка стала подпунктом' : 'Строка стала записью', { label: 'Отменить', run: undo })
  // Keep immediate undo, but yield its slot to «Повторить» if either half of the cut was refused.
  void data.flush().then(() => {
    if (ui.notice?.id === id && data.unsaved && data.writeFailed?.ids.some(key => key === made.id || key === owner.id)) ui.notice = null
  })
  lastCut = {
    doc: expectedDoc,
    notice: id,
    rec: made.id,
    as: expectedRec,
    undo: () => {
      if (ui.notice?.id === id) ui.notice = null
      undo()
    }
  }
  refresh()
}

/**
 * The last cut: ↶ and Ctrl Z undo it whole, as the notice's «Отменить», only while that notice shows, the row is as the
 * cut made it and the text as the cut left it. After that the cut is final, and ↶ goes on to earlier edits of the text,
 * never deleting the row
 */
let lastCut: { doc: PMNode, notice: number, rec: string, as: string, undo: () => void } | null = null
const cutLive = () => !!lastCut && ui.notice?.id === lastCut.notice && JSON.stringify(data.records[lastCut.rec]) === lastCut.as
  && !!editor.value && editor.value.state.doc.eq(lastCut.doc)
// ↶ goes off with the notice
watch(() => ui.notice?.id, () => {
  if (lastCut && !cutLive()) lastCut = null
  refresh()
})

function undoCut() {
  if (!cutLive()) return false
  lastCut!.undo()
  return true
}

const actions: BodyActions = {
  done: () => done(),
  undo: () => {
    if (!undoCut()) editor.value?.chain().focus().undo().run()
    else editor.value?.commands.focus()
  },
  toggle: kind => applyKind(kind),
  mark: m => editor.value?.chain().focus()[m === 'bold' ? 'toggleBold' : 'toggleItalic']().run(),
  mention: () => startMention(),
  pickMention: t => pickMention(t),
  cancelMention: () => cancelMention(),
  link: () => link(),
  applyLink: href => applyLink(href),
  cancelLink: () => cancelLink(),
  toSub: () => toSub(),
  pickSlash: item => pickSlash(item),
  refocus: () => {
    if (mine()) editor.value?.commands.focus()
  }
}

const session: BodySession = {
  owner: { ...props.owner },
  flush,
  root: null as unknown as HTMLElement,
  canSub: props.owner.kind !== 'template' && (props.owner.kind !== 'record' || recordDepth(props.owner.id) < 2),
  subLabel: props.owner.kind === 'record' ? 'Сделать подпунктом' : 'Сделать записью',
  actions
}

// ---------- clickable links, Back layers & viewport-clamped slash menu ----------

const linkPop = ref<{ href: string, pos: number, left: number, top: number } | null>(null)

useBackLayer(() => !isDesktop.value && Boolean(linkPop.value), () => {
  linkPop.value = null
}, 2)
useBackLayer(() => !isDesktop.value && mine() && Boolean(body.linking.value), () => {
  cancelLink()
}, 2)
useBackLayer(() => !isDesktop.value && mine() && Boolean(body.mention.value), () => {
  cancelMention()
}, 2)

function onEditorClick(e: MouseEvent) {
  const anchor = (e.target as Element | null)?.closest('a[href]') as HTMLAnchorElement | null
  if (!anchor) {
    linkPop.value = null
    return
  }
  const href = safeHref(anchor.getAttribute('href') ?? '')
  if (!href) {
    linkPop.value = null
    return
  }
  if (e.metaKey || e.ctrlKey) {
    e.preventDefault()
    window.open(href, '_blank', 'noopener,noreferrer')
    linkPop.value = null
    return
  }
  e.preventDefault()
  const ed = editor.value
  if (!ed) return
  let pos = ed.state.selection.from
  try {
    pos = ed.view.posAtDOM(anchor, 0)
  } catch { /* fallback to selection */ }
  const rect = anchor.getBoundingClientRect()
  const width = 272
  const vw = window.visualViewport?.width ?? window.innerWidth
  const vh = window.visualViewport?.height ?? window.innerHeight
  const barRoom = !isDesktop.value && mine() ? (body.barEl.value?.offsetHeight ?? 52) + 8 : 0
  const usableBottom = vh - barRoom
  const left = Math.max(8, Math.min(rect.left, vw - width - 8))
  const top = rect.bottom + 48 > usableBottom ? Math.max(8, Math.min(rect.top - 46, usableBottom - 46)) : rect.bottom + 6
  linkPop.value = { href, pos, left, top }
}

function editLinkPop() {
  const ed = editor.value
  const pop = linkPop.value
  if (!ed || !pop) return
  linkPop.value = null
  ed.chain().focus().setTextSelection(pop.pos).extendMarkRange('link').run()
  link()
}

function removeLinkPop() {
  const ed = editor.value
  const pop = linkPop.value
  if (!ed || !pop) return
  linkPop.value = null
  ed.chain().focus().setTextSelection(pop.pos).extendMarkRange('link').unsetLink().run()
}

const slashStyle = computed(() => {
  const s = body.slash.value
  if (!s) return undefined
  const width = 272
  const estHeight = Math.min(288, s.items.length * 34 + 14)
  const vw = typeof window !== 'undefined' ? window.innerWidth : 1024
  const vh = typeof window !== 'undefined' ? window.innerHeight : 768
  const left = Math.max(8, Math.min(s.rect.left - 8, vw - width - 8))
  const fitsBelow = s.rect.bottom + 6 + estHeight <= vh - 8
  const top = fitsBelow
    ? s.rect.bottom + 6
    : Math.max(8, s.rect.top - 6 - estHeight)
  return { left: `${left}px`, top: `${top}px` }
})

watch(() => body.slash.value?.hi, (hi) => {
  if (hi === undefined || !mine()) return
  void nextTick(() => {
    const opt = slashList.value?.querySelectorAll<HTMLElement>('[role="option"]')[hi]
    opt?.scrollIntoView({ block: 'nearest' })
  })
})

function onSlashScroll() {
  const ed = editor.value
  if (ed && slashProps && mine()) exitSuggestion(ed.view, SLASH_KEY)
}

watch(() => Boolean(body.slash.value && mine()), (on) => {
  if (on) document.addEventListener('scroll', onSlashScroll, true)
  else document.removeEventListener('scroll', onSlashScroll, true)
})

// ---------- focus: the session starts with the caret and ends with «Готово», Esc or a tap outside ----------

let outsideDown: { x: number, y: number } | null = null

function onFocus() {
  if (!mine()) {
    body.begin(session)
    document.addEventListener('pointerdown', outsideStart, true)
    document.addEventListener('pointerup', outsideEnd, true)
    document.addEventListener('pointercancel', outsideCancel, true)
    window.visualViewport?.addEventListener('resize', settleSoon)
    watchScroller()
  }
  emit('focus', true)
  refresh()
  settleSoon()
}

let blurTimer: ReturnType<typeof setTimeout> | undefined
let coordsRaf = 0
let settleRaf = 0

function onLinkPopKey(e: KeyboardEvent) {
  if (e.key !== 'Escape' || !linkPop.value) return
  e.preventDefault()
  e.stopPropagation()
  linkPop.value = null
  if (mine()) editor.value?.commands.focus()
}
function onLinkPopOutside(e: PointerEvent) {
  if (!linkPop.value) return
  const target = e.target as Element | null
  if (target?.closest('[data-body-keep]')) return
  linkPop.value = null
}
function onLinkPopScroll() {
  if (linkPop.value) linkPop.value = null
}
watch(() => Boolean(linkPop.value), (on) => {
  if (on) {
    document.addEventListener('keydown', onLinkPopKey, true)
    document.addEventListener('pointerdown', onLinkPopOutside, true)
    document.addEventListener('scroll', onLinkPopScroll, true)
  } else {
    document.removeEventListener('keydown', onLinkPopKey, true)
    document.removeEventListener('pointerdown', onLinkPopOutside, true)
    document.removeEventListener('scroll', onLinkPopScroll, true)
  }
})

function onBlur() {
  flush()
  clearTimeout(blurTimer)
  blurTimer = setTimeout(() => {
    blurTimer = undefined
    if (!mine() || editor.value?.isFocused) return
    if (body.keeps(document.activeElement)) return
    finish()
  }, 0)
}

function outsideStart(e: PointerEvent) {
  if (!mine() || body.keeps(e.target as Element)) {
    outsideDown = null
    return
  }
  outsideDown = { x: e.clientX, y: e.clientY }
}

function outsideEnd(e: PointerEvent) {
  if (!outsideDown) return
  const dist = Math.hypot(e.clientX - outsideDown.x, e.clientY - outsideDown.y)
  outsideDown = null
  if (dist >= 8 || !mine() || body.keeps(e.target as Element)) return
  editor.value?.commands.blur()
  finish()
}

function outsideCancel() {
  outsideDown = null
}

function finish() {
  clearTimeout(blurTimer)
  blurTimer = undefined
  clearTimeout(settleTimer)
  settleTimer = undefined
  cancelAnimationFrame(settleRaf)
  settleRaf = 0
  cancelAnimationFrame(coordsRaf)
  coordsRaf = 0
  outsideDown = null
  flush()
  seeded = null
  linkRange = null
  linkPop.value = null
  document.removeEventListener('pointerdown', outsideStart, true)
  document.removeEventListener('pointerup', outsideEnd, true)
  document.removeEventListener('pointercancel', outsideCancel, true)
  document.removeEventListener('keydown', onLinkPopKey, true)
  document.removeEventListener('pointerdown', onLinkPopOutside, true)
  document.removeEventListener('scroll', onLinkPopScroll, true)
  document.removeEventListener('scroll', onSlashScroll, true)
  window.visualViewport?.removeEventListener('resize', settleSoon)
  sized?.disconnect()
  sized = null
  if (mine()) body.end(session)
  emit('focus', false)
}

/** «Готово»: leaves the text, which is the save, and brings the composer back */
function done() {
  const ed = editor.value
  if (ed && mentionProps) exitSuggestion(ed.view, MENTION_KEY)
  ed?.commands.blur()
  window.getSelection()?.removeAllRanges()
  finish()
}

let caretTop = 0
function onTransaction() {
  const ed = editor.value
  if (!ed || !mine()) return
  const sel = ed.state.selection
  if (seeded && (sel.from !== seeded.from || sel.to !== seeded.to)) clearSeeded()
  refresh()
  if (!isDesktop.value && !coordsRaf) {
    coordsRaf = requestAnimationFrame(() => {
      coordsRaf = 0
      const cur = editor.value
      if (!cur || cur.isDestroyed || !mine()) return
      const top = cur.view.coordsAtPos(cur.state.selection.head).top
      if (Math.abs(top - caretTop) > 12) settleSoon()
    })
  }
}

/** Phone, keyboard up: the caret's line and one above it in view, and neither edge cuts a line or a row */
let settleTimer: ReturnType<typeof setTimeout> | undefined
/** The text's scroll area changes height with the keyboard, the bar's faces and a toast over the bar: settle again */
let sized: ResizeObserver | null = null
function watchScroller() {
  const scroller = editor.value?.view.dom.closest('.overflow-y-auto')
  if (isDesktop.value || !scroller || sized) return
  sized = new ResizeObserver(() => settleSoon())
  sized.observe(scroller)
}
function settleSoon() {
  if (isDesktop.value) return
  clearTimeout(settleTimer)
  settleTimer = setTimeout(() => {
    settleTimer = undefined
    cancelAnimationFrame(settleRaf)
    settleRaf = requestAnimationFrame(() => {
      settleRaf = 0
      settle()
    })
  }, 80)
}
function settle() {
  const ed = editor.value
  if (!ed || ed.isDestroyed || !mine() || !ed.isFocused) return
  const scroller = ed.view.dom.closest('.overflow-y-auto') as HTMLElement | null
  if (!scroller) return
  const lh = bodyLineHeight(ed.view.dom)
  const line = () => {
    const c = ed.view.coordsAtPos(ed.state.selection.head)
    const top = c.top - (lh - (c.bottom - c.top)) / 2
    caretTop = c.top
    return { top: top - lh, bottom: top + lh }
  }
  const box = scroller.getBoundingClientRect()
  const topInset = Number.parseFloat(getComputedStyle(scroller).getPropertyValue('--sticky-top')) || 0
  const topEdge = box.top + topInset
  const first = line()
  if (first.bottom > box.bottom) scroller.scrollTop += first.bottom - box.bottom
  else if (first.top < topEdge) scroller.scrollTop -= topEdge - first.top
  settleEdges(scroller, line())
  caretTop = ed.view.coordsAtPos(ed.state.selection.head).top
}

function focusEnd() {
  const ed = editor.value
  if (!ed || ed.isDestroyed) return
  const last = ed.state.doc.lastChild
  if (last && (last.type.name === 'horizontalRule' || (last.type.name === 'details' && last.attrs.open === false))) {
    const pos = ed.state.doc.content.size
    const tr = ed.state.tr.insert(pos, ed.state.schema.nodes.paragraph!.create())
    tr.setSelection(TextSelection.create(tr.doc, pos + 1))
    ed.view.dispatch(tr.scrollIntoView())
    ed.commands.focus()
    return
  }
  ed.commands.focus('end')
}

defineExpose({
  focus: (where: 'start' | 'end' = 'end') => where === 'end' ? focusEnd() : editor.value?.commands.focus(where)
})
</script>

<template>
  <div @click="onEditorClick">
    <BodyView
      v-if="!ready"
      :doc="doc"
      :placeholder="placeholder"
    />
    <EditorContent
      v-show="ready"
      :editor="editor"
    />
    <!-- Link popover when tapping/clicking a link inside editable text -->
    <Teleport
      v-if="linkPop"
      to="body"
    >
      <div
        class="raised fixed z-50 flex max-w-68 items-center gap-1 rounded-card border border-line bg-elev p-1 shadow-float dark:border-line2"
        :style="{ left: `${linkPop.left}px`, top: `${linkPop.top}px` }"
        role="toolbar"
        aria-label="Действия со ссылкой"
        data-body-keep
        @mousedown.prevent
        @pointerdown.prevent
      >
        <a
          :href="linkPop.href"
          target="_blank"
          rel="noopener noreferrer nofollow"
          class="hit-y-44 relative inline-flex h-8 min-w-0 flex-1 items-center gap-1.5 rounded-item px-2 text-13 font-medium text-accent-ink transition-colors hover:bg-hover"
          @click="linkPop = null"
        >
          <UIcon
            name="i-lucide-external-link"
            class="size-3.5 shrink-0"
          />
          <span class="truncate">{{ shortUrl(linkPop.href) }}</span>
        </a>
        <button
          type="button"
          class="hit-y-44 relative flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-item text-toned transition-colors hover:bg-hover hover:text-highlighted"
          aria-label="Изменить ссылку"
          @click="editLinkPop"
        >
          <UIcon
            name="i-lucide-pencil"
            class="size-3.5"
          />
        </button>
        <button
          type="button"
          class="hit-y-44 relative flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-item text-toned transition-colors hover:bg-hover hover:text-highlighted"
          aria-label="Убрать ссылку"
          @click="removeLinkPop"
        >
          <UIcon
            name="i-lucide-unlink"
            class="size-3.5"
          />
        </button>
      </div>
    </Teleport>
    <!-- «/» on desktop: the caret face's tools at the caret, each with its Markdown shortcut -->
    <Teleport
      v-if="body.slash.value && body.session.value === session"
      to="body"
    >
      <div
        ref="slashList"
        class="raised fixed z-50 max-h-72 w-68 overflow-y-auto rounded-card border border-line bg-default p-1.5 shadow-float dark:border-line2"
        :style="slashStyle"
        role="listbox"
        aria-label="Вставить"
        data-body-keep
        @mousedown.prevent
        @pointerdown.prevent
      >
        <button
          v-for="(item, i) in body.slash.value.items"
          :key="item.kind"
          type="button"
          role="option"
          :aria-selected="i === body.slash.value.hi"
          class="flex h-8.5 w-full cursor-pointer items-center gap-2.5 rounded-item px-2 text-left text-sm"
          :class="i === body.slash.value.hi ? 'bg-muted text-highlighted' : 'text-default hover:bg-hover'"
          @click="pickSlash(item)"
        >
          <UIcon
            :name="item.icon"
            class="size-4 shrink-0 text-toned"
          />
          <span class="min-w-0 flex-1 truncate">{{ item.label }}</span>
          <UKbd :value="item.keys" />
        </button>
      </div>
    </Teleport>
  </div>
</template>
