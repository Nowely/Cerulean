// What a body's editor is built from (v23+): StarterKit with paragraph, one heading level, bullets,
// numbered lists, quote, codeBlock (with copy button), divider, bold, italic, Link (autolink) and undo;
// custom Callout and collapsible Details/Toggle blocks; Mention whose suggestion feeds the editing bar;
// Markdown shortcuts as input rules; «/» on desktop; the keys the bar names.
// The composer's field (v24, item 12) is a minimal editor of the same Mention: Document, Paragraph, Text and undo, no marks
// and no input rules; its suggestion feeds the «@» row in the dock.
import { Extension, InputRule, Node, mergeAttributes, textblockTypeInputRule, wrappingInputRule, type Editor, type Range } from '@tiptap/core'
import StarterKit from '@tiptap/starter-kit'
import Mention from '@tiptap/extension-mention'
import Placeholder from '@tiptap/extension-placeholder'
import Suggestion, { type SuggestionKeyDownProps, type SuggestionProps } from '@tiptap/suggestion'
import { Plugin, PluginKey, TextSelection } from '@tiptap/pm/state'
import type { Node as PMNode } from '@tiptap/pm/model'
import { VueNodeViewRenderer } from '@tiptap/vue-3'
import type { MentionTarget } from '~/domain/body'
import { safeHref } from '~/domain/props'
import { fold } from '~/domain/text'
import type { SlashItem } from '~/composables/useBodyEditing'
import MentionNode from './MentionNode.vue'
import CalloutNode from './CalloutNode.vue'
import DetailsNode from './DetailsNode.vue'
import TaskItemNode from './TaskItemNode.vue'

declare module '@tiptap/core' {
  interface Commands<ReturnType> {
    callout: {
      toggleCallout: () => ReturnType
    }
    details: {
      setDetails: () => ReturnType
      unsetDetails: () => ReturnType
      toggleDetails: () => ReturnType
    }
    taskList: {
      toggleTaskList: () => ReturnType
    }
  }
}

export const MENTION_KEY = new PluginKey('bodyMention')
export const SLASH_KEY = new PluginKey('bodySlash')
export const COMPOSER_MENTION_KEY = new PluginKey('composerMention')
const CODE_BLOCK_VIEW_KEY = new PluginKey('bodyCodeBlockView')
const DETAILS_CARET_KEY = new PluginKey('bodyDetailsCaret')

/** «/»: the caret face's tools, each with its Markdown shortcut and RU/EN search aliases */
const SLASH_ITEMS: SlashItem[] = [
  { kind: 'heading', label: 'Заголовок', keys: '#', icon: 'i-cer-body-heading', aliases: ['h', 'h2', 'heading', 'title'] },
  { kind: 'todo', label: 'Чек-лист', keys: '[]', icon: 'i-lucide-square-check', aliases: ['todo', 'task', 'check', 'чек', 'чеклист', 'флажок', 'задача'] },
  { kind: 'bullet', label: 'Список', keys: '-', icon: 'i-cer-body-list', aliases: ['list', 'ul', 'bullet', 'пункты'] },
  { kind: 'ordered', label: 'Нумерованный список', keys: '1.', icon: 'i-cer-body-numbered', aliases: ['ol', 'numbered', 'числа'] },
  { kind: 'quote', label: 'Цитата', keys: '>', icon: 'i-cer-body-quote', aliases: ['quote', 'blockquote'] },
  { kind: 'callout', label: 'Выноска', keys: '::', icon: 'i-lucide-lightbulb', aliases: ['callout', 'note', 'важно', 'заметка', 'блок'] },
  { kind: 'code', label: 'Блок кода', keys: '```', icon: 'i-lucide-code-2', aliases: ['code', 'код', 'pre', 'snippet'] },
  { kind: 'toggle', label: 'Сворачиваемый блок', keys: '>>', icon: 'i-lucide-chevron-right-square', aliases: ['toggle', 'details', 'спойлер', 'скрыть', 'свернуть'] },
  { kind: 'hr', label: 'Разделитель', keys: '---', icon: 'i-lucide-minus', aliases: ['hr', 'divider', 'line', 'линия'] },
  { kind: 'mention', label: 'Упомянуть', keys: '@', icon: 'i-cer-body-at', aliases: ['mention', 'link', 'ссылка'] }
]

