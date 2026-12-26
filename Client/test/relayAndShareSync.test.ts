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
import { parseSharedPageText, toLocalRecId, toRoomRecId } from '~/domain/sharedPage'
import { createS3ShareTransport, fetchRelayRoom, fetchS3ShareRoom } from '~/domain/shareTransport'
import { newPage } from '~/domain/factory'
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

async function makeDevice(dbName = `share-test-${++dbSeq}`) {
  const pinia = createPinia()
  setActivePinia(pinia)
  const data = useDataStore(pinia)
  await data.init({ dbName })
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
  it('keeps moved values private and restores their links after a collaborator edit and reload', async () => {
    const owner = await makeDevice('private-move')
    const home = owner.data.createPage({ title: 'Дом', props: [
      { id: 'old-cost', name: 'Цена', type: 'number' },
      { id: 'private-note', name: 'Заметка', type: 'text' }
    ] })
    const room = owner.data.createPage({ title: 'Покупки', props: [{ id: 'cost', name: 'Цена', type: 'number' }] })
    const row = owner.data.addRecord({
      pageId: home.id, text: 'Чай', values: { 'old-cost': 50, 'private-note': 'Личное' }, links: [home.id]
    })
    await owner.data.prepareMove([row.id]).run({ page: room, create: false })
    owner.data.setBody({ kind: 'record', id: row.id }, {
      type: 'doc',
      content: [{ type: 'paragraph', content: [{ type: 'mention', attrs: { id: home.id, label: home.title } }] }]
    })
    expect(row.valueOrigins).toEqual({ cost: 'old-cost' })
    const { binding } = await owner.share.createRelayShare(room.id, { origin: RELAY_ORIGIN })
    const pulled = await fetchRelayRoom(binding.roomId, RELAY_ORIGIN)
    if (pulled.status !== 200) throw new Error('Expected 200')
    const payload = await decryptRoomPayload(pulled.ct, binding.encKey, binding.roomId)
    for (const hidden of ['old-cost', 'private-note', 'Личное', home.id, 'valueOrigins']) expect(payload).not.toContain(hidden)
    const { doc } = parseSharedPageText(payload)
    const editor = await makeDevice()
    const joined = await editor.share.joinRelayShare({ ...binding, doc, etag: pulled.etag })
    const remote = editor.data.recordsOf(joined.pageId)[0]!
    expect(remote.values).toEqual({ cost: 50 })
    editor.data.updateRecord(remote.id, { text: 'Зелёный чай', values: { cost: 70 } })
    await editor.share.syncPage(joined.pageId)
    await owner.on(() => owner.share.syncPage(room.id))
    const reopened = await makeDevice('private-move')
    const saved = reopened.data.records[row.id]!
    expect(saved).toMatchObject({
      text: 'Зелёный чай', values: { 'old-cost': 50, 'private-note': 'Личное', 'cost': 70 },
      valueOrigins: { cost: 'old-cost' }, links: [home.id], mentions: [home.id]
    })
    await reopened.data.prepareMove([row.id]).run({ page: reopened.data.pages[home.id]!, create: false })
    expect(saved.values['old-cost']).toBe(70)
  })

  it('only releases the winning owner link after a durable commit, including after a storage refusal', async () => {
    const first = await makeDevice('owner-link')
    const page = first.on(() => first.data.createPage({ title: 'План' }))
    await first.data.flush()
    const second = await makeDevice('owner-link')
    const publish = (device: typeof first) => device.on(() => device.share.createRelayShare(page.id, { origin: RELAY_ORIGIN }))
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const disk = vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementationOnce(() => {
      throw new DOMException('Full', 'QuotaExceededError')
    })
    const removed = vi.spyOn(relay, 'delete')
    await expect(publish(first)).rejects.toThrow()
    disk.mockRestore()
    expect(first.share.bindingOf(page.id)).toBeNull()
    expect(removed).toHaveBeenCalledTimes(1)

    const results = await Promise.allSettled([publish(first), publish(second)])
    const winners = results.flatMap(r => r.status === 'fulfilled' ? [r.value.binding.roomId] : [])
    expect(winners).toHaveLength(1)
    expect(removed).toHaveBeenCalledTimes(2)
    const reopened = await makeDevice('owner-link')
    expect(reopened.share.bindingOf(page.id)?.roomId === winners[0]).toBe(true)
    await reopened.on(() => reopened.share.revokeShare(page.id))
    expect((await relay.get(winners[0]!)).status).toBe(404)
  })

  it('pauses only this device after a failed revoke and keeps an independent copy on request', async () => {
    const phone = await makeDevice('paused-phone')
    const laptop = await makeDevice()
    for (const device of [phone, laptop]) {
      expect((await device.on(() => device.cloud.connect({ bucket: 'pause', ...PERSONAL_KEY }))).ok).toBe(true)
    }
    const page = phone.on(() => phone.data.createPage({ title: 'План' }))
    const record = phone.on(() => phone.data.addRecord({ pageId: page.id, text: 'Первая версия' }))
    const { binding } = await phone.on(() => phone.share.createRelayShare(page.id, { origin: RELAY_ORIGIN }))
    vi.spyOn(relay, 'delete').mockRejectedValueOnce(new Error('offline'))
    await expect(phone.on(() => phone.share.revokeShare(page.id))).rejects.toThrow()
    phone.on(() => phone.share.pauseShare(page.id))
    await phone.on(() => phone.cloud.roundTrip())
    await laptop.on(() => laptop.cloud.roundTrip())
    expect(laptop.share.bindingOf(page.id)?.role).toBe('owner')
    expect(laptop.share.isReadonly(page.id)).toBe(false)
    expect(laptop.data.livePages.filter(p => p.title === page.title)).toHaveLength(1)

    const reopened = await makeDevice('paused-phone')
    expect(reopened.share.stateOf(page.id)?.paused).toBe(true)
    const copy = await reopened.on(() => reopened.share.savePersonalCopy(page.id))
    expect(reopened.share.bindingOf(copy.pageId)).toBeNull()
    laptop.on(() => laptop.data.updateRecord(record.id, { text: 'Обновление' }))
    await laptop.on(() => laptop.share.syncPage(page.id))
    await reopened.on(() => reopened.share.syncPage(page.id))
    expect(reopened.data.records[record.id]?.text).toBe('Первая версия')
    reopened.on(() => reopened.share.resumeShare(page.id))
    await reopened.on(() => reopened.share.syncPage(page.id))
    expect(reopened.data.records[record.id]?.text).toBe('Обновление')
    expect(reopened.data.recordsOf(copy.pageId)[0]?.text).toBe('Первая версия')
    await laptop.on(() => laptop.share.revokeShare(page.id))
    expect((await relay.get(binding.roomId)).status).toBe(404)
  })

  it.each(['manual', 'expiry'])('keeps owner controls after %s Trash cleanup until revoke succeeds', async (mode) => {
    const db = `purge-${mode}`
    const owner = await makeDevice(db)
    const page = owner.on(() => owner.data.createPage({ title: 'План' }))
    const { binding } = await owner.on(() => owner.share.createRelayShare(page.id, { origin: RELAY_ORIGIN }))
    owner.on(() => owner.data.removePage(page.id))
    await owner.data.flush()
    if (mode === 'manual') {
      expect(await owner.on(() => owner.data.preparePurge('all')())).toBe(true)
    } else {
      vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 31 * 86400000)
    }
    const reopened = await makeDevice(db)
    await reopened.data.flush()
    expect(reopened.data.pages[page.id]).toBeUndefined()
    expect(reopened.data.shares[page.id]?.removedTitle).toBe('План')
    expect(reopened.share.sharedPageIds).not.toContain(page.id)
    vi.spyOn(relay, 'delete').mockRejectedValueOnce(new Error('offline'))
    await expect(reopened.on(() => reopened.share.revokeShare(page.id))).rejects.toThrow()
    expect(reopened.share.bindingOf(page.id)?.role).toBe('owner')
    await reopened.on(() => reopened.share.revokeShare(page.id))
    expect(reopened.share.bindingOf(page.id)).toBeNull()
    expect((await relay.get(binding.roomId)).status).toBe(404)
  })

  it('hands polling to the visible tab and releases a queued turn when hidden', async () => {
    const first = await makeDevice()
    const second = await makeDevice()
    for (const d of [first, second]) {
      const page = d.on(() => d.data.createPage({ title: 'План' }))
      await d.on(() => d.share.createRelayShare(page.id, { origin: RELAY_ORIGIN }))
      d.share.setActivePage(page.id)
    }
    let queue = Promise.resolve()
    const request = vi.fn((_name: string, _opts: unknown, run: () => Promise<void>) => {
      queue = queue.then(run)
      return queue
    })
    vi.useFakeTimers()
    vi.stubGlobal('navigator', { locks: { request } })
    vi.stubGlobal('window', new EventTarget())
    let finishFirst!: () => void
    const reads = vi.spyOn(relay, 'get').mockImplementationOnce(() => new Promise((resolve) => {
      finishFirst = () => resolve({ status: 404 })
    }))
    const show = (doc: EventTarget, state: string) => {
      vi.stubGlobal('document', Object.assign(doc, { visibilityState: state }))
      doc.dispatchEvent(new Event('visibilitychange'))
    }
    try {
      const a = new EventTarget()
      const b = new EventTarget()
      show(a, 'visible')
      first.share.start()
      show(b, 'visible')
      second.share.start()
      await vi.advanceTimersByTimeAsync(0)
      expect(reads).toHaveBeenCalledTimes(1)
      show(a, 'hidden')
      show(b, 'visible')
      await vi.advanceTimersByTimeAsync(5000)
      expect(reads).toHaveBeenCalledTimes(3)
      finishFirst()
      await vi.advanceTimersByTimeAsync(0)
      expect(first.share.stateOf(first.share.activePageId!)?.error).toBeNull()
      expect(reads.mock.calls[0]?.[0]).not.toBe(reads.mock.calls[1]?.[0])
      expect(reads.mock.calls[1]?.[0]).toBe(reads.mock.calls[2]?.[0])
      show(a, 'visible')
      show(a, 'hidden')
      show(b, 'hidden')
      await queue
      expect(reads).toHaveBeenCalledTimes(3)
    } finally {
      vi.useRealTimers()
    }
  })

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
      const partnerMilk = partner.data.recordsOf(joined.pageId).find(r => r.text === 'Молоко')!
      expect(partnerMilk.id).not.toBe(milkId)
      partner.data.toggleDone(partnerMilk.id)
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

    // A delayed editor PUT must not overwrite the owner's tombstone, even on a 501 response.
    const editor = createS3ShareTransport({ ...binding, role: 'editor' })
    const fetch = vi.spyOn(s3, 'fetch')
    fetch.mockResolvedValueOnce(new Response('NotImplemented', { status: 501 }))
    await expect(editor.push('stale', { ifMatch: pulled.etag })).rejects.toMatchObject({ reason: 'unsupported' })
    expect(fetch).toHaveBeenCalledTimes(1)
    await expect(editor.pull()).rejects.toMatchObject({ reason: 'revoked' })
  })

  it('rejects shared buckets that silently accept a stale version', async () => {
    const owner = await makeDevice()
    const page = owner.on(() => owner.data.createPage({ title: 'План' }))
    const bucket = { bucket: 'ignores-version', ...SHARED_KEY, ...YANDEX }
    vi.stubGlobal('fetch', (input: string, init?: RequestInit) => {
      if (init?.method === 'PUT' && new Headers(init.headers).has('If-Match')) return new Response(null, { status: 200 })
      return s3.fetch(input, init)
    })
    await expect(owner.on(() => owner.share.createS3Share(page.id, bucket))).rejects.toMatchObject({ reason: 'unsupported' })
    expect(owner.share.bindingOf(page.id)).toBeNull()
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

  it('isolates rejoined room from detached copy edits & purges across Phone, Laptop (Personal S3), and Partner via idPrefix', async () => {
    const partner = await makeDevice()
    const phone = await makeDevice()
    const laptop = await makeDevice()

    const personalForm = { bucket: 'josh-personal-rejoin', ...PERSONAL_KEY }
    expect((await phone.on(() => phone.cloud.connect(personalForm))).ok).toBe(true)
    expect((await laptop.on(() => laptop.cloud.connect(personalForm))).ok).toBe(true)

    // Partner owns Room X with Milk and Bread
    const { roomPageId } = partner.on(() => {
      const p = partner.data.createPage({ title: 'Семейные покупки' })
      partner.data.addRecord({ pageId: p.id, text: 'Молоко' })
      partner.data.addRecord({ pageId: p.id, text: 'Хлеб' })
      return { roomPageId: p.id }
    })
    const created = await partner.on(() => partner.share.createRelayShare(roomPageId, { origin: RELAY_ORIGIN }))
    const hash = parseRelayHash(new URL(created.editLink).hash)!
    const pull1 = await fetchRelayRoom(created.binding.roomId, RELAY_ORIGIN)
    if (pull1.status !== 200) throw new Error('Expected 200')
    const { doc: doc1 } = parseSharedPageText(await decryptRoomPayload(pull1.ct, hash.encKey, created.binding.roomId))

    // 1. Phone joins Room X and syncs to Laptop via Personal S3
    const firstJoin = await phone.on(() => phone.share.joinRelayShare({
      roomId: created.binding.roomId,
      encKey: hash.encKey,
      writeToken: hash.writeToken,
      origin: RELAY_ORIGIN,
      doc: doc1,
      etag: pull1.etag
    }))
    const firstPrefix = phone.share.bindingOf(firstJoin.pageId)?.idPrefix
    expect(firstPrefix).toMatch(/^s[A-Za-z0-9_-]+:$/)

    await phone.on(() => phone.cloud.roundTrip())
    await laptop.on(() => laptop.cloud.roundTrip())
    expect(laptop.share.bindingOf(firstJoin.pageId)?.idPrefix).toBe(firstPrefix)

    // 2. Phone detaches -> becomes personal copy P_copy -> edits Milk & permanently purges Bread
    phone.on(() => {
      phone.share.detachShare(firstJoin.pageId)
      const copyMilk = phone.data.recordsOf(firstJoin.pageId).find(r => r.text === 'Молоко')!
      const copyBread = phone.data.recordsOf(firstJoin.pageId).find(r => r.text === 'Хлеб')!
      phone.data.updateRecord(copyMilk.id, { text: 'Молоко (моя копия)' })
      phone.data.purgeRecords([copyBread.id])
    })
    await phone.on(() => phone.cloud.roundTrip())
    await laptop.on(() => laptop.cloud.roundTrip())

    // 3. Phone rejoins Room X -> receives a brand-new idPrefix completely disjoint from P_copy!
    const pull2 = await fetchRelayRoom(created.binding.roomId, RELAY_ORIGIN)
    if (pull2.status !== 200) throw new Error('Expected 200')
    const { doc: doc2 } = parseSharedPageText(await decryptRoomPayload(pull2.ct, hash.encKey, created.binding.roomId))
    const secondJoin = await phone.on(() => phone.share.joinRelayShare({
      roomId: created.binding.roomId,
      encKey: hash.encKey,
      writeToken: hash.writeToken,
      origin: RELAY_ORIGIN,
      doc: doc2,
      etag: pull2.etag
    }))
    const secondPrefix = phone.share.bindingOf(secondJoin.pageId)?.idPrefix
    expect(secondPrefix).toBeTruthy()
    expect(secondPrefix).not.toBe(firstPrefix)

    // Phone adds a new item on the rejoined page, syncs Personal S3 & Relay
    const yogurtId = phone.on(() => phone.data.addRecord({ pageId: secondJoin.pageId, text: 'Йогурт' }).id)
    expect(yogurtId.startsWith(secondPrefix!)).toBe(true)

    await phone.on(() => phone.share.syncPage(secondJoin.pageId))
    await phone.on(() => phone.cloud.roundTrip())
    await laptop.on(() => laptop.cloud.roundTrip())
    await laptop.on(() => laptop.share.syncPage(secondJoin.pageId))
    await partner.on(() => partner.share.syncPage(roomPageId))

    // Assertions:
    // a) Detached P_copy on BOTH Phone and Laptop stays edited and without purged Bread!
    expect(phone.data.recordsOf(firstJoin.pageId).map(r => r.text)).toEqual(['Молоко (моя копия)'])
    expect(laptop.data.recordsOf(firstJoin.pageId).map(r => r.text)).toEqual(['Молоко (моя копия)'])

    // b) Partner's Room X STILL has Milk and Bread intact (NOT deleted by P_copy purge!) + Phone's new Yogurt with canonical room ID
    const partnerRecs = partner.data.recordsOf(roomPageId)
    expect(partnerRecs.map(r => r.text).sort()).toEqual(['Йогурт', 'Молоко', 'Хлеб'])
    expect(partnerRecs.find(r => r.text === 'Йогурт')!.id.startsWith(secondPrefix!)).toBe(false)

    // c) Rejoined page on BOTH Phone and Laptop has all 3 live room items
    expect(phone.data.recordsOf(secondJoin.pageId).map(r => r.text).sort()).toEqual(['Йогурт', 'Молоко', 'Хлеб'])
    expect(laptop.data.recordsOf(secondJoin.pageId).map(r => r.text).sort()).toEqual(['Йогурт', 'Молоко', 'Хлеб'])

    // d) Partner edits Milk -> converges on BOTH Phone and Laptop!
    partner.on(() => {
      const m = partner.data.recordsOf(roomPageId).find(r => r.text === 'Молоко')!
      partner.data.updateRecord(m.id, { text: 'Молоко 3.2%' })
    })
    await partner.on(() => partner.share.syncPage(roomPageId))
    await phone.on(() => phone.share.syncPage(secondJoin.pageId))
    await laptop.on(() => laptop.share.syncPage(secondJoin.pageId))
    expect(phone.data.recordsOf(secondJoin.pageId).map(r => r.text).sort()).toEqual(['Йогурт', 'Молоко 3.2%', 'Хлеб'])
    expect(laptop.data.recordsOf(secondJoin.pageId).map(r => r.text).sort()).toEqual(['Йогурт', 'Молоко 3.2%', 'Хлеб'])
  })

  it.each(['viewer', 'editor'])('%s favorites stay personal and cannot replace a collaborator edit', async (role) => {
    const owner = await makeDevice()
    const viewer = await makeDevice()

    const { pageId, recId } = owner.on(() => {
      const p = owner.data.createPage({ title: 'Рецепт' })
      const r = owner.data.addRecord({ pageId: p.id, text: 'Мука 200 г' })
      return { pageId: p.id, recId: r.id }
    })
    const created = await owner.on(() => owner.share.createRelayShare(pageId, { origin: RELAY_ORIGIN }))
    const viewHash = parseRelayHash(new URL(role === 'editor' ? created.editLink : created.viewLink).hash)!
    const pulled = await fetchRelayRoom(created.binding.roomId, RELAY_ORIGIN)
    if (pulled.status !== 200) throw new Error('Expected 200')
    const { doc } = parseSharedPageText(await decryptRoomPayload(pulled.ct, viewHash.encKey, created.binding.roomId))

    const joined = await viewer.on(() => viewer.share.joinRelayShare({
      roomId: created.binding.roomId,
      encKey: viewHash.encKey,
      writeToken: viewHash.writeToken,
      origin: RELAY_ORIGIN,
      doc,
      etag: pulled.etag
    }))

    const laptop = await makeDevice()
    for (const device of [viewer, laptop]) {
      expect((await device.on(() => device.cloud.connect({ bucket: 'favorites', ...PERSONAL_KEY }))).ok).toBe(true)
    }
    await viewer.on(() => viewer.cloud.roundTrip())
    await laptop.on(() => laptop.cloud.roundTrip())
    await laptop.on(() => laptop.share.syncPage(joined.pageId))
    const puts = vi.spyOn(relay, 'put')
    const viewerRecId = viewer.data.recordsOf(joined.pageId)[0]!.id
    const ahead = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 60_000)
    viewer.on(() => viewer.data.toggleFavorite({ kind: 'record', id: viewerRecId }))
    ahead.mockRestore()
    await viewer.on(() => viewer.share.syncPage(joined.pageId))
    await viewer.on(() => viewer.cloud.roundTrip())
    expect(puts).not.toHaveBeenCalled()

    // Owner updates the record at normal clock time (earlier than viewer's skewed updatedAt!)
    owner.on(() => owner.data.updateRecord(recId, { text: 'Мука 250 г' }))
    await owner.on(() => owner.share.syncPage(pageId))

    // Laptop gets fresh text before receiving the phone's later favorite with stale text.
    await laptop.on(() => laptop.share.syncPage(joined.pageId))
    await laptop.on(() => laptop.cloud.roundTrip())
    expect(laptop.data.records[viewerRecId]?.text).toBe('Мука 250 г')
    expect(laptop.data.records[viewerRecId]?.favorite).toBe(viewer.data.records[viewerRecId]?.favorite)
    await laptop.on(() => laptop.share.syncPage(joined.pageId))

    // Phone gets the same edit after setting its favorite.
    await viewer.on(() => viewer.share.syncPage(joined.pageId))
    const after = viewer.data.records[viewerRecId]!
    expect(after.text).toBe('Мука 250 г')
    expect(after.favorite).not.toBeNull()
    await viewer.on(() => viewer.share.syncPage(joined.pageId))
    await viewer.on(() => viewer.cloud.roundTrip())
    await laptop.on(() => laptop.cloud.roundTrip())
    expect(laptop.data.records[viewerRecId]?.text).toBe('Мука 250 г')
    expect(laptop.data.records[viewerRecId]?.favorite).toBe(after.favorite)
    expect(puts).toHaveBeenCalledTimes(1)
    if (role === 'editor') {
      viewer.on(() => viewer.data.updateRecord(viewerRecId, { text: 'Мука 300 г' }))
      await viewer.on(() => viewer.share.syncPage(joined.pageId))
      await owner.on(() => owner.share.syncPage(pageId))
      expect(owner.data.records[recId]?.text).toBe('Мука 300 г')
      expect(owner.data.records[recId]?.favorite).toBeNull()
    }
  })
})

