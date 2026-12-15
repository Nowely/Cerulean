<script setup lang="ts">
// 1-Tap Batch Inbox Triage: explicitly triggered from «Входящие» toolbar («Разобрать»).
// Only the first batch can use AI. Showing more rows always uses local rules/history.
// Every row is reviewable & overridable; applying moves all checked items in ONE atomic undoable step.
import { computed, nextTick, onBeforeUnmount, ref, useTemplateRef } from 'vue'
import { useOnline } from '@vueuse/core'
import type { Id, Rec } from '~/domain/types'
import { useDataStore } from '~/stores/data'
import { useJournalStore } from '~/stores/journal'
import { useRecordActions } from '~/composables/useRecordActions'
import { askBatchTriage } from '~/domain/model'
import { classify } from '~/domain/rules'
import { onlyCollects } from '~/domain/collect'
import { sortRecords } from '~/domain/views'
import AdaptiveOverlay from '../overlay/AdaptiveOverlay.vue'
import CheckBox from '../common/CheckBox.vue'

interface TriageRow {
  rec: Rec
  pageId: Id | 'skip'
  checked: boolean
}

const props = defineProps<{ records: Rec[] }>()
const open = defineModel<boolean>('open', { default: false })

const data = useDataStore()
const journal = useJournalStore()
const online = useOnline()

// PageView mounts a new sheet for each opening with just the open Inbox roots.
// Freeze their order and prepare the guarded move once, before any suggestions or edits.
const BATCH = 25
const records = sortRecords(props.records, 'manual')
const triage = useRecordActions().prepareTriage(records.map(r => r.id))
const rows = ref<TriageRow[]>([])
const list = useTemplateRef<HTMLElement>('list')
const moreCount = computed(() => Math.min(BATCH, records.length - rows.value.length))
const manualIds = new Set<Id>()
const controller = new AbortController()
const loading = ref(false)
const source = ref<'ai' | 'rules'>('rules')
const sourceLabel = computed(() => {
  if (loading.value) return 'Подбираем страницы…'
  if (source.value === 'rules') return 'По правилам и истории'
  return rows.value.length > BATCH ? 'ИИ и правила' : 'Подобрано ИИ'
})

const targetPages = computed(() => data.livePages.filter(p => p.kind === 'page' && !onlyCollects(p)))
const longList = computed(() => records.length > BATCH && targetPages.value.length > 0)
const pageItems = computed(() => [
  { label: 'Оставить во Входящих', value: 'skip' },
  ...targetPages.value.map(p => ({ label: p.title || 'Без названия', value: p.id }))
])

function showMore() {
  const start = rows.value.length
  const batch = records.slice(start, start + BATCH)
  const valid = new Set(targetPages.value.map(p => p.id))
  for (const rec of batch) {
    const guessed = rec.guesses?.find(id => valid.has(id))
      ?? classify(rec.text, targetPages.value, data.learned, data.recent).pageId
    const pageId = guessed && valid.has(guessed) ? guessed : 'skip'
    rows.value.push({ rec, pageId, checked: pageId !== 'skip' })
  }
  if (start) void nextTick(() => {
    const first = list.value?.children[start]
    if (list.value && first instanceof HTMLElement) list.value.scrollTop = first.offsetTop
  })
}

async function refine(first: TriageRow[]) {
  if (!first.length || !targetPages.value.length) return
  if (!journal.hasModel() || !online.value) return
  loading.value = true
  try {
    const assignments = await askBatchTriage(
      data.settings,
      first.map(({ rec }) => ({ id: rec.id, text: rec.text })),
      targetPages.value,
      controller.signal
    )
    if (controller.signal.aborted) return
    const valid = new Set(targetPages.value.map(p => p.id))
    const byId = new Map(assignments.map(a => [a.id, a.pageId]))
    for (const row of first) {
      if (manualIds.has(row.rec.id)) continue
      const aiId = byId.get(row.rec.id)
      row.pageId = aiId && valid.has(aiId) ? aiId : 'skip'
      row.checked = row.pageId !== 'skip'
    }
    source.value = 'ai'
  } catch {
    // Keep local rules preview silently on network/abort/error
  } finally {
    loading.value = false
  }
}

showMore()
void refine(rows.value.slice())
onBeforeUnmount(() => controller.abort())

