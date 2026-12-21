<script setup lang="ts">
// Live interactive read-only preview of a built-in or user page template.
// Uses Cerulean's exact tokens (light & dark), clickable view tabs, OptionPill, and real formatting helpers
// without touching IndexedDB or mounting heavy editors.
import { computed, ref, watch } from 'vue'
import type { Id, PageColor, PropDef, Rec, ViewDef } from '~/domain/types'
import type { TemplatePreviewData } from '~/domain/templateCatalog'
import { bodyOf, docText, isEmptyDoc } from '~/domain/body'
import { addDays, dayKey, formatDue, isOverdue } from '~/domain/dates'
import { formatRecordProp, optionColor } from '~/domain/props'
import { count, RECORD_FORMS } from '~/domain/text'
import OptionPill from '../common/OptionPill.vue'
import CheckBox from '../common/CheckBox.vue'

const props = defineProps<{
  preview: TemplatePreviewData
}>()

const activeIndex = ref(0)
watch(() => props.preview.key, () => {
  activeIndex.value = 0
})

const now = computed(() => Date.now())
const views = computed(() => props.preview.visibleViews)
const activeView = computed<ViewDef | undefined>(() => views.value[activeIndex.value] ?? views.value[0])
const page = computed(() => props.preview.page)
const records = computed(() => props.preview.records)

const notePreview = computed(() => {
  const body = bodyOf(page.value)
  if (isEmptyDoc(body)) return ''
  return docText(body).replace(/\s+/g, ' ').trim()
})

const propById = computed(() => new Map(page.value.props.map(p => [p.id, p])))

function propOf(id: Id): PropDef | undefined {
  return propById.value.get(id)
}

function selectPill(prop: PropDef, rec: Rec): { name: string, color: PageColor } | null {
  if (prop.type !== 'select' || !prop.options?.length) return null
  const val = rec.values[prop.id]
  if (typeof val !== 'string') return null
  const opt = prop.options.find(o => o.id === val)
  if (!opt) return null
  return { name: opt.name, color: optionColor(prop.options, opt) }
}

function subSummary(recId: Id): string {
  const subs = props.preview.subitems[recId]
  if (!subs?.length) return ''
  const done = subs.filter(s => s.done).length
  return `${done}/${subs.length}`
}

/** Right-side chips shown on a list/board row for the active view (skips the active groupBy property). */
function rowChips(view: ViewDef, rec: Rec): { key: string, kind: 'select' | 'due' | 'text' | 'check', label: string, color?: PageColor, warn?: boolean }[] {
  const out: { key: string, kind: 'select' | 'due' | 'text' | 'check', label: string, color?: PageColor, warn?: boolean }[] = []
  for (const field of view.shown) {
    if (field === 'note' || field === view.groupBy) continue
    if (field === 'due') {
      if (rec.due) {
        out.push({
          key: 'due',
          kind: 'due',
          label: formatDue(rec.due, now.value),
          warn: isOverdue(rec.due, now.value)
        })
      }
      continue
    }
    const prop = propOf(field)
    if (!prop) continue
    if (prop.type === 'select') {
      const pill = selectPill(prop, rec)
      if (pill) out.push({ key: prop.id, kind: 'select', label: pill.name, color: pill.color })
    } else if (prop.type === 'checkbox') {
      if (rec.values[prop.id] === true) out.push({ key: prop.id, kind: 'check', label: prop.name })
    } else {
      const formatted = formatRecordProp(prop, rec, now.value)
      if (formatted) out.push({ key: prop.id, kind: 'text', label: formatted })
    }
  }
  return out
}

/** Grouped rows for a list view when `view.groupBy` points at a select property. */
const listGroups = computed(() => {
  const view = activeView.value
  if (!view || view.layout !== 'list') return []
  const groupProp = view.groupBy && view.groupBy !== 'due' ? propOf(view.groupBy) : undefined
  if (!groupProp || groupProp.type !== 'select' || !groupProp.options?.length) {
    return [{ key: 'all', title: '', color: null as PageColor | null, rows: records.value }]
  }
  const options = groupProp.options
  const groups = options.map(opt => ({
    key: opt.id,
    title: opt.name,
    color: optionColor(options, opt),
    rows: records.value.filter(r => r.values[groupProp.id] === opt.id)
  }))
  const ungrouped = records.value.filter(r => !options.some(o => o.id === r.values[groupProp.id]))
  const nonEmpty = groups.filter(g => g.rows.length)
  if (ungrouped.length) nonEmpty.push({ key: 'none', title: 'Без значения', color: 'gray' as PageColor, rows: ungrouped })
  return nonEmpty.length ? nonEmpty : groups.slice(0, 3)
})

