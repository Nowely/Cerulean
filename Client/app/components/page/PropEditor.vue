<script setup lang="ts">
// «Свойство»: 1-tap type catalog when creating (quick-creating system & checkbox fields immediately),
// clean type switcher, record-card visibility («Всегда / Если заполнено / Скрывать»), unit, and inline options.
import { computed, nextTick, onBeforeUnmount, reactive, ref, useTemplateRef, watch } from 'vue'
import type { Id, Page, PageColor, PropDef, PropDisplay, PropOption, PropType, ViewDef } from '~/domain/types'
import { useDataStore } from '~/stores/data'
import { useNotify } from '~/composables/useNotify'
import { useRecordActions } from '~/composables/useRecordActions'
import { LIFTED, useDragSort } from '~/composables/useDragSort'
import { canCount, canCreate, DISPLAY_MODES, dueDisplayOf, isListCounter, isStockProperty, isSystemPropType, nextColor, optionColor, propDisplayOf, RECORD_DISPLAY_LABEL, TYPE_CATALOG, TYPE_ICONS, uniquePropName, type PropTypeMeta } from '~/domain/props'
import { ofProp, plural, RECORD_FORMS } from '~/domain/text'
import { uid } from '~/domain/ids'
import ColorSwatches from '../common/ColorSwatches.vue'
import SegmentedControl from '../common/SegmentedControl.vue'
import PropTypePicker from './PropTypePicker.vue'

const props = defineProps<{ page: Page, propId: Id | null, type?: PropType, view?: ViewDef }>()
const emit = defineEmits<{ back: [], created: [prop: PropDef] }>()
/** «Удалить «Отдел»?» takes the sheet's place; the header hides «Готово» meanwhile */
const confirming = defineModel<boolean>('confirming', { default: false })
const pickingType = defineModel<boolean>('pickingType', { default: false })
const data = useDataStore()
const notify = useNotify()
const { undoNotice, applyPropertyChange } = useRecordActions()

const isNew = computed(() => !props.propId)
const isDue = computed(() => props.propId === 'due')
const saved = computed(() => props.propId ? props.page.props.find(p => p.id === props.propId) : undefined)
// A local deletion and a peer deletion both leave the existing property's editor.
watch(saved, (prop) => {
  if (prop || isNew.value) return
  confirming.value = false
  pickingType.value = false
  emit('back')
})
const stockProperty = computed(() => !!props.propId && isStockProperty(props.page, props.propId))
const stockExplanation = 'Свойство используется для запасов: его нельзя удалить или изменить его тип. Название и значения можно менять.'

// When creating without a preset type, lead with the Notion-style 1-tap type catalog
if (isNew.value && !props.type) pickingType.value = true
const draft = reactive<{ name: string, type: PropType, options: PropOption[], unit: string, counter?: boolean, display?: PropDisplay }>({
  name: props.type ? uniquePropName(props.page, TYPE_CATALOG.find(t => t.type === props.type)?.defaultName ?? 'Свойство') : '',
  type: props.type ?? 'text',
  options: [],
  unit: '',
  display: undefined
})
const autoDraftName = ref(draft.name)
const busy = ref(false)
const nameInput = useTemplateRef<HTMLInputElement>('nameInput')

