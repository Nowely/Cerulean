<script setup lang="ts">
// Inline editable property pill rendered directly on list rows (due date, select option, number counter, date, text).
// At rest it stays quiet Notion metadata; one tap edits right in place without navigating away from the list.
import { computed, nextTick, onBeforeUnmount, ref, useTemplateRef, watch } from 'vue'
import type { Id, Page, PropDef, Rec } from '~/domain/types'
import { useDataStore } from '~/stores/data'
import { useToday } from '~/composables/useNow'
import { formatDue, formatRepeat, isOverdue } from '~/domain/dates'
import { formatRecordProp, hasValue, isCounter, isSystemPropType, optionOf, readNumberInput, safeHref, shortUrl, stepNumberValue } from '~/domain/props'
import AdaptiveOverlay from '../overlay/AdaptiveOverlay.vue'
import OptionPill from '../common/OptionPill.vue'
import CheckBox from '../common/CheckBox.vue'
import DueButton from './DueButton.vue'
import DatePicker from './DatePicker.vue'
import OptionPicker from './OptionPicker.vue'
import CounterSteps from './CounterSteps.vue'

defineOptions({ inheritAttrs: false })
const props = defineProps<{
  page: Page
  rec: Rec
  prop?: PropDef
  due?: boolean
  day?: boolean
  readonly?: boolean
  startEmpty?: boolean
  autoFocus?: boolean
  hideEmpty?: boolean
}>()
const emit = defineEmits<{ 'open-change': [id: Id, open: boolean], 'escape-close': [] }>()

const data = useDataStore()
const today = useToday()
const current = computed(() => data.records[props.rec.id] ?? props.rec)
const system = computed(() => isSystemPropType(props.prop?.type))
const isCheckbox = computed(() => props.prop?.type === 'checkbox')
const value = computed(() => props.prop ? current.value.values[props.prop.id] ?? null : null)
const checked = computed(() => value.value === true)
const href = computed(() => props.prop?.type === 'url' && typeof value.value === 'string' ? safeHref(value.value) : null)
const pill = computed(() => optionOf(props.prop, value.value))
const late = computed(() => Boolean(props.due) && !current.value.done && isOverdue(current.value.due, today.value))
const text = computed(() => {
  if (props.due) {
    const due = current.value.due
    if (!due) return ''
    if (late.value) return `было ${formatDue(due, today.value)}`
    if (!props.day) return formatDue(due, today.value)
    return due.time ?? (due.repeat ? formatRepeat(due.repeat) : '')
  }
  if (!props.prop) return ''
  if (system.value) return formatRecordProp(props.prop, current.value, today.value)
  if (!hasValue(value.value)) return ''
  if (props.prop.type === 'date' && typeof value.value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value.value)) {
    return formatDue({ date: value.value }, today.value)
  }
  return formatRecordProp(props.prop, current.value, 0)
})
const counter = computed(() => props.prop?.type === 'number' && isCounter(props.page, props.prop))
const canStartEmptyNumber = computed(() => !props.hideEmpty && counter.value && !props.readonly && !current.value.done && !current.value.parentId)
const choosing = ref(false)
const choosingMounted = ref(false)
const dueOpen = ref(false)
const dueMounted = ref(false)
const stepOpen = ref(false)
const editOpen = ref(false)
const editMounted = ref(false)
const openedByKeyboard = ref(false)
const draft = ref('')
const hasVisual = computed(() =>
  !!text.value
  || canStartEmptyNumber.value
  || (isCheckbox.value && (!props.readonly || checked.value))
)
const closingOnly = computed(() =>
  !hasVisual.value
  && (choosing.value || choosingMounted.value || dueOpen.value || dueMounted.value)
)
const showChip = computed(() => hasVisual.value || closingOnly.value)
watch(choosing, (v) => {
  if (v) choosingMounted.value = true
})
const draftInput = useTemplateRef<HTMLInputElement>('draftInput')
const triggerBtn = useTemplateRef<HTMLButtonElement>('triggerBtn')

function setValue(v: string | number | boolean | null) {
  if (!props.prop) return
  const rec = current.value
  const before = rec.values[props.prop.id]
  const { [props.prop.id]: _old, ...rest } = rec.values
  data.updateRecord(rec.id, { values: hasValue(v) ? { ...rest, [props.prop.id]: v } : rest })
  if (props.prop.type === 'select') data.teachDepartment(rec.id, props.prop.id, before, v)
}

