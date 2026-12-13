<script setup lang="ts">
// «Срок» changed by a tap: opens the unified compact DatePicker (1-tap presets, full month calendar,
// custom HH:MM time, and native recurrence pills). Renders a subtle repeat icon when recurring.
import { computed, ref } from 'vue'
import type { Due, Rec } from '~/domain/types'
import { useDataStore } from '~/stores/data'
import { useNow } from '~/composables/useNow'
import { formatDue, formatDueLong, formatRepeat, isOverdue } from '~/domain/dates'
import AdaptiveOverlay from '../overlay/AdaptiveOverlay.vue'
import DatePicker from './DatePicker.vue'

const props = withDefaults(defineProps<{
  rec: Rec
  /** row/line: receipt or list row · prop: long record value · card: bare record value · table: Notion property row */
  variant?: 'row' | 'line' | 'prop' | 'card' | 'table'
  /** Under a calendar's selected day: show only time when not overdue */
  day?: boolean
  /** Read, not changed (the preview in Поиск): the date as plain words */
  readonly?: boolean
}>(), { variant: 'row', day: false, readonly: false })
const emit = defineEmits<{ closed: [] }>()

const data = useDataStore()
const now = useNow()
const open = ref(false)

const late = computed(() => !props.rec.done && isOverdue(props.rec.due, now.value))
const repeatText = computed(() => formatRepeat(props.rec.due?.repeat))
const text = computed(() => {
  const due = props.rec.due
  if (!due) return props.variant === 'table' ? 'Пусто' : 'Добавить срок'
  if (props.variant === 'prop' || props.variant === 'table') return late.value ? `было ${formatDue(due, now.value)}` : formatDueLong(due, now.value).split(' · ')[0]!
  if (props.day && !late.value) return due.time ?? formatDue(due, now.value)
  return late.value ? `было ${formatDue(due, now.value)}` : formatDue(due, now.value)
})
/** «· через 7 месяцев» or recurrence cadence after the date on the record page */
const after = computed(() => {
  if ((props.variant !== 'prop' && props.variant !== 'table') || !props.rec.due) return ''
  const parts: string[] = []
  if (!late.value) {
    const rel = formatDueLong(props.rec.due, now.value).split(' · ')[1]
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
    class="inline-flex items-center gap-1"
    :class="[variant === 'card' ? 'gap-1.5' : 'truncate', late ? 'text-warn' : rec.due ? (variant === 'card' ? 'text-accent-ink' : 'text-highlighted') : 'text-toned']"
  ><UIcon
    v-if="variant === 'card'"
    name="i-lucide-calendar"
    class="size-4 shrink-0"
  /><span>{{ rec.due ? text : 'Без срока' }}</span><UIcon
    v-if="rec.due?.repeat"
    name="i-lucide-repeat"
    class="size-3 shrink-0 opacity-75"
    :aria-label="repeatText"
  /></span>
  <AdaptiveOverlay
    v-else
    v-model:open="open"
    title="Срок"
    :subtitle="rec.text"
    width="w-80"
    align="start"
    @closed="emit('closed')"
  >
    <template #trigger>
      <button
        type="button"
        class="group/due inline-flex min-w-0 cursor-pointer items-center text-left"
        :class="[
          late ? 'text-warn' : rec.due ? (variant === 'table' ? 'text-highlighted' : 'text-accent-ink') : 'text-toned',
          variant === 'card' ? '-mx-1.5 min-h-7 gap-1.5 rounded-item px-1.5 transition-colors hover:bg-hover active:bg-pressed' : 'gap-1',
          variant === 'table' ? '-ml-2 min-h-8 max-w-full rounded-item px-2 text-sm transition-colors hover:bg-hover active:bg-pressed lg:text-15' : '',
          variant === 'row' ? 'hit-44 relative -mr-1.5 h-7 shrink-0 rounded-badge px-1.5 text-meta active:bg-pressed' : '',
          variant === 'line' ? 'hit-44 relative -mx-1 h-5.5 shrink-0 rounded-badge px-1 text-meta hover:bg-hover active:bg-pressed' : '',
          variant === 'prop' ? '-mx-1.5 min-h-9.5 rounded-item px-1.5 text-record hover:bg-muted lg:min-h-10 lg:text-15' : '',
          !rec.due || variant === 'card' || variant === 'table' ? '' : variant === 'prop' ? 'lg:font-medium' : 'font-medium'
        ]"
        :aria-label="rec.due ? `Срок: ${text}${repeatText ? `, ${repeatText}` : ''}. Изменить` : 'Добавить срок'"
        :aria-expanded="open"
      >
        <UIcon
          v-if="(rec.due && variant !== 'table') || variant === 'card'"
          :name="variant === 'card' ? 'i-lucide-calendar' : 'i-lucide-clock-3'"
          class="shrink-0"
          :class="variant === 'card' ? 'size-4' : variant === 'prop' ? 'hidden size-3.5 lg:block' : 'size-3'"
        />
        <!-- On a narrow phone the date stays whole and «через 6 дней» gives way -->
        <span :class="variant === 'card' ? '' : after ? 'shrink-0' : 'truncate'">{{ text }}</span>
        <UIcon
          v-if="rec.due?.repeat && variant !== 'prop' && variant !== 'table'"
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
  </AdaptiveOverlay>
</template>
