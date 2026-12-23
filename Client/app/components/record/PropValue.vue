<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, useTemplateRef, watch } from 'vue'
import type { PropDef, Rec } from '~/domain/types'
import { useDataStore } from '~/stores/data'
import { useToday } from '~/composables/useNow'
import { useNotify } from '~/composables/useNotify'
import { formatRecordProp, hasValue, isCounter, isSystemPropType, optionOf, readNumberInput, safeHref, shortUrl, stepCounterValue, TYPE_ICONS } from '~/domain/props'
import { stockSection, stockUnit, stockView } from '~/domain/stock'
import { stepperPatch } from './stock-stepper'
import DueButton from './DueButton.vue'
import DatePicker from './DatePicker.vue'
import OptionPicker from './OptionPicker.vue'
import StockEditor from './StockEditor.vue'
import AdaptiveOverlay from '../overlay/AdaptiveOverlay.vue'
import OptionPill from '../common/OptionPill.vue'
import CheckBox from '../common/CheckBox.vue'
import InlineStepper from '../common/InlineStepper.vue'

const props = withDefaults(defineProps<{
  rec: Rec
  prop?: PropDef
  due?: boolean
  readonly?: boolean
  /** Notion 2-column property row: left column already shows label & icon, and numbers show inline −/+ steppers */
  table?: boolean
  /** Quiet spreadsheet table cell: blank when empty, no per-cell icons, full-cell hit area */
  cell?: boolean
}>(), { due: false, readonly: false, table: false, cell: false })
const emit = defineEmits<{ 'closed': [], 'open-change': [open: boolean] }>()
const data = useDataStore()
const today = useToday()
const notify = useNotify()
const editing = ref(false)
const draft = ref('')
const input = useTemplateRef<HTMLInputElement>('input')
const dueButton = useTemplateRef<InstanceType<typeof DueButton>>('dueButton')
const choosing = ref(false)
const stockOpen = ref(false)
const dueOpen = ref(false)
const sessionOpen = computed(() => choosing.value || editing.value || stockOpen.value || dueOpen.value)
watch(sessionOpen, on => emit('open-change', on))
watch(() => props.readonly, (ro) => {
  if (!ro) return
  editing.value = false
  choosing.value = false
  stockOpen.value = false
})
onBeforeUnmount(() => {
  if (sessionOpen.value) emit('open-change', false)
})
const page = computed(() => data.pages[props.rec.pageId])
const stock = computed(() => page.value?.stocks?.find(s => s.amountProp === props.prop?.id && s.normProp === props.prop?.normProp))

const system = computed(() => isSystemPropType(props.prop?.type))
const value = computed(() => props.prop ? props.rec.values[props.prop.id] ?? null : null)
const checked = computed(() => value.value === true)
const unit = computed(() => stock.value && page.value ? stockUnit(props.rec, page.value, stock.value.amountProp) : props.prop?.unit)
const text = computed(() => {
  if (!props.prop) return ''
  const prop = stock.value ? { ...props.prop, unit: unit.value } : props.prop
  const ts = prop.type === 'date' || system.value ? today.value : 0
  return formatRecordProp(prop, props.rec, ts)
})
const href = computed(() => props.prop?.type === 'url' && typeof value.value === 'string' ? safeHref(value.value) : null)
/** A «Выбор» value reads as its pill, here as on the row */
const pill = computed(() => optionOf(props.prop, value.value))
const norm = computed(() => props.prop?.normProp ? props.rec.values[props.prop.normProp] : null)
const hasNorm = computed(() => props.prop?.type === 'number' && hasValue(value.value) && typeof norm.value === 'number' && typeof value.value === 'number')
const display = computed(() => hasNorm.value
  ? `${String(value.value).replace('.', ',')} из ${String(norm.value).replace('.', ',')}${unit.value ? ` ${unit.value}` : ''}`
  : text.value)
const canStep = computed(() => {
  if (!props.table || props.readonly || !props.prop || !page.value) return false
  if (stock.value) return props.prop.type === 'number' && Number.isFinite(value.value)
  return isCounter(page.value, props.prop)
})

