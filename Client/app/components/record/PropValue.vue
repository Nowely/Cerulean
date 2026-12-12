<script setup lang="ts">
import { computed, nextTick, ref, useTemplateRef } from 'vue'
import type { PropDef, Rec } from '~/domain/types'
import { useDataStore } from '~/stores/data'
import { useNow } from '~/composables/useNow'
import { useNotify } from '~/composables/useNotify'
import { dueChoices } from '~/domain/dates'
import { formatRecordProp, hasValue, isSystemPropType, optionOf, readNumber, safeHref, shortUrl, TYPE_ICONS } from '~/domain/props'
import { stockUnit, stockView } from '~/domain/stock'
import { stepperPatch } from './stock-stepper'
import DueButton from './DueButton.vue'
import OptionPicker from './OptionPicker.vue'
import StockEditor from './StockEditor.vue'
import AdaptiveOverlay from '../overlay/AdaptiveOverlay.vue'
import OptionPill from '../common/OptionPill.vue'

const props = withDefaults(defineProps<{
  rec: Rec
  prop?: PropDef
  due?: boolean
  readonly?: boolean
  /** Notion 2-column property row: left column already shows label & icon, and numbers show inline −/+ steppers */
  table?: boolean
}>(), { due: false, readonly: false, table: false })
const emit = defineEmits<{ closed: [] }>()
const data = useDataStore()
const now = useNow()
const notify = useNotify()
const editing = ref(false)
const draft = ref('')
const input = useTemplateRef<HTMLInputElement>('input')
const dueButton = useTemplateRef<InstanceType<typeof DueButton>>('dueButton')
const choosing = ref(false)
const stockOpen = ref(false)
const page = computed(() => data.pages[props.rec.pageId])
const stock = computed(() => page.value?.stocks?.find(s => s.amountProp === props.prop?.id && s.normProp === props.prop?.normProp))

const system = computed(() => isSystemPropType(props.prop?.type))
const value = computed(() => props.prop ? props.rec.values[props.prop.id] ?? null : null)
const checked = computed(() => value.value === true)
const text = computed(() => props.prop ? formatRecordProp(props.prop, props.rec, now.value) : '')
const href = computed(() => props.prop?.type === 'url' && typeof value.value === 'string' ? safeHref(value.value) : null)
/** A «Выбор» value reads as its pill, here as on the row */
const pill = computed(() => optionOf(props.prop, value.value))
const norm = computed(() => props.prop?.normProp ? props.rec.values[props.prop.normProp] : null)
const hasNorm = computed(() => props.prop?.type === 'number' && hasValue(value.value) && typeof norm.value === 'number' && typeof value.value === 'number')
const low = computed(() => hasNorm.value && Number(value.value) <= 1 && Number(value.value) < Number(norm.value))
const display = computed(() => hasNorm.value
  ? `${String(value.value).replace('.', ',')} из ${String(norm.value).replace('.', ',')}${stock.value && page.value ? ` ${stockUnit(props.rec, page.value, stock.value.amountProp)}` : props.prop?.unit ? ` ${props.prop.unit}` : ''}`
  : text.value)
const canStepNumber = computed(() => props.table && !props.readonly && props.prop?.type === 'number' && typeof value.value === 'number' && Number.isFinite(value.value))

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