export interface BodyHooks {
  placeholder: string
  /** How a mention reads as text (copy, the editor's own text) */
  nameOf: (id: string, label?: string) => string
  mentionItems: (query: string) => MentionTarget[]
  /** The «@» face starts or follows the query; null when it ends */
  onMention: (props: SuggestionProps<MentionTarget> | null) => void
  onMentionKey: (props: SuggestionKeyDownProps) => boolean
  /** Whether «/» opens its tools here (desktop) */
  slash: () => boolean
  onSlash: (props: SuggestionProps<SlashItem> | null) => void
  onSlashKey: (props: SuggestionKeyDownProps) => boolean
  pickSlash: (editor: Editor, range: Range, item: SlashItem) => void
  /** Esc with nothing over the bar: «Готово» */
  onEscape: () => boolean
  /** Ctrl K: the link field with a selection, «Найти» without one */
  onModK: () => boolean
  /** Ctrl Z right after «Сделать записью» or «Сделать подпунктом»: the whole of it, before the editor's own undo */
  onUndo: () => boolean
}

const PUNCT = /^[,.;:!?…)»]$/

type MentionHooks = Pick<BodyHooks, 'nameOf' | 'mentionItems' | 'onMention' | 'onMentionKey'>

/** The one Mention both editors use: the chip (its glyph and live name) and a suggestion that feeds a strip, never a popup */
function mentionExtension(key: PluginKey, hooks: MentionHooks) {
  return Mention.extend({
    addNodeView() {
      return VueNodeViewRenderer(MentionNode, { stopEvent: () => true })
    }
  }).configure({
    deleteTriggerWithBackspace: true,
    renderText: ({ node }) => hooks.nameOf(String(node.attrs.id ?? ''), node.attrs.label ?? undefined),
    suggestion: {
      char: '@',
      pluginKey: key,
      allowSpaces: true,
      allow: ({ state, range }) => {
        const $from = state.doc.resolve(range.from)
        if ($from.parent.type.spec.code) return false
        const query = state.doc.textBetween(range.from + 1, range.to)
        if (/^\s/.test(query) || /\s{2,}/.test(query)) return false
        if (query.includes(' ') && !hooks.mentionItems(query).length) return false
        return true
      },
      items: ({ query }) => hooks.mentionItems(query),
      render: () => ({
        onStart: p => hooks.onMention(p),
        onUpdate: p => hooks.onMention(p),
        onExit: () => hooks.onMention(null),
        onKeyDown: p => hooks.onMentionKey(p)
      })
    }
  })
}

export interface ComposerHooks extends MentionHooks {
  /** Enter: the «@» row's marked name, or the send */
  onEnter: () => boolean
}

/** Backspace with nothing but spaces between a chip and the caret takes the chip whole (v24, item 12) */
function takeChip(editor: Editor): boolean {
  const { selection, doc } = editor.state
  if (!selection.empty) return false
  const $at = selection.$from
  let chip: { from: number, to: number } | null = null
  $at.parent.forEach((node, offset) => {
    const from = $at.start() + offset
    if (node.type.name === 'mention' && from + node.nodeSize <= $at.pos) chip = { from, to: from + node.nodeSize }
  })
  const found = chip as { from: number, to: number } | null
  if (!found || doc.textBetween(found.to, $at.pos).trim()) return false
  editor.view.dispatch(editor.state.tr.delete(found.from, $at.pos))
  return true
}

/** The composer's field: Document, Paragraph, Text, Mention and undo; Enter sends, Shift+Enter breaks the line */
export function composerExtensions(hooks: ComposerHooks) {
  const Keys = Extension.create({
    name: 'composerKeys',
    // Before the suggestion's own keys, so Enter is decided in one place
    priority: 1000,
    addKeyboardShortcuts() {
      return {
        'Enter': ({ editor }) => editor.view.composing ? false : hooks.onEnter(),
        'Shift-Enter': ({ editor }) => editor.commands.splitBlock(),
        'Backspace': ({ editor }) => takeChip(editor)
      }
    }
  })
  return [
    StarterKit.configure({
      blockquote: false,
      bold: false,
      bulletList: false,
      code: false,
      codeBlock: false,
      dropcursor: false,
      gapcursor: false,
      hardBreak: false,
      heading: false,
      horizontalRule: false,
      italic: false,
      link: false,
      listItem: false,
      listKeymap: false,
      orderedList: false,
      strike: false,
      trailingNode: false,
      underline: false
    }),
    mentionExtension(COMPOSER_MENTION_KEY, hooks),
    Keys
  ]
}

