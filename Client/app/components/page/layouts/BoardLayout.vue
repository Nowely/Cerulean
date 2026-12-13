<script setup lang="ts">
// Доска. A wide kanban does not fit a phone, so a phone shows one column at a time with a stage strip;
// desktop keeps the columns. Cards show independent due dates + inline-editable properties across all 8 types,
// support per-column adding on desktop (and active-stage capture via FlowField on phone), and expose full
// card actions in «⋯».
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import type { Id, Page, PageColor, PropDef, Rec, ViewDef } from '~/domain/types'
import { useDataStore } from '~/stores/data'
import { useNow } from '~/composables/useNow'
import { useScreen } from '~/composables/useScreen'
import { useNotify } from '~/composables/useNotify'
import { usePeek } from '~/composables/usePeek'
import { usePropSheets } from '~/composables/usePropSheets'
import { useToggleDone } from '~/composables/useToggleDone'
import { useRecordActions } from '~/composables/useRecordActions'
import { useTemplates } from '~/composables/useTemplates'
import { useBoardStage } from '~/composables/useBoardStage'
import { filterRecords, noValueLabel, sortRecords } from '~/domain/views'
import { nb } from '~/domain/text'
import { recordSummary } from '~/domain/summary'
import { isNorm, optionColor } from '~/domain/props'
import { departmentProp } from '~/domain/departmentMemory'
import RecordMark from '../../common/RecordMark.vue'
import OptionPill from '../../common/OptionPill.vue'
import AddRow from '../../common/AddRow.vue'
import ActionMenu, { type MenuItem } from '../../overlay/ActionMenu.vue'
import DueButton from '../../record/DueButton.vue'
import InlinePropChip from '../../record/InlinePropChip.vue'

const props = withDefaults(defineProps<{
  page: Page
  view: ViewDef
  records: Rec[]
  readonly?: boolean
  canAdd?: boolean
  selecting?: boolean
  selectedIds?: Set<Id>
}>(), { canAdd: true, selecting: false, selectedIds: undefined })
const emit = defineEmits<{
  'open': [rec: Rec]
  'add': [text: string, values?: Rec['values']]
  'start-select': [id: Id]
  'toggle-select': [id: Id, shiftKey: boolean]
  'visible-ids': [ids: Id[]]
}>()
const data = useDataStore()
const now = useNow()
const { isDesktop } = useScreen()
const notify = useNotify()
const peek = usePeek()
const propSheets = usePropSheets()
const toggleRec = useToggleDone()
const actions = useRecordActions()
const templates = useTemplates()

function toggle(rec: Rec) {
  toggleRec(rec, { page: props.page, view: props.view, readonly: props.readonly, purchase: true })
}

const prop = computed<PropDef | undefined>(() => {
  const chosen = props.page.props.find(p => p.id === props.view.groupBy && p.type === 'select')
  return chosen ?? props.page.props.find(p => p.type === 'select')
})
/** The column a phone shows */
const stage = ref<string | null>(null)
const columns = computed(() => {
  if (!prop.value) return []
  const list = sortRecords(
    filterRecords(props.records, props.view, data.leaving, now.value, props.page),
    props.view.sort,
    { page: props.page, propId: props.view.sortProp, dir: props.view.sortDir }
  )
  const opts = prop.value.options ?? []
  // A column of an option is named by its pill (v23); «Без статуса» stays plain text
  const cols = opts.map(o => ({ id: o.id, name: o.name, color: optionColor(opts, o) as PageColor | null, records: list.filter(r => r.values[prop.value!.id] === o.id) }))
  const none = list.filter(r => !opts.some(o => o.id === r.values[prop.value!.id]))
  // «Без статуса» shows while something has no value, and on a phone while it is the open column, even emptied
  return none.length || (stage.value === 'none' && !isDesktop.value) ? [{ id: 'none', name: noValueLabel(prop.value), color: null, records: none }, ...cols] : cols
})
// The open column stays put after a move, even when it is left empty (G7); only a column that goes away
// (a deleted option) gives its place to the first one with cards
watch(columns, (c) => {
  if (!c.some(x => x.id === stage.value)) stage.value = (c.find(x => x.records.length) ?? c[0])?.id ?? null
}, { immediate: true })