describe('sync error resilience (413 tooLarge suppression, 403 auth auto-poll halt, sticky error protection)', () => {
  it('suppresses repeating 413 PUTs until local doc changes and halts auto-poll on 403 auth', async () => {
    const owner = await makeDevice()
    const shopId = owner.on(() => {
      const p = owner.data.createPage({ title: 'Большая страница' })
      owner.data.addRecord({ pageId: p.id, text: 'Пункт 1' })
      return p.id
    })
    await owner.on(() => owner.share.createRelayShare(shopId, { origin: RELAY_ORIGIN }))

    // Wrap current fetch to count PUTs and inject 413 -> transient 500 -> 403
    const baseFetch = globalThis.fetch
    let mode: 'normal' | '413' | '500' | '403' = '413'
    let putCalls = 0
    let anyCalls = 0
    vi.stubGlobal('fetch', (async (input: RequestInfo | URL, init?: RequestInit) => {
      anyCalls++
      const method = (init?.method ?? 'GET').toUpperCase()
      if (mode === '413' && method === 'PUT') {
        putCalls++
        return Response.json({ code: 'payload_too_large' }, { status: 413 })
      }
      if (mode === '500') return Response.json({ code: 'storage_error' }, { status: 500 })
      if (mode === '403') return Response.json({ code: 'forbidden' }, { status: 403 })
      return baseFetch(input, init)
    }) as typeof fetch)

    // 1. Trigger a local edit -> first sync attempts PUT and records tooLarge
    owner.on(() => owner.data.addRecord({ pageId: shopId, text: 'Пункт 2' }))
    await owner.on(() => owner.share.syncPage(shopId))
    expect(putCalls).toBe(1)
    expect(owner.share.stateOf(shopId)?.error).toBe('tooLarge')

    // 2. Second automatic poll with unchanged doc MUST NOT repeat the 413 PUT
    await owner.on(() => owner.share.syncPage(shopId))
    expect(putCalls).toBe(1)
    expect(owner.share.stateOf(shopId)?.error).toBe('tooLarge')

    // 3. Transient network 500s must NOT overwrite sticky tooLarge with reach
    mode = '500'
    for (let i = 0; i < 4; i++) await owner.on(() => owner.share.syncPage(shopId))
    expect(owner.share.stateOf(shopId)?.error).toBe('tooLarge')

    // 4. Local edit changes docHash -> retries PUT cleanly when server accepts
    mode = 'normal'
    owner.on(() => owner.data.addRecord({ pageId: shopId, text: 'Пункт 3' }))
    await owner.on(() => owner.share.syncPage(shopId))
    expect(owner.share.stateOf(shopId)?.error).toBeNull()

    // 5. 403 auth halts automatic polling until manual sync
    mode = '403'
    await owner.on(() => owner.share.syncPage(shopId))
    expect(owner.share.stateOf(shopId)?.error).toBe('auth')
    const callsAfterAuth = anyCalls
    await owner.on(() => owner.share.syncPage(shopId))
    expect(anyCalls).toBe(callsAfterAuth) // Zero automatic requests while auth error is active!

    // Manual retry clears gate and resumes
    mode = 'normal'
    await owner.on(() => owner.share.syncPage(shopId, { manual: true }))
    expect(anyCalls).toBeGreaterThan(callsAfterAuth)
    expect(owner.share.stateOf(shopId)?.error).toBeNull()
  })
})

