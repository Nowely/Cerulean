<script setup lang="ts">
// A record shown outside its page (receipts, found cards, Поиск, Сегодня):
// the text, and under it «Задачи · сегодня, 10:00» (the bare place name first, then the date). The mark works everywhere.
import { computed } from 'vue'
import type { Rec } from '~/domain/types'
import { useDataStore } from '~/stores/data'
import { useShareStore } from '~/stores/share'
import { useToday } from '~/composables/useNow'
import { useToggleDone } from '~/composables/useToggleDone'
import { formatDue, formatDueBrief, isOverdue } from '~/domain/dates'
import { nb } from '~/domain/text'
import { bodyOf, isEmptyDoc } from '~/domain/body'
import RecordMark from '../common/RecordMark.vue'
import CheckBox from '../common/CheckBox.vue'
import DueButton from './DueButton.vue'
import ActionMenu, { type MenuItem } from '../overlay/ActionMenu.vue'

const props = withDefaults(defineProps<{
  rec: Rec
  /** Only the time for a date of today (inside «Сегодня», whose «Просрочено» caption is its one warn signal) */
  brief?: boolean
  readonly?: boolean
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
}>(), { brief: false, readonly: false, selected: false, selecting: false, end: '', endLate: false, aside: false, note: undefined, dueEdit: false, menu: undefined, reason: '' })

const emit = defineEmits<{ 'open': [], 'toggle-select': [shiftKey: boolean] }>()
const data = useDataStore()
const share = useShareStore()
const today = useToday()
const toggleRec = useToggleDone()

const rowReadonly = computed(() => props.readonly || share.isReadonly(props.rec.pageId))
const rowSelecting = computed(() => props.selecting && !rowReadonly.value)
const page = computed(() => data.pages[props.rec.pageId])
const where = computed(() => data.placeOf(props.rec).title)
const late = computed(() => !props.rec.done && isOverdue(props.rec.due, today.value))
const when = computed(() => {
  if (!props.rec.due || props.end || props.aside || props.dueEdit) return ''
  const d = props.brief ? formatDueBrief(props.rec.due, today.value) : formatDue(props.rec.due, today.value)
  return late.value ? `было ${d}` : d
})
const hasLine2 = computed(() => Boolean(where.value || when.value || props.reason))
const hasNote = computed(() => (props.note ?? !!props.end) && !isEmptyDoc(bodyOf(props.rec)))
const hasMenu = computed(() => !props.selecting && Boolean(props.menu?.length))

function onRowClick(e: MouseEvent) {
  if (rowSelecting.value) emit('toggle-select', e.shiftKey)
  else emit('open')
}
</script>

<template>
  <div
    class="group/line flex min-h-10.5 items-start rounded-chip transition-colors lg:hover:bg-hover"
    :class="[
      hasMenu ? 'pr-1' : 'pr-2.5',
      rowSelecting && selected ? 'bg-sel' : ''
    ]"
  >
    <CheckBox
      v-if="rowSelecting"
      :checked="selected"
      :label="`Выбрать «${rec.text}»`"
      hit="row"
      class="mt-0.25 lg:mt-0.5"
      @toggle="e => emit('toggle-select', e.shiftKey)"
    />
    <RecordMark
      v-else
      :rec="rec"
      :page="page"
      :readonly="rowReadonly"
      size="md"
      area="row"
      class="mt-0.25 lg:mt-0.5 lg:size-9"
      @toggle="toggleRec(rec)"
    />
    <button
      type="button"
      class="flex min-h-10.5 min-w-0 flex-1 cursor-pointer flex-col items-start justify-center gap-0.5 rounded-item py-1.5 pr-1.5 pl-0.5 text-left text-record leading-[1.35]"
      :class="[!rowSelecting && selected ? 'bg-elevated' : '', { 'lg:py-1.75': aside }]"
      @click="onRowClick"
    >
      <span
        class="line-clamp-2 max-w-full break-words text-highlighted"
        :class="{ 'text-dimmed line-through': rec.done }"
      >
        {{ nb(rec.text) }}
      </span>
      <span
        v-if="hasLine2"
        class="max-w-full truncate text-caption font-normal"
        :class="[late && !brief && !reason && !end && !aside ? 'text-warn' : 'text-toned', { 'lg:text-13': aside }]"
      >
        <template v-if="reason">{{ where ? `${where} · ${reason}` : reason }}</template>
        <template v-else>
          <template v-if="where">{{ where }}</template>
          <template v-if="where && when"> · </template>
          <template v-if="when">{{ when }}</template>
        </template>
      </span>
    </button>
    <span
      v-if="dueEdit && rec.due && !rowSelecting"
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
        :readonly="rowReadonly"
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