const kind = computed<PropType>(() => saved.value?.type ?? draft.type)
const kindMeta = computed(() => TYPE_CATALOG.find(t => t.type === kind.value))
const isSystem = computed(() => isSystemPropType(kind.value))
const displayMode = computed(() => isDue.value ? dueDisplayOf(props.page) : propDisplayOf(saved.value ?? draft))
const hasFormat = computed(() => saved.value ? canCount(props.page, saved.value) : kind.value === 'number')
const format = computed({
  get: () => (saved.value ?? draft).counter === false ? 'value' : 'counter',
  set(mode: string) {
    const counter = mode === 'counter'
    if (saved.value) data.updateProp(props.page.id, saved.value.id, { counter })
    else draft.counter = counter
  }
})
// Only the view settings entry point supplies a view. Record-card visibility stays page-wide.
const listCounter = computed(() => {
  const { page, view } = props
  const p = saved.value
  if (!p || view?.layout !== 'list' || (view.from && view.from !== 'self') || view.stock?.mode === 'stock' || view.filter.some(r => r.field === 'done' && r.value === true)) return
  return isListCounter(page, p) ? p.id : undefined
})
const listDisplay = computed<PropDisplay>({
  get() {
    const id = listCounter.value
    if (!id || !props.view?.shown.includes(id)) return 'never'
    return props.view.emptyCounters?.includes(id) ? 'always' : 'nonEmpty'
  },
  set(mode) {
    const id = listCounter.value
    const { view } = props
    if (!id || !view || mode === listDisplay.value) return
    const shown = mode === 'never' ? view.shown.filter(k => k !== id) : [...view.shown]
    if (mode !== 'never' && !shown.includes(id)) shown.push(id)
    const nextEmpty = (view.emptyCounters ?? []).filter(k => k !== id)
    if (mode === 'always') nextEmpty.push(id)
    data.updateView(props.page.id, view.id, { shown, emptyCounters: nextEmpty.length ? nextEmpty : undefined })
  }
})
const options = computed(() => kind.value === 'select' ? (saved.value ? saved.value.options ?? [] : draft.options) : [])
const ready = computed(() => canCreate(draft))

// Keep raw input (including trailing spaces) until blur. Only a pending edit may write it back.
const name = ref<string>()
const unit = ref<string>()
const optionNames = reactive<Record<Id, string>>({})

const usedSystemTypes = computed<PropType[]>(() =>
  props.page.props.filter(p => p.id !== props.propId && isSystemPropType(p.type)).map(p => p.type)
)

async function pickCatalogType(meta: PropTypeMeta) {
  if (busy.value || usedSystemTypes.value.includes(meta.type)) return
  if (isNew.value) {
    const customName = draft.name.trim() && draft.name.trim() !== autoDraftName.value.trim() ? draft.name.trim() : ''
    // 1-tap instant creation for system properties (Created time, Last edited time) and Checkbox
    if (meta.quickCreate) {
      const prop = data.addProp(props.page.id, {
        name: customName || uniquePropName(props.page, meta.defaultName),
        type: meta.type
      })
      if (prop) emit('created', prop)
      return
    }
    draft.type = meta.type
    if (!customName) {
      const next = uniquePropName(props.page, meta.defaultName)
      draft.name = next
      autoDraftName.value = next
    }
    pickingType.value = false
    await nextTick()
    nameInput.value?.focus()
    if (!customName) nameInput.value?.select()
    return
  }
  pickingType.value = false
  await retype(meta.type)
}

let nameTimer: ReturnType<typeof setTimeout> | undefined
let unitTimer: ReturnType<typeof setTimeout> | undefined
let pendingOption: { id: Id, timer: ReturnType<typeof setTimeout> } | undefined

function flushName() {
  if (nameTimer === undefined) return
  clearTimeout(nameTimer)
  nameTimer = undefined
  const text = name.value?.trim()
  if (saved.value && text && text !== saved.value.name) data.updateProp(props.page.id, saved.value.id, { name: text })
}

function finishName() {
  flushName()
  name.value = undefined
}

function onName(v: string) {
  if (isNew.value) {
    draft.name = v
    return
  }
  name.value = v
  clearTimeout(nameTimer)
  nameTimer = setTimeout(flushName, 180)
}

function flushUnit() {
  if (unitTimer === undefined) return
  clearTimeout(unitTimer)
  unitTimer = undefined
  const clean = unit.value?.trim() || undefined
  if (saved.value && clean !== (saved.value.unit || undefined)) data.updateProp(props.page.id, saved.value.id, { unit: clean })
}

function finishUnit() {
  flushUnit()
  unit.value = undefined
}

function onUnit(v: string) {
  if (isNew.value) {
    draft.unit = v
    return
  }
  unit.value = v
  clearTimeout(unitTimer)
  unitTimer = setTimeout(flushUnit, 180)
}

function setDisplay(mode: PropDisplay) {
  if (isNew.value) draft.display = mode
  else data.setPropDisplay(props.page.id, props.propId!, mode)
}

