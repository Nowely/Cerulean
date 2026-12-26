// H3 HTTP security headers, capped JSON body reading (before JSON.parse), and per-IP rate limiting for /api/share/*.
import type { H3Event } from 'h3'
import { getRequestHeader, readRawBody, setHeader } from 'h3'

export const MAX_REQUEST_BODY_BYTES = 400_000

export function applyRelayHeaders(event: H3Event) {
  setHeader(event, 'Cache-Control', 'no-store, max-age=0')
  setHeader(event, 'X-Content-Type-Options', 'nosniff')
  setHeader(event, 'Referrer-Policy', 'no-referrer')
}

export type CappedBodyResult
  = | { ok: true, body: Record<string, unknown> }
    | { ok: false, status: 400 | 413, code: 'invalid_body' | 'payload_too_large' }

/** Enforces a hard byte cap before JSON.parse to prevent large-payload memory/CPU DoS */
export async function readJsonBodyCapped(event: H3Event, maxBytes = MAX_REQUEST_BODY_BYTES): Promise<CappedBodyResult> {
  const lenHeader = getRequestHeader(event, 'content-length')
  if (lenHeader) {
    const declared = Number(lenHeader)
    if (Number.isFinite(declared) && declared > maxBytes) {
      return { ok: false, status: 413, code: 'payload_too_large' }
    }
  }
  const raw = await readRawBody(event, 'utf8').catch(() => null)
  if (!raw) return { ok: false, status: 400, code: 'invalid_body' }
  if (Buffer.byteLength(raw, 'utf8') > maxBytes) {
    return { ok: false, status: 413, code: 'payload_too_large' }
  }
  try {
    const parsed = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { ok: false, status: 400, code: 'invalid_body' }
    }
    return { ok: true, body: parsed as Record<string, unknown> }
  } catch {
    return { ok: false, status: 400, code: 'invalid_body' }
  }
}

const rateWindows = new Map<string, number[]>()
const RATE_WINDOW_MS = 60_000
const RATE_LIMITS = { create: 30, write: 120 } as const

function clientIp(event: H3Event): string {
  // Prefer platform-set headers over client-spoofable x-forwarded-for left entries
  const vercel = getRequestHeader(event, 'x-vercel-forwarded-for')?.split(',')[0]?.trim()
  const realIp = getRequestHeader(event, 'x-real-ip')?.trim()
  const forwarded = getRequestHeader(event, 'x-forwarded-for')?.split(',').at(-1)?.trim()
  return vercel || realIp || forwarded || event.node.req.socket?.remoteAddress || 'unknown'
}

export function checkRateLimit(event: H3Event, kind: 'create' | 'write'): boolean {
  const key = `${kind}:${clientIp(event)}`
  const now = Date.now()
  const cutoff = now - RATE_WINDOW_MS
  const prev = rateWindows.get(key)
  const fresh = prev ? prev.filter(t => t > cutoff) : []
  if (fresh.length >= RATE_LIMITS[kind]) {
    rateWindows.set(key, fresh)
    return false
  }
  fresh.push(now)
  rateWindows.set(key, fresh)
  if (rateWindows.size > 2000) {
    for (const [k, list] of rateWindows) {
      if (!list.length || list[list.length - 1]! <= cutoff) rateWindows.delete(k)
    }
  }
  return true
}
