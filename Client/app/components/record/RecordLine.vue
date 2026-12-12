<script setup lang="ts">
// A record shown outside its page (receipts, found cards, Поиск, Сегодня):
// the text, and under it «Задачи · сегодня, 10:00» (the bare place name first, then the date). The mark works everywhere.
import { computed } from 'vue'
import type { Rec } from '~/domain/types'
import { useDataStore } from '~/stores/data'
import { useNow } from '~/composables/useNow'
import { formatDue, formatDueBrief, isOverdue } from '~/domain/dates'
import { nb, splitMatch } from '~/domain/text'
import { bodyOf, isEmptyDoc } from '~/domain/body'
import RecordMark from '../common/RecordMark.vue'

const props = withDefaults(defineProps<{
  rec: Rec
  /** «Задачи» on line 2; off where the place is already said (a receipt) */
  place?: boolean
  /** Only the time for a date of today (inside «Сегодня», whose «Просрочено» caption is its one warn signal) */
  brief?: boolean
  /** Highlight a search match */
  query?: string
  density?: 'card' | 'list'
  selected?: boolean
  /** Right of the text, 14 muted: the weekday under «На неделе» («ср», «завтра»); line 2 then names the place only */
  end?: string
  /** `end` is overdue («было вчера»): muted 500, as a collecting view's one warn word is its summary line's (v24) */
  endLate?: boolean
  /** A collecting view's row (v24): line 2 names the home page only, in muted, whatever `end` holds */
  aside?: boolean
  /** The note glyph on the right: with `end` unless said otherwise; a collecting view follows its «Заметка» switch */
  note?: boolean
  /** Why it is in «Связано» (v23), after the place in place of the date: «в тексте», ««Сначала дочитать …»» */
  reason?: string
}>(), { place: true, brief: false, query: '', density: 'card', selected: false, end: '', endLate: false, aside: false, note: undefined, reason: '' })

const emit = defineEmits<{ open: [] }>()
const data = useDataStore()
const now = useNow()

const page = computed(() => data.pages[props.rec.pageId])
const where = computed(() => data.placeOf(props.rec).title)
const late = computed(() => !props.rec.done && isOverdue(props.rec.due, now.value))
const when = computed(() => {
  if (!props.rec.due || props.end || props.aside) return ''
  const d = props.brief ? formatDueBrief(props.rec.due, now.value) : formatDue(props.rec.due, now.value)
  return late.value ? `было ${d}` : d
})
const parts = computed(() => splitMatch(props.rec.text, props.query))
const tag = computed(() => props.rec.tags.includes('offline') ? 'ждёт сети' : props.rec.tags.includes('clarify') ? 'уточнить' : '')
const hasLine2 = computed(() => (props.place && where.value) || when.value || tag.value || props.reason)
const hasNote = computed(() => (props.note ?? !!props.end) && !isEmptyDoc(bodyOf(props.rec)))
</script>

<template>
  <div
    class="flex items-start"
    :class="density === 'card' ? 'min-h-11 pr-3 pl-0.5' : 'min-h-11 pr-3'"
  >
    <RecordMark
      :rec="rec"
      :page="page"
      :size="density === 'card' ? 'sm' : 'md'"
      :area="density === 'card' ? 'tight' : 'row'"
      :class="density === 'list' ? 'lg:mt-0.5 lg:size-9' : ''"
      @toggle="data.toggleDone(rec.id)"
    />
    <button
      type="button"
      class="flex min-h-11 min-w-0 flex-1 cursor-pointer flex-col items-start justify-center gap-0.5 rounded-item py-2 pr-1.5 text-left"
      :class="[density === 'card' ? 'text-15' : 'pl-0.5 text-record leading-[1.35]', selected ? 'bg-elevated' : '', { 'lg:py-1.75': aside }]"
      @click="emit('open')"
    >
      <span
        class="line-clamp-2 max-w-full break-words text-highlighted"
        :class="{ 'text-dimmed line-through': rec.done }"
      >
        <template v-if="parts.mid">{{ parts.pre }}<mark class="rounded-xs bg-text-sel font-semibold text-highlighted dark:bg-accent/30">{{ parts.mid }}</mark>{{ parts.post }}</template>
        <template v-else>{{ nb(rec.text) }}</template>
      </span>
      <span
        v-if="hasLine2"
        class="max-w-full truncate text-caption font-normal"
        :class="[late && !brief && !reason && !end && !aside ? 'text-warn' : 'text-toned', { 'lg:text-13': aside }]"
      >
        <template v-if="reason">{{ place && where ? `${where} · ${reason}` : reason }}</template>
        <template v-else>
          <template v-if="place && where">{{ where }}</template>
          <template v-if="place && where && (when || tag)"> · </template>
          <template v-if="when">{{ when }}</template>
          <template v-if="when && tag"> · </template>
          <span
            v-if="tag"
            :class="tag === 'уточнить' ? 'text-accent-ink' : ''"
          >{{ tag }}</span>
        </template>
      </span>
    </button>
    <span
      v-if="end || hasNote"
      class="mt-2.5 ml-2 flex shrink-0 items-center gap-2.5 text-meta text-toned lg:mt-2"
      :class="{ 'font-medium': endLate }"
    >
      <UIcon
        v-if="hasNote"
        name="i-lucide-file-text"
        class="size-4"
        aria-label="есть заметка"
      />{{ end }}
    </span>
  </div>
</template>
