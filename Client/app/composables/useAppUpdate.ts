// A new version of the app (Josh 29 Oct, option В): the service worker keeps the old build until this file says it is a
// safe moment to switch (plugins/app-update.client.ts). What holds the switch back lives here, so components can add to it
import { onScopeDispose, ref } from 'vue'

/** A new build is downloaded and waits for a safe moment */
export const updateWaiting = ref(false)
/** The update has waited 30 minutes with the app in front: the banner «Есть новая версия» shows over the closed field */
export const updateStale = ref(false)
/** Swiped away: hidden until the next launch (the swipe is still Josh's open question, so it is one switch) */
export const bannerHidden = ref(false)
export const BANNER_SWIPE = true

export type UpdateCheckResult = 'idle' | 'available' | 'current' | 'offline' | 'unsupported' | 'error'
/** Manual «Проверить обновления» is in progress */
export const updateChecking = ref(false)
/** Outcome of the last manual check */
export const updateResult = ref<UpdateCheckResult>('idle')
/** Timestamp of the last completed check */
export const updateCheckedAt = ref<number | null>(null)

let applyNow: () => Promise<void> = async () => window.location.reload()
/** The plugin's way to switch at once, whatever is typed: «Обновить» keeps the field's words itself */
export function setUpdateApply(fn: () => Promise<void>) {
  applyNow = fn
}
export const applyUpdate = () => applyNow()

let checkNow: () => Promise<UpdateCheckResult> = async () => {
  if (updateWaiting.value) return 'available'
  if (typeof navigator !== 'undefined' && !navigator.onLine) return 'offline'
  return 'unsupported'
}
export function setUpdateCheck(fn: () => Promise<UpdateCheckResult>) {
  checkNow = fn
}

/** Triggers a manual check for a newer service worker build and updates reactive state. */
export async function checkForUpdate(): Promise<UpdateCheckResult> {
  if (updateChecking.value) return updateResult.value
  updateChecking.value = true
  try {
    const res = await checkNow()
    updateResult.value = res
    updateCheckedAt.value = Date.now()
    return res
  } catch {
    updateResult.value = 'error'
    return 'error'
  } finally {
    updateChecking.value = false
  }
}

let resetNow: () => Promise<boolean> = async () => {
  if (typeof navigator !== 'undefined' && !navigator.onLine) return false
  if ('serviceWorker' in navigator) {
    const regs = await navigator.serviceWorker.getRegistrations().catch(() => [])
    await Promise.all(regs.map(r => r.unregister().catch(() => false)))
  }
  if (typeof caches !== 'undefined') {
    const keys = await caches.keys().catch(() => [])
    await Promise.all(keys.map(k => caches.delete(k).catch(() => false)))
  }
  window.location.reload()
  return true
}
export function setCacheReset(fn: () => Promise<boolean>) {
  resetNow = fn
}
/** Safely clears Service Worker & Cache Storage (never IndexedDB user data) and reloads from network. */
export const resetAppCache = () => resetNow()

/** Waits for an installing Service Worker to finish installing (entering `installed` / waiting) or settle. */
export function waitForInstalling(worker: Pick<ServiceWorker, 'state' | 'addEventListener' | 'removeEventListener'>, timeoutMs = 12_000): Promise<boolean> {
  if (worker.state === 'installed') return Promise.resolve(true)
  if (worker.state === 'activated' || worker.state === 'redundant') return Promise.resolve(false)
  return new Promise((resolve) => {
    let done = false
    const finish = (ok: boolean) => {
      if (done) return
      done = true
      clearTimeout(timer)
      worker.removeEventListener('statechange', onChange)
      resolve(ok)
    }
    const onChange = () => {
      if (worker.state === 'installed') finish(true)
      else if (worker.state === 'activated' || worker.state === 'redundant') finish(false)
    }
    const timer = setTimeout(() => finish(worker.state === 'installed'), timeoutMs)
    worker.addEventListener('statechange', onChange)
  })
}

/** The field's words kept across «Обновить», for the same field (Главная, or one page) */
const DRAFT_KEY = 'cerulean:update-draft'
export interface UpdateDraft { where: string, title: string, note: string, links: string[], picked: string | null }
export function keepDraft(d: UpdateDraft) {
  try {
    sessionStorage.setItem(DRAFT_KEY, JSON.stringify(d))
  } catch { /* private mode: the words go, as on any reload */ }
}
export function takeDraft(where: string): UpdateDraft | null {
  try {
    const raw = sessionStorage.getItem(DRAFT_KEY)
    const d = raw ? JSON.parse(raw) as UpdateDraft : null
    if (!d || d.where !== where) return null
    sessionStorage.removeItem(DRAFT_KEY)
    return d
  } catch {
    return null
  }
}

const holds = new Set<() => boolean>()

/** Keeps the switch off while `busy` says something here would be lost by a reload, such as an unsent field */
export function useUpdateHold(busy: () => boolean) {
  holds.add(busy)
  onScopeDispose(() => {
    holds.delete(busy)
  })
}

/** Typing anywhere, or a hold that says no: a reload now could lose what the person is doing */
export function updateBusy(): boolean {
  const el = document.activeElement
  if (el instanceof HTMLElement && (el.isContentEditable || el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement)) return true
  for (const busy of holds) if (busy()) return true
  return false
}
