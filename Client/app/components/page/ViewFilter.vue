<script setup lang="ts">
import { computed } from 'vue'
import type { DueChip, FilterRule, Id, Page, ViewDef } from '~/domain/types'
import { useDataStore } from '~/stores/data'
import { collects, doneChoice, DUE_CHIPS } from '~/domain/collect'
import { optionColor } from '~/domain/props'
import { filterRecords } from '~/domain/views'
import { plural } from '~/domain/text'
import OptionPill from '../common/OptionPill.vue'

type FilterField = { kind: 'select', id: Id } | { kind: 'due' | 'done' }
const props = defineProps<{ page: Page, view: ViewDef, field: FilterField | null }>()
const emit = defineEmits<{ open: [field: FilterField], close: [] }>()
const data = useDataStore()
const SORTS = [
  { label: 'Вручную', value: 'manual' },
  { label: 'По сроку', value: 'due' },
  { label: 'По названию', value: 'name' },
  { label: 'Сначала новые', value: 'created' },
  { label: 'По изменению', value: 'updated' }
]

function patch(p: Partial<ViewDef>) {
  const page = data.pages[props.page.id]
  if (page) data.updatePage(page.id, { views: page.views.map(v => v.id === props.view.id ? { ...v, ...p } : v) })
}
const sort = computed({ get: () => props.view.sort, set: (value: ViewDef['sort']) => patch({ sort: value }) })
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
const orphanFields = computed(() => Object.entries(selections.value).filter(([id, values]) => values.length && !selectProps.value.some(p => p.id === id)))
const filterCount = computed(() => Object.values(selections.value).filter(values => values.length).length + Number(dues.value.length > 0) + Number(!!props.view.asking))
const fieldId = computed(() => props.field?.kind === 'select' ? props.field.id : '')
const property = computed(() => selectProps.value.find(p => p.id === fieldId.value))
const choices = computed(() => selections.value[fieldId.value] ?? [])
const staleChoices = computed(() => choices.value.filter(id => !property.value?.options?.some(o => o.id === id)))
const dueWords = computed(() => DUE_CHIPS.filter(c => dues.value.includes(c.key)).map(c => c.label).join(', ') || 'Любой')
const source = computed(() => collects(props.view)
  ? data.liveRecords.filter(r => props.view.from !== 'pick' || props.view.pages?.includes(r.pageId))
  : data.recordsOf(props.page.id))
const dueCounts = computed(() => Object.fromEntries(DUE_CHIPS.map(c => [c.key,
  filterRecords(source.value, { ...props.view, dues: [c.key] }, data.leaving).length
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
  for (const row of filterRecords(source.value, { ...props.view, selectFilters }, data.leaving)) {
    const value = row.values[fieldId.value]
    if (typeof value === 'string') counts[value] = (counts[value] ?? 0) + 1
  }
  return counts
})
function resetFilters() {
  patch({ selectFilters: {}, dues: [], asking: false })
}
</script>

<template>
  <div class="flex flex-col px-2 pb-2 text-15 lg:text-sm">
    <template v-if="!field">
      <div
        v-if="filterCount"
        class="flex items-center justify-between px-2.5 pb-1 text-13 text-toned"
      >
        <span>{{ filterCount }} {{ plural(filterCount, ['фильтр', 'фильтра', 'фильтров']) }}</span>
        <button
          type="button"
          class="hit-44 relative cursor-pointer text-accent-ink hover:underline"
          @click="resetFilters"
        >
          Сбросить
        </button>
      </div>
      <p class="px-2.5 pt-1 pb-1.5 text-cap text-toned">
        Сортировка
      </p>
      <div
        v-if="collects(view)"
        class="flex min-h-10 items-center px-2.5 text-toned"
        role="group"
        aria-label="Сортировка: По сроку"
        aria-disabled="true"
      >
        По сроку
      </div>
      <label
        v-else
        class="flex min-h-10 items-center"
      >
        <span class="sr-only">Сортировка</span>
        <USelect
          v-model="sort"
          :items="SORTS"
          variant="ghost"
          :ui="{ base: 'px-2.5' }"
          class="w-full"
        />
      </label>
      <p class="px-2.5 pt-3.5 pb-1 text-cap text-toned">
        Фильтр
      </p>
      <button
        v-if="hasDone"
        type="button"
        class="flex min-h-10.5 w-full cursor-pointer items-center gap-3 rounded-item px-2.5 text-left transition-colors hover:bg-hover active:bg-pressed lg:min-h-9.5"
        @click="emit('open', { kind: 'done' })"
      >
        <span class="flex-1 text-highlighted">{{ shop ? 'Куплено' : 'Сделано' }}</span>
        <span class="text-toned">{{ dones.find(d => d.value === done)?.label }}</span>
        <UIcon
          name="i-lucide-chevron-right"
          class="size-4 shrink-0 text-dimmed"
        />
      </button>
      <button
        v-for="p in selectProps"
        :key="p.id"
        type="button"
        class="flex min-h-10.5 w-full cursor-pointer items-center gap-3 rounded-item px-2.5 text-left transition-colors hover:bg-hover active:bg-pressed lg:min-h-9.5"
        @click="emit('open', { kind: 'select', id: p.id })"
      >
        <span class="flex-1 text-highlighted">{{ p.name }}</span>
        <span class="min-w-0 truncate text-toned">{{ selectionWords(p.id) }}</span>
        <UIcon
          name="i-lucide-chevron-right"
          class="size-4 shrink-0 text-dimmed"
        />
      </button>
      <button
        v-for="[id] in orphanFields"
        :key="id"
        type="button"
        class="flex min-h-10.5 w-full cursor-pointer items-center gap-3 rounded-item px-2.5 text-left text-toned transition-colors hover:bg-hover active:bg-pressed lg:min-h-9.5"
        @click="emit('open', { kind: 'select', id })"
      >
        <span class="flex-1">Удалённое свойство: {{ id }}</span>
        <UIcon
          name="i-lucide-chevron-right"
          class="size-4 shrink-0 text-dimmed"
        />
      </button>
      <button
        type="button"
        class="flex min-h-10.5 w-full cursor-pointer items-center gap-3 rounded-item px-2.5 text-left transition-colors hover:bg-hover active:bg-pressed lg:min-h-9.5"
        @click="emit('open', { kind: 'due' })"
      >
        <span class="flex-1 text-highlighted">Срок</span>
        <span class="min-w-0 truncate text-toned">{{ dueWords }}</span>
        <UIcon
          name="i-lucide-chevron-right"
          class="size-4 shrink-0 text-dimmed"
        />
      </button>
      <button
        v-if="page.kind === 'inbox' || collects(view) || view.asking"
        type="button"
        role="checkbox"
        :aria-checked="!!view.asking"
        class="flex min-h-10.5 w-full cursor-pointer items-center gap-3 rounded-item px-2.5 text-left text-highlighted transition-colors hover:bg-hover active:bg-pressed lg:min-h-9.5"
        @click="patch({ asking: !view.asking })"
      >
        <span class="flex-1">Ждут уточнения</span>
        <UIcon
          v-if="view.asking"
          name="i-lucide-check"
          class="size-4 shrink-0 text-accent-ink"
        />
      </button>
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
