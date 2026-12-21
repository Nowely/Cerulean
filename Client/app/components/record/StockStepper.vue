<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import type { Page, Rec, StockConfig } from '~/domain/types'
import { stockLow, stockSection, stockView } from '~/domain/stock'
import { useDataStore } from '~/stores/data'
import { useNotify } from '~/composables/useNotify'
import { stepperPatch, stepperText } from './stock-stepper'
import StockEditor from './StockEditor.vue'
import QuantityChip from './QuantityChip.vue'

defineOptions({ inheritAttrs: false })
const props = defineProps<{ page: Page, rec: Rec, stock: StockConfig, readonly?: boolean, forceCounter?: boolean }>()
const emit = defineEmits<{ 'open-change': [recordId: string, open: boolean] }>()
const data = useDataStore()
const notify = useNotify()
const open = ref(false)
const editorOpen = ref(false)
let timer: ReturnType<typeof setTimeout> | undefined
let session: { pageId: string, recId: string, stock: StockConfig } | undefined
const current = computed(() => data.records[props.rec.id] ?? props.rec)
const page = computed(() => data.pages[props.page.id] ?? props.page)
const text = computed(() => stepperText(current.value, page.value, props.stock))
const amountName = computed(() => page.value.props.find(p => p.id === props.stock.amountProp)?.name)
const low = computed(() => stockLow(current.value, props.stock))

function close() {
  clearTimeout(timer)
  timer = undefined
  if (open.value && session) emit('open-change', session.recId, false)
  open.value = false
  session = undefined
}

function touch() {
  if (!open.value || editorOpen.value) return
  clearTimeout(timer)
  timer = setTimeout(close, 3000)
}

function show() {
  // A list can show every stepper at once. Freeze only the row being edited.
  if (!session) {
    session = { pageId: props.page.id, recId: props.rec.id, stock: { ...props.stock } }
    open.value = true
    emit('open-change', session.recId, true)
  }
  touch()
}

function openEditor() {
  show()
  clearTimeout(timer)
  timer = undefined
  editorOpen.value = true
}

watch(editorOpen, (editing) => {
  if (!editing) touch()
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

watch(() => [props.page.id, props.rec.id, props.stock.amountProp, props.stock.normProp, props.stock.buyViewId, props.stock.stockViewId, props.readonly, props.forceCounter], close, { flush: 'sync' })
onBeforeUnmount(close)
</script>

<template>
  <button
    v-if="forceCounter && !readonly && !text"
    v-bind="$attrs"
    type="button"
    class="hit-44 inline-flex h-7 shrink-0 cursor-pointer items-center gap-1 rounded-item bg-card px-2 text-13 text-toned hover:bg-hover active:bg-pressed"
    :aria-label="`Добавить запас: ${rec.text}`"
    @pointerdown.stop
    @click.stop="openEditor"
  >
    <UIcon
      name="i-lucide-plus"
      class="size-3.5"
    />
    Запас
  </button>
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
    @pointerdown.stop="touch"
    @keydown.stop
  >
    <template v-if="open || forceCounter">
      <button
        type="button"
        class="hit-44 relative flex h-7 w-7.5 cursor-pointer items-center justify-center rounded-item border border-line bg-chip text-sm text-highlighted transition-colors hover:bg-chip-pressed active:bg-pressed dark:border-line2"
        :aria-label="`Уменьшить остаток: ${rec.text}`"
        @click="step(-1)"
      >
        −
      </button>
      <button
        type="button"
        class="flex h-7 min-w-8 cursor-pointer flex-col items-center justify-center rounded-item px-1.5 text-center text-13 leading-none font-medium transition-colors hover:bg-hover active:bg-pressed"
        :aria-label="`Настроить остаток и норму: ${rec.text}`"
        @click="openEditor"
      >
        <span
          v-if="!forceCounter"
          class="-my-px max-w-20 truncate py-px text-11 text-accent-ink"
          :title="amountName"
        >{{ amountName }}</span>
        <span>{{ text }}</span>
      </button>
      <button
        type="button"
        class="hit-44 relative flex h-7 w-7.5 cursor-pointer items-center justify-center rounded-item border border-line bg-chip text-sm text-highlighted transition-colors hover:bg-chip-pressed active:bg-pressed dark:border-line2"
        :aria-label="`Увеличить остаток: ${rec.text}`"
        @click="step(1)"
      >
        +
      </button>
    </template>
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
