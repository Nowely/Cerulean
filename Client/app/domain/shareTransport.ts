// Unified 3-method ShareTransport abstraction covering both E2E Relay (`/api/share/[id]`)
// and Shared S3 Bucket (`cerulean/shared/[id].json`), plus UI status text formatting.
// Pure TypeScript, zero Vue/Nuxt/Pinia dependencies.
import { formatMoment } from './dates'
import { getObject, putObject, S3Error, type S3Config } from './s3'
import type { RelayShareBinding, S3ShareBinding, ShareBinding, ShareErrorKind, ShareRuntimeState } from './sharedCrypto'

export type ShareTransportErrorReason = 'offline' | 'reach' | 'auth' | 'revoked' | 'conflict' | 'tooLarge' | 'unconfigured' | 'unsupported'

export class ShareTransportError extends Error {
  constructor(public reason: ShareTransportErrorReason, public status = 0, public code = '') {
    super(code || reason)
    this.name = 'ShareTransportError'
  }
}

export type PullResult
  = | { status: 304, etag: string | null }
    | { status: 200, ct: string, etag: string | null, updatedAt: number }

export interface ShareTransport {
  pull(etag?: string | null): Promise<PullResult>
  push(ct: string, opts?: { ifMatch?: string | null, ifNoneMatch?: boolean }): Promise<{ etag: string | null }>
  revoke?(): Promise<void>
}

export const SHARED_S3_PREFIX = 'cerulean/shared/'
export const SHARED_S3_CHECK_KEY = 'cerulean/shared/check.json'

function s3KeyOf(roomId: string): string {
  return `${SHARED_S3_PREFIX}${roomId}.json`
}

function relayBase(origin?: string): string {
  const raw = origin?.trim() || (typeof window !== 'undefined' ? window.location.origin : '')
  return raw.replace(/\/+$/, '')
}

async function readJsonSafe(res: Response): Promise<Record<string, unknown> | null> {
  try {
    const parsed = await res.json()
    return parsed && typeof parsed === 'object' ? parsed as Record<string, unknown> : null
  } catch {
    return null
  }
}

function mapRelayError(status: number, body: Record<string, unknown> | null): ShareTransportError {
  const code = typeof body?.code === 'string' ? body.code : ''
  if (status === 404 || code === 'room_gone') return new ShareTransportError('revoked', status, code)
  if (status === 401 || status === 403) return new ShareTransportError('auth', status, code)
  if (status === 412) return new ShareTransportError('conflict', status, code)
  if (status === 413) return new ShareTransportError('tooLarge', status, code)
  if (status === 501 && code === 'conditional_writes_required') return new ShareTransportError('unsupported', status, code)
  if (status === 503 && code === 'relay_unconfigured') return new ShareTransportError('unconfigured', status, code)
  return new ShareTransportError('reach', status, code)
}

function networkFail(): ShareTransportError {
  const off = typeof navigator !== 'undefined' && navigator.onLine === false
  return new ShareTransportError(off ? 'offline' : 'reach')
}

/** Creates a new E2E-encrypted room on the Nitro relay */
export async function createRelayRoom(args: {
  origin?: string
  roomId: string
  ct: string
  writeHash: string
  ownerHash: string
}): Promise<{ roomId: string, etag: string | null }> {
  const url = `${relayBase(args.origin)}/api/share`
  let res: Response
  try {
    res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id: args.roomId,
        ct: args.ct,
        writeHash: args.writeHash,
        ownerHash: args.ownerHash
      }),
      cache: 'no-store'
    })
  } catch {
    throw networkFail()
  }
  const body = await readJsonSafe(res)
  if (!res.ok) throw mapRelayError(res.status, body)
  const roomId = typeof body?.id === 'string' ? body.id : args.roomId
  const etag = res.headers.get('ETag') ?? (typeof body?.etag === 'string' ? body.etag : null)
  return { roomId, etag }
}

/** Pulls a relay room directly before joining (for `/s/[id]` preview) */
export async function fetchRelayRoom(roomId: string, origin?: string, etag?: string | null): Promise<PullResult> {
  const url = `${relayBase(origin)}/api/share/${encodeURIComponent(roomId)}`
  let res: Response
  try {
    res = await fetch(url, {
      method: 'GET',
      headers: etag ? { 'If-None-Match': etag } : {},
      cache: 'no-store'
    })
  } catch {
    throw networkFail()
  }
  if (res.status === 304) return { status: 304, etag: res.headers.get('ETag') ?? etag ?? null }
  const body = await readJsonSafe(res)
  if (!res.ok) throw mapRelayError(res.status, body)
  if (typeof body?.ct !== 'string') throw new ShareTransportError('reach', res.status, 'InvalidPayload')
  return {
    status: 200,
    ct: body.ct,
    etag: res.headers.get('ETag') ?? (typeof body.etag === 'string' ? body.etag : null),
    updatedAt: typeof body.updatedAt === 'number' ? body.updatedAt : Date.now()
  }
}

