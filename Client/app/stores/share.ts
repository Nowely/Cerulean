// Collaborative shared-page sync store: drives live E2E Relay and Shared S3 Bucket sync on one
// unified ShareTransport interface. IndexedDB stays the source of truth via useDataStore; edits work
// completely offline and converge per-record via LWW + tombstones. One tab per browser leads via Web Locks.
import { defineStore } from 'pinia'
import { computed, ref, watch } from 'vue'
import { useDataStore } from './data'
import type { Id, Page, Rec } from '~/domain/types'
import { stampOf } from '~/domain/bucket'
import { YANDEX, type S3Config } from '~/domain/s3'
import {
  decryptRoomPayload, emptyShareRuntime, encryptRoomPayload, formatRelayShareLink, generateRoomSecrets,
  generateShareIdPrefix, sha256Hex, type RelayShareBinding, type S3ShareBinding, type S3ShareInvite,
  type ShareBinding, type ShareRuntimeState
} from '~/domain/sharedCrypto'
import {
  canonicalDocHash, encodeSnapshotToken, extractSharedPageMeta, formatSnapshotLink, mergeSharedDocs, metaFingerprint,
  packSharedPage, parseSharedPageText, toLocalRecId, toRoomRecId, type SharedPageDoc
} from '~/domain/sharedPage'
import {
  checkRelayStatus, createRelayRoom, createS3ShareRoom, createShareTransport, probeSharedS3, ShareTransportError,
  shareStateText, type RelayStatus, type ShareTransport
} from '~/domain/shareTransport'

/** Debounce after a local change so rapid edits batch into one encrypted PUT */
const AFTER_CHANGE_MS = 1200
/** Fast poll while the user is actively viewing an open shared page (cheap 304 via If-None-Match) */
const ACTIVE_POLL_MS = 5_000
/** Background poll for other non-open shared pages while the tab is visible */
const BG_POLL_MS = 45_000
const STOP_AFTER = 3
const MAX_CONFLICT_RETRIES = 3

function docHashOf(doc: SharedPageDoc): string {
  return canonicalDocHash(doc)
}

function bindingSig(b: ShareBinding): string {
  return `${b.kind}:${b.roomId}:${b.role}:${b.idPrefix ?? ''}`
}

