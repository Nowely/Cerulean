// End-to-end encryption (AES-256-GCM with roomId AAD), capability token hashing, share binding types,
// and link codecs for Relay (`/s/:id#k=...&w=...`) and Shared S3 (`/share#s3=p1[e].<b64url>`).
// Pure TypeScript, zero Vue/Nuxt/Pinia dependencies. Keys never leave the browser in plaintext to any server.
import type { Id } from './types'
import { YANDEX, type S3Config } from './s3'
import { fromBase64Url, toBase64Url } from './sharedPage'

export type ShareRole = 'owner' | 'editor' | 'viewer'

export interface RelayShareBinding {
  kind: 'relay'
  roomId: string
  /** Custom relay origin; omitted uses the current app origin */
  origin?: string
  /** 256-bit AES-GCM room key (base64url) */
  encKey: string
  /** 192-bit write capability token (present for owner and editor, absent for viewer) */
  writeToken?: string
  /** 192-bit owner capability token (owner only — never embedded in any share link) */
  ownerToken?: string
  /** Optional local record ID namespace prefix (assigned on join) to isolate joined records from detached copies and personal tombstones */
  idPrefix?: string
  role: ShareRole
  createdAt: number
}

export interface S3ShareBinding {
  kind: 's3'
  roomId: string
  /** 256-bit AES-GCM room key (base64url) */
  encKey: string
  /** Dedicated shared S3 bucket config (never the user's personal sync bucket unless explicitly entered) */
  s3: S3Config
  /** Optional local record ID namespace prefix (assigned on join) to isolate joined records from detached copies and personal tombstones */
  idPrefix?: string
  role: ShareRole
  createdAt: number
}

export type ShareBinding = RelayShareBinding | S3ShareBinding

/**
 * Synced across the user's own devices in private `cerulean/data.json` (never in manual JSON exports).
 * `binding: null` acts as a LWW tombstone when sharing is revoked or detached.
 */
export interface ShareBindingEntry {
  binding: ShareBinding | null
  /** Identifies an owner's link that can still be revoked after emptying Trash. */
  removedTitle?: string
  updatedAt: number
}

/**
 * Default dedicated shared S3 bucket config configured via Settings or PageShareSheet.
 * Synced across the user's own devices in private `cerulean/data.json` (never in manual JSON exports).
 * `config: null` acts as a LWW tombstone when removed.
 */
export interface ShareS3DefaultEntry {
  config: S3Config | null
  updatedAt: number
}

/** Strictly local-only sync cursor and error state per shared page (never exported or synced to S3) */
export type ShareErrorKind = 'offline' | 'reach' | 'auth' | 'revoked' | 'decrypt' | 'tooLarge' | 'unconfigured' | 'unsupported' | 'newer'

export interface ShareRuntimeState {
  paused?: boolean
  etag: string | null
  lastSyncedAt: number
  lastMetaHash: string | null
  lastMetaAt: number
  lastDocHash: string | null
  /** Record IDs last known to belong to this shared room (for detecting offline purge/move-out without leaking private tombstones) */
  knownRecordIds: Id[]
  /** Record IDs removed from this shared page locally (purged or moved out) with their LWW timestamps */
  roomGone: Record<Id, number>
  error: ShareErrorKind | null
  newer: boolean
}

export const emptyShareRuntime = (): ShareRuntimeState => ({
  etag: null,
  lastSyncedAt: 0,
  lastMetaHash: null,
  lastMetaAt: 0,
  lastDocHash: null,
  knownRecordIds: [],
  roomGone: {},
  error: null,
  newer: false
})

export class ShareCryptoError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ShareCryptoError'
  }
}

const enc = new TextEncoder()
const dec = new TextDecoder()

const ROOM_ID_BYTES = 16 // 128-bit room id -> 22 base64url chars
const ENC_KEY_BYTES = 32 // 256-bit AES-GCM key
const TOKEN_BYTES = 24 // 192-bit write / owner tokens
const IV_BYTES = 12
const SALT_BYTES = 16
const PBKDF2_ITERATIONS = 600_000

