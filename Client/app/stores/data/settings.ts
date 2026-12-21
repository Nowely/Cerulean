// Browser persistence state, user settings, backup timestamps, and learned-word stamps for useDataStore.
// Zero db/* imports: metadata writes flow through callbacks supplied by stores/data.ts.
import type { Ref } from 'vue'
import type { Settings } from '~/domain/types'
import type { Learned } from '~/domain/rules'
import { LOCAL_SETTINGS, type Stamps } from './helpers'

export interface SettingsActionsContext {
  settings: Ref<Settings>
  learned: Ref<Learned>
  stamps: Ref<Stamps>
  persisted: Ref<boolean | null>
  hasStorage: () => boolean
  trySetMeta: (key: string, value: unknown) => Promise<boolean>
  getDatasetId: () => string | undefined
  isReplacing: () => boolean
  getSeq: () => number
  getTouched: (key: string) => number
  beginTouchScope: (start?: number) => () => void
  saveMeta: (key: string, value: unknown) => void
  tell: (kind: 'meta', ids: string[]) => void
  stamp: () => number
  changed: () => void
}

export function createSettingsActions(ctx: SettingsActionsContext) {
  const {
    settings, learned, stamps, persisted, hasStorage, trySetMeta, getDatasetId,
    isReplacing, getSeq, getTouched, beginTouchScope, saveMeta, tell, stamp, changed
  } = ctx

  async function readPersisted() {
    try {
      persisted.value = await navigator.storage.persisted()
    } catch {
      persisted.value = null // no StorageManager here (an old browser, a plain-http origin, tests)
    }
  }

  /** Asks the browser to keep the data when the disk runs short; most decide without asking the user */
  async function persist(): Promise<boolean | null> {
    try {
      persisted.value = await navigator.storage.persist()
    } catch {
      persisted.value = null
    }
    return persisted.value
  }

  function toggleFolded(key: string) {
    const folded = settings.value.folded
    setSettings({ folded: folded.includes(key) ? folded.filter(k => k !== key) : [...folded, key] })
  }

  function setSettings(patch: Partial<Settings>) {
    settings.value = { ...settings.value, ...patch }
    saveMeta('settings', settings.value)
    if (Object.keys(patch).some(k => !LOCAL_SETTINGS.has(k))) touchSettings()
  }

  /** Best-effort backup timestamp: updates copiedAt only if IndexedDB accepts it without raising a write failure. */
  async function markCopied(at = Date.now()) {
    if (!hasStorage()) {
      settings.value = { ...settings.value, copiedAt: at }
      return true
    }
    const dataset = getDatasetId()
    const start = getSeq()
    const endScope = beginTouchScope(start)
    try {
      const next = { ...settings.value, copiedAt: at }
      const ok = await trySetMeta('settings', next)
      if (!ok || getDatasetId() !== dataset || isReplacing() || getTouched('meta:settings') > start) return false
      settings.value = { ...settings.value, copiedAt: at }
      tell('meta', ['settings'])
      return true
    } finally {
      endScope()
    }
  }

  /** A setting that follows the person changed (the theme lives outside the store: `stores/cloud.ts` calls this) */
  function touchSettings() {
    stamps.value = { ...stamps.value, settings: stamp() }
    saveMeta('stamps', stamps.value)
    changed()
  }

  function saveLearned() {
    saveMeta('learned', learned.value)
    stamps.value = { ...stamps.value, learned: stamp() }
    saveMeta('stamps', stamps.value)
    changed()
  }

  /** How this browser keeps the data: it goes through an import and «Удалить всё» */
  function keeping(): Partial<Settings> {
    const { copiedAt, copyHiddenAt, startedAt, persistAsked } = settings.value
    return { copiedAt, copyHiddenAt, startedAt, persistAsked }
  }

  return {
    readPersisted,
    persist,
    toggleFolded,
    setSettings,
    markCopied,
    touchSettings,
    saveLearned,
    keeping
  }
}
