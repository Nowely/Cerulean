// A new version of the app (Josh 29 Oct, option В). The service worker caches the whole app, so a new deploy reaches an
// open app only when the worker looks for it and is told to switch. It looks when the app comes back to the front, every
// 15 minutes while in front, and when the network returns. A downloaded build switches only at a safe moment: the app is
// hidden, or it has just opened or come back and the person has not touched it yet, and in both cases nothing is being
// typed (`updateBusy`). The switch reloads every tab, so a tab in the middle of typing waits for its own safe moment.
// After 30 minutes in front the banner «Есть новая версия · Обновить» offers it (`updateStale`, UpdateBanner)
import { defineNuxtPlugin } from '#imports'
import { useRegisterSW } from 'virtual:pwa-register/vue'
import { useDataStore } from '~/stores/data'
import { useNotify } from '~/composables/useNotify'
import {
  checkForUpdate,
  preserveDrafts,
  setCacheReset,
  setUpdateApply,
  setUpdateCheck,
  updateBusy,
  updateResult,
  updateStale,
  updateWaiting,
  waitForInstalling
} from '~/composables/useAppUpdate'

const FOCUS_COOLDOWN_MS = 30_000
const CHECK_MS = 15 * 60_000
/** How long an update waits in front of the person before the quiet notice may show (option В) */
const STALE_MS = 30 * 60_000

