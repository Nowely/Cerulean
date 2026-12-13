<script setup lang="ts">
// «Свойство»: 1-tap type catalog when creating (quick-creating system & checkbox fields immediately),
// clean type switcher, record-card visibility («Всегда / Если заполнено / Скрывать»), unit presets, and inline options.
import { computed, nextTick, onBeforeUnmount, reactive, ref, useTemplateRef } from 'vue'
import type { Id, Page, PageColor, PropDef, PropDisplay, PropOption, PropType } from '~/domain/types'
import { COLOR_NAMES, PAGE_COLORS } from '~/domain/types'
import { useDataStore } from '~/stores/data'
import { useNotify } from '~/composables/useNotify'
import { LIFTED, useDragSort } from '~/composables/useDragSort'
import { canCreate, isStockProperty, isSystemPropType, nextColor, optionColor, propDisplayOf, TYPE_CATALOG, TYPE_ICONS, uniquePropName, type PropTypeMeta } from '~/domain/props'
import { ofProp, plural, RECORD_FORMS } from '~/domain/text'
import { uid } from '~/domain/ids'
import PropTypePicker from './PropTypePicker.vue'

/** `footer`: the dialog's footer has «Удалить свойство» (desktop) */
const props = defineProps<{ page: Page, propId: Id | null, type?: PropType, footer?: boolean }>()
const emit = defineEmits<{ back: [], created: [prop: PropDef] }>()
/** «Удалить «Отдел»?» takes the sheet's place; the header hides «Готово» meanwhile */
const confirming = defineModel<boolean>('confirming', { default: false })
const data = useDataStore()
const notify = useNotify()

const UNDO_MS = 8000
const UNIT_PRESETS = ['шт', 'кг', 'г', 'л', 'уп', 'мин', '₽'] as const
const DISPLAY_MODES: { value: PropDisplay, label: string }[] = [
  { value: 'always', label: 'Всегда' },
  { value: 'nonEmpty', label: 'Если заполнено' },
  { value: 'never', label: 'Скрывать' }
]

const isNew = computed(() => !props.propId)
const saved = computed(() => props.propId ? props.page.props.find(p => p.id === props.propId) : undefined)
const stockProperty = computed(() => !!props.propId && isStockProperty(props.page, props.propId))
const stockExplanation = 'Свойство используется для запасов: его нельзя удалить или изменить его тип. Название и значения можно менять.'

// When creating without a preset type, lead with the Notion-style 1-tap type catalog
const pickingType = ref(isNew.value && !props.type)
const draft = reactive<{ name: string, type: PropType, options: PropOption[], unit: string, display?: PropDisplay }>({
  name: props.type ? uniquePropName(props.page, TYPE_CATALOG.find(t => t.type === props.type)?.defaultName ?? 'Свойство') : '',
  type: props.type ?? 'text',
  options: [],
  unit: '',
  display: undefined
})
const nameInput = useTemplateRef<HTMLInputElement>('nameInput')

const kind = computed<PropType>(() => saved.value?.type ?? draft.type)
const kindMeta = computed(() => TYPE_CATALOG.find(t => t.type === kind.value))
const isSystem = computed(() => isSystemPropType(kind.value))
const displayMode = computed<PropDisplay>(() => saved.value ? propDisplayOf(saved.value) : (draft.display ?? (isSystem.value || kind.value === 'checkbox' ? 'always' : 'nonEmpty')))
const options = computed(() => kind.value === 'select' ? (saved.value ? saved.value.options ?? [] : draft.options) : [])
const ready = computed(() => canCreate(draft))

const name = ref(saved.value?.name ?? draft.name)
const unit = ref(saved.value?.unit ?? '')
const optionNames = reactive<Record<Id, string>>({})

const usedSystemTypes = computed<PropType[]>(() =>
  props.page.props.filter(p => p.id !== props.propId && isSystemPropType(p.type)).map(p => p.type)
)

async function pickCatalogType(meta: PropTypeMeta) {
  if (usedSystemTypes.value.includes(meta.type)) return
  if (isNew.value) {
    // 1-tap instant creation for system properties (Created time, Last edited time) and Checkbox
    if (meta.quickCreate) {
      const prop = data.addProp(props.page.id, {
        name: uniquePropName(props.page, meta.defaultName),
        type: meta.type
      })
      if (prop) emit('created', prop)
      return
    }
    draft.type = meta.type
    draft.name = uniquePropName(props.page, meta.defaultName)
    name.value = draft.name
    pickingType.value = false
    await nextTick()
    nameInput.value?.focus()
    nameInput.value?.select()
    return
  }
  pickingType.value = false
  retype(meta.type)
}

