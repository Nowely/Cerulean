<script setup lang="ts">
// Interactive checklist item NodeView for Tiptap (`taskItem`): reuses Cerulean's single CheckBox primitive
// so checklists inside notes share the exact same WCAG 3:1 contrast and line-height alignment everywhere.
import { computed } from 'vue'
import { NodeViewContent, NodeViewWrapper, type NodeViewProps } from '@tiptap/vue-3'
import CheckBox from '../common/CheckBox.vue'

const props = defineProps<NodeViewProps>()
const checked = computed(() => props.node.attrs.checked === true)

function toggle() {
  props.updateAttributes({ checked: !checked.value })
}
</script>

<template>
  <NodeViewWrapper
    as="li"
    class="body-task-item"
    data-type="taskItem"
    :data-checked="checked ? 'true' : 'false'"
  >
    <span
      class="body-task-check"
      contenteditable="false"
      @mousedown.prevent
      @pointerdown.prevent.stop
    >
      <CheckBox
        :checked="checked"
        size="sm"
        hit="none"
        class="relative"
        :label="checked ? 'Снять отметку' : 'Отметить пункт'"
        @toggle="toggle"
      />
    </span>
    <NodeViewContent
      as="div"
      class="body-task-body"
    />
  </NodeViewWrapper>
</template>
