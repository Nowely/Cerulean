<script setup lang="ts">
// Mounted only for the open counter. Listen in capture so a second chip can stop
// propagation and still receive the same click that dismissed the first one.
import { onBeforeUnmount, onMounted, useTemplateRef, watch } from 'vue'
import { useEventListener } from '@vueuse/core'
import { useBackLayer } from '~/composables/useBackLayer'
import { useScreen } from '~/composables/useScreen'
import InlineStepper from '../common/InlineStepper.vue'

const UPPER_LAYERS = '[data-dismissable-layer], [data-places], [data-home-menu], [data-composer-add-menu], [data-home-hold], [data-record-hold], [role="dialog"], [role="alertdialog"], [role="menu"]'

const props = defineProps<{
  value: string
  name?: string
  decrease: string
  edit: string
  increase: string
  editing: boolean
  empty?: boolean
  qtyAttr?: boolean
  autoFocus?: boolean
}>()
const emit = defineEmits<{
  step: [direction: -1 | 1]
  edit: []
  close: [reason: 'outside' | 'escape' | 'timeout' | 'back']
}>()
const root = useTemplateRef<HTMLElement>('root')
const stepper = useTemplateRef<InstanceType<typeof InlineStepper>>('stepper')
const { isDesktop } = useScreen()
let timer: ReturnType<typeof setTimeout> | undefined

function touch() {
  clearTimeout(timer)
  if (!props.editing) timer = setTimeout(() => emit('close', 'timeout'), 3000)
}

function hasUpperLayer(): boolean {
  const layers = [...document.querySelectorAll(UPPER_LAYERS)]
  return layers.some(el => !el.querySelector('[role="tooltip"]'))
}

watch(() => props.editing, touch, { immediate: true })
onMounted(() => {
  if (props.autoFocus) stepper.value?.focusPlus()
})
onBeforeUnmount(() => clearTimeout(timer))
useBackLayer(() => !isDesktop.value, () => emit('close', 'back'), 0)
useEventListener(document, 'click', (event) => {
  if (!props.editing && root.value && !event.composedPath().includes(root.value)) emit('close', 'outside')
}, { capture: true })
useEventListener(document, 'keydown', (event) => {
  if (event.key !== 'Escape' || event.isComposing || event.defaultPrevented || props.editing) return
  if (hasUpperLayer()) return
  event.preventDefault()
  emit('close', 'escape')
}, { capture: true })
</script>

<template>
  <span
    ref="root"
    data-counter-open
    class="inline-flex items-center gap-0.5"
    @pointerdown="touch"
    @keydown="touch"
    @click="touch"
  >
    <InlineStepper
      ref="stepper"
      variant="pill"
      :value="value"
      :label="name"
      :empty="empty"
      :minus-label="decrease"
      :edit-label="edit"
      :plus-label="increase"
      :qty-attr="qtyAttr"
      @step="emit('step', $event)"
      @edit="emit('edit')"
    />
  </span>
</template>
