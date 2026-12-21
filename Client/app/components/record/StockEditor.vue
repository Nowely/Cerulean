<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import type { Page, Rec, StockConfig } from '~/domain/types'
import { useDataStore } from '~/stores/data'
import { stockSection, stockView } from '~/domain/stock'
import AdaptiveOverlay from '../overlay/AdaptiveOverlay.vue'
import StockFields from './StockFields.vue'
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
const draft = ref<StockDraft>({ amount: '', norm: '', unit: '' })
const initial = ref<StockDraft>({ amount: '', norm: '', unit: '' })
const session = ref<{ pageId: string, recId: string, stock: StockConfig, title: string } | null>(null)
const error = ref('')
const hasTracked = computed(() => initial.value.amount !== '' || initial.value.norm !== '')
const stockHint = computed(() => {
  const s = session.value
  const page = s ? data.pages[s.pageId] : props.page
  const buy = page && s && stockView(page, s.stock, 'buy')
  return page && buy && stockSection(page, buy)
    ? 'Когда остаток станет меньше нормы, запись поднимется в начало раздела «Запасы».'
    : `Когда остаток станет меньше нормы, запись автоматически появится в «${buy?.name || 'Купить'}».`
})

watch(open, (value) => {
  if (!value) return
  const rec = data.records[props.rec.id] ?? props.rec
  const stock = { ...props.stock }
  initial.value = stockDraft(rec, stock)
  draft.value = {
    amount: initial.value.amount || props.prefillAmount || '',
    norm: initial.value.norm,
    unit: initial.value.unit || props.prefillUnit || ''
  }
  session.value = { pageId: props.page.id, recId: rec.id, stock, title: rec.text }
  error.value = ''
}, { immediate: true, flush: 'sync' })

watch(draft, () => {
  error.value = ''
}, { deep: true })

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
  const patch = stockEditorPatch(rec, current.stock, initial.value, draft.value)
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
      <StockFields
        v-model="draft"
        :page="page"
        :stock="stock"
        autofocus
      >
        <p class="text-xs leading-relaxed text-toned">
          {{ stockHint }}
        </p>
      </StockFields>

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
          class="-ml-2 min-h-11 cursor-pointer rounded-item px-2 py-1.5 text-sm text-toned transition-colors hover:bg-hover hover:text-warn-ink active:bg-pressed lg:min-h-9"
          @click="clearStock"
        >
          Убрать запас
        </button>
        <span v-else />
        <div class="flex items-center gap-2">
          <UButton
            type="button"
            variant="ghost"
            size="lg"
            class="lg:h-9 lg:text-sm"
            @click="open = false"
          >
            Отмена
          </UButton>
          <UButton
            type="submit"
            color="primary"
            variant="solid"
            size="lg"
            class="lg:h-9 lg:text-sm"
          >
            Готово
          </UButton>
        </div>
      </div>
    </form>
  </AdaptiveOverlay>
</template>
