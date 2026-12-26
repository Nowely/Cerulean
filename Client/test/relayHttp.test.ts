// Direct unit tests for server/utils/relayHttp.ts: security headers, pre-parse byte cap, and rate limiting.
import { describe, expect, it, vi } from 'vitest'
import type { H3Event } from 'h3'

interface MockEvent {
  headers: Record<string, string | undefined>
  rawBody: string | null
  responseHeaders: Record<string, string>
  node: { req: { socket: { remoteAddress: string } } }
}

vi.mock('h3', () => ({
  getRequestHeader: (event: MockEvent, name: string) => event.headers[name.toLowerCase()],
  readRawBody: async (event: MockEvent) => event.rawBody,
  setHeader: (event: MockEvent, name: string, value: string) => {
    event.responseHeaders[name] = value
  }
}))

const { applyRelayHeaders, checkRateLimit, MAX_REQUEST_BODY_BYTES, readJsonBodyCapped } = await import('../server/utils/relayHttp')

function makeEvent(opts: { headers?: Record<string, string>, rawBody?: string | null, ip?: string } = {}): MockEvent {
  const headers: Record<string, string | undefined> = {}
  for (const [k, v] of Object.entries(opts.headers ?? {})) headers[k.toLowerCase()] = v
  return {
    headers,
    rawBody: opts.rawBody ?? null,
    responseHeaders: {},
    node: { req: { socket: { remoteAddress: opts.ip ?? '127.0.0.1' } } }
  }
}

describe('server/utils/relayHttp', () => {
  it('applies strict no-store, nosniff, and no-referrer headers', () => {
    const ev = makeEvent()
    applyRelayHeaders(ev as unknown as H3Event)
    expect(ev.responseHeaders['Cache-Control']).toBe('no-store, max-age=0')
    expect(ev.responseHeaders['X-Content-Type-Options']).toBe('nosniff')
    expect(ev.responseHeaders['Referrer-Policy']).toBe('no-referrer')
  })

  it('rejects oversized bodies via Content-Length or raw byte size before JSON.parse', async () => {
    const parseSpy = vi.spyOn(JSON, 'parse')

    // 1. Declared Content-Length above cap short-circuits before reading/parsing
    const declaredBig = makeEvent({
      headers: { 'content-length': String(MAX_REQUEST_BODY_BYTES + 1) },
      rawBody: '{"ok":true}'
    })
    expect(await readJsonBodyCapped(declaredBig as unknown as H3Event)).toEqual({
      ok: false, status: 413, code: 'payload_too_large'
    })
    expect(parseSpy).not.toHaveBeenCalled()

    // 2. Undeclared oversized raw body rejected before JSON.parse
    const undeclaredBig = makeEvent({ rawBody: 'x'.repeat(200) })
    expect(await readJsonBodyCapped(undeclaredBig as unknown as H3Event, 100)).toEqual({
      ok: false, status: 413, code: 'payload_too_large'
    })
    expect(parseSpy).not.toHaveBeenCalled()

    parseSpy.mockRestore()
  })

  it('validates JSON object shape and rejects empty, array, or malformed payloads with 400', async () => {
    expect(await readJsonBodyCapped(makeEvent({ rawBody: null }) as unknown as H3Event)).toEqual({
      ok: false, status: 400, code: 'invalid_body'
    })
    expect(await readJsonBodyCapped(makeEvent({ rawBody: '[1,2,3]' }) as unknown as H3Event)).toEqual({
      ok: false, status: 400, code: 'invalid_body'
    })
    expect(await readJsonBodyCapped(makeEvent({ rawBody: '{broken' }) as unknown as H3Event)).toEqual({
      ok: false, status: 400, code: 'invalid_body'
    })
    expect(await readJsonBodyCapped(makeEvent({ rawBody: '{"ct":"abc"}' }) as unknown as H3Event)).toEqual({
      ok: true, body: { ct: 'abc' }
    })
  })

  it('enforces per-IP sliding window rate limits and prefers platform IP headers over spoofed x-forwarded-for', () => {
    const ip = '203.0.113.42'
    for (let i = 0; i < 30; i++) {
      // Spoofed left-most x-forwarded-for changes every request, while x-vercel-forwarded-for stays constant
      const ev = makeEvent({
        headers: {
          'x-vercel-forwarded-for': `${ip}, 10.0.0.1`,
          'x-forwarded-for': `198.51.100.${i}, ${ip}`
        }
      })
      expect(checkRateLimit(ev as unknown as H3Event, 'create')).toBe(true)
    }
    const blocked = makeEvent({ headers: { 'x-vercel-forwarded-for': ip } })
    expect(checkRateLimit(blocked as unknown as H3Event, 'create')).toBe(false)

    // Separate IP is unaffected
    const other = makeEvent({ headers: { 'x-vercel-forwarded-for': '203.0.113.99' } })
    expect(checkRateLimit(other as unknown as H3Event, 'create')).toBe(true)
  })
})
