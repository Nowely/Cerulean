<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, useTemplateRef, watch } from 'vue'
import type { Page, Rec } from '~/domain/types'
import type { ListedProp } from '~/domain/props'
import { useDataStore } from '~/stores/data'
import { useToday } from '~/composables/useNow'
import { formatRecordProp, formatValue, hasValue, isCounter, isSystemPropType, optionOf, readNumberInput, safeHref, shortUrl, stepCounterValue } from '~/domain/props'
import { stockUnit } from '~/domain/stock'
import AdaptiveOverlay from '../../overlay/AdaptiveOverlay.vue'
import OptionPill from '../../common/OptionPill.vue'
import CheckBox from '../../common/CheckBox.vue'
import InlineStepper from '../../common/InlineStepper.vue'
import OptionPicker from '../../record/OptionPicker.vue'
import PropValue from '../../record/PropValue.vue'
import StockEditor from '../../record/StockEditor.vue'

const props = defineProps<{ page: Page, rec: Rec, column: ListedProp, readonly?: boolean }>()
const emit = defineEmits<{ 'open-change': [open: boolean] }>()
const data = useDataStore()
const today = useToday()
const choosing = ref(false)
const editing = ref(false)
const stockOpen = ref(false)
const stockMounted = ref(false)
const propOverlayOpen = ref(false)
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
  const unit = stockUnit(props.rec, props.page, stock.value.amountProp)
  if (typeof amount !== 'number' || typeof norm !== 'number') {
    if (!prop.value) return ''
    return formatValue(stockConfig.value ? { ...prop.value, unit } : prop.value, amount, 0)
  }
  return `${String(amount).replace('.', ',')}/${String(norm).replace('.', ',')}${unit ? ` ${unit}` : ''}`
})
const text = computed(() => {
  if (!prop.value) return ''
  const ts = prop.value.type === 'date' || system.value ? today.value : 0
  return formatRecordProp(prop.value, props.rec, ts)
})
const sessionOpen = computed(() => choosing.value || editing.value || stockOpen.value || propOverlayOpen.value)
watch(sessionOpen, on => emit('open-change', on))
watch(stockOpen, (on) => {
  if (on) stockMounted.value = true
})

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
function stepCounter(delta: -1 | 1) {
  if (props.readonly || !prop.value || !isCounter(props.page, prop.value)) return
  const next = stepCounterValue(props.page, prop.value, value.value, delta)
  if (next === null) return void edit()
  setValue(next)
}
function save() {
  if (!editing.value || !prop.value) return
  const next = prop.value.type === 'number' ? readNumberInput(draft.value) : draft.value.trim() || null
  if (next !== undefined) setValue(next)
  editing.value = false
}
function onInputKey(e: KeyboardEvent) {
  if (e.isComposing) return
  if (e.key === 'Enter') {
    e.preventDefault()
    save()
  } else if (e.key === 'Escape') {
    editing.value = false
  }
}
function flushHidden() {
  if (document.visibilityState === 'hidden') save()
}

watch(editing, (on, _prev, onCleanup) => {
  if (!on) return
  document.addEventListener('visibilitychange', flushHidden)
  window.addEventListener('pagehide', save)
  onCleanup(() => {
    document.removeEventListener('visibilitychange', flushHidden)
    window.removeEventListener('pagehide', save)
  })
})
watch(() => props.readonly, (ro) => {
  if (!ro) return
  if (editing.value) save()
  choosing.value = false
  stockOpen.value = false
})
onBeforeUnmount(() => {
  const wasOpen = sessionOpen.value
  if (editing.value) save()
  if (wasOpen) emit('open-change', false)
})
</script>