describe('relayStorage hardening (501 split, NoSuchBucket, 403 fallback & fail-closed env)', () => {
  it('fails closed when NODE_ENV is unset or the relay bucket refuses conditional writes', async () => {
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
    let unsupported = true
    const customFetch: typeof fetch = async (input, init) => {
      const method = (init?.method ?? 'GET').toUpperCase()
      const headers = (init?.headers ?? {}) as Record<string, string>
      const hasIfMatch = Object.keys(headers).some(k => k.toLowerCase() === 'if-match')
      if (method === 'PUT' && unsupported && hasIfMatch) return new Response('NotImplemented', { status: 501 })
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
    await expect(store.create('room_501_test_00001', room)).rejects.toMatchObject({ reason: 'unsupported' })
    expect((await store.get('room_501_test_00001')).status).toBe(404)
    unsupported = false
    const created = await store.create('room_501_test_00001', room)
    unsupported = true
    await expect(store.put('room_501_test_00001', { ...room, updatedAt: 2000 }, created.etag)).rejects.toMatchObject({ reason: 'unsupported' })
    expect(await store.get('room_501_test_00001')).toMatchObject({ status: 200, etag: created.etag })
    unsupported = false
    await expect(store.create('room_501_test_00001', room)).rejects.toMatchObject({ reason: 'conflict' })
  })

  it('classifies S3 404 NoSuchBucket as reach and 403 on create as auth, never conflict', async () => {
    const noSuchBucketXml = '<?xml version="1.0"?><Error><Code>NoSuchBucket</Code></Error>'
    const missingBucketStore = createS3RelayStore({
      endpoint: YANDEX.endpoint,
      region: YANDEX.region,
      bucket: 'missing-bucket',
      keyId: 'YCAJEmiss',
      secret: 'YCPmisssecret',
      prefix: 'share/'
    }, async () => new Response(noSuchBucketXml, { status: 404 }))

    await expect(missingBucketStore.get('room_missing_bucket1')).rejects.toMatchObject({ reason: 'reach', status: 502 })
    await expect(missingBucketStore.delete('room_missing_bucket1')).rejects.toMatchObject({ reason: 'reach', status: 502 })

    const authFailStore = createS3RelayStore({
      endpoint: YANDEX.endpoint,
      region: YANDEX.region,
      bucket: 'denied-bucket',
      keyId: 'YCAJEdeny',
      secret: 'YCPdenysecret',
      prefix: 'share/'
    }, async () => new Response('AccessDenied', { status: 403 }))
    const room: StoredRoom = {
      v: 1,
      ct: 'abcdefghijklmnopqrstuvwxyz0123456789',
      writeHash: serverSha256('w'),
      ownerHash: serverSha256('o'),
      createdAt: 1000,
      updatedAt: 1000
    }
    await expect(authFailStore.create('room_denied_0000001', room)).rejects.toMatchObject({ reason: 'auth', status: 502 })
  })
})

describe('relayShareLink URL round-trip helper', () => {
  it('builds valid relay URLs', () => {
    const link = formatRelayShareLink('room_1234567890abcdef', 'a'.repeat(43), 'https://cerulean.test/', 'w'.repeat(32))
    expect(link).toBe(`https://cerulean.test/s/room_1234567890abcdef#k=${'a'.repeat(43)}&w=${'w'.repeat(32)}`)
  })
})

describe('Round 2 regression invariants (bijective idPrefix, viewer tombstone floor, read-only store guards, upgrade & coalescing)', () => {
  it('round-trips unprefixed records moved from Inbox onto a joined idPrefix page across Phone, Laptop (Personal S3), and Partner without duplicates, clones, or resurrection', async () => {
    // Pure bijection sanity check for both prefixed and unprefixed IDs
    const P = 'sABCD1234:'
    expect(toLocalRecId(toRoomRecId(`${P}r_born`, P), P)).toBe(`${P}r_born`)
    expect(toLocalRecId(toRoomRecId('r_inbox_1', P), P)).toBe('r_inbox_1')
    expect(toRoomRecId(toLocalRecId('r_born', P), P)).toBe('r_born')
    expect(toRoomRecId(toLocalRecId(`~${P}r_inbox_1`, P), P)).toBe(`~${P}r_inbox_1`)

    const partner = await makeDevice()
    const phone = await makeDevice()
    const laptop = await makeDevice()

    const personalForm = { bucket: 'josh-personal-bijection', ...PERSONAL_KEY }
    expect((await phone.on(() => phone.cloud.connect(personalForm))).ok).toBe(true)
    expect((await laptop.on(() => laptop.cloud.connect(personalForm))).ok).toBe(true)

    const partnerPageId = partner.on(() => {
      const p = partner.data.createPage({ title: 'Общий список' })
      partner.data.addRecord({ pageId: p.id, text: 'Молоко' })
      return p.id
    })
    const created = await partner.on(() => partner.share.createRelayShare(partnerPageId, { origin: RELAY_ORIGIN }))
    const hash = parseRelayHash(new URL(created.editLink).hash)!
    const pulled = await fetchRelayRoom(created.binding.roomId, RELAY_ORIGIN)
    if (pulled.status !== 200) throw new Error('Expected 200')
    const { doc } = parseSharedPageText(await decryptRoomPayload(pulled.ct, hash.encKey, created.binding.roomId))

    // Phone joins (gets idPrefix) and creates private «Дом»; syncs Personal S3 to Laptop
    const joined = await phone.on(() => phone.share.joinRelayShare({
      roomId: created.binding.roomId,
      encKey: hash.encKey,
      writeToken: hash.writeToken,
      origin: RELAY_ORIGIN,
      doc,
      etag: pulled.etag
    }))
    const homeId = phone.on(() => phone.data.createPage({ title: 'Дом' }).id)
    const idPrefix = phone.share.bindingOf(joined.pageId)!.idPrefix!
    expect(idPrefix).toBeTruthy()

    await phone.on(() => phone.cloud.roundTrip())
    await laptop.on(() => laptop.cloud.roundTrip())
    await laptop.on(() => laptop.share.syncPage(joined.pageId))

    // 1. Phone creates unprefixed «Авокадо» in Входящие and moves it onto the joined page
    const { avocadoId, syrkiId } = phone.on(() => {
      const inbox = phone.data.inbox!
      const avo = phone.data.addRecord({ pageId: inbox.id, text: 'Авокадо' })
      const syr = phone.data.addRecord({ pageId: inbox.id, text: 'Сырки' })
      expect(avo.id.startsWith(idPrefix)).toBe(false)
      phone.data.updateRecord(avo.id, { pageId: joined.pageId })
      phone.data.updateRecord(syr.id, { pageId: joined.pageId })
      return { avocadoId: avo.id, syrkiId: syr.id }
    })

    // Phone pushes Relay AND Personal S3; Laptop pulls Relay FIRST (before Personal S3!), then Personal S3
    await phone.on(() => phone.share.syncPage(joined.pageId))
    await phone.on(() => phone.cloud.roundTrip())
    await laptop.on(() => laptop.share.syncPage(joined.pageId))
    await laptop.on(() => laptop.cloud.roundTrip())
    await partner.on(() => partner.share.syncPage(partnerPageId))

    // Zero duplicates on Phone, Laptop, and Partner; Laptop decoded the exact original unprefixed local ID!
    expect(phone.data.recordsOf(joined.pageId).map(r => r.text).sort()).toEqual(['Авокадо', 'Молоко', 'Сырки'])
    expect(laptop.data.recordsOf(joined.pageId).map(r => r.text).sort()).toEqual(['Авокадо', 'Молоко', 'Сырки'])
    expect(laptop.data.storedRecords[avocadoId]?.pageId).toBe(joined.pageId)
    expect(partner.data.recordsOf(partnerPageId).map(r => r.text).sort()).toEqual(['Авокадо', 'Молоко', 'Сырки'])

    // 2. Phone moves unprefixed «Авокадо» OUT to private «Дом» -> Partner drops it, Phone & Laptop keep ONE copy on «Дом»
    phone.on(() => phone.data.updateRecord(avocadoId, { pageId: homeId }))
    await phone.on(() => phone.share.syncPage(joined.pageId))
    await phone.on(() => phone.cloud.roundTrip())
    await laptop.on(() => laptop.share.syncPage(joined.pageId))
    await laptop.on(() => laptop.cloud.roundTrip())
    await partner.on(() => partner.share.syncPage(partnerPageId))

    expect(partner.data.recordsOf(partnerPageId).map(r => r.text).sort()).toEqual(['Молоко', 'Сырки'])
    expect(phone.data.recordsOf(joined.pageId).map(r => r.text).sort()).toEqual(['Молоко', 'Сырки'])
    expect(laptop.data.recordsOf(joined.pageId).map(r => r.text).sort()).toEqual(['Молоко', 'Сырки'])
    expect(phone.data.recordsOf(homeId).map(r => r.text)).toEqual(['Авокадо'])
    expect(laptop.data.recordsOf(homeId).map(r => r.text)).toEqual(['Авокадо'])

    // 3. Phone permanently purges unprefixed «Сырки» -> room tombstone removes it on Partner without resurrection
    phone.on(() => phone.data.purgeRecords([syrkiId]))
    await phone.on(() => phone.share.syncPage(joined.pageId))
    await partner.on(() => partner.share.syncPage(partnerPageId))
    await phone.on(() => phone.share.syncPage(joined.pageId))

    expect(partner.data.recordsOf(partnerPageId).map(r => r.text)).toEqual(['Молоко'])
    expect(phone.data.recordsOf(joined.pageId).map(r => r.text)).toEqual(['Молоко'])
  })

  it('stamps viewer drop tombstone at max(roomAt, localUpdatedAt) and propagates via Personal S3 without resurrection', async () => {
    const owner = await makeDevice()
    const viewerPhone = await makeDevice()
    const viewerLaptop = await makeDevice()

    const personalForm = { bucket: 'viewer-personal-drop', ...PERSONAL_KEY }
    expect((await viewerPhone.on(() => viewerPhone.cloud.connect(personalForm))).ok).toBe(true)
    expect((await viewerLaptop.on(() => viewerLaptop.cloud.connect(personalForm))).ok).toBe(true)

    const { pageId, cheeseId } = owner.on(() => {
      const p = owner.data.createPage({ title: 'Рецепт' })
      const cheese = owner.data.addRecord({ pageId: p.id, text: 'Сыр' })
      owner.data.addRecord({ pageId: p.id, text: 'Масло' })
      return { pageId: p.id, cheeseId: cheese.id }
    })
    const created = await owner.on(() => owner.share.createRelayShare(pageId, { origin: RELAY_ORIGIN }))
    const viewHash = parseRelayHash(new URL(created.viewLink).hash)!
    const pulled = await fetchRelayRoom(created.binding.roomId, RELAY_ORIGIN)
    if (pulled.status !== 200) throw new Error('Expected 200')
    const { doc } = parseSharedPageText(await decryptRoomPayload(pulled.ct, viewHash.encKey, created.binding.roomId))

    const joined = await viewerPhone.on(() => viewerPhone.share.joinRelayShare({
      roomId: created.binding.roomId,
      encKey: viewHash.encKey,
      origin: RELAY_ORIGIN,
      doc,
      etag: pulled.etag
    }))

    // Viewer Phone has a higher local updatedAt on «Сыр» (clock skew / earlier bookmark) synced to Personal S3 & Laptop
    const viewerCheeseId = viewerPhone.data.recordsOf(joined.pageId).find(r => r.text === 'Сыр')!.id
    const skewedStamp = Date.now() + 120_000
    const skewSpy = vi.spyOn(Date, 'now').mockReturnValue(skewedStamp)
    viewerPhone.on(() => viewerPhone.data.toggleFavorite({ kind: 'record', id: viewerCheeseId }))
    skewSpy.mockRestore()
    await viewerPhone.on(() => viewerPhone.data.flush())
    await viewerPhone.on(() => viewerPhone.cloud.roundTrip())
    await viewerLaptop.on(() => viewerLaptop.cloud.roundTrip())
    expect(viewerLaptop.data.recordsOf(joined.pageId).map(r => r.text).sort()).toEqual(['Масло', 'Сыр'])

    // Owner permanently purges «Сыр» at normal clock time (< skewedStamp) and pushes Relay
    owner.on(() => owner.data.purgeRecords([cheeseId]))
    await owner.on(() => owner.share.syncPage(pageId))

    // Viewer Phone pulls Relay -> drops «Сыр» with tombstone >= skewedStamp -> syncs Personal S3 -> Laptop syncs Personal S3
    await viewerPhone.on(() => viewerPhone.share.syncPage(joined.pageId))
    expect(viewerPhone.data.recordsOf(joined.pageId).map(r => r.text)).toEqual(['Масло'])
    expect(viewerPhone.data.gone.records[viewerCheeseId]).toBeGreaterThanOrEqual(skewedStamp)

    await viewerPhone.on(() => viewerPhone.cloud.roundTrip())
    await viewerLaptop.on(() => viewerLaptop.cloud.roundTrip())

    // Neither Phone nor Laptop resurrects «Сыр»!
    expect(viewerPhone.data.recordsOf(joined.pageId).map(r => r.text)).toEqual(['Масло'])
    expect(viewerLaptop.data.recordsOf(joined.pageId).map(r => r.text)).toEqual(['Масло'])
  })

  it('blocks byTitle moves and Trash restore/purge on live read-only shared pages', async () => {
    const owner = await makeDevice()
    const viewer = await makeDevice()

    const { pageId, softDeletedId, hiddenId } = owner.on(() => {
      const p = owner.data.createPage({ title: 'Семейные покупки' })
      owner.data.addRecord({ pageId: p.id, text: 'Яблоки' })
      const goneRec = owner.data.addRecord({ pageId: p.id, text: 'Удалённый сыр' })
      const hidden = owner.data.addRecord({ pageId: p.id, text: 'Текст до публикации', note: 'Личная заметка' })
      owner.data.addRecord({ pageId: p.id, parentId: hidden.id, text: 'Личный подпункт' })
      owner.data.setBody({ kind: 'page', id: p.id }, {
        type: 'doc',
        content: [{ type: 'paragraph', content: [{ type: 'mention', attrs: { id: hidden.id, label: 'Текст до публикации' } }] }]
      })
      owner.data.removeRecords([hidden.id])
      return { pageId: p.id, softDeletedId: goneRec.id, hiddenId: hidden.id }
    })
    const created = await owner.on(() => owner.share.createRelayShare(pageId, { origin: RELAY_ORIGIN }))
    const viewHash = parseRelayHash(new URL(created.viewLink).hash)!
    const pulled = await fetchRelayRoom(created.binding.roomId, RELAY_ORIGIN)
    if (pulled.status !== 200) throw new Error('Expected 200')
    const { doc } = parseSharedPageText(await decryptRoomPayload(pulled.ct, viewHash.encKey, created.binding.roomId))

    const joined = await viewer.on(() => viewer.share.joinRelayShare({
      roomId: created.binding.roomId,
      encKey: viewHash.encKey,
      origin: RELAY_ORIGIN,
      doc,
      etag: pulled.etag
    }))
    for (const text of ['Текст до публикации', 'Личная заметка', 'Личный подпункт']) expect(JSON.stringify(doc)).not.toContain(text)
    owner.on(() => {
      owner.data.purgeRecords([hiddenId])
      owner.data.removeRecords([softDeletedId])
    })
    await owner.on(() => owner.share.syncPage(pageId))
    await viewer.on(() => viewer.share.syncPage(joined.pageId))
    const localRecords = Object.values(viewer.data.records).filter(row => row.pageId === joined.pageId)
    expect(localRecords.map(row => row.text).sort()).toEqual(['Удалённый сыр', 'Яблоки'])
    const readonlyPage = viewer.data.pages[joined.pageId]!
    expect(JSON.stringify(readonlyPage.body)).not.toContain('Текст до публикации')

    // 1. Direct move into a read-only shared page is refused ('missing')
    const kefirId = viewer.on(() => viewer.data.addRecord({ pageId: viewer.data.inbox!.id, text: 'Кефир' }).id)
    const directRes = await viewer.on(() => viewer.data.prepareMove([kefirId]).run({ page: readonlyPage, create: false }))
    expect(directRes).toBe('missing')
    expect(viewer.data.records[kefirId]?.pageId).toBe(viewer.data.inbox!.id)

    // 2. byTitle + create MUST create a new writable page instead of routing into the read-only shared page
    const byTitleRes = await viewer.on(() => viewer.data.prepareMove([kefirId]).run({
      page: newPage({ title: 'Семейные покупки' }),
      create: true,
      byTitle: true
    }))
    expect(typeof byTitleRes).toBe('object')
    expect(viewer.data.records[kefirId]?.pageId).not.toBe(joined.pageId)
    expect(viewer.data.recordsOf(joined.pageId).map(r => r.text)).toEqual(['Яблоки'])

    // 3. Soft-deleted records on a live read-only shared page stay hidden from Trash and immune to restore/purge
    const viewerDeletedId = `${viewer.share.bindingOf(joined.pageId)!.idPrefix!}${softDeletedId}`
    expect(viewer.data.storedRecords[viewerDeletedId]?.deletedAt).not.toBeNull()
    expect(viewer.data.trash.some(item => item.kind === 'record' && item.rec.id === viewerDeletedId)).toBe(false)

    viewer.on(() => viewer.data.restoreRecords([viewerDeletedId]))
    expect(viewer.data.storedRecords[viewerDeletedId]?.deletedAt).not.toBeNull()

    const purgeAll = viewer.on(() => viewer.data.preparePurge('all'))
    await viewer.on(() => purgeAll())
    expect(viewer.data.storedRecords[viewerDeletedId]).toBeDefined()

    owner.on(() => owner.data.restoreRecords([softDeletedId]))
    await owner.on(() => owner.share.syncPage(pageId))
    await viewer.on(() => viewer.share.syncPage(joined.pageId))
    expect(viewer.data.records[viewerDeletedId]?.deletedAt).toBeNull()

    // 4. Viewer can still delete & restore/purge their own copy of the shared page itself
    viewer.on(() => viewer.data.removePage(joined.pageId))
    expect(viewer.data.trash.some(item => item.kind === 'page' && item.page.id === joined.pageId)).toBe(true)
  })

  it('pre-reconciles remote room before upgrading viewer -> editor, clears sibling shareState on binding change, and preserves manual flag across coalesced reruns', async () => {
    const owner = await makeDevice()
    const userPhone = await makeDevice()
    const userLaptop = await makeDevice()

    const personalForm = { bucket: 'upgrade-personal-s3', ...PERSONAL_KEY }
    expect((await userPhone.on(() => userPhone.cloud.connect(personalForm))).ok).toBe(true)
    expect((await userLaptop.on(() => userLaptop.cloud.connect(personalForm))).ok).toBe(true)

    const { pageId, breadId } = owner.on(() => {
      const p = owner.data.createPage({ title: 'Пекарня' })
      const b = owner.data.addRecord({ pageId: p.id, text: 'Хлеб' })
      return { pageId: p.id, breadId: b.id }
    })
    const created = await owner.on(() => owner.share.createRelayShare(pageId, { origin: RELAY_ORIGIN }))
    const viewHash = parseRelayHash(new URL(created.viewLink).hash)!
    const editHash = parseRelayHash(new URL(created.editLink).hash)!

    const pull1 = await fetchRelayRoom(created.binding.roomId, RELAY_ORIGIN)
    if (pull1.status !== 200) throw new Error('Expected 200')
    const { doc: doc1 } = parseSharedPageText(await decryptRoomPayload(pull1.ct, viewHash.encKey, created.binding.roomId))

    // User Phone joins as viewer and syncs binding to Laptop via Personal S3
    const joined = await userPhone.on(() => userPhone.share.joinRelayShare({
      roomId: created.binding.roomId,
      encKey: viewHash.encKey,
      origin: RELAY_ORIGIN,
      doc: doc1,
      etag: pull1.etag
    }))
    await userPhone.on(() => userPhone.cloud.roundTrip())
    await userLaptop.on(() => userLaptop.cloud.roundTrip())
    // Simulate a sticky auth error on Laptop while it was a viewer
    userLaptop.on(() => userLaptop.data.patchShareState(joined.pageId, { error: 'auth' }))
    expect(userLaptop.share.stateOf(joined.pageId)?.error).toBe('auth')

    // Viewer Phone has a higher skewed updatedAt on old «Хлеб», while Owner updates it to «Хлеб бородинский»
    const viewerBreadId = userPhone.data.recordsOf(joined.pageId)[0]!.id
    const skewSpy = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 90_000)
    userPhone.on(() => userPhone.data.toggleFavorite({ kind: 'record', id: viewerBreadId }))
    skewSpy.mockRestore()
    await userPhone.on(() => userPhone.data.flush())
    owner.on(() => owner.data.updateRecord(breadId, { text: 'Хлеб бородинский' }))
    await owner.on(() => owner.share.syncPage(pageId))

    // User Phone opens edit link directly on /s/[id] -> calls upgradeShare WITHOUT pre-fetched remote
    const currentBinding = userPhone.share.bindingOf(joined.pageId)!
    expect(currentBinding.kind).toBe('relay')
    if (currentBinding.kind !== 'relay') throw new Error('Expected relay binding')
    const upgraded = await userPhone.on(() => userPhone.share.upgradeShare(joined.pageId, {
      ...currentBinding,
      writeToken: editHash.writeToken,
      role: 'editor'
    }))
    expect(upgraded).toBe(true)
    expect(userPhone.data.records[viewerBreadId]?.text).toBe('Хлеб бородинский')

    // Syncing back MUST NOT clobber Owner's «Хлеб бородинский»
    await userPhone.on(() => userPhone.share.syncPage(joined.pageId, { manual: true }))
    await owner.on(() => owner.share.syncPage(pageId))
    expect(owner.data.records[breadId]?.text).toBe('Хлеб бородинский')

    // Personal S3 propagates the role upgrade to Laptop and resets Laptop's stale `auth` shareState!
    await userPhone.on(() => userPhone.cloud.roundTrip())
    await userLaptop.on(() => userLaptop.cloud.roundTrip())
    expect(userLaptop.share.bindingOf(joined.pageId)?.role).toBe('editor')
    expect(userLaptop.share.stateOf(joined.pageId)?.error ?? null).toBeNull()

    // Coalesced `manual: true` rerun: while a sync is in flight and returns 403 auth, a queued manual sync MUST still run!
    const baseFetch = globalThis.fetch
    let releaseFirst!: () => void
    const firstBlocked = new Promise<void>((resolve) => {
      releaseFirst = resolve
    })
    let getCount = 0
    vi.stubGlobal('fetch', (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url.includes(`/api/share/${created.binding.roomId}`)) {
        getCount++
        if (getCount === 1) {
          await firstBlocked
          return Response.json({ code: 'forbidden' }, { status: 403 })
        }
      }
      return baseFetch(input, init)
    }) as typeof fetch)

    const pAuto = userPhone.on(() => userPhone.share.syncPage(joined.pageId))
    const pManual = userPhone.on(() => userPhone.share.syncPage(joined.pageId, { manual: true }))
    releaseFirst()
    await Promise.all([pAuto, pManual])

    // Both the blocked 403 pass AND the coalesced manual retry executed, clearing the transient auth error!
    expect(getCount).toBeGreaterThanOrEqual(2)
    expect(userPhone.share.stateOf(joined.pageId)?.error).toBeNull()
  })
})