export type RelayStatus = 'unknown' | 'ready' | 'unconfigured'

/** Probes GET /api/share/status to detect whether server-side relay storage is configured (returns 'unknown' when offline/unreachable) */
export async function checkRelayStatus(origin?: string): Promise<RelayStatus> {
  const url = `${relayBase(origin)}/api/share/status`
  let res: Response
  try {
    res = await fetch(url, { method: 'GET', cache: 'no-store' })
  } catch {
    return 'unknown'
  }
  if (res.status === 503) {
    const body = await readJsonSafe(res)
    return body?.code === 'relay_unconfigured' ? 'unconfigured' : 'unknown'
  }
  if (!res.ok) return 'unknown'
  const body = await readJsonSafe(res)
  if (typeof body?.configured === 'boolean') return body.configured ? 'ready' : 'unconfigured'
  return 'unknown'
}

/** E2E Relay transport bound to a single room */
export function createRelayTransport(binding: RelayShareBinding, fallbackOrigin?: string): ShareTransport {
  const base = relayBase(binding.origin ?? fallbackOrigin)
  const url = `${base}/api/share/${encodeURIComponent(binding.roomId)}`
  return {
    pull(etag) {
      return fetchRelayRoom(binding.roomId, base, etag)
    },
    async push(ct, opts = {}) {
      if (!binding.writeToken) throw new ShareTransportError('auth', 403, 'ReadOnly')
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        'X-Write-Token': binding.writeToken
      }
      if (opts.ifMatch) headers['If-Match'] = opts.ifMatch
      let res: Response
      try {
        res = await fetch(url, {
          method: 'PUT',
          headers,
          body: JSON.stringify({ ct }),
          cache: 'no-store'
        })
      } catch {
        throw networkFail()
      }
      const body = await readJsonSafe(res)
      if (!res.ok) throw mapRelayError(res.status, body)
      return { etag: res.headers.get('ETag') ?? (typeof body?.etag === 'string' ? body.etag : null) }
    },
    async revoke() {
      if (!binding.ownerToken) throw new ShareTransportError('auth', 403, 'NotOwner')
      let res: Response
      try {
        res = await fetch(url, {
          method: 'DELETE',
          headers: { 'X-Owner-Token': binding.ownerToken },
          cache: 'no-store'
        })
      } catch {
        throw networkFail()
      }
      if (res.status === 204 || res.status === 200 || res.status === 404) return
      const body = await readJsonSafe(res)
      throw mapRelayError(res.status, body)
    }
  }
}

// ---------- Shared S3 Bucket transport ----------

interface S3SharedEnvelope {
  app: 'cerulean-shared'
  v: 1
  ct?: string
  revoked?: boolean
  updatedAt: number
}

function mapS3Error(e: unknown): ShareTransportError {
  if (!(e instanceof S3Error)) return new ShareTransportError('reach')
  if (e.reason === 'offline') return new ShareTransportError('offline', e.status, e.code)
  if (e.reason === 'key' || e.reason === 'access') return new ShareTransportError('auth', e.status, e.code)
  if (e.reason === 'conflict') return new ShareTransportError('conflict', e.status, e.code)
  if (e.reason === 'unsupported') return new ShareTransportError('unsupported', e.status, e.code)
  return new ShareTransportError('reach', e.status, e.code)
}

/** Verifies write+read+ETag access on a shared S3 bucket before creating a shared room */
export async function probeSharedS3(cfg: S3Config): Promise<void> {
  const probe = JSON.stringify({ app: 'cerulean-shared-check', at: Date.now() })
  try {
    await putObject(cfg, SHARED_S3_CHECK_KEY, probe)
    const back = await getObject(cfg, SHARED_S3_CHECK_KEY)
    if (back.status !== 200 || back.body !== probe) {
      throw new ShareTransportError('reach', back.status, 'ProbeLost')
    }
  } catch (e) {
    if (e instanceof ShareTransportError) throw e
    throw mapS3Error(e)
  }
  try {
    await putObject(cfg, SHARED_S3_CHECK_KEY, probe, { ifMatch: '"stale"' })
  } catch (e) {
    if (e instanceof S3Error && e.reason === 'conflict') return
    throw mapS3Error(e)
  }
  throw new ShareTransportError('unsupported', 501, 'IgnoredIfMatch')
}

/** Creates the initial encrypted object in a shared S3 bucket */
export async function createS3ShareRoom(cfg: S3Config, roomId: string, ct: string): Promise<{ etag: string | null }> {
  const envelope: S3SharedEnvelope = { app: 'cerulean-shared', v: 1, ct, updatedAt: Date.now() }
  const body = JSON.stringify(envelope)
  try {
    return await putObject(cfg, s3KeyOf(roomId), body, { ifNoneMatch: true })
  } catch (e) {
    throw mapS3Error(e)
  }
}

