import { computed, onScopeDispose, ref } from 'vue'
import type { Id, Rec } from '~/domain/types'
import { askBatchTriage } from '~/domain/model'
import { classify } from '~/domain/rules'
import { sortRecords } from '~/domain/views'
import { useDataStore } from '~/stores/data'
import { useJournalStore } from '~/stores/journal'
import { useRecordActions } from './useRecordActions'

export interface TriageRow {
  rec: Rec
  pageId: Id | null
  checked: boolean
  touched: boolean
  source: 'manual' | 'history' | 'ai'
}

export const TRIAGE_BATCH = 25

/** One session per opening. Capture all branches before asking for suggestions, including later batches. */
export function useInboxTriage(input: Rec[]) {
  const data = useDataStore()
  const journal = useJournalStore()
  const records = sortRecords(input, 'manual')
  const move = useRecordActions().prepareTriage(records.map(r => r.id))
  const targets = computed(() => journal.choices.filter(p => p.kind === 'page'))
  const automatic = computed(() => journal.targets().filter(p => p.kind === 'page'))
  const byId = computed(() => new Map(targets.value.map(p => [p.id, p])))
  const destination = (row: TriageRow) => {
    if (!row.pageId || (row.source !== 'manual' && data.shareOf(row.pageId))) return undefined
    return byId.value.get(row.pageId)
  }
  const rows = ref<TriageRow[]>([])
  const moreCount = computed(() => Math.min(TRIAGE_BATCH, records.length - rows.value.length))
  const selected = computed(() => rows.value.filter(r => r.checked))
  const missing = computed(() => selected.value.filter(r => !destination(r)))
  const controller = new AbortController()
  const loading = ref(false)
  const applying = ref(false)
  const failed = ref(false)
  let cleared = false

  function showMore() {
    const start = rows.value.length
    for (const rec of records.slice(start, start + TRIAGE_BATCH)) {
      const pageId = rec.guesses?.find(id => byId.value.has(id) && !data.shareOf(id))
        ?? classify(rec.text, automatic.value, data.learned).pageId
      rows.value.push({ rec, pageId, checked: !cleared && !!pageId, touched: false, source: pageId ? 'history' : 'manual' })
    }
  }

  async function refine(first: TriageRow[]) {
    if (!automatic.value.length || data.settings.aiRoute === false || !journal.hasModel() || navigator.onLine === false) return
    loading.value = true
    try {
      const answers = await askBatchTriage(
        data.settings, first.map(({ rec }) => ({ id: rec.id, text: rec.text })), automatic.value, controller.signal
      )
      if (controller.signal.aborted) return
      const suggestions = new Map(answers.map(a => [a.id, a.pageId]))
      failed.value = !first.some(row => suggestions.has(row.rec.id))
      for (const row of first) {
        const id = suggestions.get(row.rec.id)
        if (row.touched || id === undefined) continue
        row.pageId = id && byId.value.has(id) && !data.shareOf(id) ? id : null
        row.checked = !!row.pageId
        row.source = row.pageId ? 'ai' : 'manual'
      }
    } catch {
      failed.value = !controller.signal.aborted
    } finally {
      loading.value = false
    }
  }

  showMore()
  void refine(rows.value.slice())
  onScopeDispose(() => controller.abort())

  function assign(batch: TriageRow[], pageId: Id | null) {
    for (const row of batch) {
      row.pageId = pageId
      row.checked = !!pageId
      row.touched = true
      row.source = 'manual'
    }
  }

  function toggle(row: TriageRow) {
    row.touched = true
    row.checked = !row.checked
  }

  function toggleAll() {
    if (selected.value.length) {
      cleared = true
      controller.abort()
      loading.value = false
      for (const row of selected.value) row.checked = false
    } else {
      for (const row of rows.value) toggle(row)
    }
  }

  async function apply(): Promise<'moved' | 'stale' | 'retry' | false> {
    if (applying.value || !selected.value.length || missing.value.length) return false
    controller.abort()
    applying.value = true
    try {
      return await move(new Map(selected.value.map(row => [row.rec.id, row.pageId!])))
    } finally {
      applying.value = false
    }
  }

  return { rows, targets, destination, selected, missing, loading, applying, failed, moreCount, showMore, assign, toggle, toggleAll, apply }
}