function setRowPage(row: TriageRow, val: string) {
  manualIds.add(row.rec.id)
  row.pageId = val
  row.checked = val !== 'skip'
}

function toggleRow(row: TriageRow) {
  if (row.pageId === 'skip') return
  manualIds.add(row.rec.id)
  row.checked = !row.checked
}

const readyRows = computed(() => rows.value.filter(r => r.checked && r.pageId !== 'skip'))

function clearSelection() {
  // A pending first-batch reply must not select rows again.
  if (loading.value) controller.abort()
  for (const row of readyRows.value) row.checked = false
}

function applyAll() {
  const choices = new Map(readyRows.value.map(row => [row.rec.id, row.pageId]))
  open.value = false
  if (choices.size) void triage(choices)
}
</script>

<template>
  <AdaptiveOverlay
    v-model:open="open"
    title="Разобрать Входящие"
    width="w-110"
    dialog
  >
    <div
      class="flex flex-col gap-3 px-2 pb-2"
      data-inbox-triage
    >
      <div class="flex items-center justify-between gap-2 px-1 text-13 text-toned">
        <div>
          <span class="flex items-center gap-1.5">
            <UIcon
              :name="loading ? 'i-lucide-loader-circle' : source === 'ai' ? 'i-lucide-sparkles' : 'i-lucide-git-branch'"
              class="size-3.5 shrink-0"
              :class="loading ? 'animate-spin text-accent' : source === 'ai' ? 'text-accent' : 'text-dimmed'"
            />
            <span>{{ sourceLabel }}</span>
          </span>
          <span
            v-if="longList"
            class="pl-5 tabular-nums text-dimmed"
          >{{ rows.length }} из {{ records.length }}</span>
        </div>
        <UButton
          v-if="longList && readyRows.length"
          size="xs"
          color="primary"
          variant="link"
          class="hit-44 shrink-0"
          @click="clearSelection"
        >
          Снять выбор
        </UButton>
      </div>

      <p
        v-if="!targetPages.length"
        class="px-1 py-3 text-sm text-toned"
      >
        Создайте хотя бы одну страницу, чтобы раскладывать туда записи.
      </p>

      <div
        v-else
        ref="list"
        data-vaul-no-drag
        class="relative flex max-h-80 flex-col gap-1.5 overflow-y-auto pr-0.5"
      >
        <div
          v-for="row in rows"
          :key="row.rec.id"
          class="flex flex-col gap-1.5 rounded-card border border-line bg-card/55 px-2.5 py-2 sm:flex-row sm:items-center sm:gap-2"
        >
          <div class="flex min-w-0 flex-1 items-center gap-2.5">
            <CheckBox
              :checked="row.checked && row.pageId !== 'skip'"
              :label="`Выбрать «${row.rec.text}»`"
              :disabled="row.pageId === 'skip'"
              hit="none"
              class="hit-44 relative"
              @toggle="toggleRow(row)"
            />
            <button
              type="button"
              class="min-w-0 flex-1 truncate text-left text-record text-highlighted"
              :class="row.pageId === 'skip' ? 'cursor-default text-toned' : 'cursor-pointer'"
              @click="toggleRow(row)"
            >
              {{ row.rec.text }}
            </button>
          </div>
          <USelect
            :model-value="row.pageId"
            :items="pageItems"
            size="sm"
            variant="ghost"
            class="w-full shrink-0 sm:w-44"
            :aria-label="`Страница для «${row.rec.text}»`"
            @update:model-value="v => setRowPage(row, String(v))"
          />
        </div>
        <button
          v-if="moreCount"
          type="button"
          class="h-11 shrink-0 cursor-pointer rounded-item text-sm text-accent-ink hover:bg-muted active:bg-pressed"
          @click="showMore"
        >
          Показать ещё {{ moreCount }}
        </button>
      </div>

      <div class="flex items-center justify-end gap-2 border-t border-line pt-2.5">
        <UButton
          variant="ghost"
          @click="open = false"
        >
          Отмена
        </UButton>
        <UButton
          color="primary"
          variant="solid"
          :disabled="!readyRows.length || loading"
          data-triage-apply
          @click="applyAll"
        >
          Применить ({{ readyRows.length }})
        </UButton>
      </div>
    </div>
  </AdaptiveOverlay>
</template>