function setOptions(next: PropOption[]) {
  if (isNew.value) draft.options = next
  else data.updateProp(props.page.id, props.propId!, { options: next })
}

function flushOptions() {
  if (!pendingOption) return
  const { id, timer } = pendingOption
  clearTimeout(timer)
  pendingOption = undefined
  const text = optionNames[id]?.trim()
  const option = options.value.find(o => o.id === id)
  if (!option || !text || text === option.name) return
  setOptions(options.value.map(o => o.id === id ? { ...o, name: text } : o))
}

function finishOption(id: Id) {
  flushOptions()
  delete optionNames[id]
}

function onOptionName(o: PropOption, v: string) {
  if (isNew.value) {
    setOptions(options.value.map(x => x.id === o.id ? { ...x, name: v } : x))
    return
  }
  if (pendingOption && pendingOption.id !== o.id) flushOptions()
  optionNames[o.id] = v
  clearTimeout(pendingOption?.timer)
  pendingOption = { id: o.id, timer: setTimeout(flushOptions, 180) }
}

async function addOption() {
  flushOptions()
  const o: PropOption = { id: uid('o'), name: '', color: nextColor(options.value) }
  setOptions([...options.value, o])
  await nextTick()
  document.getElementById(`opt-${o.id}`)?.focus()
}

const colorFor = ref<Id | null>(null)
const dot = (o: PropOption) => optionColor(options.value, o)
function editOption(o: PropOption) {
  colorFor.value = o.id
  const field = document.getElementById(`opt-${o.id}`)
  if (field !== document.activeElement) field?.focus()
}
function setColor(o: PropOption, color: PageColor) {
  flushOptions()
  setOptions(options.value.map(x => x.id === o.id ? { ...x, color } : x))
  colorFor.value = null
}

async function removeOption(o: PropOption) {
  if (busy.value) return
  flushOptions()
  colorFor.value = null
  if (isNew.value || !o.name.trim()) {
    setOptions(options.value.filter(x => x.id !== o.id))
    return
  }
  const prop = saved.value
  if (!prop) return
  busy.value = true
  try {
    const done = await applyPropertyChange(data.removeOption(props.page.id, prop.id, o.id))
    if (!done) return
    const what = done.count ? `, ${done.count} ${plural(done.count, RECORD_FORMS)} без ${ofProp(prop.name)}` : ''
    undoNotice(`Вариант «${o.name.trim()}» удалён${what}`, done.undo)
  } finally {
    busy.value = false
  }
}

const drag = useDragSort({
  onDrop: (id, _group, index) => {
    flushOptions()
    const moved = options.value.find(o => o.id === id)
    if (!moved) return
    const list = options.value.filter(o => o.id !== id)
    list.splice(index, 0, moved)
    setOptions(list)
  }
})

async function retype(t: PropType) {
  if (busy.value) return
  flushName()
  flushOptions()
  colorFor.value = null
  if (isNew.value) {
    draft.type = t
    return
  }
  const page = data.pages[props.page.id]
  const prop = page?.props.find(p => p.id === props.propId)
  if (!page || !prop || prop.type === t) return
  if (isStockProperty(page, prop.id)) {
    notify(stockExplanation)
    return
  }
  busy.value = true
  try {
    const done = await applyPropertyChange(data.retypeProp(page.id, prop.id, t))
    if (done) {
      const n = done.dropped
      const dropped = n ? `${n} ${plural(n, ['значение не подошло и удалено', 'значения не подошли и удалены', 'значений не подошли и удалены'])}` : ''
      const filter = done.filtersRemoved ? 'фильтр свойства снят' : ''
      const details = [dropped, filter].filter(Boolean).join('; ')
      undoNotice(details ? `Тип изменён: ${details}` : 'Тип изменён', done.undo)
    }
  } finally {
    busy.value = false
  }
}

