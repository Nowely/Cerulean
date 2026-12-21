// Collapsible Details/Toggle nodes (DetailsSummary, DetailsContent, Details) for the body editor.
import { InputRule, Node, mergeAttributes } from '@tiptap/core'
import { Plugin, PluginKey, TextSelection } from '@tiptap/pm/state'
import type { Node as PMNode } from '@tiptap/pm/model'
import { VueNodeViewRenderer } from '@tiptap/vue-3'
import DetailsNode from './DetailsNode.vue'
import { exitOnEmptyTrailingEnter, findDepth } from './bodyBlockNodes'

declare module '@tiptap/core' {
  interface Commands<ReturnType> {
    details: {
      setDetails: () => ReturnType
      unsetDetails: () => ReturnType
      toggleDetails: () => ReturnType
    }
  }
}

const DETAILS_CARET_KEY = new PluginKey('bodyDetailsCaret')

export const DetailsSummary = Node.create({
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

export const DetailsContent = Node.create({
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

export const Details = Node.create({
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
