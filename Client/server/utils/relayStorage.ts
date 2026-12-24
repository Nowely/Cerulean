// E2E page-sharing relay storage adapter (Yandex Object Storage via AWS SigV4 + dev/test memory fallback),
// strict validation, and timing-safe capability hash checks. Pure Node (no h3 import).
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto'

export interface StoredRoom {
  v: 1
  ct: string
  writeHash: string
  ownerHash: string
  createdAt: number
  updatedAt: number
}

export type RelayGetResult
  = | { status: 304, etag: string }
    | { status: 404 }
    | { status: 200, room: StoredRoom, etag: string }

export class RelayStoreError extends Error {
  constructor(public reason: 'conflict' | 'reach' | 'auth', public status = 502) {
    super(reason)
    this.name = 'RelayStoreError'
  }
}

export interface RelayStore {
  readonly mode: 's3' | 'memory'
  get(id: string, ifNoneMatch?: string | null): Promise<RelayGetResult>
  create(id: string, room: StoredRoom): Promise<{ etag: string }>
  put(id: string, room: StoredRoom, ifMatch?: string | null): Promise<{ etag: string }>
  delete(id: string): Promise<void>
}

export interface RelayS3Config {
  endpoint: string
  region: string
  bucket: string
  keyId: string
  secret: string
  prefix: string
}

export const ROOM_ID_RE = /^[A-Za-z0-9_-]{16,40}$/
export const SHA256_HEX_RE = /^[0-9a-f]{64}$/
/** ~256 KB binary ciphertext in base64url (~342 KB chars) */
export const MAX_CIPHERTEXT_CHARS = 350_000
const CIPHERTEXT_RE = /^[A-Za-z0-9_-]+$/

export function sha256Hex(input: string): string {
  return createHash('sha256').update(input, 'utf8').digest('hex')
}

export function timingSafeHashMatch(token: string, expectedHex: string): boolean {
  if (!token || !SHA256_HEX_RE.test(expectedHex)) return false
  const actual = Buffer.from(sha256Hex(token), 'hex')
  const expected = Buffer.from(expectedHex, 'hex')
  if (actual.length !== expected.length) return false
  return timingSafeEqual(actual, expected)
}

export function normalizeEtag(etag: string | null | undefined): string {
  if (!etag) return ''
  return etag.trim().replace(/^W\//i, '').replace(/^"|"$/g, '')
}

export function isValidCiphertext(ct: unknown): ct is string {
  return typeof ct === 'string' && ct.length >= 32 && ct.length <= MAX_CIPHERTEXT_CHARS && CIPHERTEXT_RE.test(ct)
}

export function generateRoomId(): string {
  return randomBytes(16).toString('base64url')
}

// ---------- AWS Signature V4 S3 relay adapter (Yandex Object Storage default) ----------

function hmacBuf(key: string | Buffer, data: string): Buffer {
  return createHmac('sha256', key).update(data, 'utf8').digest()
}

function encodeS3(s: string, path = false): string {
  return [...Buffer.from(s, 'utf8')].map((b) => {
    const c = String.fromCharCode(b)
    return /[A-Za-z0-9\-._~]/.test(c) || (path && c === '/') ? c : `%${b.toString(16).toUpperCase().padStart(2, '0')}`
  }).join('')
}

function amzDate(d = new Date()): string {
  return d.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '')
}

function signS3Request(
  cfg: Pick<RelayS3Config, 'region' | 'keyId' | 'secret'>,
  method: 'GET' | 'PUT' | 'DELETE',
  url: URL,
  payloadHash: string,
  date: string
): Record<string, string> {
  const day = date.slice(0, 8)
  const headers: Record<string, string> = {
    'host': url.host,
    'x-amz-content-sha256': payloadHash,
    'x-amz-date': date
  }
  const names = Object.keys(headers).sort()
  const canonical = [
    method,
    encodeS3(decodeURIComponent(url.pathname), true),
    '',
    names.map(n => `${n}:${headers[n]}\n`).join(''),
    names.join(';'),
    payloadHash
  ].join('\n')
  const scope = `${day}/${cfg.region}/s3/aws4_request`
  const toSign = ['AWS4-HMAC-SHA256', date, scope, sha256Hex(canonical)].join('\n')
  let key = hmacBuf(`AWS4${cfg.secret}`, day)
  for (const part of [cfg.region, 's3', 'aws4_request']) key = hmacBuf(key, part)
  const sig = createHmac('sha256', key).update(toSign, 'utf8').digest('hex')
  return {
    'x-amz-content-sha256': payloadHash,
    'x-amz-date': date,
    'Authorization': `AWS4-HMAC-SHA256 Credential=${cfg.keyId}/${scope}, SignedHeaders=${names.join(';')}, Signature=${sig}`
  }
}

