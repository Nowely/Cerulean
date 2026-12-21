// Rich block nodes for the body editor: Callout, TaskList/TaskItem checklist, and the copyable CodeBlock NodeView.
import { Extension, InputRule, Node, mergeAttributes, wrappingInputRule, type Editor } from '@tiptap/core'
import { Plugin, PluginKey, TextSelection } from '@tiptap/pm/state'
import { VueNodeViewRenderer } from '@tiptap/vue-3'
import CalloutNode from './CalloutNode.vue'
import TaskItemNode from './TaskItemNode.vue'

declare module '@tiptap/core' {
  interface Commands<ReturnType> {
    callout: {
      toggleCallout: () => ReturnType
    }
    taskList: {
      toggleTaskList: () => ReturnType
    }
  }
}

const CODE_BLOCK_VIEW_KEY = new PluginKey('bodyCodeBlockView')

/** Finds the nearest enclosing ancestor depth with the given node name, or -1 */
export function findDepth($pos: TextSelection['$from'], name: string): number {
  for (let d = $pos.depth; d > 0; d--) {
    if ($pos.node(d).type.name === name) return d
  }
  return -1
}

/** Double-Enter on an empty trailing direct-child paragraph inside a wrapper (callout / detailsContent / blockquote) exits cleanly below it */
export function exitOnEmptyTrailingEnter(editor: Editor, containerName: string, exitOuterName?: string): boolean {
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

export const Callout = Node.create({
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

/** Interactive checklist inside a note (`[] ` / `/todo` / toolbar): stores standard Tiptap `taskList` > `taskItem` JSON */
export const TaskList = Node.create({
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

export const TaskItem = Node.create({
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

export const CodeBlockView = Extension.create({
  name: 'bodyCodeBlockView',
  addProseMirrorPlugins() {
    return [createCodeBlockViewPlugin()]
  }
})
