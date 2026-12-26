// POST /api/share — creates a new E2E-encrypted shared page room in the relay S3 bucket.
import { defineEventHandler, setHeader, setResponseStatus } from 'h3'
import { applyRelayHeaders, checkRateLimit, readJsonBodyCapped } from '../../utils/relayHttp'
import {
  generateRoomId, getRelayStore, isValidCiphertext,
  MAX_CIPHERTEXT_CHARS, RelayStoreError, ROOM_ID_RE, SHA256_HEX_RE, type StoredRoom
} from '../../utils/relayStorage'

export default defineEventHandler(async (event) => {
  applyRelayHeaders(event)
  const store = getRelayStore()
  if (!store) {
    setResponseStatus(event, 503)
    return { code: 'relay_unconfigured', message: 'Relay S3 storage is not configured' }
  }
  if (!checkRateLimit(event, 'create')) {
    setResponseStatus(event, 429)
    return { code: 'rate_limited', message: 'Too many requests' }
  }

  const parsed = await readJsonBodyCapped(event)
  if (!parsed.ok) {
    setResponseStatus(event, parsed.status)
    return { code: parsed.code, message: parsed.status === 413 ? 'Payload too large' : 'Expected JSON body' }
  }
  const body = parsed.body

  const id = typeof body.id === 'string' && body.id.trim() ? body.id.trim() : generateRoomId()
  if (!ROOM_ID_RE.test(id)) {
    setResponseStatus(event, 400)
    return { code: 'invalid_id', message: 'Invalid room id' }
  }
  if (typeof body.ct === 'string' && body.ct.length > MAX_CIPHERTEXT_CHARS) {
    setResponseStatus(event, 413)
    return { code: 'payload_too_large', message: 'Encrypted page exceeds 256 KB limit' }
  }
  if (!isValidCiphertext(body.ct)) {
    setResponseStatus(event, 400)
    return { code: 'invalid_ciphertext', message: 'Invalid ciphertext payload' }
  }
  const writeHash = typeof body.writeHash === 'string' ? body.writeHash.trim().toLowerCase() : ''
  const ownerHash = typeof body.ownerHash === 'string' ? body.ownerHash.trim().toLowerCase() : ''
  if (!SHA256_HEX_RE.test(writeHash) || !SHA256_HEX_RE.test(ownerHash)) {
    setResponseStatus(event, 400)
    return { code: 'invalid_tokens', message: 'Expected SHA-256 token hashes' }
  }

  const now = Date.now()
  const room: StoredRoom = {
    v: 1,
    ct: body.ct,
    writeHash,
    ownerHash,
    createdAt: now,
    updatedAt: now
  }

  try {
    const { etag } = await store.create(id, room)
    setHeader(event, 'ETag', etag)
    setResponseStatus(event, 201)
    return { id, etag, updatedAt: now }
  } catch (err) {
    if (err instanceof RelayStoreError && err.reason === 'unsupported') {
      setResponseStatus(event, 501)
      return { code: 'conditional_writes_required', message: 'Relay storage requires conditional writes' }
    }
    if (err instanceof RelayStoreError && err.reason === 'conflict') {
      setResponseStatus(event, 409)
      return { code: 'room_exists', message: 'Room already exists' }
    }
    setResponseStatus(event, 502)
    return { code: 'storage_error', message: 'Relay storage error' }
  }
})