<template>
  <div
    class="group/cell flex h-[43px] min-w-0 items-center overflow-x-clip px-2.5 lg:h-[39px] lg:px-3"
    :class="{ 'whitespace-nowrap': column.key === 'due' || prop?.type === 'date' || system }"
  >
    <PropValue
      v-if="column.key === 'due' || prop?.type === 'date'"
      :rec="rec"
      :prop="prop"
      :due="column.key === 'due'"
      :readonly="readonly"
      cell
      @open-change="v => propOverlayOpen = v"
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
      class="group/chk flex h-full w-full cursor-pointer items-center disabled:cursor-default"
      @click="toggleCheckbox"
    >
      <CheckBox
        :checked="checked"
        static
      />
    </button>
    <button
      v-else-if="stock && stockConfig && !readonly"
      type="button"
      class="h-full w-full min-w-0 cursor-pointer truncate text-left text-toned transition-colors hover:text-highlighted"
      :aria-label="`${column.name}: ${stockText || 'Добавить'} — ${rec.text}`"
      @click="stockOpen = true"
    >
      {{ stockText }}
    </button>
    <span
      v-else-if="stock"
      class="truncate text-toned"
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
          class="flex h-full w-full min-w-0 cursor-pointer items-center text-left"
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
      v-else-if="editing && !readonly"
      ref="input"
      v-model="draft"
      :type="prop?.type === 'url' ? 'url' : 'text'"
      class="h-8.5 min-w-0 w-full rounded-item bg-default px-1.5 text-input text-highlighted ring ring-accent outline-none placeholder:text-dimmed lg:h-8"
      :aria-label="`${column.name} — ${rec.text}`"
      :inputmode="prop?.type === 'number' ? 'decimal' : prop?.type === 'url' ? 'url' : undefined"
      :placeholder="prop?.type === 'url' ? 'https://…' : undefined"
      @keydown="onInputKey"
      @blur="save"
    >
    <div
      v-else-if="prop?.type === 'url' && typeof value === 'string' && value.trim()"
      class="flex h-full w-full min-w-0 items-center gap-1"
    >
      <a
        v-if="href"
        :href="href"
        target="_blank"
        rel="noopener noreferrer"
        class="flex h-full min-w-0 flex-1 items-center truncate text-accent-ink underline decoration-accent/40 underline-offset-2 hover:text-accent"
        :aria-label="`${column.name}: ${shortUrl(value)} — ${rec.text}`"
      >{{ shortUrl(value) }}</a>
      <button
        v-else
        type="button"
        class="h-full min-w-0 flex-1 cursor-pointer truncate text-left text-highlighted"
        :disabled="readonly"
        @click="edit"
      >
        {{ value }}
      </button>
      <button
        v-if="!readonly"
        type="button"
        class="hit-y-44 relative flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-item text-dimmed transition-opacity hover:bg-hover hover:text-highlighted lg:size-6.5 lg:opacity-0 lg:group-hover/cell:opacity-100 lg:focus-visible:opacity-100"
        :aria-label="`Изменить «${column.name}»: ${rec.text}`"
        @click.stop="edit"
      >
        <UIcon
          name="i-lucide-pencil"
          class="size-3.5"
        />
      </button>
    </div>
    <InlineStepper
      v-else-if="prop && !readonly && isCounter(page, prop)"
      variant="cell"
      :value="text"
      :empty="!text"
      :minus-label="`Уменьшить «${column.name}»: ${rec.text}`"
      :edit-label="`${column.name}: ${text || 'Добавить'} — ${rec.text}`"
      :plus-label="`Увеличить «${column.name}»: ${rec.text}`"
      @step="stepCounter"
      @edit="edit"
    />
    <button
      v-else
      type="button"
      class="h-full w-full min-w-0 truncate text-left text-highlighted disabled:cursor-default"
      :disabled="readonly"
      :aria-label="`${column.name}: ${text || 'Добавить'} — ${rec.text}`"
      @click="edit"
    >
      {{ text }}
    </button>
    <StockEditor
      v-if="stockConfig && !readonly && stockMounted"
      v-model:open="stockOpen"
      :page="page"
      :rec="rec"
      :stock="stockConfig"
    />
  </div>
</template>
