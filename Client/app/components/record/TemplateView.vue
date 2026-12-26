<script setup lang="ts">
// Record template editor (/t/[id]): Notion-style title, editable non-system page properties, rich note canvas,
// and opt-in template subitems (matching the host page's hasSubitems capability).
import { computed, nextTick, ref, useTemplateRef, watch } from 'vue'
import type { Id, Page, PropDef, Rec, RecTemplate } from '~/domain/types'
import { useDataStore } from '~/stores/data'
import { useUiStore } from '~/stores/ui'
import { isStockProperty, isSystemPropType, optionColor, readNumberInput, TYPE_ICONS } from '~/domain/props'
import { formatDue } from '~/domain/dates'
import { useToday } from '~/composables/useNow'
import TitleField from '../common/TitleField.vue'
import CheckBox from '../common/CheckBox.vue'
import OptionPill from '../common/OptionPill.vue'
import AdaptiveOverlay from '../overlay/AdaptiveOverlay.vue'
import BodyField from '../body/BodyField.vue'
import AddRow from '../common/AddRow.vue'
import DatePicker from './DatePicker.vue'
import TemplateSub from './TemplateSub.vue'

const props = defineProps<{ tpl: RecTemplate, page: Page, readonly?: boolean }>()
const data = useDataStore()
const ui = useUiStore()
const today = useToday()
const openDateProp = ref<Id | null>(null)

const titleField = useTemplateRef<InstanceType<typeof TitleField>>('titleField')
watch([() => ui.focusTitle, titleField], async ([id, field]) => {
  if (props.readonly || id !== props.tpl.id || !field) return
  ui.focusTitle = null
  await nextTick()
  field.focus()
}, { immediate: true })

const editableProps = computed(() =>
  props.page.props.filter(p => !isSystemPropType(p.type) && !isStockProperty(props.page, p.id))
)
const values = computed(() => props.tpl.values ?? {})

function setVal(propId: Id, val: Rec['values'][Id]) {
  if (props.readonly) return
  const next = { ...values.value }
  if (val === null || val === undefined || val === '' || val === false) delete next[propId]
  else next[propId] = val
  data.updateTemplate(props.tpl.id, { values: Object.keys(next).length ? next : undefined })
}

function setNumber(propId: Id, input: HTMLInputElement) {
  const n = readNumberInput(input.value)
  if (n === undefined) input.value = String(values.value[propId] ?? '')
  else setVal(propId, n)
}

function dateLabel(prop: PropDef): string {
  const v = values.value[prop.id]
  return typeof v === 'string' && v ? formatDue({ date: v }, today.value) : 'Пусто'
}

const subs = computed(() => props.tpl.subs)
const showSubs = computed(() => subs.value.length > 0 || (!props.readonly && data.pageHasSubitems(props.page)))
const rows: (InstanceType<typeof TemplateSub> | null)[] = []
const keepRow = (i: number, el: unknown) => {
  rows[i] = el as InstanceType<typeof TemplateSub> | null
}
function addSub(text: string) {
  if (props.readonly) return
  data.updateTemplate(props.tpl.id, { subs: [...subs.value, text] })
}
function save(i: number, text: string) {
  if (props.readonly) return
  data.updateTemplate(props.tpl.id, { subs: subs.value.map((s, j) => j === i ? text : s) })
}
function remove(i: number) {
  if (props.readonly) return
  data.updateTemplate(props.tpl.id, { subs: subs.value.filter((_, j) => j !== i) })
}
/** Alt+↑/↓: the subitem, with its edit, one place up or down; the caret goes with it */
async function move(i: number, by: -1 | 1, text: string) {
  if (props.readonly) return
  const to = i + by
  if (to < 0 || to >= subs.value.length) return
  const list = [...subs.value]
  list[i] = list[to]!
  list[to] = text
  data.updateTemplate(props.tpl.id, { subs: list })
  await nextTick()
  rows[to]?.focus()
}
</script>