function setValue(v: string | number | boolean | null) {
  const before = props.rec.values[props.prop!.id]
  const { [props.prop!.id]: _old, ...rest } = props.rec.values
  data.updateRecord(props.rec.id, { values: hasValue(v) ? { ...rest, [props.prop!.id]: v } : rest })
  if (props.prop?.type === 'select') data.teachDepartment(props.rec.id, props.prop.id, before, v)
}

function toggleCheckbox() {
  if (props.readonly || props.prop?.type !== 'checkbox') return
  setValue(checked.value ? null : true)
}

function step(direction: -1 | 1) {
  if (!canStep.value || !props.prop || !page.value) return
  if (stock.value) {
    const result = stepperPatch(page.value, props.rec, stock.value, direction, props.rec.id in data.waiting)
    if (!result) return
    data.updateRecord(props.rec.id, result.patch)
    if (result.becameLow) {
      const buy = stockView(page.value, stock.value, 'buy')
      if (buy && !stockSection(page.value, buy)) notify(`${props.rec.text} теперь в «${buy.name}»`)
    }
    return
  }
  const next = stepCounterValue(page.value, props.prop, value.value, direction)
  if (next === null) return void edit()
  setValue(next)
}

async function edit() {
  if (props.readonly || system.value) return
  if (stock.value) {
    stockOpen.value = true
    return
  }
  draft.value = value.value === null ? '' : props.prop?.type === 'number' ? String(value.value).replace(/^(-?\d+)\.(\d+)$/, '$1,$2') : String(value.value)
  editing.value = true
  await nextTick()
  input.value?.focus()
}

function saveText() {
  if (!editing.value) return
  const next = props.prop!.type === 'number' ? readNumberInput(draft.value) : draft.value.trim() || null
  if (next !== undefined) setValue(next)
  editing.value = false
  emit('closed')
}
function cancelEdit() {
  editing.value = false
  emit('closed')
}

function choose(v: string | number | null) {
  setValue(v)
  choosing.value = false
}

const sheeted = computed(() => props.prop?.type === 'select' || props.prop?.type === 'date')

defineExpose({
  open: () => {
    if (props.readonly || system.value || props.prop?.type === 'checkbox') return
    if (props.due) dueButton.value?.show()
    else if (sheeted.value) choosing.value = true
    else void edit()
  }
})
</script>