export function createS3RelayStore(cfg: RelayS3Config, fetcher: typeof fetch = fetch): RelayStore {
  const host = cfg.endpoint.replace(/^https?:\/\//i, '').replace(/\/+$/, '')
  const prefix = cfg.prefix ? (cfg.prefix.endsWith('/') ? cfg.prefix : `${cfg.prefix}/`) : ''
  const objectUrl = (id: string) => new URL(`https://${host}/${encodeS3(cfg.bucket)}/${encodeS3(`${prefix}${id}.json`, true)}`)

  async function request(method: 'GET' | 'PUT' | 'DELETE', id: string, opts: { body?: string, headers?: Record<string, string> } = {}) {
    const url = objectUrl(id)
    const body = opts.body ?? ''
    const payloadHash = sha256Hex(body)
    const authHeaders = signS3Request(cfg, method, url, payloadHash, amzDate())
    let res: Response
    try {
      res = await fetcher(url, {
        method,
        headers: { ...authHeaders, ...opts.headers },
        body: method === 'PUT' ? body : undefined
      })
    } catch {
      throw new RelayStoreError('reach', 502)
    }
    const text = res.status === 304 || res.status === 204 ? '' : await res.text().catch(() => '')
    return { status: res.status, text, etag: res.headers.get('ETag') }
  }

  let ifMatchUnsupported = false
  let ifNoneMatchUnsupported = false

  async function assertRoomAbsent(id: string): Promise<void> {
    const exists = await request('GET', id)
    if (exists.status === 404) {
      if (/<Code>NoSuchBucket<\/Code>/i.test(exists.text)) throw new RelayStoreError('reach', 502)
      return
    }
    if (exists.status === 200) throw new RelayStoreError('conflict', 412)
    if (exists.status === 401 || exists.status === 403) throw new RelayStoreError('auth', 502)
    throw new RelayStoreError('reach', 502)
  }

  async function putBody(id: string, body: string, cond: { ifMatch?: string | null, ifNoneMatch?: boolean }): Promise<{ etag: string }> {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' }
    if (cond.ifNoneMatch) {
      if (!ifNoneMatchUnsupported) headers['If-None-Match'] = '*'
    } else if (cond.ifMatch && !ifMatchUnsupported) {
      headers['If-Match'] = cond.ifMatch
    }
    let res = await request('PUT', id, { body, headers })
    if (res.status === 501) {
      if (cond.ifNoneMatch && !ifNoneMatchUnsupported) {
        ifNoneMatchUnsupported = true
        // Never blindly overwrite an existing room when If-None-Match: * is unsupported
        await assertRoomAbsent(id)
        res = await request('PUT', id, { body, headers: { 'Content-Type': 'application/json' } })
      } else if (cond.ifMatch && !ifMatchUnsupported) {
        ifMatchUnsupported = true
        res = await request('PUT', id, { body, headers: { 'Content-Type': 'application/json' } })
      }
    }
    if (res.status === 412) throw new RelayStoreError('conflict', 412)
    if (res.status === 401 || res.status === 403) throw new RelayStoreError('auth', 502)
    if (res.status < 200 || res.status >= 300) throw new RelayStoreError('reach', 502)
    return { etag: res.etag || `"${sha256Hex(body).slice(0, 16)}"` }
  }

  return {
    mode: 's3',
    async get(id, ifNoneMatch) {
      const res = await request('GET', id, { headers: ifNoneMatch ? { 'If-None-Match': ifNoneMatch } : {} })
      if (res.status === 304) return { status: 304, etag: res.etag || ifNoneMatch || '' }
      if (res.status === 404) {
        if (/<Code>NoSuchBucket<\/Code>/i.test(res.text)) throw new RelayStoreError('reach', 502)
        return { status: 404 }
      }
      if (res.status === 401 || res.status === 403) throw new RelayStoreError('auth', 502)
      if (res.status !== 200) throw new RelayStoreError('reach', 502)
      let room: StoredRoom
      try {
        room = JSON.parse(res.text) as StoredRoom
      } catch {
        throw new RelayStoreError('reach', 502)
      }
      if (!room || typeof room.ct !== 'string' || typeof room.writeHash !== 'string' || typeof room.ownerHash !== 'string') {
        throw new RelayStoreError('reach', 502)
      }
      return { status: 200, room, etag: res.etag || `"${sha256Hex(res.text).slice(0, 16)}"` }
    },
    async create(id, room) {
      if (ifNoneMatchUnsupported) await assertRoomAbsent(id)
      return putBody(id, JSON.stringify(room), { ifNoneMatch: true })
    },
    put(id, room, ifMatch) {
      return putBody(id, JSON.stringify(room), ifMatch ? { ifMatch } : {})
    },
    async delete(id) {
      const res = await request('DELETE', id)
      if (res.status === 204 || res.status === 200) return
      if (res.status === 404) {
        if (/<Code>NoSuchBucket<\/Code>/i.test(res.text)) throw new RelayStoreError('reach', 502)
        return
      }
      if (res.status === 401 || res.status === 403) throw new RelayStoreError('auth', 502)
      throw new RelayStoreError('reach', 502)
    }
  }
}

// ---------- In-memory dev/test relay adapter ----------

export function createMemoryRelayStore(): RelayStore {
  const map = new Map<string, { room: StoredRoom, etag: string }>()
  let seq = 0
  return {
    mode: 'memory',
    async get(id, ifNoneMatch) {
      const item = map.get(id)
      if (!item) return { status: 404 }
      if (ifNoneMatch && normalizeEtag(ifNoneMatch) === normalizeEtag(item.etag)) {
        return { status: 304, etag: item.etag }
      }
      return { status: 200, room: { ...item.room }, etag: item.etag }
    },
    async create(id, room) {
      if (map.has(id)) throw new RelayStoreError('conflict', 412)
      const etag = `"m${++seq}"`
      map.set(id, { room: { ...room }, etag })
      return { etag }
    },
    async put(id, room, ifMatch) {
      const existing = map.get(id)
      if (ifMatch && (!existing || normalizeEtag(ifMatch) !== normalizeEtag(existing.etag))) {
        throw new RelayStoreError('conflict', 412)
      }
      const etag = `"m${++seq}"`
      map.set(id, { room: { ...room }, etag })
      return { etag }
    },
    async delete(id) {
      map.delete(id)
    }
  }
}

// ---------- Active singleton resolution ----------

let activeStore: RelayStore | null = null
let activeKey = ''
let overrideStore: RelayStore | null = null

export function setRelayStoreOverride(store: RelayStore | null) {
  overrideStore = store
}

function readS3Env(): RelayS3Config | null {
  const bucket = process.env.RELAY_S3_BUCKET?.trim()
  const keyId = process.env.RELAY_S3_KEY_ID?.trim()
  const secret = process.env.RELAY_S3_SECRET?.trim()
  if (!bucket || !keyId || !secret) return null
  return {
    endpoint: process.env.RELAY_S3_ENDPOINT?.trim() || 'storage.yandexcloud.net',
    region: process.env.RELAY_S3_REGION?.trim() || 'ru-central1',
    bucket,
    keyId,
    secret,
    prefix: process.env.RELAY_S3_PREFIX?.trim() || 'share/'
  }
}

/**
 * Resolves the relay store (fail-closed):
 * - Production / Vercel / unset NODE_ENV: strictly requires `RELAY_S3_*` (returns null -> 503 if unset).
 * - Local development / Vitest (`development` or `test` outside Vercel, or explicit `RELAY_DEV_MEMORY=1`):
 *   uses `RELAY_S3_*` if set, otherwise falls back to in-memory storage.
 */
export function getRelayStore(): RelayStore | null {
  if (overrideStore) return overrideStore
  const envCfg = readS3Env()
  if (envCfg) {
    const key = JSON.stringify(envCfg)
    if (!activeStore || activeKey !== key) {
      activeStore = createS3RelayStore(envCfg)
      activeKey = key
    }
    return activeStore
  }
  const allowMemory = (!process.env.VERCEL && (process.env.NODE_ENV === 'development' || process.env.NODE_ENV === 'test'))
    || process.env.RELAY_DEV_MEMORY === '1'
  if (!allowMemory) return null
  if (!activeStore || activeKey !== 'memory') {
    activeStore = createMemoryRelayStore()
    activeKey = 'memory'
  }
  return activeStore
}