/** Board columns derived from `view.groupBy` (or first select prop). */
const boardColumns = computed(() => {
  const view = activeView.value
  if (!view || view.layout !== 'board') return []
  const prop = (view.groupBy && view.groupBy !== 'due' ? propOf(view.groupBy) : undefined)
    ?? page.value.props.find(p => p.type === 'select')
  if (!prop?.options?.length) {
    return [{ key: 'all', title: 'Записи', color: 'gray' as PageColor, rows: records.value }]
  }
  const options = prop.options
  return options.map(opt => ({
    key: opt.id,
    title: opt.name,
    color: optionColor(options, opt),
    rows: records.value.filter(r => r.values[prop.id] === opt.id)
  }))
})

/** Table columns for the active table view. */
const tableColumns = computed(() => {
  const view = activeView.value
  if (!view || view.layout !== 'table') return []
  const hidden = new Set(view.hiddenCols ?? [])
  const cols: { key: string, label: string, prop?: PropDef, isDue?: boolean }[] = []
  const keys = view.shown.length ? view.shown : page.value.props.map(p => p.id)
  for (const k of keys) {
    if (k === 'note' || hidden.has(k)) continue
    if (k === 'due') {
      cols.push({ key: 'due', label: 'Срок', isDue: true })
      continue
    }
    const prop = propOf(k)
    if (prop) cols.push({ key: prop.id, label: prop.name, prop })
  }
  return cols
})

/** Formatted summary metric (sum or avg) when `view.summary` is enabled. */
const summaryText = computed(() => {
  const view = activeView.value
  if (!view?.summary) return null
  const prop = propOf(view.summary.propId)
  if (!prop || prop.type !== 'number') return null
  const nums = records.value
    .map(r => r.values[prop.id])
    .filter((v): v is number => typeof v === 'number' && Number.isFinite(v))
  if (!nums.length) return null
  const total = nums.reduce((a, b) => a + b, 0)
  const val = view.summary.op === 'avg' ? Math.round((total / nums.length) * 10) / 10 : total
  const formatted = val.toLocaleString('ru-RU')
  const unit = prop.unit ? ` ${prop.unit}` : ''
  return {
    propId: prop.id,
    label: view.summary.op === 'avg' ? 'Среднее' : 'Итого',
    value: `${formatted}${unit}`
  }
})

/** 7-day strip starting today for Calendar preview. */
const calendarDays = computed(() => {
  const start = dayKey(now.value)
  const weekdays = ['Вс', 'Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб']
  return Array.from({ length: 7 }, (_, offset) => {
    const key = addDays(start, offset)
    const [y, m, d] = key.split('-').map(Number)
    const dt = new Date(y!, m! - 1, d!)
    const dayRows = records.value.filter(r => r.due?.date === key)
    return {
      key,
      weekday: weekdays[dt.getDay()]!,
      day: d!,
      isToday: offset === 0,
      rows: dayRows
    }
  })
})

const footerNote = computed(() => {
  if (props.preview.sampleOnly) return 'Примеры показаны только для превью — новая страница создастся пустой'
  if (props.preview.createdCount > 0) return `Создастся с ${count(props.preview.createdCount, RECORD_FORMS)}`
  return 'Пустая структура — виды и свойства уже настроены'
})
</script>

