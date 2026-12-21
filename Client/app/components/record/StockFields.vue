<script setup lang="ts">
import { computed, onMounted, useId, useTemplateRef } from 'vue'
import type { Page, StockConfig } from '~/domain/types'
import { stepStockInput, type StockDraft } from './stock-editor'

const props = defineProps<{ page: Page, stock: StockConfig, autofocus?: boolean }>()
const draft = defineModel<StockDraft>({ required: true })
const id = useId()
const inputs = useTemplateRef<HTMLInputElement[]>('inputs')
const amountProp = computed(() => props.page.props.find(p => p.id === props.stock.amountProp))
const fields = computed(() => [
  { key: 'amount', name: amountProp.value?.name || 'Осталось', action: 'остаток', placeholder: '0' },
  { key: 'norm', name: props.page.props.find(p => p.id === props.stock.normProp)?.name || 'Норма', action: 'норму', placeholder: '—' }
] as const)

onMounted(() => {
  if (props.autofocus) inputs.value?.[0]?.focus()
})

function bump(field: 'amount' | 'norm', delta: -1 | 1) {
  const next = stepStockInput(draft.value[field], delta)
  if (next !== null) draft.value[field] = String(next).replace('.', ',')
}
</script>

<template>
  <div class="grid grid-cols-1 gap-3 min-[380px]:grid-cols-2">
    <div
      v-for="field in fields"
      :key="field.key"
      class="flex min-w-0 flex-col gap-1.5"
    >
      <label
        :for="`${id}-${field.key}`"
        class="truncate text-cap text-toned"
        :title="field.name"
      >{{ field.name }}</label>
      <div class="flex items-center gap-1">
        <button
          type="button"
          class="flex size-11 shrink-0 cursor-pointer items-center justify-center rounded-item bg-btn text-base text-highlighted transition-colors hover:bg-btn-pressed active:bg-pressed lg:size-9"
          :aria-label="`Уменьшить ${field.action}`"
          @click="bump(field.key, -1)"
        >
          −
        </button>
        <input
          :id="`${id}-${field.key}`"
          ref="inputs"
          v-model="draft[field.key]"
          type="text"
          inputmode="decimal"
          :placeholder="field.placeholder"
          class="h-11 min-w-0 flex-1 rounded-item bg-default px-2 text-center text-input text-highlighted tabular-nums ring ring-inset ring-line outline-none placeholder:text-dimmed focus-visible:ring-accent lg:h-9.5"
        >
        <button
          type="button"
          class="flex size-11 shrink-0 cursor-pointer items-center justify-center rounded-item bg-btn text-base text-highlighted transition-colors hover:bg-btn-pressed active:bg-pressed lg:size-9"
          :aria-label="`Увеличить ${field.action}`"
          @click="bump(field.key, 1)"
        >
          +
        </button>
      </div>
    </div>
  </div>
  <slot />
  <div class="flex flex-col gap-1.5">
    <label
      :for="`${id}-unit`"
      class="text-cap text-toned"
    >Единица</label>
    <input
      :id="`${id}-unit`"
      v-model="draft.unit"
      type="text"
      :placeholder="amountProp?.unit || 'Например, шт'"
      class="h-11 rounded-item bg-default px-3 text-input text-highlighted ring ring-inset ring-line outline-none placeholder:text-dimmed focus-visible:ring-accent lg:h-9.5"
    >
  </div>
</template>