// Keep FlowField aware of the active stage on phone (and when viewing a board) so new notes land in this column
const boardAim = useBoardStage()
watch([() => props.page.id, prop, stage, () => props.readonly, isDesktop], ([pageId, p, col, ro, desk]) => {
  if (ro || !p || desk) {
    if (boardAim.value?.pageId === pageId) boardAim.value = null
    return
  }
  boardAim.value = { pageId, propId: p.id, optionId: !col || col === 'none' ? null : col }
}, { immediate: true })
onBeforeUnmount(() => {
  if (boardAim.value?.pageId === props.page.id) boardAim.value = null
})

const shown = computed(() => isDesktop.value ? columns.value : columns.value.filter(c => c.id === stage.value))

/** Shown custom properties (excluding the grouping select column itself and stock norms) */
const shownProps = computed(() => {
  const out: PropDef[] = []
  for (const key of props.view.shown) {
    if (key === 'due' || key === 'note') continue
    const p = props.page.props.find(x => x.id === key)
    if (!p || p.id === prop.value?.id || isNorm(props.page, p)) continue
    out.push(p)
  }
  return out
})

/** Subitems progress summary (independent of due date so subitems never hide the deadline) */
function subsOf(r: Rec): string | null {
  const subs = data.subitemsOf(r.id)
  if (!subs.length) return null
  const s = recordSummary(subs, now.value)
  return s.names ? `${s.lead} · ${s.names}` : s.lead
}

function moveTo(rec: Rec, colId: string) {
  const p = prop.value
  const col = columns.value.find(c => c.id === colId)
  if (!p || !col) return
  const before = rec.values[p.id] ?? null
  const next = colId === 'none' ? null : colId
  data.updateRecord(rec.id, { values: { ...rec.values, [p.id]: next } })
  const undoDepartment = data.teachDepartment(rec.id, p.id, before, next)
  const ownPage = data.pages[rec.pageId]
  const departmentVersion = ownPage && departmentProp(ownPage)?.id === p.id ? { stamp: ownPage.updatedAt } : undefined
  notify(`${rec.text} → ${col.name}`, {
    label: 'Отменить',
    run: () => {
      const cur = data.records[rec.id]
      if (cur && cur.values[p.id] === next && (!departmentVersion || data.pages[cur.pageId]?.updatedAt === departmentVersion.stamp)) {
        data.updateRecord(rec.id, { values: { ...cur.values, [p.id]: before } })
        undoDepartment?.()
      }
    }
  }, 8000)
}
/** «Добавить свойство» without columns: the editor with «Выбор» chosen; the new property becomes this view's columns */
function addProp() {
  const pageId = props.page.id
  const viewId = props.view.id
  propSheets.create(pageId, {
    from: 'board',
    type: 'select',
    onCreate: (p) => {
      data.updateView(pageId, viewId, { groupBy: p.id })
    }
  })
}
const nextOf = (colId: string) => columns.value[columns.value.findIndex(c => c.id === colId) + 1]
watch(() => shown.value.flatMap(c => c.records.map(r => r.id)), ids => emit('visible-ids', ids), { immediate: true })
const menuFor = (rec: Rec, colId: string): MenuItem[][] => {
  const moves = columns.value
    .filter(c => c.id !== colId)
    .map(c => ({ label: `В «${c.name}»`, icon: 'i-lucide-arrow-right', pill: c.color ? { name: c.name, color: c.color } : undefined, onSelect: () => moveTo(rec, c.id) }))
  return [
    [
      { label: 'Открыть', icon: 'i-lucide-panel-right-open', onSelect: () => peek.peek({ kind: 'record', id: rec.id }) },
      ...(props.readonly ? [] : [{ label: 'Выбрать', icon: 'i-lucide-check-square', onSelect: () => emit('start-select', rec.id) }])
    ],
    ...(moves.length ? [moves] : []),
    [
      { label: rec.favorite === null ? 'Добавить в избранное' : 'Убрать из избранного', icon: 'i-lucide-star', onSelect: () => actions.favorite(rec) },
      { label: 'Переместить на другую страницу', icon: 'i-lucide-folder-input', onSelect: () => actions.move([rec.id]) }
    ],
    [
      ...(rec.parentId ? [] : [{ label: 'Сделать шаблоном', icon: 'cer:stamp', onSelect: () => templates.make(rec) }]),
      { label: 'Скопировать текст', icon: 'i-lucide-copy', onSelect: () => actions.copy(rec) }
    ],
    [{ label: 'Удалить', icon: 'i-lucide-trash-2', danger: true, onSelect: () => actions.remove([rec.id]) }]
  ]
}
</script>

