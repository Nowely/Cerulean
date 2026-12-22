// Captures and scrubs incoming `#s3=` and `#snapshot=` hashes from the URL bar immediately
// so S3 shared-bucket credentials never linger in browser history or screenshots.
import { ref } from 'vue'
import { extractS3ShareToken } from '~/domain/sharedCrypto'
import { extractSnapshotToken } from '~/domain/sharedPage'

export type PendingPageShare
  = | { kind: 's3', token: string }
    | { kind: 'snapshot', token: string }

const pending = ref<PendingPageShare | null>(null)

export function capturePageShareHash(): PendingPageShare | null {
  if (typeof window === 'undefined') return null
  const hash = window.location.hash
  if (hash.startsWith('#s3=')) {
    const token = extractS3ShareToken(hash)
    window.history.replaceState(window.history.state, '', window.location.pathname + window.location.search)
    if (!token) return null
    pending.value = { kind: 's3', token }
    return pending.value
  }
  if (hash.startsWith('#snapshot=')) {
    const token = extractSnapshotToken(hash)
    window.history.replaceState(window.history.state, '', window.location.pathname + window.location.search)
    if (!token) return null
    pending.value = { kind: 'snapshot', token }
    return pending.value
  }
  return null
}

export function usePendingPageShare() {
  function consume(): PendingPageShare | null {
    const item = pending.value
    pending.value = null
    return item
  }
  return { pending, consume }
}
