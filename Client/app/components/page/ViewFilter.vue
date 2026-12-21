<script setup lang="ts">
// Universal Notion-style Filter & Sort sheet: supports sorting by built-ins or ANY property with ↑/↓ direction,
// and filtering by Сделано, Срок, Выбор, and every custom/system property type (checkbox, number, text, url, date, created, updated).
import { computed, ref, watch } from 'vue'
import type { DueChip, FilterRule, Id, Page, ViewDef } from '~/domain/types'
import { useDataStore } from '~/stores/data'
import { collects, doneChoice, DUE_CHIPS } from '~/domain/collect'
import { isNorm, optionColor, readNumberInput, TYPE_ICONS } from '~/domain/props'
import { filterRecords } from '~/domain/views'
import { fold, plural } from '~/domain/text'
import OptionPill from '../common/OptionPill.vue'
import { doneFilter, type FilterField, propChoices, propFilter, propRuleWords, resetFilters, SORT_ITEMS, viewFilters, viewSort } from './viewFilterModel'

const props = defineProps<{ page: Page, view: ViewDef, field: FilterField | null }>()
const emit = defineEmits<{ open: [field: FilterField] }>()
const data = useDataStore()

function patch(p: Partial<ViewDef>) {
  data.updateView(props.page.id, props.view.id, p)
}

// ---------- Universal sorting (built-ins + any property + direction) ----------

const collecting = computed(() => collects(props.view))
const sortableProps = computed(() => collecting.value ? [] : props.page.props.filter(p => !isNorm(props.page, p)))
const sortItems = computed(() => [
  ...(collecting.value ? [] : [{ label: 'Вручную', value: 'manual' }]),
  ...SORT_ITEMS,
  ...sortableProps.value.map(p => ({ label: p.name, value: `prop:${p.id}` }))
])

const sort = computed(() => viewSort(props.page, props.view))
const sortKey = computed({
  get: () => sort.value.key,
  set: (v: string) => {
    if (v.startsWith('prop:')) {
      const propId = v.slice(5)
      const p = props.page.props.find(x => x.id === propId)
      const defaultDir = p?.type === 'created' || p?.type === 'updated' || p?.type === 'checkbox' ? 'desc' : 'asc'
      patch({ sort: 'manual', sortProp: propId, sortDir: defaultDir })
    } else {
      patch({ sort: v as ViewDef['sort'], sortProp: undefined, sortDir: undefined })
    }
  }
})

const isSorted = computed(() => sortKey.value !== 'manual')
function toggleDir() {
  patch({ sortDir: sort.value.dir === 'asc' ? 'desc' : 'asc' })
}

// ---------- Filters ----------

const dues = computed(() => props.view.dues ?? [])
function toggleDue(key: DueChip) {
  const on = dues.value.includes(key)
  patch({ dues: DUE_CHIPS.map(c => c.key).filter(k => k === key ? !on : dues.value.includes(k)) })
}

const shop = computed(() => props.page.template === 'shop')
const filters = computed(() => viewFilters(props.page, props.view))
const hasDone = computed(() => props.page.hasDone || collecting.value || filters.value.nonDefaultDone)
const dones = computed(() => [
  { value: 'open' as const, label: shop.value ? 'Не куплено' : 'Не сделано' },
  { value: 'done' as const, label: shop.value ? 'Куплено' : 'Сделано' },
  { value: 'all' as const, label: 'Все' }
])
const done = computed(() => doneChoice(props.view))

const selections = computed(() => props.view.selectFilters ?? {})
// Collectors still apply saved local filters. Offer those fields for editing, without adding new ones.
const selectProps = computed(() => props.page.props.filter(p => p.type === 'select' && (!collecting.value || selections.value[p.id]?.length)))
const otherProps = computed(() => props.page.props.filter(p => p.type !== 'select' && !isNorm(props.page, p)
  && (!collecting.value || filters.value.rules.has(p.id))))
const orphanFields = computed(() => Object.entries(selections.value).filter(([id, values]) => values.length && !selectProps.value.some(p => p.id === id)))

