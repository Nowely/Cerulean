<script setup lang="ts">
// «Сегодня» layout inside PageView: overdue/today groups with 1-tap rescue, collapsible «На неделе» strip
// (persisted in settings.folded), and collapsible «Выполнено сегодня» archive.
import { computed, ref } from 'vue'
import { useRouter } from '#imports'
import type { Rec } from '~/domain/types'
import { useDataStore } from '~/stores/data'
import { useShareStore } from '~/stores/share'
import { useToday } from '~/composables/useNow'
import { usePeek } from '~/composables/usePeek'
import { useRecordActions } from '~/composables/useRecordActions'
import { dueThisWeek, dueToday } from '~/domain/summary'
import { dayKey, weekday } from '~/domain/dates'
import { groupByDue, matchesQuery } from '~/domain/views'
import { clip } from '~/domain/text'
import type { MenuItem } from '../../overlay/ActionMenu.vue'
import RecordLine from '../../record/RecordLine.vue'

const props = defineProps<{
  full: boolean
  query: string
}>()

const data = useDataStore()
const share = useShareStore()
const today = useToday()
const peek = usePeek()
const router = useRouter()
const recordActions = useRecordActions()

const hasQuery = computed(() => Boolean(props.query.trim()))
function matchesOwnerQuery(r: Rec) {
  return !hasQuery.value || matchesQuery(r, props.query, data.pages[r.pageId], today.value, data.nameOf)
}

const todayGroups = computed(() => groupByDue(dueToday(data.liveRecords, today.value, data.leaving).filter(matchesOwnerQuery), today.value))
const writableOverdue = computed(() => (todayGroups.value.find(g => g.key === 'late')?.records ?? []).filter(r => !share.isReadonly(r.pageId)))
const todayDoneOpen = ref(false)
const todayDone = computed(() => {
  const key = dayKey(today.value)
  return data.liveRecords
    .filter(r => (!r.parentId || r.due) && r.done && !(r.id in data.leaving) && r.doneAt && dayKey(r.doneAt) === key && matchesOwnerQuery(r))
    .sort((a, b) => (b.doneAt ?? b.addedAt) - (a.doneAt ?? a.addedAt))
})

function rescueOverdue() {
  const targets = writableOverdue.value
  if (!targets.length) return
  const undo = data.bulkSetDue(targets, { date: dayKey(today.value) })
  recordActions.undoNotice(`Перенесено на сегодня: ${targets.length}`, undo)
}

/**
 * Сегодня (v23, B4, M15): after today the folding «На неделе», the six days after it. It starts folded, or open when
 * nothing is due today, and then stays as it was left (kept with the other folds in settings)
 */
const week = computed(() => dueThisWeek(data.liveRecords, today.value, data.leaving).filter(matchesOwnerQuery))
const WEEK = 'today-week:'
const weekOpen = computed(() => {
  const left = data.settings.folded.find(k => k.startsWith(WEEK))
  return left ? left === `${WEEK}open` : !todayGroups.value.length
})
function toggleWeek() {
  data.setSettings({ folded: [...data.settings.folded.filter(k => !k.startsWith(WEEK)), `${WEEK}${weekOpen.value ? 'folded' : 'open'}`] })
}

function todayMenu(r: Rec): MenuItem[][] {
  const readonly = share.isReadonly(r.pageId)
  const hostPage = data.pages[r.pageId]
  const openGroup: MenuItem[] = [
    { label: 'Открыть запись', icon: 'i-lucide-arrow-up-right', onSelect: () => void router.push(`/r/${r.id}`) },
    ...(hostPage && !hostPage.deletedAt
      ? [{ label: `Открыть страницу «${clip(hostPage.title || 'Без названия', 24)}»`, icon: 'i-lucide-file-text', onSelect: () => void router.push(`/p/${hostPage.id}`) }]
      : [])
  ]
  const orgGroup: MenuItem[] = readonly
    ? []
    : [
        recordActions.favoriteItem(() => r),
        ...(r.parentId ? [] : [{ label: 'Переместить на другую страницу', icon: 'i-lucide-folder-input', onSelect: () => recordActions.move([r.id]) }])
      ]
  return [
    openGroup,
    ...(orgGroup.length ? [orgGroup] : []),
    ...(readonly ? [] : [[{ label: 'Удалить', icon: 'i-lucide-trash-2', danger: true, onSelect: () => recordActions.remove([r.id]) }]])
  ]
}
</script>

