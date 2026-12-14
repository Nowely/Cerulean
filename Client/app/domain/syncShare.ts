// S3 sync context sharing: compact base64url encoding (v1.) and optional Web Crypto AES-256-GCM
// encryption with PBKDF2-SHA256 (v1e.) for transferring bucket credentials via QR magic link or text token.
// Keys never leave memory or go into the bucket, logs, or snapshots.
import { YANDEX, type S3Config } from './s3'

export const SYNC_TOKEN_PREFIX = 'cerulean-sync:'
export const SYNC_HASH_PREFIX = '#sync='

/** High-cost PBKDF2 work factor (OWASP 2023+ recommendation for SHA-256) */
const PBKDF2_ITERATIONS = 600_000
const SALT_BYTES = 16
const IV_BYTES = 12

interface WirePayload {
  /** bucket */
  b: string
  /** keyId */
  k: string
  /** secret */
  s: string
  /** custom endpoint (omitted when equal to YANDEX.endpoint) */
  e?: string
  /** custom region (omitted when equal to YANDEX.region) */
  r?: string
}

export type ParsedSyncInput
  = | { kind: 'plain', config: S3Config }
    | { kind: 'encrypted', token: string }

export class SyncShareError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'SyncShareError'
  }
}

const enc = new TextEncoder()
const dec = new TextDecoder()

function toBase64Url(bytes: Uint8Array): string {
  let bin = ''
  for (const b of bytes) bin += String.fromCharCode(b)
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

function fromBase64Url(str: string): Uint8Array {
  if (!/^[A-Za-z0-9_-]+$/.test(str)) throw new SyncShareError('Неверный формат строки подключения')
  const pad = str.length % 4 === 0 ? '' : '='.repeat(4 - (str.length % 4))
  const bin = atob(str.replace(/-/g, '+').replace(/_/g, '/') + pad)
  const out = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
  return out
}

function normalizeConfig(cfg: S3Config): S3Config {
  const bucket = cfg.bucket.trim()
  const keyId = cfg.keyId.trim()
  const secret = cfg.secret.trim()
  const endpoint = cfg.endpoint.trim().replace(/^https?:\/\//i, '').replace(/\/+$/, '') || YANDEX.endpoint
  const region = cfg.region.trim() || YANDEX.region
  if (!bucket || !keyId || !secret) throw new SyncShareError('Неполные данные подключения')
  return { bucket, keyId, secret, endpoint, region }
}

function packPayload(cfg: S3Config): Uint8Array {
  const n = normalizeConfig(cfg)
  const wire: WirePayload = { b: n.bucket, k: n.keyId, s: n.secret }
  if (n.endpoint !== YANDEX.endpoint) wire.e = n.endpoint
  if (n.region !== YANDEX.region) wire.r = n.region
  return enc.encode(JSON.stringify(wire))
}

function unpackPayload(bytes: Uint8Array): S3Config {
  let parsed: unknown
  try {
    parsed = JSON.parse(dec.decode(bytes))
  } catch {
    throw new SyncShareError('Не удалось прочитать строку подключения')
  }
  if (!parsed || typeof parsed !== 'object') throw new SyncShareError('Неверный формат строки подключения')
  const obj = parsed as Record<string, unknown>
  if (typeof obj.b !== 'string' || typeof obj.k !== 'string' || typeof obj.s !== 'string') {
    throw new SyncShareError('В строке подключения не хватает данных бакета или ключа')
  }
  const endpoint = typeof obj.e === 'string' && obj.e.trim() ? obj.e.trim() : YANDEX.endpoint
  const region = typeof obj.r === 'string' && obj.r.trim() ? obj.r.trim() : YANDEX.region
  return normalizeConfig({ bucket: obj.b, keyId: obj.k, secret: obj.s, endpoint, region })
}

async function deriveAesKey(passphrase: string, salt: Uint8Array<ArrayBuffer>, iterations = PBKDF2_ITERATIONS): Promise<CryptoKey> {
  const base = await crypto.subtle.importKey('raw', enc.encode(passphrase), 'PBKDF2', false, ['deriveKey'])
  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', salt, iterations, hash: 'SHA-256' },
    base,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  )
}

/**
 * Encodes an S3Config into a bare token (`v1.<b64url>` or `v1e.<b64url>` when a passphrase is provided).
 * Pass `iterations` only from unit tests to keep the test suite fast while production always uses 600,000.
 */
export async function encodeSyncPayload(
  cfg: S3Config,
  passphrase?: string,
  opts: { iterations?: number } = {}
): Promise<{ token: string, encrypted: boolean }> {
  const plain = packPayload(cfg)
  const pass = passphrase?.trim() ?? ''
  if (!pass) {
    return { token: `v1.${toBase64Url(plain)}`, encrypted: false }
  }
  const salt = new Uint8Array(new ArrayBuffer(SALT_BYTES))
  const iv = new Uint8Array(new ArrayBuffer(IV_BYTES))
  crypto.getRandomValues(salt)
  crypto.getRandomValues(iv)
  const key = await deriveAesKey(pass, salt, opts.iterations ?? PBKDF2_ITERATIONS)
  const cipher = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, plain as Uint8Array<ArrayBuffer>))
  const combined = new Uint8Array(SALT_BYTES + IV_BYTES + cipher.length)
  combined.set(salt, 0)
  combined.set(iv, SALT_BYTES)
  combined.set(cipher, SALT_BYTES + IV_BYTES)
  return { token: `v1e.${toBase64Url(combined)}`, encrypted: true }
}