const propQuery = ref('')
watch(() => [props.page.id, props.view.id], () => {
  propQuery.value = ''
})
const showPropSearch = computed(() =>
  Number(hasDone.value) + selectProps.value.length + otherProps.value.length + orphanFields.value.length + 1 >= 6
)
const foldedQuery = computed(() => showPropSearch.value ? fold(propQuery.value.trim()) : '')
const matchLabel = (label: string) => !foldedQuery.value || fold(label).includes(foldedQuery.value)
const showDoneRow = computed(() => hasDone.value && matchLabel(shop.value ? 'Куплено' : 'Сделано'))
const filteredSelectProps = computed(() => foldedQuery.value ? selectProps.value.filter(p => fold(p.name).includes(foldedQuery.value)) : selectProps.value)
const filteredOtherProps = computed(() => foldedQuery.value ? otherProps.value.filter(p => fold(p.name).includes(foldedQuery.value)) : otherProps.value)
const filteredOrphanFields = computed(() => foldedQuery.value ? orphanFields.value.filter(() => fold('Удалённое свойство').includes(foldedQuery.value)) : orphanFields.value)
const showDueRow = computed(() => matchLabel('Срок'))
const hasFilteredRows = computed(() =>
  showDoneRow.value
  || filteredSelectProps.value.length > 0
  || filteredOtherProps.value.length > 0
  || filteredOrphanFields.value.length > 0
  || showDueRow.value
)

function setPropRule(id: Id, rule: FilterRule | null) {
  patch(propFilter(props.page, props.view, id, rule))
}

const filterCount = computed(() => filters.value.chips.length)

const fieldId = computed(() => (props.field?.kind === 'select' || props.field?.kind === 'prop') ? props.field.id : '')
const activeProp = computed(() => props.page.props.find(p => p.id === fieldId.value))
const property = computed(() => activeProp.value?.type === 'select' ? activeProp.value : undefined)
const activeRule = computed(() => filters.value.rules.get(fieldId.value))
const presenceOptions = computed(() => {
  const field = fieldId.value
  const inventory = props.view.stock?.mode === 'stock' && props.view.stock.amountProp === field
  const any = { key: 'any', label: 'Любой', rule: null }
  const empty = { key: 'empty', label: 'Пусто', rule: { field, op: 'empty' as const } }
  // Inventory always requires an amount. Keep a saved conflict visible until it is cleared.
  if (inventory) return activeRule.value?.op === 'empty' ? [any, empty] : [any]
  return [any, { key: 'notEmpty', label: 'Заполнено', rule: { field, op: 'notEmpty' as const } }, empty]
})

const textDraft = ref('')
const numDraft = ref('')
const numOp = ref<'gt' | 'lt'>('gt')
const numError = ref(false)

watch([activeProp, activeRule], ([p, r]) => {
  numError.value = false
  if (p && (p.type === 'text' || p.type === 'url')) {
    textDraft.value = r?.op === 'contains' && typeof r.value === 'string' ? r.value : ''
  } else if (p && p.type === 'number') {
    numOp.value = r?.op === 'lt' ? 'lt' : 'gt'
    numDraft.value = (r?.op === 'gt' || r?.op === 'lt') && typeof r.value === 'number' ? String(r.value).replace('.', ',') : ''
  }
}, { immediate: true })

function applyTextContains() {
  if (!activeProp.value) return
  const t = textDraft.value.trim()
  setPropRule(activeProp.value.id, t ? { field: activeProp.value.id, op: 'contains', value: t } : null)
}

function applyNumCompare(fromToggle = false) {
  if (!activeProp.value) return
  if (fromToggle && !numDraft.value.trim()) {
    numError.value = false
    return
  }
  const n = readNumberInput(numDraft.value)
  if (n === undefined) {
    numError.value = true
    return
  }
  numError.value = false
  setPropRule(activeProp.value.id, n !== null ? { field: activeProp.value.id, op: numOp.value, value: n } : null)
}

const choices = computed(() => selections.value[fieldId.value] ?? [])
const staleChoices = computed(() => choices.value.filter(id => !property.value?.options?.some(o => o.id === id)))
const dueWords = computed(() => DUE_CHIPS.filter(c => dues.value.includes(c.key)).map(c => c.label).join(', ') || 'Любой')
const source = computed(() => collects(props.view)
  ? data.liveRecords.filter(r => props.view.from !== 'pick' || props.view.pages?.includes(r.pageId))
  : data.recordsOf(props.page.id))