describe('UI-configurable default Shared S3 bucket & /api/share/status detection', () => {
  it('saves default Shared S3 after probing, syncs Phone <-> Laptop via Personal S3, excludes from manual JSON export, survives importSnapshot, clears on wipe, and propagates removal tombstones', async () => {
    const phone = await makeDevice()
    const laptop = await makeDevice()

    const personalForm = { bucket: 'josh-personal-default-s3', ...PERSONAL_KEY }
    expect((await phone.on(() => phone.cloud.connect(personalForm))).ok).toBe(true)
    expect((await laptop.on(() => laptop.cloud.connect(personalForm))).ok).toBe(true)

    // 1. Phone saves a dedicated default Shared S3 bucket (with whitespace & https:// endpoint normalization)
    const saved = await phone.on(() => phone.share.saveDefaultS3({
      bucket: '  shared-family-bucket  ',
      keyId: ` ${SHARED_KEY.keyId} `,
      secret: ` ${SHARED_KEY.secret} `,
      endpoint: `https://${YANDEX.endpoint}/`,
      region: YANDEX.region
    }))
    expect(saved.bucket).toBe('shared-family-bucket')
    expect(saved.endpoint).toBe(YANDEX.endpoint)
    expect(phone.share.defaultS3?.bucket).toBe('shared-family-bucket')

    // 2. Manual JSON backup MUST NOT leak default Shared S3 credentials
    const manualJson = toJSON(phone.data.snapshot())
    expect(manualJson).not.toContain('shared-family-bucket')
    expect(manualJson).not.toContain(SHARED_KEY.keyId)
    expect(manualJson).not.toContain(SHARED_KEY.secret)

    // 3. Personal S3 sync delivers default Shared S3 automatically to Laptop!
    await phone.on(() => phone.cloud.roundTrip())
    await laptop.on(() => laptop.cloud.roundTrip())
    expect(laptop.share.defaultS3).toEqual(saved)

    // 4. Laptop can create a shared page in 1 tap from defaultS3, and Phone's remember=false leaves default unchanged
    const pageId = laptop.on(() => {
      const p = laptop.data.createPage({ title: 'Дача' })
      laptop.data.addRecord({ pageId: p.id, text: 'Уголь' })
      return p.id
    })
    const created = await laptop.on(() => laptop.share.createS3Share(pageId, laptop.share.defaultS3!, { remember: false }))
    expect(created.binding.kind).toBe('s3')
    expect(created.binding.s3.bucket).toBe('shared-family-bucket')

    // 5. Restoring a manual snapshot preserves default Shared S3
    const snap = JSON.parse(manualJson)
    await phone.on(() => phone.data.importSnapshot(snap))
    expect(phone.share.defaultS3?.bucket).toBe('shared-family-bucket')

    // 6. Removing default Shared S3 propagates null tombstone to Laptop, and undo restores it cleanly
    const undo = phone.on(() => phone.share.clearDefaultS3())
    expect(phone.share.defaultS3).toBeNull()
    await phone.on(() => phone.cloud.roundTrip())
    await laptop.on(() => laptop.cloud.roundTrip())
    expect(laptop.share.defaultS3).toBeNull()

    phone.on(() => undo())
    expect(phone.share.defaultS3?.bucket).toBe('shared-family-bucket')
    await phone.on(() => phone.cloud.roundTrip())
    await laptop.on(() => laptop.cloud.roundTrip())
    expect(laptop.share.defaultS3?.bucket).toBe('shared-family-bucket')

    // 6b. Scheme-only endpoint falls back to YANDEX.endpoint, and stale undo does NOT overwrite a newer bucket
    const staleUndo = phone.on(() => phone.share.clearDefaultS3())
    const newer = await phone.on(() => phone.share.saveDefaultS3({
      bucket: 'second-shared-bucket',
      keyId: SHARED_KEY.keyId,
      secret: SHARED_KEY.secret,
      endpoint: 'https://',
      region: YANDEX.region
    }))
    expect(newer.endpoint).toBe(YANDEX.endpoint)
    phone.on(() => staleUndo())
    expect(phone.share.defaultS3?.bucket).toBe('second-shared-bucket')

    // 7. Full wipe clears default Shared S3 locally
    await phone.on(() => phone.data.wipe())
    expect(phone.share.defaultS3).toBeNull()
  })

  it('remembers Shared S3 bucket when createS3Share is called with remember: true and tracks relayStatus via probeRelayStatus and 503 fallback', async () => {
    const device = await makeDevice()
    const shopId = device.on(() => {
      const p = device.data.createPage({ title: 'Событие' })
      device.data.addRecord({ pageId: p.id, text: 'Торт' })
      return p.id
    })

    // Probe /api/share/status -> unconfigured vs ready vs transient-503 vs offline
    const baseFetch = globalThis.fetch
    let statusMode: 'unconfigured' | 'ready' | 'transient-503' | 'offline' = 'unconfigured'
    vi.stubGlobal('fetch', (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url.endsWith('/api/share/status')) {
        if (statusMode === 'offline') throw new TypeError('Failed to fetch')
        if (statusMode === 'transient-503') return new Response('Service Unavailable', { status: 503 })
        return Response.json({ configured: statusMode === 'ready' }, { status: 200 })
      }
      if (url.endsWith('/api/share') && (init?.method ?? 'GET').toUpperCase() === 'POST' && statusMode === 'unconfigured') {
        return Response.json({ code: 'relay_unconfigured' }, { status: 503 })
      }
      return baseFetch(input, init)
    }) as typeof fetch)

    expect(await device.on(() => device.share.probeRelayStatus(true, RELAY_ORIGIN))).toBe('unconfigured')
    expect(device.share.relayStatus).toBe('unconfigured')

    statusMode = 'ready'
    expect(await device.on(() => device.share.probeRelayStatus(true, RELAY_ORIGIN))).toBe('ready')
    expect(device.share.relayStatus).toBe('ready')

    // Transient proxy/CDN 503 without code:'relay_unconfigured' MUST NOT stick as 'unconfigured'
    statusMode = 'transient-503'
    expect(await device.on(() => device.share.probeRelayStatus(true, RELAY_ORIGIN))).toBe('unknown')
    expect(device.share.relayStatus).toBe('unknown')

    // Dynamic 503 from createRelayShare flips relayStatus to 'unconfigured'
    statusMode = 'unconfigured'
    await expect(device.on(() => device.share.createRelayShare(shopId, { origin: RELAY_ORIGIN }))).rejects.toMatchObject({ reason: 'unconfigured' })
    expect(device.share.relayStatus).toBe('unconfigured')

    // Offline probe preserves 'unknown' when forced, without throwing
    statusMode = 'offline'
    expect(await device.on(() => device.share.probeRelayStatus(true, RELAY_ORIGIN))).toBe('unknown')

    // createS3Share with remember: true saves defaultS3 immediately after creating the room
    expect(device.share.defaultS3).toBeNull()
    await device.on(() => device.share.createS3Share(shopId, {
      bucket: 'remembered-shared',
      keyId: SHARED_KEY.keyId,
      secret: SHARED_KEY.secret,
      endpoint: YANDEX.endpoint,
      region: YANDEX.region
    }, { remember: true }))
    expect(device.share.defaultS3?.bucket).toBe('remembered-shared')
  })
})
