// Integration & failure-path tests for Nitro E2E relay storage (Yandex S3 SigV4 + memory),
// 2-device collaborative page sync (Relay & Shared S3), 412 conflict convergence, offline purge/move-out,
// view-only enforcement + upgrade, revoke escape hatch, and Phone -> Laptop automatic pickup via personal S3.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { useDataStore } from '~/stores/data'
import { useCloudStore } from '~/stores/cloud'
import { useShareStore } from '~/stores/share'
import {
  createMemoryRelayStore, createS3RelayStore, getRelayStore, MAX_CIPHERTEXT_CHARS,
  normalizeEtag, RelayStoreError, setRelayStoreOverride, sha256Hex as serverSha256,
  timingSafeHashMatch, type RelayStore, type StoredRoom
} from '../server/utils/relayStorage'
import { decryptRoomPayload, formatRelayShareLink, parseRelayHash } from '~/domain/sharedCrypto'
import { parseSharedPageText } from '~/domain/sharedPage'
import { fetchRelayRoom, fetchS3ShareRoom } from '~/domain/shareTransport'
import { YANDEX } from '~/domain/s3'
import { toJSON } from '~/domain/export'
import { fakeS3, type FakeS3 } from './fakeS3'

const PERSONAL_KEY = { keyId: 'YCAJEpersonal1', secret: 'YCPpersonalsecret1' }
const SHARED_KEY = { keyId: 'YCAJEshared1', secret: 'YCPsharedsecret1' }
const RELAY_ORIGIN = 'https://cerulean.test'

/** Routes `/api/share` HTTP calls through the real `RelayStore` logic + routes S3 host calls to `FakeS3` */
function createCombinedFetch(relay: RelayStore, s3: FakeS3): typeof fetch {
  return async (input, init) => {
    const rawUrl = String(input)
    if (rawUrl.startsWith(`${RELAY_ORIGIN}/api/share`) || rawUrl.startsWith('/api/share')) {
      const url = new URL(rawUrl, RELAY_ORIGIN)
      const method = (init?.method ?? 'GET').toUpperCase()
      const headers = Object.fromEntries(
        Object.entries((init?.headers ?? {}) as Record<string, string>).map(([k, v]) => [k.toLowerCase(), v])
      )
      const bodyStr = typeof init?.body === 'string' ? init.body : ''

      if (url.pathname === '/api/share' && method === 'POST') {
        const body = JSON.parse(bodyStr) as { id: string, ct: string, writeHash: string, ownerHash: string }
        if (body.ct.length > MAX_CIPHERTEXT_CHARS) {
          return Response.json({ code: 'payload_too_large' }, { status: 413 })
        }
        const now = Date.now()
        const room: StoredRoom = { v: 1, ct: body.ct, writeHash: body.writeHash, ownerHash: body.ownerHash, createdAt: now, updatedAt: now }
        try {
          const { etag } = await relay.create(body.id, room)
          return Response.json({ id: body.id, etag, updatedAt: now }, { status: 201, headers: { ETag: etag } })
        } catch (err) {
          if (err instanceof RelayStoreError && err.reason === 'conflict') {
            return Response.json({ code: 'room_exists' }, { status: 409 })
          }
          return Response.json({ code: 'storage_error' }, { status: 502 })
        }
      }

      const id = decodeURIComponent(url.pathname.slice('/api/share/'.length))
      if (method === 'GET') {
        const res = await relay.get(id, headers['if-none-match'])
        if (res.status === 404) return Response.json({ code: 'room_gone' }, { status: 404 })
        if (res.status === 304) return new Response(null, { status: 304, headers: { ETag: res.etag } })
        return Response.json({ v: res.room.v, ct: res.room.ct, updatedAt: res.room.updatedAt, etag: res.etag }, { status: 200, headers: { ETag: res.etag } })
      }

      if (method === 'PUT') {
        const writeToken = headers['x-write-token'] ?? ''
        const body = JSON.parse(bodyStr) as { ct: string }
        if (body.ct.length > MAX_CIPHERTEXT_CHARS) {
          return Response.json({ code: 'payload_too_large' }, { status: 413 })
        }
        const cur = await relay.get(id)
        if (cur.status === 404) return Response.json({ code: 'room_gone' }, { status: 404 })
        if (cur.status !== 200) return Response.json({ code: 'storage_error' }, { status: 502 })
        if (!timingSafeHashMatch(writeToken, cur.room.writeHash)) {
          return Response.json({ code: 'forbidden' }, { status: 403 })
        }
        const ifMatch = headers['if-match']
        if (!ifMatch || normalizeEtag(ifMatch) !== normalizeEtag(cur.etag)) {
          return Response.json({ code: 'conflict', etag: cur.etag }, { status: 412, headers: { ETag: cur.etag } })
        }
        try {
          const updatedAt = Date.now()
          const { etag } = await relay.put(id, { ...cur.room, ct: body.ct, updatedAt }, cur.etag)
          return Response.json({ etag, updatedAt }, { status: 200, headers: { ETag: etag } })
        } catch (err) {
          if (err instanceof RelayStoreError && err.reason === 'conflict') {
            return Response.json({ code: 'conflict' }, { status: 412 })
          }
          return Response.json({ code: 'storage_error' }, { status: 502 })
        }
      }

      if (method === 'DELETE') {
        const ownerToken = headers['x-owner-token'] ?? ''
        const cur = await relay.get(id)
        if (cur.status === 404) return new Response(null, { status: 204 })
        if (cur.status !== 200) return Response.json({ code: 'storage_error' }, { status: 502 })
        if (!timingSafeHashMatch(ownerToken, cur.room.ownerHash)) {
          return Response.json({ code: 'forbidden' }, { status: 403 })
        }
        await relay.delete(id)
        return new Response(null, { status: 204 })
      }
    }

    return s3.fetch(input, init)
  }
}

