<script setup lang="ts">
import { computed, nextTick, ref, useTemplateRef } from 'vue'
import type { Page, Rec } from '~/domain/types'
import type { ListedProp } from '~/domain/props'
import { useDataStore } from '~/stores/data'
import { useNow } from '~/composables/useNow'
import { formatRecordProp, formatValue, hasValue, isSystemPropType, optionOf, readNumber, safeHref, shortUrl } from '~/domain/props'
import { stockLow, stockUnit } from '~/domain/stock'
import AdaptiveOverlay from '../../overlay/AdaptiveOverlay.vue'
import OptionPill from '../../common/OptionPill.vue'
import OptionPicker from '../../record/OptionPicker.vue'
import PropValue from '../../record/PropValue.vue'
import StockEditor from '../../record/StockEditor.vue'

const props = defineProps<{ page: Page, rec: Rec, column: ListedProp, readonly?: boolean }>()
const data = useDataStore()
const now = useNow()
const choosing = ref(false)
const editing = ref(false)
const stockOpen = ref(false)
const draft = ref('')
const input = useTemplateRef<HTMLInputElement>('input')
const prop = computed(() => props.column.prop)
const system = computed(() => isSystemPropType(prop.value?.type))
const value = computed(() => prop.value ? props.rec.values[prop.value.id] : null)
const checked = computed(() => value.value === true)
const href = computed(() => prop.value?.type === 'url' && typeof value.value === 'string' ? safeHref(value.value) : null)
const pill = computed(() => optionOf(prop.value, value.value))
const stock = computed(() => prop.value?.normProp ? { amountProp: prop.value.id, normProp: prop.value.normProp } : null)
const stockConfig = computed(() => props.page.stocks?.find(s => s.amountProp === prop.value?.id && s.normProp === prop.value?.normProp))
const stockText = computed(() => {
  if (!stock.value) return ''
  const amount = props.rec.values[stock.value.amountProp]
  const norm = props.rec.values[stock.value.normProp]
  if (typeof amount !== 'number' || typeof norm !== 'number') return prop.value ? formatValue(prop.value, value.value, now.value) : ''
  const unit = stockUnit(props.rec, props.page, stock.value.amountProp)
  return `${String(amount).replace('.', ',')}/${String(norm).replace('.', ',')}${unit === 'шт' ? '' : ` ${unit}`}`
})
const text = computed(() => prop.value ? formatRecordProp(prop.value, props.rec, now.value) : '')

function setValue(v: string | number | boolean | null) {
  if (!prop.value) return
  const before = props.rec.values[prop.value.id]
  const { [prop.value.id]: _old, ...rest } = props.rec.values
  data.updateRecord(props.rec.id, { values: hasValue(v) ? { ...rest, [prop.value.id]: v } : rest })
  if (prop.value.type === 'select') data.teachDepartment(props.rec.id, prop.value.id, before, v)
}
function toggleCheckbox() {
  if (props.readonly || prop.value?.type !== 'checkbox') return
  setValue(checked.value ? null : true)
}
function choose(v: string | null) {
  setValue(v)
  choosing.value = false
}
async function edit() {
  if (props.readonly || system.value) return
  draft.value = value.value == null ? '' : prop.value?.type === 'number' ? String(value.value).replace('.', ',') : String(value.value)
  editing.value = true
  await nextTick()
  input.value?.focus()
}
function stepNumber(delta: -1 | 1) {
  if (!prop.value || prop.value.type !== 'number') return
  const cur = typeof value.value === 'number' && Number.isFinite(value.value) ? value.value : 0
  setValue(Math.round((cur + delta) * 1000) / 1000)
}
function save() {
  if (!editing.value || !prop.value) return
  const t = draft.value.trim()
  setValue(prop.value.type === 'number' ? (t === '' ? null : readNumber(t) ?? value.value ?? null) : t || null)
  editing.value = false
}
</script>

