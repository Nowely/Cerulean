// Shared Mention chip extension and minimal ComposerEditor extension set (kept separate from heavy rich body block nodes).
import { Extension, type Editor } from '@tiptap/core'
import StarterKit from '@tiptap/starter-kit'
import Mention from '@tiptap/extension-mention'
import type { SuggestionKeyDownProps, SuggestionProps } from '@tiptap/suggestion'
import { PluginKey } from '@tiptap/pm/state'
import { VueNodeViewRenderer } from '@tiptap/vue-3'
import type { MentionTarget } from '~/domain/body'
import MentionNode from './MentionNode.vue'

export const COMPOSER_MENTION_KEY = new PluginKey('composerMention')

export interface MentionHooks {
  /** How a mention reads as text (copy, the editor's own text) */
  nameOf: (id: string, label?: string) => string
  mentionItems: (query: string) => MentionTarget[]
  /** The «@» face starts or follows the query; null when it ends */
  onMention: (props: SuggestionProps<MentionTarget> | null) => void
  onMentionKey: (props: SuggestionKeyDownProps) => boolean
}

export interface ComposerHooks extends MentionHooks {
  /** Enter: the «@» row's marked name, or the send */
  onEnter: () => boolean
}

/** The one Mention both editors use: the chip (its glyph and live name) and a suggestion that feeds a strip, never a popup */
export function mentionExtension(key: PluginKey, hooks: MentionHooks) {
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
