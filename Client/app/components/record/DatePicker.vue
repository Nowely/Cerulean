<script setup lang="ts">
// Unified compact mobile-first DatePicker: 1-tap presets (Сегодня / Завтра / Суббота / След. пн),
// compact 7-column month calendar grid, optional time presets + exact HH:MM input, and optional
// recurrence rule pills. Shared by DueButton, custom date properties, and FlowField.
import { computed, ref, watch } from 'vue'
import type { Due, RepeatRule } from '~/domain/types'
import { useToday } from '~/composables/useNow'
import { datePresets, dayKey, formatRepeat, keyToDate, monthGrid, MONTHS_GEN, MONTHS_NOM } from '~/domain/dates'

const props = withDefaults(defineProps<{
  date: string | null
  time?: string
  repeat?: RepeatRule
  showTime?: boolean
  showRepeat?: boolean
  clearLabel?: string
  allowClear?: boolean
}>(), { time: undefined, repeat: undefined, showTime: false, showRepeat: false, clearLabel: 'Без срока', allowClear: false })

const emit = defineEmits<{ change: [due: Due | null], close: [] }>()

const todayTs = useToday()
const today = computed(() => dayKey(todayTs.value))
const month = ref((props.date ?? today.value).slice(0, 7))

watch(() => props.date, (d) => {
  if (d) month.value = d.slice(0, 7)
})

const WEEK = ['пн', 'вт', 'ср', 'чт', 'пт', 'сб', 'вс']
const TIMES = ['9:00', '10:00', '12:00', '19:00']
const REPEATS: { key: string, label: string, rule: RepeatRule | undefined }[] = [
  { key: 'none', label: 'Нет', rule: undefined },
  { key: 'day', label: 'Каждый день', rule: { every: 1, unit: 'day' } },
  { key: 'weekdays', label: 'По будням', rule: { every: 1, unit: 'day', weekdays: true } },
  { key: 'week', label: 'Неделя', rule: { every: 1, unit: 'week' } },
  { key: 'month', label: 'Месяц', rule: { every: 1, unit: 'month' } }
]

const presets = computed(() => datePresets(todayTs.value))
const days = computed(() => monthGrid(month.value))
const monthTitle = computed(() => {
  const d = keyToDate(`${month.value}-01`)
  return `${MONTHS_NOM[d.getMonth()]} ${d.getFullYear()}`
})

function normalizeTime(raw?: string): string | undefined {
  const match = /^\s*(\d{1,2}):(\d{2})\s*$/.exec(raw ?? '')
  if (!match) return undefined
  const hours = Number(match[1])
  const minutes = Number(match[2])
  if (hours < 0 || hours > 23 || minutes < 0 || minutes > 59) return undefined
  return `${hours}:${match[2]}`
}

const normalizedTime = computed(() => normalizeTime(props.time))

function formatDayLabel(key: string): string {
  const d = keyToDate(key)
  return `${d.getDate()} ${MONTHS_GEN[d.getMonth()]} ${d.getFullYear()}`
}

function stepMonth(delta: number) {
  const d = keyToDate(`${month.value}-01`)
  d.setMonth(d.getMonth() + delta)
  month.value = dayKey(d).slice(0, 7)
}

function buildDue(date: string, time: string | undefined, repeat: RepeatRule | undefined): Due {
  return {
    date,
    ...(props.showTime && time ? { time } : {}),
    ...(props.showRepeat && repeat ? { repeat } : {})
  }
}

function pickDate(key: string) {
  month.value = key.slice(0, 7)
  emit('change', buildDue(key, normalizedTime.value, props.repeat))
  if (!props.showTime && !props.showRepeat) emit('close')
}

function pickTime(t: string | undefined) {
  const baseDate = props.date ?? today.value
  const nextTime = !t || normalizedTime.value === t ? undefined : t
  emit('change', buildDue(baseDate, nextTime, props.repeat))
}