<template>
  <div
    class="flex flex-col gap-3"
    data-template-preview
  >
    <!-- Clickable view tabs (matches PageView tab strip) -->
    <div
      v-if="views.length > 1"
      class="no-scrollbar flex items-center gap-1 overflow-x-auto overflow-y-hidden overscroll-x-contain border-b border-line pb-px"
      role="tablist"
      aria-label="Виды в превью"
    >
      <button
        v-for="(v, idx) in views"
        :key="v.id"
        type="button"
        role="tab"
        :aria-selected="idx === activeIndex"
        class="relative inline-flex h-11 shrink-0 cursor-pointer items-center gap-1.5 rounded-t-item px-2.5 text-13 whitespace-nowrap transition-colors lg:h-9"
        :class="idx === activeIndex ? 'font-medium text-highlighted' : 'text-toned hover:text-highlighted'"
        @click="activeIndex = idx"
      >
        <UIcon
          :name="v.layout === 'board' ? 'i-lucide-columns-3' : v.layout === 'table' ? 'i-lucide-table-2' : v.layout === 'calendar' ? 'i-lucide-calendar' : 'i-lucide-list'"
          class="size-3.5 shrink-0"
        />
        <span>{{ v.name }}</span>
        <span
          v-if="idx === activeIndex"
          class="pointer-events-none absolute right-2 bottom-0 left-2 h-0.5 rounded-full bg-accent"
          aria-hidden="true"
        />
      </button>
    </div>

    <!-- Page note excerpt (when template carries a page body) -->
    <div
      v-if="notePreview"
      class="flex items-start gap-2 rounded-item border border-line bg-card px-3 py-2 text-13 leading-snug text-default"
    >
      <UIcon
        name="i-cer-note"
        class="mt-0.5 size-3.5 shrink-0 text-toned"
      />
      <p class="line-clamp-2 min-w-0 flex-1">
        {{ notePreview }}
      </p>
    </div>

    <!-- Active view preview surface -->
    <div
      v-if="activeView"
      class="overflow-hidden rounded-card border border-line bg-card p-2.5"
    >
      <!-- LIST LAYOUT -->
      <template v-if="activeView.layout === 'list'">
        <div
          v-if="records.length"
          class="flex flex-col gap-2.5"
        >
          <div
            v-for="group in listGroups"
            :key="group.key"
            class="flex flex-col"
          >
            <div
              v-if="group.title"
              class="mb-1 flex items-center gap-1.5 px-1"
            >
              <OptionPill
                v-if="group.color"
                :name="group.title"
                :color="group.color"
              />
              <span
                v-else
                class="text-cap font-medium text-toned"
              >{{ group.title }}</span>
              <span class="text-caption text-dimmed">{{ group.rows.length }}</span>
            </div>
            <ul class="divide-y divide-line">
              <li
                v-for="rec in group.rows"
                :key="rec.id"
                class="flex min-h-9.5 items-center gap-2.5 px-1 py-1.5"
              >
                <span
                  v-if="page.hasDone"
                  class="size-4 shrink-0 rounded-full border-[1.5px] border-ring"
                  aria-hidden="true"
                />
                <span
                  v-else
                  class="size-1.5 shrink-0 rounded-full bg-faint"
                  aria-hidden="true"
                />
                <div class="min-w-0 flex-1">
                  <div class="truncate text-sm text-highlighted">
                    {{ rec.text }}
                  </div>
                  <div
                    v-if="rec.note || subSummary(rec.id)"
                    class="mt-0.5 flex items-center gap-2 text-caption text-toned"
                  >
                    <span
                      v-if="subSummary(rec.id)"
                      class="inline-flex items-center gap-0.5"
                    >
                      <UIcon
                        name="i-lucide-corner-down-right"
                        class="size-3"
                      />{{ subSummary(rec.id) }}
                    </span>
                    <span
                      v-if="rec.note"
                      class="truncate"
                    >{{ rec.note }}</span>
                  </div>
                </div>
                <div
                  v-if="rowChips(activeView, rec).length"
                  class="flex max-w-[52%] shrink-0 flex-wrap items-center justify-end gap-1"
                >
                  <template
                    v-for="chip in rowChips(activeView, rec)"
                    :key="chip.key"
                  >
                    <OptionPill
                      v-if="chip.kind === 'select' && chip.color"
                      :name="chip.label"
                      :color="chip.color"
                    />
                    <span
                      v-else-if="chip.kind === 'due'"
                      class="text-caption whitespace-nowrap"
                      :class="chip.warn ? 'font-medium text-warn-ink' : 'text-accent-ink'"
                    >{{ chip.label }}</span>
                    <span
                      v-else-if="chip.kind === 'check'"
                      class="inline-flex items-center gap-0.5 rounded-opt bg-chip-elev px-1.5 py-0.5 text-caption text-toned"
                    >
                      <UIcon
                        name="i-lucide-check"
                        class="size-3 text-accent-ink"
                      />{{ chip.label }}
                    </span>
                    <span
                      v-else
                      class="text-caption whitespace-nowrap text-toned tabular-nums"
                    >{{ chip.label }}</span>
                  </template>
                </div>
              </li>
            </ul>
          </div>
          <div
            v-if="summaryText"
            class="flex items-center justify-between border-t border-line px-1 pt-2 text-13"
          >
            <span class="text-toned">{{ summaryText.label }}</span>
            <span class="font-medium text-highlighted tabular-nums">{{ summaryText.value }}</span>
          </div>
        </div>
        <div
          v-else
          class="flex flex-col items-center gap-1.5 py-5 text-center"
        >
          <span class="text-13 text-toned">Список готов к записям</span>
          <div
            v-if="page.props.length"
            class="flex flex-wrap justify-center gap-1"
          >
            <span
              v-for="pr in page.props"
              :key="pr.id"
              class="rounded-opt bg-chip-elev px-2 py-0.5 text-caption text-toned"
            >{{ pr.name }}</span>
          </div>
        </div>
      </template>

      <!-- BOARD LAYOUT -->
      <template v-else-if="activeView.layout === 'board'">
        <div class="flex gap-2 overflow-x-auto overflow-y-hidden overscroll-x-contain pb-1">
          <div
            v-for="col in boardColumns"
            :key="col.key"
            class="flex w-44 shrink-0 flex-col gap-1.5 rounded-item border border-line bg-elev p-2"
          >
            <div class="flex items-center justify-between gap-1">
              <OptionPill
                :name="col.title"
                :color="col.color"
              />
              <span class="text-caption text-dimmed">{{ col.rows.length }}</span>
            </div>
            <div
              v-for="rec in col.rows"
              :key="rec.id"
              class="flex flex-col gap-1.5 rounded-item border border-line bg-canvas p-2"
            >
              <span class="line-clamp-2 text-13 leading-snug text-highlighted">{{ rec.text }}</span>
              <div
                v-if="rowChips(activeView, rec).length || subSummary(rec.id)"
                class="flex flex-wrap items-center gap-1"
              >
                <template
                  v-for="chip in rowChips(activeView, rec)"
                  :key="chip.key"
                >
                  <OptionPill
                    v-if="chip.kind === 'select' && chip.color"
                    :name="chip.label"
                    :color="chip.color"
                  />
                  <span
                    v-else-if="chip.kind === 'due'"
                    class="text-11 whitespace-nowrap"
                    :class="chip.warn ? 'font-medium text-warn-ink' : 'text-accent-ink'"
                  >{{ chip.label }}</span>
                  <span
                    v-else
                    class="text-11 whitespace-nowrap text-toned tabular-nums"
                  >{{ chip.label }}</span>
                </template>
                <span
                  v-if="subSummary(rec.id)"
                  class="inline-flex items-center gap-0.5 text-11 text-toned"
                >
                  <UIcon
                    name="i-lucide-corner-down-right"
                    class="size-3"
                  />{{ subSummary(rec.id) }}
                </span>
              </div>
            </div>
            <div
              v-if="!col.rows.length"
              class="rounded-item border border-dashed border-line py-3 text-center text-caption text-dimmed"
            >
              Пусто
            </div>
          </div>
        </div>
      </template>

      <!-- TABLE LAYOUT -->
      <template v-else-if="activeView.layout === 'table'">
        <div class="overflow-x-auto overflow-y-hidden overscroll-x-contain">
          <table class="w-full min-w-105 border-collapse text-left text-13">
            <thead>
              <tr class="border-b border-line text-caption font-medium text-toned">
                <th class="py-1.5 pr-3 pl-1 font-medium">
                  Название
                </th>
                <th
                  v-for="col in tableColumns"
                  :key="col.key"
                  class="px-2 py-1.5 font-medium whitespace-nowrap"
                >
                  {{ col.label }}
                </th>
              </tr>
            </thead>
            <tbody class="divide-y divide-line">
              <tr
                v-for="rec in records"
                :key="rec.id"
              >
                <td class="max-w-44 truncate py-1.5 pr-3 pl-1 text-highlighted">
                  {{ rec.text }}
                </td>
                <td
                  v-for="col in tableColumns"
                  :key="col.key"
                  class="px-2 py-1.5 whitespace-nowrap"
                >
                  <template v-if="col.isDue">
                    <span
                      v-if="rec.due"
                      class="text-caption"
                      :class="isOverdue(rec.due, now) ? 'font-medium text-warn-ink' : 'text-accent-ink'"
                    >{{ formatDue(rec.due, now) }}</span>
                    <span
                      v-else
                      class="text-dimmed"
                    >—</span>
                  </template>
                  <template v-else-if="col.prop?.type === 'select'">
                    <OptionPill
                      v-if="selectPill(col.prop, rec)"
                      :name="selectPill(col.prop, rec)!.name"
                      :color="selectPill(col.prop, rec)!.color"
                    />
                    <span
                      v-else
                      class="text-dimmed"
                    >—</span>
                  </template>
                  <template v-else-if="col.prop?.type === 'checkbox'">
                    <CheckBox
                      :checked="rec.values[col.prop.id] === true"
                      size="sm"
                      static
                    />
                  </template>
                  <template v-else-if="col.prop">
                    <span class="text-toned tabular-nums">{{ formatRecordProp(col.prop, rec, now) || '—' }}</span>
                  </template>
                </td>
              </tr>
              <tr v-if="!records.length">
                <td
                  :colspan="tableColumns.length + 1"
                  class="py-4 text-center text-caption text-dimmed"
                >
                  Колонки таблицы готовы к заполнению
                </td>
              </tr>
            </tbody>
            <tfoot v-if="summaryText">
              <tr class="border-t border-line font-medium">
                <td class="py-1.5 pr-3 pl-1 text-toned">
                  {{ summaryText.label }}
                </td>
                <td
                  v-for="col in tableColumns"
                  :key="col.key"
                  class="px-2 py-1.5 whitespace-nowrap text-highlighted tabular-nums"
                >
                  {{ col.key === summaryText.propId ? summaryText.value : '' }}
                </td>
              </tr>
            </tfoot>
          </table>
        </div>
      </template>

      <!-- CALENDAR LAYOUT -->
      <template v-else>
        <div class="flex flex-col gap-2.5">
          <div class="grid grid-cols-7 gap-1">
            <div
              v-for="d in calendarDays"
              :key="d.key"
              class="flex flex-col items-center gap-1 rounded-item border py-1.5 text-center"
              :class="d.isToday ? 'border-accent/40 bg-accent-soft' : 'border-line bg-elev'"
            >
              <span class="text-11 text-toned">{{ d.weekday }}</span>
              <span
                class="text-13 tabular-nums"
                :class="d.isToday ? 'font-semibold text-accent-ink' : 'text-highlighted'"
              >{{ d.day }}</span>
              <span
                class="size-1.5 rounded-full"
                :class="d.rows.length ? 'bg-accent' : 'opacity-0'"
                aria-hidden="true"
              />
            </div>
          </div>
          <ul
            v-if="records.length"
            class="divide-y divide-line"
          >
            <li
              v-for="rec in records"
              :key="rec.id"
              class="flex min-h-8.5 items-center justify-between gap-2 px-1 py-1 text-13"
            >
              <span class="truncate text-highlighted">{{ rec.text }}</span>
              <span
                v-if="rec.due"
                class="shrink-0 text-caption whitespace-nowrap text-accent-ink"
              >{{ formatDue(rec.due, now) }}</span>
            </li>
          </ul>
          <p
            v-else
            class="py-3 text-center text-caption text-dimmed"
          >
            Записи со сроком появятся по дням месяца
          </p>
        </div>
      </template>
    </div>

    <!-- Quiet footer note explaining empty vs pre-populated creation -->
    <p
      class="text-caption text-toned"
      data-template-preview-note
    >
      {{ footerNote }}
    </p>
  </div>
</template>
