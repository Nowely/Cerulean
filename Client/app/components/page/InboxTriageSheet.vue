<script setup lang="ts">
// 1-Tap Batch Inbox Triage: explicitly triggered from «Входящие» toolbar («Разобрать»).
// Runs 1 batched BYOK AI call when connected & online, or instant local rules/history preview offline.
// Every row is reviewable & overridable; applying moves all checked items in ONE atomic undoable step.
import { computed, ref, watch } from 'vue'
import { useOnline } from '@vueuse/core'
import type { Id, Rec } from '~/domain/types'
import { useDataStore } from '~/stores/data'
import { useJournalStore } from '~/stores/journal'
import { useNotify } from '~/composables/useNotify'
import { askBatchTriage } from '~/domain/model'
import { classify } from '~/domain/rules'
import { onlyCollects } from '~/domain/collect'
import { count, RECORD_FORMS } from '~/domain/text'
import AdaptiveOverlay from '../overlay/AdaptiveOverlay.vue'

interface TriageRow {
  rec: Rec
  pageId: Id | 'skip'
  checked: boolean
}

const props = defineProps<{ records: Rec[] }>()
const open = defineModel<boolean>('open', { default: false })

const data = useDataStore()
const journal = useJournalStore()
const notify = useNotify()
const online = useOnline()

const loading = ref(false)
const source = ref<'ai' | 'rules'>('rules')
const rows = ref<TriageRow[]>([])
let manualIds = new Set<Id>()
let controller: AbortController | null = null

const targetPages = computed(() => data.livePages.filter(p => p.kind === 'page' && !onlyCollects(p)))
const pageItems = computed(() => [
  { label: 'Оставить во Входящих', value: 'skip' },
  ...targetPages.value.map(p => ({ label: p.title || 'Без названия', value: p.id }))
])

function buildRulesPreview(list: Rec[]): TriageRow[] {
  const valid = new Set(targetPages.value.map(p => p.id))
  return list.slice(0, 25).map((rec) => {
    const guessed = rec.guesses?.find(id => valid.has(id))
      ?? classify(rec.text, targetPages.value, data.learned, data.recent).pageId
    const pageId = guessed && valid.has(guessed) ? guessed : 'skip'
    return { rec, pageId, checked: pageId !== 'skip' }
  })
}

async function prepare() {
  controller?.abort()
  manualIds = new Set()
  const openList = props.records.filter(r => !r.done && !r.parentId).slice(0, 25)
  rows.value = buildRulesPreview(openList)
  source.value = 'rules'
  if (!openList.length || !targetPages.value.length) return
  if (!journal.hasModel() || !online.value) return
  loading.value = true
  const mine = new AbortController()
  controller = mine
  try {
    const assignments = await askBatchTriage(
      data.settings,
      openList.map(r => ({ id: r.id, text: r.text })),
      targetPages.value,
      mine.signal
    )
    if (mine.signal.aborted) return
    const valid = new Set(targetPages.value.map(p => p.id))
    const byId = new Map(assignments.map(a => [a.id, a.pageId]))
    const currentById = new Map(rows.value.map(r => [r.rec.id, r]))
    rows.value = openList.map((rec) => {
      const existing = currentById.get(rec.id)
      if (existing && manualIds.has(rec.id)) return existing
      const aiId = byId.get(rec.id)
      const pageId = aiId && valid.has(aiId) ? aiId : 'skip'
      return { rec, pageId, checked: pageId !== 'skip' }
    })
    source.value = 'ai'
  } catch {
    // Keep local rules preview silently on network/abort/error
  } finally {
    if (controller === mine) {
      controller = null
      loading.value = false
    }
  }
}

watch(open, (v) => {
  if (v) void prepare()
  else {
    controller?.abort()
    loading.value = false
  }
}, { immediate: true })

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

function applyAll() {
  const chosen = readyRows.value
  if (!chosen.length) {
    open.value = false
    return
  }
  const ids = chosen.map(r => r.rec.id)
  const { result: movedCount, undo } = journal.undoable(journal.clarificationIds(ids, true), () => {
    let moved = 0
    for (const row of chosen) {
      const current = data.records[row.rec.id]
      if (!current || current.deletedAt || row.pageId === 'skip') continue
      if (current.tags.includes('clarify')) {
        journal.chooseForRecord(current.id, { pageId: row.pageId })
        moved++
      } else {
        const res = data.moveRecords([current.id], row.pageId)
        if (res.ok) moved++
      }
      if (journal.hasModel()) data.teach(current.text, row.pageId)
    }
    return moved
  })
  open.value = false
  if (movedCount) {
    notify(`Разобрано: ${count(movedCount, RECORD_FORMS)}`, { label: 'Отменить', run: undo }, 8000)
  }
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
        <span class="flex items-center gap-1.5">
          <UIcon
            :name="loading ? 'i-lucide-loader-circle' : source === 'ai' ? 'i-lucide-sparkles' : 'i-lucide-git-branch'"
            class="size-3.5 shrink-0"
            :class="loading ? 'animate-spin text-accent' : source === 'ai' ? 'text-accent' : 'text-dimmed'"
          />
          <span>{{ loading ? 'Подбираем страницы…' : source === 'ai' ? 'Подобрано ИИ' : 'По правилам и истории' }}</span>
        </span>
        <span class="tabular-nums text-dimmed">{{ readyRows.length }} из {{ rows.length }}</span>
      </div>

      <p
        v-if="!targetPages.length"
        class="px-1 py-3 text-sm text-toned"
      >
        Создайте хотя бы одну страницу, чтобы раскладывать туда записи.
      </p>

      <div
        v-else
        data-vaul-no-drag
        class="flex max-h-80 flex-col gap-1.5 overflow-y-auto pr-0.5"
      >
        <div
          v-for="row in rows"
          :key="row.rec.id"
          class="flex flex-col gap-1.5 rounded-card border border-line bg-card/55 px-2.5 py-2 sm:flex-row sm:items-center sm:gap-2"
        >
          <div class="flex min-w-0 flex-1 items-center gap-2.5">
            <button
              type="button"
              role="checkbox"
              :aria-checked="row.checked && row.pageId !== 'skip'"
              :aria-label="`Выбрать «${row.rec.text}»`"
              :disabled="row.pageId === 'skip'"
              class="hit-44 relative flex size-5 shrink-0 cursor-pointer items-center justify-center rounded-[5px] border transition-colors disabled:cursor-default disabled:opacity-40"
              :class="row.checked && row.pageId !== 'skip' ? 'border-accent bg-accent text-on-accent' : 'border-line2 bg-default'"
              @click="toggleRow(row)"
            >
              <UIcon
                v-if="row.checked && row.pageId !== 'skip'"
                name="i-lucide-check"
                class="size-3.25 stroke-[2.5]"
              />
            </button>
            <button
              type="button"
              class="min-w-0 flex-1 truncate text-left text-15 text-highlighted"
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