const ROOM_ID_RE = /^[A-Za-z0-9_-]{16,40}$/

function randomB64(byteLength: number): string {
  const buf = new Uint8Array(byteLength)
  crypto.getRandomValues(buf)
  return toBase64Url(buf)
}

export function isValidRoomId(id: string): boolean {
  return ROOM_ID_RE.test(id)
}

/** Generates a compact unique local record ID namespace prefix (e.g. `sAb3x9Q:`) for a joined shared page */
export function generateShareIdPrefix(): string {
  return `s${randomB64(5)}:`
}

export function generateRoomSecrets(): { roomId: string, encKey: string, writeToken: string, ownerToken: string } {
  return {
    roomId: randomB64(ROOM_ID_BYTES),
    encKey: randomB64(ENC_KEY_BYTES),
    writeToken: randomB64(TOKEN_BYTES),
    ownerToken: randomB64(TOKEN_BYTES)
  }
}

export async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', enc.encode(text))
  return [...new Uint8Array(digest)].map(b => b.toString(16).padStart(2, '0')).join('')
}

async function importRoomKey(encKeyB64: string, usage: 'encrypt' | 'decrypt'): Promise<CryptoKey> {
  let raw: Uint8Array<ArrayBuffer>
  try {
    raw = fromBase64Url(encKeyB64)
  } catch {
    throw new ShareCryptoError('Повреждён ключ шифрования страницы')
  }
  if (raw.byteLength !== ENC_KEY_BYTES) {
    throw new ShareCryptoError('Неверная длина ключа шифрования')
  }
  return crypto.subtle.importKey('raw', raw, { name: 'AES-GCM', length: 256 }, false, [usage])
}

/** Encrypts UTF-8 room payload using AES-256-GCM with `roomId` bound as AAD */
export async function encryptRoomPayload(plaintext: string, encKeyB64: string, roomId: string): Promise<string> {
  const key = await importRoomKey(encKeyB64, 'encrypt')
  const iv = new Uint8Array(new ArrayBuffer(IV_BYTES))
  crypto.getRandomValues(iv)
  const additionalData = enc.encode(roomId) as Uint8Array<ArrayBuffer>
  const plain = enc.encode(plaintext) as Uint8Array<ArrayBuffer>
  const cipher = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData }, key, plain))
  const combined = new Uint8Array(IV_BYTES + cipher.byteLength)
  combined.set(iv, 0)
  combined.set(cipher, IV_BYTES)
  return toBase64Url(combined)
}

/** Decrypts an AES-256-GCM room ciphertext and verifies its roomId AAD + auth tag */
export async function decryptRoomPayload(ctB64: string, encKeyB64: string, roomId: string): Promise<string> {
  const key = await importRoomKey(encKeyB64, 'decrypt')
  let raw: Uint8Array<ArrayBuffer>
  try {
    raw = fromBase64Url(ctB64)
  } catch {
    throw new ShareCryptoError('Данные общей страницы повреждены')
  }
  if (raw.byteLength <= IV_BYTES + 16) {
    throw new ShareCryptoError('Данные общей страницы повреждены')
  }
  const iv = new Uint8Array(new ArrayBuffer(IV_BYTES))
  iv.set(raw.subarray(0, IV_BYTES))
  const cipher = new Uint8Array(new ArrayBuffer(raw.byteLength - IV_BYTES))
  cipher.set(raw.subarray(IV_BYTES))
  const additionalData = enc.encode(roomId) as Uint8Array<ArrayBuffer>
  try {
    const plain = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv, additionalData }, key, cipher))
    return dec.decode(plain)
  } catch {
    throw new ShareCryptoError('Не удалось расшифровать страницу — возможно, ссылка повреждена')
  }
}

// ---------- Relay link formatting & parsing ----------

/** Formats `/s/<roomId>#k=<encKey>` (view-only) or `/s/<roomId>#k=<encKey>&w=<writeToken>` (collaborative) */
export function formatRelayShareLink(roomId: string, encKey: string, origin: string, writeToken?: string): string {
  const base = origin.replace(/\/+$/, '')
  const hash = writeToken ? `#k=${encKey}&w=${writeToken}` : `#k=${encKey}`
  return `${base}/s/${roomId}${hash}`
}