// ---------- rich block nodes: Callout, Details (Toggle), CodeBlock view ----------

/** Finds the nearest enclosing ancestor depth with the given node name, or -1 */
function findDepth($pos: TextSelection['$from'], name: string): number {
  for (let d = $pos.depth; d > 0; d--) {
    if ($pos.node(d).type.name === name) return d
  }
  return -1
}

/** Double-Enter on an empty trailing direct-child paragraph inside a wrapper (callout / detailsContent / blockquote) exits cleanly below it */
function exitOnEmptyTrailingEnter(editor: Editor, containerName: string, exitOuterName?: string): boolean {
  const { state } = editor
  const { selection } = state
  if (!selection.empty) return false
  const { $from } = selection
  if ($from.parent.type.name !== 'paragraph' || $from.parent.content.size > 0) return false
  const containerDepth = findDepth($from, containerName)
  if (containerDepth < 1 || $from.depth !== containerDepth + 1) return false
  const container = $from.node(containerDepth)
  if (container.childCount <= 1 || $from.index(containerDepth) !== container.childCount - 1) return false
  const outerDepth = exitOuterName ? findDepth($from, exitOuterName) : containerDepth
  if (outerDepth < 1) return false
  const paraStart = $from.before()
  const paraEnd = $from.after()
  const afterOuter = $from.after(outerDepth)
  const tr = state.tr
  tr.delete(paraStart, paraEnd)
  const insertAt = tr.mapping.map(afterOuter)
  tr.insert(insertAt, state.schema.nodes.paragraph!.create())
  tr.setSelection(TextSelection.create(tr.doc, insertAt + 1))
  editor.view.dispatch(tr.scrollIntoView())
  return true
}

const Callout = Node.create({
  name: 'callout',
  group: 'block',
  content: 'block+',
  defining: true,
  addAttributes() {
    return {
      icon: { default: 'bulb' }
    }
  },
  parseHTML() {
    return [{ tag: 'div[data-type="callout"]' }]
  },
  renderHTML({ HTMLAttributes }) {
    return ['div', mergeAttributes(HTMLAttributes, { 'data-type': 'callout', 'class': 'body-callout' }), 0]
  },
  addNodeView() {
    return VueNodeViewRenderer(CalloutNode)
  },
  addCommands() {
    return {
      toggleCallout: () => ({ commands }) => commands.toggleWrap(this.name)
    }
  },
  addInputRules() {
    return [wrappingInputRule({ find: /^::\s$/, type: this.type })]
  },
  addKeyboardShortcuts() {
    return {
      Enter: ({ editor }) => exitOnEmptyTrailingEnter(editor, 'callout'),
      Backspace: ({ editor }) => {
        const { selection } = editor.state
        if (!selection.empty || selection.$from.parentOffset !== 0) return false
        const d = findDepth(selection.$from, 'callout')
        if (d < 1 || selection.$from.depth !== d + 1 || selection.$from.index(d) !== 0) return false
        return editor.commands.lift(this.name)
      }
    }
  }
})

