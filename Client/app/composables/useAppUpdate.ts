// A new version of the app (Josh 29 Oct, option В): the service worker keeps the old build until this file says it is a
// safe moment to switch (plugins/app-update.client.ts). What holds the switch back lives here, so components can add to it
import { onScopeDispose, ref } from 'vue'
import type { Due, Id } from '~/domain/types'

/** A new build is downloaded and waits for a safe moment */
export const updateWaiting = ref(false)
/** The update has waited 30 minutes with the app in front: the banner «Есть новая версия» shows over the closed field */
export const updateStale = ref(false)
/** Swiped away: hidden until the next launch (the swipe is still Josh's open question, so it is one switch) */
export const bannerHidden = ref(false)
export const BANNER_SWIPE = true

export type UpdateCheckResult = 'idle' | 'available' | 'current' | 'offline' | 'unsupported' | 'timeout' | 'error'
/** Manual and automatic checks share one request */
export const updateChecking = ref(false)
/** Outcome of the last check */
export const updateResult = ref<UpdateCheckResult>('idle')
/** Timestamp of the last successful check in this tab */
export const updateCheckedAt = ref<number | null>(null)

let applyNow: () => Promise<void> = async () => {}
export function setUpdateApply(fn: () => Promise<void>) {
  applyNow = fn
}
export const applyUpdate = () => applyNow()

/** Only one field can use the handoff slot. Do not start a partial transfer. */
export function preserveDrafts(probe: boolean) {
  const active = [...holds].filter(([busy]) => busy())
  return !active.length || (active.length === 1 && active[0]![1](probe))
}

type UpdateCheck = (signal: AbortSignal) => Promise<UpdateCheckResult>
let checkNow: UpdateCheck = async () => {
  if (updateWaiting.value) return 'available'
  if (typeof navigator !== 'undefined' && !navigator.onLine) return 'offline'
  return 'unsupported'
}
export function setUpdateCheck(fn: UpdateCheck) {
  checkNow = fn
}

const CHECK_TIMEOUT_MS = 12_000
let pending: Promise<UpdateCheckResult> | undefined

export function checkForUpdate(): Promise<UpdateCheckResult> {
  if (pending) return pending
  updateChecking.value = true
  pending = runCheck().finally(() => {
    pending = undefined
    updateChecking.value = false
  })
  return pending
}

// Browser registration and update() cannot be cancelled. Limit the entire attempt and
// stop observing its result on timeout, without discarding a later real waiting event.
async function runCheck(): Promise<UpdateCheckResult> {
  const controller = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<'timeout'>((resolve) => {
    timer = setTimeout(() => {
      resolve('timeout')
      controller.abort()
    }, CHECK_TIMEOUT_MS)
  })
  let result: UpdateCheckResult
  try {
    result = await Promise.race([checkNow(controller.signal), timeout])
  } catch {
    result = 'error'
  } finally {
    clearTimeout(timer)
  }
  if (updateWaiting.value) result = 'available'
  if (result === 'current' || result === 'available') updateCheckedAt.value = Date.now()
  updateResult.value = result
  return result
}

let resetNow: () => Promise<boolean> = async () => false
export function setCacheReset(fn: () => Promise<boolean>) {
  resetNow = fn
}
/** Safely clears Service Worker & Cache Storage (never IndexedDB user data) and reloads from network. */
export const resetAppCache = () => resetNow()

/** Stop watching the install when the check expires, even if the worker never changes state. */
export function waitForInstalling(worker: Pick<ServiceWorker, 'state' | 'addEventListener' | 'removeEventListener'>, signal: AbortSignal): Promise<boolean> {
  return new Promise((resolve) => {
    function onChange() {
      if (!signal.aborted && worker.state === 'installing') return
      worker.removeEventListener('statechange', onChange)
      signal.removeEventListener('abort', onChange)
      resolve(worker.state === 'installed')
    }
    worker.addEventListener('statechange', onChange)
    signal.addEventListener('abort', onChange)
    onChange()
  })
}

/** The field's words kept across «Обновить», for the same field (Главная, or one page) */
const DRAFT_KEY = 'cerulean:update-draft'
const DRAFT_TTL_MS = 120_000
export interface UpdateDraft {
  where: string
  dataset?: string | null
  title: string
  note: string
  links: Id[]
  picked: Id | null
  // A previous build may have kept only the words, links and destination.
  auto?: boolean
  noteOpen?: boolean
  noteBy?: 'model' | null
  manualDue?: Due | null
  noModelDue?: string | null
  byTemplate?: Id | null
  skippedProps?: Id[]
  rows?: Record<string, Id>
}
interface StoredUpdateDraft extends UpdateDraft {
  savedAt?: number
}
export function keepDraft(d: UpdateDraft, probe = false) {
  try {
    const existing = sessionStorage.getItem(DRAFT_KEY)
    if (existing !== null) {
      let fresh = false
      try {
        const parsed = JSON.parse(existing) as Partial<StoredUpdateDraft> | null
        const valid = !!parsed && typeof parsed.where === 'string' && typeof parsed.title === 'string'
        const age = typeof parsed?.savedAt === 'number' ? Date.now() - parsed.savedAt : 0
        fresh = valid && age >= 0 && age < DRAFT_TTL_MS
      } catch {
        fresh = false
      }
      if (fresh) return false
      sessionStorage.removeItem(DRAFT_KEY)
    }
    const stored: StoredUpdateDraft = { ...d, savedAt: Date.now() }
    sessionStorage.setItem(DRAFT_KEY, JSON.stringify(stored))
    // Test the actual size before switching workers or clearing caches. Only a reload leaves a draft behind.
    if (probe) sessionStorage.removeItem(DRAFT_KEY)
    return true
  } catch {
    return false
  }
}
export function takeDraft(where: string): UpdateDraft | null {
  try {
    const raw = sessionStorage.getItem(DRAFT_KEY)
    const d = raw ? JSON.parse(raw) as StoredUpdateDraft : null
    if (!d || typeof d.where !== 'string') {
      if (raw !== null) sessionStorage.removeItem(DRAFT_KEY)
      return null
    }
    if (d.where !== where) return null
    sessionStorage.removeItem(DRAFT_KEY)
    // Previous builds kept the dismissed schedule words separately.
    if ('noDate' in d && d.noDate) d.noModelDue = d.title
    const { savedAt: _savedAt, ...draft } = d
    return draft
  } catch {
    try {
      sessionStorage.removeItem(DRAFT_KEY)
    } catch { /* Storage unavailable */ }
    return null
  }
}

const holds = new Map<() => boolean, (probe: boolean) => boolean>()

/** Keeps the switch off while `busy` says something here would be lost by a reload, such as an unsent field */
export function useUpdateHold(busy: () => boolean, preserve: (probe: boolean) => boolean) {
  holds.set(busy, preserve)
  onScopeDispose(() => {
    holds.delete(busy)
  })
}

/** Typing anywhere, or a hold that says no: a reload now could lose what the person is doing */
export function updateBusy(): boolean {
  const el = document.activeElement
  if (el instanceof HTMLElement && (el.isContentEditable || el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement)) return true
  for (const busy of holds.keys()) if (busy()) return true
  return false
}
