// DELETE /api/share/[id] — revokes a shared room after verifying X-Owner-Token.
import { defineEventHandler, getRequestHeader, getRouterParam, setResponseStatus } from 'h3'
import { applyRelayHeaders, checkRateLimit } from '../../utils/relayHttp'
import { getRelayStore, ROOM_ID_RE, timingSafeHashMatch } from '../../utils/relayStorage'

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

  const ownerToken = getRequestHeader(event, 'x-owner-token')?.trim() ?? ''
  if (!ownerToken) {
    setResponseStatus(event, 403)
    return { code: 'forbidden', message: 'Missing owner token' }
  }

  try {
    const current = await store.get(id)
    if (current.status === 404) {
      setResponseStatus(event, 204)
      return ''
    }
    if (current.status !== 200) {
      setResponseStatus(event, 502)
      return { code: 'storage_error', message: 'Unexpected relay state' }
    }
    if (!timingSafeHashMatch(ownerToken, current.room.ownerHash)) {
      setResponseStatus(event, 403)
      return { code: 'forbidden', message: 'Invalid owner token' }
    }
    await store.delete(id)
    setResponseStatus(event, 204)
    return ''
  } catch {
    setResponseStatus(event, 502)
    return { code: 'storage_error', message: 'Relay storage error' }
  }
})