export default defineNuxtPlugin(() => {
  const data = useDataStore()
  const notify = useNotify()
  let reloadWanted = false
  const hidden = () => document.visibilityState === 'hidden'
  /** Time the waiting update has spent with the app in front, and since when it is in front now */
  let shownFor = 0
  let shownSince = 0

  function waiting() {
    updateWaiting.value = true
    updateResult.value = 'available'
    if (!shownSince && !hidden()) shownSince = Date.now()
  }
  function tallyShown(force = false) {
    if (!updateWaiting.value || !shownSince || (!force && hidden())) return
    const now = Date.now()
    shownFor += now - shownSince
    shownSince = force ? 0 : now
    updateStale.value = shownFor >= STALE_MS
  }
  document.addEventListener('visibilitychange', () => {
    if (hidden()) tallyShown(true)
    else if (updateWaiting.value) shownSince = Date.now()
  })
  setInterval(() => tallyShown(false), 60_000)

  // `pnpm dev` has no service worker: the checks make an update «ready» by hand, and «Обновить» just reloads
  if (import.meta.dev) {
    (window as Window & { __updateReady?: () => void }).__updateReady = waiting
  }

  function canTransfer(probe: boolean) {
    if (preserveDrafts(probe)) return true
    reloadWanted = false
    notify('Не удалось перенести черновик. Сначала сохраните запись')
    return false
  }

  async function reload(force: boolean) {
    if (!await data.canReload() || (!force && updateBusy())) return false
    if (!canTransfer(false)) return false
    window.location.reload()
    return true
  }

  setCacheReset(async () => {
    if (!navigator.onLine || !await data.canReload() || !canTransfer(true)) return false
    if ('serviceWorker' in navigator) {
      const regs = await navigator.serviceWorker.getRegistrations().catch(() => [])
      await Promise.all(regs.map(r => r.unregister().catch(() => false)))
    }
    if ('caches' in window) {
      const keys = await caches.keys().catch(() => [])
      await Promise.all(keys.map(k => caches.delete(k).catch(() => false)))
    }
    return reload(true)
  })

  if (!('serviceWorker' in navigator)) {
    setUpdateApply(async () => {
      await reload(true)
    })
    return
  }

  let registration: ServiceWorkerRegistration | undefined
  /** Automatic focus/online/interval checks wait until initial SW registration settles to avoid spurious first-visit errors. */
  let registered = false
  /** The person has tapped or typed since the app opened or last came to the front */
  let touched = false
  let switching = false
  /** «Обновить» was tapped: keep the field's words before switching. */
  let forced = false
  let forcedTimer: ReturnType<typeof setTimeout> | undefined

  function clearForcedTimer() {
    if (forcedTimer !== undefined) {
      clearTimeout(forcedTimer)
      forcedTimer = undefined
    }
  }

  function armForcedFallback() {
    if (forcedTimer !== undefined) return
    // Fallback if controllerchange was already consumed or suppressed by browser state
    forcedTimer = setTimeout(() => {
      forcedTimer = undefined
      if (!forced) return
      reloadWanted = true
      void reloadIfFree()
    }, 2500)
  }

  const { updateServiceWorker } = useRegisterSW({
    immediate: true,
    onRegisteredSW(_url, r) {
      registration = r
      registered = true
      if (r?.waiting) {
        waiting()
        if (safe()) void apply()
        return
      }
      // A first installation has no previous worker to replace.
      if (r?.active) check()
      else if (updateResult.value === 'error') updateResult.value = 'idle'
    },
    onRegisterError() {
      registered = true
      if (!updateWaiting.value) updateResult.value = navigator.onLine ? 'error' : 'offline'
    },
    onNeedRefresh() {
      waiting()
      if (safe()) void apply()
    },
    // Another tab (or this one) switched: the old code here cannot load its lazy parts any more, so it reloads as soon as
    // nothing is being typed
    onNeedReload() {
      reloadWanted = true
      reloadIfFree()
    }
  })

  const safe = () => updateWaiting.value && !updateBusy() && (hidden() || !touched)

  async function apply() {
    if (switching) {
      // User tapped «Обновить» while a background switch was already waiting for controllerchange.
      if (forced) {
        if (!await data.canReload() || !canTransfer(true)) {
          forced = false
          return
        }
        armForcedFallback()
      }
      return
    }
    switching = true
    if (!await data.canReload() || !(forced ? canTransfer(true) : safe())) {
      switching = forced = false
      return
    }
    try {
      await updateServiceWorker(true)
    } catch {
      clearForcedTimer()
      switching = forced = false
      return
    }
    if (forced) {
      armForcedFallback()
    } else {
      // Release lock if background worker switch never fires controllerchange
      setTimeout(() => {
        if (forced) {
          reloadWanted = true
          void reloadIfFree()
        } else if (!reloadWanted) {
          switching = false
        }
      }, 5000)
    }
  }

  async function reloadIfFree() {
    if (!reloadWanted) return
    if (!await reload(forced)) {
      clearForcedTimer()
      switching = forced = false
    }
  }
  setUpdateApply(async () => {
    // Nothing waiting in a worker (the dev hook): a plain reload
    if (!registration?.waiting) {
      await reload(true)
      return
    }
    forced = true
    await apply()
  })

  let lastCheck = -Infinity
  setUpdateCheck(async (signal) => {
    lastCheck = Date.now()
    if (updateWaiting.value || registration?.waiting) {
      waiting()
      return 'available'
    }
    if (!navigator.onLine) return 'offline'
    const reg = registration ?? await navigator.serviceWorker.getRegistration()
    if (signal.aborted) return 'timeout'
    if (!reg) return import.meta.dev ? 'unsupported' : 'error'
    registration = reg
    if (!reg.waiting && !reg.installing) await reg.update()
    if (signal.aborted) return 'timeout'
    const installing = reg.installing
    if (installing && !reg.waiting) {
      const installed = await waitForInstalling(installing, signal)
      if (signal.aborted) return 'timeout'
      if (!installed && !reg.waiting && installing.state === 'redundant') return 'error'
    }
    if (reg.waiting) {
      waiting()
      return 'available'
    }
    return 'current'
  })

  function check() {
    if (updateWaiting.value) {
      if (safe()) void apply()
      return
    }
    if (!registered) return
    void checkForUpdate()
  }

  const touch = () => {
    touched = true
  }
  window.addEventListener('pointerdown', touch, { capture: true, passive: true })
  window.addEventListener('keydown', touch, { capture: true })
  // Leaving a field may be the moment a waiting reload was held for
  window.addEventListener('focusout', () => setTimeout(reloadIfFree, 0))

  document.addEventListener('visibilitychange', () => {
    if (hidden()) {
      if (safe()) void apply()
      else reloadIfFree()
      return
    }
    touched = false
    check()
  })
  // A different window can take focus without hiding this tab.
  window.addEventListener('focus', () => {
    if (hidden() || Date.now() - lastCheck < FOCUS_COOLDOWN_MS) return
    check()
  })
  window.addEventListener('online', check)
  setInterval(() => {
    if (!hidden()) check()
  }, CHECK_MS)
})
