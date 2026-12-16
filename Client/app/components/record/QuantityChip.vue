<script setup lang="ts">
// Inline quantity counter & editor right on a list row («2 л», «10 шт», or quiet «+1» trigger).
// Tap numeric value → inline «− 2 л +» stepper; tap center (or non-numeric text) → edit value/unit or switch into tracked stock.
import { computed, nextTick, onBeforeUnmount, ref, useTemplateRef, watch } from 'vue'
import type { Page, PropDef, Rec, StockConfig } from '~/domain/types'
import { useDataStore } from '~/stores/data'
import { readNumberInput, stepNumberValue } from '~/domain/props'
import { COMMON_UNITS, formatQuantity, parseQuantity, stepQuantity } from '~/domain/quantity'
import AdaptiveOverlay from '../overlay/AdaptiveOverlay.vue'
import StockEditor from './StockEditor.vue'

defineOptions({ inheritAttrs: false })
const props = defineProps<{
  page: Page
  rec: Rec
  prop?: PropDef
  stock?: StockConfig
  readonly?: boolean
}>()

const data = useDataStore()
const current = computed(() => data.records[props.rec.id] ?? props.rec)
const rawValue = computed(() => props.prop ? current.value.values[props.prop.id] : null)
const text = computed(() => {
  if (!props.prop || rawValue.value == null || rawValue.value === '') return ''
  if (typeof rawValue.value === 'number') {
    const n = String(rawValue.value).replace('.', ',')
    return props.prop.unit ? `${n} ${props.prop.unit}` : n
  }
  return String(rawValue.value).trim()
})
const canStartEmpty = computed(() => !props.readonly && !current.value.done && !current.value.parentId && (!!props.prop || !!props.stock))
const activeDraftUnit = computed(() => parseQuantity(draft.value)?.unit ?? '')

const open = ref(false)
const editOpen = ref(false)
const stockOpen = ref(false)
const draft = ref('')
const numberDraft = computed(() => {
  const clean = draft.value.trim()
  const number = readNumberInput(clean)
  if (number !== undefined) return number
  const unit = props.prop?.unit?.trim()
  if (!unit || !clean.toLowerCase().endsWith(unit.toLowerCase())) return undefined
  return readNumberInput(clean.slice(0, -unit.length)) ?? undefined
})
const invalidDraft = computed(() => props.prop?.type === 'number' && numberDraft.value === undefined)
const draftInput = useTemplateRef<HTMLInputElement>('draftInput')
let timer: ReturnType<typeof setTimeout> | undefined

function closeStepper() {
  clearTimeout(timer)
  timer = undefined
  open.value = false
}

function touch() {
  if (!open.value || editOpen.value || stockOpen.value) return
  clearTimeout(timer)
  timer = setTimeout(closeStepper, 3000)
}

function write(next: string | number | null) {
  if (!props.prop) return
  const rec = current.value
  const { [props.prop.id]: _old, ...rest } = rec.values
  data.updateRecord(rec.id, {
    values: next !== null && next !== '' ? { ...rest, [props.prop.id]: next } : rest
  })
}

function step(direction: -1 | 1) {
  if (!props.prop) return
  touch()
  if (props.prop.type === 'number') {
    const next = stepNumberValue(rawValue.value, direction)
    if (next === null) return void openEditor()
    write(next)
    return
  }
  write(stepQuantity(text.value, direction, props.prop.unit || 'шт'))
}

function startCount() {
  if (props.readonly) return
  if (props.prop) {
    // Both free-form shopping text and malformed legacy numbers need an explicit edit.
    if (text.value && (props.prop.type === 'number' ? !Number.isFinite(rawValue.value) : !parseQuantity(text.value))) {
      void openEditor()
      return
    }
    if (!text.value) {
      write(props.prop.type === 'number' ? 1 : formatQuantity(1, props.prop.unit || 'шт'))
    }
    open.value = true
    touch()
  } else if (props.stock) {
    stockOpen.value = true
  }
}

async function openEditor() {
  clearTimeout(timer)
  timer = undefined
  draft.value = text.value
  editOpen.value = true
  await nextTick()
  draftInput.value?.focus()
}

