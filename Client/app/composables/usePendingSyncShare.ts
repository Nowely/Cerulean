// Incoming sync tokens are consumed once from memory.
import { ref } from 'vue'
import { extractRawToken } from '~/domain/syncShare'

const pendingToken = ref<string | null>(null)

export function captureSyncHash(hash: string) {
  pendingToken.value = extractRawToken(hash)
  return pendingToken.value
}

export function usePendingSyncShare() {
  function consume(): string | null {
    const t = pendingToken.value
    pendingToken.value = null
    return t
  }
  return { pendingToken, consume }
}