const DetailsSummary = Node.create({
  name: 'detailsSummary',
  content: 'inline*',
  defining: true,
  isolating: true,
  parseHTML() {
    return [{ tag: 'div[data-type="detailsSummary"]' }]
  },
  renderHTML({ HTMLAttributes }) {
    return ['div', mergeAttributes(HTMLAttributes, { 'data-type': 'detailsSummary', 'class': 'body-toggle-summary' }), 0]
  },
  addKeyboardShortcuts() {
    return {
      Enter: ({ editor }) => {
        const { state } = editor
        const { selection } = state
        if (selection.$from.parent.type.name !== 'detailsSummary') return false
        const detailsDepth = findDepth(selection.$from, 'details')
        if (detailsDepth < 1) return false
        const detailsNode = selection.$from.node(detailsDepth)
        const detailsStart = selection.$from.before(detailsDepth)
        const detailsEnd = selection.$from.after(detailsDepth)
        const tr = state.tr
        if (detailsNode.attrs.open === false) {
          tr.insert(detailsEnd, state.schema.nodes.paragraph!.create())
          tr.setSelection(TextSelection.create(tr.doc, detailsEnd + 1))
          editor.view.dispatch(tr.scrollIntoView())
          return true
        }
        const summaryEnd = selection.$from.end()
        const tail = selection.to < summaryEnd ? state.doc.slice(selection.to, summaryEnd).content : null
        if (selection.from < summaryEnd) tr.delete(selection.from, summaryEnd)
        const contentStart = tr.mapping.map(detailsStart + 1 + detailsNode.child(0).nodeSize)
        if (tail && tail.size > 0) {
          tr.insert(contentStart + 1, state.schema.nodes.paragraph!.create(null, tail))
          tr.setSelection(TextSelection.create(tr.doc, contentStart + 2))
        } else {
          tr.setSelection(TextSelection.near(tr.doc.resolve(contentStart + 1)))
        }
        editor.view.dispatch(tr.scrollIntoView())
        return true
      },
      Backspace: ({ editor }) => {
        const { selection } = editor.state
        if (!selection.empty || selection.$from.parentOffset !== 0) return false
        if (selection.$from.parent.type.name !== 'detailsSummary') return false
        return editor.commands.unsetDetails()
      },
      ArrowDown: ({ editor }) => {
        const { state } = editor
        const { selection } = state
        if (!selection.empty || selection.$from.parent.type.name !== 'detailsSummary') return false
        const detailsDepth = findDepth(selection.$from, 'details')
        if (detailsDepth < 1) return false
        if (selection.$from.node(detailsDepth).attrs.open !== false) return false
        const after = selection.$from.after(detailsDepth)
        if (after >= state.doc.content.size) {
          const tr = state.tr.insert(after, state.schema.nodes.paragraph!.create())
          tr.setSelection(TextSelection.create(tr.doc, after + 1))
          editor.view.dispatch(tr.scrollIntoView())
          return true
        }
        editor.view.dispatch(state.tr.setSelection(TextSelection.near(state.doc.resolve(after), 1)).scrollIntoView())
        return true
      },
      ArrowRight: ({ editor }) => {
        const { state } = editor
        const { selection } = state
        if (!selection.empty || selection.$from.parent.type.name !== 'detailsSummary') return false
        if (selection.$from.parentOffset !== selection.$from.parent.content.size) return false
        const detailsDepth = findDepth(selection.$from, 'details')
        if (detailsDepth < 1) return false
        if (selection.$from.node(detailsDepth).attrs.open !== false) return false
        const after = selection.$from.after(detailsDepth)
        if (after >= state.doc.content.size) {
          const tr = state.tr.insert(after, state.schema.nodes.paragraph!.create())
          tr.setSelection(TextSelection.create(tr.doc, after + 1))
          editor.view.dispatch(tr.scrollIntoView())
          return true
        }
        editor.view.dispatch(state.tr.setSelection(TextSelection.near(state.doc.resolve(after), 1)).scrollIntoView())
        return true
      }
    }
  }
})

const DetailsContent = Node.create({
  name: 'detailsContent',
  content: 'block+',
  defining: true,
  isolating: true,
  parseHTML() {
    return [{ tag: 'div[data-type="detailsContent"]' }]
  },
  renderHTML({ HTMLAttributes }) {
    return ['div', mergeAttributes(HTMLAttributes, { 'data-type': 'detailsContent', 'class': 'body-toggle-content' }), 0]
  },
  addKeyboardShortcuts() {
    return {
      Enter: ({ editor }) => exitOnEmptyTrailingEnter(editor, 'detailsContent', 'details'),
      Backspace: ({ editor }) => {
        const { state } = editor
        const { selection } = state
        if (!selection.empty || selection.$from.parentOffset !== 0) return false
        const contentDepth = findDepth(selection.$from, 'detailsContent')
        if (contentDepth < 1 || selection.$from.depth !== contentDepth + 1) return false
        if (selection.$from.parent.type.name !== 'paragraph' || selection.$from.index(contentDepth) !== 0) return false
        const detailsDepth = findDepth(selection.$from, 'details')
        if (detailsDepth < 1) return false
        const detailsNode = selection.$from.node(detailsDepth)
        const summaryEnd = selection.$from.before(detailsDepth) + detailsNode.child(0).nodeSize
        editor.view.dispatch(state.tr.setSelection(TextSelection.create(state.doc, summaryEnd)).scrollIntoView())
        return true
      }
    }
  }
})