<template>
  <div class="pb-4">
    <div
      class="px-4 pt-1 lg:px-0 lg:pt-0.5"
      data-title-block
    >
      <div class="flex items-start gap-2.5">
        <span
          class="mt-0.5 flex size-7.5 shrink-0 items-center justify-center text-toned lg:size-7"
          role="img"
          aria-label="Шаблон"
        >
          <UIcon
            name="cer:stamp"
            class="size-5.5"
          />
        </span>
        <TitleField
          v-if="!readonly"
          ref="titleField"
          :value="tpl.name"
          label="Название шаблона"
          required
          @save="t => data.updateTemplate(tpl.id, { name: t })"
        />
        <h1
          v-else
          class="min-w-0 flex-1 break-words text-title text-highlighted"
        >
          {{ tpl.name }}
        </h1>
      </div>
      <p class="mt-1 text-13 text-toned">
        Шаблон для новых записей на странице «{{ page.title || 'Без названия' }}»
      </p>
    </div>

    <!-- Editable non-system page properties applied automatically to every record created from this template -->
    <div
      v-if="editableProps.length"
      class="mt-2.5 flex flex-col px-4 text-record lg:mt-3.5 lg:px-0"
      data-template-values
    >
      <div
        v-for="p in editableProps"
        :key="p.id"
        class="flex min-h-8.5 items-center gap-2.5 lg:min-h-9 lg:gap-3"
      >
        <span class="flex w-26.5 shrink-0 items-center gap-1.5 text-meta text-toned sm:w-32.5 lg:gap-2">
          <UIcon
            :name="TYPE_ICONS[p.type]"
            class="size-3.5 shrink-0 text-dimmed"
          />
          <span class="truncate">{{ p.name }}</span>
        </span>
        <div class="flex min-w-0 flex-1 items-center gap-1.5">
          <CheckBox
            v-if="p.type === 'checkbox'"
            :checked="values[p.id] === true"
            :label="p.name"
            :static="readonly"
            size="sm"
            hit="tight"
            :class="readonly ? '' : '-ml-2'"
            @toggle="!readonly && setVal(p.id, values[p.id] !== true)"
          />
          <div
            v-else-if="p.type === 'select'"
            class="flex flex-wrap items-center gap-1 py-0.5"
          >
            <template v-if="readonly">
              <OptionPill
                v-for="opt in (p.options ?? []).filter(o => values[p.id] === o.id)"
                :key="opt.id"
                :name="opt.name"
                :color="optionColor(p.options ?? [], opt)"
              />
              <span
                v-if="!(p.options ?? []).some(o => values[p.id] === o.id)"
                class="text-record text-dimmed lg:text-sm"
              >Пусто</span>
            </template>
            <template v-else>
              <button
                v-for="opt in p.options ?? []"
                :key="opt.id"
                type="button"
                class="cursor-pointer rounded-opt transition-opacity"
                :class="values[p.id] === opt.id ? 'opacity-100 ring-1 ring-accent' : 'opacity-65 hover:opacity-100'"
                :aria-pressed="values[p.id] === opt.id"
                @click="setVal(p.id, values[p.id] === opt.id ? null : opt.id)"
              >
                <OptionPill
                  :name="opt.name"
                  :color="optionColor(p.options ?? [], opt)"
                />
              </button>
              <span
                v-if="!(p.options ?? []).length"
                class="text-record text-dimmed lg:text-sm"
              >Нет вариантов</span>
            </template>
          </div>
          <span
            v-else-if="p.type === 'date' && readonly"
            class="text-record lg:text-sm"
            :class="values[p.id] ? 'text-highlighted' : 'text-dimmed'"
          >
            {{ dateLabel(p) }}
          </span>
          <AdaptiveOverlay
            v-else-if="p.type === 'date'"
            :open="openDateProp === p.id"
            :title="p.name"
            width="w-80"
            align="start"
            @update:open="v => { openDateProp = v ? p.id : null }"
          >
            <template #trigger>
              <button
                type="button"
                class="hit-y-44 relative -ml-1.5 inline-flex h-7 cursor-pointer items-center rounded-item px-1.5 text-record transition-colors hover:bg-hover active:bg-pressed lg:text-sm"
                :class="values[p.id] ? 'text-highlighted' : 'text-dimmed'"
              >
                {{ dateLabel(p) }}
              </button>
            </template>
            <DatePicker
              :date="typeof values[p.id] === 'string' ? String(values[p.id]) : null"
              clear-label="Убрать дату"
              @change="d => setVal(p.id, d?.date ?? null)"
              @close="openDateProp = null"
            />
          </AdaptiveOverlay>
          <span
            v-else-if="readonly"
            class="truncate text-record lg:text-sm"
            :class="values[p.id] !== undefined && values[p.id] !== null && values[p.id] !== '' ? 'text-highlighted' : 'text-dimmed'"
          >
            {{ values[p.id] !== undefined && values[p.id] !== null && values[p.id] !== '' ? `${values[p.id]}${p.unit ? ` ${p.unit}` : ''}` : 'Пусто' }}
          </span>
          <input
            v-else-if="p.type === 'number'"
            type="text"
            inputmode="decimal"
            :value="values[p.id] ?? ''"
            :placeholder="p.unit ? `0 ${p.unit}` : 'Пусто'"
            :aria-label="p.name"
            class="-ml-1.5 h-7 min-w-0 flex-1 rounded-item bg-transparent px-1.5 text-record text-highlighted outline-none placeholder:text-dimmed hover:bg-hover focus:bg-hover lg:text-sm"
            @change="e => setNumber(p.id, e.target as HTMLInputElement)"
          >
          <input
            v-else
            :type="p.type === 'url' ? 'url' : 'text'"
            :value="typeof values[p.id] === 'string' ? values[p.id] : ''"
            :placeholder="p.type === 'url' ? 'https://…' : 'Пусто'"
            :aria-label="p.name"
            class="-ml-1.5 h-7 min-w-0 flex-1 rounded-item bg-transparent px-1.5 text-record text-highlighted outline-none placeholder:text-dimmed hover:bg-hover focus:bg-hover lg:text-sm"
            @change="e => setVal(p.id, (e.target as HTMLInputElement).value.trim() || null)"
          >
        </div>
      </div>
    </div>

    <div class="mx-4 mt-3.5 border-t border-line lg:mx-0 lg:mt-4" />

    <div
      class="relative isolate mx-4 mt-3 mb-1.5 lg:mx-0 lg:mt-4"
      :class="{ 'body-target': !readonly }"
    >
      <BodyField
        :key="tpl.id"
        :owner="{ kind: 'template', id: tpl.id }"
        :doc="tpl.body"
        placeholder="Заметка шаблона…"
        label="Заметка"
        :context="tpl.name"
        :editable="!readonly"
      />
    </div>

    <section
      v-if="showSubs"
      class="lg:mt-2"
      aria-labelledby="subs-title"
    >
      <h2
        id="subs-title"
        class="px-4 pt-3 text-cap leading-6 text-toned lg:px-0 lg:pb-1 lg:leading-5"
      >
        Подпункты
      </h2>
      <ul v-if="subs.length">
        <li
          v-for="(s, i) in subs"
          :key="i"
        >
          <div
            v-if="readonly"
            class="flex min-h-10 items-center gap-2.5 px-4 text-record text-highlighted lg:px-0"
          >
            <CheckBox
              :checked="false"
              size="sm"
              static
            />
            <span class="min-w-0 flex-1 break-words">{{ s }}</span>
          </div>
          <TemplateSub
            v-else
            :ref="el => keepRow(i, el)"
            :text="s"
            @save="t => save(i, t)"
            @remove="remove(i)"
            @move="(by, t) => move(i, by, t)"
          />
        </li>
      </ul>
      <AddRow
        v-if="!readonly"
        label="Подпункт"
        :class="subs.length ? 'pt-0.5' : 'pt-1'"
        @add="addSub"
      />
    </section>
  </div>
</template>