/** Decrypts a `v1e.<b64url>` token using the shared passphrase. */
export async function decryptSyncToken(
  token: string,
  passphrase: string,
  opts: { iterations?: number } = {}
): Promise<S3Config> {
  const clean = extractRawToken(token)
  if (!clean || !clean.startsWith('v1e.')) throw new SyncShareError('Ожидалась зашифрованная строка подключения')
  const pass = passphrase.trim()
  if (!pass) throw new SyncShareError('Введите пароль для расшифровки')
  const raw = fromBase64Url(clean.slice(4))
  if (raw.length <= SALT_BYTES + IV_BYTES + 16) throw new SyncShareError('Строка подключения повреждена')
  const salt = new Uint8Array(new ArrayBuffer(SALT_BYTES))
  salt.set(raw.subarray(0, SALT_BYTES))
  const iv = new Uint8Array(new ArrayBuffer(IV_BYTES))
  iv.set(raw.subarray(SALT_BYTES, SALT_BYTES + IV_BYTES))
  const cipher = new Uint8Array(new ArrayBuffer(raw.length - SALT_BYTES - IV_BYTES))
  cipher.set(raw.subarray(SALT_BYTES + IV_BYTES))
  try {
    const key = await deriveAesKey(pass, salt, opts.iterations ?? PBKDF2_ITERATIONS)
    const plain = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, key, cipher))
    return unpackPayload(plain)
  } catch (err) {
    if (err instanceof SyncShareError) throw err
    throw new SyncShareError('Неверный пароль или повреждённая строка подключения')
  }
}

/** Extracts the bare `v1.<b64url>` or `v1e.<b64url>` token from a full URL, prefixed string, or raw token */
export function extractRawToken(input: string): string | null {
  const s = input.trim()
  if (!s) return null
  const fromHash = /#sync=(v1e?\.[A-Za-z0-9_-]+)/.exec(s)
  if (fromHash?.[1]) return fromHash[1]
  const fromPrefixed = /cerulean-sync:(v1e?\.[A-Za-z0-9_-]+)/.exec(s)
  if (fromPrefixed?.[1]) return fromPrefixed[1]
  if (/^v1e?\.[A-Za-z0-9_-]+$/.test(s)) return s
  return null
}

/** Parses any pasted or scanned sync link/token. Returns null if the input is not a Cerulean sync token. */
export function parseSyncInput(input: string): ParsedSyncInput | null {
  const raw = extractRawToken(input)
  if (!raw) return null
  if (raw.startsWith('v1e.')) return { kind: 'encrypted', token: raw }
  if (raw.startsWith('v1.')) {
    try {
      const config = unpackPayload(fromBase64Url(raw.slice(3)))
      return { kind: 'plain', config }
    } catch {
      return null
    }
  }
  return null
}

export function formatSyncString(token: string): string {
  return `${SYNC_TOKEN_PREFIX}${token}`
}

export function formatSyncLink(token: string, origin: string): string {
  const base = origin.replace(/\/+$/, '')
  return `${base}/settings${SYNC_HASH_PREFIX}${token}`
}

/** True when endpoint or region differs from standard Yandex Object Storage defaults */
export function isCustomS3Endpoint(cfg: Pick<S3Config, 'endpoint' | 'region'>): boolean {
  return cfg.endpoint !== YANDEX.endpoint || cfg.region !== YANDEX.region
}

const CODE_ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789' // 31 unambiguous chars (no 0/1/i/l/o)
const CODE_LIMIT = Math.floor(256 / CODE_ALPHABET.length) * CODE_ALPHABET.length

/** Generates a readable ~59-bit passphrase (`xxxx-xxxx-xxxx`) using unbiased CSPRNG sampling */
export function generateSharePassphrase(): string {
  const buf = new Uint8Array(24)
  let raw = ''
  while (raw.length < 12) {
    crypto.getRandomValues(buf)
    for (let i = 0; i < buf.length && raw.length < 12; i++) {
      const b = buf[i]!
      if (b < CODE_LIMIT) raw += CODE_ALPHABET[b % CODE_ALPHABET.length]!
    }
  }
  return `${raw.slice(0, 4)}-${raw.slice(4, 8)}-${raw.slice(8, 12)}`
}