<template>
  <section
    v-for="g in todayGroups"
    :key="g.key"
    :aria-label="g.label"
  >
    <div class="flex items-center justify-between gap-2 px-4 pt-3 lg:px-0 lg:pt-4 lg:pb-1">
      <h3
        class="text-cap leading-6 lg:leading-5"
        :class="g.tone === 'warn' ? 'text-warn' : 'text-toned'"
      >
        {{ g.label }}
      </h3>
      <button
        v-if="full && g.key === 'late' && writableOverdue.length"
        type="button"
        class="hit-44 relative cursor-pointer rounded-item px-2 py-0.5 text-13 font-medium text-accent-ink transition-colors hover:bg-hover active:bg-pressed"
        @click="rescueOverdue"
      >
        Перенести на сегодня
      </button>
    </div>
    <RecordLine
      v-for="r in g.records"
      :key="r.id"
      :rec="r"
      brief
      :due-edit="full"
      :menu="full ? todayMenu(r) : undefined"
      class="mx-1 lg:mx-0"
      @open="peek.peek({ kind: 'record', id: r.id })"
    />
  </section>
  <section
    v-if="week.length"
    aria-label="На неделе"
  >
    <h3 class="px-4 pt-3 text-cap leading-6 lg:px-0 lg:pt-4 lg:pb-1 lg:leading-5">
      <span
        v-if="hasQuery"
        class="text-toned"
      >На неделе</span>
      <button
        v-else
        type="button"
        class="hit-44 flex cursor-pointer items-center gap-1 text-toned hover:text-highlighted"
        :aria-expanded="weekOpen"
        @click="toggleWeek"
      >
        На неделе
        <span
          v-if="!weekOpen"
          class="font-normal text-dimmed tabular-nums"
        >· {{ week.length }}</span>
        <UIcon
          name="i-lucide-chevron-down"
          class="size-3 shrink-0 text-dimmed transition-transform duration-150"
          :class="weekOpen ? '' : '-rotate-90'"
        />
      </button>
    </h3>
    <template v-if="hasQuery || weekOpen">
      <RecordLine
        v-for="r in week"
        :key="r.id"
        :rec="r"
        :end="full ? '' : weekday(r.due!.date, today)"
        :due-edit="full"
        :menu="full ? todayMenu(r) : undefined"
        class="mx-1 lg:mx-0"
        @open="peek.peek({ kind: 'record', id: r.id })"
      />
    </template>
  </section>
  <p
    v-if="!todayGroups.length && !week.length && !todayDone.length"
    class="px-5 py-6 text-meta text-toned lg:px-0"
  >
    {{ query.trim() ? 'Ничего не нашлось' : 'На сегодня ничего не запланировано.' }}
  </p>
  <p
    v-else-if="!todayGroups.length && todayDone.length && !query.trim()"
    class="px-5 pt-4 pb-1 text-meta text-toned lg:px-0"
  >
    На сегодня всё сделано.
  </p>
  <section
    v-if="todayDone.length"
    aria-label="Выполнено сегодня"
  >
    <h3 class="px-4 pt-3 text-cap leading-6 lg:px-0 lg:pt-4 lg:pb-1 lg:leading-5">
      <span
        v-if="hasQuery"
        class="flex items-center gap-1 text-toned"
      >
        Выполнено сегодня
        <span class="font-normal text-dimmed tabular-nums">· {{ todayDone.length }}</span>
      </span>
      <button
        v-else
        type="button"
        class="hit-44 flex cursor-pointer items-center gap-1 text-toned hover:text-highlighted"
        :aria-expanded="todayDoneOpen"
        @click="todayDoneOpen = !todayDoneOpen"
      >
        Выполнено сегодня
        <span class="font-normal text-dimmed tabular-nums">· {{ todayDone.length }}</span>
        <UIcon
          name="i-lucide-chevron-down"
          class="size-3 shrink-0 text-dimmed transition-transform duration-150"
          :class="todayDoneOpen ? '' : '-rotate-90'"
        />
      </button>
    </h3>
    <template v-if="hasQuery || todayDoneOpen">
      <RecordLine
        v-for="r in todayDone"
        :key="r.id"
        :rec="r"
        :menu="full ? todayMenu(r) : undefined"
        class="mx-1 opacity-75 lg:mx-0"
        @open="peek.peek({ kind: 'record', id: r.id })"
      />
    </template>
  </section>
</template>
