<script setup lang="ts">
// «Срок» changed by a tap: opens the unified compact DatePicker (1-tap presets, full month calendar,
// custom HH:MM time, and native recurrence pills). Renders a subtle repeat icon when recurring.
import { computed, onBeforeUnmount, ref, watch, type FunctionalComponent } from 'vue'
import type { Due, Rec } from '~/domain/types'
import { useDataStore } from '~/stores/data'
import { useToday } from '~/composables/useNow'
import { formatDue, formatDueLong, formatRepeat, isOverdue } from '~/domain/dates'
import AdaptiveOverlay from '../overlay/AdaptiveOverlay.vue'
import DatePicker from './DatePicker.vue'

const props = withDefaults(defineProps<{
  rec: Rec
  /** line: list row/card chip · card: bare record value · table: Notion property row · cell: spreadsheet table cell */
  variant?: 'line' | 'card' | 'table' | 'cell'
  /** Under a calendar's selected day: show only time when not overdue */
  day?: boolean
  /** Read, not changed (the preview in Поиск): the date as plain words */
  readonly?: boolean
  /** Keep overlay mounted while exiting after due was cleared, without flashing a trigger button */
  hideTrigger?: boolean
}>(), { variant: 'line', day: false, readonly: false, hideTrigger: false })
const emit = defineEmits<{ 'closed': [], 'open-change': [open: boolean] }>()

const data = useDataStore()
const today = useToday()
// An undated Inbox or table can have hundreds of rows. Mount the overlay only on the first tap.
const TriggerOnly: FunctionalComponent = (_, { slots }) => slots.trigger?.()
TriggerOnly.inheritAttrs = false
const open = ref<boolean>()
const calendar = computed(() => props.variant === 'line' && !props.rec.due)
const deferred = computed(() => (calendar.value || (props.variant === 'cell' && !props.rec.due)) && open.value === undefined)
watch(open, on => emit('open-change', !!on))
onBeforeUnmount(() => {
  if (open.value) emit('open-change', false)
})

const late = computed(() => !props.rec.done && isOverdue(props.rec.due, today.value))
const repeatText = computed(() => formatRepeat(props.rec.due?.repeat))
const repeatOnly = computed(() => props.variant === 'line' && props.day && !late.value && !props.rec.due?.time && !!props.rec.due?.repeat)
const text = computed(() => {
  const due = props.rec.due
  if (!due) return props.variant === 'cell' ? '' : props.variant === 'table' ? 'Выбрать дату' : 'Добавить срок'
  if (props.variant === 'table') return late.value ? `было ${formatDue(due, today.value)}` : formatDueLong(due, today.value).split(' · ')[0]!
  if (props.day && !late.value) return due.time ?? (due.repeat ? '' : formatDue(due, today.value))
  return late.value ? `было ${formatDue(due, today.value)}` : formatDue(due, today.value)
})
/** «· через 7 месяцев» or recurrence cadence after the date on the record page */
const after = computed(() => {
  if (props.variant !== 'table' || !props.rec.due) return ''
  const parts: string[] = []
  if (!late.value) {
    const rel = formatDueLong(props.rec.due, today.value).split(' · ')[1]
    if (rel) parts.push(rel)
  }
  if (repeatText.value) parts.push(repeatText.value)
  return parts.join(' · ')
})

function set(due: Due | null) {
  data.updateRecord(props.rec.id, { due })
}

/** Срок just picked in «+ Свойство» opens its sheet at once */
defineExpose({ show: () => open.value = true })
</script>

<template>
  <span
    v-if="readonly"
    class="inline-flex min-w-0 items-center gap-1"
    :class="[
      variant === 'card' ? 'gap-1.5' : 'truncate',
      variant === 'cell' ? 'w-full' : '',
      late ? 'text-warn' : rec.due ? (variant === 'card' ? 'text-accent-ink' : 'text-highlighted') : 'text-toned'
    ]"
  ><UIcon
    v-if="variant === 'card'"
    name="i-lucide-calendar"
    class="size-4 shrink-0"
  /><span
    v-if="rec.due ? text : variant !== 'cell'"
    class="truncate"
  >{{ rec.due ? text : 'Без срока' }}</span><UIcon
    v-if="rec.due?.repeat"
    name="i-lucide-repeat"
    class="size-3 shrink-0 opacity-75"
    :aria-label="repeatText"
  /></span>
  <component
    :is="deferred ? TriggerOnly : AdaptiveOverlay"
    v-else
    v-model:open="open"
    title="Срок"
    :subtitle="rec.text"
    width="w-80"
    align="start"
    @closed="emit('closed')"
  >
    <template #trigger>
      <span
        v-if="hideTrigger"
        class="inline-block size-0"
        aria-hidden="true"
      />
      <button
        v-else
        type="button"
        class="group/due inline-flex min-w-0 cursor-pointer items-center text-left"
        :class="[
          late ? 'text-warn' : rec.due ? (variant === 'table' || variant === 'cell' ? 'text-highlighted' : 'text-accent-ink') : 'text-toned',
          variant === 'cell' ? 'h-full w-full gap-1' : '',
          variant === 'card' ? 'hit-y-44 relative -mx-1.5 min-h-7 gap-1.5 rounded-item px-1.5 transition-colors hover:bg-hover active:bg-pressed' : variant === 'cell' ? '' : 'gap-1',
          variant === 'table' ? 'hit-y-44 relative -ml-2 min-h-8 max-w-full rounded-item px-2 text-record transition-colors hover:bg-hover active:bg-pressed' : '',
          rec.due && variant === 'line' ? 'hit-y-44 relative -mx-1 h-5.5 shrink-0 rounded-badge px-1 text-meta font-medium hover:bg-hover active:bg-pressed' : '',
          calendar ? 'hit-y-44 relative h-6.5 w-11 justify-center rounded-chip active:bg-pressed lg:w-9 lg:hover:bg-hover' : '',
          calendar && !open ? 'lg:opacity-0 lg:group-hover/row:opacity-100 lg:group-focus-within/row:opacity-100 lg:focus-visible:opacity-100' : ''
        ]"
        :aria-label="rec.due ? `Срок: ${text || repeatText}${text && repeatText ? `, ${repeatText}` : ''}. Изменить` : calendar ? `Добавить срок: ${rec.text}` : variant === 'cell' ? `Срок: Добавить — ${rec.text}` : text"
        :aria-expanded="!!open"
        @click="deferred && (open = true)"
      >
        <UIcon
          v-if="variant !== 'table' && variant !== 'cell' && !repeatOnly"
          :name="calendar || variant === 'card' ? 'i-lucide-calendar' : 'i-lucide-clock-3'"
          class="shrink-0"
          :class="calendar || variant === 'card' ? 'size-4' : 'size-3'"
        />
        <!-- On a narrow phone the date stays whole and «через 6 дней» gives way -->
        <span
          v-if="!calendar && text"
          :class="variant === 'card' ? '' : after ? 'shrink-0' : 'truncate'"
        >{{ text }}</span>
        <UIcon
          v-if="rec.due?.repeat && variant !== 'table'"
          name="i-lucide-repeat"
          class="size-3 shrink-0 opacity-80"
          :title="repeatText"
          aria-hidden="true"
        />
        <!-- The button's gap is the space before «·» -->
        <span
          v-if="after"
          class="truncate font-normal text-toned"
        >· {{ after }}</span>
      </button>
    </template>
    <DatePicker
      :date="rec.due?.date ?? null"
      :time="rec.due?.time"
      :repeat="rec.due?.repeat"
      show-time
      show-repeat
      @change="set"
      @close="open = false"
    />
  </component>
</template>
