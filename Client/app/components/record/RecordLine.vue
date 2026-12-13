<script setup lang="ts">
// A record shown outside its page (receipts, found cards, Поиск, Сегодня):
// the text, and under it «Задачи · сегодня, 10:00» (the bare place name first, then the date). The mark works everywhere.
import { computed } from 'vue'
import type { Rec } from '~/domain/types'
import { useDataStore } from '~/stores/data'
import { useNow } from '~/composables/useNow'
import { useToggleDone } from '~/composables/useToggleDone'
import { formatDue, formatDueBrief, isOverdue } from '~/domain/dates'
import { nb, splitMatch } from '~/domain/text'
import { bodyOf, isEmptyDoc } from '~/domain/body'
import RecordMark from '../common/RecordMark.vue'
import DueButton from './DueButton.vue'
import ActionMenu, { type MenuItem } from '../overlay/ActionMenu.vue'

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
  /** Multi-select mode active on a collecting list */
  selecting?: boolean
  /** Right of the text, 14 muted: the weekday under «На неделе» («ср», «завтра»); line 2 then names the place only */
  end?: string
  /** `end` is overdue («было вчера»): muted 500, as a collecting view's one warn word is its summary line's (v24) */
  endLate?: boolean
  /** A collecting view's row (v24): line 2 names the home page only, in muted, whatever `end` holds */
  aside?: boolean
  /** The note glyph on the right: with `end` unless said otherwise; a collecting view follows its «Заметка» switch */
  note?: boolean
  /** Interactive 1-tap due date button on the right (used in Сегодня) */
  dueEdit?: boolean
  /** Optional contextual «⋯» menu (used in Сегодня); omitted elsewhere */
  menu?: MenuItem[][]
  /** Why it is in «Связано» (v23), after the place in place of the date: «в тексте», ««Сначала дочитать …»» */
  reason?: string
}>(), { place: true, brief: false, query: '', density: 'card', selected: false, selecting: false, end: '', endLate: false, aside: false, note: undefined, dueEdit: false, menu: undefined, reason: '' })

const emit = defineEmits<{ 'open': [], 'toggle-select': [shiftKey: boolean] }>()
const data = useDataStore()
const now = useNow()
const toggleRec = useToggleDone()

const page = computed(() => data.pages[props.rec.pageId])
const where = computed(() => data.placeOf(props.rec).title)
const late = computed(() => !props.rec.done && isOverdue(props.rec.due, now.value))
const when = computed(() => {
  if (!props.rec.due || props.end || props.aside || props.dueEdit) return ''
  const d = props.brief ? formatDueBrief(props.rec.due, now.value) : formatDue(props.rec.due, now.value)
  return late.value ? `было ${d}` : d
})
const parts = computed(() => splitMatch(props.rec.text, props.query))
const tag = computed(() => props.rec.tags.includes('offline') ? 'ждёт сети' : props.rec.tags.includes('clarify') ? 'уточнить' : '')
const hasLine2 = computed(() => (props.place && where.value) || when.value || tag.value || props.reason)
const hasNote = computed(() => (props.note ?? !!props.end) && !isEmptyDoc(bodyOf(props.rec)))
const hasMenu = computed(() => !props.selecting && Boolean(props.menu?.length))

function onRowClick(e: MouseEvent) {
  if (props.selecting) emit('toggle-select', e.shiftKey)
  else emit('open')
}
</script>

<template>
  <div
    class="group/line flex items-start rounded-chip"
    :class="[
      density === 'card' ? 'min-h-10.5 pr-2.5 pl-0.5' : hasMenu ? 'min-h-10.5 pr-1' : 'min-h-10.5 pr-2.5',
      selecting && selected ? 'bg-sel' : ''
    ]"
  >
    <button
      v-if="selecting"
      type="button"
      role="checkbox"
      :aria-checked="selected"
      :aria-label="`Выбрать «${rec.text}»`"
      class="hit-44 relative mt-0.25 flex size-10 shrink-0 cursor-pointer items-center justify-center lg:mt-0.5 lg:size-9"
      @click="emit('toggle-select', $event.shiftKey)"
    >
      <span
        class="flex size-5 items-center justify-center rounded-[5px] border transition-colors"
        :class="selected ? 'border-accent bg-accent text-on-accent' : 'border-line2 bg-default'"
      >
        <UIcon
          v-if="selected"
          name="i-lucide-check"
          class="size-3.25 stroke-[2.5]"
        />
      </span>
    </button>
    <RecordMark
      v-else
      :rec="rec"
      :page="page"
      :size="density === 'card' ? 'sm' : 'md'"
      :area="density === 'card' ? 'tight' : 'row'"
      :class="density === 'list' ? 'mt-0.25 lg:mt-0.5 lg:size-9' : 'mt-0.5'"
      @toggle="toggleRec(rec)"
    />
    <button
      type="button"
      class="flex min-h-10.5 min-w-0 flex-1 cursor-pointer flex-col items-start justify-center gap-0.5 rounded-item py-1.5 pr-1.5 text-left transition-colors lg:hover:bg-hover"
      :class="[density === 'card' ? 'text-15' : 'pl-0.5 text-record leading-[1.35]', !selecting && selected ? 'bg-elevated' : '', { 'lg:py-1.75': aside }]"
      @click="onRowClick"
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
      v-if="dueEdit && rec.due && !selecting"
      class="mt-2 ml-2 flex shrink-0 items-center gap-2"
      @click.stop
    >
      <UIcon
        v-if="hasNote"
        name="i-lucide-file-text"
        class="size-4 text-toned"
        aria-label="есть заметка"
      />
      <DueButton
        :rec="rec"
        variant="line"
        :day="brief"
      />
    </span>
    <span
      v-else-if="end || hasNote"
      class="mt-2 ml-2 flex shrink-0 items-center gap-2.5 text-meta text-toned"
      :class="{ 'font-medium': endLate }"
    >
      <UIcon
        v-if="hasNote"
        name="i-lucide-file-text"
        class="size-4"
        aria-label="есть заметка"
      />{{ end }}
    </span>
    <span
      v-if="hasMenu"
      class="mt-0.5 ml-1 shrink-0 lg:opacity-0 lg:transition-opacity lg:group-hover/line:opacity-100 lg:group-focus-within/line:opacity-100 lg:has-[[aria-expanded=true]]:opacity-100"
      @click.stop
    >
      <ActionMenu
        :items="menu!"
        :title="rec.text"
        :label="`Действия: ${rec.text}`"
      />
    </span>
  </div>
</template>
