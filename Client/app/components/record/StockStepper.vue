<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import type { Page, Rec, StockConfig } from '~/domain/types'
import { stockLow, stockView } from '~/domain/stock'
import { useDataStore } from '~/stores/data'
import { useNotify } from '~/composables/useNotify'
import { stepperPatch, stepperText } from './stock-stepper'

const props = defineProps<{ page: Page, rec: Rec, stock: StockConfig }>()
const emit = defineEmits<{ 'open-change': [recordId: string, open: boolean] }>()
const data = useDataStore()
const notify = useNotify()
const open = ref(false)
let timer: ReturnType<typeof setTimeout> | undefined
let session: { pageId: string, recId: string, stock: StockConfig } | undefined
const current = computed(() => data.records[props.rec.id] ?? props.rec)
const page = computed(() => data.pages[props.page.id] ?? props.page)
const text = computed(() => stepperText(current.value, page.value, props.stock, open.value))
const low = computed(() => stockLow(current.value, props.stock))

function close() {
  clearTimeout(timer)
  timer = undefined
  if (open.value && session) emit('open-change', session.recId, false)
  open.value = false
  session = undefined
}

function touch() {
  if (!open.value) return
  clearTimeout(timer)
  timer = setTimeout(close, 3000)
}

function show() {
  if (!text.value) return
  session = { pageId: props.page.id, recId: props.rec.id, stock: { ...props.stock } }
  open.value = true
  emit('open-change', session.recId, true)
  touch()
}

function step(direction: -1 | 1) {
  touch()
  if (!session) return
  const rec = data.records[session.recId]
  const result = stepperPatch(data.pages[session.pageId], rec, session.stock, direction, session.recId in data.waiting)
  if (!result || !rec) return
  data.updateRecord(rec.id, result.patch)
  if (result.becameLow) {
    const currentPage = data.pages[session.pageId]
    const buy = currentPage && stockView(currentPage, session.stock, 'buy')
    notify(buy ? `${rec.text} теперь в «${buy.name}»` : `${rec.text}: запас заканчивается`)
  }
}

watch(() => [props.page.id, props.rec.id, props.stock.amountProp, props.stock.normProp, props.stock.buyViewId, props.stock.stockViewId], close, { flush: 'sync' })
onBeforeUnmount(close)
</script>

<template>
  <span
    v-if="text"
    class="inline-flex min-h-11 shrink-0 items-center text-15 tabular-nums lg:min-h-10"
    :class="low ? 'text-warn-ink' : 'text-toned'"
    @click.stop
    @pointerdown.stop="touch"
    @keydown.stop
  >
    <template v-if="open">
      <button
        type="button"
        class="flex h-8 w-9 cursor-pointer items-center justify-center rounded-item border border-line bg-chip text-highlighted transition-colors hover:bg-chip-pressed active:bg-pressed dark:border-line2"
        :aria-label="`Уменьшить остаток: ${rec.text}`"
        @click="step(-1)"
      >
        −
      </button>
      <span class="min-w-8 px-1.5 text-center">{{ text }}</span>
      <button
        type="button"
        class="flex h-8 w-9 cursor-pointer items-center justify-center rounded-item border border-line bg-chip text-highlighted transition-colors hover:bg-chip-pressed active:bg-pressed dark:border-line2"
        :aria-label="`Увеличить остаток: ${rec.text}`"
        @click="step(1)"
      >
        +
      </button>
    </template>
    <button
      v-else
      type="button"
      class="flex min-h-11 cursor-pointer items-center lg:min-h-10"
      :aria-label="`Осталось ${text}: ${rec.text}`"
      :aria-expanded="false"
      @click="show"
    >
      <span
        class="rounded-item px-2 py-0.5 transition-colors hover:bg-hover active:bg-pressed"
        :class="low ? 'bg-warn-soft text-warn-ink' : 'bg-card/80 text-toned'"
      >{{ text }}</span>
    </button>
  </span>
</template>
