<script setup lang="ts">
import { computed, nextTick, ref, shallowRef, useTemplateRef } from 'vue'
import type { Id, Page, Rec } from '~/domain/types'
import { bodyOf, docText } from '~/domain/body'
import { formatDue } from '~/domain/dates'
import { pageColor } from '~/domain/look'
import { useDataStore } from '~/stores/data'
import { TRIAGE_BATCH, useInboxTriage, type TriageRow } from '~/composables/useInboxTriage'
import { useLater } from '~/composables/useLater'
import { useToday } from '~/composables/useNow'
import { usePinHeader } from '~/composables/useScreenHeader'
import CheckBox from '../common/CheckBox.vue'
import PageTile from '../common/PageTile.vue'
import AdaptiveOverlay from '../overlay/AdaptiveOverlay.vue'

const props = defineProps<{ page: Page, records: Rec[] }>()
const emit = defineEmits<{ close: [] }>()
const data = useDataStore()
const later = useLater()
const today = useToday()
usePinHeader('inbox-triage', () => true)
const {
  rows, targets, destination, selected, missing, loading, applying, failed, moreCount, showMore, assign, toggle, toggleAll, apply
} = useInboxTriage(props.records)

const source = computed(() => {
  if (loading.value) return { icon: 'i-lucide-loader-circle', label: 'Подбираем страницы…' }
  const history = rows.value.some(r => r.source === 'history' && destination(r))
  if (rows.value.some(r => r.source === 'ai' && destination(r))) {
    return { icon: 'i-lucide-sparkles', label: history ? 'ИИ и история' : 'Подсказки ИИ' }
  }
  if (history) return { icon: 'i-lucide-history', label: 'По истории' }
  return { icon: 'i-lucide-hand', label: 'Вручную' }
})

const list = useTemplateRef<HTMLUListElement>('list')
const expanded = ref<Id>()
const items = computed(() => rows.value.map(row => ({
  row,
  page: destination(row),
  note: docText(bodyOf(row.rec), data.nameOf).trim()
})))

async function append() {
  const first = rows.value.length
  showMore()
  await nextTick()
  list.value?.children[first]?.scrollIntoView({ block: 'start' })
}

// The same picker assigns a single row, the gaps in a selection, or the whole selection.
const picking = ref(false)
const picker = shallowRef<{ anchor: HTMLElement, batch: TriageRow[], title: string, single?: TriageRow }>()
function pick(event: MouseEvent, scope: 'common' | 'missing' | TriageRow) {
  const anchor = event.currentTarget as HTMLElement
  if (scope === 'common') picker.value = { anchor, batch: selected.value, title: 'Выбрать общую страницу' }
  else if (scope === 'missing') picker.value = { anchor, batch: missing.value, title: 'Выбрать страницу' }
  else picker.value = { anchor, batch: [scope], title: 'Выбрать страницу', single: scope }
  picking.value = true
  void later.load()
}
function choose(id: Id | null) {
  if (picker.value) assign(picker.value.batch, id)
  picking.value = false
}

defineExpose({
  count: computed(() => selected.value.length),
  missing: computed(() => missing.value.length),
  allMissing: computed(() => missing.value.length > 1 && missing.value.length === selected.value.length),
  hasTargets: computed(() => targets.value.length > 0),
  applying: computed(() => applying.value),
  pick,
  confirm: async () => {
    const res = await apply()
    if (res === 'moved' || res === 'stale') emit('close')
  }
})
</script>

