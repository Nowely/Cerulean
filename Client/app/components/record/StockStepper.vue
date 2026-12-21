<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import type { Page, Rec, StockConfig } from '~/domain/types'
import { stockLow, stockSection, stockView } from '~/domain/stock'
import { useDataStore } from '~/stores/data'
import { useNotify } from '~/composables/useNotify'
import { stepperPatch, stepperText } from './stock-stepper'
import StockEditor from './StockEditor.vue'
import QuantityChip from './QuantityChip.vue'
import CounterSteps from './CounterSteps.vue'
import CounterStart from './CounterStart.vue'

defineOptions({ inheritAttrs: false })
const props = defineProps<{ page: Page, rec: Rec, stock: StockConfig, readonly?: boolean, emptyPlus?: boolean }>()
const emit = defineEmits<{ 'open-change': [recordId: string, open: boolean] }>()
const data = useDataStore()
const notify = useNotify()
const open = ref(false)
const editorOpen = ref(false)
let session: { pageId: string, recId: string, stock: StockConfig } | undefined
const current = computed(() => data.records[props.rec.id] ?? props.rec)
const page = computed(() => data.pages[props.page.id] ?? props.page)
const text = computed(() => stepperText(current.value, page.value, props.stock))
const amountName = computed(() => page.value.props.find(p => p.id === props.stock.amountProp)?.name)
const low = computed(() => stockLow(current.value, props.stock))

function close() {
  if (open.value && session) emit('open-change', session.recId, false)
  open.value = false
  session = undefined
}

function show() {
  if (session) return
  session = { pageId: props.page.id, recId: props.rec.id, stock: { ...props.stock } }
  open.value = true
  emit('open-change', session.recId, true)
}

function openEditor() {
  show()
  editorOpen.value = true
}

// Creating stock opens the editor directly, without mounting an inline stepper.
watch(editorOpen, (editing) => {
  if (!editing && !text.value) close()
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
    notify(buy && currentPage && !stockSection(currentPage, buy) ? `${rec.text} теперь в «${buy.name}»` : `${rec.text}: запас заканчивается`)
  }
}

watch(() => [props.page.id, props.rec.id, props.stock.amountProp, props.stock.normProp, props.stock.buyViewId, props.stock.stockViewId, props.readonly, props.emptyPlus], close, { flush: 'sync' })
onBeforeUnmount(close)
</script>

<template>
  <CounterStart
    v-if="emptyPlus && !readonly && !text"
    v-bind="$attrs"
    :label="`Добавить запас: ${rec.text}`"
    @pointerdown.stop
    @click.stop="openEditor"
  />
  <QuantityChip
    v-else-if="!text"
    class="mb-1 lg:mb-0"
    :page="page"
    :rec="rec"
    :stock="stock"
    :readonly="readonly"
    @open-change="(id, open) => emit('open-change', id, open)"
  />
  <span
    v-else-if="readonly"
    v-bind="$attrs"
    class="inline-flex h-7 shrink-0 items-center rounded-item px-2 text-13 font-medium tabular-nums"
    :class="low ? 'bg-warn-soft text-warn-ink' : 'bg-card text-toned'"
  >{{ text }}</span>
  <span
    v-else
    v-bind="$attrs"
    class="inline-flex shrink-0 items-center gap-0.5 tabular-nums"
    :class="low ? 'text-warn-ink' : 'text-toned'"
    @click.stop
    @pointerdown.stop
    @keydown.stop
  >
    <CounterSteps
      v-if="open"
      :name="amountName"
      :decrease="`Уменьшить остаток: ${rec.text}`"
      :edit="`Настроить остаток и норму: ${rec.text}`"
      :increase="`Увеличить остаток: ${rec.text}`"
      :editing="editorOpen"
      @step="step"
      @edit="openEditor"
      @close="close"
    >
      <span>{{ text }}</span>
    </CounterSteps>
    <button
      v-else
      type="button"
      class="hit-44 relative inline-flex h-7 cursor-pointer items-center rounded-item px-2 text-13 font-medium transition-colors hover:bg-hover active:bg-pressed"
      :class="low ? 'bg-warn-soft text-warn-ink' : 'bg-card text-toned'"
      :aria-label="`${amountName} ${text}: ${rec.text}`"
      :aria-expanded="false"
      @click="show"
    >
      {{ text }}
    </button>
  </span>
  <StockEditor
    v-if="editorOpen"
    v-model:open="editorOpen"
    :page="page"
    :rec="current"
    :stock="stock"
  />
</template>
