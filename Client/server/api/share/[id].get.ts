// GET /api/share/[id] — returns encrypted room ciphertext with ETag / If-None-Match 304 support.
import { defineEventHandler, getRequestHeader, getRouterParam, setHeader, setResponseStatus } from 'h3'
import { applyRelayHeaders } from '../../utils/relayHttp'
import { getRelayStore, ROOM_ID_RE } from '../../utils/relayStorage'

export default defineEventHandler(async (event) => {
  applyRelayHeaders(event)
  const store = getRelayStore()
  if (!store) {
    setResponseStatus(event, 503)
    return { code: 'relay_unconfigured', message: 'Relay S3 storage is not configured' }
  }

  const id = getRouterParam(event, 'id') ?? ''
  if (!ROOM_ID_RE.test(id)) {
    setResponseStatus(event, 400)
    return { code: 'invalid_id', message: 'Invalid room id' }
  }

  const ifNoneMatch = getRequestHeader(event, 'if-none-match')
  try {
    const res = await store.get(id, ifNoneMatch)
    if (res.status === 404) {
      setResponseStatus(event, 404)
      return { code: 'room_gone', message: 'Shared page not found' }
    }
    if (res.status === 304) {
      if (res.etag) setHeader(event, 'ETag', res.etag)
      setResponseStatus(event, 304)
      return ''
    }
    setHeader(event, 'ETag', res.etag)
    return {
      v: res.room.v,
      ct: res.room.ct,
      updatedAt: res.room.updatedAt,
      etag: res.etag
    }
  } catch {
    setResponseStatus(event, 502)
    return { code: 'storage_error', message: 'Relay storage error' }
  }
})
