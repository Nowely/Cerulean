<script setup lang="ts">
import { computed, onBeforeUnmount, ref, useTemplateRef, watch } from 'vue'
import { useInlineCapture, type CapturePreview } from '~/composables/useInlineCapture'
import { useBackLayer } from '~/composables/useBackLayer'
import { useScreen } from '~/composables/useScreen'
import { optionColor } from '~/domain/props'
import { stockSection } from '~/domain/stock'
import type { Id, Page, PropOption, Rec, StockConfig, ViewDef } from '~/domain/types'
import type { Group } from '~/domain/views'
import { useDataStore } from '~/stores/data'
import CaptureChips from '../common/CaptureChips.vue'
import OptionPill from '../common/OptionPill.vue'
import AdaptiveOverlay from '../overlay/AdaptiveOverlay.vue'
import StockFields from '../record/StockFields.vue'
import { newStockDraft, newStockSeed } from '../record/stock-editor'

const props = defineProps<{
  page: Page
  view: ViewDef
  group?: Group
  options?: PropOption[]
  preview?: CapturePreview
}>()
type Seed = Pick<Rec, 'values' | 'stockUnits'>
const emit = defineEmits<{
  add: [text: string, skippedProps: ReadonlySet<Id>, seed: Seed]
  editing: [open: boolean]
}>()

const data = useDataStore()
const { isDesktop } = useScreen()
const open = ref(false)
const text = ref('')
const input = useTemplateRef<HTMLInputElement>('input')
const { chips, skippedProps, drop } = useInlineCapture(() => props.preview, text, input)
const draft = ref(newStockDraft())
const error = ref('')
const optionId = ref<Id>()
const groupProp = computed(() => props.page.props.find(p => p.type === 'select' && p.id === props.view.groupBy))
const option = computed(() => groupProp.value?.options?.find(o => o.id === optionId.value))
const label = computed(() => props.group?.stock ? 'Добавить запас' : props.group ? `Добавить в «${props.group.label}»` : 'Добавить в группу')
const title = computed(() => props.group?.stock ? 'Новый запас' : option.value ? `Добавить в «${option.value.name}»` : label.value)
const session = ref<{ pageId: Id, viewId: Id, groupBy: ViewDef['groupBy'], stock?: StockConfig }>()

useBackLayer(
  () => !isDesktop.value && open.value && !props.group && Boolean(optionId.value),
  () => {
    optionId.value = undefined
    error.value = ''
  },
  2
)

watch(open, (on) => {
  emit('editing', on)
  if (!on) return
  const { page, view, group } = props
  const stock = group?.stock && view.stock ? { ...view.stock } : undefined
  session.value = { pageId: page.id, viewId: view.id, groupBy: view.groupBy, stock }
  optionId.value = group?.stock ? undefined : group?.key
  draft.value = newStockDraft()
  text.value = ''
  error.value = ''
}, { flush: 'sync' })
onBeforeUnmount(() => {
  if (open.value) emit('editing', false)
})
watch(input, el => el?.focus(), { flush: 'post' })
watch(draft, () => {
  error.value = ''
}, { deep: true })

// Undefined means the original target disappeared, null indicates invalid stock input.
function resolveSeed(): Seed | null | undefined {
  const target = session.value
  if (!target) return
  const page = data.pages[target.pageId]
  const view = page?.views.find(v => v.id === target.viewId)
  if (!page || page.deletedAt || page.id !== props.page.id || !view || view.id !== props.view.id
    || view.layout !== 'list' || (view.from && view.from !== 'self')) return

  if (target.stock) {
    const current = stockSection(page, view)
    if (!current || current.amountProp !== target.stock.amountProp || current.normProp !== target.stock.normProp) return
    return newStockSeed(current, draft.value)
  }
  const prop = page.props.find(p => p.type === 'select' && p.id === target.groupBy)
  if (!prop || view.groupBy !== prop.id || !optionId.value || !prop.options?.some(o => o.id === optionId.value)) return
  return { values: { [prop.id]: optionId.value } }
}

function save() {
  const name = text.value.replace(/\s+/g, ' ').trim()
  if (!open.value || !name) return
  const seed = resolveSeed()
  if (!seed) {
    error.value = seed === undefined
      ? 'Раздел больше недоступен.'
      : 'Укажите остаток. Введите числа от нуля или оставьте норму пустой.'
    return
  }
  open.value = false
  emit('add', name, skippedProps.value, seed)
}
</script>

<template>
  <AdaptiveOverlay
    v-model:open="open"
    :title="title"
    :back="!group && optionId ? () => { optionId = undefined; error = '' } : undefined"
    stacked
  >
    <template #trigger>
      <button
        type="button"
        :aria-label="label"
        class="flex shrink-0 cursor-pointer items-center justify-center rounded-item text-toned hover:bg-hover hover:text-highlighted active:bg-pressed"
        :class="group ? 'hit-44 relative size-11 lg:ml-1 lg:size-9' : 'mx-1.5 min-h-11 gap-2 px-2.5 text-sm lg:mx-0'"
      >
        <UIcon
          name="i-lucide-plus"
          :class="group ? 'size-4' : 'size-4.5'"
        />
        <span v-if="!group">{{ label }}</span>
      </button>
    </template>
    <div v-if="!group && !optionId">
      <button
        v-for="item in options"
        :key="item.id"
        type="button"
        class="flex min-h-11 w-full cursor-pointer items-center rounded-item px-2 hover:bg-hover active:bg-pressed"
        @click="optionId = item.id"
      >
        <OptionPill
          :name="item.name"
          :color="optionColor(groupProp?.options ?? [], item)"
        />
      </button>
    </div>
    <form
      v-else
      data-section-form
      class="flex flex-col gap-3.5 px-2 pt-1 pb-3"
      @submit.prevent="save"
    >
      <input
        ref="input"
        v-model="text"
        type="text"
        aria-label="Название"
        placeholder="Название"
        autocomplete="off"
        autocapitalize="sentences"
        class="h-10 rounded-item bg-default px-3 text-input text-highlighted ring ring-inset ring-line outline-none placeholder:text-dimmed focus-visible:ring-accent"
      >
      <CaptureChips
        :chips="chips"
        @drop="drop"
      />
      <StockFields
        v-if="session?.stock"
        v-model="draft"
        :page="page"
        :stock="session.stock"
      />
      <p
        v-if="error"
        role="alert"
        class="text-sm text-warn-ink"
      >
        {{ error }}
      </p>
      <div class="flex justify-end gap-2">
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
          :disabled="!text.trim()"
        >
          Добавить
        </UButton>
      </div>
    </form>
  </AdaptiveOverlay>
</template>
