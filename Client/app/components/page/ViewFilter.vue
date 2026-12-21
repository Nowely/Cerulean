<script setup lang="ts">
// Universal Notion-style Filter & Sort sheet: supports sorting by built-ins or ANY property with ↑/↓ direction,
// and filtering by Сделано, Срок, Выбор, and every custom/system property type (checkbox, number, text, url, date, created, updated).
import { computed, ref, watch } from 'vue'
import type { DueChip, FilterRule, Id, Page, ViewDef } from '~/domain/types'
import { useDataStore } from '~/stores/data'
import { collects, doneChoice, DUE_CHIPS } from '~/domain/collect'
import { isNorm, optionColor } from '~/domain/props'
import OptionPill from '../common/OptionPill.vue'
import ViewFilterOverview from './ViewFilterOverview.vue'
import ViewFilterProp from './ViewFilterProp.vue'
import {
  countDueBuckets, countSelectChoices, doneFilter, dueFilterWords, filterSortItems,
  propFilter, resetFilters, setSelectChoicesPatch, sortPatch, toggleDuePatch,
  toggleSelectChoicePatch, viewFilters, viewSort, type FilterField
} from './viewFilterModel'

const props = defineProps<{ page: Page, view: ViewDef, field: FilterField | null }>()
const emit = defineEmits<{ open: [field: FilterField] }>()
const data = useDataStore()

function patch(p: Partial<ViewDef>) {
  data.updateView(props.page.id, props.view.id, p)
}

// ---------- Universal sorting (built-ins + any property + direction) ----------

const collecting = computed(() => collects(props.view))
const sortItems = computed(() => filterSortItems(props.page, collecting.value))
const sort = computed(() => viewSort(props.page, props.view))
const sortKey = computed({
  get: () => sort.value.key,
  set: (v: string) => patch(sortPatch(props.page, v))
})
const isSorted = computed(() => sortKey.value !== 'manual')
function toggleDir() {
  patch({ sortDir: sort.value.dir === 'asc' ? 'desc' : 'asc' })
}

// ---------- Filters ----------

const dues = computed(() => props.view.dues ?? [])
const dueWords = computed(() => dueFilterWords(dues.value))
function toggleDue(key: DueChip) {
  patch(toggleDuePatch(dues.value, key))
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
const doneLabel = computed(() => dones.value.find(d => d.value === done.value)?.label)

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

function setPropRule(id: Id, rule: FilterRule | null) {
  patch(propFilter(props.page, props.view, id, rule))
}

const fieldId = computed(() => (props.field?.kind === 'select' || props.field?.kind === 'prop') ? props.field.id : '')
const activeProp = computed(() => props.page.props.find(p => p.id === fieldId.value))
const property = computed(() => activeProp.value?.type === 'select' ? activeProp.value : undefined)
const activeRule = computed(() => filters.value.rules.get(fieldId.value))

const choices = computed(() => selections.value[fieldId.value] ?? [])
const staleChoices = computed(() => choices.value.filter(id => !property.value?.options?.some(o => o.id === id)))
const source = computed(() => collects(props.view)
  ? data.liveRecords.filter(r => props.view.from !== 'pick' || props.view.pages?.includes(r.pageId))
  : data.recordsOf(props.page.id))
const dueCounts = computed(() => props.field?.kind === 'due'
  ? countDueBuckets(source.value, props.view, data.leaving, props.page, Date.now())
  : {} as Record<DueChip, number>)
const choiceCounts = computed(() => props.field?.kind === 'select' && fieldId.value
  ? countSelectChoices(source.value, props.view, fieldId.value, data.leaving, props.page, Date.now())
  : {} as Record<Id, number>)

function clearChoices() {
  patch(setSelectChoicesPatch(selections.value, fieldId.value, []))
}
function toggleChoice(id: Id) {
  patch(toggleSelectChoicePatch(selections.value, fieldId.value, id))
}
</script>

<template>
  <div class="flex flex-col px-1.5 pb-1.5 text-sm">
    <ViewFilterOverview
      v-if="!field"
      v-model:query="propQuery"
      :view="view"
      :sort="sort"
      :is-sorted="isSorted"
      :filters="filters"
      :has-done="hasDone"
      :shop="shop"
      :done-label="doneLabel"
      :dues="dues"
      :due-words="dueWords"
      :selections="selections"
      :select-props="selectProps"
      :other-props="otherProps"
      :orphan-fields="orphanFields"
      @open="emit('open', $event)"
      @reset="patch(resetFilters(page, view))"
      @toggle-dir="toggleDir"
    />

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
          @click="clearChoices"
        >
          Очистить выбор
        </button>
      </div>
    </template>

    <ViewFilterProp
      v-else-if="field.kind === 'prop'"
      :view="view"
      :field-id="fieldId"
      :active-prop="activeProp"
      :active-rule="activeRule"
      @set-rule="setPropRule"
    />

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
  </div>
</template>
