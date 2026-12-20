import { beforeEach, describe, expect, it, vi } from 'vitest'
import { effectScope, ref } from 'vue'
import { createPinia, setActivePinia } from 'pinia'
import { useDataStore } from '~/stores/data'
import { useUiStore } from '~/stores/ui'
import { useRegisterSW } from 'virtual:pwa-register/vue'
import updatePlugin from '~/plugins/app-update.client'
import {
  applyUpdate,
  checkForUpdate,
  keepDraft,
  resetAppCache,
  setCacheReset,
  setUpdateCheck,
  takeDraft,
  updateBusy,
  updateCheckedAt,
  updateChecking,
  updateResult,
  updateWaiting,
  useUpdateHold,
  waitForInstalling
} from '~/composables/useAppUpdate'

vi.mock('#imports', () => ({ defineNuxtPlugin: (plugin: unknown) => plugin }))
vi.mock('virtual:pwa-register/vue', () => ({ useRegisterSW: vi.fn() }))

function installUpdate(reload: () => void) {
  vi.useFakeTimers()
  setActivePinia(createPinia())
  const saved = vi.spyOn(useDataStore(), 'canReload').mockResolvedValue(true)
  const switchWorker = vi.fn(async () => {})
  const getRegistrations = vi.fn(async () => [])
  vi.mocked(useRegisterSW).mockReturnValue({ needRefresh: ref(false), offlineReady: ref(false), updateServiceWorker: switchWorker })
  vi.stubGlobal('document', new EventTarget())
  vi.stubGlobal('window', Object.assign(new EventTarget(), { location: { reload } }))
  vi.stubGlobal('navigator', { onLine: true, serviceWorker: { getRegistrations } })
  vi.stubGlobal('HTMLElement', Object)
  const install = updatePlugin as () => void
  install()
  const hooks = vi.mocked(useRegisterSW).mock.lastCall![0]!
  const registration = { waiting: {} } as ServiceWorkerRegistration
  return { saved, switchWorker, getRegistrations, hooks, registration }
}

function fakeWorker(initial: ServiceWorkerState) {
  let state = initial
  const listeners = new Set<() => void>()
  return {
    get state() {
      return state
    },
    addEventListener(_type: string, fn: EventListenerOrEventListenerObject) {
      if (typeof fn === 'function') listeners.add(fn as () => void)
    },
    removeEventListener(_type: string, fn: EventListenerOrEventListenerObject) {
      if (typeof fn === 'function') listeners.delete(fn as () => void)
    },
    transition(next: ServiceWorkerState) {
      state = next
      for (const fn of [...listeners]) fn()
    }
  }
}