const timeInputValue = computed(() => {
  const t = normalizedTime.value
  if (!t) return ''
  const [h, m] = t.split(':')
  return `${String(Number(h)).padStart(2, '0')}:${m}`
})

function onCustomTime(e: Event) {
  const raw = (e.target as HTMLInputElement).value
  if (!raw) {
    if (props.date) emit('change', buildDue(props.date, undefined, props.repeat))
    return
  }
  const formatted = normalizeTime(raw)
  if (!formatted) return
  emit('change', buildDue(props.date ?? today.value, formatted, props.repeat))
}

function sameRepeat(a: RepeatRule | undefined, b: RepeatRule | undefined): boolean {
  if (!a && !b) return true
  if (!a || !b) return false
  return a.every === b.every && a.unit === b.unit && !!a.weekdays === !!b.weekdays
}

const isCustomRepeat = computed(() => !!props.repeat && !REPEATS.some(r => sameRepeat(r.rule, props.repeat)))

function pickRepeat(rule: RepeatRule | undefined) {
  if (!rule) {
    if (props.date) emit('change', buildDue(props.date, normalizedTime.value, undefined))
    return
  }
  emit('change', buildDue(props.date ?? today.value, normalizedTime.value, rule))
}

function clear() {
  emit('change', null)
  emit('close')
}
</script>

