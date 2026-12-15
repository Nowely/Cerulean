<script setup lang="ts">
import { computed, nextTick, reactive, ref, useId, useTemplateRef, watch } from 'vue'
import type { Page, Rec, StockConfig } from '~/domain/types'
import { useDataStore } from '~/stores/data'
import { COMMON_UNITS } from '~/domain/quantity'
import { stepStockNumber, stockView } from '~/domain/stock'
import AdaptiveOverlay from '../overlay/AdaptiveOverlay.vue'
import { stockDraft, stockEditorPatch, type StockDraft } from './stock-editor'

const props = defineProps<{
  page: Page
  rec: Rec
  stock: StockConfig
  /** Optional starting amount/unit when promoting a quantity chip into tracked stock */
  prefillAmount?: string
  prefillUnit?: string
}>()
const open = defineModel<boolean>('open', { required: true })
const emit = defineEmits<{ closed: [] }>()
const data = useDataStore()
const draft = reactive<StockDraft>({ amount: '', norm: '', unit: '' })
const initial = ref<StockDraft>({ amount: '', norm: '', unit: '' })
const session = ref<{ pageId: string, recId: string, stock: StockConfig, title: string, unit: string } | null>(null)
const error = ref('')
const amountInput = useTemplateRef<HTMLInputElement>('amountInput')

const amountId = useId()
const normId = useId()
const unitId = useId()

const amountName = computed(() => props.page.props.find(p => p.id === props.stock.amountProp)?.name || 'Осталось')
const normName = computed(() => props.page.props.find(p => p.id === props.stock.normProp)?.name || 'Норма')
const hasTracked = computed(() => initial.value.amount !== '' || initial.value.norm !== '')
const buyViewName = computed(() => {
  const s = session.value
  const page = s ? data.pages[s.pageId] : props.page
  return (page && s && stockView(page, s.stock, 'buy')?.name) || 'Купить'
})

watch(open, async (value) => {
  if (!value) return
  const rec = data.records[props.rec.id] ?? props.rec
  const stock = { ...props.stock }
  initial.value = stockDraft(rec, stock)
  Object.assign(draft, {
    amount: initial.value.amount || props.prefillAmount || '',
    norm: initial.value.norm,
    unit: initial.value.unit || props.prefillUnit || ''
  })
  session.value = {
    pageId: props.page.id, recId: rec.id, stock, title: rec.text,
    unit: props.page.props.find(p => p.id === stock.amountProp)?.unit?.trim() || 'шт'
  }
  error.value = ''
  await nextTick()
  amountInput.value?.focus()
}, { immediate: true, flush: 'sync' })

function bump(field: 'amount' | 'norm', delta: -1 | 1) {
  const raw = draft[field].trim().replace(',', '.')
  const next = raw === '' ? Math.max(0, delta) : stepStockNumber(Number(raw), delta)
  if (next === null) return
  draft[field] = String(next).replace('.', ',')
  error.value = ''
}

function pickUnit(u: string) {
  const defaultUnit = session.value?.unit ?? 'шт'
  if (draft.unit.trim() === u) draft.unit = ''
  else draft.unit = u === defaultUnit ? '' : u
}

/** Fully removes stock fields and metadata so the record can move cleanly without stock-conflict. */
function clearStock() {
  const current = session.value
  if (!current) return
  const rec = data.records[current.recId]
  if (!rec || rec.deletedAt || rec.pageId !== current.pageId) {
    open.value = false
    return
  }
  const values = { ...rec.values }
  delete values[current.stock.amountProp]
  delete values[current.stock.normProp]
  const stockUnits = rec.stockUnits ? { ...rec.stockUnits } : undefined
  if (stockUnits) delete stockUnits[current.stock.amountProp]
  const stockBuy = rec.stockBuy ? { ...rec.stockBuy } : undefined
  if (stockBuy) delete stockBuy[current.stock.amountProp]
  data.updateRecord(rec.id, {
    values,
    stockUnits: stockUnits && Object.keys(stockUnits).length ? stockUnits : undefined,
    stockBuy: stockBuy && Object.keys(stockBuy).length ? stockBuy : undefined
  })
  open.value = false
}

function save() {
  const current = session.value
  if (!current) return
  const rec = data.records[current.recId]
  const page = data.pages[current.pageId]
  if (!rec || rec.deletedAt || rec.pageId !== current.pageId || !page || page.deletedAt
    || !page.stocks?.some(s => s.amountProp === current.stock.amountProp && s.normProp === current.stock.normProp)
    || ![current.stock.amountProp, current.stock.normProp].every(id => page.props.some(p => p.id === id && p.type === 'number'))) {
    error.value = 'Запись или свойства запасов больше недоступны.'
    return
  }
  const patch = stockEditorPatch(rec, current.stock, initial.value, draft)
  if (!patch) {
    error.value = 'Введите неотрицательное конечное число или оставьте поле пустым.'
    return
  }
  if (Object.keys(patch).length) data.updateRecord(rec.id, patch)
  open.value = false
}
</script>

