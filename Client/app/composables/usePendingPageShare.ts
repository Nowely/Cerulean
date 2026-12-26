import { ref } from 'vue'
import { extractS3ShareToken, parseRelayHash } from '~/domain/sharedCrypto'
import { extractSnapshotToken } from '~/domain/sharedPage'

export type PendingPageShare
  = | { kind: 's3', token: string }
    | { kind: 'snapshot', token: string }

const pending = ref<PendingPageShare | null>(null)

const relay = ref<{ roomId: string, encKey: string, writeToken?: string } | null>(null)

export function capturePageShareHash(hash: string, pathname: string) {
  if (hash.startsWith('#s3=')) {
    const token = extractS3ShareToken(hash)
    pending.value = token ? { kind: 's3', token } : null
  } else if (hash.startsWith('#snapshot=')) {
    const token = extractSnapshotToken(hash)
    pending.value = token ? { kind: 'snapshot', token } : null
  } else {
    const roomId = /\/s\/([^/]+)\/?$/.exec(pathname)?.[1]
    const parsed = roomId && parseRelayHash(hash)
    relay.value = roomId && parsed ? { roomId, ...parsed } : null
    return null
  }
  return pending.value
}

export function usePendingRelay() {
  function consume(roomId: string) {
    const item = relay.value
    relay.value = null
    return item?.roomId === roomId ? item : null
  }
  return { relay, consume }
}

export function usePendingPageShare() {
  function consume(): PendingPageShare | null {
    const item = pending.value
    pending.value = null
    return item
  }
  return { pending, consume }
}