<template>
  <div
    v-if="!prop"
    class="mx-5 mt-4 rounded-card bg-card p-4 text-sm text-toned lg:mx-0"
  >
    Для доски нужно свойство «Выбор»: его варианты станут колонками, например «Надо», «В процессе», «Сделано».
    <UButton
      class="mt-3 block"
      aria-haspopup="dialog"
      @click="addProp"
    >
      Добавить свойство
    </UButton>
  </div>
  <div
    v-else-if="!columns.length"
    class="mx-5 mt-4 rounded-card bg-card p-4 text-sm text-toned lg:mx-0"
  >
    У свойства «{{ prop.name }}» пока нет вариантов — добавьте хотя бы один, чтобы появились колонки доски.
    <UButton
      v-if="!readonly"
      class="mt-3 block"
      aria-haspopup="dialog"
      @click="propSheets.edit(page.id, prop.id, { from: 'view' })"
    >
      Добавить варианты
    </UButton>
  </div>
  <div v-else>
    <!-- Stage strip: single flat pill per stage with status dot and count (no nested pill-in-pill) -->
    <div
      v-if="!isDesktop"
      class="flex flex-wrap gap-1.5 px-4 pt-3 pb-1.5"
      role="tablist"
      aria-label="Колонки"
    >
      <button
        v-for="c in columns"
        :key="c.id"
        type="button"
        role="tab"
        :aria-selected="stage === c.id"
        class="inline-flex h-8.5 max-w-full min-w-0 shrink-0 cursor-pointer items-center gap-1.75 rounded-chip px-2.75 text-sm transition-colors"
        :class="stage === c.id ? 'bg-elev font-medium text-highlighted ring-1 ring-inset ring-line2 shadow-card' : 'bg-card text-toned active:bg-pressed'"
        @click="stage = c.id"
      >
        <span
          v-if="c.color"
          class="size-2 shrink-0 rounded-full"
          :style="{ background: `var(--c-${c.color})` }"
          aria-hidden="true"
        />
        <span class="truncate">{{ c.name }}</span>
        <span class="text-13 text-dimmed tabular-nums">{{ c.records.length }}</span>
      </button>
    </div>
    <div class="flex flex-col gap-2 px-4 pt-2 lg:flex-row lg:items-start lg:gap-3 lg:overflow-x-auto lg:px-0 lg:pt-3.5 lg:pb-2">
      <section
        v-for="c in shown"
        :key="c.id"
        class="flex min-w-0 flex-col gap-2 lg:w-68 lg:shrink-0 lg:gap-2 lg:rounded-card lg:bg-card/65 lg:p-2"
        :aria-label="`${c.name}, ${c.records.length}`"
      >
        <h3 class="hidden min-h-6 items-center gap-2 px-1 pb-0.5 text-xs font-medium tracking-wide text-toned lg:flex">
          <OptionPill
            v-if="c.color"
            :name="c.name"
            :color="c.color"
          />
          <template v-else>
            {{ c.name }}
          </template>
          <span class="font-normal text-dimmed tabular-nums">{{ c.records.length }}</span>
        </h3>
        <article
          v-for="r in c.records"
          :key="r.id"
          class="group/card flex min-h-16 flex-wrap items-start rounded-card border py-1 pr-1 shadow-card transition-colors lg:min-h-0 lg:raised lg:p-0"
          :class="selecting && selectedIds?.has(r.id) ? 'border-accent bg-sel ring-1 ring-inset ring-accent' : 'border-line bg-elev'"
        >
          <button
            v-if="selecting"
            type="button"
            role="checkbox"
            :aria-checked="Boolean(selectedIds?.has(r.id))"
            :aria-label="`Выбрать «${r.text}»`"
            class="mt-0.5 flex size-9 shrink-0 cursor-pointer items-center justify-center"
            @click="emit('toggle-select', r.id, $event.shiftKey)"
          >
            <span
              class="flex size-5 items-center justify-center rounded-[5px] border transition-colors"
              :class="selectedIds?.has(r.id) ? 'border-accent bg-accent text-on-accent' : 'border-line2 bg-default'"
            >
              <UIcon
                v-if="selectedIds?.has(r.id)"
                name="i-lucide-check"
                class="size-3.25 stroke-[2.5]"
              />
            </span>
          </button>
          <RecordMark
            v-else
            :rec="r"
            :page="page"
            area="tight"
            class="mt-0.5"
            @toggle="toggle(r)"
          />
          <div class="flex min-w-0 flex-1 flex-col py-1.5 pr-1">
            <button
              type="button"
              class="flex min-h-8 min-w-0 w-full cursor-pointer flex-col justify-center gap-0.5 py-0.5 text-left"
              :aria-label="selecting ? `Выбрать «${r.text}»` : `Открыть «${r.text}»`"
              @click="selecting ? emit('toggle-select', r.id, $event.shiftKey) : emit('open', r)"
            >
              <span
                class="text-base lg:text-15"
                :class="r.done ? 'text-dimmed line-through' : 'text-highlighted'"
              >{{ nb(r.text) }}</span>
              <span
                v-if="subsOf(r)"
                class="text-13 text-toned"
              >{{ subsOf(r) }}</span>
            </button>
            <div
              v-if="r.due || shownProps.length"
              class="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 pt-1 text-13 text-toned"
              :class="{ 'pointer-events-none': selecting }"
            >
              <DueButton
                v-if="r.due"
                :rec="r"
                variant="line"
                :readonly="readonly || selecting"
              />
              <InlinePropChip
                v-for="p in shownProps"
                :key="p.id"
                :page="page"
                :rec="r"
                :prop="p"
                :readonly="readonly || selecting"
              />
            </div>
          </div>
          <span
            v-if="!readonly && !selecting"
            class="order-1 pt-1 lg:pt-1 lg:pr-1 lg:opacity-0 lg:transition-opacity lg:group-hover/card:opacity-100 lg:group-focus-within/card:opacity-100 lg:has-[[aria-expanded=true]]:opacity-100"
          >
            <ActionMenu
              :items="menuFor(r, c.id)"
              :title="r.text"
              :label="`Действия: ${r.text}`"
            />
          </span>
          <!-- The next column by name, on its own row: a phone always shows it, desktop on hover or focus -->
          <div
            v-if="!readonly && !selecting && nextOf(c.id)"
            class="order-2 basis-full pb-1 pl-10 lg:hidden lg:pr-2 lg:pb-2 lg:pl-9 lg:group-hover/card:flex lg:group-focus-within/card:flex"
          >
            <button
              type="button"
              class="hit-44 relative -mt-1.5 inline-flex h-8 cursor-pointer items-center gap-1.5 text-sm font-medium text-accent-ink lg:mt-0 lg:rounded-item lg:bg-btn lg:pr-2.5 lg:pl-3 lg:font-normal lg:text-default lg:hover:bg-btn-pressed"
              @click="moveTo(r, nextOf(c.id)!.id)"
            >
              В «{{ nextOf(c.id)!.name }}»<UIcon
                name="i-lucide-arrow-right"
                class="size-4"
              />
            </button>
          </div>
        </article>
        <p
          v-if="!c.records.length"
          class="px-2 pt-2.5 pb-3 text-13 text-toned"
        >
          Нет записей
        </p>
        <AddRow
          v-if="!readonly && !selecting && canAdd && isDesktop && prop"
          label="Новая запись"
          class="pt-0.5"
          @add="text => emit('add', text, c.id === 'none' ? undefined : { [prop!.id]: c.id })"
        />
      </section>
    </div>
  </div>
</template>