/** Parses `#k=<encKey>[&w=<writeToken>]` from a relay share URL fragment */
export function parseRelayHash(hash: string): { encKey: string, writeToken?: string } | null {
  const clean = hash.replace(/^#/, '').trim()
  if (!clean) return null
  const params = new URLSearchParams(clean)
  const encKey = params.get('k')?.trim() ?? ''
  if (!encKey || !/^[A-Za-z0-9_-]{40,50}$/.test(encKey)) return null
  const w = params.get('w')?.trim()
  const writeToken = w && /^[A-Za-z0-9_-]{24,64}$/.test(w) ? w : undefined
  return { encKey, ...(writeToken ? { writeToken } : {}) }
}

// ---------- Shared S3 link formatting & parsing ----------

export interface S3ShareInvite {
  roomId: string
  encKey: string
  s3: S3Config
  readonly?: boolean
}

interface S3ShareWire {
  id: string
  ck: string
  b: string
  k: string
  s: string
  e?: string
  r?: string
  ro?: 1
}

export type ParsedS3ShareInput
  = | { kind: 'plain', invite: S3ShareInvite }
    | { kind: 'encrypted', token: string }

function normalizeS3(cfg: S3Config): S3Config {
  const bucket = cfg.bucket.trim()
  const keyId = cfg.keyId.trim()
  const secret = cfg.secret.trim()
  const endpoint = cfg.endpoint.trim().replace(/^https?:\/\//i, '').replace(/\/+$/, '') || YANDEX.endpoint
  const region = cfg.region.trim() || YANDEX.region
  if (!bucket || !keyId || !secret) throw new ShareCryptoError('Неполные данные S3-бакета')
  return { bucket, keyId, secret, endpoint, region }
}

function packS3Wire(invite: S3ShareInvite): Uint8Array<ArrayBuffer> {
  if (!isValidRoomId(invite.roomId)) throw new ShareCryptoError('Неверный идентификатор комнаты')
  const n = normalizeS3(invite.s3)
  const wire: S3ShareWire = {
    id: invite.roomId,
    ck: invite.encKey,
    b: n.bucket,
    k: n.keyId,
    s: n.secret
  }
  if (n.endpoint !== YANDEX.endpoint) wire.e = n.endpoint
  if (n.region !== YANDEX.region) wire.r = n.region
  if (invite.readonly) wire.ro = 1
  return enc.encode(JSON.stringify(wire)) as Uint8Array<ArrayBuffer>
}

function unpackS3Wire(bytes: Uint8Array): S3ShareInvite {
  let parsed: unknown
  try {
    parsed = JSON.parse(dec.decode(bytes))
  } catch {
    throw new ShareCryptoError('Не удалось прочитать ссылку на общую страницу')
  }
  if (!parsed || typeof parsed !== 'object') throw new ShareCryptoError('Неверный формат ссылки')
  const o = parsed as Record<string, unknown>
  if (
    typeof o.id !== 'string' || !isValidRoomId(o.id)
    || typeof o.ck !== 'string' || !/^[A-Za-z0-9_-]{40,50}$/.test(o.ck)
    || typeof o.b !== 'string' || typeof o.k !== 'string' || typeof o.s !== 'string'
  ) {
    throw new ShareCryptoError('В ссылке не хватает данных общей страницы')
  }
  const endpoint = typeof o.e === 'string' && o.e.trim() ? o.e.trim() : YANDEX.endpoint
  const region = typeof o.r === 'string' && o.r.trim() ? o.r.trim() : YANDEX.region
  return {
    roomId: o.id,
    encKey: o.ck,
    s3: normalizeS3({ bucket: o.b, keyId: o.k, secret: o.s, endpoint, region }),
    ...(o.ro === 1 ? { readonly: true } : {})
  }
}

async function derivePassKey(passphrase: string, salt: Uint8Array<ArrayBuffer>, iterations = PBKDF2_ITERATIONS): Promise<CryptoKey> {
  const base = await crypto.subtle.importKey('raw', enc.encode(passphrase), 'PBKDF2', false, ['deriveKey'])
  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', salt, iterations, hash: 'SHA-256' },
    base,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  )
}

/** Encodes a shared-S3 page invite (`p1.<b64url>` or passphrase-encrypted `p1e.<b64url>`) */
export async function encodeS3ShareInvite(
  invite: S3ShareInvite,
  passphrase?: string,
  opts: { iterations?: number } = {}
): Promise<{ token: string, encrypted: boolean }> {
  const plain = packS3Wire(invite)
  const pass = passphrase?.trim() ?? ''
  if (!pass) return { token: `p1.${toBase64Url(plain)}`, encrypted: false }
  const salt = new Uint8Array(new ArrayBuffer(SALT_BYTES))
  const iv = new Uint8Array(new ArrayBuffer(IV_BYTES))
  crypto.getRandomValues(salt)
  crypto.getRandomValues(iv)
  const key = await derivePassKey(pass, salt, opts.iterations ?? PBKDF2_ITERATIONS)
  const cipher = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, plain))
  const combined = new Uint8Array(SALT_BYTES + IV_BYTES + cipher.byteLength)
  combined.set(salt, 0)
  combined.set(iv, SALT_BYTES)
  combined.set(cipher, SALT_BYTES + IV_BYTES)
  return { token: `p1e.${toBase64Url(combined)}`, encrypted: true }
}