/** Pulls an encrypted room directly from a shared S3 bucket */
export async function fetchS3ShareRoom(cfg: S3Config, roomId: string, etag?: string | null): Promise<PullResult> {
  let got: Awaited<ReturnType<typeof getObject>>
  try {
    got = await getObject(cfg, s3KeyOf(roomId), etag)
  } catch (e) {
    throw mapS3Error(e)
  }
  if (got.status === 304) return { status: 304, etag: got.etag }
  if (got.status === 404) throw new ShareTransportError('revoked', 404, 'NoSuchKey')
  let parsed: Partial<S3SharedEnvelope> | null
  try {
    parsed = JSON.parse(got.body) as Partial<S3SharedEnvelope>
  } catch {
    throw new ShareTransportError('reach', 200, 'InvalidJson')
  }
  if (parsed?.app !== 'cerulean-shared') throw new ShareTransportError('reach', 200, 'NotSharedFile')
  if (parsed.revoked) throw new ShareTransportError('revoked', 404, 'Revoked')
  if (typeof parsed.ct !== 'string') throw new ShareTransportError('reach', 200, 'MissingCiphertext')
  return {
    status: 200,
    ct: parsed.ct,
    etag: got.etag,
    updatedAt: typeof parsed.updatedAt === 'number' ? parsed.updatedAt : Date.now()
  }
}

/** Shared S3 bucket transport using the same interface as RelayTransport */
export function createS3ShareTransport(binding: S3ShareBinding): ShareTransport {
  const key = s3KeyOf(binding.roomId)
  return {
    pull(etag) {
      return fetchS3ShareRoom(binding.s3, binding.roomId, etag)
    },
    async push(ct, opts = {}) {
      if (binding.role === 'viewer') throw new ShareTransportError('auth', 403, 'ReadOnly')
      if (!opts.ifMatch) throw new ShareTransportError('conflict', 412, 'MissingVersion')
      const envelope: S3SharedEnvelope = { app: 'cerulean-shared', v: 1, ct, updatedAt: Date.now() }
      const body = JSON.stringify(envelope)
      try {
        return await putObject(binding.s3, key, body, { ifMatch: opts.ifMatch })
      } catch (e) {
        throw mapS3Error(e)
      }
    },
    async revoke() {
      // Overwrite with a revoked tombstone so bucket policies never need S3 DELETE permission
      const envelope: S3SharedEnvelope = { app: 'cerulean-shared', v: 1, revoked: true, updatedAt: Date.now() }
      try {
        await putObject(binding.s3, key, JSON.stringify(envelope))
      } catch (e) {
        throw mapS3Error(e)
      }
    }
  }
}

export function createShareTransport(binding: ShareBinding, fallbackOrigin?: string): ShareTransport {
  return binding.kind === 'relay'
    ? createRelayTransport(binding, fallbackOrigin)
    : createS3ShareTransport(binding)
}

// ---------- Russian status lines for UI ----------

const SHARE_ERRORS: Record<ShareErrorKind | ShareTransportErrorReason, string> = {
  offline: 'Ждёт сети',
  reach: 'Нет связи с сервером',
  auth: 'Нет прав на изменение',
  revoked: 'Владелец закрыл доступ',
  decrypt: 'Не удалось расшифровать страницу',
  tooLarge: 'Страница слишком большая для синхронизации',
  unconfigured: 'Сервер обмена не настроен',
  newer: 'Только чтение: нужна новая версия приложения',
  conflict: 'Страница изменилась одновременно — попробуйте ещё раз',
  unsupported: 'Сервер хранения не поддерживает этот режим записи'
}

export function shareErrorText(reason: ShareErrorKind | ShareTransportErrorReason): string {
  return SHARE_ERRORS[reason] ?? SHARE_ERRORS.reach
}

export function shareStateText(
  binding: ShareBinding,
  state: ShareRuntimeState | undefined,
  now: number,
  offline: boolean,
  syncing = false
): { text: string, warn: boolean } {
  if (state?.error === 'revoked') return { text: SHARE_ERRORS.revoked, warn: true }
  if (state?.paused) return { text: 'Обмен на этом устройстве приостановлен', warn: false }
  if (state?.newer || state?.error === 'newer') return { text: SHARE_ERRORS.newer, warn: true }
  if (state?.error && state.error !== 'offline') return { text: SHARE_ERRORS[state.error], warn: true }
  if (offline) return { text: 'Ждёт сети · изменения сохранены локально', warn: false }
  if (syncing) return { text: 'Синхронизация…', warn: false }
  const mode = binding.role === 'viewer' ? 'Только просмотр' : binding.kind === 's3' ? 'Общий S3' : 'Общая страница'
  const at = state?.lastSyncedAt ?? 0
  if (!at) return { text: mode, warn: false }
  const mins = Math.floor((now - at) / 60_000)
  const ago = mins < 1 ? 'только что' : mins < 60 ? `${mins} мин назад` : formatMoment(at, now)
  return { text: `${mode} · ${ago}`, warn: false }
}
