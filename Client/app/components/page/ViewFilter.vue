<script setup lang="ts">
// Universal Notion-style Filter & Sort sheet: supports sorting by built-ins or ANY property with ↑/↓ direction,
// and filtering by Сделано, Срок, Выбор, and every custom/system property type (checkbox, number, text, url, date, created, updated).
import { computed, ref, watch } from 'vue'
import type { DueChip, FilterRule, Id, Page, PropDef, ViewDef } from '~/domain/types'
import { useDataStore } from '~/stores/data'
import { collects, doneChoice, DUE_CHIPS } from '~/domain/collect'
import { isNorm, optionColor, readNumber, TYPE_ICONS } from '~/domain/props'
import { filterRecords } from '~/domain/views'
import { fold, plural } from '~/domain/text'
import OptionPill from '../common/OptionPill.vue'

export type FilterField = { kind: 'select', id: Id } | { kind: 'prop', id: Id } | { kind: 'sort' | 'due' | 'done' | 'asking' }

const props = defineProps<{ page: Page, view: ViewDef, field: FilterField | null }>()
const emit = defineEmits<{ open: [field: FilterField], close: [] }>()
const data = useDataStore()

function patch(p: Partial<ViewDef>) {
  data.updateView(props.page.id, props.view.id, p)
}

// ---------- Universal sorting (built-ins + any property + direction) ----------

const sortableProps = computed(() => props.page.props.filter(p => !isNorm(props.page, p)))
const sortItems = computed(() => [
  { label: 'Вручную', value: 'manual' },
  { label: 'По сроку', value: 'due' },
  { label: 'По названию', value: 'name' },
  { label: 'Сначала новые', value: 'created' },
  { label: 'По изменению', value: 'updated' },
  ...sortableProps.value.map(p => ({ label: p.name, value: `prop:${p.id}` }))
])