export const useShareStore = defineStore('share', () => {
  const data = useDataStore()
  const online = ref(typeof navigator === 'undefined' || navigator.onLine !== false)
  const activePageId = ref<Id | null>(null)
  const syncingIds = ref<Record<Id, boolean>>({})
  const relayStatus = ref<RelayStatus>('unknown')
  let relayStatusProbe: Promise<RelayStatus> | null = null
  let relayStatusSeq = 0

  const defaultS3 = computed(() => data.defaultShareS3)

  function normalizeS3(s3: S3Config): S3Config {
    return {
      endpoint: s3.endpoint.trim().replace(/^https?:\/\//i, '').replace(/\/+$/, '') || YANDEX.endpoint,
      region: s3.region.trim() || YANDEX.region,
      bucket: s3.bucket.trim(),
      keyId: s3.keyId.trim(),
      secret: s3.secret.trim()
    }
  }

  async function probeRelayStatus(force = false, origin?: string): Promise<RelayStatus> {
    if (!force && relayStatus.value !== 'unknown') return relayStatus.value
    if (relayStatusProbe && !force) return relayStatusProbe
    const seq = ++relayStatusSeq
    const job = checkRelayStatus(origin).then((status) => {
      if (seq !== relayStatusSeq) return relayStatus.value
      if (status !== 'unknown' || force) relayStatus.value = status
      return relayStatus.value
    }).finally(() => {
      if (relayStatusProbe === job) relayStatusProbe = null
    })
    relayStatusProbe = job
    return job
  }

  /** Probes a dedicated shared S3 bucket and saves it as the user's default (synced via personal S3) */
  async function saveDefaultS3(s3: S3Config): Promise<S3Config> {
    const clean = normalizeS3(s3)
    await probeSharedS3(clean)
    data.setShareS3Default(clean)
    return clean
  }

  /** Removes the saved default shared S3 bucket and returns a safe undo callback */
  function clearDefaultS3(): () => void {
    const prev = data.defaultShareS3 ? { ...data.defaultShareS3 } : null
    if (!prev) return () => {}
    data.setShareS3Default(null)
    return () => {
      if (data.defaultShareS3) return
      data.setShareS3Default(prev)
    }
  }

  /** Only live, unpaused pages participate in scheduled sync. */
  const sharedSignatures = computed<Map<Id, string>>(() => {
    const map = new Map<Id, string>()
    for (const [pageId, entry] of Object.entries(data.shares)) {
      const b = entry.binding
      if (!b || data.shareStateOf(pageId)?.paused) continue
      const page = data.pages[pageId]
      if (!page || page.kind !== 'page' || page.deletedAt) continue
      map.set(pageId, bindingSig(b))
    }
    return map
  })

  const sharedPageIds = computed(() => [...sharedSignatures.value.keys()])

  function bindingOf(pageId: Id): ShareBinding | null {
    return data.shareOf(pageId)
  }

  function stateOf(pageId: Id): ShareRuntimeState | undefined {
    return data.shareStateOf(pageId)
  }

  function isShared(pageId: Id): boolean {
    return Boolean(data.shareOf(pageId))
  }

  const isReadonly = data.isReadonlyPage

  function isSyncing(pageId: Id): boolean {
    return Boolean(syncingIds.value[pageId])
  }

  function setSyncing(pageId: Id, on: boolean) {
    if (on) {
      syncingIds.value = { ...syncingIds.value, [pageId]: true }
    } else if (pageId in syncingIds.value) {
      const next = { ...syncingIds.value }
      delete next[pageId]
      syncingIds.value = next
    }
  }

  function statusOf(pageId: Id, now: number): { text: string, warn: boolean } | null {
    const b = data.shareOf(pageId)
    if (!b) return null
    return shareStateText(b, data.shareStateOf(pageId), now, !online.value, isSyncing(pageId))
  }

  // ---------- packing local state ----------

  function sharedName(id: Id, label?: string) {
    const record = data.storedRecords[id]
    const page = data.pages[id]
    if (record?.deletedAt || (!record && id in data.gone.records)) return 'Удалённая запись'
    if (page?.deletedAt || (!page && id in data.gone.pages)) return 'Удалённая страница'
    return data.nameOf(id, label)
  }

  function packLocal(pageId: Id, state: ShareRuntimeState, idPrefix?: string, remote?: SharedPageDoc): {
    page: Page
    pageRecMap: Map<Id, Rec>
    pageRoomMap: Map<Id, Rec>
    doc: SharedPageDoc
    metaHash: string
    docHash: string
    roomGone: Record<Id, number>
  } | null {
    const page = data.pages[pageId]
    if (!page || page.kind !== 'page' || page.deletedAt) return null
    const allStored = data.storedRecords
    const pageRecords: Rec[] = []
    const pageRecMap = new Map<Id, Rec>()
    const pageRoomMap = new Map<Id, Rec>()
    // A cold device has no cursor yet. The remote version proves which deleted rows were already shared.
    const published = new Set(state.knownRecordIds)
    for (const r of remote?.records ?? []) published.add(r.id)
    for (const r of Object.values(allStored)) {
      if (r.pageId !== pageId) continue
      const roomId = toRoomRecId(r.id, idPrefix)
      if (r.deletedAt && !published.has(roomId)) continue
      pageRecords.push(r)
      pageRecMap.set(r.id, r)
      pageRoomMap.set(roomId, r)
    }

    const roomGone: Record<Id, number> = { ...state.roomGone }
    for (const roomId of state.knownRecordIds) {
      if (pageRoomMap.has(roomId)) continue
      const localId = toLocalRecId(roomId, idPrefix)
      const purgedAt = data.gone.records[localId]
      if (purgedAt !== undefined) {
        roomGone[roomId] = Math.max(roomGone[roomId] ?? 0, purgedAt)
      } else {
        const moved = allStored[localId]
        if (moved && moved.pageId !== pageId) {
          // Stamp strictly below stampOf(moved) so it beats older room edits while losing to
          // the moved record itself in personal multi-device S3 sync.
          roomGone[roomId] = Math.max(roomGone[roomId] ?? 0, Math.max(0, stampOf(moved) - 1))
        }
      }
    }

    const allowedIds = new Set<Id>(pageRecords.map(r => r.id))
    const currentMeta = extractSharedPageMeta(page, allowedIds, sharedName, idPrefix)
    const metaHash = metaFingerprint(currentMeta)
    let metaAt: number
    if (state.lastMetaHash !== null && state.lastMetaHash === metaHash) {
      metaAt = state.lastMetaAt
    } else if (state.lastMetaHash === null && state.lastMetaAt === 0 && !state.etag) {
      // Cold bootstrap (e.g. second device picking up a share binding via personal S3):
      // let the remote room's authoritative metaAt win rather than a local personal-layout page.updatedAt.
      metaAt = 0
    } else if (state.lastMetaHash === null && state.lastMetaAt > 0) {
      metaAt = Math.max(page.updatedAt ?? 0, state.lastMetaAt)
    } else {
      metaAt = Math.max(page.updatedAt ?? 0, state.lastMetaAt + 1)
    }

    const doc = packSharedPage(page, pageRecords, {
      metaAt,
      gone: roomGone,
      nameOf: sharedName,
      includeDeleted: true,
      idPrefix
    })
    return {
      page,
      pageRecMap,
      pageRoomMap,
      doc,
      metaHash,
      docHash: docHashOf(doc),
      roomGone
    }
  }

  // ---------- per-page serialized sync round-trip ----------

  const sessions = new Map<Id, number>()
  const inFlight = new Map<Id, Promise<void>>()
  const rerun = new Map<Id, boolean>()
  const reachFails = new Map<Id, number>()
  const tooLargeHash = new Map<Id, string>()
  const transports = new Map<string, ShareTransport>()
  const pageTransportKey = new Map<Id, string>()

  function bumpSession(pageId: Id): number {
    const next = (sessions.get(pageId) ?? 0) + 1
    sessions.set(pageId, next)
    return next
  }

  function bindingKey(b: ShareBinding): string {
    return b.kind === 'relay'
      ? `relay:${b.roomId}:${b.origin ?? ''}:${b.writeToken ?? ''}:${b.ownerToken ?? ''}:${b.role}`
      : `s3:${b.roomId}:${b.s3.endpoint}:${b.s3.region}:${b.s3.bucket}:${b.s3.keyId}:${b.s3.secret}:${b.role}`
  }

  function evictTransport(pageId: Id) {
    const prevKey = pageTransportKey.get(pageId)
    if (!prevKey) return
    pageTransportKey.delete(pageId)
    let stillUsed = false
    for (const k of pageTransportKey.values()) {
      if (k === prevKey) {
        stillUsed = true
        break
      }
    }
    if (!stillUsed) transports.delete(prevKey)
  }

  function transportFor(pageId: Id, binding: ShareBinding): ShareTransport {
    const key = bindingKey(binding)
    const prevKey = pageTransportKey.get(pageId)
    if (prevKey && prevKey !== key) evictTransport(pageId)
    pageTransportKey.set(pageId, key)
    let t = transports.get(key)
    if (!t) {
      t = createShareTransport(binding)
      transports.set(key, t)
    }
    return t
  }

  async function runOnce(pageId: Id, binding: ShareBinding, mine: number, forceFullGet = false, manual = false): Promise<'ok' | 'conflict'> {
    const state = data.shareStateOf(pageId) ?? emptyShareRuntime()
    const idPrefix = binding.idPrefix

    const transport = transportFor(pageId, binding)
    const canWrite = binding.role !== 'viewer' && (binding.kind !== 'relay' || Boolean(binding.writeToken))
    const pullEtag = forceFullGet ? null : state.etag
    const got = await transport.pull(pullEtag)
    if (sessions.get(pageId) !== mine || data.shareOf(pageId)?.roomId !== binding.roomId) return 'ok'

    if (got.status === 304) {
      const latestPacked = packLocal(pageId, state, idPrefix)
      if (!latestPacked) return 'ok'
      const unchanged = state.lastDocHash !== null && latestPacked.docHash === state.lastDocHash
      if (!canWrite || unchanged || state.newer) {
        data.patchShareState(pageId, { lastSyncedAt: Date.now(), error: state.newer ? 'newer' : null })
        return 'ok'
      }
      if (!manual && tooLargeHash.get(pageId) === latestPacked.docHash) {
        data.patchShareState(pageId, { lastSyncedAt: Date.now() })
        return 'ok'
      }
      // Local edits exist on top of the same remote ETag: encrypt and push with If-Match
      const ct = await encryptRoomPayload(JSON.stringify(latestPacked.doc), binding.encKey, binding.roomId)
      if (sessions.get(pageId) !== mine) return 'ok'
      try {
        const put = await transport.push(ct, { ifMatch: got.etag ?? state.etag })
        if (sessions.get(pageId) !== mine) return 'ok'
        tooLargeHash.delete(pageId)
        data.patchShareState(pageId, {
          etag: put.etag ?? got.etag ?? state.etag,
          lastSyncedAt: Date.now(),
          lastMetaHash: latestPacked.metaHash,
          lastMetaAt: latestPacked.doc.metaAt,
          lastDocHash: latestPacked.docHash,
          knownRecordIds: latestPacked.doc.records.map(r => r.id),
          roomGone: latestPacked.doc.gone,
          error: null,
          newer: false
        })
        return 'ok'
      } catch (err) {
        if (err instanceof ShareTransportError && err.reason === 'conflict') return 'conflict'
        if (err instanceof ShareTransportError && err.reason === 'tooLarge') tooLargeHash.set(pageId, latestPacked.docHash)
        throw err
      }
    }

    // 200 OK: decrypt and parse remote room, then merge LWW
    let parsed: { doc: SharedPageDoc, newer: boolean }
    try {
      const plaintext = await decryptRoomPayload(got.ct, binding.encKey, binding.roomId)
      parsed = parseSharedPageText(plaintext)
    } catch {
      if (sessions.get(pageId) !== mine || data.shareOf(pageId)?.roomId !== binding.roomId) return 'ok'
      data.patchShareState(pageId, { error: 'decrypt' })
      return 'ok'
    }
    if (sessions.get(pageId) !== mine || data.shareOf(pageId)?.roomId !== binding.roomId) return 'ok'

    // Re-read latest local state right before merge so edits made during the network call are never lost
    const latestState = data.shareStateOf(pageId) ?? state
    const latestPacked = packLocal(pageId, latestState, idPrefix, parsed.doc)
    if (!latestPacked) return 'ok'

    // Include any purged local IDs that appear in remote records (handles purges before knownRecordIds warmed up)
    const mergedLocalGone = { ...latestPacked.roomGone }
    for (const r of parsed.doc.records) {
      const localId = toLocalRecId(r.id, idPrefix)
      const purgedAt = data.gone.records[localId]
      if (purgedAt !== undefined && !latestPacked.pageRoomMap.has(r.id)) {
        mergedLocalGone[r.id] = Math.max(mergedLocalGone[r.id] ?? 0, purgedAt)
      }
    }
    const localDoc: SharedPageDoc = { ...latestPacked.doc, gone: mergedLocalGone }

    // Build foreign-record lookup strictly for local IDs matching remote records (O(R_remote), not O(N_all))
    const foreignRecords = new Map<Id, Rec>()
    for (const r of parsed.doc.records) {
      const localRec = data.storedRecords[toLocalRecId(r.id, idPrefix)]
      if (localRec && localRec.pageId !== pageId) foreignRecords.set(r.id, localRec)
    }

    const merged = mergeSharedDocs(localDoc, parsed.doc, latestPacked.page, latestPacked.pageRecMap, foreignRecords, idPrefix, !canWrite)
    const mergedMetaHash = metaFingerprint(merged.mergedDoc.page)
    const ignored = new Set(merged.ignoredForeignIds)
    const knownRecordIds = merged.mergedDoc.records.map(r => r.id).filter(id => !ignored.has(id))
    const expectedLocalDoc: SharedPageDoc = ignored.size
      ? { ...merged.mergedDoc, records: merged.mergedDoc.records.filter(r => !ignored.has(r.id)) }
      : merged.mergedDoc
    const settledDocHash = docHashOf(expectedLocalDoc)

    const shouldPush = merged.ahead && canWrite && !parsed.newer
    const skipTooLargePush = shouldPush && !manual && tooLargeHash.get(pageId) === settledDocHash
    const applied = await data.applySharedMerge(pageId, merged, state.etag, {
      etag: got.etag,
      lastSyncedAt: Date.now(),
      lastMetaHash: mergedMetaHash,
      lastMetaAt: merged.mergedDoc.metaAt,
      lastDocHash: shouldPush ? latestState.lastDocHash : settledDocHash,
      knownRecordIds,
      roomGone: merged.mergedDoc.gone,
      error: parsed.newer ? 'newer' : skipTooLargePush ? 'tooLarge' : null,
      newer: parsed.newer
    })
    if (!applied || sessions.get(pageId) !== mine) return 'ok'

    if (shouldPush && !skipTooLargePush) {
      const ct = await encryptRoomPayload(JSON.stringify(merged.mergedDoc), binding.encKey, binding.roomId)
      if (sessions.get(pageId) !== mine) return 'ok'
      try {
        const put = await transport.push(ct, { ifMatch: got.etag })
        if (sessions.get(pageId) !== mine) return 'ok'
        tooLargeHash.delete(pageId)
        data.patchShareState(pageId, {
          etag: put.etag ?? got.etag,
          lastSyncedAt: Date.now(),
          lastMetaHash: mergedMetaHash,
          lastMetaAt: merged.mergedDoc.metaAt,
          lastDocHash: settledDocHash,
          knownRecordIds,
          roomGone: merged.mergedDoc.gone,
          error: null,
          newer: false
        })
      } catch (err) {
        if (err instanceof ShareTransportError && err.reason === 'conflict') return 'conflict'
        if (err instanceof ShareTransportError && err.reason === 'tooLarge') tooLargeHash.set(pageId, settledDocHash)
        throw err
      }
    }
    return 'ok'
  }

  function handleSyncError(pageId: Id, err: unknown) {
    if (err instanceof ShareTransportError) {
      if (err.reason === 'offline') {
        online.value = false
        return
      }
      if (err.reason === 'revoked' || err.reason === 'auth' || err.reason === 'tooLarge' || err.reason === 'unconfigured' || err.reason === 'unsupported') {
        reachFails.delete(pageId)
        data.patchShareState(pageId, { error: err.reason })
        return
      }
    }
    const curErr = data.shareStateOf(pageId)?.error
    if (curErr === 'tooLarge' || curErr === 'auth') return
    const n = (reachFails.get(pageId) ?? 0) + 1
    reachFails.set(pageId, n)
    if (n >= STOP_AFTER) {
      data.patchShareState(pageId, { error: 'reach' })
    }
  }

  /** Serialized sync round-trip for one shared page; concurrent calls coalesce cleanly (preserving manual retries) */
  function syncPage(pageId: Id, opts: { manual?: boolean } = {}): Promise<void> {
    const existing = inFlight.get(pageId)
    if (existing) {
      rerun.set(pageId, Boolean(rerun.get(pageId)) || Boolean(opts.manual))
      return existing
    }
    const run = async () => {
      let conflicts = 0
      let forceFull = false
      let isManual = Boolean(opts.manual)
      do {
        isManual = isManual || Boolean(rerun.get(pageId))
        rerun.delete(pageId)
        if (isManual) {
          tooLargeHash.delete(pageId)
          reachFails.delete(pageId)
        }
        const binding = data.shareOf(pageId)
        const page = data.pages[pageId]
        if (!binding || !page || page.deletedAt || !online.value) return
        const st = data.shareStateOf(pageId)
        if (st?.paused) return
        if (!isManual && (st?.error === 'revoked' || st?.error === 'decrypt' || st?.error === 'unconfigured' || st?.error === 'unsupported' || st?.error === 'auth')) return

        const mine = sessions.get(pageId) ?? 0
        sessions.set(pageId, mine)
        setSyncing(pageId, true)
        try {
          const outcome = await runOnce(pageId, binding, mine, forceFull, isManual)
          if (outcome === 'conflict') {
            if (conflicts < MAX_CONFLICT_RETRIES) {
              conflicts++
              forceFull = true
              rerun.set(pageId, Boolean(rerun.get(pageId)) || isManual)
            } else {
              handleSyncError(pageId, new ShareTransportError('reach', 412, 'MaxConflicts'))
            }
          } else {
            conflicts = 0
            forceFull = false
            reachFails.delete(pageId)
          }
        } catch (err) {
          if (sessions.get(pageId) === mine && data.shareOf(pageId)?.roomId === binding.roomId) {
            handleSyncError(pageId, err)
          }
        } finally {
          setSyncing(pageId, false)
        }
        isManual = false
      } while (rerun.has(pageId))
    }
    const promise = run().finally(() => {
      inFlight.delete(pageId)
    })
    inFlight.set(pageId, promise)
    return promise
  }

  async function syncAll(opts: { manual?: boolean } = {}) {
    await Promise.all(sharedPageIds.value.map(id => syncPage(id, opts)))
  }

  // ---------- creating, joining, revoking & snapshot sharing ----------

  function originNow(explicit?: string): string {
    if (explicit?.trim()) return explicit.trim().replace(/\/+$/, '')
    return typeof window !== 'undefined' ? window.location.origin : ''
  }

  async function attachOwner(page: Page, binding: ShareBinding, doc: SharedPageDoc, etag: string | null) {
    try {
      if (data.pages[page.id] !== page || page.deletedAt) throw new Error('Страница недоступна')
      await data.setPageShare(page.id, binding, {
        etag,
        lastSyncedAt: Date.now(),
        lastMetaHash: metaFingerprint(doc.page),
        lastMetaAt: doc.metaAt,
        lastDocHash: docHashOf(doc),
        knownRecordIds: doc.records.map(r => r.id),
        roomGone: doc.gone
      })
    } catch (error) {
      // The room was never advertised. Best effort cleanup must not touch the winning tab's room.
      await createShareTransport(binding).revoke?.().catch(() => {})
      throw error
    }
  }

  /** Creates a new E2E-encrypted room on the relay and attaches it to `pageId` */
  async function createRelayShare(
    pageId: Id,
    opts: { origin?: string } = {}
  ): Promise<{ binding: RelayShareBinding, editLink: string, viewLink: string }> {
    const page = data.pages[pageId]
    if (!page || page.kind !== 'page' || page.deletedAt || data.storageError) throw new Error('Страница недоступна')
    const baseState = emptyShareRuntime()
    const packed = packLocal(pageId, { ...baseState, lastMetaAt: Math.max(page.updatedAt ?? 0, data.clockNow(), Date.now()) })
    if (!packed) throw new Error('Страница недоступна')

    const secrets = generateRoomSecrets()
    const [ct, writeHash, ownerHash] = await Promise.all([
      encryptRoomPayload(JSON.stringify(packed.doc), secrets.encKey, secrets.roomId),
      sha256Hex(secrets.writeToken),
      sha256Hex(secrets.ownerToken)
    ])
    const origin = originNow(opts.origin)
    let created: { roomId: string, etag: string | null }
    try {
      created = await createRelayRoom({
        origin: opts.origin,
        roomId: secrets.roomId,
        ct,
        writeHash,
        ownerHash
      })
      relayStatusSeq++
      relayStatus.value = 'ready'
    } catch (err) {
      if (err instanceof ShareTransportError && err.reason === 'unconfigured') {
        relayStatusSeq++
        relayStatus.value = 'unconfigured'
      }
      throw err
    }
    const binding: RelayShareBinding = {
      kind: 'relay',
      roomId: created.roomId,
      ...(opts.origin ? { origin: opts.origin } : {}),
      encKey: secrets.encKey,
      writeToken: secrets.writeToken,
      ownerToken: secrets.ownerToken,
      role: 'owner',
      createdAt: Date.now()
    }
    await attachOwner(page, binding, packed.doc, created.etag)
    return {
      binding,
      editLink: formatRelayShareLink(binding.roomId, binding.encKey, origin, binding.writeToken),
      viewLink: formatRelayShareLink(binding.roomId, binding.encKey, origin)
    }
  }

  /** Probes a shared S3 bucket, uploads the encrypted page object, attaches the S3 binding, and optionally saves the bucket as default */
  async function createS3Share(pageId: Id, s3: S3Config, opts: { remember?: boolean } = {}): Promise<{ binding: S3ShareBinding }> {
    const page = data.pages[pageId]
    if (!page || page.kind !== 'page' || page.deletedAt || data.storageError) throw new Error('Страница недоступна')
    const cleanS3 = normalizeS3(s3)
    await probeSharedS3(cleanS3)

    const baseState = emptyShareRuntime()
    const packed = packLocal(pageId, { ...baseState, lastMetaAt: Math.max(page.updatedAt ?? 0, data.clockNow(), Date.now()) })
    if (!packed) throw new Error('Страница недоступна')

    const secrets = generateRoomSecrets()
    const ct = await encryptRoomPayload(JSON.stringify(packed.doc), secrets.encKey, secrets.roomId)
    const { etag } = await createS3ShareRoom(cleanS3, secrets.roomId, ct)

    const binding: S3ShareBinding = {
      kind: 's3',
      roomId: secrets.roomId,
      encKey: secrets.encKey,
      s3: cleanS3,
      role: 'owner',
      createdAt: Date.now()
    }
    await attachOwner(page, binding, packed.doc, etag)
    if (opts.remember) data.setShareS3Default(cleanS3)
    return { binding }
  }

  /** Upgrades an existing joined binding (e.g. viewer -> editor) safely by pulling/reconciling remote state while still read-only, then promoting */
  async function upgradeShare(
    pageId: Id,
    nextBinding: ShareBinding,
    remote?: { doc: SharedPageDoc, etag: string | null, newer?: boolean }
  ): Promise<boolean> {
    const prev = data.shareOf(pageId)
    if (!prev || prev.roomId !== nextBinding.roomId) return false
    const mine = bumpSession(pageId)
    reachFails.delete(pageId)
    tooLargeHash.delete(pageId)
    evictTransport(pageId)

    // Reconcile the latest room snapshot under read-only semantics BEFORE promoting viewer -> editor,
    // pulling fresh from the room when `remote` is omitted (e.g. direct `/s/[id]` or `/share` upgrade redirects).
    if (prev.role === 'viewer') {
      let resolved = remote
      if (!resolved) {
        const transport = createShareTransport(nextBinding)
        const got = await transport.pull(null)
        if (sessions.get(pageId) !== mine || data.shareOf(pageId)?.roomId !== prev.roomId) return false
        if (got.status !== 200) throw new ShareTransportError('reach')
        const plaintext = await decryptRoomPayload(got.ct, nextBinding.encKey, nextBinding.roomId)
        if (sessions.get(pageId) !== mine || data.shareOf(pageId)?.roomId !== prev.roomId) return false
        const parsed = parseSharedPageText(plaintext)
        resolved = { doc: parsed.doc, etag: got.etag, newer: parsed.newer }
      }

      const idPrefix = nextBinding.idPrefix ?? prev.idPrefix
      const latestState = data.shareStateOf(pageId) ?? emptyShareRuntime()
      const latestPacked = packLocal(pageId, latestState, idPrefix, resolved.doc)
      if (!latestPacked) return false

      const mergedLocalGone = { ...latestPacked.roomGone }
      for (const r of resolved.doc.records) {
        const localId = toLocalRecId(r.id, idPrefix)
        const purgedAt = data.gone.records[localId]
        if (purgedAt !== undefined && !latestPacked.pageRoomMap.has(r.id)) {
          mergedLocalGone[r.id] = Math.max(mergedLocalGone[r.id] ?? 0, purgedAt)
        }
      }
      const localDoc: SharedPageDoc = { ...latestPacked.doc, gone: mergedLocalGone }
      const foreignRecords = new Map<Id, Rec>()
      for (const r of resolved.doc.records) {
        const localRec = data.storedRecords[toLocalRecId(r.id, idPrefix)]
        if (localRec && localRec.pageId !== pageId) foreignRecords.set(r.id, localRec)
      }
      const merged = mergeSharedDocs(localDoc, resolved.doc, latestPacked.page, latestPacked.pageRecMap, foreignRecords, idPrefix, true)
      const mergedMetaHash = metaFingerprint(merged.mergedDoc.page)
      const ignored = new Set(merged.ignoredForeignIds)
      const knownRecordIds = merged.mergedDoc.records.map(r => r.id).filter(id => !ignored.has(id))
      const expectedLocalDoc: SharedPageDoc = ignored.size
        ? { ...merged.mergedDoc, records: merged.mergedDoc.records.filter(r => !ignored.has(r.id)) }
        : merged.mergedDoc
      const applied = await data.applySharedMerge(pageId, merged, latestState.etag, {
        etag: resolved.etag,
        lastSyncedAt: Date.now(),
        lastMetaHash: mergedMetaHash,
        lastMetaAt: merged.mergedDoc.metaAt,
        lastDocHash: docHashOf(expectedLocalDoc),
        knownRecordIds,
        roomGone: merged.mergedDoc.gone,
        error: resolved.newer ? 'newer' : null,
        newer: Boolean(resolved.newer)
      })
      if (!applied || sessions.get(pageId) !== mine || data.shareOf(pageId)?.roomId !== prev.roomId) return false
    }

    knownSignatures.set(pageId, bindingSig(nextBinding))
    await data.setPageShare(pageId, nextBinding)
    void syncPage(pageId, { manual: true })
    return true
  }

  /** Joins a Relay room as editor (when writeToken is present) or viewer, deduplicating already-joined rooms */
  async function joinRelayShare(args: {
    roomId: string
    encKey: string
    writeToken?: string
    origin?: string
    doc: SharedPageDoc
    etag: string | null
    newer?: boolean
  }): Promise<{ pageId: Id, existing: boolean, upgraded: boolean }> {
    const existing = data.pageByRoom(args.roomId)
    if (existing) {
      const current = data.shareOf(existing.id)
      if (current?.kind === 'relay' && current.role === 'viewer' && args.writeToken) {
        const upgraded = await upgradeShare(existing.id, {
          ...current,
          writeToken: args.writeToken,
          role: 'editor'
        }, { doc: args.doc, etag: args.etag, newer: args.newer })
        return { pageId: existing.id, existing: true, upgraded }
      }
      return { pageId: existing.id, existing: true, upgraded: false }
    }
    const binding: RelayShareBinding = {
      kind: 'relay',
      roomId: args.roomId,
      ...(args.origin ? { origin: args.origin } : {}),
      encKey: args.encKey,
      ...(args.writeToken ? { writeToken: args.writeToken } : {}),
      idPrefix: generateShareIdPrefix(),
      role: args.writeToken ? 'editor' : 'viewer',
      createdAt: Date.now()
    }
    const page = await data.importSharedPage(args.doc, {
      binding,
      freshIds: false,
      runtime: {
        etag: args.etag,
        lastSyncedAt: Date.now(),
        lastMetaHash: metaFingerprint(args.doc.page),
        lastMetaAt: args.doc.metaAt,
        lastDocHash: docHashOf(args.doc),
        knownRecordIds: args.doc.records.map(r => r.id),
        roomGone: { ...args.doc.gone },
        error: args.newer ? 'newer' : null,
        newer: Boolean(args.newer)
      }
    })
    knownSignatures.set(page.id, bindingSig(binding))
    return { pageId: page.id, existing: false, upgraded: false }
  }

  /** Joins a Shared S3 room, deduplicating already-joined rooms */
  async function joinS3Share(args: {
    invite: S3ShareInvite
    doc: SharedPageDoc
    etag: string | null
    newer?: boolean
  }): Promise<{ pageId: Id, existing: boolean, upgraded: boolean }> {
    const existing = data.pageByRoom(args.invite.roomId)
    if (existing) {
      const current = data.shareOf(existing.id)
      if (current?.kind === 's3' && current.role === 'viewer' && !args.invite.readonly) {
        const upgraded = await upgradeShare(
          existing.id,
          { ...current, s3: args.invite.s3, role: 'editor' },
          { doc: args.doc, etag: args.etag, newer: args.newer }
        )
        return { pageId: existing.id, existing: true, upgraded }
      }
      return { pageId: existing.id, existing: true, upgraded: false }
    }
    const binding: S3ShareBinding = {
      kind: 's3',
      roomId: args.invite.roomId,
      encKey: args.invite.encKey,
      s3: args.invite.s3,
      idPrefix: generateShareIdPrefix(),
      role: args.invite.readonly ? 'viewer' : 'editor',
      createdAt: Date.now()
    }
    const page = await data.importSharedPage(args.doc, {
      binding,
      freshIds: false,
      runtime: {
        etag: args.etag,
        lastSyncedAt: Date.now(),
        lastMetaHash: metaFingerprint(args.doc.page),
        lastMetaAt: args.doc.metaAt,
        lastDocHash: docHashOf(args.doc),
        knownRecordIds: args.doc.records.map(r => r.id),
        roomGone: { ...args.doc.gone },
        error: args.newer ? 'newer' : null,
        newer: Boolean(args.newer)
      }
    })
    knownSignatures.set(page.id, bindingSig(binding))
    return { pageId: page.id, existing: false, upgraded: false }
  }

  /** Imports a standalone unlinked personal copy of any SharedPageDoc */
  async function saveSnapshotCopy(doc: SharedPageDoc): Promise<{ pageId: Id }> {
    const page = await data.importSharedPage(doc, { freshIds: true })
    return { pageId: page.id }
  }

  function snapshotOf(pageId: Id): SharedPageDoc {
    const page = data.pages[pageId]
    if (!page || page.kind !== 'page') throw new Error('Страница недоступна')
    const pageRecords = Object.values(data.storedRecords).filter(r => r.pageId === pageId && !r.deletedAt)
    return packSharedPage(page, pageRecords, {
      metaAt: page.updatedAt ?? Date.now(),
      nameOf: sharedName,
      includeDeleted: false,
      idPrefix: data.shareOf(pageId)?.idPrefix
    })
  }

  function savePersonalCopy(pageId: Id) {
    return saveSnapshotCopy(snapshotOf(pageId))
  }

  /** Generates a serverless `#snapshot=` URL for a page (excludes deleted records) */
  async function makeSnapshotLink(pageId: Id, origin?: string): Promise<{ link: string, token: string }> {
    const token = await encodeSnapshotToken(snapshotOf(pageId))
    return { token, link: formatSnapshotLink(token, originNow(origin)) }
  }

  /** Owner action: deletes/revokes the remote room and detaches sharing locally while keeping the local page intact */
  async function revokeShare(pageId: Id): Promise<void> {
    const binding = data.shareOf(pageId)
    if (!binding) return
    bumpSession(pageId)
    const transport = transportFor(pageId, binding)
    if (binding.role === 'owner' && transport.revoke) {
      await transport.revoke()
      if (data.shareOf(pageId)?.roomId !== binding.roomId) return
    }
    reachFails.delete(pageId)
    tooLargeHash.delete(pageId)
    evictTransport(pageId)
    knownSignatures.delete(pageId)
    await data.setPageShare(pageId, null)
  }

  function pauseShare(pageId: Id) {
    if (data.shareOf(pageId)?.role !== 'owner') return
    bumpSession(pageId)
    data.patchShareState(pageId, { paused: true })
  }

  function resumeShare(pageId: Id) {
    if (!data.shareStateOf(pageId)?.paused) return
    data.patchShareState(pageId, { paused: false, error: null })
  }

  /** Detaches local sync for a shared page (collaborator leaving, or cleaning up after owner revoked), keeping the local copy */
  function detachShare(pageId: Id) {
    if (data.shareOf(pageId)?.role === 'owner' && stateOf(pageId)?.error !== 'revoked') {
      pauseShare(pageId)
      return
    }
    bumpSession(pageId)
    reachFails.delete(pageId)
    tooLargeHash.delete(pageId)
    evictTransport(pageId)
    knownSignatures.delete(pageId)
    void data.setPageShare(pageId, null)
  }

  let activeOwner: symbol | null = null

  function setActivePage(pageId: Id | null, owner?: symbol) {
    if (pageId === null && owner && activeOwner !== owner) return
    activeOwner = pageId ? (owner ?? Symbol('active-page')) : null
    activePageId.value = pageId
    if (pageId && leader && data.shareOf(pageId)) {
      void syncPage(pageId)
    }
  }

  /** Releases active polling only when `pageId` (and optional owner token) still owns the active slot */
  function releaseActivePage(pageId: Id, owner?: symbol) {
    if (owner && activeOwner !== owner) return
    if (activePageId.value === pageId) {
      activePageId.value = null
      activeOwner = null
    }
  }

  // ---------- scheduler & multi-tab leader lock ----------

  let leader = false
  let started = false
  let changeTimer: ReturnType<typeof setTimeout> | undefined
  let knownSignatures = new Map<Id, string>()

  function scheduleChangeSync(ms = AFTER_CHANGE_MS) {
    clearTimeout(changeTimer)
    if (!sharedPageIds.value.length) return
    changeTimer = setTimeout(() => {
      if (leader) void syncAll()
    }, ms)
  }

  function start() {
    if (started) return
    started = true
    knownSignatures = new Map(sharedSignatures.value)

    data.onChange(() => scheduleChangeSync())

    // Pick up new or replaced share bindings arriving from personal S3 (phone -> laptop) or another tab immediately
    watch(sharedSignatures, (next) => {
      for (const [id, sig] of next) {
        if (knownSignatures.get(id) !== sig) {
          bumpSession(id)
          reachFails.delete(id)
          tooLargeHash.delete(id)
          evictTransport(id)
          if (leader) void syncPage(id)
        }
      }
      for (const id of knownSignatures.keys()) {
        if (!next.has(id)) {
          bumpSession(id)
          reachFails.delete(id)
          tooLargeHash.delete(id)
          evictTransport(id)
        }
      }
      knownSignatures = new Map(next)
    })

    if (typeof window === 'undefined') {
      leader = true
      return
    }

    window.addEventListener('online', () => {
      online.value = true
      if (leader) void syncAll()
    })
    window.addEventListener('offline', () => {
      online.value = false
    })

    // Fast 5s poll strictly for the currently open shared page
    setInterval(() => {
      const active = activePageId.value
      if (leader && active && document.visibilityState !== 'hidden' && data.shareOf(active)) {
        void syncPage(active)
      }
    }, ACTIVE_POLL_MS)

    // Calm 45s poll for all other shared pages
    setInterval(() => {
      if (!leader || document.visibilityState === 'hidden') return
      for (const id of sharedPageIds.value) {
        if (id !== activePageId.value) void syncPage(id)
      }
    }, BG_POLL_MS)

    const lead = () => {
      leader = true
      if (sharedPageIds.value.length) void syncAll()
    }
    let turn: AbortController | undefined
    function release() {
      if (leader) {
        for (const id of inFlight.keys()) {
          bumpSession(id)
          rerun.delete(id)
        }
      }
      leader = false
      turn?.abort()
      turn = undefined
    }
    function followVisibility() {
      if (document.visibilityState === 'hidden') {
        release()
        return
      }
      if (turn) return
      turn = new AbortController()
      const { signal } = turn
      if (!navigator.locks?.request) {
        lead()
        return
      }
      // Abort cancels a queued request. After acquisition the callback itself must release the lock.
      void navigator.locks.request('cerulean-share-sync', { signal }, async () => {
        if (signal.aborted) return
        const released = new Promise<void>(resolve => signal.addEventListener('abort', () => resolve(), { once: true }))
        lead()
        await released
      }).catch(() => {
        if (!signal.aborted) lead()
      })
    }
    document.addEventListener('visibilitychange', followVisibility)
    window.addEventListener('pagehide', release)
    window.addEventListener('pageshow', followVisibility)
    followVisibility()
  }

  return {
    online,
    activePageId,
    sharedPageIds,
    relayStatus,
    defaultS3,
    probeRelayStatus,
    saveDefaultS3,
    clearDefaultS3,
    bindingOf,
    stateOf,
    isShared,
    isReadonly,
    isSyncing,
    statusOf,
    start,
    setActivePage,
    releaseActivePage,
    upgradeShare,
    syncPage,
    syncAll,
    createRelayShare,
    createS3Share,
    joinRelayShare,
    joinS3Share,
    saveSnapshotCopy,
    savePersonalCopy,
    pauseShare,
    resumeShare,
    makeSnapshotLink,
    revokeShare,
    detachShare
  }
})