<template>
  <AdaptiveOverlay
    v-model:open="open"
    title="Запас"
    :subtitle="session?.title"
    dialog
    stacked
    @closed="emit('closed')"
  >
    <form
      class="flex flex-col gap-3.5 px-2 pt-1 pb-3"
      @submit.prevent="save"
    >
      <div class="grid grid-cols-2 gap-3">
        <div class="flex flex-col gap-1.5">
          <label
            :for="amountId"
            class="truncate text-cap text-toned"
            :title="amountName"
          >{{ amountName }}</label>
          <div class="flex items-center gap-1">
            <button
              type="button"
              class="flex size-10 shrink-0 cursor-pointer items-center justify-center rounded-item bg-btn text-base text-highlighted transition-colors hover:bg-btn-pressed active:bg-pressed"
              aria-label="Уменьшить остаток"
              @click="bump('amount', -1)"
            >
              −
            </button>
            <input
              :id="amountId"
              ref="amountInput"
              v-model="draft.amount"
              type="text"
              inputmode="decimal"
              placeholder="0"
              class="h-10 min-w-0 flex-1 rounded-item bg-default px-2 text-center text-input text-highlighted tabular-nums ring ring-inset ring-default outline-none placeholder:text-dimmed focus-visible:ring-accent"
            >
            <button
              type="button"
              class="flex size-10 shrink-0 cursor-pointer items-center justify-center rounded-item bg-btn text-base text-highlighted transition-colors hover:bg-btn-pressed active:bg-pressed"
              aria-label="Увеличить остаток"
              @click="bump('amount', 1)"
            >
              +
            </button>
          </div>
        </div>

        <div class="flex flex-col gap-1.5">
          <label
            :for="normId"
            class="truncate text-cap text-toned"
            :title="normName"
          >{{ normName }}</label>
          <div class="flex items-center gap-1">
            <button
              type="button"
              class="flex size-10 shrink-0 cursor-pointer items-center justify-center rounded-item bg-btn text-base text-highlighted transition-colors hover:bg-btn-pressed active:bg-pressed"
              aria-label="Уменьшить норму"
              @click="bump('norm', -1)"
            >
              −
            </button>
            <input
              :id="normId"
              v-model="draft.norm"
              type="text"
              inputmode="decimal"
              placeholder="—"
              class="h-10 min-w-0 flex-1 rounded-item bg-default px-2 text-center text-input text-highlighted tabular-nums ring ring-inset ring-default outline-none placeholder:text-dimmed focus-visible:ring-accent"
            >
            <button
              type="button"
              class="flex size-10 shrink-0 cursor-pointer items-center justify-center rounded-item bg-btn text-base text-highlighted transition-colors hover:bg-btn-pressed active:bg-pressed"
              aria-label="Увеличить норму"
              @click="bump('norm', 1)"
            >
              +
            </button>
          </div>
        </div>
      </div>

      <p class="text-xs leading-relaxed text-toned">
        Когда остаток станет меньше нормы, запись автоматически появится в «{{ buyViewName }}».
      </p>

      <div class="flex flex-col gap-1.5">
        <label
          :for="unitId"
          class="text-cap text-toned"
        >Единица</label>
        <input
          :id="unitId"
          v-model="draft.unit"
          type="text"
          :placeholder="session?.unit"
          class="h-10 rounded-item bg-default px-3 text-input text-highlighted ring ring-inset ring-default outline-none placeholder:text-dimmed focus-visible:ring-accent"
        >
        <div class="flex flex-wrap gap-1.5 pt-0.5">
          <button
            v-for="u in COMMON_UNITS"
            :key="u"
            type="button"
            class="inline-flex h-7.5 cursor-pointer items-center rounded-item px-2.5 text-13 transition-colors"
            :class="(draft.unit.trim() || session?.unit) === u ? 'bg-accent-soft font-medium text-accent-ink' : 'bg-btn text-toned hover:bg-btn-pressed hover:text-highlighted'"
            @click="pickUnit(u)"
          >
            {{ u }}
          </button>
        </div>
      </div>

      <p
        v-if="error"
        role="alert"
        class="text-sm text-warn-ink"
      >
        {{ error }}
      </p>

      <div class="flex items-center justify-between gap-2 pt-1">
        <button
          v-if="hasTracked"
          type="button"
          class="-ml-2 cursor-pointer rounded-item px-2 py-1.5 text-sm text-toned transition-colors hover:bg-hover hover:text-warn-ink active:bg-pressed"
          @click="clearStock"
        >
          Убрать запас
        </button>
        <span v-else />
        <div class="flex items-center gap-2">
          <UButton
            type="button"
            variant="ghost"
            @click="open = false"
          >
            Отмена
          </UButton>
          <UButton
            type="submit"
            color="primary"
            variant="solid"
          >
            Готово
          </UButton>
        </div>
      </div>
    </form>
  </AdaptiveOverlay>
</template>
