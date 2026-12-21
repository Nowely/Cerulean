// One clock for relative dates («сегодня, 10:00», «только что»): ticks every 30 s and when the tab comes back.
// Day-only callers subscribe to useToday() so 30 s ticks only invalidate downstream computeds at midnight.
import { computed, getCurrentScope, onScopeDispose, ref, type ComputedRef } from 'vue'
import { dayKey, keyToDate } from '~/domain/dates'

const now = ref(Date.now())
const today = computed(() => keyToDate(dayKey(now.value)).getTime())
let users = 0
let timer: ReturnType<typeof setInterval> | undefined

function tick() {
  now.value = Date.now()
}

function onVisible() {
  if (document.visibilityState === 'visible') tick()
}

export function useNow() {
  if (getCurrentScope()) {
    if (users++ === 0) {
      tick()
      if (typeof window !== 'undefined') {
        timer = setInterval(tick, 30_000)
        document.addEventListener('visibilitychange', onVisible)
      }
    }
    onScopeDispose(() => {
      if (--users === 0) {
        clearInterval(timer)
        if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVisible)
      }
    })
  }
  return now
}

/** Local midnight timestamp of today; keeps the shared clock alive across midnight without ticking every 30 s. */
export function useToday(): ComputedRef<number> {
  useNow()
  return today
}
