// Holds an incoming #sync= token in memory only (never persisted or logged) and immediately scrubs
// location.hash via history.replaceState so S3 credentials never remain in the URL bar or history.
import { ref } from 'vue'
import { extractRawToken } from '~/domain/syncShare'

const pendingToken = ref<string | null>(null)

export function captureSyncHash(): string | null {
  if (typeof window === 'undefined') return null
  const hash = window.location.hash
  if (!hash.startsWith('#sync=')) return null
  const token = extractRawToken(hash)
  // Always scrub #sync= from the URL bar even if the token is malformed
  window.history.replaceState(window.history.state, '', window.location.pathname + window.location.search)
  if (!token) return null
  pendingToken.value = token
  return token
}

export function usePendingSyncShare() {
  function peek() {
    return pendingToken.value
  }
  function consume(): string | null {
    const t = pendingToken.value
    pendingToken.value = null
    return t
  }
  return { pendingToken, peek, consume }
}