const Details = Node.create({
  name: 'details',
  group: 'block',
  content: 'detailsSummary detailsContent',
  defining: true,
  isolating: true,
  addAttributes() {
    return {
      open: {
        default: true,
        parseHTML: el => el.getAttribute('data-open') !== 'false',
        renderHTML: attrs => ({ 'data-open': attrs.open === false ? 'false' : 'true' })
      }
    }
  },
  parseHTML() {
    return [{ tag: 'div[data-type="details"]' }]
  },
  renderHTML({ HTMLAttributes }) {
    return ['div', mergeAttributes(HTMLAttributes, { 'data-type': 'details', 'class': 'body-toggle' }), 0]
  },
  addNodeView() {
    return VueNodeViewRenderer(DetailsNode, {
      stopEvent: ({ event }) => (event.target as Element | null)?.closest?.('.body-toggle-btn') != null
    })
  },
  addCommands() {
    return {
      setDetails: () => ({ state, dispatch }) => {
        const { $from } = state.selection
        if (findDepth($from, 'details') >= 1) return false
        if (!$from.parent.isTextblock || $from.parent.type.spec.code) return false
        const detailsType = state.schema.nodes.details!
        const parent = $from.node($from.depth - 1)
        const index = $from.index($from.depth - 1)
        if (!parent.canReplaceWith(index, index + 1, detailsType)) return false
        const summaryType = state.schema.nodes.detailsSummary!
        const contentType = state.schema.nodes.detailsContent!
        const paraType = state.schema.nodes.paragraph!
        const blockStart = $from.before()
        const blockEnd = $from.after()
        const summaryContent = $from.parent.content
        const node = detailsType.create({ open: true }, [
          summaryType.create(null, summaryContent),
          contentType.create(null, [paraType.create()])
        ])
        if (dispatch) {
          const tr = state.tr.replaceWith(blockStart, blockEnd, node)
          tr.setSelection(TextSelection.create(tr.doc, blockStart + 2 + summaryContent.size))
          dispatch(tr.scrollIntoView())
        }
        return true
      },
      unsetDetails: () => ({ state, dispatch }) => {
        const { $from } = state.selection
        const d = findDepth($from, 'details')
        if (d < 1) return false
        const detailsNode = $from.node(d)
        const detailsStart = $from.before(d)
        const detailsEnd = $from.after(d)
        const paraType = state.schema.nodes.paragraph!
        const blocks: PMNode[] = []
        const summary = detailsNode.child(0)
        blocks.push(paraType.create(null, summary.content))
        const body = detailsNode.child(1)
        body.forEach((child) => {
          const onlyEmpty = body.childCount === 1 && child.type === paraType && child.content.size === 0
          if (!onlyEmpty) blocks.push(child)
        })
        if (dispatch) {
          const tr = state.tr.replaceWith(detailsStart, detailsEnd, blocks)
          tr.setSelection(TextSelection.create(tr.doc, detailsStart + 1))
          dispatch(tr.scrollIntoView())
        }
        return true
      },
      toggleDetails: () => ({ editor, commands }) =>
        editor.isActive('details') ? commands.unsetDetails() : commands.setDetails()
    }
  },
  addInputRules() {
    return [new InputRule({
      find: /^>>\s$/,
      handler: ({ state, range }) => {
        const $start = state.doc.resolve(range.from)
        if ($start.parent.type.name !== 'paragraph' || $start.parentOffset !== 0) return null
        if ($start.parent.type.spec.code || findDepth($start, 'details') >= 1) return null
        const detailsType = state.schema.nodes.details!
        const parent = $start.node($start.depth - 1)
        const index = $start.index($start.depth - 1)
        if (!parent.canReplaceWith(index, index + 1, detailsType)) return null
        const summaryType = state.schema.nodes.detailsSummary!
        const contentType = state.schema.nodes.detailsContent!
        const paraType = state.schema.nodes.paragraph!
        const blockStart = $start.before()
        const blockEnd = $start.after()
        const rest = $start.parent.content.cut(range.to - range.from)
        const node = detailsType.create({ open: true }, [
          summaryType.create(null, rest),
          contentType.create(null, [paraType.create()])
        ])
        state.tr.replaceWith(blockStart, blockEnd, node)
        state.tr.setSelection(TextSelection.create(state.tr.doc, blockStart + 2))
      }
    })]
  },
  addProseMirrorPlugins() {
    // Keep empty caret out of collapsed detailsContent (e.g. ArrowLeft from the block below)
    return [new Plugin({
      key: DETAILS_CARET_KEY,
      appendTransaction(_transactions, oldState, newState) {
        const sel = newState.selection
        if (!sel.empty || !(sel instanceof TextSelection)) return null
        const contentDepth = findDepth(sel.$from, 'detailsContent')
        if (contentDepth < 1) return null
        const detailsDepth = findDepth(sel.$from, 'details')
        if (detailsDepth < 1) return null
        const detailsNode = sel.$from.node(detailsDepth)
        if (detailsNode.attrs.open !== false) return null
        const detailsStart = sel.$from.before(detailsDepth)
        const summaryEnd = detailsStart + detailsNode.child(0).nodeSize
        const oldPos = oldState.selection.from
        const after = sel.$from.after(detailsDepth)
        if (oldPos < summaryEnd && after < newState.doc.content.size) {
          return newState.tr.setSelection(TextSelection.near(newState.doc.resolve(after), 1))
        }
        return newState.tr.setSelection(TextSelection.create(newState.doc, summaryEnd))
      }
    })]
  }
})