function saveEditor() {
  if (!props.prop) {
    editOpen.value = false
    return
  }
  const next = props.prop.type === 'number' ? numberDraft.value : draft.value.trim() || null
  if (next === undefined) return
  write(next)
  editOpen.value = false
  closeStepper()
}

function stepDraft(direction: -1 | 1) {
  if (!props.prop || invalidDraft.value) return
  if (props.prop.type === 'number') {
    const next = stepNumberValue(numberDraft.value, direction)
    if (next !== null) draft.value = formatQuantity(next, props.prop.unit)
  } else {
    draft.value = stepQuantity(draft.value, direction, props.prop.unit || 'шт')
  }
}

function applyUnit(unit: string) {
  const parsed = parseQuantity(draft.value)
  if (parsed) draft.value = formatQuantity(parsed.amount, parsed.unit === unit ? '' : unit)
  else draft.value = formatQuantity(1, unit)
}

function openStockBridge() {
  editOpen.value = false
  closeStepper()
  stockOpen.value = true
}

const prefill = computed(() => {
  const parsed = parseQuantity(text.value)
  return {
    amount: parsed ? String(parsed.amount).replace('.', ',') : '1',
    unit: parsed?.unit || ''
  }
})

watch(() => [props.page.id, props.rec.id], closeStepper)
onBeforeUnmount(closeStepper)
</script>