<template>
  <div
    class="flex flex-col gap-2 px-2 pb-2"
    data-date-picker
  >
    <!-- 1-tap quick date presets -->
    <div class="grid grid-cols-4 gap-1">
      <button
        v-for="p in presets"
        :key="p.key"
        type="button"
        class="hit-y-44 relative flex h-9.5 cursor-pointer items-center justify-center rounded-item px-1.5 text-xs font-medium transition-colors lg:h-8"
        :class="date === p.key ? 'bg-accent-soft text-accent-ink ring-1 ring-inset ring-accent' : 'bg-btn text-highlighted hover:bg-btn-pressed active:bg-btn-pressed'"
        :aria-pressed="date === p.key"
        @click="pickDate(p.key)"
      >
        <span class="truncate">{{ p.label }}</span>
      </button>
    </div>

    <!-- Compact 7-column month calendar grid -->
    <div class="rounded-card border border-line bg-card/55 p-2 tabular-nums">
      <div class="mb-1 flex items-center justify-between gap-1">
        <button
          type="button"
          class="flex size-9 cursor-pointer items-center justify-center rounded-item text-toned transition-colors hover:bg-hover hover:text-highlighted active:bg-pressed lg:size-7"
          aria-label="Предыдущий месяц"
          @click="stepMonth(-1)"
        >
          <UIcon
            name="i-lucide-chevron-left"
            class="size-4"
          />
        </button>
        <span class="text-13 font-medium text-highlighted">{{ monthTitle }}</span>
        <button
          type="button"
          class="flex size-9 cursor-pointer items-center justify-center rounded-item text-toned transition-colors hover:bg-hover hover:text-highlighted active:bg-pressed lg:size-7"
          aria-label="Следующий месяц"
          @click="stepMonth(1)"
        >
          <UIcon
            name="i-lucide-chevron-right"
            class="size-4"
          />
        </button>
      </div>
      <div class="grid grid-cols-7 gap-y-0.5 text-center">
        <span
          v-for="w in WEEK"
          :key="w"
          class="pb-0.5 text-xs text-dimmed"
        >{{ w }}</span>
        <button
          v-for="d in days"
          :key="d"
          type="button"
          class="mx-auto flex size-9 cursor-pointer items-center justify-center rounded-full text-13 transition-colors lg:size-8"
          :class="date === d
            ? 'bg-accent font-medium text-on-accent'
            : d === today
              ? 'font-medium text-accent-ink ring-[1.5px] ring-accent ring-inset hover:bg-hover'
              : d.slice(0, 7) !== month
                ? 'text-dimmed hover:bg-hover'
                : 'text-highlighted hover:bg-hover'"
          :aria-label="formatDayLabel(d)"
          :aria-pressed="date === d"
          @click="pickDate(d)"
        >
          {{ keyToDate(d).getDate() }}
        </button>
      </div>
    </div>

    <!-- Optional time selector: quick presets + custom HH:MM -->
    <div
      v-if="showTime"
      class="flex flex-col gap-1"
    >
      <div class="flex items-center justify-between px-0.5">
        <span class="text-cap text-toned">Время</span>
        <button
          v-if="normalizedTime"
          type="button"
          class="-mr-2 inline-flex min-h-8 cursor-pointer items-center rounded-item px-2 text-xs text-toned transition-colors hover:bg-hover hover:text-highlighted active:bg-pressed lg:min-h-7"
          @click="pickTime(undefined)"
        >
          Убрать время
        </button>
      </div>
      <div class="flex flex-wrap items-center gap-1.5">
        <button
          v-for="t in TIMES"
          :key="t"
          type="button"
          class="inline-flex h-9.5 cursor-pointer items-center rounded-item px-2.5 text-13 tabular-nums transition-colors lg:h-8"
          :class="normalizedTime === t ? 'bg-accent-soft text-accent-ink ring-1 ring-inset ring-accent' : 'bg-btn text-highlighted hover:bg-btn-pressed active:bg-btn-pressed'"
          :aria-pressed="normalizedTime === t"
          @click="pickTime(t)"
        >
          {{ t }}
        </button>
        <input
          type="time"
          :value="timeInputValue"
          aria-label="Своё время"
          class="h-9.5 min-w-28 flex-1 rounded-item border border-line bg-default px-2 text-input text-highlighted tabular-nums outline-none focus:border-accent lg:h-8 lg:text-13"
          @change="onCustomTime"
        >
      </div>
    </div>

    <!-- Optional recurrence selector -->
    <div
      v-if="showRepeat"
      class="flex flex-col gap-1"
    >
      <span class="px-0.5 text-cap text-toned">Повтор</span>
      <div class="flex flex-wrap gap-1.5">
        <button
          v-for="r in REPEATS"
          :key="r.key"
          type="button"
          class="inline-flex h-9 cursor-pointer items-center rounded-item px-2.5 text-xs transition-colors lg:h-7.5"
          :class="sameRepeat(repeat, r.rule) ? 'bg-accent-soft font-medium text-accent-ink ring-1 ring-inset ring-accent' : 'bg-btn text-highlighted hover:bg-btn-pressed active:bg-btn-pressed'"
          :aria-pressed="sameRepeat(repeat, r.rule)"
          @click="pickRepeat(r.rule)"
        >
          {{ r.label }}
        </button>
        <span
          v-if="isCustomRepeat"
          class="inline-flex h-9 items-center rounded-item bg-accent-soft px-2.5 text-xs font-medium text-accent-ink ring-1 ring-inset ring-accent lg:h-7.5"
        >
          {{ formatRepeat(repeat) }}
        </span>
      </div>
    </div>

    <!-- Footer: Clear & Done -->
    <div
      v-if="date || allowClear || showTime || showRepeat"
      class="flex items-center justify-between gap-2 border-t border-line pt-2"
    >
      <button
        v-if="clearLabel && (date || allowClear)"
        type="button"
        class="-ml-1.5 inline-flex min-h-11 cursor-pointer items-center rounded-item px-2 text-sm text-toned transition-colors hover:bg-hover hover:text-highlighted active:bg-pressed lg:min-h-8"
        @click="clear"
      >
        {{ clearLabel }}
      </button>
      <span v-else />
      <UButton
        v-if="showTime || showRepeat"
        size="lg"
        color="primary"
        variant="solid"
        class="lg:h-8 lg:px-3 lg:text-xs"
        @click="emit('close')"
      >
        Готово
      </UButton>
    </div>
  </div>
</template>
