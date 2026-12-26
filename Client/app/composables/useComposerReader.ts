// Debounced live AI reader for FlowField: runs askModel after a typing pause, tracks freshness,
// parses drafts/schedules, fills model-owned note lines, and aborts cleanly on settings change or unmount.
import { computed, onBeforeUnmount, shallowRef, watch, type ComputedRef, type Ref } from 'vue'
import type { Id } from '~/domain/types'
import { useDataStore } from '~/stores/data'
import { useJournalStore } from '~/stores/journal'
import { askModel, ModelError, type ModelResult } from '~/domain/model'
import { modelDateSpans, modelDue, readModel, type LineContext } from '~/domain/auto'

export interface ComposerReaderContext {
  title: Ref<string>
  note: Ref<string>
  noteOpen: Ref<boolean>
  noteBy: Ref<'model' | null>
  modelOn: ComputedRef<boolean>
  ctx: ComputedRef<LineContext>
  placePageId: () => Id | null
}

export function useComposerReader(opts: ComposerReaderContext) {
  const data = useDataStore()
  const journal = useJournalStore()

  const reading = shallowRef<{ stamp: string, result: ModelResult } | null>(null)
  let timer: ReturnType<typeof setTimeout> | undefined
  let reader: AbortController | null = null

  /** What the person typed since the last reading: that reading is old, its list dims and its chips wait */
  const fresh = computed(() => !!reading.value && reading.value.stamp === opts.title.value)
  const sharedRows = shallowRef<Record<number, Id>>({})
  watch([reading, opts.title], () => {
    sharedRows.value = {}
  }, { flush: 'sync' })
  const modelDrafts = computed(() => {
    if (!reading.value || !opts.modelOn.value) return []
    const { result, stamp } = reading.value
    return readModel(result, stamp, opts.noteBy.value === 'model' ? '' : opts.note.value, {
      ...opts.ctx.value, sharedRows: sharedRows.value
    })
  })
  /** Only a fresh, single model result can annotate the title. A view day has no words. */
  const schedule = computed(() => {
    if (!fresh.value || opts.ctx.value.noModelDue === opts.title.value || modelDrafts.value.length !== 1) return null
    const items = reading.value!.result.items
    if (items.length !== 1) return null
    const item = items[0]!
    const due = modelDue(opts.title.value, item, opts.ctx.value.now)
    return due ? { due, spans: modelDateSpans(opts.title.value, item) } : null
  })

  /** One record: the model fills the note line when it is empty or was its own; it never replaces what was typed */
  function fillFromReading() {
    const d = modelDrafts.value
    if (d.length !== 1) return
    if (!opts.note.value.trim() || opts.noteBy.value === 'model') {
      opts.note.value = d[0]!.note
      opts.noteBy.value = d[0]!.note ? 'model' : null
      if (d[0]!.note) opts.noteOpen.value = true
    }
  }

  async function read(t: string) {
    reader?.abort()
    const mine = new AbortController()
    reader = mine
    try {
      const result = await askModel(data.settings, t, journal.targets(opts.placePageId()), Date.now(), mine.signal, opts.placePageId())
      if (mine.signal.aborted || opts.title.value !== t) return
      if (data.settings.keyState !== 'ok') data.setSettings({ keyState: 'ok' })
      reading.value = { stamp: t, result }
      fillFromReading()
    } catch (e) {
      const reason = e instanceof ModelError ? e.reason : 'other'
      if (reason === 'key' || reason === 'model') data.setSettings({ keyState: 'bad' })
    } finally {
      if (reader === mine) reader = null
    }
  }

  watch(opts.title, (t) => {
    clearTimeout(timer)
    if (!opts.modelOn.value || !t.trim()) {
      reader?.abort()
      if (!t.trim()) reading.value = null
      return
    }
    timer = setTimeout(() => void read(t), 650)
  })

  watch([opts.modelOn, () => data.settings.aiRoute, () => data.settings.aiSplit, () => data.settings.aiDepartment], () => {
    clearTimeout(timer)
    reader?.abort()
    reading.value = null
    if (opts.modelOn.value && opts.title.value.trim()) timer = setTimeout(() => void read(opts.title.value), 650)
  })

  function clear() {
    reading.value = null
  }

  onBeforeUnmount(() => {
    clearTimeout(timer)
    reader?.abort()
  })

  return {
    fresh,
    sharedRows,
    modelDrafts,
    schedule,
    clear
  }
}