let nameTimer: ReturnType<typeof setTimeout> | undefined
let optionTimer: ReturnType<typeof setTimeout> | undefined

function flushName() {
  clearTimeout(nameTimer)
  nameTimer = undefined
  if (!isNew.value && name.value.trim() && name.value.trim() !== saved.value?.name) {
    data.updateProp(props.page.id, props.propId!, { name: name.value.trim() })
  }
}

function onName(v: string) {
  name.value = v
  if (isNew.value) {
    draft.name = v
    return
  }
  clearTimeout(nameTimer)
  nameTimer = setTimeout(flushName, 180)
}

function onUnit(v: string) {
  unit.value = v
  const clean = v.trim() || undefined
  if (isNew.value) draft.unit = v
  else data.updateProp(props.page.id, props.propId!, { unit: clean })
}

function setDisplay(mode: PropDisplay) {
  if (isNew.value) draft.display = mode
  else data.updateProp(props.page.id, props.propId!, { display: mode })
}

function setOptions(next: PropOption[]) {
  if (isNew.value) draft.options = next
  else data.updateProp(props.page.id, props.propId!, { options: next })
}

function flushOptions() {
  clearTimeout(optionTimer)
  optionTimer = undefined
  if (isNew.value) return
  const prop = saved.value
  if (!prop?.options?.length) return
  let changed = false
  const next = prop.options.map((x) => {
    const pending = optionNames[x.id]
    if (pending === undefined || !pending.trim() || pending.trim() === x.name) return x
    changed = true
    return { ...x, name: pending.trim() }
  })
  if (changed) data.updateProp(props.page.id, prop.id, { options: next })
}