function toggleCheckbox() {
  if (props.readonly || !isCheckbox.value) return
  setValue(checked.value ? null : true)
}

function choose(v: string | null) {
  setValue(v)
  choosing.value = false
}

function closeStep(reason?: 'outside' | 'escape' | 'timeout' | 'back') {
  stepOpen.value = false
  openedByKeyboard.value = false
  if (reason === 'escape') {
    if (text.value) void nextTick(() => triggerBtn.value?.focus({ preventScroll: true }))
    else emit('escape-close')
  }
}

function startNumber(event?: MouseEvent) {
  if (props.readonly || !counter.value) return
  if (!hasValue(value.value)) {
    setValue(1)
  } else if (!Number.isFinite(value.value)) return void openNumberEdit()
  openedByKeyboard.value = event?.detail === 0
  stepOpen.value = true
}

function stepNumber(direction: -1 | 1) {
  if (props.readonly || !counter.value) return
  const next = stepNumberValue(value.value, direction)
  if (next === null) return void openNumberEdit()
  setValue(next)
}

async function openNumberEdit() {
  draft.value = value.value == null ? '' : String(value.value).replace('.', ',')
  editMounted.value = true
  editOpen.value = true
  await nextTick()
  draftInput.value?.focus()
}

async function openTextEdit() {
  draft.value = value.value == null ? '' : String(value.value)
  editMounted.value = true
  editOpen.value = true
  await nextTick()
  draftInput.value?.focus()
}

function saveDraft() {
  if (!props.prop) {
    editOpen.value = false
    return
  }
  const next = props.prop.type === 'number' ? readNumberInput(draft.value) : draft.value.trim() || null
  if (next !== undefined) setValue(next)
  editOpen.value = false
  closeStep()
}

const editorOpen = computed(() => choosing.value || stepOpen.value || editOpen.value)
let reportedId: Id | null = null
watch([editorOpen, () => props.rec.id], ([open, id]) => {
  if (reportedId && (!open || reportedId !== id)) {
    emit('open-change', reportedId, false)
    reportedId = null
  }
  if (open && !reportedId) {
    reportedId = id
    emit('open-change', id, true)
  }
})
watch(editOpen, (editing, was) => {
  if (was && !editing) closeStep()
})
watch(() => props.startEmpty, (start, was) => {
  if (start) stepOpen.value = true
  else if (was && !text.value) closeStep()
}, { immediate: true })
watch(counter, () => closeStep())
watch([() => props.page.id, () => props.rec.id, () => props.readonly, () => props.prop?.type], () => {
  closeStep()
  choosing.value = false
  choosingMounted.value = false
  dueOpen.value = false
  dueMounted.value = false
  editOpen.value = false
  editMounted.value = false
})
onBeforeUnmount(() => {
  closeStep()
  if (reportedId) {
    emit('open-change', reportedId, false)
    reportedId = null
  }
})
</script>