/** Interactive checklist inside a note (`[] ` / `/todo` / toolbar): stores standard Tiptap `taskList` > `taskItem` JSON */
const TaskList = Node.create({
  name: 'taskList',
  group: 'block list',
  content: 'taskItem+',
  parseHTML() {
    return [{ tag: 'ul[data-type="taskList"]' }]
  },
  renderHTML({ HTMLAttributes }) {
    return ['ul', mergeAttributes(HTMLAttributes, { 'class': 'body-task-list', 'data-type': 'taskList' }), 0]
  },
  addCommands() {
    return {
      toggleTaskList: () => ({ commands }) => commands.toggleList(this.name, 'taskItem')
    }
  },
  addKeyboardShortcuts() {
    return {
      'Mod-Shift-9': () => this.editor.commands.toggleTaskList()
    }
  }
})

const TaskItem = Node.create({
  name: 'taskItem',
  content: 'paragraph block*',
  defining: true,
  addAttributes() {
    return {
      checked: {
        default: false,
        keepOnSplit: false,
        parseHTML: el => el.getAttribute('data-checked') === 'true',
        renderHTML: attrs => ({ 'data-checked': attrs.checked ? 'true' : 'false' })
      }
    }
  },
  parseHTML() {
    return [{ tag: 'li[data-type="taskItem"]' }]
  },
  renderHTML({ HTMLAttributes }) {
    return ['li', mergeAttributes(HTMLAttributes, { 'class': 'body-task-item', 'data-type': 'taskItem' }), 0]
  },
  addNodeView() {
    return VueNodeViewRenderer(TaskItemNode, {
      stopEvent: ({ event }) => (event.target as Element | null)?.closest?.('.body-task-check') != null
    })
  },
  addKeyboardShortcuts() {
    return {
      'Enter': () => this.editor.commands.splitListItem(this.name),
      'Tab': () => this.editor.commands.sinkListItem(this.name),
      'Shift-Tab': () => this.editor.commands.liftListItem(this.name),
      'Backspace': ({ editor }) => {
        const { selection } = editor.state
        if (!selection.empty || selection.$from.parentOffset !== 0) return false
        const itemDepth = findDepth(selection.$from, this.name)
        if (itemDepth < 1) return false
        if (selection.$from.index(itemDepth) !== 0) return false
        return editor.commands.liftListItem(this.name)
      }
    }
  },
  addInputRules() {
    return [new InputRule({
      find: /^\s*\[([ xXхХ]?)\]\s$/,
      handler: ({ state, range, match }) => {
        const { $from } = state.selection
        if ($from.parent.type.name !== 'paragraph' || $from.parent.type.spec.code) return null
        if (findDepth($from, 'taskItem') > 0) return null
        const listType = state.schema.nodes.taskList
        const itemType = state.schema.nodes.taskItem
        const paraType = state.schema.nodes.paragraph
        if (!listType || !itemType || !paraType) return null
        const parent = $from.node($from.depth - 1)
        const index = $from.index($from.depth - 1)
        if (!parent.canReplaceWith(index, index + 1, listType)) return null
        const checked = /[xXхХ]/.test(match[1] ?? '')
        const blockStart = $from.before($from.depth)
        const blockEnd = $from.after($from.depth)
        const rest = $from.parent.content.cut(range.to - ($from.start()))
        const node = listType.create(null, [
          itemType.create({ checked }, [paraType.create(null, rest)])
        ])
        state.tr.replaceWith(blockStart, blockEnd, node)
        state.tr.setSelection(TextSelection.create(state.tr.doc, blockStart + 3))
      }
    })]
  }
})

