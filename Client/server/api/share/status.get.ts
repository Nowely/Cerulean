// GET /api/share/status — reports whether the Nitro relay S3 backend is configured (no secrets exposed).
import { defineEventHandler } from 'h3'
import { applyRelayHeaders } from '../../utils/relayHttp'
import { getRelayStore } from '../../utils/relayStorage'

export default defineEventHandler((event) => {
  applyRelayHeaders(event)
  return { configured: Boolean(getRelayStore()) }
})