export function extractS3ShareToken(input: string): string | null {
  const s = input.trim()
  if (!s) return null
  const fromHash = /#s3=(p1e?\.[A-Za-z0-9_-]+)/.exec(s)
  if (fromHash?.[1]) return fromHash[1]
  if (/^p1e?\.[A-Za-z0-9_-]+$/.test(s)) return s
  return null
}

export function parseS3ShareInput(input: string): ParsedS3ShareInput | null {
  const raw = extractS3ShareToken(input)
  if (!raw) return null
  if (raw.startsWith('p1e.')) return { kind: 'encrypted', token: raw }
  if (raw.startsWith('p1.')) {
    try {
      return { kind: 'plain', invite: unpackS3Wire(fromBase64Url(raw.slice(3))) }
    } catch {
      return null
    }
  }
  return null
}

export async function decryptS3ShareToken(
  token: string,
  passphrase: string,
  opts: { iterations?: number } = {}
): Promise<S3ShareInvite> {
  const clean = extractS3ShareToken(token)
  if (!clean || !clean.startsWith('p1e.')) throw new ShareCryptoError('Ожидалась зашифрованная ссылка')
  const pass = passphrase.trim()
  if (!pass) throw new ShareCryptoError('Введите пароль для расшифровки')
  const raw = fromBase64Url(clean.slice(4))
  if (raw.byteLength <= SALT_BYTES + IV_BYTES + 16) throw new ShareCryptoError('Ссылка повреждена')
  const salt = new Uint8Array(new ArrayBuffer(SALT_BYTES))
  salt.set(raw.subarray(0, SALT_BYTES))
  const iv = new Uint8Array(new ArrayBuffer(IV_BYTES))
  iv.set(raw.subarray(SALT_BYTES, SALT_BYTES + IV_BYTES))
  const cipher = new Uint8Array(new ArrayBuffer(raw.byteLength - SALT_BYTES - IV_BYTES))
  cipher.set(raw.subarray(SALT_BYTES + IV_BYTES))
  try {
    const key = await derivePassKey(pass, salt, opts.iterations ?? PBKDF2_ITERATIONS)
    const plain = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, key, cipher))
    return unpackS3Wire(plain)
  } catch (err) {
    if (err instanceof ShareCryptoError) throw err
    throw new ShareCryptoError('Неверный пароль или повреждённая ссылка')
  }
}

export function formatS3ShareLink(token: string, origin: string): string {
  const base = origin.replace(/\/+$/, '')
  return `${base}/share#s3=${token}`
}