<template>
  <!-- «Срок»: the button that opens the «Срок» sheet -->
  <DueButton
    v-if="due"
    ref="dueButton"
    :rec="rec"
    :variant="cell ? 'cell' : table ? 'table' : 'card'"
    :readonly="readonly"
    @closed="emit('closed')"
    @open-change="v => dueOpen = v"
  />

  <!-- System timestamps («Время создания», «Время изменения»): always read-only -->
  <span
    v-else-if="system"
    class="flex min-w-0 items-center gap-1.5 truncate text-sm text-toned tabular-nums"
    :class="table ? 'min-h-8' : 'min-h-7'"
  >
    <UIcon
      v-if="!table"
      :name="TYPE_ICONS[prop!.type]"
      class="size-4 shrink-0"
    />
    <span class="truncate">{{ text }}</span>
  </span>

  <!-- Checkbox: instant 1-tap toggle right in the property value column -->
  <button
    v-else-if="prop?.type === 'checkbox'"
    type="button"
    role="checkbox"
    :aria-checked="checked"
    :aria-label="prop.name"
    :disabled="readonly"
    class="group/chk hit-y-44 relative inline-flex min-w-9 cursor-pointer items-center gap-2 rounded-item transition-colors hover:bg-hover active:bg-pressed disabled:cursor-default disabled:hover:bg-transparent lg:min-w-0"
    :class="table ? '-ml-2 min-h-8 px-2' : 'min-h-7 px-0.5'"
    @click="toggleCheckbox"
  >
    <CheckBox
      :checked="checked"
      static
    />
  </button>

  <!-- «Выбор»: shared Notion OptionPicker with search, inline create, and color/rename/delete -->
  <AdaptiveOverlay
    v-else-if="prop?.type === 'select' && !readonly"
    v-model:open="choosing"
    :title="prop.name"
    :subtitle="rec.text"
    width="w-72"
    align="start"
    @closed="emit('closed')"
  >
    <template #trigger>
      <button
        type="button"
        class="hit-y-44 relative flex min-w-0 cursor-pointer items-center gap-1.5 rounded-item text-left transition-colors hover:bg-hover active:bg-pressed"
        :aria-label="`${prop.name}: ${text || 'Выбрать'}`"
        :class="[
          text ? 'text-highlighted' : 'text-toned',
          table ? '-ml-2 min-h-8 px-2' : 'min-h-7'
        ]"
        :aria-expanded="choosing"
      >
        <OptionPill
          v-if="pill"
          v-bind="pill"
        />
        <span
          v-else
          class="flex items-center gap-1.5"
        ><UIcon
          v-if="!table"
          :name="TYPE_ICONS[prop.type]"
          class="size-4 shrink-0"
        />Выбрать</span>
      </button>
    </template>
    <OptionPicker
      v-if="page"
      :page="page"
      :prop="prop"
      :value="typeof value === 'string' ? value : null"
      @pick="choose"
    />
  </AdaptiveOverlay>

  <!-- «Дата»: compact unified calendar picker -->
  <AdaptiveOverlay
    v-else-if="prop?.type === 'date' && !readonly"
    v-model:open="choosing"
    :title="prop.name"
    :subtitle="rec.text"
    width="w-80"
    align="start"
    @closed="emit('closed')"
  >
    <template #trigger>
      <button
        type="button"
        class="flex min-w-0 cursor-pointer items-center text-left transition-colors"
        :aria-label="cell ? `${prop.name}: ${text || 'Добавить'} — ${rec.text}` : `${prop.name}: ${text || 'Добавить'}`"
        :class="[
          text ? 'text-highlighted' : 'text-toned',
          cell ? 'h-full w-full' : 'hit-y-44 relative gap-1.5 rounded-item hover:bg-hover active:bg-pressed',
          !cell && (table ? '-ml-2 min-h-8 px-2' : 'min-h-7')
        ]"
        :aria-expanded="choosing"
      >
        <span
          v-if="cell"
          class="truncate"
        >{{ text }}</span>
        <span
          v-else
          class="flex items-center gap-1.5"
        ><UIcon
          v-if="!table"
          :name="TYPE_ICONS[prop.type]"
          class="size-4 shrink-0"
        />{{ text || 'Добавить' }}</span>
      </button>
    </template>
    <DatePicker
      :date="typeof value === 'string' ? value : null"
      clear-label="Убрать дату"
      @change="d => choose(d?.date ?? null)"
      @close="choosing = false"
    />
  </AdaptiveOverlay>
  <OptionPill
    v-else-if="pill"
    v-bind="pill"
  />
  <span
    v-else-if="sheeted"
    class="flex min-w-0 items-center gap-1.5 text-highlighted"
  ><UIcon
    v-if="!table && !cell"
    :name="TYPE_ICONS[prop!.type]"
    class="size-4 shrink-0"
  /><span class="truncate">{{ text }}</span></span>

  <!-- Text, URL, and a number being edited: inline field -->
  <input
    v-else-if="editing"
    ref="input"
    v-model="draft"
    :type="prop?.type === 'url' ? 'url' : 'text'"
    class="-mx-1.5 h-8.5 min-w-0 flex-1 rounded-item bg-default px-2 text-input text-highlighted ring ring-accent outline-none placeholder:text-dimmed"
    :inputmode="prop?.type === 'number' ? 'decimal' : prop?.type === 'url' ? 'url' : undefined"
    :placeholder="prop?.type === 'url' ? 'https://…' : undefined"
    :aria-label="prop?.name"
    @keydown.enter.prevent="saveText"
    @keydown.esc="cancelEdit"
    @blur="saveText"
  >

  <!-- Filled URL: 1-tap external link + subtle edit button -->
  <div
    v-else-if="prop?.type === 'url' && typeof value === 'string' && value.trim()"
    class="group/url flex min-h-8 min-w-0 items-center gap-1"
    :class="table ? '-ml-2' : ''"
  >
    <a
      v-if="href"
      :href="href"
      target="_blank"
      rel="noopener noreferrer"
      class="hit-y-44 relative inline-flex min-h-8 min-w-0 items-center gap-1.5 rounded-item px-2 text-accent-ink underline decoration-accent/40 underline-offset-2 transition-colors hover:bg-hover active:bg-pressed"
      :aria-label="`${prop.name}: ${shortUrl(value)}`"
    >
      <span class="truncate">{{ shortUrl(value) }}</span>
      <UIcon
        name="i-lucide-external-link"
        class="size-3.5 shrink-0 opacity-75"
      />
    </a>
    <button
      v-else
      type="button"
      class="hit-y-44 relative flex min-h-8 min-w-0 cursor-pointer items-center truncate rounded-item px-2 text-left text-highlighted hover:bg-hover active:bg-pressed disabled:cursor-default disabled:hover:bg-transparent disabled:active:bg-transparent"
      :disabled="readonly"
      @click="edit"
    >
      {{ value }}
    </button>
    <button
      v-if="!readonly"
      type="button"
      class="hit-y-44 relative flex size-9 shrink-0 cursor-pointer items-center justify-center rounded-item text-dimmed transition-opacity hover:bg-hover hover:text-highlighted active:bg-pressed lg:size-7 lg:opacity-0 lg:group-hover/url:opacity-100 lg:focus-visible:opacity-100"
      :aria-label="`Изменить «${prop.name}»`"
      @click="edit"
    >
      <UIcon
        name="i-lucide-pencil"
        class="size-3.5"
      />
    </button>
  </div>

  <!-- Counter or stock in the record's property table -->
  <div
    v-else-if="canStep"
    class="flex min-h-8 flex-wrap items-center gap-1 tabular-nums"
  >
    <InlineStepper
      variant="card"
      :value="display || 'Добавить'"
      :minus-label="`Уменьшить «${prop!.name}»`"
      :edit-label="`${prop?.name}: ${display || 'Добавить'}`"
      :plus-label="`Увеличить «${prop!.name}»`"
      @step="step"
      @edit="edit"
    />
  </div>

  <span
    v-else-if="readonly"
    class="flex min-w-0 items-center gap-1.5"
    :class="[
      text ? 'text-highlighted' : 'text-dimmed',
      table ? 'min-h-8' : 'min-h-7'
    ]"
  >
    <UIcon
      v-if="!table"
      :name="hasNorm ? 'i-lucide-package' : TYPE_ICONS[prop!.type]"
      class="size-4 shrink-0"
    />
    <span class="min-w-0 break-words">{{ display || 'Пусто' }}</span>
  </span>

  <button
    v-else
    type="button"
    class="hit-y-44 relative flex min-w-0 cursor-pointer items-center gap-1.5 rounded-item text-left transition-colors hover:bg-hover active:bg-pressed disabled:cursor-default disabled:hover:bg-transparent"
    :class="[
      text ? 'text-highlighted' : 'text-toned',
      table ? '-ml-2 min-h-8 px-2' : '-mx-0.5 min-h-7 px-0.5'
    ]"
    :aria-label="`${prop?.name}: ${display || (prop?.type === 'url' ? 'Добавить ссылку' : 'Добавить')}`"
    @click="edit"
  >
    <UIcon
      v-if="!table"
      :name="hasNorm ? 'i-lucide-package' : TYPE_ICONS[prop!.type]"
      class="size-4 shrink-0"
    />
    {{ display || (prop?.type === 'url' ? 'Добавить ссылку' : 'Добавить') }}
  </button>
  <StockEditor
    v-if="page && stock"
    v-model:open="stockOpen"
    :page="page"
    :rec="rec"
    :stock="stock"
    @closed="emit('closed')"
  />
</template>