const dueCounts = computed(() => Object.fromEntries(DUE_CHIPS.map(c => [c.key,
  filterRecords(source.value, { ...props.view, dues: [c.key] }, data.leaving, Date.now(), props.page).length
])))
function selectionWords(id: Id): string {
  const values = selections.value[id] ?? []
  const prop = selectProps.value.find(p => p.id === id)
  return values.map(id => prop?.options?.find(o => o.id === id)?.name ?? 'Удалённый вариант').join(', ') || 'Любой'
}
function setChoices(field: Id, values: Id[]) {
  const next = { ...selections.value }
  if (values.length) next[field] = values
  else delete next[field]
  patch({ selectFilters: next })
}
function toggleChoice(id: Id) {
  setChoices(fieldId.value, choices.value.includes(id) ? choices.value.filter(value => value !== id) : [...choices.value, id])
}
const choiceCounts = computed(() => {
  const selectFilters = { ...selections.value }
  delete selectFilters[fieldId.value]
  const counts: Record<Id, number> = {}
  for (const row of filterRecords(source.value, { ...props.view, selectFilters }, data.leaving, Date.now(), props.page)) {
    const value = row.values[fieldId.value]
    if (typeof value === 'string') counts[value] = (counts[value] ?? 0) + 1
  }
  return counts
})
</script>