const usage = ref(0)
async function removeProp() {
  if (busy.value) return
  flushName()
  flushUnit()
  flushOptions()
  const page = data.pages[props.page.id]
  const prop = page?.props.find(p => p.id === props.propId)
  if (!page || !prop) return
  if (isStockProperty(page, prop.id) || (prop.normProp && isStockProperty(page, prop.normProp))) {
    confirming.value = false
    notify(stockExplanation)
    return
  }
  const n = data.propUsage(props.page.id, [prop.id, ...(prop.normProp ? [prop.normProp] : [])])
  if (confirming.value ? n !== usage.value : n > 0) {
    usage.value = n
    confirming.value = true
    return
  }
  busy.value = true
  try {
    const done = await applyPropertyChange(data.removeProp(page.id, prop.id))
    confirming.value = false
    if (!done) return
    undoNotice(`Свойство «${prop.name}» удалено`, done.undo)
  } finally {
    busy.value = false
  }
}

function create() {
  if (!ready.value) return
  const prop = data.addProp(props.page.id, {
    name: draft.name.trim(),
    type: draft.type,
    ...(draft.display ? { display: draft.display } : {}),
    ...(draft.type === 'number' && draft.counter !== undefined ? { counter: draft.counter } : {}),
    ...(draft.type === 'number' && draft.unit.trim() ? { unit: draft.unit.trim() } : {}),
    ...(draft.type === 'select' ? { options: draft.options.filter(o => o.name.trim()).map(o => ({ ...o, name: o.name.trim() })) } : {})
  })
  if (prop) emit('created', prop)
}

function tidy() {
  finishName()
  finishUnit()
  flushOptions()
  for (const k of Object.keys(optionNames)) delete optionNames[k]
  const prop = saved.value
  if (prop?.options?.some(o => !o.name.trim())) data.updateProp(props.page.id, prop.id, { options: prop.options.filter(o => o.name.trim()) })
}
onBeforeUnmount(tidy)
defineExpose({ tidy })
</script>

