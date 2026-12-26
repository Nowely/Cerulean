// PUT /api/share/[id] — updates an E2E-encrypted room after verifying X-Write-Token and If-Match CAS.
import { defineEventHandler, getRequestHeader, getRouterParam, setHeader, setResponseStatus } from 'h3'
import { applyRelayHeaders, checkRateLimit, readJsonBodyCapped } from '../../utils/relayHttp'
import {
  getRelayStore, isValidCiphertext,
  MAX_CIPHERTEXT_CHARS, normalizeEtag, RelayStoreError, ROOM_ID_RE, timingSafeHashMatch
} from '../../utils/relayStorage'

export default defineEventHandler(async (event) => {
  applyRelayHeaders(event)
  const store = getRelayStore()
  if (!store) {
    setResponseStatus(event, 503)
    return { code: 'relay_unconfigured', message: 'Relay S3 storage is not configured' }
  }
  if (!checkRateLimit(event, 'write')) {
    setResponseStatus(event, 429)
    return { code: 'rate_limited', message: 'Too many requests' }
  }

  const id = getRouterParam(event, 'id') ?? ''
  if (!ROOM_ID_RE.test(id)) {
    setResponseStatus(event, 400)
    return { code: 'invalid_id', message: 'Invalid room id' }
  }

  const writeToken = getRequestHeader(event, 'x-write-token')?.trim() ?? ''
  if (!writeToken) {
    setResponseStatus(event, 403)
    return { code: 'forbidden', message: 'Missing write token' }
  }

  const parsed = await readJsonBodyCapped(event)
  if (!parsed.ok) {
    setResponseStatus(event, parsed.status)
    return { code: parsed.code, message: parsed.status === 413 ? 'Payload too large' : 'Expected JSON body' }
  }
  const body = parsed.body
  if (typeof body.ct === 'string' && body.ct.length > MAX_CIPHERTEXT_CHARS) {
    setResponseStatus(event, 413)
    return { code: 'payload_too_large', message: 'Encrypted page exceeds 256 KB limit' }
  }
  if (!isValidCiphertext(body.ct)) {
    setResponseStatus(event, 400)
    return { code: 'invalid_ciphertext', message: 'Invalid ciphertext payload' }
  }

  const ifMatch = getRequestHeader(event, 'if-match')?.trim() ?? ''
  try {
    const current = await store.get(id)
    if (current.status === 404) {
      setResponseStatus(event, 404)
      return { code: 'room_gone', message: 'Shared page not found' }
    }
    if (current.status !== 200) {
      setResponseStatus(event, 502)
      return { code: 'storage_error', message: 'Unexpected relay state' }
    }
    if (!timingSafeHashMatch(writeToken, current.room.writeHash)) {
      setResponseStatus(event, 403)
      return { code: 'forbidden', message: 'Invalid write token' }
    }
    if (!ifMatch || normalizeEtag(ifMatch) !== normalizeEtag(current.etag)) {
      setHeader(event, 'ETag', current.etag)
      setResponseStatus(event, 412)
      return { code: 'conflict', etag: current.etag }
    }

    const updatedAt = Date.now()
    const nextRoom = {
      ...current.room,
      ct: body.ct,
      updatedAt
    }
    const { etag } = await store.put(id, nextRoom, current.etag)
    setHeader(event, 'ETag', etag)
    return { etag, updatedAt }
  } catch (err) {
    if (err instanceof RelayStoreError && err.reason === 'unsupported') {
      setResponseStatus(event, 501)
      return { code: 'conditional_writes_required', message: 'Relay storage requires conditional writes' }
    }
    if (err instanceof RelayStoreError && err.reason === 'conflict') {
      setResponseStatus(event, 412)
      return { code: 'conflict', message: 'Concurrent update conflict' }
    }
    setResponseStatus(event, 502)
    return { code: 'storage_error', message: 'Relay storage error' }
  }
})
