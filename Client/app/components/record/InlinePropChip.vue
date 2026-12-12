<script setup lang="ts">
// Inline editable property pill rendered directly on list rows (due date, select option, number counter, date, text).
// At rest it stays quiet Notion metadata; one tap edits right in place without navigating away from the list.
import { computed, nextTick, onBeforeUnmount, ref, useTemplateRef, watch } from 'vue'
import type { Page, PropDef, Rec } from '~/domain/types'
import { useDataStore } from '~/stores/data'
import { useNow } from '~/composables/useNow'
import { dueChoices, formatDue, isOverdue } from '~/domain/dates'
import { formatValue, hasValue, optionColor, optionOf, readNumber } from '~/domain/props'
import AdaptiveOverlay from '../overlay/AdaptiveOverlay.vue'
import OptionPill from '../common/OptionPill.vue'
import DueButton from './DueButton.vue'

defineOptions({ inheritAttrs: false })
const props = defineProps<{
  page: Page
  rec: Rec
  prop?: PropDef
  due?: boolean
  day?: boolean
  readonly?: boolean
}>()

const data = useDataStore()
const now = useNow()
const current = computed(() => data.records[props.rec.id] ?? props.rec)
const value = computed(() => props.prop ? current.value.values[props.prop.id] ?? null : null)
const pill = computed(() => optionOf(props.prop, value.value))
const late = computed(() => !current.value.done && isOverdue(current.value.due, now.value))
const text = computed(() => {
  if (props.due) {
    const due = current.value.due
    if (!due) return ''
    if (late.value) return `было ${formatDue(due, now.value)}`
    if (!props.day) return formatDue(due, now.value)
    return due.time ?? ''
  }
  if (!props.prop || !hasValue(value.value)) return ''
  if (props.prop.type === 'date' && typeof value.value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value.value)) {
    return formatDue({ date: value.value }, now.value)
  }
  return formatValue(props.prop, value.value, now.value)
})
const canStartEmptyNumber = computed(() => !props.readonly && !current.value.done && !current.value.parentId && props.prop?.type === 'number' && !text.value)

const choosing = ref(false)
const stepOpen = ref(false)
const editOpen = ref(false)
const draft = ref('')
const draftInput = useTemplateRef<HTMLInputElement>('draftInput')
let timer: ReturnType<typeof setTimeout> | undefined

const options = computed(() => (props.prop?.options ?? []).map(o => ({ ...o, dot: optionColor(props.prop!.options!, o) })))
const days = computed(() => dueChoices(now.value))

function setValue(v: string | number | null) {
  if (!props.prop) return
  const rec = current.value
  const before = rec.values[props.prop.id]
  const { [props.prop.id]: _old, ...rest } = rec.values
  data.updateRecord(rec.id, { values: hasValue(v) ? { ...rest, [props.prop.id]: v } : rest })
  if (props.prop.type === 'select') data.teachDepartment(rec.id, props.prop.id, before, v)
}

function choose(v: string | null) {
  setValue(v)
  choosing.value = false
}

function closeStep() {
  clearTimeout(timer)
  timer = undefined
  stepOpen.value = false
}

function touch() {
  if (!stepOpen.value || editOpen.value) return
  clearTimeout(timer)
  timer = setTimeout(closeStep, 3000)
}

function startNumber() {
  if (props.readonly || props.prop?.type !== 'number') return
  if (!hasValue(value.value)) setValue(1)
  stepOpen.value = true
  touch()
}

function stepNumber(direction: -1 | 1) {
  if (props.prop?.type !== 'number') return
  touch()
  const cur = typeof value.value === 'number' && Number.isFinite(value.value) ? value.value : 0
  setValue(Math.round((cur + direction) * 1000) / 1000)
}

async function openNumberEdit() {
  clearTimeout(timer)
  timer = undefined
  draft.value = value.value == null ? '' : String(value.value).replace('.', ',')
  editOpen.value = true
  await nextTick()
  draftInput.value?.focus()
}

async function openTextEdit() {
  draft.value = value.value == null ? '' : String(value.value)
  editOpen.value = true
  await nextTick()
  draftInput.value?.focus()
}

function saveDraft() {
  if (!props.prop) {
    editOpen.value = false
    return
  }
  const clean = draft.value.trim()
  if (props.prop.type === 'number') {
    setValue(clean === '' ? null : readNumber(clean) ?? value.value)
  } else {
    setValue(clean || null)
  }
  editOpen.value = false
  closeStep()
}

