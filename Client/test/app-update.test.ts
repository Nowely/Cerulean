import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  checkForUpdate,
  keepDraft,
  resetAppCache,
  setCacheReset,
  setUpdateCheck,
  takeDraft,
  updateCheckedAt,
  updateChecking,
  updateResult,
  updateWaiting,
  waitForInstalling
} from '~/composables/useAppUpdate'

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

  it('preserves composer draft across update reload and delegates resetAppCache', async () => {
    const mem = new Map<string, string>()
    vi.stubGlobal('sessionStorage', {
      getItem: (k: string) => mem.get(k) ?? null,
      setItem: (k: string, v: string) => { mem.set(k, v) },
      removeItem: (k: string) => { mem.delete(k) }
    })
    try {
      keepDraft({ where: 'page:p1', title: 'Хлеб', note: 'свежий', links: [], picked: null })
      expect(takeDraft('home')).toBeNull()
      expect(takeDraft('page:p1')).toEqual({ where: 'page:p1', title: 'Хлеб', note: 'свежий', links: [], picked: null })
      expect(takeDraft('page:p1')).toBeNull()
    } finally {
      vi.unstubAllGlobals()
    }

    const resetSpy = vi.fn(async () => true)
    setCacheReset(resetSpy)
    await expect(resetAppCache()).resolves.toBe(true)
    expect(resetSpy).toHaveBeenCalledTimes(1)
  })
})
