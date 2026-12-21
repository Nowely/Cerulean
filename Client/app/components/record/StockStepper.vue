<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, useTemplateRef, watch } from 'vue'
import type { Page, Rec, StockConfig } from '~/domain/types'
import { stockSection, stockView } from '~/domain/stock'
import { useDataStore } from '~/stores/data'
import { useNotify } from '~/composables/useNotify'
import { stepperPatch, stepperText } from './stock-stepper'
import StockEditor from './StockEditor.vue'
import QuantityChip from './QuantityChip.vue'
import CounterSteps from './CounterSteps.vue'

defineOptions({ inheritAttrs: false })
const props = defineProps<{ page: Page, rec: Rec, stock: StockConfig, readonly?: boolean, startEmpty?: boolean, autoFocus?: boolean, hideEmpty?: boolean, flush?: boolean }>()
const emit = defineEmits<{ 'open-change': [recordId: string, open: boolean], 'escape-close': [] }>()
const data = useDataStore()
const notify = useNotify()
const open = ref(false)
const editorOpen = ref(false)
const editorMounted = ref(false)
const openedByKeyboard = ref(false)
const openedViaEditor = ref(false)
const triggerBtn = useTemplateRef<HTMLButtonElement>('triggerBtn')
let session: { pageId: string, recId: string, stock: StockConfig } | undefined
const current = computed(() => data.records[props.rec.id] ?? props.rec)
const page = computed(() => data.pages[props.page.id] ?? props.page)
const text = computed(() => stepperText(current.value, page.value, props.stock))
const amountName = computed(() => page.value.props.find(p => p.id === props.stock.amountProp)?.name)

function close(reason?: 'outside' | 'escape' | 'timeout' | 'back') {
  if (open.value && session) emit('open-change', session.recId, false)
  open.value = false
  editorOpen.value = false
  openedViaEditor.value = false
  openedByKeyboard.value = false
  session = undefined
  if (reason === 'escape') {
    if (text.value) void nextTick(() => triggerBtn.value?.focus({ preventScroll: true }))
    else emit('escape-close')
  }
}

function show(event?: MouseEvent) {
  if (session) return
  session = { pageId: props.page.id, recId: props.rec.id, stock: { ...props.stock } }
  openedByKeyboard.value = event?.detail === 0
  open.value = true
  emit('open-change', session.recId, true)
}

function openEditor(direct = false) {
  openedViaEditor.value = direct
  editorMounted.value = true
  show()
  editorOpen.value = true
}

// Direct-to-editor sessions (startEmpty) and emptied stock finish immediately; an already-open stepper stays open.
watch(editorOpen, (editing, was) => {
  if (was && !editing && (openedViaEditor.value || !text.value)) close()
})

function step(direction: -1 | 1) {
  show()
  if (!session) return
  const rec = data.records[session.recId]
  const result = stepperPatch(data.pages[session.pageId], rec, session.stock, direction, session.recId in data.waiting)
  if (!result || !rec) return
  data.updateRecord(rec.id, result.patch)
  if (result.becameLow) {
    const currentPage = data.pages[session.pageId]
    const buy = currentPage && stockView(currentPage, session.stock, 'buy')
    if (buy && currentPage && !stockSection(currentPage, buy)) notify(`${rec.text} теперь в «${buy.name}»`)
  }
}

watch(() => props.startEmpty, (start, was) => {
  if (start) openEditor(true)
  else if (was && !text.value) close()
}, { immediate: true })
watch(() => [props.page.id, props.rec.id, props.stock.amountProp, props.stock.normProp, props.stock.buyViewId, props.stock.stockViewId, props.readonly], () => close(), { flush: 'sync' })
onBeforeUnmount(() => close())
</script>

<template>
  <QuantityChip
    v-if="!text && !startEmpty"
    v-bind="$attrs"
    :class="flush ? '' : 'mb-1 lg:mb-0'"
    :page="page"
    :rec="rec"
    :stock="stock"
    :readonly="readonly"
    :hide-empty="hideEmpty"
    :flush="flush"
    @open-change="(id, open) => emit('open-change', id, open)"
  />
  <span
    v-else-if="text && readonly"
    v-bind="$attrs"
    class="inline-flex h-7.5 shrink-0 items-center rounded-item px-2 text-13 font-medium text-toned tabular-nums"
  >{{ text }}</span>
  <span
    v-else-if="text"
    v-bind="$attrs"
    class="inline-flex shrink-0 items-center gap-0.5 text-toned tabular-nums"
    @click.stop
    @pointerdown.stop
    @keydown.stop
  >
    <CounterSteps
      v-if="open && !openedViaEditor"
      :value="text"
      :name="amountName"
      :decrease="`Уменьшить остаток: ${rec.text}`"
      :edit="`Настроить остаток и норму: ${rec.text}`"
      :increase="`Увеличить остаток: ${rec.text}`"
      :editing="editorOpen"
      :auto-focus="openedByKeyboard || autoFocus"
      @step="step"
      @edit="openEditor(false)"
      @close="close"
    />
    <button
      v-else
      ref="triggerBtn"
      type="button"
      class="hit-y-44 relative inline-flex h-7.5 cursor-pointer items-center rounded-item px-2 text-13 font-medium transition-colors hover:bg-pressed hover:text-highlighted focus-visible:bg-pressed active:bg-chip-pressed"
      :aria-label="`${amountName} ${text}: ${rec.text}`"
      :aria-expanded="false"
      @click="show"
    >
      {{ text }}
    </button>
  </span>
  <StockEditor
    v-if="editorMounted"
    v-model:open="editorOpen"
    :page="page"
    :rec="current"
    :stock="stock"
    @closed="editorMounted = false"
  />
</template>