watch(() => [props.page.id, props.rec.id], closeStep)
onBeforeUnmount(closeStep)
</script>

<template>
  <span
    v-if="text || canStartEmptyNumber"
    v-bind="$attrs"
    class="inline-flex shrink-0 items-center gap-0.5"
    @click.stop
    @pointerdown.stop="touch"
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
      />
    </template>

    <!-- Select option pill: 1-tap option picker -->
    <template v-else-if="prop?.type === 'select' && pill">
      <OptionPill
        v-if="readonly"
        :name="pill.name"
        :color="pill.color"
        class="max-w-36"
      />
      <AdaptiveOverlay
        v-else
        v-model:open="choosing"
        :title="prop.name"
        :subtitle="rec.text"
        width="w-72"
        align="end"
      >
        <template #trigger>
          <button
            type="button"
            class="hit-44 relative inline-flex cursor-pointer items-center rounded-opt transition-opacity hover:opacity-85 active:opacity-75"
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
        </template>
        <div class="flex flex-col pb-1">
          <button
            v-for="o in options"
            :key="o.id"
            type="button"
            class="flex min-h-11 w-full cursor-pointer items-center gap-3 rounded-chip px-3 text-left text-base text-highlighted transition-colors hover:bg-hover active:bg-pressed lg:min-h-10 lg:text-15"
            :aria-pressed="o.id === value"
            @click="choose(o.id)"
          >
            <span class="flex min-w-0 flex-1">
              <OptionPill
                :name="o.name"
                :color="o.dot"
              />
            </span>
            <UIcon
              v-if="o.id === value"
              name="i-lucide-check"
              class="size-4.5 text-accent"
            />
          </button>
          <button
            v-if="hasValue(value)"
            type="button"
            class="flex min-h-11 w-full cursor-pointer items-center gap-3 rounded-chip px-3 text-left text-base text-toned transition-colors hover:bg-hover active:bg-pressed lg:min-h-10 lg:text-15"
            @click="choose(null)"
          >
            Убрать
          </button>
        </div>
      </AdaptiveOverlay>
    </template>

    <!-- Number property: 1-tap inline −/+ stepper (plus quiet +1 starter when empty on top-level rows) -->
    <template v-else-if="prop?.type === 'number'">
      <span
        v-if="readonly"
        class="tabular-nums"
      >{{ text }}</span>
      <template v-else-if="stepOpen && text">
        <button
          type="button"
          class="flex h-7.5 w-8 cursor-pointer items-center justify-center rounded-item border border-line bg-chip text-sm text-highlighted transition-colors hover:bg-chip-pressed active:bg-pressed dark:border-line2"
          :aria-label="`Уменьшить «${prop.name}»: ${rec.text}`"
          @click="stepNumber(-1)"
        >
          −
        </button>
        <button
          type="button"
          class="flex h-7.5 min-w-8 cursor-pointer items-center justify-center rounded-item px-1.5 text-center text-13 font-medium text-highlighted tabular-nums transition-colors hover:bg-hover active:bg-pressed"
          :aria-label="`Изменить «${prop.name}»: ${rec.text}`"
          @click="openNumberEdit"
        >
          {{ text }}
        </button>
        <button
          type="button"
          class="flex h-7.5 w-8 cursor-pointer items-center justify-center rounded-item border border-line bg-chip text-sm text-highlighted transition-colors hover:bg-chip-pressed active:bg-pressed dark:border-line2"
          :aria-label="`Увеличить «${prop.name}»: ${rec.text}`"
          @click="stepNumber(1)"
        >
          +
        </button>
      </template>
      <button
        v-else-if="text"
        type="button"
        class="hit-44 relative inline-flex h-6.5 cursor-pointer items-center rounded-item bg-card px-2 text-13 text-toned tabular-nums transition-colors hover:bg-hover hover:text-highlighted active:bg-pressed"
        :aria-label="`${prop.name}: ${text} — ${rec.text}`"
        data-inline-prop
        @click="startNumber"
      >
        {{ text }}
      </button>
      <button
        v-else
        type="button"
        class="hit-44 relative inline-flex h-6.5 cursor-pointer items-center rounded-item px-1.5 text-xs text-dimmed/75 transition-opacity hover:bg-hover hover:text-highlighted active:bg-pressed lg:opacity-0 lg:group-hover/row:opacity-100 lg:group-focus-within/row:opacity-100 lg:focus-visible:opacity-100"
        :aria-label="`Задать «${prop.name}»: ${rec.text}`"
        data-row-count-start
        @click="startNumber"
      >
        +1
      </button>
    </template>

    <!-- Custom date property: quick date picker -->
    <template v-else-if="prop?.type === 'date'">
      <span v-if="readonly">{{ text }}</span>
      <AdaptiveOverlay
        v-else
        v-model:open="choosing"
        :title="prop.name"
        :subtitle="rec.text"
        width="w-72"
        align="end"
      >
        <template #trigger>
          <button
            type="button"
            class="hit-44 relative inline-flex h-6.5 cursor-pointer items-center rounded-item px-1.5 text-13 text-toned transition-colors hover:bg-hover hover:text-highlighted active:bg-pressed"
            :aria-label="`${prop.name}: ${text} — ${rec.text}`"
            data-inline-prop
          >
            {{ text }}
          </button>
        </template>
        <div class="flex flex-col pb-1">
          <button
            v-for="d in days"
            :key="d.key"
            type="button"
            class="flex min-h-11 w-full cursor-pointer items-center gap-3 rounded-chip px-3 text-left text-base text-highlighted transition-colors hover:bg-hover active:bg-pressed lg:min-h-10 lg:text-15"
            :aria-pressed="d.key === value"
            @click="choose(d.key)"
          >
            <span class="min-w-0 flex-1 truncate">{{ d.label }}</span>
            <UIcon
              v-if="d.key === value"
              name="i-lucide-check"
              class="size-4.5 text-accent"
            />
          </button>
          <button
            v-if="hasValue(value)"
            type="button"
            class="flex min-h-11 w-full cursor-pointer items-center rounded-chip px-3 text-left text-base text-toned transition-colors hover:bg-hover active:bg-pressed lg:min-h-10 lg:text-15"
            @click="choose(null)"
          >
            Убрать
          </button>
        </div>
      </AdaptiveOverlay>
    </template>

    <!-- Plain text property: compact inline edit dialog -->
    <template v-else-if="prop">
      <span v-if="readonly">{{ text }}</span>
      <button
        v-else
        type="button"
        class="hit-44 relative inline-flex h-6.5 max-w-36 cursor-pointer items-center truncate rounded-item px-1.5 text-13 text-toned transition-colors hover:bg-hover hover:text-highlighted active:bg-pressed"
        :aria-label="`${prop.name}: ${text} — ${rec.text}`"
        data-inline-prop
        @click="openTextEdit"
      >
        {{ text }}
      </button>
    </template>
  </span>

  <!-- Shared compact editor dialog for exact number or text editing -->
  <AdaptiveOverlay
    v-if="prop && (prop.type === 'number' || prop.type === 'text') && (text || editOpen)"
    v-model:open="editOpen"
    :title="prop.name"
    :subtitle="rec.text"
    dialog
    @closed="closeStep"
  >
    <form
      class="flex flex-col gap-3 px-2 pt-1 pb-3"
      @submit.prevent="saveDraft"
    >
      <input
        ref="draftInput"
        v-model="draft"
        type="text"
        :inputmode="prop.type === 'number' ? 'decimal' : undefined"
        :placeholder="prop.name"
        class="h-10 rounded-item bg-default px-3 text-input text-highlighted ring ring-inset ring-default outline-none placeholder:text-dimmed focus-visible:ring-accent"
      >
      <div class="flex items-center justify-between gap-2">
        <button
          v-if="hasValue(value)"
          type="button"
          class="-ml-2 cursor-pointer rounded-item px-2 py-1.5 text-sm text-toned transition-colors hover:bg-hover hover:text-highlighted"
          @click="draft = ''; saveDraft()"
        >
          Убрать
        </button>
        <span v-else />
        <div class="flex items-center gap-2">
          <UButton
            type="button"
            variant="ghost"
            @click="editOpen = false"
          >
            Отмена
          </UButton>
          <UButton
            type="submit"
            color="primary"
            variant="solid"
          >
            Готово
          </UButton>
        </div>
      </div>
    </form>
  </AdaptiveOverlay>
</template>
