<script setup lang="ts">
// The editor of one body (v23), Tiptap with only what item 3 allows. Loaded on first use by BodyField. At rest it looks
// exactly like the text (BodyView draws it until the editor is ready); focused, the editing bar takes the composer's slot
// of its surface (useBodyEditing) and drives it through `actions`. Every change saves, debounced; leaving the text saves
// at once. Mentions feed «Связано» through the store.
import { computed, nextTick, onBeforeUnmount, onMounted, ref } from 'vue'
import { EditorContent, useEditor } from '@tiptap/vue-3'
import type { Editor, Range } from '@tiptap/core'
import { TextSelection } from '@tiptap/pm/state'
import { exitSuggestion, type SuggestionProps } from '@tiptap/suggestion'
import type { BodyDoc } from '~/domain/types'
import { mentionOptions, type BodyOwner, type MentionTarget } from '~/domain/body'
import { MAX_RECORD_DEPTH, recordDepth } from '~/domain/tree'
import { safeHref } from '~/domain/props'
import { useDataStore } from '~/stores/data'
import { useFind } from '~/composables/useFind'
import { useNotify } from '~/composables/useNotify'
import { useScreen } from '~/composables/useScreen'
import { useBackLayer } from '~/composables/useBackLayer'
import { useBodyEditing, type BodyActions, type BodyKind, type BodySession, type SlashItem } from '~/composables/useBodyEditing'
import { bodyExtensions, INPUT_RULES, MENTION_KEY, SLASH_KEY } from './extensions'
import { bodyLineHeight, settleEdges } from './settle'
import { useBodyPersistence } from './useBodyPersistence'
import { useBodyCut } from './useBodyCut'
import BodyView from './BodyView'
import BodyPopovers, { type LinkPop } from './BodyPopovers.vue'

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

// ---------- saving & lifecycle order ----------

const persistence = useBodyPersistence({
  owner: () => props.owner,
  doc: () => props.doc,
  getEditor: () => editor.value
})

// Register unmount cleanup BEFORE useEditor() so Vue runs finish() while Tiptap is still alive.
onMounted(() => persistence.attach())
onBeforeUnmount(() => {
  persistence.detach()
  finish()
})

// ---------- the editor ----------

let mentionProps: SuggestionProps<MentionTarget> | null = null
let slashProps: SuggestionProps<SlashItem> | null = null
/** The selection face's «@»: the selected words are the query, and the chip takes their place */
let seeded: Range | null = null
let linkRange: Range | null = null
const ready = ref(false)
const linkPop = ref<LinkPop | null>(null)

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
    onUndo: () => bodyCut.undoCut(),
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
    persistence.syncBaseline(ed)
    ready.value = true
    if (props.autofocus) void nextTick(() => ed.commands.focus(props.autofocus!))
  },
  onFocus: () => onFocus(),
  onBlur: () => onBlur(),
  onUpdate: ({ editor: ed }) => {
    linkPop.value = null
    persistence.scheduleSave(ed)
  },
  onTransaction: () => onTransaction()
})

const bodyCut = useBodyCut({
  owner: () => props.owner,
  getEditor: () => editor.value,
  isPending: persistence.isPending,
  flush: persistence.flush,
  markDirtyAndFlush: persistence.markDirtyAndFlush,
  restoreWithoutHistory: persistence.restoreWithoutHistory,
  settleSoon: () => settleSoon(),
  refresh: () => refresh()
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
    canUndo: ed.can().undo() || bodyCut.cutLive(),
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

function closeSlash() {
  const ed = editor.value
  if (ed && slashProps && mine()) exitSuggestion(ed.view, SLASH_KEY)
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

const actions: BodyActions = {
  done: () => done(),
  undo: () => {
    if (!bodyCut.undoCut()) editor.value?.chain().focus().undo().run()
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
  toSub: () => bodyCut.toSub(),
  pickSlash: item => pickSlash(item),
  refocus: () => {
    if (mine()) editor.value?.commands.focus()
  }
}

const session: BodySession = {
  owner: { ...props.owner },
  flush: persistence.flush,
  root: null as unknown as HTMLElement,
  canSub: props.owner.kind !== 'template' && (props.owner.kind !== 'record' || recordDepth(data.records, props.owner.id) < MAX_RECORD_DEPTH),
  subLabel: props.owner.kind === 'record' ? 'Сделать подпунктом' : 'Сделать записью',
  actions
}

// ---------- clickable links & Back layers ----------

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

function closeLinkPop(refocus: boolean) {
  linkPop.value = null
  if (refocus && mine()) editor.value?.commands.focus()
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

function onBlur() {
  persistence.flush()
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
  persistence.flush()
  seeded = null
  linkRange = null
  linkPop.value = null
  document.removeEventListener('pointerdown', outsideStart, true)
  document.removeEventListener('pointerup', outsideEnd, true)
  document.removeEventListener('pointercancel', outsideCancel, true)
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
    <BodyPopovers
      :link-pop="linkPop"
      :slash="body.slash.value"
      :active="body.session.value === session"
      @close-link="closeLinkPop"
      @edit-link="editLinkPop"
      @remove-link="removeLinkPop"
      @pick-slash="pickSlash"
      @close-slash="closeSlash"
    />
  </div>
</template>
