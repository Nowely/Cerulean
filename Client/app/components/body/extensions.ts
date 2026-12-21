// What a body's editor is built from (v23+): StarterKit with paragraph, one heading level, bullets,
// numbered lists, quote, codeBlock (with copy button), divider, bold, italic, Link (autolink) and undo;
// custom Callout, TaskList and collapsible Details/Toggle blocks; Mention whose suggestion feeds the editing bar;
// Markdown shortcuts as input rules; «/» on desktop; the keys the bar names.
import { Extension, textblockTypeInputRule, type Editor, type Range } from '@tiptap/core'
import StarterKit from '@tiptap/starter-kit'
import Placeholder from '@tiptap/extension-placeholder'
import Suggestion, { type SuggestionKeyDownProps, type SuggestionProps } from '@tiptap/suggestion'
import { Plugin, PluginKey } from '@tiptap/pm/state'
import { safeHref } from '~/domain/props'
import { fold } from '~/domain/text'
import type { SlashItem } from '~/composables/useBodyEditing'
import { Callout, CodeBlockView, exitOnEmptyTrailingEnter, TaskItem, TaskList } from './bodyBlockNodes'
import { Details, DetailsContent, DetailsSummary } from './detailsNodes'
import { mentionExtension, type MentionHooks } from './mentionExtension'

export { COMPOSER_MENTION_KEY, composerExtensions, type ComposerHooks } from './mentionExtension'

export const MENTION_KEY = new PluginKey('bodyMention')
export const SLASH_KEY = new PluginKey('bodySlash')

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

export interface BodyHooks extends MentionHooks {
  placeholder: string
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

export function bodyExtensions(hooks: BodyHooks) {
  /** «# » makes the one heading (StarterKit's rule for level 2 only takes «## ») */
  const HeadingRule = Extension.create({
    name: 'bodyHeadingRule',
    addInputRules() {
      const type = this.editor.schema.nodes.heading!
      return [textblockTypeInputRule({ find: /^#{1,6}\s$/, type, getAttributes: { level: 2 } })]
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