<template>
  <!-- The question before deleting a property with values -->
  <div
    v-if="confirming && saved"
    class="flex flex-col gap-2 px-3 pt-2 pb-1"
    role="alertdialog"
    :aria-label="`Удалить «${saved.name}»?`"
  >
    <h3 class="text-sheet text-highlighted">
      Удалить «{{ saved.name }}»?
    </h3>
    <p class="pb-3 text-body text-toned">
      Значения пропадут у {{ usage }} {{ plural(usage, ['записи', 'записей', 'записей']) }}.
    </p>
    <UButton
      color="error"
      variant="solid"
      size="xl"
      class="w-full lg:h-9 lg:text-sm"
      :disabled="busy"
      @click="removeProp"
    >
      Удалить
    </UButton>
    <UButton
      size="xl"
      class="w-full lg:h-9 lg:text-sm"
      :disabled="busy"
      @click="confirming = false"
    >
      Отмена
    </UButton>
  </div>

  <!-- 1-tap Notion property type catalog (AdaptiveOverlay provides native ‹ Назад) -->
  <PropTypePicker
    v-else-if="pickingType"
    :current="isNew ? undefined : kind"
    :disabled-types="usedSystemTypes"
    @pick="pickCatalogType"
  />

  <div
    v-else
    class="flex flex-col px-2.5 pb-1.5"
  >
    <p
      v-if="isDue"
      class="px-1 pt-1 text-sm text-toned"
    >
      По сроку запись попадает в «Сегодня» и календарь. Настройка действует для всех записей страницы.
    </p>
    <template v-else>
      <label
        for="prop-name"
        class="block px-1 pt-1 pb-1 text-cap text-toned"
      >Название</label>
      <input
        id="prop-name"
        ref="nameInput"
        :value="name ?? saved?.name ?? draft.name"
        type="text"
        placeholder="Например, Магазин"
        autocomplete="off"
        class="h-11 w-full rounded-item bg-default px-3 text-input text-highlighted ring-1 ring-inset ring-line outline-none placeholder:text-dimmed focus:ring-accent lg:h-9 lg:text-sm"
        @input="e => onName((e.target as HTMLInputElement).value)"
        @blur="finishName"
        @keydown.enter.prevent="isNew ? create() : flushName()"
      >

      <p class="px-1 pt-3 pb-1 text-cap text-toned">
        Тип
      </p>
      <button
        type="button"
        class="flex min-h-11 w-full items-center gap-2.5 rounded-item bg-card px-3 text-left ring-1 ring-inset ring-line transition-colors lg:min-h-9"
        :class="stockProperty || busy ? 'cursor-default opacity-75' : 'cursor-pointer hover:bg-hover active:bg-pressed'"
        :disabled="stockProperty || busy"
        :aria-label="`Тип свойства: ${kindMeta?.label ?? kind}. Изменить`"
        @click="pickingType = true"
      >
        <UIcon
          :name="kindMeta?.icon ?? TYPE_ICONS[kind]"
          class="size-4 shrink-0 text-toned"
        />
        <span class="min-w-0 flex-1 truncate text-sm text-highlighted">{{ kindMeta?.label ?? kind }}</span>
        <UIcon
          v-if="!stockProperty"
          name="i-lucide-chevron-right"
          class="size-4 shrink-0 text-dimmed"
        />
      </button>
      <p
        v-if="stockProperty"
        class="px-1 pt-1.5 text-xs text-toned"
      >
        {{ stockExplanation }}
      </p>
      <p
        v-else-if="isSystem"
        class="px-1 pt-1.5 text-xs text-toned"
      >
        Системное свойство заполняется автоматически и доступно в карточке, списке, таблице и сортировке.
      </p>
    </template>

    <template v-if="hasFormat">
      <p class="px-1 pt-3 pb-1 text-cap text-toned">
        Формат
      </p>
      <SegmentedControl
        v-model="format"
        label="Формат"
        :options="[{ value: 'value', label: 'Значение' }, { value: 'counter', label: 'Счётчик' }]"
      />
    </template>

    <template v-if="kind === 'number' || hasFormat">
      <label
        for="prop-unit"
        class="block px-1 pt-3 pb-1 text-cap text-toned"
      >Единица измерения</label>
      <UInput
        id="prop-unit"
        :model-value="unit ?? saved?.unit ?? draft.unit"
        placeholder="Без единицы"
        autocomplete="off"
        class="w-full"
        @update:model-value="v => onUnit(String(v))"
        @blur="finishUnit"
      />
    </template>

    <template v-if="kind === 'select'">
      <p class="px-1 pt-3.5 pb-0.5 text-cap text-toned">
        Варианты
      </p>
      <ul
        v-bind="drag.group('options')"
        aria-label="Варианты"
      >
        <li
          v-for="o in options"
          :key="o.id"
          v-bind="drag.item(o.id)"
          class="rounded-chip"
          :class="LIFTED"
        >
          <div class="flex min-h-11 items-center border-b border-line lg:min-h-9.5">
            <span
              class="flex min-w-0 flex-1 cursor-text items-center self-stretch pl-0.5"
              @click="editOption(o)"
            >
              <span
                class="inline-grid h-(--text-opt--line-height) max-w-full min-w-0 rounded-opt text-opt"
                :style="{ background: `var(--b-${dot(o)})`, color: `var(--c-${dot(o)}-ink)` }"
              >
                <span
                  class="invisible col-start-1 row-start-1 overflow-hidden px-2 whitespace-pre"
                  aria-hidden="true"
                >{{ `${(optionNames[o.id] ?? o.name) || 'Новый вариант'} ` }}</span>
                <input
                  :id="`opt-${o.id}`"
                  :value="optionNames[o.id] ?? o.name"
                  class="col-start-1 row-start-1 w-0 min-w-full rounded-opt bg-transparent px-2 caret-current outline-none placeholder:text-dimmed"
                  placeholder="Новый вариант"
                  autocomplete="off"
                  aria-label="Название варианта"
                  :aria-expanded="colorFor === o.id"
                  @input="e => onOptionName(o, (e.target as HTMLInputElement).value)"
                  @blur="finishOption(o.id)"
                  @keydown.enter.prevent="(e) => (e.target as HTMLInputElement).blur()"
                >
              </span>
            </span>
            <button
              type="button"
              class="-mr-2 flex size-11 shrink-0 cursor-pointer items-center justify-center rounded-chip text-dimmed hover:bg-hover active:bg-pressed disabled:opacity-40 lg:size-10"
              :disabled="busy"
              :aria-label="`Удалить вариант «${o.name || 'Новый вариант'}»`"
              @click="removeOption(o)"
            >
              <UIcon
                name="i-lucide-x"
                class="size-4"
              />
            </button>
          </div>
          <div
            v-if="colorFor === o.id"
            class="border-b border-line pt-0.5 pb-2"
          >
            <ColorSwatches
              :model-value="dot(o)"
              :label="`Цвет варианта «${o.name || 'Новый вариант'}»`"
              class="-mx-1.5"
              @update:model-value="c => c && setColor(o, c)"
            />
          </div>
          <button
            type="button"
            class="sr-only"
            tabindex="-1"
            @click="drag.move(o.id, -1)"
          >
            Выше: {{ o.name || 'Новый вариант' }}
          </button>
          <button
            type="button"
            class="sr-only"
            tabindex="-1"
            @click="drag.move(o.id, 1)"
          >
            Ниже: {{ o.name || 'Новый вариант' }}
          </button>
        </li>
      </ul>
      <button
        type="button"
        class="flex min-h-11 w-full cursor-pointer items-center gap-2.5 rounded-item px-1 text-left text-sm text-toned hover:bg-hover active:bg-pressed lg:min-h-9.5"
        @click="addOption"
      >
        <UIcon
          name="i-lucide-plus"
          class="size-4 shrink-0"
        />Вариант
      </button>
      <p class="px-1 pt-0.5 text-xs text-dimmed">
        Новые варианты можно создавать и прямо при выборе значения.
      </p>
    </template>

    <template
      v-for="target in listCounter ? ['list', 'card'] : ['card']"
      :key="target"
    >
      <p class="px-1 pt-3.5 pb-1 text-cap text-toned">
        {{ target === 'list' ? 'В этом списке' : RECORD_DISPLAY_LABEL }}
      </p>
      <div
        class="grid grid-cols-3 gap-1 rounded-item bg-trk p-1"
        role="radiogroup"
        :aria-label="target === 'list' ? 'В этом списке' : RECORD_DISPLAY_LABEL"
      >
        <button
          v-for="m in DISPLAY_MODES"
          :key="m.value"
          type="button"
          role="radio"
          :aria-checked="(target === 'list' ? listDisplay : displayMode) === m.value"
          class="flex min-h-10 cursor-pointer items-center justify-center rounded-opt px-1.5 text-center text-xs font-medium text-toned transition-colors hover:text-highlighted aria-checked:bg-seg-on aria-checked:text-highlighted aria-checked:shadow-seg lg:min-h-8"
          @click="target === 'list' ? listDisplay = m.value : setDisplay(m.value)"
        >
          {{ target === 'list' && m.value === 'always' ? 'С плюсом' : m.label }}
        </button>
      </div>
      <p
        v-if="target === 'list'"
        class="px-1 pt-1.5 text-xs text-toned"
      >
        «+» виден, пока в строке нет заполненных счётчиков.
      </p>
    </template>

    <button
      v-if="saved && !stockProperty"
      type="button"
      class="mt-2.5 flex min-h-11 w-full cursor-pointer items-center gap-2.5 rounded-item px-1 text-left text-sm text-warn-ink hover:bg-hover active:bg-pressed disabled:opacity-40 lg:min-h-9.5"
      :disabled="busy"
      @click="removeProp"
    >
      <UIcon
        name="i-lucide-trash-2"
        class="size-4 shrink-0"
      />Удалить свойство
    </button>

    <div
      v-else-if="isNew"
      class="mt-4 flex justify-end gap-2"
    >
      <UButton
        size="lg"
        class="lg:h-9 lg:text-sm"
        @click="emit('back')"
      >
        Отмена
      </UButton>
      <UButton
        color="primary"
        variant="solid"
        size="lg"
        class="disabled:bg-btn disabled:text-toned disabled:opacity-100 lg:h-9 lg:text-sm"
        :disabled="!ready"
        @click="create"
      >
        Создать
      </UButton>
    </div>
  </div>
</template>