/** Vanilla ProseMirror NodeView for StarterKit's codeBlock: adds a 1-tap copy button without transitive imports */
function createCodeBlockViewPlugin() {
  return new Plugin({
    key: CODE_BLOCK_VIEW_KEY,
    props: {
      nodeViews: {
        codeBlock(initialNode) {
          let current = initialNode
          let resetTimer: ReturnType<typeof setTimeout> | undefined

          const dom = document.createElement('div')
          dom.className = 'body-code'
          dom.setAttribute('data-type', 'codeBlock')

          const btn = document.createElement('button')
          btn.type = 'button'
          btn.className = 'body-code-copy'
          btn.contentEditable = 'false'
          btn.setAttribute('aria-label', 'Скопировать код')
          btn.textContent = 'Копировать'

          const pre = document.createElement('pre')
          const code = document.createElement('code')
          pre.appendChild(code)
          dom.appendChild(btn)
          dom.appendChild(pre)

          const onDown = (e: Event) => {
            e.preventDefault()
          }
          const onClick = (e: MouseEvent) => {
            e.preventDefault()
            e.stopPropagation()
            const text = current.textContent
            if (!text || typeof navigator === 'undefined' || !navigator.clipboard?.writeText) return
            void navigator.clipboard.writeText(text).then(() => {
              btn.textContent = 'Скопировано'
              btn.setAttribute('data-copied', 'true')
              clearTimeout(resetTimer)
              resetTimer = setTimeout(() => {
                btn.textContent = 'Копировать'
                btn.removeAttribute('data-copied')
              }, 1500)
            }).catch(() => {})
          }
          btn.addEventListener('mousedown', onDown)
          btn.addEventListener('pointerdown', onDown)
          btn.addEventListener('click', onClick)

          return {
            dom,
            contentDOM: code,
            update(updatedNode) {
              if (updatedNode.type !== current.type) return false
              current = updatedNode
              return true
            },
            stopEvent(event) {
              return btn.contains(event.target as globalThis.Node)
            },
            ignoreMutation(mutation) {
              return btn.contains(mutation.target as globalThis.Node)
            },
            destroy() {
              clearTimeout(resetTimer)
              btn.removeEventListener('mousedown', onDown)
              btn.removeEventListener('pointerdown', onDown)
              btn.removeEventListener('click', onClick)
            }
          }
        }
      }
    }
  })
}