function onOptionName(o: PropOption, v: string) {
  optionNames[o.id] = v
  if (isNew.value) {
    setOptions(options.value.map(x => x.id === o.id ? { ...x, name: v } : x))
    return
  }
  clearTimeout(optionTimer)
  optionTimer = setTimeout(flushOptions, 180)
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

function removeOption(o: PropOption) {
  flushOptions()
  colorFor.value = null
  if (isNew.value || !o.name.trim()) {
    setOptions(options.value.filter(x => x.id !== o.id))
    return
  }
  const prop = saved.value!
  const done = data.removeOption(props.page.id, prop.id, o.id)
  if (!done) return
  const what = done.count ? `, ${done.count} ${plural(done.count, RECORD_FORMS)} без ${ofProp(prop.name)}` : ''
  notify(`Вариант «${o.name.trim()}» удалён${what}`, { label: 'Отменить', run: done.undo }, UNDO_MS)
}

const drag = useDragSort({
  onDrop: (id, _group, index) => {
    flushOptions()
    const list = options.value.filter(o => o.id !== id)
    list.splice(index, 0, options.value.find(o => o.id === id)!)
    setOptions(list)
  }
})

function retype(t: PropType) {
  flushName()
  flushOptions()
  colorFor.value = null
  if (isNew.value) {
    draft.type = t
    return
  }
  const page = data.pages[props.page.id]
  const prop = page?.props.find(p => p.id === props.propId)
  if (page && prop && prop.type !== t && isStockProperty(page, prop.id)) {
    notify(stockExplanation)
    return
  }
  const done = data.retypeProp(props.page.id, props.propId!, t)
  if (done && (done.dropped || done.filtersRemoved)) {
    const n = done.dropped
    const dropped = n ? `${n} ${plural(n, ['значение не подошло и удалено', 'значения не подошли и удалены', 'значений не подошли и удалены'])}` : ''
    const filter = done.filtersRemoved ? 'фильтр свойства снят' : ''
    notify(`Тип изменён: ${[dropped, filter].filter(Boolean).join('; ')}`, { label: 'Отменить', run: done.undo }, UNDO_MS)
  }
}

const usage = ref(0)
function removeProp() {
  flushName()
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
  if (n && !confirming.value) {
    usage.value = n
    confirming.value = true
    return
  }
  const done = data.removeProp(props.page.id, prop.id)
  confirming.value = false
  if (done) notify(`Свойство «${prop.name}» удалено`, { label: 'Отменить', run: done.undo }, UNDO_MS)
  emit('back')
}

function create() {
  if (!ready.value) return
  const prop = data.addProp(props.page.id, {
    name: draft.name.trim(),
    type: draft.type,
    ...(draft.display ? { display: draft.display } : {}),
    ...(draft.type === 'number' && draft.unit.trim() ? { unit: draft.unit.trim() } : {}),
    ...(draft.type === 'select' ? { options: draft.options.filter(o => o.name.trim()).map(o => ({ ...o, name: o.name.trim() })) } : {})
  })
  if (prop) emit('created', prop)
}

function tidy() {
  flushName()
  flushOptions()
  for (const k of Object.keys(optionNames)) delete optionNames[k]
  const prop = saved.value
  if (prop?.options?.some(o => !o.name.trim())) data.updateProp(props.page.id, prop.id, { options: prop.options.filter(o => o.name.trim()) })
  if (prop) name.value = prop.name
}
onBeforeUnmount(tidy)
defineExpose({ tidy, removeProp })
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
    <p class="pb-3 text-15 text-toned">
      Значения пропадут у {{ usage }} {{ plural(usage, ['записи', 'записей', 'записей']) }}.
    </p>
    <UButton
      color="error"
      variant="solid"
      size="xl"
      class="w-full lg:h-9 lg:text-sm"
      @click="removeProp"
    >
      Удалить
    </UButton>
    <UButton
      size="xl"
      class="w-full lg:h-9 lg:text-sm"
      @click="confirming = false"
    >
      Отмена
    </UButton>
  </div>

  <!-- 1-tap Notion property type catalog (for new properties or changing an existing type) -->
  <div
    v-else-if="pickingType"
    class="flex flex-col"
  >
    <button
      v-if="!isNew"
      type="button"
      class="mx-2 mb-1 inline-flex h-8 w-fit cursor-pointer items-center gap-1 rounded-item px-2 text-13 text-toned transition-colors hover:bg-hover hover:text-highlighted"
      @click="pickingType = false"
    >
      <UIcon
        name="i-lucide-chevron-left"
        class="size-4"
      />
      <span>Назад к свойству</span>
    </button>
    <PropTypePicker
      :current="isNew ? undefined : kind"
      :disabled-types="usedSystemTypes"
      @pick="pickCatalogType"
    />
  </div>

  <div
    v-else
    class="flex flex-col px-3 pb-1"
  >
    <label
      for="prop-name"
      class="block px-1 pt-2 pb-1.5 text-cap text-toned"
    >Название</label>
    <input
      id="prop-name"
      ref="nameInput"
      :value="name"
      type="text"
      placeholder="Например, Магазин"
      autocomplete="off"
      class="h-10.5 w-full rounded-item bg-default px-3 text-input text-highlighted ring-1 ring-inset ring-line outline-none placeholder:text-dimmed focus:ring-accent lg:h-9.5 lg:text-15"
      @input="e => onName((e.target as HTMLInputElement).value)"
      @blur="flushName"
      @keydown.enter.prevent="isNew ? create() : flushName()"
    >

    <p class="px-1 pt-3.5 pb-1.5 text-cap text-toned">
      Тип
    </p>
    <button
      type="button"
      class="flex min-h-10.5 w-full items-center gap-2.5 rounded-item bg-card px-3 text-left ring-1 ring-inset ring-line transition-colors lg:min-h-9.5"
      :class="stockProperty ? 'cursor-default opacity-75' : 'cursor-pointer hover:bg-hover active:bg-pressed'"
      :disabled="stockProperty"
      :aria-label="`Тип свойства: ${kindMeta?.label ?? kind}. Изменить`"
      @click="pickingType = true"
    >
      <UIcon
        :name="kindMeta?.icon ?? TYPE_ICONS[kind]"
        class="size-4 shrink-0 text-toned"
      />
      <span class="min-w-0 flex-1 truncate text-15 text-highlighted">{{ kindMeta?.label ?? kind }}</span>
      <UIcon
        v-if="!stockProperty"
        name="i-lucide-chevron-right"
        class="size-4 shrink-0 text-dimmed"
      />
    </button>
    <p
      v-if="stockProperty"
      class="px-1 pt-2 text-sm text-toned"
    >
      {{ stockExplanation }}
    </p>
    <p
      v-else-if="isSystem"
      class="px-1 pt-2 text-sm text-toned"
    >
      Системное свойство заполняется автоматически и доступно в карточке, списке, таблице и сортировке.
    </p>

    <p class="px-1 pt-3.5 pb-1.5 text-cap text-toned">
      На карточке записи
    </p>
    <div
      class="grid grid-cols-3 gap-1 rounded-item bg-card p-1"
      role="radiogroup"
      aria-label="Показ на карточке записи"
    >
      <button
        v-for="m in DISPLAY_MODES"
        :key="m.value"
        type="button"
        role="radio"
        :aria-checked="displayMode === m.value"
        class="flex min-h-8 cursor-pointer items-center justify-center rounded-opt px-1.5 text-center text-xs font-medium transition-colors"
        :class="displayMode === m.value ? 'bg-elev text-highlighted ring-1 ring-inset ring-line' : 'text-toned hover:text-highlighted'"
        @click="setDisplay(m.value)"
      >
        {{ m.label }}
      </button>
    </div>

    <template v-if="kind === 'number'">
      <label
        for="prop-unit"
        class="block px-1 pt-3.5 pb-1.5 text-cap text-toned"
      >Единица измерения</label>
      <UInput
        id="prop-unit"
        :model-value="unit"
        placeholder="Например, шт, л, мин"
        autocomplete="off"
        class="w-full"
        @update:model-value="v => onUnit(String(v))"
      />
      <div class="flex flex-wrap gap-1.5 pt-2">
        <button
          v-for="u in UNIT_PRESETS"
          :key="u"
          type="button"
          class="inline-flex h-7.5 cursor-pointer items-center rounded-item px-2.5 text-13 transition-colors"
          :class="unit.trim() === u ? 'bg-accent-soft font-medium text-accent-ink' : 'bg-btn text-toned hover:bg-btn-pressed hover:text-highlighted'"
          @click="onUnit(unit.trim() === u ? '' : u)"
        >
          {{ u }}
        </button>
      </div>
    </template>

    <template v-if="kind === 'select'">
      <p class="px-1 pt-4 pb-0.5 text-cap text-toned">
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
          <div class="flex min-h-12 items-center border-b border-default lg:min-h-10">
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
                  @blur="flushOptions"
                  @keydown.enter.prevent="(e) => { flushOptions(); (e.target as HTMLInputElement).blur() }"
                >
              </span>
            </span>
            <button
              type="button"
              class="-mr-3 flex size-11 shrink-0 cursor-pointer items-center justify-center rounded-chip text-dimmed hover:bg-muted active:bg-pressed"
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
            class="border-b border-default pt-0.5 pb-2"
            role="group"
            :aria-label="`Цвет варианта «${o.name || 'Новый вариант'}»`"
          >
            <div class="-mx-1.5 flex">
              <button
                v-for="c in PAGE_COLORS"
                :key="c"
                type="button"
                class="flex size-10 shrink-0 cursor-pointer items-center justify-center"
                :aria-label="COLOR_NAMES[c]"
                :aria-pressed="dot(o) === c"
                @click="setColor(o, c)"
              >
                <span
                  class="size-5.5 rounded-full"
                  :style="{ background: `var(--c-${c})`, boxShadow: dot(o) === c ? `0 0 0 2px var(--elev), 0 0 0 4px var(--c-${c})` : undefined }"
                />
              </button>
            </div>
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
        class="flex min-h-11 w-full cursor-pointer items-center gap-3 rounded-chip px-1 text-left text-base text-toned hover:bg-muted active:bg-pressed lg:min-h-10 lg:text-15"
        @click="addOption"
      >
        <UIcon
          name="i-lucide-plus"
          class="size-4.5 shrink-0"
        />Вариант
      </button>
      <p class="px-1 pt-1 text-xs text-dimmed">
        Новые варианты можно создавать и прямо при выборе значения.
      </p>
    </template>

    <button
      v-if="!isNew && !footer && !stockProperty"
      type="button"
      class="mt-3 flex min-h-11 w-full cursor-pointer items-center gap-3 rounded-chip px-1 text-left text-base text-warn-ink hover:bg-muted active:bg-pressed lg:min-h-10 lg:text-15"
      @click="removeProp"
    >
      <UIcon
        name="i-lucide-trash-2"
        class="size-4.5 shrink-0"
      />Удалить свойство
    </button>

    <div
      v-else-if="isNew"
      class="mt-4.5 flex justify-end gap-2"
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
