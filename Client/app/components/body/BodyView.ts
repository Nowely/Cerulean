// A body drawn without the editor: while Tiptap loads, and where a body is only read (Найти's preview, a page's
// preview). The same elements the editor draws (p, h2, ul/ol > li > p, blockquote, callout, codeBlock, details, hr,
// span.mention), so the text does not move when the editor takes over. A render function: no stray whitespace between blocks.
import { defineComponent, h, onBeforeUnmount, ref, type PropType, type VNode, type VNodeChild } from 'vue'
import { UIcon } from '#components'
import type { BodyDoc, BodyNode, Id } from '~/domain/types'
import { inlineText, plainName } from '~/domain/body'
import { safeHref } from '~/domain/props'
import CheckBox from '../common/CheckBox.vue'
import MentionChip from './MentionChip.vue'

export default defineComponent({
  name: 'BodyView',
  props: {
    doc: { type: Object as PropType<BodyDoc | null>, default: null },
    /** Shown faint when the body is empty */
    placeholder: { type: String, default: '' },
    /** Allows 1-tap toggling of checklist items directly in read view */
    editable: { type: Boolean, default: false }
  },
  emits: { mention: (_id: Id) => true, toggleTask: (_path: string) => true },
  setup(props, { emit }) {
    /** Local open/closed overrides for toggles while reading without Tiptap */
    const toggleState = ref<Record<string, boolean>>({})
    const copiedPath = ref<string | null>(null)
    let copyTimer: ReturnType<typeof setTimeout> | undefined

    onBeforeUnmount(() => {
      clearTimeout(copyTimer)
    })

    function copyCode(path: string, raw: string, e: MouseEvent) {
      e.preventDefault()
      e.stopPropagation()
      if (!raw || typeof navigator === 'undefined' || !navigator.clipboard?.writeText) return
      void navigator.clipboard.writeText(raw).then(() => {
        copiedPath.value = path
        clearTimeout(copyTimer)
        copyTimer = setTimeout(() => {
          if (copiedPath.value === path) copiedPath.value = null
        }, 1500)
      }).catch(() => {})
    }

    const text = (n: BodyNode): VNodeChild => {
      let out: VNodeChild = n.text ?? ''
      for (const m of n.marks ?? []) {
        if (m.type === 'bold') out = h('strong', out)
        else if (m.type === 'italic') out = h('em', out)
        else if (m.type === 'link' && m.attrs?.href) {
          const href = safeHref(String(m.attrs.href))
          if (href) out = h('a', { href, target: '_blank', rel: 'noopener noreferrer nofollow' }, out)
        }
      }
      return out
    }

    const node = (n: BodyNode, path: string): VNodeChild => {
      const kids = () => (n.content ?? []).map((child, i) => node(child, `${path}.${i}`))
      switch (n.type) {
        case 'text': return text(n)
        case 'mention': {
          const id = String(n.attrs?.id ?? '')
          const label = typeof n.attrs?.label === 'string' ? n.attrs.label : null
          return h('span', {
            'class': 'mention',
            'data-type': 'mention',
            'data-id': id,
            'role': 'link',
            'tabindex': 0,
            'onClick': () => emit('mention', id),
            'onKeydown': (e: KeyboardEvent) => e.key === 'Enter' && emit('mention', id)
          }, [h(MentionChip, { id, label })])
        }
        case 'paragraph': {
          const ch = kids()
          return h('p', ch.length ? ch : [h('br')])
        }
        case 'heading': {
          const ch = kids()
          return h('h2', ch.length ? ch : [h('br')])
        }
        case 'bulletList': return h('ul', kids())
        case 'orderedList': return h('ol', { start: Number(n.attrs?.start ?? 1) || 1 }, kids())
        case 'listItem': return h('li', kids())
        case 'taskList': return h('ul', { 'class': 'body-task-list', 'data-type': 'taskList' }, kids())
        case 'taskItem': {
          const checked = n.attrs?.checked === true
          return h('li', {
            'class': 'body-task-item',
            'data-type': 'taskItem',
            'data-checked': checked ? 'true' : 'false'
          }, [
            h('span', { class: 'body-task-check' }, [
              h(CheckBox, {
                checked,
                size: 'sm',
                hit: 'none',
                static: !props.editable,
                class: props.editable ? 'relative' : undefined,
                label: checked ? 'Снять отметку' : 'Отметить пункт',
                onToggle: () => emit('toggleTask', path)
              })
            ]),
            h('div', { class: 'body-task-body' }, kids())
          ])
        }
        case 'blockquote': return h('blockquote', kids())
        case 'callout': return h('div', { 'class': 'body-callout', 'data-type': 'callout' }, [
          h('span', { 'class': 'body-callout-icon', 'aria-hidden': 'true' }, [
            h(UIcon, { name: 'i-lucide-lightbulb', class: 'size-4.5' })
          ]),
          h('div', { class: 'body-callout-body' }, kids())
        ])
        case 'codeBlock': {
          const raw = inlineText(n.content ?? [], plainName)
          const copied = copiedPath.value === path
          return h('div', { 'class': 'body-code', 'data-type': 'codeBlock' }, [
            h('button', {
              'type': 'button',
              'class': 'body-code-copy',
              'data-copied': copied ? 'true' : undefined,
              'aria-label': 'Скопировать код',
              'onClick': (e: MouseEvent) => copyCode(path, raw, e)
            }, copied ? 'Скопировано' : 'Копировать'),
            h('pre', [h('code', raw || [h('br')])])
          ])
        }
        case 'details': {
          const open = path in toggleState.value ? toggleState.value[path]! : n.attrs?.open !== false
          return h('div', {
            'class': 'body-toggle',
            'data-type': 'details',
            'data-open': open ? 'true' : 'false'
          }, [
            h('button', {
              'type': 'button',
              'class': 'body-toggle-btn',
              'aria-expanded': open,
              'aria-label': open ? 'Свернуть блок' : 'Развернуть блок',
              'onClick': (e: MouseEvent) => {
                e.preventDefault()
                e.stopPropagation()
                toggleState.value = { ...toggleState.value, [path]: !open }
              }
            }, [h(UIcon, { name: 'i-lucide-chevron-right', class: 'body-toggle-chevron size-4' })]),
            h('div', { class: 'body-toggle-body' }, kids())
          ])
        }
        case 'detailsSummary': {
          const ch = kids()
          return h('div', {
            'class': ch.length ? 'body-toggle-summary' : 'body-toggle-summary is-empty',
            'data-type': 'detailsSummary',
            'data-placeholder': ch.length ? undefined : 'Заголовок блока'
          }, ch.length ? ch : [h('br')])
        }
        case 'detailsContent': return h('div', { 'class': 'body-toggle-content', 'data-type': 'detailsContent' }, kids())
        case 'horizontalRule': return h('hr')
        default: return n.content ? kids() : null
      }
    }

    return (): VNode => {
      const blocks = props.doc?.content ?? []
      return h('div', { class: 'body-text' }, blocks.length
        ? blocks.map((b, i) => node(b, String(i)))
        : [h('p', { 'class': 'is-empty is-editor-empty', 'data-placeholder': props.placeholder })])
    }
  }
})