describe('useAppUpdate', () => {
  beforeEach(() => {
    updateWaiting.value = false
    updateChecking.value = false
    updateResult.value = 'idle'
    updateCheckedAt.value = null
  })

  it('tracks checkForUpdate outcomes and prevents overlapping checks', async () => {
    let calls = 0
    let release!: (res: 'available' | 'current') => void
    setUpdateCheck(() => {
      calls++
      return new Promise((resolve) => {
        release = resolve
      })
    })

    const first = checkForUpdate()
    expect(updateChecking.value).toBe(true)
    const concurrent = checkForUpdate()
    expect(calls).toBe(1)

    release('available')
    await expect(first).resolves.toBe('available')
    await concurrent
    expect(updateChecking.value).toBe(false)
    expect(updateResult.value).toBe('available')
    expect(updateCheckedAt.value).toBeTypeOf('number')

    setUpdateCheck(async () => 'current')
    await expect(checkForUpdate()).resolves.toBe('current')
    expect(updateResult.value).toBe('current')

    setUpdateCheck(async () => {
      throw new Error('network failed')
    })
    await expect(checkForUpdate()).resolves.toBe('error')
    expect(updateResult.value).toBe('error')
    expect(updateChecking.value).toBe(false)
  })

  it('resolves waitForInstalling cleanly on installed, redundant, activated, or timeout', async () => {
    const w1 = fakeWorker('installing')
    const p1 = waitForInstalling(w1, 1000)
    w1.transition('installed')
    await expect(p1).resolves.toBe(true)

    const w2 = fakeWorker('installing')
    const p2 = waitForInstalling(w2, 1000)
    w2.transition('redundant')
    await expect(p2).resolves.toBe(false)

    await expect(waitForInstalling(fakeWorker('installed'), 100)).resolves.toBe(true)
    await expect(waitForInstalling(fakeWorker('activated'), 100)).resolves.toBe(false)

    vi.useFakeTimers()
    const stalled = fakeWorker('installing')
    const pTimeout = waitForInstalling(stalled, 500)
    vi.advanceTimersByTime(500)
    await expect(pTimeout).resolves.toBe(false)
    vi.useRealTimers()
  })

  it('blocks background updates while typing and preserves a mounted draft before a forced update', async () => {
    const scope = effectScope()
    const events: string[] = []
    let busy = false
    try {
      const { saved, switchWorker, getRegistrations, hooks, registration } = installUpdate(() => events.push('apply'))
      scope.run(() => useUpdateHold(() => busy, (probe) => {
        if (!probe) events.push('kept')
        return true
      }))
      expect(updateBusy()).toBe(false)
      busy = true
      expect(updateBusy()).toBe(true)
      hooks.onRegisteredSW!('', registration)
      expect(switchWorker).not.toHaveBeenCalled()
      await applyUpdate()
      expect(switchWorker).toHaveBeenCalledOnce()
      window.dispatchEvent(new Event('focusout'))
      await vi.advanceTimersByTimeAsync(1)
      expect(events).toEqual([])

      // The write failed after the switch started. Neither the timeout, another tab, nor reset may reload.
      saved.mockResolvedValue(false)
      await vi.advanceTimersByTimeAsync(2500)
      hooks.onNeedReload!()
      await vi.advanceTimersByTimeAsync(1)
      await expect(resetAppCache()).resolves.toBe(false)
      expect(getRegistrations).not.toHaveBeenCalled()
      Object.assign(registration, { waiting: null })
      await applyUpdate()
      expect(events).toEqual([])
      saved.mockResolvedValue(true)
      await applyUpdate()
      expect(events).toEqual(['kept', 'apply'])
      scope.stop()
      expect(updateBusy()).toBe(false)
      await applyUpdate()
      expect(events).toEqual(['kept', 'apply', 'apply'])
    } finally {
      scope.stop()
      vi.useRealTimers()
      vi.restoreAllMocks()
      vi.unstubAllGlobals()
    }
  })

  it('blocks switching and cache reset on draft refusal, then rechecks the latest words before reload', async () => {
    const scope = effectScope()
    const reload = vi.fn()
    let stored: string | null = null
    let denied = true
    vi.stubGlobal('sessionStorage', {
      getItem: () => stored,
      setItem: (_key: string, value: string) => {
        if (denied) throw new DOMException('Full', 'QuotaExceededError')
        stored = value
      },
      removeItem: () => { stored = null }
    })
    try {
      const { switchWorker, getRegistrations, hooks, registration } = installUpdate(reload)
      const draft = { where: 'home', title: 'Черновик', note: '', links: [], picked: null }
      scope.run(() => useUpdateHold(() => true, probe => keepDraft(draft, probe)))
      hooks.onRegisteredSW!('', registration)
      await applyUpdate()
      expect(switchWorker).not.toHaveBeenCalled()
      expect(updateWaiting.value).toBe(true)
      expect(useUiStore().notice?.title).toContain('черновик')
      await expect(resetAppCache()).resolves.toBe(false)
      expect(getRegistrations).not.toHaveBeenCalled()

      denied = false
      await applyUpdate()
      expect(switchWorker).toHaveBeenCalledOnce()
      expect(stored).toBeNull()
      Object.assign(registration, { waiting: null })
      denied = true
      hooks.onNeedReload!()
      await vi.advanceTimersByTimeAsync(1)
      denied = false
      await vi.advanceTimersByTimeAsync(2500)
      expect(reload).not.toHaveBeenCalled()
      expect(stored).toBeNull()
      draft.title = 'Новая мысль'
      await applyUpdate()
      expect(reload).toHaveBeenCalledOnce()
      expect(takeDraft('home')).toEqual(draft)
    } finally {
      scope.stop()
      vi.useRealTimers()
      vi.restoreAllMocks()
      vi.unstubAllGlobals()
    }
  })

  it('preserves composer draft across update reload and delegates resetAppCache', async () => {
    const mem = new Map<string, string>()
    vi.stubGlobal('sessionStorage', {
      getItem: (k: string) => mem.get(k) ?? null,
      setItem: (k: string, v: string) => { mem.set(k, v) },
      removeItem: (k: string) => { mem.delete(k) }
    })
    try {
      keepDraft({ where: 'page:p1', title: 'Хлеб', note: 'свежий', links: [], picked: null })
      expect(keepDraft({ where: 'home', title: 'Сыр', note: '', links: [], picked: null }, true)).toBe(false)
      expect(takeDraft('home')).toBeNull()
      expect(takeDraft('page:p1')).toEqual({ where: 'page:p1', title: 'Хлеб', note: 'свежий', links: [], picked: null })
      expect(takeDraft('page:p1')).toBeNull()

      const legacy = { where: 'home', title: 'Поезд завтра в 07:30', note: '', links: [], picked: null, noDate: 'завтра в 07:30' }
      expect(keepDraft(legacy)).toBe(true)
      expect(takeDraft('home')?.noModelDue).toBe(legacy.title)
    } finally {
      vi.unstubAllGlobals()
    }

    const resetSpy = vi.fn(async () => true)
    setCacheReset(resetSpy)
    await expect(resetAppCache()).resolves.toBe(true)
    expect(resetSpy).toHaveBeenCalledTimes(1)
  })
})