<template>
  <div
    class="group/cell flex h-[39px] min-w-0 items-center overflow-hidden px-2.5 lg:h-[43px] lg:px-3"
    :class="{ 'whitespace-nowrap': column.key === 'due' || prop?.type === 'date' || system }"
  >
    <PropValue
      v-if="column.key === 'due' || prop?.type === 'date'"
      :rec="rec"
      :prop="prop"
      :due="column.key === 'due'"
      :readonly="readonly"
    />
    <span
      v-else-if="system"
      class="truncate text-xs text-toned tabular-nums lg:text-13"
    >{{ text }}</span>
    <button
      v-else-if="prop?.type === 'checkbox'"
      type="button"
      role="checkbox"
      :aria-checked="checked"
      :aria-label="`${column.name} — ${rec.text}`"
      :disabled="readonly"
      class="flex h-10 w-full cursor-pointer items-center disabled:cursor-default lg:h-11"
      @click="toggleCheckbox"
    >
      <span
        class="flex size-4.5 items-center justify-center rounded-[5px] border transition-colors"
        :class="checked ? 'border-accent bg-accent text-on-accent' : 'border-line2 bg-default hover:border-toned'"
      >
        <UIcon
          v-if="checked"
          name="i-lucide-check"
          class="size-3.25 stroke-[2.5]"
        />
      </span>
    </button>
    <button
      v-else-if="stock && stockConfig && !readonly"
      type="button"
      class="h-10 w-full min-w-0 cursor-pointer truncate text-left transition-colors hover:text-highlighted lg:h-11"
      :class="stockLow(rec, stock) ? 'text-warn' : 'text-toned'"
      :aria-label="`${column.name}: ${stockText || 'Добавить'} — ${rec.text}`"
      @click="stockOpen = true"
    >
      {{ stockText }}
    </button>
    <span
      v-else-if="stock"
      class="truncate"
      :class="stockLow(rec, stock) ? 'text-warn' : 'text-toned'"
    >{{ stockText }}</span>
    <AdaptiveOverlay
      v-else-if="prop?.type === 'select' && !readonly"
      v-model:open="choosing"
      :title="prop.name"
      :subtitle="rec.text"
      width="w-72"
      align="start"
    >
      <template #trigger>
        <button
          type="button"
          class="flex h-10 w-full min-w-0 cursor-pointer items-center text-left lg:h-11"
          :aria-label="`${prop.name}: ${text || 'Добавить'} — ${rec.text}`"
          :aria-expanded="choosing"
        >
          <OptionPill
            v-if="pill"
            v-bind="pill"
          />
        </button>
      </template>
      <OptionPicker
        :page="page"
        :prop="prop"
        :value="typeof value === 'string' ? value : null"
        @pick="choose"
      />
    </AdaptiveOverlay>
    <OptionPill
      v-else-if="pill"
      v-bind="pill"
    />
    <input
      v-else-if="editing"
      ref="input"
      v-model="draft"
      :type="prop?.type === 'url' ? 'url' : 'text'"
      class="h-8.5 min-w-0 w-full rounded-item bg-default px-1.5 text-input text-highlighted ring ring-accent outline-none placeholder:text-dimmed lg:h-9"
      :aria-label="`${column.name} — ${rec.text}`"
      :inputmode="prop?.type === 'number' ? 'decimal' : prop?.type === 'url' ? 'url' : undefined"
      :placeholder="prop?.type === 'url' ? 'https://…' : undefined"
      @keydown.enter.prevent="save"
      @keydown.esc="editing = false"
      @blur="save"
    >
    <div
      v-else-if="prop?.type === 'url' && typeof value === 'string' && value.trim()"
      class="flex h-10 w-full min-w-0 items-center gap-1 lg:h-11"
    >
      <a
        v-if="href"
        :href="href"
        target="_blank"
        rel="noopener noreferrer"
        class="min-w-0 flex-1 truncate text-accent-ink underline decoration-accent/40 underline-offset-2 hover:text-accent"
        :aria-label="`${column.name}: ${shortUrl(value)} — ${rec.text}`"
      >{{ shortUrl(value) }}</a>
      <button
        v-else
        type="button"
        class="h-10 min-w-0 flex-1 cursor-pointer truncate text-left text-highlighted lg:h-11"
        :disabled="readonly"
        @click="edit"
      >
        {{ value }}
      </button>
      <button
        v-if="!readonly"
        type="button"
        class="flex size-6.5 shrink-0 cursor-pointer items-center justify-center rounded-item text-dimmed transition-opacity hover:bg-hover hover:text-highlighted lg:opacity-0 lg:group-hover/cell:opacity-100 lg:focus-visible:opacity-100"
        :aria-label="`Изменить «${column.name}»: ${rec.text}`"
        @click.stop="edit"
      >
        <UIcon
          name="i-lucide-pencil"
          class="size-3.5"
        />
      </button>
    </div>
    <div
      v-else-if="prop?.type === 'number' && !readonly"
      class="flex h-10 w-full min-w-0 items-center gap-1 lg:h-11"
    >
      <button
        type="button"
        class="hidden size-6 shrink-0 cursor-pointer items-center justify-center rounded-item bg-btn text-xs text-highlighted hover:bg-btn-pressed group-hover/cell:flex group-focus-within/cell:flex"
        :aria-label="`Уменьшить «${column.name}»: ${rec.text}`"
        @click.stop="stepNumber(-1)"
      >
        −
      </button>
      <button
        type="button"
        class="h-10 min-w-0 flex-1 cursor-pointer truncate text-left text-highlighted tabular-nums lg:h-11"
        :aria-label="`${column.name}: ${text || 'Добавить'} — ${rec.text}`"
        @click="edit"
      >
        {{ text }}
      </button>
      <button
        type="button"
        class="hidden size-6 shrink-0 cursor-pointer items-center justify-center rounded-item bg-btn text-xs text-highlighted hover:bg-btn-pressed group-hover/cell:flex group-focus-within/cell:flex"
        :aria-label="`Увеличить «${column.name}»: ${rec.text}`"
        @click.stop="stepNumber(1)"
      >
        +
      </button>
    </div>
    <button
      v-else
      type="button"
      class="h-10 w-full min-w-0 truncate text-left text-highlighted disabled:cursor-default lg:h-11"
      :disabled="readonly"
      :aria-label="`${column.name}: ${text || 'Добавить'} — ${rec.text}`"
      @click="edit"
    >
      {{ text }}
    </button>
    <StockEditor
      v-if="stockConfig"
      v-model:open="stockOpen"
      :page="page"
      :rec="rec"
      :stock="stockConfig"
    />
  </div>
</template>