const sortKey = computed({
  get: () => props.view.sortProp ? `prop:${props.view.sortProp}` : props.view.sort,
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

const isSorted = computed(() => !!props.view.sortProp || props.view.sort !== 'manual')
const effectiveDir = computed<'asc' | 'desc'>(() => {
  if (props.view.sortDir) return props.view.sortDir
  if (props.view.sort === 'created' || props.view.sort === 'updated') return 'desc'
  return 'asc'
})
const sortLabel = computed(() => {
  const base = sortItems.value.find(i => i.value === sortKey.value)?.label ?? 'Вручную'
  if (!isSorted.value) return base
  return `${base} ${effectiveDir.value === 'desc' ? '↓' : '↑'}`
})
function toggleDir() {
  patch({ sortDir: effectiveDir.value === 'asc' ? 'desc' : 'asc' })
}

// ---------- Filters ----------

const dues = computed(() => props.view.dues ?? [])
function toggleDue(key: DueChip) {
  const on = dues.value.includes(key)
  patch({ dues: DUE_CHIPS.map(c => c.key).filter(k => k === key ? !on : dues.value.includes(k)) })
}

const shop = computed(() => props.page.template === 'shop')
const hasDone = computed(() => props.page.hasDone || collects(props.view))
const dones = computed(() => [
  { value: 'open' as const, label: shop.value ? 'Не куплено' : 'Не сделано' },
  { value: 'done' as const, label: shop.value ? 'Куплено' : 'Сделано' },
  { value: 'all' as const, label: 'Все' }
])
const done = computed(() => doneChoice(props.view))
function setDone(v: 'open' | 'done' | 'all') {
  const rest = props.view.filter.filter(r => r.field !== 'done' || r.op !== 'is' || typeof r.value !== 'boolean')
  const rule: FilterRule[] = v === 'all' ? [] : [{ field: 'done', op: 'is', value: v === 'done' }]
  patch({ filter: [...rule, ...rest] })
}

const selections = computed(() => props.view.selectFilters ?? {})
const selectProps = computed(() => props.page.props.filter(p => p.type === 'select'))
const stockAmountIds = computed(() => new Set((props.page.stocks ?? []).map(s => s.amountProp)))
const otherProps = computed(() => props.page.props.filter(p => p.type !== 'select' && !isNorm(props.page, p)))
const orphanFields = computed(() => Object.entries(selections.value).filter(([id, values]) => values.length && !selectProps.value.some(p => p.id === id)))

const propQuery = ref('')
watch(() => [props.page.id, props.view.id], () => {
  propQuery.value = ''
})
const hasAsking = computed(() => props.page.kind === 'inbox' || collects(props.view) || Boolean(props.view.asking))
const showPropSearch = computed(() =>
  Number(hasDone.value) + selectProps.value.length + otherProps.value.length + orphanFields.value.length + 1 + Number(hasAsking.value) >= 6
)
const foldedQuery = computed(() => showPropSearch.value ? fold(propQuery.value.trim()) : '')
const matchLabel = (label: string) => !foldedQuery.value || fold(label).includes(foldedQuery.value)
const showDoneRow = computed(() => hasDone.value && matchLabel(shop.value ? 'Куплено' : 'Сделано'))
const filteredSelectProps = computed(() => foldedQuery.value ? selectProps.value.filter(p => fold(p.name).includes(foldedQuery.value)) : selectProps.value)
const filteredOtherProps = computed(() => foldedQuery.value ? otherProps.value.filter(p => fold(p.name).includes(foldedQuery.value)) : otherProps.value)
const filteredOrphanFields = computed(() => foldedQuery.value ? orphanFields.value.filter(([id]) => fold(`Удалённое свойство ${id}`).includes(foldedQuery.value)) : orphanFields.value)
const showDueRow = computed(() => matchLabel('Срок'))
const showAskingRow = computed(() => hasAsking.value && matchLabel('Ждут уточнения'))
const hasFilteredRows = computed(() =>
  showDoneRow.value
  || filteredSelectProps.value.length > 0
  || filteredOtherProps.value.length > 0
  || filteredOrphanFields.value.length > 0
  || showDueRow.value
  || showAskingRow.value
)

const propRuleOf = (id: Id): FilterRule | undefined =>
  props.view.filter.find(r => r.field === id && !(r.op === 'empty' && stockAmountIds.value.has(id)))

function setPropRule(id: Id, rule: FilterRule | null) {
  const rest = props.view.filter.filter(r => r.field !== id || (r.op === 'empty' && stockAmountIds.value.has(id)))
  patch({ filter: rule ? [...rest, rule] : rest })
}

function propRuleWords(p: PropDef): string {
  const r = propRuleOf(p.id)
  if (!r) return 'Любой'
  if (p.type === 'checkbox') return r.op === 'is' && r.value === true ? 'Отмечено' : r.op === 'is' && r.value === false ? 'Не отмечено' : 'Любой'
  if (p.type === 'created' || p.type === 'updated') return r.value === 'today' ? 'Сегодня' : r.value === 'week' ? 'На неделе' : 'Любой'
  if (r.op === 'notEmpty') return 'Заполнено'
  if (r.op === 'empty') return 'Пусто'
  if (r.op === 'gt') return `> ${r.value}`
  if (r.op === 'lt') return `< ${r.value}`
  if (r.op === 'contains') return `«${r.value}»`
  return String(r.value ?? 'Любой')
}

const activePropRulesCount = computed(() => otherProps.value.filter(p => !!propRuleOf(p.id)).length)
const defaultDone = computed<'open' | 'all'>(() =>
  props.view.stock?.mode === 'stock' ? 'all' : (props.page.hasDone || collects(props.view)) ? 'open' : 'all'
)
const nonDefaultDone = computed(() => hasDone.value && done.value !== defaultDone.value)
const filterCount = computed(() =>
  Object.values(selections.value).filter(values => values.length).length
  + activePropRulesCount.value
  + Number(dues.value.length > 0)
  + Number(!!props.view.asking)
  + Number(nonDefaultDone.value)
)

const fieldId = computed(() => (props.field?.kind === 'select' || props.field?.kind === 'prop') ? props.field.id : '')
const property = computed(() => selectProps.value.find(p => p.id === fieldId.value))
const activeProp = computed(() => otherProps.value.find(p => p.id === fieldId.value))
const activeRule = computed(() => activeProp.value ? propRuleOf(activeProp.value.id) : undefined)

const textDraft = ref('')
const numDraft = ref('')
const numOp = ref<'gt' | 'lt'>('gt')

watch(activeProp, (p) => {
  const r = p ? propRuleOf(p.id) : undefined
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

function applyNumCompare() {
  if (!activeProp.value) return
  const n = readNumber(numDraft.value)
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
  return values.map(id => prop?.options?.find(o => o.id === id)?.name ?? `Удалённый вариант: ${id}`).join(', ') || 'Любой'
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
function resetFilters() {
  const stockRules = props.view.filter.filter(r => r.op === 'empty' && stockAmountIds.value.has(r.field))
  const defaultDoneRule: FilterRule[] = defaultDone.value === 'open' ? [{ field: 'done', op: 'is', value: false }] : []
  patch({ selectFilters: {}, dues: [], asking: false, filter: [...defaultDoneRule, ...stockRules] })
}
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
          class="hit-44 relative cursor-pointer font-medium text-accent-ink hover:underline"
          @click="resetFilters"
        >
          Сбросить
        </button>
      </div>
      <template v-if="view.layout !== 'calendar'">
        <div
          v-if="collects(view)"
          class="flex min-h-10 items-center gap-2.5 px-2.5 text-toned"
          role="group"
          aria-label="Сортировка: По сроку"
          aria-disabled="true"
        >
          <UIcon
            name="i-lucide-arrow-up-down"
            class="size-4 shrink-0 text-dimmed"
          />
          <span class="flex-1 text-highlighted">Сортировка</span>
          <span class="text-13 text-toned">По сроку</span>
        </div>
        <div
          v-else
          class="flex items-center gap-1"
        >
          <button
            type="button"
            class="flex min-h-11 min-w-0 flex-1 cursor-pointer items-center gap-2.5 rounded-item px-2.5 text-left transition-colors hover:bg-hover active:bg-pressed lg:min-h-9.5"
            aria-haspopup="dialog"
            :aria-label="`Сортировка: ${sortLabel}`"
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
            >{{ sortLabel }}</span>
            <UIcon
              name="i-lucide-chevron-right"
              class="size-4 shrink-0 text-dimmed"
            />
          </button>
          <button
            v-if="isSorted"
            type="button"
            class="hit-44 relative flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-item text-toned transition-colors hover:bg-hover hover:text-highlighted active:bg-pressed"
            :aria-label="effectiveDir === 'asc' ? 'По возрастанию. Переключить на убывание' : 'По убыванию. Переключить на возрастание'"
            @click="toggleDir"
          >
            <UIcon
              :name="effectiveDir === 'asc' ? 'i-lucide-arrow-up' : 'i-lucide-arrow-down'"
              class="size-4"
            />
          </button>
        </div>
        <div
          class="mx-2 my-1 border-t border-default"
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
        <div class="flex h-9 items-center gap-2 rounded-item bg-card px-2.5 ring-1 ring-inset ring-line focus-within:ring-accent">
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
            class="flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-full text-dimmed hover:text-highlighted"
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
          :class="nonDefaultDone ? 'text-accent-ink' : 'text-dimmed'"
        />
        <span class="flex-1 text-highlighted">{{ shop ? 'Куплено' : 'Сделано' }}</span>
        <span
          class="text-13"
          :class="nonDefaultDone ? 'font-medium text-accent-ink' : 'text-toned'"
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
          :class="propRuleOf(p.id) ? 'text-accent-ink' : 'text-dimmed'"
        />
        <span class="flex-1 truncate text-highlighted">{{ p.name }}</span>
        <span
          class="min-w-0 truncate text-13"
          :class="propRuleOf(p.id) ? 'font-medium text-accent-ink' : 'text-toned'"
        >{{ propRuleWords(p) }}</span>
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
        <span class="flex-1 truncate">Удалённое свойство: {{ id }}</span>
        <UIcon
          name="i-lucide-chevron-right"
          class="size-4 shrink-0 text-dimmed"
        />
      </button>
      <button
        v-if="showAskingRow"
        type="button"
        role="checkbox"
        :aria-checked="!!view.asking"
        class="flex min-h-11 w-full cursor-pointer items-center gap-2.5 rounded-item px-2.5 text-left text-highlighted transition-colors hover:bg-hover active:bg-pressed lg:min-h-9.5"
        @click="patch({ asking: !view.asking })"
      >
        <UIcon
          name="i-lucide-help-circle"
          class="size-4 shrink-0"
          :class="view.asking ? 'text-accent-ink' : 'text-dimmed'"
        />
        <span class="flex-1">Ждут уточнения</span>
        <UIcon
          v-if="view.asking"
          name="i-lucide-check"
          class="size-4 shrink-0 text-accent-ink"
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
          class="mx-2 my-1 border-t border-default"
          role="separator"
        />
        <button
          type="button"
          class="flex min-h-11 w-full cursor-pointer items-center gap-2.5 rounded-item px-2.5 text-left text-highlighted transition-colors hover:bg-hover active:bg-pressed lg:min-h-9.5"
          @click="toggleDir"
        >
          <UIcon
            :name="effectiveDir === 'asc' ? 'i-lucide-arrow-up' : 'i-lucide-arrow-down'"
            class="size-4 shrink-0 text-accent-ink"
          />
          <span class="flex-1">Направление</span>
          <span class="text-13 font-medium text-accent-ink">{{ effectiveDir === 'asc' ? 'По возрастанию' : 'По убыванию' }}</span>
        </button>
      </template>
    </template>

    <template v-else-if="field.kind === 'select'">
      <div
        role="group"
        :aria-label="property?.name ?? `Удалённое свойство: ${fieldId}`"
        class="flex flex-col"
      >
        <button
          v-for="option in property?.options ?? []"
          :key="option.id"
          type="button"
          role="checkbox"
          :aria-checked="choices.includes(option.id)"
          class="flex min-h-10.5 w-full cursor-pointer items-center gap-2.5 rounded-item px-2.5 text-left transition-colors hover:bg-hover active:bg-pressed lg:min-h-9.5"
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
          class="flex min-h-10.5 w-full cursor-pointer items-center gap-2.5 rounded-item px-2.5 text-left text-toned transition-colors hover:bg-hover active:bg-pressed lg:min-h-9.5"
          @click="toggleChoice(id)"
        >
          <span class="min-w-0 flex-1 truncate">Удалённый вариант: {{ id }}</span>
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
          class="flex min-h-10 w-full cursor-pointer items-center rounded-item px-2 text-left text-sm text-accent-ink transition-colors hover:bg-hover active:bg-pressed"
          @click="setChoices(fieldId, [])"
        >
          Очистить выбор
        </button>
      </div>
    </template>

    <!-- Universal non-select property filters -->
    <template v-else-if="field.kind === 'prop' && activeProp">
      <div
        v-if="activeProp.type === 'checkbox'"
        role="radiogroup"
        :aria-label="activeProp.name"
        class="flex flex-col"
      >
        <button
          v-for="opt in [
            { key: 'any', label: 'Любой', rule: null },
            { key: 'yes', label: 'Отмечено', rule: { field: activeProp.id, op: 'is' as const, value: true } },
            { key: 'no', label: 'Не отмечено', rule: { field: activeProp.id, op: 'is' as const, value: false } }
          ]"
          :key="opt.key"
          type="button"
          role="radio"
          :aria-checked="opt.rule ? (activeRule?.op === 'is' && activeRule.value === opt.rule.value) : !activeRule"
          class="flex min-h-10.5 w-full cursor-pointer items-center gap-2.5 rounded-item px-2.5 text-left text-highlighted transition-colors hover:bg-hover active:bg-pressed lg:min-h-9.5"
          @click="setPropRule(activeProp.id, opt.rule)"
        >
          <span class="flex-1">{{ opt.label }}</span>
          <UIcon
            v-if="opt.rule ? (activeRule?.op === 'is' && activeRule.value === opt.rule.value) : !activeRule"
            name="i-lucide-check"
            class="size-4 shrink-0 text-accent-ink"
          />
        </button>
      </div>

      <div
        v-else-if="activeProp.type === 'created' || activeProp.type === 'updated'"
        role="radiogroup"
        :aria-label="activeProp.name"
        class="flex flex-col"
      >
        <button
          v-for="opt in [
            { key: 'any', label: 'Любое время', rule: null },
            { key: 'today', label: 'Сегодня', rule: { field: activeProp.id, op: 'is' as const, value: 'today' } },
            { key: 'week', label: 'За последние 7 дней', rule: { field: activeProp.id, op: 'is' as const, value: 'week' } }
          ]"
          :key="opt.key"
          type="button"
          role="radio"
          :aria-checked="opt.rule ? (activeRule?.op === 'is' && activeRule.value === opt.rule.value) : !activeRule"
          class="flex min-h-10.5 w-full cursor-pointer items-center gap-2.5 rounded-item px-2.5 text-left text-highlighted transition-colors hover:bg-hover active:bg-pressed lg:min-h-9.5"
          @click="setPropRule(activeProp.id, opt.rule)"
        >
          <span class="flex-1">{{ opt.label }}</span>
          <UIcon
            v-if="opt.rule ? (activeRule?.op === 'is' && activeRule.value === opt.rule.value) : !activeRule"
            name="i-lucide-check"
            class="size-4 shrink-0 text-accent-ink"
          />
        </button>
      </div>

      <div
        v-else
        class="flex flex-col gap-1"
      >
        <button
          v-for="opt in [
            { key: 'any', label: 'Любой', rule: null },
            { key: 'notEmpty', label: 'Заполнено', rule: { field: activeProp.id, op: 'notEmpty' as const } },
            { key: 'empty', label: 'Пусто', rule: { field: activeProp.id, op: 'empty' as const } }
          ]"
          :key="opt.key"
          type="button"
          role="radio"
          :aria-checked="opt.rule ? activeRule?.op === opt.rule.op : !activeRule"
          class="flex min-h-10.5 w-full cursor-pointer items-center gap-2.5 rounded-item px-2.5 text-left text-highlighted transition-colors hover:bg-hover active:bg-pressed lg:min-h-9.5"
          @click="setPropRule(activeProp.id, opt.rule)"
        >
          <span class="flex-1">{{ opt.label }}</span>
          <UIcon
            v-if="opt.rule ? activeRule?.op === opt.rule.op : !activeRule"
            name="i-lucide-check"
            class="size-4 shrink-0 text-accent-ink"
          />
        </button>

        <!-- Number comparison (> / <) -->
        <form
          v-if="activeProp.type === 'number'"
          class="mt-1 flex flex-col gap-2 border-t border-line px-1.5 pt-2.5"
          @submit.prevent="applyNumCompare"
        >
          <div class="flex items-center gap-1.5">
            <button
              type="button"
              class="h-8 flex-1 cursor-pointer rounded-item px-2 text-xs font-medium transition-colors"
              :class="numOp === 'gt' ? 'bg-accent-soft text-accent-ink ring-1 ring-inset ring-accent' : 'bg-btn text-toned hover:bg-btn-pressed'"
              @click="numOp = 'gt'; applyNumCompare()"
            >
              Больше (&gt;)
            </button>
            <button
              type="button"
              class="h-8 flex-1 cursor-pointer rounded-item px-2 text-xs font-medium transition-colors"
              :class="numOp === 'lt' ? 'bg-accent-soft text-accent-ink ring-1 ring-inset ring-accent' : 'bg-btn text-toned hover:bg-btn-pressed'"
              @click="numOp = 'lt'; applyNumCompare()"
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
              class="h-9 min-w-0 flex-1 rounded-item border border-line bg-default px-2.5 text-input text-highlighted outline-none focus:border-accent"
            >
            <UButton
              type="submit"
              size="sm"
            >
              Ок
            </UButton>
          </div>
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
            class="h-9 min-w-0 flex-1 rounded-item border border-line bg-default px-2.5 text-input text-highlighted outline-none focus:border-accent"
          >
          <UButton
            type="submit"
            size="sm"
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
          class="flex min-h-10.5 w-full cursor-pointer items-center gap-2.5 rounded-item px-2.5 text-left text-highlighted transition-colors hover:bg-hover active:bg-pressed lg:min-h-9.5"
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
          class="flex min-h-10 w-full cursor-pointer items-center rounded-item px-2 text-left text-sm text-accent-ink transition-colors hover:bg-hover active:bg-pressed"
          @click="patch({ dues: [] })"
        >
          Очистить выбор
        </button>
      </div>
    </template>

    <template v-else>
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
          class="flex min-h-10.5 w-full cursor-pointer items-center gap-2.5 rounded-item px-2.5 text-left text-highlighted transition-colors hover:bg-hover active:bg-pressed lg:min-h-9.5"
          @click="setDone(d.value)"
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
  </div>
</template>