let dbSeq = 0
let relay: RelayStore
let s3: FakeS3
let devices: { cloud: ReturnType<typeof useCloudStore> }[] = []

async function makeDevice() {
  const pinia = createPinia()
  setActivePinia(pinia)
  const data = useDataStore(pinia)
  await data.init({ dbName: `share-test-${++dbSeq}` })
  const cloud = useCloudStore(pinia)
  const share = useShareStore(pinia)
  devices.push({ cloud })
  return {
    data,
    cloud,
    share,
    on: <T>(fn: () => T): T => {
      setActivePinia(pinia)
      return fn()
    }
  }
}

beforeEach(() => {
  relay = createMemoryRelayStore()
  s3 = fakeS3({
    [PERSONAL_KEY.keyId]: PERSONAL_KEY.secret,
    [SHARED_KEY.keyId]: SHARED_KEY.secret
  })
  vi.stubGlobal('fetch', createCombinedFetch(relay, s3))
})

afterEach(async () => {
  setRelayStoreOverride(null)
  for (const d of devices) {
    d.cloud.disconnect()
  }
  devices = []
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('server/utils/relayStorage Yandex S3 SigV4 adapter & production safety', () => {
  it('signs SigV4 GET/PUT/DELETE against S3 with 304 and 412 CAS enforcement', async () => {
    const relayKey = { keyId: 'YCAJErelay1', secret: 'YCPrelaysecret1' }
    const relayBucket = fakeS3({ [relayKey.keyId]: relayKey.secret })
    // Extend fakeS3 fetch with DELETE support for relay S3 tests
    const s3FetchWithDelete: typeof fetch = async (input, init) => {
      if ((init?.method ?? 'GET').toUpperCase() === 'DELETE') {
        const url = new URL(String(input))
        const [, bucket = '', ...rest] = url.pathname.split('/')
        const key = decodeURIComponent(rest.join('/'))
        relayBucket.objects.delete(`${bucket}/${key}`)
        return new Response(null, { status: 204 })
      }
      return relayBucket.fetch(input, init)
    }

    const store = createS3RelayStore({
      endpoint: YANDEX.endpoint,
      region: YANDEX.region,
      bucket: 'cerulean-relay',
      keyId: relayKey.keyId,
      secret: relayKey.secret,
      prefix: 'share/'
    }, s3FetchWithDelete)

    const room: StoredRoom = {
      v: 1,
      ct: 'abcdefghijklmnopqrstuvwxyz0123456789',
      writeHash: serverSha256('write-secret'),
      ownerHash: serverSha256('owner-secret'),
      createdAt: 1000,
      updatedAt: 1000
    }

    const created = await store.create('room_1234567890abcdef', room)
    expect(created.etag).toBeTruthy()
    expect(relayBucket.objects.has('cerulean-relay/share/room_1234567890abcdef.json')).toBe(true)

    // Duplicate create fails with 412 conflict
    await expect(store.create('room_1234567890abcdef', room)).rejects.toMatchObject({ reason: 'conflict' })

    // Conditional GET returns 304 on matching ETag
    const notMod = await store.get('room_1234567890abcdef', created.etag)
    expect(notMod.status).toBe(304)

    // Stale If-Match fails with 412 conflict
    await expect(store.put('room_1234567890abcdef', { ...room, updatedAt: 2000 }, '"stale"')).rejects.toMatchObject({ reason: 'conflict' })

    // Valid If-Match succeeds and rotates ETag
    const updated = await store.put('room_1234567890abcdef', { ...room, updatedAt: 2000 }, created.etag)
    expect(updated.etag).not.toBe(created.etag)

    // DELETE removes object so subsequent GET returns 404
    await store.delete('room_1234567890abcdef')
    expect((await store.get('room_1234567890abcdef')).status).toBe(404)
  })

  it('refuses silent in-memory fallback in production when RELAY_S3_* env vars are absent', () => {
    const prevEnv = process.env.NODE_ENV
    const prevBucket = process.env.RELAY_S3_BUCKET
    const prevMem = process.env.RELAY_DEV_MEMORY
    try {
      process.env.NODE_ENV = 'production'
      delete process.env.RELAY_S3_BUCKET
      delete process.env.RELAY_DEV_MEMORY
      expect(getRelayStore()).toBeNull()
    } finally {
      process.env.NODE_ENV = prevEnv
      if (prevBucket !== undefined) process.env.RELAY_S3_BUCKET = prevBucket
      if (prevMem !== undefined) process.env.RELAY_DEV_MEMORY = prevMem
    }
  })

  it('validates write/owner tokens with timingSafeHashMatch', () => {
    const hash = serverSha256('token-abc')
    expect(timingSafeHashMatch('token-abc', hash)).toBe(true)
    expect(timingSafeHashMatch('token-xyz', hash)).toBe(false)
    expect(timingSafeHashMatch('', hash)).toBe(false)
  })
})

describe('2-device collaborative page sync via E2E Relay', () => {
  it('syncs shopping edits both ways, resolves 412 concurrent conflicts, handles offline purge/move-out, and revokes cleanly', async () => {
    const josh = await makeDevice()
    const partner = await makeDevice()

    // 1. Josh creates «Покупки» with Milk and Bread, sets personal favorite & section
    const { shopId, milkId, breadId } = josh.on(() => {
      const sec = josh.data.createSection('Семья')
      const shop = josh.data.createPage({ title: 'Покупки', sectionId: sec.id, favorite: 1 })
      const milk = josh.data.addRecord({ pageId: shop.id, text: 'Молоко' })
      const bread = josh.data.addRecord({ pageId: shop.id, text: 'Хлеб' })
      return { shopId: shop.id, milkId: milk.id, breadId: bread.id }
    })

    const created = await josh.on(() => josh.share.createRelayShare(shopId, { origin: RELAY_ORIGIN }))
    expect(created.binding.role).toBe('owner')

    // 2. Partner opens edit link, decrypts, and joins
    const parsedHash = parseRelayHash(new URL(created.editLink).hash)!
    const pulled = await fetchRelayRoom(created.binding.roomId, RELAY_ORIGIN)
    expect(pulled.status).toBe(200)
    if (pulled.status !== 200) throw new Error('Expected 200')
    const plain = await decryptRoomPayload(pulled.ct, parsedHash.encKey, created.binding.roomId)
    const { doc } = parseSharedPageText(plain)

    const joined = await partner.on(() => partner.share.joinRelayShare({
      roomId: created.binding.roomId,
      encKey: parsedHash.encKey,
      writeToken: parsedHash.writeToken,
      origin: RELAY_ORIGIN,
      doc,
      etag: pulled.etag
    }))
    expect(joined.existing).toBe(false)
    expect(partner.data.recordsOf(joined.pageId).map(r => r.text).sort()).toEqual(['Молоко', 'Хлеб'])

    // 3. Concurrent edits on the same ETag -> 412 conflict convergence!
    const cheeseId = josh.on(() => josh.data.addRecord({ pageId: shopId, text: 'Сыр' }).id)
    partner.on(() => {
      partner.data.toggleDone(milkId)
      partner.data.addRecord({ pageId: joined.pageId, text: 'Яйца' })
    })

    // Partner pushes first, then Josh pushes against stale ETag -> 412 -> pull + LWW merge + push!
    await partner.on(() => partner.share.syncPage(joined.pageId))
    await josh.on(() => josh.share.syncPage(shopId))
    await partner.on(() => partner.share.syncPage(joined.pageId))

    // Both devices converge with Milk ticked, Bread, Cheese, and Eggs!
    const joshNames = josh.data.recordsOf(shopId).map(r => `${r.text}:${r.done}`).sort()
    const partnerNames = partner.data.recordsOf(joined.pageId).map(r => `${r.text}:${r.done}`).sort()
    expect(joshNames).toEqual(['Молоко:true', 'Сыр:false', 'Хлеб:false', 'Яйца:false'])
    expect(partnerNames).toEqual(joshNames)

    // Josh's personal favorite & section stay completely untouched
    expect(josh.data.pages[shopId]?.favorite).toBe(1)
    expect(josh.data.pages[shopId]?.sectionId).toBeTruthy()

    // 4. Offline purge of Bread + move-out of Cheese to Josh's private page «Дом»
    const homeId = josh.on(() => {
      const home = josh.data.createPage({ title: 'Дом' })
      josh.data.purgeRecords([breadId])
      josh.data.updateRecord(cheeseId, { pageId: home.id })
      return home.id
    })
    await josh.on(() => josh.share.syncPage(shopId))
    await partner.on(() => partner.share.syncPage(joined.pageId))

    // Partner sees Bread purged & Cheese removed from «Покупки»
    expect(partner.data.recordsOf(joined.pageId).map(r => r.text).sort()).toEqual(['Молоко', 'Яйца'])
    // Josh STILL has Cheese safely on his private «Дом» page!
    expect(josh.data.recordsOf(homeId).map(r => r.text)).toEqual(['Сыр'])

    // 5. Revoke escape hatch: Josh revokes -> room deleted -> Partner keeps local copy cleanly
    await josh.on(() => josh.share.revokeShare(shopId))
    expect(josh.share.isShared(shopId)).toBe(false)
    expect(josh.data.pages[shopId]?.title).toBe('Покупки') // Owner's local page intact!

    await partner.on(() => partner.share.syncPage(joined.pageId))
    expect(partner.share.stateOf(joined.pageId)?.error).toBe('revoked')
    expect(partner.data.recordsOf(joined.pageId).map(r => r.text).sort()).toEqual(['Молоко', 'Яйца'])

    // Partner detaches -> becomes ordinary personal page
    partner.on(() => partner.share.detachShare(joined.pageId))
    expect(partner.share.isShared(joined.pageId)).toBe(false)
    expect(partner.data.pages[joined.pageId]?.title).toBe('Покупки')
  })

  it('enforces view-only mode and upgrades viewer -> editor cleanly without duplicating the page', async () => {
    const owner = await makeDevice()
    const guest = await makeDevice()

    const pageId = owner.on(() => {
      const p = owner.data.createPage({ title: 'План поездки' })
      owner.data.addRecord({ pageId: p.id, text: 'Купить билеты' })
      return p.id
    })
    const created = await owner.on(() => owner.share.createRelayShare(pageId, { origin: RELAY_ORIGIN }))

    // Guest joins via view-only link (no writeToken)
    const viewHash = parseRelayHash(new URL(created.viewLink).hash)!
    expect(viewHash.writeToken).toBeUndefined()
    const pulled = await fetchRelayRoom(created.binding.roomId, RELAY_ORIGIN)
    if (pulled.status !== 200) throw new Error('Expected 200')
    const { doc } = parseSharedPageText(await decryptRoomPayload(pulled.ct, viewHash.encKey, created.binding.roomId))

    const joined = await guest.on(() => guest.share.joinRelayShare({
      roomId: created.binding.roomId,
      encKey: viewHash.encKey,
      origin: RELAY_ORIGIN,
      doc,
      etag: pulled.etag
    }))
    expect(guest.share.isReadonly(joined.pageId)).toBe(true)

    // Owner adds another record -> Viewer pulls live update
    owner.on(() => owner.data.addRecord({ pageId, text: 'Забронировать отель' }))
    await owner.on(() => owner.share.syncPage(pageId))
    await guest.on(() => guest.share.syncPage(joined.pageId))
    expect(guest.data.recordsOf(joined.pageId).map(r => r.text).sort()).toEqual(['Забронировать отель', 'Купить билеты'])

    // Guest opens edit link -> upgrades existing page without creating a duplicate!
    const editHash = parseRelayHash(new URL(created.editLink).hash)!
    const upgraded = await guest.on(() => guest.share.joinRelayShare({
      roomId: created.binding.roomId,
      encKey: editHash.encKey,
      writeToken: editHash.writeToken,
      origin: RELAY_ORIGIN,
      doc,
      etag: pulled.etag
    }))
    expect(upgraded.existing).toBe(true)
    expect(upgraded.upgraded).toBe(true)
    expect(upgraded.pageId).toBe(joined.pageId)
    expect(guest.share.isReadonly(joined.pageId)).toBe(false)
  })
})

describe('2-device sync via Dedicated Shared S3 Bucket', () => {
  it('creates, joins, syncs edits, and revokes via S3 tombstone without needing S3 DELETE permission', async () => {
    const owner = await makeDevice()
    const partner = await makeDevice()

    const pageId = owner.on(() => {
      const p = owner.data.createPage({ title: 'Дача' })
      owner.data.addRecord({ pageId: p.id, text: 'Купить лампочки' })
      return p.id
    })

    const sharedCfg = { bucket: 'family-shared', ...SHARED_KEY, ...YANDEX }
    const { binding } = await owner.on(() => owner.share.createS3Share(pageId, sharedCfg))
    expect(binding.kind).toBe('s3')

    const pulled = await fetchS3ShareRoom(sharedCfg, binding.roomId)
    if (pulled.status !== 200) throw new Error('Expected 200')
    const { doc } = parseSharedPageText(await decryptRoomPayload(pulled.ct, binding.encKey, binding.roomId))

    const joined = await partner.on(() => partner.share.joinS3Share({
      invite: { roomId: binding.roomId, encKey: binding.encKey, s3: sharedCfg },
      doc,
      etag: pulled.etag
    }))

    partner.on(() => partner.data.addRecord({ pageId: joined.pageId, text: 'Полить цветы' }))
    await partner.on(() => partner.share.syncPage(joined.pageId))
    await owner.on(() => owner.share.syncPage(pageId))

    expect(owner.data.recordsOf(pageId).map(r => r.text).sort()).toEqual(['Купить лампочки', 'Полить цветы'])

    // Revoke writes revoked tombstone (no DELETE call needed)
    await owner.on(() => owner.share.revokeShare(pageId))
    await partner.on(() => partner.share.syncPage(joined.pageId))
    expect(partner.share.stateOf(joined.pageId)?.error).toBe('revoked')
  })
})

describe('Phone -> Laptop automatic shared-page pickup via Personal S3 & export secret hygiene', () => {
  it('syncs share binding from phone to laptop through personal S3 and strips all share secrets from manual JSON export', async () => {
    const phone = await makeDevice()
    const laptop = await makeDevice()
    const partner = await makeDevice()

    const personalForm = { bucket: 'josh-personal', ...PERSONAL_KEY }
    expect((await phone.on(() => phone.cloud.connect(personalForm))).ok).toBe(true)
    expect((await laptop.on(() => laptop.cloud.connect(personalForm))).ok).toBe(true)

    // Phone creates & shares «Покупки» via Relay
    const shopId = phone.on(() => {
      const p = phone.data.createPage({ title: 'Покупки' })
      phone.data.addRecord({ pageId: p.id, text: 'Кофе' })
      return p.id
    })
    const created = await phone.on(() => phone.share.createRelayShare(shopId, { origin: RELAY_ORIGIN }))

    // Manual JSON export MUST NEVER contain encKey, writeToken, ownerToken, or roomId!
    const exportedJson = toJSON(phone.on(() => phone.data.snapshot()))
    expect(exportedJson).not.toContain(created.binding.encKey)
    expect(exportedJson).not.toContain(created.binding.writeToken!)
    expect(exportedJson).not.toContain(created.binding.ownerToken!)
    expect(exportedJson).not.toContain(created.binding.roomId)

    // Phone uploads to personal S3 -> Laptop pulls from personal S3
    await phone.on(() => phone.cloud.roundTrip())
    await laptop.on(() => laptop.cloud.roundTrip())

    // Laptop automatically has «Покупки» AND its full owner RelayShareBinding!
    const laptopBinding = laptop.share.bindingOf(shopId)
    expect(laptopBinding?.kind).toBe('relay')
    expect(laptopBinding?.roomId).toBe(created.binding.roomId)
    expect(laptopBinding?.role).toBe('owner')

    // Partner joins the room
    const parsedHash = parseRelayHash(new URL(created.editLink).hash)!
    const pulled = await fetchRelayRoom(created.binding.roomId, RELAY_ORIGIN)
    if (pulled.status !== 200) throw new Error('Expected 200')
    const { doc } = parseSharedPageText(await decryptRoomPayload(pulled.ct, parsedHash.encKey, created.binding.roomId))
    const partnerJoin = await partner.on(() => partner.share.joinRelayShare({
      roomId: created.binding.roomId,
      encKey: parsedHash.encKey,
      writeToken: parsedHash.writeToken,
      origin: RELAY_ORIGIN,
      doc,
      etag: pulled.etag
    }))

    // Laptop edits «Покупки» directly and pushes to Relay -> Partner receives Laptop's edit!
    laptop.on(() => laptop.data.addRecord({ pageId: shopId, text: 'Круассаны с ноутбука' }))
    await laptop.on(() => laptop.share.syncPage(shopId))
    await partner.on(() => partner.share.syncPage(partnerJoin.pageId))

    expect(partner.data.recordsOf(partnerJoin.pageId).map(r => r.text).sort()).toEqual(['Кофе', 'Круассаны с ноутбука'])
  })

  it('preserves a record moved out of a shared page across BOTH Phone and Laptop via Personal S3 + Relay', async () => {
    const phone = await makeDevice()
    const laptop = await makeDevice()
    const partner = await makeDevice()

    const personalForm = { bucket: 'josh-personal-move', ...PERSONAL_KEY }
    expect((await phone.on(() => phone.cloud.connect(personalForm))).ok).toBe(true)
    expect((await laptop.on(() => laptop.cloud.connect(personalForm))).ok).toBe(true)

    const { shopId, homeId, cheeseId } = phone.on(() => {
      const shop = phone.data.createPage({ title: 'Покупки' })
      const home = phone.data.createPage({ title: 'Дом' })
      phone.data.addRecord({ pageId: shop.id, text: 'Молоко' })
      const cheese = phone.data.addRecord({ pageId: shop.id, text: 'Сыр' })
      return { shopId: shop.id, homeId: home.id, cheeseId: cheese.id }
    })
    const created = await phone.on(() => phone.share.createRelayShare(shopId, { origin: RELAY_ORIGIN }))

    // Initial sync to Laptop and Partner
    await phone.on(() => phone.cloud.roundTrip())
    await laptop.on(() => laptop.cloud.roundTrip())
    await laptop.on(() => laptop.share.syncPage(shopId))

    const parsedHash = parseRelayHash(new URL(created.editLink).hash)!
    const pulled = await fetchRelayRoom(created.binding.roomId, RELAY_ORIGIN)
    if (pulled.status !== 200) throw new Error('Expected 200')
    const { doc } = parseSharedPageText(await decryptRoomPayload(pulled.ct, parsedHash.encKey, created.binding.roomId))
    const partnerJoin = await partner.on(() => partner.share.joinRelayShare({
      roomId: created.binding.roomId,
      encKey: parsedHash.encKey,
      writeToken: parsedHash.writeToken,
      origin: RELAY_ORIGIN,
      doc,
      etag: pulled.etag
    }))

    // Phone moves Cheese from shared «Покупки» to private «Дом»
    phone.on(() => phone.data.updateRecord(cheeseId, { pageId: homeId }))
    await phone.on(() => phone.share.syncPage(shopId))
    await phone.on(() => phone.cloud.roundTrip())

    // Laptop pulls Relay FIRST (receiving room tombstone at fStamp - 1), then Personal S3 (receiving Cheese on Дом at fStamp)
    await laptop.on(() => laptop.share.syncPage(shopId))
    await laptop.on(() => laptop.cloud.roundTrip())
    await partner.on(() => partner.share.syncPage(partnerJoin.pageId))

    // Partner sees Cheese removed from «Покупки»
    expect(partner.data.recordsOf(partnerJoin.pageId).map(r => r.text)).toEqual(['Молоко'])
    // BOTH Phone and Laptop keep Cheese intact on private «Дом»!
    expect(phone.data.recordsOf(homeId).map(r => r.text)).toEqual(['Сыр'])
    expect(laptop.data.recordsOf(homeId).map(r => r.text)).toEqual(['Сыр'])
  })

  it('preserves personal copy records on rejoin after detach (rehomes colliding foreign IDs atomically)', async () => {
    const owner = await makeDevice()
    const guest = await makeDevice()

    const shopId = owner.on(() => {
      const p = owner.data.createPage({ title: 'Покупки' })
      const parent = owner.data.addRecord({ pageId: p.id, text: 'Молоко' })
      owner.data.addRecord({ pageId: p.id, parentId: parent.id, text: '2.5%' })
      return p.id
    })
    const created = await owner.on(() => owner.share.createRelayShare(shopId, { origin: RELAY_ORIGIN }))

    const parsedHash = parseRelayHash(new URL(created.editLink).hash)!
    const pulled = await fetchRelayRoom(created.binding.roomId, RELAY_ORIGIN)
    if (pulled.status !== 200) throw new Error('Expected 200')
    const { doc } = parseSharedPageText(await decryptRoomPayload(pulled.ct, parsedHash.encKey, created.binding.roomId))

    // Guest joins, then detaches to keep a personal copy
    const firstJoin = await guest.on(() => guest.share.joinRelayShare({
      roomId: created.binding.roomId,
      encKey: parsedHash.encKey,
      writeToken: parsedHash.writeToken,
      origin: RELAY_ORIGIN,
      doc,
      etag: pulled.etag
    }))
    guest.on(() => guest.share.detachShare(firstJoin.pageId))
    const initialTop = guest.data.recordsOf(firstJoin.pageId)
    expect(initialTop.map(r => r.text)).toEqual(['Молоко'])
    expect(guest.data.subitemsOf(initialTop[0]!.id).map(r => r.text)).toEqual(['2.5%'])

    // Guest opens the invite link again -> rejoins as a second page without stealing records from detached personal copy!
    const secondJoin = await guest.on(() => guest.share.joinRelayShare({
      roomId: created.binding.roomId,
      encKey: parsedHash.encKey,
      writeToken: parsedHash.writeToken,
      origin: RELAY_ORIGIN,
      doc,
      etag: pulled.etag
    }))
    expect(secondJoin.pageId).not.toBe(firstJoin.pageId)

    // Detached personal copy still has its own Молоко + subitem 2.5% properly parented under fresh IDs!
    const detachedTop = guest.data.recordsOf(firstJoin.pageId)
    expect(detachedTop.map(r => r.text)).toEqual(['Молоко'])
    const detachedParent = detachedTop[0]!
    const detachedSubs = guest.data.subitemsOf(detachedParent.id)
    expect(detachedSubs.map(r => r.text)).toEqual(['2.5%'])
    expect(detachedSubs[0]!.parentId).toBe(detachedParent.id)

    // Newly joined live page also has its synced records with the original room IDs
    const liveTop = guest.data.recordsOf(secondJoin.pageId)
    expect(liveTop.map(r => r.text)).toEqual(['Молоко'])
    expect(liveTop[0]!.id).not.toBe(detachedParent.id)
    expect(guest.data.subitemsOf(liveTop[0]!.id).map(r => r.text)).toEqual(['2.5%'])
  })

  it('prevents cold Laptop pickup from clobbering Partner title and resets stale shareState on revoke + re-share', async () => {
    const phone = await makeDevice()
    const laptop = await makeDevice()
    const partner = await makeDevice()

    const personalForm = { bucket: 'josh-personal-reshare', ...PERSONAL_KEY }
    expect((await phone.on(() => phone.cloud.connect(personalForm))).ok).toBe(true)
    expect((await laptop.on(() => laptop.cloud.connect(personalForm))).ok).toBe(true)

    const shopId = phone.on(() => {
      const p = phone.data.createPage({ title: 'Покупки' })
      phone.data.addRecord({ pageId: p.id, text: 'Яблоки' })
      return p.id
    })
    const created1 = await phone.on(() => phone.share.createRelayShare(shopId, { origin: RELAY_ORIGIN }))

    // Partner joins and renames the shared page to «Субботний рынок»
    const h1 = parseRelayHash(new URL(created1.editLink).hash)!
    const p1 = await fetchRelayRoom(created1.binding.roomId, RELAY_ORIGIN)
    if (p1.status !== 200) throw new Error('Expected 200')
    const { doc: doc1 } = parseSharedPageText(await decryptRoomPayload(p1.ct, h1.encKey, created1.binding.roomId))
    const pJoin = await partner.on(() => partner.share.joinRelayShare({
      roomId: created1.binding.roomId,
      encKey: h1.encKey,
      writeToken: h1.writeToken,
      origin: RELAY_ORIGIN,
      doc: doc1,
      etag: p1.etag
    }))
    partner.on(() => partner.data.updatePage(pJoin.pageId, { title: 'Субботний рынок' }))
    await partner.on(() => partner.share.syncPage(pJoin.pageId))

    // Phone stars the page (bumping page.updatedAt locally with a personal layout change) and syncs to Personal S3
    phone.on(() => phone.data.toggleFavorite({ kind: 'page', id: shopId }))
    await phone.on(() => phone.cloud.roundTrip())
    await laptop.on(() => laptop.cloud.roundTrip())

    // Laptop's cold first pull MUST take Partner's newer title instead of overwriting it with stale «Покупки»
    await laptop.on(() => laptop.share.syncPage(shopId))
    expect(laptop.data.pages[shopId]?.title).toBe('Субботний рынок')

    // Now Phone revokes room 1 -> Laptop observes revoked error -> Phone creates room 2 -> Personal S3 delivers room 2 to Laptop
    await phone.on(() => phone.share.revokeShare(shopId))
    await laptop.on(() => laptop.share.syncPage(shopId))
    expect(laptop.share.stateOf(shopId)?.error).toBe('revoked')

    const created2 = await phone.on(() => phone.share.createRelayShare(shopId, { origin: RELAY_ORIGIN }))
    expect(created2.binding.roomId).not.toBe(created1.binding.roomId)
    await phone.on(() => phone.cloud.roundTrip())
    await laptop.on(() => laptop.cloud.roundTrip())

    // Laptop's stale `error: 'revoked'` and old etag must be cleared so Laptop syncs cleanly with room 2!
    expect(laptop.share.bindingOf(shopId)?.roomId).toBe(created2.binding.roomId)
    expect(laptop.share.stateOf(shopId)?.error ?? null).toBeNull()
    await laptop.on(() => laptop.share.syncPage(shopId))
    expect(laptop.share.stateOf(shopId)?.error).toBeNull()
  })
})

describe('relayStorage hardening (501 split & fail-closed env)', () => {
  it('fails closed when NODE_ENV is unset and keeps create conflict check even if PUT If-Match returns 501', async () => {
    const prevEnv = process.env.NODE_ENV
    const prevBucket = process.env.RELAY_S3_BUCKET
    const prevMem = process.env.RELAY_DEV_MEMORY
    try {
      delete process.env.NODE_ENV
      delete process.env.RELAY_S3_BUCKET
      delete process.env.RELAY_DEV_MEMORY
      expect(getRelayStore()).toBeNull()
    } finally {
      if (prevEnv !== undefined) process.env.NODE_ENV = prevEnv
      if (prevBucket !== undefined) process.env.RELAY_S3_BUCKET = prevBucket
      if (prevMem !== undefined) process.env.RELAY_DEV_MEMORY = prevMem
    }

    // Simulate an S3 endpoint that returns 501 strictly on If-Match PUT (but supports If-None-Match)
    const relayKey = { keyId: 'YCAJE501', secret: 'YCP501secret' }
    const bucket = fakeS3({ [relayKey.keyId]: relayKey.secret })
    const customFetch: typeof fetch = async (input, init) => {
      const method = (init?.method ?? 'GET').toUpperCase()
      const headers = (init?.headers ?? {}) as Record<string, string>
      const hasIfMatch = Object.keys(headers).some(k => k.toLowerCase() === 'if-match')
      if (method === 'PUT' && hasIfMatch) return new Response('NotImplemented', { status: 501 })
      return bucket.fetch(input, init)
    }

    const store = createS3RelayStore({
      endpoint: YANDEX.endpoint,
      region: YANDEX.region,
      bucket: 'relay-501',
      keyId: relayKey.keyId,
      secret: relayKey.secret,
      prefix: 'share/'
    }, customFetch)

    const room: StoredRoom = {
      v: 1,
      ct: 'abcdefghijklmnopqrstuvwxyz0123456789',
      writeHash: serverSha256('w'),
      ownerHash: serverSha256('o'),
      createdAt: 1000,
      updatedAt: 1000
    }
    const created = await store.create('room_501_test_00001', room)
    // Trigger 501 on If-Match PUT -> falls back to plain PUT
    await store.put('room_501_test_00001', { ...room, updatedAt: 2000 }, created.etag)
    // Duplicate create MUST still fail with conflict (not silently overwrite!)
    await expect(store.create('room_501_test_00001', room)).rejects.toMatchObject({ reason: 'conflict' })
  })
})

describe('relayShareLink URL round-trip helper', () => {
  it('builds valid relay URLs', () => {
    const link = formatRelayShareLink('room_1234567890abcdef', 'a'.repeat(43), 'https://cerulean.test/', 'w'.repeat(32))
    expect(link).toBe(`https://cerulean.test/s/room_1234567890abcdef#k=${'a'.repeat(43)}&w=${'w'.repeat(32)}`)
  })
})
