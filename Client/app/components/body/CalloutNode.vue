<script setup lang="ts">
// Callout block inside Tiptap: soft tinted card with a non-editable leading icon and editable block content.
import { NodeViewContent, NodeViewWrapper, nodeViewProps } from '@tiptap/vue-3'

defineProps(nodeViewProps)
</script>

<template>
  <NodeViewWrapper
    class="body-callout"
    data-type="callout"
  >
    <span
      class="body-callout-icon"
      contenteditable="false"
      aria-hidden="true"
    >
      <UIcon
        name="i-lucide-lightbulb"
        class="size-4.5"
      />
    </span>
    <NodeViewContent class="body-callout-body" />
  </NodeViewWrapper>
</template>