function stepNumber(direction: -1 | 1) {
  if (props.readonly || !props.prop || props.prop.type !== 'number') return
  if (stock.value && page.value) {
    const result = stepperPatch(page.value, props.rec, stock.value, direction, props.rec.id in data.waiting)
    if (!result) return
    data.updateRecord(props.rec.id, result.patch)
    if (result.becameLow) {
      const buy = stockView(page.value, stock.value, 'buy')
      notify(buy ? `${props.rec.text} теперь в «${buy.name}»` : `${props.rec.text}: запас заканчивается`)
    }
    return
  }
  const cur = typeof value.value === 'number' && Number.isFinite(value.value) ? value.value : 0
  setValue(Math.round((cur + direction) * 1000) / 1000)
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
  const t = draft.value.trim()
  // A number keeps what reads as one; anything else leaves the old value
  setValue(props.prop!.type === 'number' ? (t === '' ? null : readNumber(t) ?? value.value) : t || null)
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

const days = computed(() => dueChoices(now.value))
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
    :variant="table ? 'table' : 'card'"
    :readonly="readonly"
    @closed="emit('closed')"
  />

  <!-- System timestamps («Время создания», «Время изменения»): always read-only -->
  <span
    v-else-if="system"
    class="flex min-w-0 items-center gap-1.5 truncate text-15 text-toned tabular-nums"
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
    class="hit-44 relative inline-flex cursor-pointer items-center gap-2 rounded-item transition-colors hover:bg-hover active:bg-pressed disabled:cursor-default disabled:hover:bg-transparent"
    :class="table ? '-ml-2 min-h-8 px-2' : 'min-h-7 px-0.5'"
    @click="toggleCheckbox"
  >
    <span
      class="flex size-4.5 shrink-0 items-center justify-center rounded-[5px] border transition-colors"
      :class="checked ? 'border-accent bg-accent text-on-accent' : 'border-line2 bg-default'"
    >
      <UIcon
        v-if="checked"
        name="i-lucide-check"
        class="size-3.25 stroke-[2.5]"
      />
    </span>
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
        class="flex min-w-0 cursor-pointer items-center gap-1.5 rounded-item text-left transition-colors hover:bg-hover active:bg-pressed"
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

  <!-- «Дата»: sheet of the days -->
  <AdaptiveOverlay
    v-else-if="prop?.type === 'date' && !readonly"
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
        class="flex min-w-0 cursor-pointer items-center gap-1.5 rounded-item text-left transition-colors hover:bg-hover active:bg-pressed"
        :aria-label="`${prop.name}: ${text || 'Добавить'}`"
        :class="[
          text ? 'text-highlighted' : 'text-toned',
          table ? '-ml-2 min-h-8 px-2' : 'min-h-7'
        ]"
        :aria-expanded="choosing"
      >
        <span class="flex items-center gap-1.5"><UIcon
          v-if="!table"
          :name="TYPE_ICONS[prop.type]"
          class="size-4 shrink-0"
        />{{ text || 'Добавить' }}</span>
      </button>
    </template>
    <div class="flex flex-col pb-1">
      <button
        v-for="d in days"
        :key="d.key"
        type="button"
        class="flex min-h-11 w-full cursor-pointer items-center gap-3 rounded-chip px-3 text-left text-base text-highlighted transition-colors hover:bg-hover active:bg-pressed lg:min-h-10 lg:text-15"
        :aria-pressed="d.key === value"
        @click="choose(d.key)"
      >
        <span class="min-w-0 flex-1 truncate">{{ d.label }}</span>
        <UIcon
          v-if="d.key === value"
          name="i-lucide-check"
          class="size-4.5 text-accent"
        />
      </button>
      <button
        v-if="hasValue(value)"
        type="button"
        class="flex min-h-11 w-full cursor-pointer items-center gap-3 rounded-chip px-3 text-left text-base text-toned transition-colors hover:bg-hover active:bg-pressed lg:min-h-10 lg:text-15"
        @click="choose(null)"
      >
        Убрать
      </button>
    </div>
  </AdaptiveOverlay>
  <OptionPill
    v-else-if="pill"
    v-bind="pill"
  />
  <span
    v-else-if="sheeted"
    class="flex items-center gap-1.5 text-highlighted"
  ><UIcon
    v-if="!table"
    :name="TYPE_ICONS[prop!.type]"
    class="size-4 shrink-0"
  />{{ text }}</span>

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
      class="inline-flex min-h-8 min-w-0 items-center gap-1.5 rounded-item px-2 text-accent-ink underline decoration-accent/40 underline-offset-2 transition-colors hover:bg-hover active:bg-pressed"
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
      class="flex min-h-8 min-w-0 cursor-pointer items-center truncate rounded-item px-2 text-left text-highlighted hover:bg-hover active:bg-pressed"
      :disabled="readonly"
      @click="edit"
    >
      {{ value }}
    </button>
    <button
      v-if="!readonly"
      type="button"
      class="hit-44 relative flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-item text-dimmed transition-opacity hover:bg-hover hover:text-highlighted active:bg-pressed lg:opacity-0 lg:group-hover/url:opacity-100 lg:focus-visible:opacity-100"
      :aria-label="`Изменить «${prop.name}»`"
      @click="edit"
    >
      <UIcon
        name="i-lucide-pencil"
        class="size-3.5"
      />
    </button>
  </div>

  <!-- Number or stock in Notion property table: inline − / value / + controls flush with value column -->
  <div
    v-else-if="canStepNumber"
    class="flex min-h-8 flex-wrap items-center gap-1 tabular-nums"
  >
    <button
      type="button"
      class="hit-44 relative flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-item border border-line bg-chip text-sm text-highlighted transition-colors hover:bg-chip-pressed active:bg-pressed dark:border-line2"
      :aria-label="`Уменьшить «${prop!.name}»`"
      @click="stepNumber(-1)"
    >
      −
    </button>
    <button
      type="button"
      class="hit-44 relative flex min-h-7.5 min-w-0 cursor-pointer items-center gap-1.5 rounded-item px-2 text-left text-15 transition-colors hover:bg-hover active:bg-pressed"
      :class="low ? 'font-medium text-warn-ink' : 'text-highlighted'"
      :aria-label="`${prop?.name}: ${display || 'Добавить'}`"
      @click="edit"
    >
      {{ display || 'Добавить' }}
    </button>
    <button
      type="button"
      class="hit-44 relative flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-item border border-line bg-chip text-sm text-highlighted transition-colors hover:bg-chip-pressed active:bg-pressed dark:border-line2"
      :aria-label="`Увеличить «${prop!.name}»`"
      @click="stepNumber(1)"
    >
      +
    </button>
    <span
      v-if="low"
      class="ml-1 rounded-opt bg-warn-soft px-1.5 py-0.5 text-xs font-medium text-warn-ink"
    >мало</span>
  </div>

  <button
    v-else
    type="button"
    class="flex min-w-0 cursor-pointer items-center gap-1.5 rounded-item text-left transition-colors hover:bg-hover active:bg-pressed disabled:cursor-default disabled:hover:bg-transparent"
    :class="[
      low ? 'text-warn' : text ? 'text-highlighted' : 'text-toned',
      table ? '-ml-2 min-h-8 px-2' : '-mx-0.5 min-h-7 px-0.5'
    ]"
    :disabled="readonly"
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
