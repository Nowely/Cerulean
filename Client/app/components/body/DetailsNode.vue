<script setup lang="ts">
// Toggle (collapsible details) block inside Tiptap: custom div container avoiding native <details> contenteditable bugs.
// Collapsing while the caret is inside the hidden body moves the caret to the end of the summary header atomically.
import { computed, toRaw } from 'vue'
import { NodeViewContent, NodeViewWrapper, nodeViewProps } from '@tiptap/vue-3'
import { TextSelection } from '@tiptap/pm/state'

const props = defineProps(nodeViewProps)
const open = computed(() => props.node.attrs.open !== false)

function toggle(e: MouseEvent) {
  e.preventDefault()
  e.stopPropagation()
  const raw = toRaw(props.node)
  const pos = props.getPos()
  if (typeof pos !== 'number') {
    props.updateAttributes({ open: !open.value })
    return
  }
  const next = raw.attrs.open === false
  const { state, view } = props.editor
  const tr = state.tr.setNodeMarkup(pos, undefined, { ...raw.attrs, open: next })
  if (!next && raw.firstChild) {
    const summaryEnd = pos + raw.firstChild.nodeSize
    const contentStart = pos + 1 + raw.firstChild.nodeSize
    const detailsEnd = pos + raw.nodeSize - 1
    const sel = state.selection
    if (sel.from >= contentStart && sel.from <= detailsEnd) {
      tr.setSelection(TextSelection.create(tr.doc, summaryEnd))
    }
  }
  view.dispatch(tr)
}
</script>

<template>
  <NodeViewWrapper
    class="body-toggle"
    data-type="details"
    :data-open="open ? 'true' : 'false'"
  >
    <button
      type="button"
      class="body-toggle-btn"
      contenteditable="false"
      :aria-expanded="open"
      :aria-label="open ? 'Свернуть блок' : 'Развернуть блок'"
      @mousedown.prevent
      @pointerdown.prevent.stop
      @click="toggle"
    >
      <UIcon
        name="i-lucide-chevron-right"
        class="body-toggle-chevron size-4"
      />
    </button>
    <NodeViewContent class="body-toggle-body" />
  </NodeViewWrapper>
</template>