export function bodyExtensions(hooks: BodyHooks) {
  /** «# » makes the one heading (StarterKit's rule for level 2 only takes «## ») */
  const HeadingRule = Extension.create({
    name: 'bodyHeadingRule',
    addInputRules() {
      const type = this.editor.schema.nodes.heading!
      return [textblockTypeInputRule({ find: /^#{1,6}\s$/, type, getAttributes: { level: 2 } })]
    }
  })

  const CodeBlockView = Extension.create({
    name: 'bodyCodeBlockView',
    addProseMirrorPlugins() {
      return [createCodeBlockViewPlugin()]
    }
  })

  const Keys = Extension.create({
    name: 'bodyKeys',
    // Before the core keymap, so that Backspace at the start of a heading/codeBlock lifts it first
    priority: 1000,
    addKeyboardShortcuts() {
      return {
        'Escape': () => hooks.onEscape(),
        'Mod-k': () => hooks.onModK(),
        'Mod-z': () => hooks.onUndo(),
        'Enter': ({ editor }) => exitOnEmptyTrailingEnter(editor, 'blockquote'),
        'Shift-Enter': ({ editor }) => {
          if (editor.isActive('codeBlock')) return editor.commands.newlineInCode()
          return false
        },
        'Backspace': ({ editor }) => {
          if (editor.commands.undoInputRule()) return true
          const { selection } = editor.state
          if (!selection.empty || selection.$from.parentOffset !== 0) return false
          if (editor.isActive('heading')) return editor.commands.setParagraph()
          if (editor.isActive('codeBlock') && selection.$from.parent.content.size === 0) return editor.commands.setParagraph()
          return false
        }
      }
    }
  })

  const Slash = Extension.create({
    name: 'bodySlash',
    addProseMirrorPlugins() {
      return [Suggestion<SlashItem, SlashItem>({
        editor: this.editor,
        pluginKey: SLASH_KEY,
        char: '/',
        startOfLine: true,
        allowedPrefixes: null,
        // Only at the start of an empty line, and only on desktop
        allow: ({ state, range }) => {
          if (!hooks.slash()) return false
          const $from = state.doc.resolve(range.from)
          return $from.parent.type.name === 'paragraph' && $from.parent.textContent === state.doc.textBetween(range.from, range.to)
        },
        items: ({ query }) => {
          const q = fold(query.trim())
          if (!q) return SLASH_ITEMS
          return SLASH_ITEMS.filter(i =>
            fold(i.label).split(' ').some(w => w.startsWith(q))
            || i.aliases?.some(a => fold(a).startsWith(q))
          )
        },
        command: ({ editor, range, props }) => hooks.pickSlash(editor, range, props),
        render: () => ({
          onStart: p => hooks.onSlash(p),
          onUpdate: p => hooks.onSlash(p),
          onExit: () => hooks.onSlash(null),
          onKeyDown: p => hooks.onSlashKey(p)
        })
      })]
    }
  })

  const BodyMention = mentionExtension(MENTION_KEY, hooks)

  /** Punctuation right after a chip sits tight: a «,» typed after the space a pick left takes that space's place */
  const Tight = Extension.create({
    name: 'bodyTight',
    addProseMirrorPlugins() {
      return [new Plugin({
        props: {
          handleTextInput: (view, from, to, text) => {
            if (from !== to || !PUNCT.test(text) || from < 2) return false
            const { state } = view
            if (state.doc.textBetween(from - 1, from) !== ' ') return false
            if (state.doc.resolve(from - 1).nodeBefore?.type.name !== 'mention') return false
            view.dispatch(state.tr.insertText(text, from - 1, from))
            return true
          },
          // Pasted or dropped files (images) are dropped; text is kept
          handlePaste: (_view, event) => {
            const d = event.clipboardData
            return !!d?.files.length && !d.getData('text/plain') && !d.getData('text/html')
          },
          handleDrop: (_view, event) => {
            if (!(event as DragEvent).dataTransfer?.files.length) return false
            event.preventDefault()
            return true
          }
        }
      })]
    }
  })

  return [
    StarterKit.configure({
      code: false,
      codeBlock: {
        enableTabIndentation: true,
        tabSize: 2,
        exitOnTripleEnter: true,
        exitOnArrowDown: true,
        exitOnArrowUp: true
      },
      strike: false,
      underline: false,
      hardBreak: false,
      trailingNode: false,
      dropcursor: false,
      heading: { levels: [2] },
      link: {
        autolink: true,
        openOnClick: false,
        linkOnPaste: true,
        defaultProtocol: 'https',
        isAllowedUri: url => Boolean(safeHref(url)),
        HTMLAttributes: { target: '_blank', rel: 'noopener noreferrer nofollow', class: null }
      }
    }),
    Placeholder.configure({
      placeholder: ({ node }) => node.type.name === 'detailsSummary' ? 'Заголовок блока' : hooks.placeholder,
      includeChildren: true
    }),
    TaskList,
    TaskItem,
    Callout,
    DetailsSummary,
    DetailsContent,
    Details,
    CodeBlockView,
    HeadingRule,
    Keys,
    Slash,
    BodyMention,
    Tight
  ]
}

/** Input rules only for the approved Markdown shortcuts («**» does nothing special) */
export const INPUT_RULES = ['bulletList', 'orderedList', 'blockquote', 'codeBlock', 'callout', 'details', 'taskItem', 'horizontalRule', 'bodyHeadingRule']