<template>
  <section
    data-inbox-triage
    aria-label="Разобрать Входящие"
    class="mx-auto w-full max-w-204 pb-4 lg:px-8"
  >
    <div class="flex min-h-14 items-center gap-2.5 border-b border-line px-4 lg:min-h-16 lg:px-0">
      <PageTile :glyph="page.glyph" />
      <h1 class="min-w-0 truncate text-title text-highlighted">
        {{ page.title }}
      </h1>
      <span class="shrink-0 text-13 text-toned tabular-nums">
        {{ records.length > TRIAGE_BATCH ? `${rows.length} из ${records.length}` : records.length }}
      </span>
    </div>
    <p
      v-if="!targets.length"
      class="px-4 py-4 text-sm text-toned lg:px-0"
    >
      Создайте хотя бы одну страницу, чтобы раскладывать туда записи.
    </p>
    <template v-else>
      <div class="sticky top-(--sticky-top,0px) z-1 flex min-h-11 items-center gap-2 border-b border-line bg-canvas px-4 text-13 text-toned lg:px-0">
        <div
          class="min-w-0 flex-1"
          role="status"
        >
          <span class="flex items-center gap-1">
            <UIcon
              :name="source.icon"
              class="size-4 shrink-0"
              :class="{ 'animate-spin': loading }"
            />
            {{ source.label }}
          </span>
          <span v-if="failed">ИИ недоступен</span>
        </div>
        <span class="shrink-0 tabular-nums">Выбрано: {{ selected.length }}</span>
        <button
          type="button"
          class="h-11 shrink-0 cursor-pointer font-medium text-accent-ink hover:underline"
          @click="toggleAll"
        >
          {{ selected.length ? 'Снять выбор' : 'Выбрать все' }}
        </button>
      </div>
      <ul
        ref="list"
        class="pr-4 pl-1 lg:pr-0 lg:pl-0"
      >
        <li
          v-for="{ row, page: target, note } in items"
          :key="row.rec.id"
          class="flex min-h-13.5 scroll-mt-14 items-center gap-1"
        >
          <CheckBox
            :checked="row.checked"
            :label="`Выбрать «${row.rec.text}»`"
            class="size-11"
            hit="none"
            @toggle="toggle(row)"
          />
          <div class="flex min-w-0 flex-1 items-center gap-2 self-stretch border-b border-line">
            <component
              :is="note ? 'button' : 'div'"
              :type="note ? 'button' : undefined"
              class="min-w-0 flex-1 py-2 text-left text-15 wrap-anywhere text-highlighted"
              :class="{ 'min-h-11 cursor-pointer': note }"
              :aria-expanded="note ? expanded === row.rec.id : undefined"
              @click="note && (expanded = expanded === row.rec.id ? undefined : row.rec.id)"
            >
              <span>{{ row.rec.text }}</span>
              <span
                v-if="row.rec.due"
                class="flex items-center gap-1 text-meta text-toned"
              >
                <UIcon
                  name="i-lucide-calendar"
                  class="size-3.5 shrink-0"
                />
                {{ formatDue(row.rec.due, today) }}
              </span>
              <span
                v-if="note"
                class="flex items-start gap-1 text-meta text-toned"
              >
                <UIcon
                  name="i-lucide-align-left"
                  class="mt-0.5 size-3.5 shrink-0"
                />
                <span :class="expanded === row.rec.id ? 'whitespace-pre-line' : 'truncate'">{{ note }}</span>
              </span>
            </component>
            <button
              type="button"
              class="flex min-h-11 max-w-[max(7.5rem,42%)] min-w-0 shrink-0 cursor-pointer items-center justify-end text-13 lg:max-w-56"
              :aria-label="`Страница для «${row.rec.text}»`"
              aria-haspopup="dialog"
              @click="pick($event, row)"
            >
              <span
                class="flex min-h-7 min-w-0 items-center gap-1.5 rounded-chip px-2 hover:bg-hover active:bg-pressed"
                :class="target && row.checked ? 'bg-accent-soft text-accent-ink' : target ? 'bg-muted text-toned' : 'text-toned'"
              >
                <PageTile
                  v-if="target"
                  :glyph="target.glyph"
                  :size="16"
                />
                <span class="truncate">{{ target ? target.title || 'Без названия' : 'Выбрать' }}</span>
                <UIcon
                  name="i-lucide-chevron-down"
                  class="size-3.5 shrink-0"
                />
              </span>
            </button>
          </div>
        </li>
      </ul>
      <button
        v-if="moreCount"
        type="button"
        class="h-11 w-full cursor-pointer rounded-item text-sm text-accent-ink hover:bg-hover active:bg-pressed"
        @click="append"
      >
        Показать ещё {{ moreCount }}
      </button>
      <AdaptiveOverlay
        v-model:open="picking"
        :anchor="picker?.anchor"
        :title="picker?.title ?? 'Выбрать страницу'"
        :subtitle="picker?.single?.rec.text"
        stacked
      >
        <button
          v-if="picker?.single"
          type="button"
          class="flex min-h-11 w-full cursor-pointer items-center gap-2.5 rounded-chip px-3 text-left text-sm text-toned hover:bg-hover active:bg-pressed"
          @click="choose(null)"
        >
          <PageTile :glyph="page.glyph" />
          Оставить во Входящих
        </button>
        <button
          v-for="p in targets"
          :key="p.id"
          type="button"
          class="flex min-h-11 w-full cursor-pointer items-center gap-2.5 rounded-chip px-3 text-left text-sm text-highlighted hover:bg-hover active:bg-pressed"
          @click="choose(p.id)"
        >
          <PageTile
            :glyph="p.glyph"
            :color="pageColor(p)"
            tint
          />
          <span class="min-w-0 flex-1 wrap-anywhere">{{ p.title || 'Без названия' }}</span>
          <UIcon
            v-if="picker?.single?.pageId === p.id"
            name="i-lucide-check"
            class="size-4.5 shrink-0 text-accent"
          />
        </button>
      </AdaptiveOverlay>
    </template>
  </section>
</template>