<template>
  <div class="flex flex-col px-1.5 pb-1.5 text-sm">
    <template v-if="!field">
      <div
        v-if="filterCount"
        class="flex items-center justify-between px-2.5 pb-1 text-xs text-toned"
      >
        <span>{{ filterCount }} {{ plural(filterCount, ['фильтр', 'фильтра', 'фильтров']) }}</span>
        <button
          type="button"
          class="-mr-2 inline-flex min-h-11 cursor-pointer items-center rounded-item px-2 font-medium text-accent-ink hover:underline lg:min-h-8"
          @click="patch(resetFilters(page, view))"
        >
          Сбросить
        </button>
      </div>
      <template v-if="view.layout !== 'calendar'">
        <div class="flex items-center gap-1">
          <button
            type="button"
            class="flex min-h-11 min-w-0 flex-1 cursor-pointer items-center gap-2.5 rounded-item px-2.5 text-left transition-colors hover:bg-hover active:bg-pressed lg:min-h-9.5"
            aria-haspopup="dialog"
            :aria-label="`Сортировка: ${sort.label}`"
            @click="emit('open', { kind: 'sort' })"
          >
            <UIcon
              name="i-lucide-arrow-up-down"
              class="size-4 shrink-0"
              :class="isSorted ? 'text-accent-ink' : 'text-dimmed'"
            />
            <span class="flex-1 text-highlighted">Сортировка</span>
            <span
              class="max-w-[50%] truncate text-right text-13"
              :class="isSorted ? 'font-medium text-accent-ink' : 'text-toned'"
            >{{ sort.label }}</span>
            <UIcon
              name="i-lucide-chevron-right"
              class="size-4 shrink-0 text-dimmed"
            />
          </button>
          <button
            v-if="isSorted"
            type="button"
            class="flex size-11 shrink-0 cursor-pointer items-center justify-center rounded-item text-toned transition-colors hover:bg-hover hover:text-highlighted active:bg-pressed lg:size-8"
            :aria-label="sort.dir === 'asc' ? 'По возрастанию. Переключить на убывание' : 'По убыванию. Переключить на возрастание'"
            @click="toggleDir"
          >
            <UIcon
              :name="sort.dir === 'asc' ? 'i-lucide-arrow-up' : 'i-lucide-arrow-down'"
              class="size-4"
            />
          </button>
        </div>
        <div
          class="mx-2 my-1 border-t border-line"
          role="separator"
        />
      </template>
      <p
        class="px-2.5 pb-1 text-cap text-toned"
        :class="view.layout === 'calendar' ? 'pt-0.5' : 'pt-1'"
      >
        Фильтр
      </p>
      <div
        v-if="showPropSearch"
        data-vaul-no-drag
        class="px-1.5 pb-1.5"
      >
        <div class="flex h-10 items-center gap-2 rounded-item bg-card px-2.5 ring-1 ring-inset ring-line focus-within:ring-accent lg:h-9">
          <UIcon
            name="i-lucide-search"
            class="size-3.75 shrink-0 text-dimmed"
          />
          <input
            v-model="propQuery"
            type="text"
            autocomplete="off"
            placeholder="Найти поле…"
            aria-label="Найти поле фильтра"
            class="h-full min-w-0 flex-1 bg-transparent text-input text-highlighted outline-none placeholder:text-dimmed lg:text-sm"
            @keydown.esc="(e) => { if (propQuery) { e.stopPropagation(); propQuery = '' } }"
          >
          <button
            v-if="propQuery"
            type="button"
            class="hit-44 relative flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-full text-dimmed hover:text-highlighted"
            aria-label="Очистить поиск полей"
            @click="propQuery = ''"
          >
            <UIcon
              name="i-lucide-x"
              class="size-3.5"
            />
          </button>
        </div>
      </div>
      <button
        v-if="showDoneRow"
        type="button"
        class="flex min-h-11 w-full cursor-pointer items-center gap-2.5 rounded-item px-2.5 text-left transition-colors hover:bg-hover active:bg-pressed lg:min-h-9.5"
        @click="emit('open', { kind: 'done' })"
      >
        <UIcon
          name="i-lucide-circle-check"
          class="size-4 shrink-0"
          :class="filters.nonDefaultDone ? 'text-accent-ink' : 'text-dimmed'"
        />
        <span class="flex-1 text-highlighted">{{ shop ? 'Куплено' : 'Сделано' }}</span>
        <span
          class="text-13"
          :class="filters.nonDefaultDone ? 'font-medium text-accent-ink' : 'text-toned'"
        >{{ dones.find(d => d.value === done)?.label }}</span>
        <UIcon
          name="i-lucide-chevron-right"
          class="size-4 shrink-0 text-dimmed"
        />
      </button>
      <button
        v-if="showDueRow"
        type="button"
        class="flex min-h-11 w-full cursor-pointer items-center gap-2.5 rounded-item px-2.5 text-left transition-colors hover:bg-hover active:bg-pressed lg:min-h-9.5"
        @click="emit('open', { kind: 'due' })"
      >
        <UIcon
          name="i-lucide-calendar"
          class="size-4 shrink-0"
          :class="dues.length ? 'text-accent-ink' : 'text-dimmed'"
        />
        <span class="flex-1 text-highlighted">Срок</span>
        <span
          class="min-w-0 truncate text-13"
          :class="dues.length ? 'font-medium text-accent-ink' : 'text-toned'"
        >{{ dueWords }}</span>
        <UIcon
          name="i-lucide-chevron-right"
          class="size-4 shrink-0 text-dimmed"
        />
      </button>
      <button
        v-for="p in filteredSelectProps"
        :key="p.id"
        type="button"
        class="flex min-h-11 w-full cursor-pointer items-center gap-2.5 rounded-item px-2.5 text-left transition-colors hover:bg-hover active:bg-pressed lg:min-h-9.5"
        @click="emit('open', { kind: 'select', id: p.id })"
      >
        <UIcon
          :name="TYPE_ICONS.select"
          class="size-4 shrink-0"
          :class="selections[p.id]?.length ? 'text-accent-ink' : 'text-dimmed'"
        />
        <span class="flex-1 truncate text-highlighted">{{ p.name }}</span>
        <span
          class="min-w-0 truncate text-13"
          :class="selections[p.id]?.length ? 'font-medium text-accent-ink' : 'text-toned'"
        >{{ selectionWords(p.id) }}</span>
        <UIcon
          name="i-lucide-chevron-right"
          class="size-4 shrink-0 text-dimmed"
        />
      </button>
      <button
        v-for="p in filteredOtherProps"
        :key="p.id"
        type="button"
        class="flex min-h-11 w-full cursor-pointer items-center gap-2.5 rounded-item px-2.5 text-left transition-colors hover:bg-hover active:bg-pressed lg:min-h-9.5"
        @click="emit('open', { kind: 'prop', id: p.id })"
      >
        <UIcon
          :name="TYPE_ICONS[p.type]"
          class="size-4 shrink-0"
          :class="filters.rules.has(p.id) ? 'text-accent-ink' : 'text-dimmed'"
        />
        <span class="flex-1 truncate text-highlighted">{{ p.name }}</span>
        <span
          class="min-w-0 truncate text-13"
          :class="filters.rules.has(p.id) ? 'font-medium text-accent-ink' : 'text-toned'"
        >{{ propRuleWords(p, filters.rules.get(p.id)) }}</span>
        <UIcon
          name="i-lucide-chevron-right"
          class="size-4 shrink-0 text-dimmed"
        />
      </button>
      <button
        v-for="[id] in filteredOrphanFields"
        :key="id"
        type="button"
        class="flex min-h-11 w-full cursor-pointer items-center gap-2.5 rounded-item px-2.5 text-left text-toned transition-colors hover:bg-hover active:bg-pressed lg:min-h-9.5"
        @click="emit('open', { kind: 'select', id })"
      >
        <UIcon
          name="i-lucide-circle-alert"
          class="size-4 shrink-0 text-dimmed"
        />
        <span class="flex-1 truncate">Удалённое свойство</span>
        <UIcon
          name="i-lucide-chevron-right"
          class="size-4 shrink-0 text-dimmed"
        />
      </button>
      <div
        v-if="!hasFilteredRows"
        class="flex items-center justify-between gap-2 px-2.5 py-2.5 text-sm text-toned"
      >
        <span>Полей не найдено</span>
        <button
          type="button"
          class="hit-44 relative cursor-pointer text-accent-ink hover:underline"
          @click="propQuery = ''"
        >
          Сбросить
        </button>
      </div>
    </template>

    <template v-else-if="field.kind === 'sort'">
      <div
        role="radiogroup"
        aria-label="Сортировка"
        class="flex flex-col"
      >
        <button
          v-for="item in sortItems"
          :key="item.value"
          type="button"
          role="radio"
          :aria-checked="sortKey === item.value"
          class="flex min-h-11 w-full cursor-pointer items-center gap-2.5 rounded-item px-2.5 text-left transition-colors hover:bg-hover active:bg-pressed lg:min-h-9.5"
          @click="sortKey = item.value"
        >
          <span
            class="min-w-0 flex-1 truncate"
            :class="sortKey === item.value ? 'font-medium text-accent-ink' : 'text-highlighted'"
          >{{ item.label }}</span>
          <UIcon
            v-if="sortKey === item.value"
            name="i-lucide-check"
            class="size-4 shrink-0 text-accent-ink"
          />
        </button>
      </div>
      <template v-if="isSorted">
        <div
          class="mx-2 my-1 border-t border-line"
          role="separator"
        />
        <button
          type="button"
          class="flex min-h-11 w-full cursor-pointer items-center gap-2.5 rounded-item px-2.5 text-left text-highlighted transition-colors hover:bg-hover active:bg-pressed lg:min-h-9.5"
          @click="toggleDir"
        >
          <UIcon
            :name="sort.dir === 'asc' ? 'i-lucide-arrow-up' : 'i-lucide-arrow-down'"
            class="size-4 shrink-0 text-accent-ink"
          />
          <span class="flex-1">Направление</span>
          <span class="text-13 font-medium text-accent-ink">{{ sort.dir === 'asc' ? 'По возрастанию' : 'По убыванию' }}</span>
        </button>
      </template>
    </template>

    <template v-else-if="field.kind === 'select'">
      <div
        role="group"
        :aria-label="property?.name ?? 'Удалённое свойство'"
        class="flex flex-col"
      >
        <button
          v-for="option in property?.options ?? []"
          :key="option.id"
          type="button"
          role="checkbox"
          :aria-checked="choices.includes(option.id)"
          class="flex min-h-11 w-full cursor-pointer items-center gap-2.5 rounded-item px-2.5 text-left transition-colors hover:bg-hover active:bg-pressed lg:min-h-9.5"
          @click="toggleChoice(option.id)"
        >
          <OptionPill
            :name="option.name"
            :color="optionColor(property?.options ?? [], option)"
          />
          <span
            class="ml-auto text-13 tabular-nums"
            :class="choiceCounts[option.id] ? 'text-toned' : 'text-dimmed'"
          >{{ choiceCounts[option.id] ?? 0 }}</span>
          <span class="flex size-4 shrink-0 items-center justify-center">
            <UIcon
              v-if="choices.includes(option.id)"
              name="i-lucide-check"
              class="size-4 text-accent-ink"
            />
          </span>
        </button>
        <button
          v-for="id in staleChoices"
          :key="id"
          type="button"
          role="checkbox"
          aria-checked="true"
          class="flex min-h-11 w-full cursor-pointer items-center gap-2.5 rounded-item px-2.5 text-left text-toned transition-colors hover:bg-hover active:bg-pressed lg:min-h-9.5"
          @click="toggleChoice(id)"
        >
          <span class="min-w-0 flex-1 truncate">Удалённый вариант</span>
          <UIcon
            name="i-lucide-check"
            class="size-4 shrink-0 text-accent-ink"
          />
        </button>
      </div>
      <div
        v-if="choices.length"
        class="mt-1 border-t border-line px-0.5 pt-1"
      >
        <button
          type="button"
          class="flex min-h-11 w-full cursor-pointer items-center rounded-item px-2 text-left text-sm text-accent-ink transition-colors hover:bg-hover active:bg-pressed lg:min-h-10"
          @click="setChoices(fieldId, [])"
        >
          Очистить выбор
        </button>
      </div>
    </template>

    <!-- Universal non-select property filters -->
    <template v-else-if="field.kind === 'prop' && activeProp">
      <div
        v-if="activeProp.type === 'checkbox' || activeProp.type === 'created' || activeProp.type === 'updated'"
        role="radiogroup"
        :aria-label="activeProp.name"
        class="flex flex-col"
      >
        <button
          v-for="opt in propChoices(activeProp, activeRule)"
          :key="opt.label"
          type="button"
          role="radio"
          :aria-checked="opt.checked"
          class="flex min-h-11 w-full cursor-pointer items-center gap-2.5 rounded-item px-2.5 text-left text-highlighted transition-colors hover:bg-hover active:bg-pressed lg:min-h-9.5"
          @click="setPropRule(activeProp.id, opt.rule)"
        >
          <span class="flex-1">{{ opt.label }}</span>
          <UIcon
            v-if="opt.checked"
            name="i-lucide-check"
            class="size-4 shrink-0 text-accent-ink"
          />
        </button>
      </div>

      <div
        v-else
        class="flex flex-col gap-1"
      >
        <div
          role="radiogroup"
          :aria-label="activeProp.name"
          class="flex flex-col"
        >
          <button
            v-for="opt in presenceOptions"
            :key="opt.key"
            type="button"
            role="radio"
            :aria-checked="opt.rule ? activeRule?.op === opt.rule.op : !activeRule"
            class="flex min-h-11 w-full cursor-pointer items-center gap-2.5 rounded-item px-2.5 text-left text-highlighted transition-colors hover:bg-hover active:bg-pressed lg:min-h-9.5"
            @click="setPropRule(activeProp.id, opt.rule)"
          >
            <span class="flex-1">{{ opt.label }}</span>
            <UIcon
              v-if="opt.rule ? activeRule?.op === opt.rule.op : !activeRule"
              name="i-lucide-check"
              class="size-4 shrink-0 text-accent-ink"
            />
          </button>
        </div>

        <!-- Number comparison (> / <) -->
        <form
          v-if="activeProp.type === 'number'"
          class="mt-1 flex flex-col gap-2 border-t border-line px-1.5 pt-2.5"
          @submit.prevent="applyNumCompare()"
        >
          <div class="flex items-center gap-1.5">
            <button
              type="button"
              class="h-11 flex-1 cursor-pointer rounded-item px-2 text-xs font-medium transition-colors lg:h-8"
              :class="activeRule?.op === 'gt'
                ? 'bg-accent-soft text-accent-ink ring-1 ring-inset ring-accent'
                : numOp === 'gt'
                  ? 'bg-card text-highlighted ring-1 ring-inset ring-line'
                  : 'bg-btn text-toned hover:bg-btn-pressed'"
              @click="numOp = 'gt'; applyNumCompare(true)"
            >
              Больше (&gt;)
            </button>
            <button
              type="button"
              class="h-11 flex-1 cursor-pointer rounded-item px-2 text-xs font-medium transition-colors lg:h-8"
              :class="activeRule?.op === 'lt'
                ? 'bg-accent-soft text-accent-ink ring-1 ring-inset ring-accent'
                : numOp === 'lt'
                  ? 'bg-card text-highlighted ring-1 ring-inset ring-line'
                  : 'bg-btn text-toned hover:bg-btn-pressed'"
              @click="numOp = 'lt'; applyNumCompare(true)"
            >
              Меньше (&lt;)
            </button>
          </div>
          <div class="flex items-center gap-1.5">
            <input
              v-model="numDraft"
              type="text"
              inputmode="decimal"
              :placeholder="activeProp.unit ? `Число (${activeProp.unit})` : 'Число'"
              :aria-label="`Значение для «${activeProp.name}»`"
              :aria-invalid="numError || undefined"
              class="h-11 min-w-0 flex-1 rounded-item border bg-default px-2.5 text-input text-highlighted outline-none lg:h-9"
              :class="numError ? 'border-warn focus:border-warn' : 'border-line focus:border-accent'"
              @input="numError = false"
            >
            <UButton
              type="submit"
              size="lg"
              class="lg:h-9 lg:text-sm"
            >
              Ок
            </UButton>
          </div>
          <p
            v-if="numError"
            class="text-xs text-warn-ink"
            role="alert"
          >
            Введите число
          </p>
        </form>

        <!-- Text / URL contains -->
        <form
          v-else-if="activeProp.type === 'text' || activeProp.type === 'url'"
          class="mt-1 flex items-center gap-1.5 border-t border-line px-1.5 pt-2.5"
          @submit.prevent="applyTextContains"
        >
          <input
            v-model="textDraft"
            type="text"
            placeholder="Содержит текст…"
            :aria-label="`Содержит в «${activeProp.name}»`"
            class="h-11 min-w-0 flex-1 rounded-item border border-line bg-default px-2.5 text-input text-highlighted outline-none focus:border-accent lg:h-9"
          >
          <UButton
            type="submit"
            size="lg"
            class="lg:h-9 lg:text-sm"
          >
            Ок
          </UButton>
        </form>
      </div>
    </template>

    <template v-else-if="field.kind === 'due'">
      <div
        role="group"
        aria-label="Срок"
        class="flex flex-col"
      >
        <button
          v-for="c in DUE_CHIPS"
          :key="c.key"
          type="button"
          role="checkbox"
          :aria-checked="dues.includes(c.key)"
          class="flex min-h-11 w-full cursor-pointer items-center gap-2.5 rounded-item px-2.5 text-left text-highlighted transition-colors hover:bg-hover active:bg-pressed lg:min-h-9.5"
          @click="toggleDue(c.key)"
        >
          <span class="flex-1">{{ c.label }}</span>
          <span
            class="text-13 tabular-nums"
            :class="dueCounts[c.key] ? 'text-toned' : 'text-dimmed'"
          >{{ dueCounts[c.key] }}</span>
          <span class="flex size-4 shrink-0 items-center justify-center">
            <UIcon
              v-if="dues.includes(c.key)"
              name="i-lucide-check"
              class="size-4 text-accent-ink"
            />
          </span>
        </button>
      </div>
      <div
        v-if="dues.length"
        class="mt-1 border-t border-line px-0.5 pt-1"
      >
        <button
          type="button"
          class="flex min-h-11 w-full cursor-pointer items-center rounded-item px-2 text-left text-sm text-accent-ink transition-colors hover:bg-hover active:bg-pressed lg:min-h-10"
          @click="patch({ dues: [] })"
        >
          Очистить выбор
        </button>
      </div>
    </template>

    <template v-else-if="field.kind === 'done'">
      <div
        role="radiogroup"
        :aria-label="shop ? 'Куплено' : 'Сделано'"
        class="flex flex-col"
      >
        <button
          v-for="d in dones"
          :key="d.value"
          type="button"
          role="radio"
          :aria-checked="done === d.value"
          class="flex min-h-11 w-full cursor-pointer items-center gap-2.5 rounded-item px-2.5 text-left text-highlighted transition-colors hover:bg-hover active:bg-pressed lg:min-h-9.5"
          @click="patch(doneFilter(view.filter, d.value))"
        >
          <span class="flex-1">{{ d.label }}</span>
          <UIcon
            v-if="done === d.value"
            name="i-lucide-check"
            class="size-4 shrink-0 text-accent-ink"
          />
        </button>
      </div>
    </template>

    <template v-else>
      <div class="flex flex-col gap-2 px-2.5 py-2">
        <p class="text-sm text-toned">
          Свойство было удалено.
        </p>
        <button
          v-if="fieldId"
          type="button"
          class="flex min-h-11 w-full cursor-pointer items-center rounded-item px-2 text-left text-sm font-medium text-accent-ink transition-colors hover:bg-hover active:bg-pressed lg:min-h-9.5"
          @click="setPropRule(fieldId, null)"
        >
          Снять фильтр
        </button>
      </div>
    </template>
  </div>
</template>