<template>
  <span
    v-if="showChip"
    v-bind="$attrs"
    :class="closingOnly ? 'pointer-events-none absolute size-0 overflow-hidden' : 'inline-flex shrink-0 items-center gap-0.5'"
    @click.stop
    @pointerdown.stop
  >
    <!-- Built-in Due date: reuses DueButton directly in place, respecting calendar day-only mode -->
    <template v-if="due">
      <span
        v-if="readonly"
        :class="late ? 'text-warn' : 'text-toned'"
      >{{ text }}</span>
      <DueButton
        v-else
        :rec="current"
        variant="line"
        :day="day"
        :hide-trigger="!text && dueMounted"
        @open-change="open => { dueOpen = open; if (open) dueMounted = true; emit('open-change', rec.id, open) }"
        @closed="dueMounted = false"
      />
    </template>

    <!-- System timestamps («Время создания», «Время изменения»): quiet read-only metadata -->
    <span
      v-else-if="system"
      class="inline-flex h-6.5 items-center text-13 text-toned tabular-nums"
    >{{ text }}</span>

    <!-- Checkbox property: 1-tap inline checkbox toggle -->
    <button
      v-else-if="isCheckbox && prop"
      type="button"
      role="checkbox"
      :aria-checked="checked"
      :aria-label="`${prop.name} — ${rec.text}`"
      :disabled="readonly"
      class="group/chk hit-y-44 relative inline-flex h-6.5 min-w-8 cursor-pointer items-center justify-center rounded-item transition-colors hover:bg-hover active:bg-pressed disabled:cursor-default disabled:hover:bg-transparent lg:min-w-6.5"
      data-inline-prop
      @click="toggleCheckbox"
    >
      <CheckBox
        :checked="checked"
        size="sm"
        static
      />
    </button>

    <!-- Select option pill: 1-tap shared Notion OptionPicker -->
    <template v-else-if="prop?.type === 'select' && (pill || choosing || choosingMounted)">
      <OptionPill
        v-if="readonly && pill"
        :name="pill.name"
        :color="pill.color"
        class="max-w-36"
      />
      <AdaptiveOverlay
        v-else-if="!readonly"
        v-model:open="choosing"
        :title="prop.name"
        :subtitle="rec.text"
        width="w-72"
        align="end"
        @closed="choosingMounted = false"
      >
        <template #trigger>
          <button
            v-if="pill"
            type="button"
            class="hit-y-44 relative inline-flex cursor-pointer items-center rounded-opt transition-opacity hover:opacity-85 active:opacity-75"
            :aria-label="`${prop.name}: ${pill.name} — ${rec.text}`"
            :aria-expanded="choosing"
            data-inline-prop
          >
            <OptionPill
              :name="pill.name"
              :color="pill.color"
              class="max-w-36"
            />
          </button>
          <span
            v-else
            class="inline-block size-0"
            aria-hidden="true"
          />
        </template>
        <OptionPicker
          :page="page"
          :prop="prop"
          :value="typeof value === 'string' ? value : null"
          @pick="choose"
        />
      </AdaptiveOverlay>
    </template>

    <!-- URL property: 1-tap external link chip -->
    <template v-else-if="prop?.type === 'url' && typeof value === 'string' && value.trim()">
      <a
        v-if="href"
        :href="href"
        target="_blank"
        rel="noopener noreferrer"
        class="hit-y-44 relative inline-flex h-6.5 max-w-36 items-center gap-1 rounded-item px-1.5 text-13 text-accent-ink transition-colors hover:bg-hover active:bg-pressed"
        :aria-label="`${prop.name}: ${shortUrl(value)} — ${rec.text}`"
        data-inline-prop
      >
        <UIcon
          name="i-lucide-link-2"
          class="size-3.5 shrink-0 opacity-75"
        />
        <span class="truncate">{{ shortUrl(value) }}</span>
      </a>
      <button
        v-else
        type="button"
        class="hit-y-44 relative inline-flex h-6.5 max-w-36 cursor-pointer items-center rounded-item px-1.5 text-13 text-toned transition-colors hover:bg-hover hover:text-highlighted active:bg-pressed"
        :disabled="readonly"
        :aria-label="`${prop.name}: ${text} — ${rec.text}`"
        data-inline-prop
        @click="openTextEdit"
      >
        <span class="truncate">{{ text }}</span>
      </button>
    </template>

    <!-- Number property: 1-tap inline −/+ stepper (plus quiet +1 starter when empty on top-level rows) -->
    <template v-else-if="prop?.type === 'number'">
      <span
        v-if="readonly"
        class="tabular-nums"
      >{{ text }}</span>
      <CounterSteps
        v-else-if="stepOpen"
        :value="text || '—'"
        :name="prop.name"
        :decrease="`Уменьшить «${prop.name}»: ${rec.text}`"
        :edit="`Изменить «${prop.name}»: ${rec.text}`"
        :increase="`Увеличить «${prop.name}»: ${rec.text}`"
        :editing="editOpen"
        :empty="!text"
        :auto-focus="openedByKeyboard || autoFocus"
        @step="stepNumber"
        @edit="openNumberEdit"
        @close="closeStep"
      />
      <button
        v-else-if="text"
        ref="triggerBtn"
        type="button"
        class="hit-y-44 relative inline-flex h-6.5 min-w-8 cursor-pointer items-center justify-center rounded-item px-2 text-13 text-toned tabular-nums transition-colors hover:bg-pressed hover:text-highlighted focus-visible:bg-pressed active:bg-chip-pressed lg:min-w-0"
        :class="{ 'bg-pressed': editOpen }"
        :aria-label="`${prop.name}: ${text} — ${rec.text}`"
        data-inline-prop
        @click="event => counter ? startNumber(event) : openNumberEdit()"
      >
        {{ text }}
      </button>
      <button
        v-else
        type="button"
        class="hit-y-44 relative inline-flex h-6.5 min-w-8 cursor-pointer items-center justify-center rounded-item px-1.5 text-xs text-dimmed/75 transition-opacity hover:bg-hover hover:text-highlighted active:bg-pressed lg:min-w-0 lg:opacity-0 lg:group-hover/row:opacity-100 lg:group-focus-within/row:opacity-100 lg:focus-visible:opacity-100"
        :aria-label="`Задать «${prop.name}»: ${rec.text}`"
        data-row-count-start
        @click="startNumber"
      >
        +1
      </button>
    </template>

    <!-- Custom date property: compact unified calendar picker -->
    <template v-else-if="prop?.type === 'date'">
      <span v-if="readonly">{{ text }}</span>
      <AdaptiveOverlay
        v-else
        v-model:open="choosing"
        :title="prop.name"
        :subtitle="rec.text"
        width="w-80"
        align="end"
        @closed="choosingMounted = false"
      >
        <template #trigger>
          <button
            v-if="text"
            type="button"
            class="hit-y-44 relative inline-flex h-6.5 cursor-pointer items-center rounded-item px-1.5 text-13 text-toned transition-colors hover:bg-hover hover:text-highlighted active:bg-pressed"
            :aria-label="`${prop.name}: ${text} — ${rec.text}`"
            data-inline-prop
          >
            {{ text }}
          </button>
          <span
            v-else
            class="inline-block size-0"
            aria-hidden="true"
          />
        </template>
        <DatePicker
          :date="typeof value === 'string' ? value : null"
          clear-label="Убрать дату"
          @change="d => choose(d?.date ?? null)"
          @close="choosing = false"
        />
      </AdaptiveOverlay>
    </template>

    <!-- Plain text property: compact inline edit dialog -->
    <template v-else-if="prop">
      <span
        v-if="readonly"
        class="max-w-36 truncate"
      >{{ text }}</span>
      <button
        v-else
        type="button"
        class="hit-y-44 relative inline-flex h-6.5 max-w-36 cursor-pointer items-center rounded-item px-1.5 text-13 text-toned transition-colors hover:bg-hover hover:text-highlighted active:bg-pressed"
        :aria-label="`${prop.name}: ${text} — ${rec.text}`"
        data-inline-prop
        @click="openTextEdit"
      >
        <span class="truncate">{{ text }}</span>
      </button>
    </template>
  </span>

  <!-- Shared compact editor dialog for exact number, text, or URL editing -->
  <AdaptiveOverlay
    v-if="prop && (prop.type === 'number' || prop.type === 'text' || prop.type === 'url') && editMounted"
    v-model:open="editOpen"
    :title="prop.name"
    :subtitle="rec.text"
    dialog
    @closed="editMounted = false; closeStep()"
  >
    <!-- A bare host is valid here, as in the other editors. safeHref controls which values become links. -->
    <form
      novalidate
      class="flex flex-col gap-3 px-2 pt-1 pb-3"
      @submit.prevent="saveDraft"
    >
      <input
        ref="draftInput"
        v-model="draft"
        :type="prop.type === 'url' ? 'url' : 'text'"
        :inputmode="prop.type === 'number' ? 'decimal' : prop.type === 'url' ? 'url' : undefined"
        :placeholder="prop.type === 'url' ? 'https://…' : prop.name"
        class="h-11 rounded-item bg-default px-3 text-input text-highlighted ring ring-inset ring-line outline-none placeholder:text-dimmed focus-visible:ring-accent lg:h-10"
      >
      <div class="flex items-center justify-between gap-2">
        <button
          v-if="hasValue(value)"
          type="button"
          class="-ml-2 inline-flex min-h-11 cursor-pointer items-center rounded-item px-2 text-sm text-toned transition-colors hover:bg-hover hover:text-highlighted lg:min-h-9"
          @click="draft = ''; saveDraft()"
        >
          Убрать
        </button>
        <span v-else />
        <div class="flex items-center gap-2">
          <UButton
            type="button"
            variant="ghost"
            size="lg"
            class="lg:h-9 lg:text-sm"
            @click="editOpen = false"
          >
            Отмена
          </UButton>
          <UButton
            type="submit"
            color="primary"
            variant="solid"
            size="lg"
            class="lg:h-9 lg:text-sm"
          >
            Готово
          </UButton>
        </div>
      </div>
    </form>
  </AdaptiveOverlay>
</template>