<template>
  <span
    v-if="text || canStartEmpty"
    v-bind="$attrs"
    class="mt-2 inline-flex shrink-0 items-center gap-0.5 tabular-nums lg:mt-1.75"
    @click.stop
    @pointerdown.stop="touch"
    @keydown.stop
  >
    <template v-if="readonly">
      <span
        v-if="text"
        class="inline-flex h-7 items-center rounded-item bg-card px-2 text-13 text-toned"
        :class="{ 'line-through': rec.done }"
        data-row-qty
      >{{ text }}</span>
    </template>

    <template v-else-if="open && text">
      <button
        type="button"
        class="flex h-7 w-7.5 cursor-pointer items-center justify-center rounded-item border border-line bg-chip text-sm text-highlighted transition-colors hover:bg-chip-pressed active:bg-pressed dark:border-line2"
        :aria-label="`Меньше: ${rec.text}`"
        @click="step(-1)"
      >
        −
      </button>
      <button
        type="button"
        class="flex h-7 min-w-8 cursor-pointer flex-col items-center justify-center rounded-item px-1.5 text-center text-13 leading-none font-medium text-highlighted transition-colors hover:bg-hover active:bg-pressed"
        :aria-label="`Изменить количество: ${rec.text}`"
        @click="openEditor"
      >
        <span
          class="max-w-20 truncate text-11 text-accent-ink"
          :title="prop?.name"
        >{{ prop?.name }}</span>
        <span data-row-qty>{{ text }}</span>
      </button>
      <button
        type="button"
        class="flex h-7 w-7.5 cursor-pointer items-center justify-center rounded-item border border-line bg-chip text-sm text-highlighted transition-colors hover:bg-chip-pressed active:bg-pressed dark:border-line2"
        :aria-label="`Больше: ${rec.text}`"
        @click="step(1)"
      >
        +
      </button>
    </template>

    <button
      v-else-if="text"
      type="button"
      class="hit-44 relative inline-flex h-7 cursor-pointer items-center rounded-item bg-card px-2 text-13 text-toned transition-colors hover:bg-hover hover:text-highlighted active:bg-pressed"
      :class="{ 'line-through opacity-75': rec.done }"
      :aria-label="`Количество ${text}: ${rec.text}`"
      :aria-expanded="false"
      data-row-qty
      @click="startCount"
    >
      {{ text }}
    </button>

    <!-- Quiet 1-tap starter on top-level uncounted items of shopping/stock pages -->
    <button
      v-else
      type="button"
      class="hit-44 relative inline-flex h-7 cursor-pointer items-center gap-0.5 rounded-item px-1.5 text-xs text-dimmed/75 transition-opacity hover:bg-hover hover:text-highlighted active:bg-pressed lg:opacity-0 lg:group-hover/row:opacity-100 lg:group-focus-within/row:opacity-100 lg:focus-visible:opacity-100"
      :aria-label="`Задать количество: ${rec.text}`"
      data-row-count-start
      @click="startCount"
    >
      <span>+1</span>
    </button>
  </span>

  <AdaptiveOverlay
    v-if="prop && (text || editOpen)"
    v-model:open="editOpen"
    :title="prop.name"
    :subtitle="rec.text"
    dialog
    @closed="closeStepper"
  >
    <form
      class="flex flex-col gap-3 px-2 pt-1 pb-3"
      @submit.prevent="saveEditor"
    >
      <div class="flex items-center gap-1.5">
        <button
          type="button"
          class="flex size-10 shrink-0 cursor-pointer items-center justify-center rounded-item bg-btn text-sm text-highlighted transition-colors hover:bg-btn-pressed active:bg-pressed"
          aria-label="Уменьшить"
          :disabled="invalidDraft"
          @click="stepDraft(-1)"
        >
          −
        </button>
        <input
          ref="draftInput"
          v-model="draft"
          type="text"
          :placeholder="prop.type === 'number' ? 'Например, 2' : 'Например, 2 л'"
          :aria-invalid="invalidDraft"
          class="h-10 min-w-0 flex-1 rounded-item bg-default px-3 text-center text-input text-highlighted ring ring-inset ring-default outline-none placeholder:text-dimmed focus-visible:ring-accent"
        >
        <button
          type="button"
          class="flex size-10 shrink-0 cursor-pointer items-center justify-center rounded-item bg-btn text-sm text-highlighted transition-colors hover:bg-btn-pressed active:bg-pressed"
          aria-label="Увеличить"
          :disabled="invalidDraft"
          @click="stepDraft(1)"
        >
          +
        </button>
      </div>

      <div
        v-if="prop.type !== 'number'"
        class="flex flex-wrap gap-1.5"
      >
        <button
          v-for="u in COMMON_UNITS"
          :key="u"
          type="button"
          class="inline-flex h-7.5 cursor-pointer items-center rounded-item px-2.5 text-13 transition-colors"
          :class="activeDraftUnit === u ? 'bg-accent-soft font-medium text-accent-ink' : 'bg-btn text-toned hover:bg-btn-pressed hover:text-highlighted'"
          @click="applyUnit(u)"
        >
          {{ u }}
        </button>
      </div>

      <button
        v-if="stock && !rec.parentId"
        type="button"
        class="flex min-h-10 cursor-pointer items-center gap-2 rounded-item bg-btn px-3 text-left text-sm text-highlighted transition-colors hover:bg-btn-pressed active:bg-pressed"
        @click="openStockBridge"
      >
        <UIcon
          name="i-lucide-package"
          class="size-4 shrink-0 text-toned"
        />
        <span class="min-w-0 flex-1">Настроить остаток и норму</span>
        <UIcon
          name="i-lucide-chevron-right"
          class="size-4 shrink-0 text-dimmed"
        />
      </button>

      <div class="flex items-center justify-between gap-2 pt-0.5">
        <button
          v-if="text"
          type="button"
          class="-ml-2 cursor-pointer rounded-item px-2 py-1.5 text-sm text-toned transition-colors hover:bg-hover hover:text-highlighted"
          @click="draft = ''; saveEditor()"
        >
          Убрать
        </button>
        <span v-else />
        <div class="flex items-center gap-2">
          <UButton
            type="button"
            variant="ghost"
            @click="editOpen = false"
          >
            Отмена
          </UButton>
          <UButton
            type="submit"
            :disabled="invalidDraft"
            color="primary"
            variant="solid"
          >
            Готово
          </UButton>
        </div>
      </div>
    </form>
  </AdaptiveOverlay>

  <StockEditor
    v-if="stock && stockOpen"
    v-model:open="stockOpen"
    :page="page"
    :rec="current"
    :stock="stock"
    :prefill-amount="prefill.amount"
    :prefill-unit="prefill.unit"
  />
</template>
