// Sync through S3 (sync delta, items 7, 8, 10, 12, 14–16): the request signature, the merge rules, and two devices
// on one bucket in memory. Keys are made up (the signer's vector is AWS's own documentation example).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { watch } from 'vue'
import { useDataStore } from '~/stores/data'
import { useCloudStore } from '~/stores/cloud'
import { amzDateOf, authorization, failOf, sha256 } from '~/domain/s3'
import { DATA_KEY, SYNC_KINDS, emptySide, fileOf, firstMerge, mergeSides, noneGone, parseFile, receiptText, stateText, signOf, type Side } from '~/domain/bucket'
import { parseSnapshot, toJSON } from '~/domain/export'
import { firstRun } from '~/domain/seed'
import { newRecord } from '~/domain/factory'
import { Storage } from '~/db/idb'
import { TabSync } from '~/db/sync'
import { fakeS3, type FakeS3 } from './fakeS3'

const KEY = { keyId: 'YCAJEtestkey', secret: 'YCPtestsecret0042' }
const FORM = { bucket: 'cerulean-test', ...KEY }
let n = 0
let s3: FakeS3
/** Devices of the running test: let go after it, so no late round trip reaches the next test's bucket */
let devices: { cloud: ReturnType<typeof useCloudStore> }[] = []

beforeEach(() => {
  s3 = fakeS3({ [KEY.keyId]: KEY.secret })
  vi.stubGlobal('fetch', s3.fetch)
})
afterEach(async () => {
  vi.restoreAllMocks()
  for (const d of devices) {
    await d.cloud.roundTrip()
    await d.cloud.disconnect()
  }
  devices = []
  vi.unstubAllGlobals()
})

/** One device: its own browser (database) and its own app */
async function device(opts: { demo?: boolean, dbName?: string, manual?: boolean } = {}) {
  const pinia = createPinia()
  setActivePinia(pinia)
  const data = useDataStore(pinia)
  const dbName = opts.dbName ?? `sync-${++n}`
  await data.init({ ...opts, dbName })
  // Another device's round trip may have run meanwhile
  const cloud = useCloudStore(pinia)
  if (!opts.manual) cloud.start()
  const on = <T>(fn: () => T): T => {
    setActivePinia(pinia)
    return fn()
  }
  devices.push({ cloud })
  return { data, cloud, on, dbName }
}

const bucketFile = () => JSON.parse(s3.objects.get(`cerulean-test/${DATA_KEY}`)!.body) as Side & { format: number }
const pageNamed = (d: ReturnType<typeof useDataStore>, title: string) => d.livePages.filter(p => p.title === title)

const note = (text: string, ...ids: string[]) => ({
  type: 'doc' as const, content: [{ type: 'paragraph', content: [
    { type: 'text', text }, ...ids.map(id => ({ type: 'mention', attrs: { id } }))
  ] }]
})

function remoteEdit(id: string, updatedAt: number) {
  const remote = bucketFile()
  const record = remote.records.find(r => r.id === id)!
  record.text = 'Remote'
  record.updatedAt = updatedAt
  s3.objects.set(`cerulean-test/${DATA_KEY}`, { body: JSON.stringify(remote), etag: '"changed"' })
}

function abortReplacement() {
  const clear = IDBObjectStore.prototype.clear
  vi.spyOn(IDBObjectStore.prototype, 'clear').mockImplementationOnce(function (this: IDBObjectStore) {
    const request = clear.call(this)
    request.onsuccess = () => this.transaction.abort()
    return request
  })
}

/** Run after a successful put request, before the enclosing transaction commits. */
function afterNextPut(action: (tx: IDBTransaction, key?: IDBValidKey) => void) {
  const put = IDBObjectStore.prototype.put
  vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementationOnce(function (this: IDBObjectStore, value, key) {
    const request = put.call(this, value, key)
    request.onsuccess = () => action(this.transaction, key)
    return request
  })
}

describe('signature V4', () => {
  it('matches AWS\'s documented GET Object example', async () => {
    // https://docs.aws.amazon.com/AmazonS3/latest/API/sig-v4-header-based-auth.html (example credentials)
    const payload = await sha256('')
    const auth = await authorization({
      method: 'GET',
      url: new URL('https://examplebucket.s3.amazonaws.com/test.txt'),
      headers: { 'range': 'bytes=0-9', 'x-amz-content-sha256': payload, 'x-amz-date': '20130524T000000Z' },
      payload
    }, { region: 'us-east-1', keyId: 'AKIAIOSFODNN7EXAMPLE', secret: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY' }, '20130524T000000Z')
    expect(auth).toBe('AWS4-HMAC-SHA256 Credential=AKIAIOSFODNN7EXAMPLE/20130524/us-east-1/s3/aws4_request, SignedHeaders=host;range;x-amz-content-sha256;x-amz-date, Signature=f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41')
    expect(amzDateOf(new Date('2013-05-24T00:00:00.000Z'))).toBe('20130524T000000Z')
  })

  it('reads S3\'s error codes into what Настройки say', () => {
    const xml = (code: string) => `<Error><Code>${code}</Code></Error>`
    expect(failOf(403, xml('InvalidAccessKeyId')).reason).toBe('key')
    expect(failOf(403, xml('SignatureDoesNotMatch')).reason).toBe('key')
    expect(failOf(403, xml('AccessDenied')).reason).toBe('access')
    expect(failOf(404, xml('NoSuchBucket')).reason).toBe('reach')
    expect(failOf(412, xml('PreconditionFailed')).reason).toBe('conflict')
    expect(failOf(501, xml('NotImplemented')).reason).toBe('unsupported')
    expect(failOf(500, '').reason).toBe('reach')
  })
})

describe('merging two sides', () => {
  const page = (id: string, at: number) => ({ ...firstRun().pages[2]!, id, title: id, updatedAt: at })
  const side = (patch: Partial<Side>): Side => ({ ...emptySide(), ...patch })

  it('the later version wins whole; equal stamps are one version', () => {
    const m = mergeSides(side({ pages: [page('a', 5), page('b', 9), page('c', 3)] }), side({ pages: [page('a', 7), page('b', 2), page('c', 3)] }))
    expect(m.take.pages.map(p => p.id)).toEqual(['a'])
    expect(m.ahead).toBe(true) // b is later here
    expect(m.top).toBe(7)
  })

  it('a tombstone beats every older version and travels both ways', () => {
    const gone = noneGone()
    gone.pages.a = 10
    const m = mergeSides(side({ pages: [page('a', 5)] }), side({ gone }))
    expect(m.drop.pages).toEqual(['a'])
    expect(m.ahead).toBe(false)
    // Deleted here, still in the bucket: the file is written without it
    const back = mergeSides(side({ gone }), side({ pages: [page('a', 5)] }))
    expect(back.take.pages).toEqual([])
    expect(back.ahead).toBe(true)
    // Changed after it was deleted elsewhere: the change wins
    expect(mergeSides(side({ pages: [page('a', 11)] }), side({ gone })).drop.pages).toEqual([])
  })

  it('settings go whole by their stamp; learned words of both sides are kept', () => {
    const m = mergeSides(
      side({ settings: { at: 3, value: { homeRows: 'summary' } as never }, learned: { at: 3, value: { хлеб: 'p1' } } }),
      side({ settings: { at: 8, value: { homeRows: 'compact' } as never }, learned: { at: 8, value: { сыр: 'p2' } } })
    )
    expect(m.settings?.value).toEqual({ homeRows: 'compact' })
    expect(m.learned?.value).toEqual({ хлеб: 'p1', сыр: 'p2' })
    expect(m.ahead).toBe(true) // the bucket lacks «хлеб»
  })

  it('a file of a newer format is read as far as it goes', () => {
    const f = parseFile(JSON.stringify({ ...fileOf(emptySide()), format: 2 }))
    expect(f.newer).toBe(true)
    expect(() => parseFile('{"app":"other"}')).toThrow()
  })
})

describe('the first connect', () => {
  /** A device a week in: its first run and records of its own on «Покупки» */
  function deviceData(buys: string[]): Side {
    const d = firstRun()
    const shop = d.pages.find(p => p.title === 'Покупки')!
    return { ...emptySide(), ...d, records: [...d.records, ...buys.map((text, i) => newRecord({ pageId: shop.id, text, order: i }))] }
  }

  it('the brief\'s check: two «Покупки» side by side, Входящие and Сегодня once each', () => {
    const a = deviceData(['Молоко', 'Хлеб', 'Сыр'])
    const b = deviceData(['Батарейки', 'Кофе в зёрнах'])
    const f = firstMerge(a, b)
    const after = mergeSides(f.here, b)
    const pages = [...f.here.pages.filter(p => !after.drop.pages.includes(p.id)), ...after.take.pages as typeof b.pages]
    expect(pages.filter(p => p.title === 'Покупки')).toHaveLength(2)
    expect(pages.filter(p => p.kind === 'inbox')).toHaveLength(1)
    expect(pages.filter(p => p.kind === 'today')).toHaveLength(1)
    // The untouched starter pages of this device are the bucket's: no second «Задачи» or «Быстрый старт»
    expect(pages.filter(p => p.title === 'Быстрый старт')).toHaveLength(1)
    expect(pages.filter(p => p.title === 'Задачи')).toHaveLength(1)
    expect(f.added).toEqual({ pages: 1, records: 2 })
    expect(receiptText(f.added)).toBe('Из бакета добавлено: 1 страница, 2 записи')
  })

  it('the bucket\'s untouched starter pages are this device\'s pages of the same name', () => {
    const a = deviceData(['Молоко'])
    const tasks = a.pages.find(p => p.title === 'Задачи')!
    a.records.push(newRecord({ pageId: tasks.id, text: 'Позвонить в сервис', order: 0 }))
    a.pages = a.pages.filter(p => p.title !== 'Быстрый старт')
    a.records = a.records.filter(r => !r.seed)
    const b = deviceData(['Батарейки'])
    const f = firstMerge(a, b)
    const tasksB = b.pages.find(p => p.title === 'Задачи')!
    const startB = b.pages.find(p => p.title === 'Быстрый старт')!
    expect(Object.keys(f.retired.pages)).toContain(tasksB.id)
    expect(Object.keys(f.retired.pages)).not.toContain(startB.id)
    // Покупки has the person's records on both sides: both stay
    expect(Object.keys(f.retired.pages)).not.toContain(b.pages.find(p => p.title === 'Покупки')!.id)
    // B's Покупки and its «Быстрый старт» (this device has none) come; Задачи and Идеи do not
    expect(f.added).toEqual({ pages: 2, records: 1 })
  })

  it('Входящие\'s records move under the bucket\'s Входящие', () => {
    const a = deviceData([])
    const b = deviceData([])
    const inboxA = a.pages.find(p => p.kind === 'inbox')!
    const inboxB = b.pages.find(p => p.kind === 'inbox')!
    a.records.push(newRecord({ pageId: inboxA.id, text: 'Позвонить в сервис', order: 0 }))
    const f = firstMerge(a, b)
    expect(f.dropped.pages).toContain(inboxA.id)
    expect(f.here.records.find(r => r.text === 'Позвонить в сервис')?.pageId).toBe(inboxB.id)
  })

  it('an empty bucket and a device connected before add nothing', () => {
    const a = deviceData(['Молоко'])
    expect(receiptText(firstMerge(a, emptySide()).added)).toBe('Синхронизация включена')
    expect(firstMerge(a, a).added).toEqual({ pages: 0, records: 0 })
  })
})

describe('what Настройки say', () => {
  const now = Date.UTC(2026, 9, 28, 12)
  const base = { on: true, at: now, offline: false, pending: 0, error: null, newer: false, waitingSince: null }
  it('the state line and the sign', () => {
    expect(stateText({ ...base, on: false }, now).text).toBe('Выключена')
    expect(stateText(base, now + 20000).text).toBe('Синхронизировано · только что')
    expect(stateText(base, now + 5 * 60000).text).toBe('Синхронизировано · 5 мин назад')
    expect(stateText({ ...base, offline: true, pending: 3 }, now).text).toBe('Ждёт сети · 3 изменения не отправлены')
    expect(stateText({ ...base, offline: true, pending: 1 }, now).text).toBe('Ждёт сети · 1 изменение не отправлено')
    expect(stateText({ ...base, offline: true, pending: 5 }, now).text).toBe('Ждёт сети · 5 изменений не отправлены')
    expect(stateText({ ...base, error: 'key' }, now)).toEqual({ text: 'Ошибка: ключ больше не подходит', warn: true })
    expect(stateText({ ...base, newer: true }, now)).toEqual({ text: 'Только чтение: нужна новая версия', warn: true })
    expect(signOf({ ...base, offline: true, pending: 1, waitingSince: now - 9 * 60000 }, now)).toBe(null)
    expect(signOf({ ...base, offline: true, pending: 1, waitingSince: now - 11 * 60000 }, now)).toBe('wait')
    expect(signOf({ ...base, error: 'reach' }, now)).toBe('warn')
  })
})

describe('two devices on one bucket', () => {
  it('waits for a refused edit before connecting or applying a pull', async () => {
    const { data, cloud } = await device({ manual: true })
    const rec = data.addRecord({ text: 'Before', pageId: data.inbox.id })
    await data.flush()
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const refuseEdit = async (text: string) => {
      vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementationOnce(() => {
        throw new DOMException('Full', 'QuotaExceededError')
      })
      data.updateRecord(rec.id, { text })
      await data.flush()
      expect(data.unsaved).toBe(true)
    }
    await refuseEdit('First edit')
    expect(await cloud.connect(FORM)).toEqual({ ok: false, reason: 'storage' })
    expect(data.records[rec.id]!.text).toBe('First edit')
    await data.retryEdits()
    expect((await cloud.connect(FORM)).ok).toBe(true)
    expect(bucketFile().records.find(r => r.id === rec.id)?.text).toBe('First edit')
    await refuseEdit('Second edit')
    remoteEdit(rec.id, data.clockNow() + 1)
    await cloud.roundTrip()
    expect(data.records[rec.id]!.text).toBe('Second edit')
    expect(data.unsaved).toBe(true)
    expect(bucketFile().records.find(r => r.id === rec.id)?.text).toBe('Remote')
  })

  it.each(['inbox', 'page'])('switches to the phone Inbox in both open tabs while editing a record (host: %s)', async (host) => {
    const phone = await device({ manual: true })
    const pageId = phone.data.inbox.id
    const remote = phone.data.addRecord({ pageId, text: 'Phone' })
    expect((await phone.cloud.connect(FORM)).ok).toBe(true)

    const desktop = await device({ manual: true })
    const initial = desktop.data.inbox.id
    const today = desktop.data.livePages.find(p => p.kind === 'today')!.id
    const other = desktop.data.createPage({ title: 'Plans' })
    const refs = (inbox: string, day: string) => ({
      links: [inbox, other.id], guesses: [inbox], mentions: [day],
      body: { type: 'doc' as const, content: [{ type: 'paragraph', content: [{ type: 'mention', attrs: { id: day } }] }] }
    })
    const local = desktop.data.addRecord({ pageId: host === 'inbox' ? initial : other.id, text: 'Desktop', ...refs(initial, today) })
    const switched = {
      pageId: host === 'inbox' ? pageId : other.id,
      ...refs(pageId, phone.data.livePages.find(p => p.kind === 'today')!.id)
    }
    await desktop.data.flush()
    const peer = await device({ dbName: desktop.dbName, manual: true })
    desktop.data.hold(local.id)
    peer.data.hold(local.id)
    // The desktop composer reads inbox.id synchronously, even between mutations in a single tick.
    const tabs = [desktop.data, peer.data].map((data) => {
      const seen: string[] = []
      const inboxIds = () => data.livePages.filter(p => p.kind === 'inbox').map(p => p.id).join()
      const stop = watch(inboxIds, ids => seen.push(ids), { immediate: true, flush: 'sync' })
      return { data, seen, stop }
    })
    try {
      expect((await desktop.cloud.connect(FORM)).ok).toBe(true)
      await vi.waitFor(() => expect(peer.data.records[remote.id]?.pageId).toBe(pageId))
      for (const { data, seen } of tabs) {
        expect.soft(seen).toEqual([initial, pageId])
        expect(data.inbox.id).toBe(pageId)
        expect(data.routePage(initial)).toBe(data.inbox)
        expect(data.routePage(today)?.id).toBe(phone.data.livePages.find(p => p.kind === 'today')!.id)
        expect.soft(data.waiting[local.id]).toBeUndefined()
        expect(data.records[remote.id]?.pageId).toBe(pageId)
        expect(data.records[local.id]).toMatchObject(switched)
      }
      peer.data.updateRecord(local.id, { text: 'Still editing' })
      await peer.data.flush()
      const reopened = await device({ dbName: peer.dbName, manual: true })
      expect(reopened.data.records[local.id]).toMatchObject({ ...switched, text: 'Still editing' })
      await peer.cloud.roundTrip()
      await phone.cloud.roundTrip()
      expect(phone.data.records[local.id]).toMatchObject({ ...switched, text: 'Still editing' })
    } finally {
      for (const tab of tabs) tab.stop()
    }
  })

  it('remaps mentions in a delayed editor save and its undo after the Inbox switch', async () => {
    const phone = await device({ manual: true })
    expect((await phone.cloud.connect(FORM)).ok).toBe(true)
    const { data, cloud, dbName } = await device({ manual: true })
    const old = data.inbox.id
    const next = phone.data.inbox.id
    const other = data.createPage({ title: 'Plans' })
    const row = data.addRecord({ pageId: other.id, text: 'Open' })
    const owner = { kind: 'record' as const, id: row.id }
    const before = note('Before', old, other.id)
    data.hold(row.id)
    data.setBody(owner, before)
    expect((await cloud.connect(FORM)).ok).toBe(true)
    data.setBody(owner, note('Typing', old, other.id, next))
    await data.flush()
    expect.soft(row).toMatchObject({ body: note('Typing', next, other.id, next), mentions: [next, other.id] })
    data.setBody(owner, before)
    await data.flush()
    const reopened = await device({ dbName, manual: true })
    expect(reopened.data.records[row.id]).toMatchObject({ body: note('Before', next, other.id), mentions: [next, other.id] })
  })

  it.each(['notification', '304'])('late page changes never expose a missing or duplicate Inbox before a %s', async (via) => {
    const phone = await device({ manual: true })
    await phone.cloud.connect(FORM)
    const desktop = await device({ manual: true })
    const other = desktop.data.createPage({ title: 'Plans' })
    const row = desktop.data.addRecord({ pageId: desktop.data.inbox.id, text: 'Open', links: [desktop.data.inbox.id] })
    await desktop.data.flush()
    const peer = await device({ dbName: desktop.dbName, manual: true })
    peer.data.hold(row.id)
    desktop.data.updateRecord(row.id, { text: 'Peer edit', links: [desktop.data.inbox.id, other.id] })
    await desktop.data.flush()
    await vi.waitFor(() => expect(peer.data.waiting[row.id]?.text).toBe('Peer edit'))
    const old = peer.data.inbox.id
    const next = phone.data.inbox.id
    const today = peer.data.livePages.find(p => p.kind === 'today')!
    const plans = peer.data.pages[other.id]
    const sender = new TabSync(desktop.dbName, () => {})
    const post = sender.post.bind(sender)
    const sent = vi.spyOn(TabSync.prototype, 'post').mockImplementation(() => {})
    const seen: string[] = []
    let pendingAtSwitch: string | undefined
    const ids = () => peer.data.livePages.filter(p => p.kind === 'inbox').map(p => p.id).join()
    const stop = watch(ids, (value) => {
      seen.push(value)
      if (value === next) pendingAtSwitch = peer.data.waiting[row.id]?.pageId
    }, { immediate: true, flush: 'sync' })
    try {
      expect((await desktop.cloud.connect(FORM)).ok).toBe(true)
      await desktop.data.flush()
      const change = sent.mock.calls.find(([message]) => message.pages?.includes(old))![0]
      // These partial notifications are delivered after commit, before the complete remap.
      desktop.data.updatePage(other.id, { title: 'Updated' })
      await desktop.data.flush()
      const partial = [[old], [next], [old, old], [next, next], [old, other.id], [today.id, today.id]]
      for (const pages of via === 'notification' ? partial : partial.reverse()) {
        const applied = new Promise<void>((resolve) => {
          const off = peer.data.onChange(() => {
            off()
            resolve()
          })
        })
        post({ pages })
        await applied
        if (pages.includes(other.id)) expect(plans?.title).toBe('Updated')
        expect.soft(ids()).toBe(old)
        expect.soft(peer.data.routePage(today.id)).toBe(today)
        expect(peer.data.records[row.id]).toMatchObject({ pageId: old, text: 'Open' })
        expect(peer.data.waiting[row.id]).toMatchObject({ pageId: old, text: 'Peer edit' })
      }
      desktop.data.updatePage(other.id, { title: 'Remote' })
      await desktop.data.flush()
      post({ pages: [next, other.id], remote: true })
      await vi.waitFor(() => expect(plans?.title).toBe('Remote'))
      expect.soft(ids()).toBe(old)
      if (via === 'notification') post(change)
      else {
        post({ meta: ['cloud'] })
        await vi.waitFor(() => expect(peer.cloud.on).toBe(true))
        await peer.cloud.roundTrip()
      }
      await vi.waitFor(() => expect(peer.data.inbox.id).toBe(next))
      expect(seen).toEqual([old, next])
      expect(pendingAtSwitch).toBe(next)
      expect(peer.data.records[row.id]).toMatchObject({ pageId: next, text: 'Open', links: [next] })
      await vi.waitFor(() => expect(peer.data.waiting[row.id]).toMatchObject({ pageId: next, text: 'Peer edit', links: [next, other.id] }))
      peer.data.takeWaiting(row.id)
      expect(peer.data.records[row.id]).toMatchObject({ pageId: next, text: 'Peer edit', links: [next, other.id] })
    } finally {
      stop()
      sender.close()
    }
  })

  it('keeps both independent Inboxes and their records on a regular pull and the next upload', async () => {
    const a = await device({ manual: true })
    const b = await device({ manual: true })
    const local = a.data.addRecord({ pageId: a.data.inbox.id, text: 'Here' })
    const other = b.data.addRecord({ pageId: b.data.inbox.id, text: 'There' })
    expect((await a.cloud.connect(FORM)).ok).toBe(true)
    const peer = await device({ dbName: a.dbName, manual: true })
    // Two first connections read an empty bucket. The next GET finds the other device's file.
    s3.objects.set(`cerulean-test/${DATA_KEY}`, { body: JSON.stringify(fileOf(b.data.side())), etag: '"other"' })
    await a.cloud.roundTrip()
    const reopened = await device({ dbName: a.dbName, manual: true })
    await vi.waitFor(() => expect(peer.data.records[other.id]).toBeDefined())
    expect(peer.data.livePages.filter(p => p.kind === 'inbox').map(p => p.id).sort())
      .toEqual([local.pageId, other.pageId].sort())
    for (const row of [local, other]) {
      for (const { data } of [a, peer, reopened]) {
        expect.soft(data.liveRecords.some(r => r.id === row.id)).toBe(true)
      }
      expect.soft(bucketFile().records.find(r => r.id === row.id)?.pageId).toBe(row.pageId)
      expect.soft(bucketFile().pages.find(p => p.id === row.pageId)?.kind).toBe('inbox')
    }
  })

  it.each(['new', 'existing', 'legacy', '304', '304 existing'])('follows the remapped Inbox past an independent one (%s target)', async (via) => {
    const desktop = await device({ manual: true })
    const old = desktop.data.inbox
    const row = desktop.data.addRecord({ pageId: old.id, text: 'Open' })
    const other = desktop.data.createPage({ id: 'z-other', kind: 'inbox', order: old.order })
    const target = { ...old, id: 'z-target' }
    if (via.includes('existing')) desktop.data.createPage(target)
    const file = fileOf({ ...emptySide(), pages: [target] })
    s3.objects.set(`cerulean-test/${DATA_KEY}`, { body: JSON.stringify(file), etag: '"other"' })
    await desktop.data.flush()
    const peer = await device({ dbName: desktop.dbName, manual: true })
    const ids = () => peer.data.livePages.filter(p => p.kind === 'inbox').map(p => p.id)
    const before = ids()
    expect(before.slice(0, 2)).toEqual([old.id, other.id])
    desktop.data.hold(row.id)
    peer.data.hold(row.id)
    const sender = new TabSync(desktop.dbName, () => {})
    const post = sender.post.bind(sender)
    const sent = vi.spyOn(TabSync.prototype, 'post').mockImplementation(() => {})
    try {
      expect((await desktop.cloud.connect(FORM)).ok).toBe(true)
      expect.soft(desktop.data.routePage(old.id)?.id).toBe(target.id)
      expect.soft(desktop.data.inbox.id).toBe(target.id)
      expect.soft(desktop.data.records[row.id]?.pageId).toBe(target.id)
      const applied = new Promise<void>((resolve) => {
        const off = peer.data.onChange(() => {
          off()
          resolve()
        })
      })
      post({ pages: [old.id] })
      await applied
      expect.soft(ids()).toEqual(before)
      expect.soft(peer.data.records[row.id]?.pageId).toBe(old.id)
      peer.data.updateRecord(row.id, { text: 'Saved in gap' })
      await peer.data.flush()
      if (via.startsWith('304')) {
        post({ meta: ['cloud'] })
        await vi.waitFor(() => expect(peer.cloud.on).toBe(true))
        await peer.cloud.roundTrip()
      } else {
        const change = sent.mock.calls.find(([message]) => message.pages?.includes(old.id))![0]
        post(via === 'legacy' ? { ...change, system: undefined } : change)
        await vi.waitFor(() => expect(peer.cloud.on).toBe(true))
      }
      expect.soft(ids().sort()).toEqual([other.id, target.id])
      expect.soft(peer.data.routePage(old.id)?.id).toBe(target.id)
      expect.soft(peer.data.inbox.id).toBe(target.id)
      expect.soft(peer.data.records[row.id]?.pageId).toBe(target.id)
      const reopened = await device({ dbName: peer.dbName, manual: true })
      expect(reopened.data.records[row.id]).toMatchObject({ pageId: target.id, text: 'Saved in gap' })
    } finally {
      sender.close()
    }
  })

  it('keeps empty system pages on their exact routes when a 304 precedes the tab message', async () => {
    const desktop = await device({ manual: true })
    const peer = await device({ dbName: desktop.dbName, manual: true })
    const old = peer.data.livePages.filter(p => p.kind !== 'page')
    expect(old.map(p => p.kind).sort()).toEqual(['inbox', 'today'])
    expect(peer.data.liveRecords.some(r => old.some(p => p.id === r.pageId))).toBe(false)
    // Two independent devices. The first page in the bucket sorts last in IndexedDB.
    const pages = old.flatMap(p => ['z', 'a'].map(prefix => ({ ...p, id: `${prefix}-${p.kind}` })))
    const file = fileOf({ ...emptySide(), pages })
    const key = `cerulean-test/${DATA_KEY}`
    s3.objects.set(key, { body: JSON.stringify(file), etag: '"other"' })
    const sender = new TabSync(desktop.dbName, () => {})
    const post = sender.post.bind(sender)
    const sent = vi.spyOn(TabSync.prototype, 'post').mockImplementation(() => {})
    const checkRoutes = () => {
      for (const p of old) expect.soft(peer.data.routePage(p.id)?.id).toBe(`z-${p.kind}`)
      expect.soft(peer.data.inbox.id).toBe('z-inbox')
    }
    try {
      expect((await desktop.cloud.connect(FORM)).ok).toBe(true)
      const change = sent.mock.calls.find(([message]) => message.pages?.includes(old[0]!.id))![0]
      post({ meta: ['cloud'] })
      await vi.waitFor(() => expect(peer.cloud.on).toBe(true))
      const etag = s3.objects.get(key)!.etag
      s3.log.length = 0
      await peer.cloud.roundTrip()
      expect(s3.log[0]?.headers['if-none-match']).toBe(etag)
      checkRoutes()
      const before = peer.data.cloud
      post(change)
      await vi.waitFor(() => expect(peer.data.cloud !== before).toBe(true))
      checkRoutes()
      for (const p of old) {
        expect(JSON.stringify(bucketFile())).not.toContain(p.id)
        expect(toJSON(peer.data.snapshot())).not.toContain(p.id)
      }
    } finally {
      sender.close()
    }
  })

  it.each(['release', 'edit again', 'conflict'])('saves an edit between the Inbox switch and its notification (%s)', async (action) => {
    const conflict = action === 'conflict'
    const phone = await device({ manual: true })
    expect((await phone.cloud.connect(FORM)).ok).toBe(true)
    const desktop = await device({ manual: true })
    const old = desktop.data.inbox.id
    const row = desktop.data.addRecord({ pageId: old, text: 'Open', links: [old] })
    await desktop.data.flush()
    const peer = await device({ dbName: desktop.dbName, manual: true })
    peer.data.hold(row.id)
    const sender = new TabSync(desktop.dbName, () => {})
    const post = sender.post.bind(sender)
    const sent = vi.spyOn(TabSync.prototype, 'post').mockImplementation(() => {})
    try {
      if (conflict) desktop.data.updateRecord(row.id, { text: 'Other edit' })
      expect((await desktop.cloud.connect(FORM)).ok).toBe(true)
      expect(peer.data.inbox.id).toBe(old)
      peer.data.updateRecord(row.id, { text: 'Saved in gap' })
      await peer.data.flush()
      expect(peer.data.writeFailed).toBeNull()
      expect.soft(peer.data.editConflict).toBe(conflict)
      post(sent.mock.calls.find(([message]) => message.pages?.includes(old))![0])
      await vi.waitFor(() => expect(peer.cloud.on).toBe(true))
      const pageId = phone.data.inbox.id
      expect.soft(peer.data.records[row.id]).toMatchObject({ pageId, text: 'Saved in gap', links: [pageId] })
      const text = action === 'edit again' ? 'After switch' : 'Saved in gap'
      if (action === 'edit again') {
        peer.data.updateRecord(row.id, { text })
        await peer.data.flush()
      }
      peer.data.release(row.id)
      expect.soft(peer.data.records[row.id]).toMatchObject({ pageId, text })
      expect.soft(peer.data.editConflict).toBe(conflict)
      const reopened = await device({ dbName: desktop.dbName, manual: true })
      const saved = { pageId, links: [pageId], text: conflict ? 'Other edit' : text }
      expect.soft(reopened.data.liveRecords.find(r => r.id === row.id)).toMatchObject(saved)
      await reopened.cloud.roundTrip()
      expect(bucketFile().records.find(r => r.id === row.id)).toMatchObject(saved)
    } finally {
      sender.close()
    }
  })

  it.each([
    ['inbox', 'note'], ['inbox', 'retry'], ['page', 'title'], ['page', 'note'], ['page', 'links'], ['page', 'guesses']
  ])('keeps system references on a %s record edited before the switch notification (%s)', async (host, edit) => {
    const phone = await device({ manual: true })
    expect((await phone.cloud.connect(FORM)).ok).toBe(true)
    const desktop = await device({ manual: true })
    const old = desktop.data.inbox.id
    const day = desktop.data.livePages.find(p => p.kind === 'today')!.id
    const other = desktop.data.createPage({ title: 'Plans' })
    // A title edit carries existing references. On a regular page each new reference can also stand alone.
    const before = (inbox: string, today: string) => ({
      pageId: host === 'inbox' ? inbox : other.id, text: 'Open',
      ...(host === 'inbox' || edit === 'title'
        ? { body: note('Before', inbox), mentions: [inbox], links: [inbox], guesses: [today] }
        : {})
    })
    const change = (inbox: string, today: string) => {
      if (edit === 'title') return { text: 'Saved in gap' }
      if (edit === 'links') return { links: [today, inbox] }
      if (edit === 'guesses') return { guesses: [inbox] }
      return { body: note('Typing', inbox, today), mentions: [inbox, today] }
    }
    const row = desktop.data.addRecord(before(old, day))
    await desktop.data.flush()
    const peer = await device({ dbName: desktop.dbName, manual: true })
    peer.data.hold(row.id)
    const sender = new TabSync(desktop.dbName, () => {})
    const post = sender.post.bind(sender)
    const sent = vi.spyOn(TabSync.prototype, 'post').mockImplementation(() => {})
    const disk = await Storage.open(desktop.dbName)
    try {
      expect((await desktop.cloud.connect(FORM)).ok).toBe(true)
      expect(peer.data.inbox.id).toBe(old)
      if (edit === 'retry') {
        vi.spyOn(console, 'error').mockImplementation(() => {})
        afterNextPut(tx => tx.abort())
      }
      const patch = change(old, day)
      if (patch.body) peer.data.setBody({ kind: 'record', id: row.id }, patch.body)
      else peer.data.updateRecord(row.id, patch)
      await peer.data.flush()
      if (edit === 'retry') {
        expect(peer.data.unsaved).toBe(true)
        await peer.data.retryEdits()
        expect(peer.data.unsaved).toBe(false)
      }
      const inbox = phone.data.inbox.id
      const today = phone.data.livePages.find(p => p.kind === 'today')!.id
      const saved = { ...before(inbox, today), ...change(inbox, today) }
      expect.soft((await disk.getMany('records', [row.id]))[0]).toMatchObject(saved)
      post(sent.mock.calls.find(([message]) => message.pages?.includes(old))![0])
      await vi.waitFor(() => expect(peer.cloud.on).toBe(true))
      expect.soft(peer.data.waiting[row.id]).toBeUndefined()
      peer.data.release(row.id)
      expect.soft(peer.data.records[row.id]).toMatchObject(saved)
      const reopened = await device({ dbName: desktop.dbName, manual: true })
      expect.soft(reopened.data.records[row.id]).toMatchObject(saved)
      await reopened.cloud.roundTrip()
      expect(bucketFile().records.find(r => r.id === row.id)).toMatchObject(saved)
    } finally {
      disk.close()
      sender.close()
    }
  })

  it('retries first connect from the bucket after a record transaction aborts and the app reopens', async () => {
    const a = await device({ manual: true })
    const x = a.data.addRecord({ pageId: a.data.inbox.id, text: 'X' })
    a.cloud.start({ get: () => 'dark', set: vi.fn() })
    a.data.touchSettings()
    await a.cloud.connect(FORM)
    expect(bucketFile().settings?.value.theme).toBe('dark')
    await a.cloud.roundTrip()
    const b = await device({ manual: true })
    const inbox = b.data.inbox.id
    const local = b.data.addRecord({ pageId: inbox, text: 'Before' })
    await b.data.flush()
    const set = vi.fn()
    b.cloud.start({ get: () => 'light', set })
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const post = vi.spyOn(TabSync.prototype, 'post')
    const put = IDBObjectStore.prototype.put
    vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(function (this: IDBObjectStore, value, key) {
      const request = put.call(this, value, key)
      if (this.name === 'records' && value.id === x.id) request.onsuccess = () => this.transaction.abort()
      return request
    })
    s3.log.length = 0
    const result = await b.cloud.connect(FORM)
    await b.data.flush()
    expect(result).toEqual({ ok: false, reason: 'storage' })
    expect(b.cloud.on).toBe(false)
    expect(b.data.inbox.id).toBe(inbox)
    expect(b.data.records[local.id]?.pageId).toBe(inbox)
    expect(b.data.records[x.id]).toBeUndefined()
    expect(set).not.toHaveBeenCalled()
    expect(post).not.toHaveBeenCalled()
    expect(s3.log.filter(r => r.url.endsWith(DATA_KEY)).map(r => r.method)).toEqual(['GET'])
    vi.restoreAllMocks()

    const c = await device({ dbName: b.dbName, manual: true })
    expect(c.cloud.on).toBe(false)
    expect(c.data.inbox.id).toBe(inbox)
    expect(c.data.records[local.id]?.pageId).toBe(inbox)
    expect(c.data.records[x.id]).toBeUndefined()
    const y = c.data.addRecord({ pageId: inbox, text: 'Y' })
    let theme = 'light'
    c.cloud.start({
      get: () => theme,
      set: (v) => {
        theme = v
      }
    })
    expect((await c.cloud.connect(FORM)).ok).toBe(true)
    expect(theme).toBe('dark')
    expect(bucketFile().settings?.value.theme).toBe('dark')
    expect(bucketFile().records.map(r => r.id)).toEqual(expect.arrayContaining([x.id, local.id, y.id]))
    const reopened = await device({ dbName: b.dbName, manual: true })
    expect(reopened.cloud.on).toBe(true)
    for (const id of [x.id, local.id, y.id]) expect(reopened.data.records[id]?.pageId).toBe(a.data.inbox.id)
  })

  it.each([false, true])('first connect remaps a peer’s saved Inbox edits before its notification (held: %s)', async (held) => {
    const remote = await device({ manual: true })
    await remote.cloud.connect(FORM)
    const a = await device({ manual: true })
    const existing = a.data.addRecord({ pageId: a.data.inbox.id, text: 'Before' })
    await a.data.flush()
    if (held) a.data.hold(existing.id)
    const peer = await device({ dbName: a.dbName, manual: true })
    vi.spyOn(TabSync.prototype, 'post').mockImplementation(() => {})
    peer.data.updateRecord(existing.id, { text: 'Edited' })
    const added = peer.data.addRecord({ pageId: peer.data.inbox.id, text: 'New' })
    await peer.data.flush()
    expect(a.data.records[existing.id]?.text).toBe('Before')
    expect(a.data.records[added.id]).toBeUndefined()

    expect((await a.cloud.connect(FORM)).ok).toBe(true)
    const reopened = await device({ dbName: a.dbName, manual: true })
    const pageId = remote.data.inbox.id
    for (const list of [reopened.data.liveRecords, bucketFile().records, a.data.side().records]) {
      expect.soft(list.find(r => r.id === added.id)).toMatchObject({ pageId, text: 'New' })
      expect.soft(list.find(r => r.id === existing.id)).toMatchObject({ pageId, text: 'Edited' })
    }
    if (held) {
      expect(existing.text).toBe('Before')
      a.data.release(existing.id)
    }
    expect(existing.text).toBe('Edited')
  })

  it('first connect includes peer settings, learned words, quiet visits and permanent deletions before notification', async () => {
    const a = await device({ manual: true })
    const page = a.data.createPage({ title: 'Plans' })
    const deleted = a.data.addRecord({ pageId: page.id, text: 'Remove' })
    await a.data.flush()
    const peer = await device({ dbName: a.dbName, manual: true })
    vi.spyOn(TabSync.prototype, 'post').mockImplementation(() => {})
    peer.data.setSettings({ homeRows: 'compact', copiedAt: 123 })
    peer.data.teach('Билеты в театр', page.id)
    peer.data.purgeRecords([deleted.id])
    peer.data.visitPage(page.id)
    await peer.data.flush()
    expect(Object.values(peer.data.learned)).toContain(page.id)

    expect((await a.cloud.connect(FORM)).ok).toBe(true)
    const reopened = await device({ dbName: a.dbName, manual: true })
    expect(a.data.settings.copiedAt).toBe(123)
    expect(reopened.data.settings.copiedAt).toBe(123)
    expect(bucketFile().settings?.value).not.toHaveProperty('copiedAt')
    for (const side of [bucketFile(), a.data.side(), reopened.data.side()]) {
      expect(side.settings).toEqual(peer.data.side().settings)
      expect(side.learned).toEqual(peer.data.side().learned)
      expect(side.gone.records[deleted.id]).toBe(peer.data.side().gone.records[deleted.id])
      expect(side.records.some(r => r.id === deleted.id)).toBe(false)
      expect(side.pages.find(p => p.id === page.id)).toMatchObject({ seenAt: peer.data.pages[page.id]!.seenAt, updatedAt: page.updatedAt })
    }
  })

  it('first connect keeps the migrated view when startup could not persist the upgrade', async () => {
    const a = await device({ manual: true })
    const shop = pageNamed(a.data, 'Покупки')[0]!
    const dep = shop.props.find(p => p.name === 'Отдел')!
    a.data.updateView(shop.id, shop.views[0]!.id, { groupBy: dep.id })
    await a.data.flush()
    const db = await Storage.open(a.dbName)
    await db.setMeta('schemaVersion', 2)
    vi.spyOn(console, 'error').mockImplementation(() => {})
    afterNextPut(tx => tx.abort())
    const b = await device({ dbName: a.dbName, manual: true })
    expect(b.data.writeFailed).toBeTruthy()
    expect(b.data.pages[shop.id]?.views[0]?.groupBy).toBeNull()
    expect((await b.cloud.connect(FORM)).ok).toBe(true)
    expect(b.data.pages[shop.id]?.views[0]?.groupBy).toBeNull()
    expect(bucketFile().pages.find(p => p.id === shop.id)?.views[0]?.groupBy).toBeNull()
    expect((await db.load()).meta.get('schemaVersion')).toBe(2)
    db.close()
  })

  it('keeps a record added while first connect reads metadata in the live Inbox after reopening', async () => {
    const a = await device({ manual: true })
    await a.cloud.connect(FORM)
    const b = await device({ manual: true })
    const get = IDBObjectStore.prototype.get
    let id = ''
    vi.spyOn(IDBObjectStore.prototype, 'get').mockImplementation(function (this: IDBObjectStore, key) {
      const request = get.call(this, key)
      if (this.name === 'meta' && key === 'cloud' && !id) {
        request.onsuccess = () => {
          id = b.data.addRecord({ pageId: b.data.inbox.id, text: 'During connect' }).id
        }
      }
      return request
    })
    const result = await b.cloud.connect(FORM)
    await b.data.flush()
    expect(id).toBeTruthy()
    const reopened = await device({ dbName: b.dbName, manual: true })
    expect.soft(reopened.data.records[id]?.pageId).toBe(reopened.data.inbox.id)
    expect.soft(reopened.data.liveRecords.some(r => r.id === id)).toBe(true)
    expect(result.ok).toBe(false)
    expect((await reopened.cloud.connect(FORM)).ok).toBe(true)
    expect(bucketFile().records.find(r => r.id === id)?.pageId).toBe(a.data.inbox.id)
    const synced = await device({ dbName: b.dbName, manual: true })
    expect(synced.data.liveRecords.find(r => r.id === id)?.pageId).toBe(a.data.inbox.id)
  })

  it('keeps an edit made during first connect when the Inbox is being remapped', async () => {
    const a = await device({ manual: true })
    await a.cloud.connect(FORM)
    const b = await device({ manual: true })
    const local = b.data.addRecord({ pageId: b.data.inbox.id, text: 'Before' })
    await b.data.flush()
    afterNextPut(() => b.data.updateRecord(local.id, { text: 'After' }))
    await b.cloud.connect(FORM)
    await b.data.flush()
    const reopened = await device({ dbName: b.dbName, manual: true })
    expect(reopened.data.records[local.id]).toMatchObject({ text: 'After', pageId: reopened.data.inbox.id })
    if (!reopened.cloud.on) expect((await reopened.cloud.connect(FORM)).ok).toBe(true)
    await reopened.cloud.roundTrip()
    expect(bucketFile().records.find(r => r.id === local.id)).toMatchObject({ text: 'After', pageId: a.data.inbox.id })
  })

  it('accepts a replacement key after a round trip refreshed the old connection metadata', async () => {
    const a = await device({ manual: true })
    await a.cloud.connect(FORM)
    const original = a.data.cloud!
    const other = { ...FORM, keyId: 'other' }
    const replacement = fakeS3({ [other.keyId]: other.secret })
    vi.stubGlobal('fetch', async (...args: Parameters<typeof fetch>) => {
      const response = await replacement.fetch(...args)
      if (String(args[0]).endsWith(DATA_KEY) && args[1]?.method === 'GET') {
        await a.data.patchCloud(original, { at: original.at + 1 })
      }
      return response
    })
    expect((await a.cloud.connect(other)).ok).toBe(true)
    const reopened = await device({ dbName: a.dbName, manual: true })
    expect(reopened.data.cloud?.keyId === other.keyId).toBe(true)
    expect(reopened.data.cloud?.device).toBe(original.device)
  })

  it.each([true, false])('a peer wipe invalidates an outstanding first connect (notified: %s)', async (notify) => {
    const a = await device({ manual: true })
    const x = a.data.addRecord({ pageId: a.data.inbox.id, text: 'X' })
    await a.cloud.connect(FORM)
    const b = await device({ manual: true })
    const local = b.data.addRecord({ pageId: b.data.inbox.id, text: 'Before' })
    await b.data.flush()
    const peer = await device({ dbName: b.dbName, manual: true })
    if (!notify) vi.spyOn(TabSync.prototype, 'post').mockImplementation(() => {})
    s3.log.length = 0
    vi.stubGlobal('fetch', async (...args: Parameters<typeof fetch>) => {
      const response = await s3.fetch(...args)
      if (String(args[0]).endsWith(DATA_KEY) && args[1]?.method === 'GET') {
        await peer.data.wipe()
        if (notify) await vi.waitFor(() => expect(b.data.inbox.id).toBe(peer.data.inbox.id))
      }
      return response
    })
    const result = await b.cloud.connect(FORM)
    vi.stubGlobal('fetch', s3.fetch)
    await b.data.flush()
    expect(result.ok).toBe(false)
    expect(b.cloud.on).toBe(false)
    expect(b.data.records[x.id]).toBeUndefined()
    expect(s3.log.filter(r => r.url.endsWith(DATA_KEY)).map(r => r.method)).toEqual(['GET'])
    const reopened = await device({ dbName: b.dbName, manual: true })
    expect(reopened.cloud.on).toBe(false)
    expect(reopened.data.inbox.id).toBe(peer.data.inbox.id)
    expect(reopened.data.records[x.id]).toBeUndefined()
    expect(reopened.data.records[local.id]).toBeUndefined()
    expect((await reopened.cloud.connect(FORM)).ok).toBe(true)
    expect(reopened.data.records[x.id]?.text).toBe('X')
  })

  it.each([200, 304])('a %i pull keeps a peer’s saved change before its notification', async (status) => {
    const a = await device({ manual: true })
    const x = a.data.addRecord({ pageId: a.data.inbox.id, text: 'Before' })
    if (status === 304) a.data.removeRecords([x.id])
    await a.cloud.connect(FORM)
    await a.data.flush()
    const etag = a.data.cloud!.etag
    const remoteAt = a.data.clockNow() + 1
    if (status === 200) remoteEdit(x.id, remoteAt)

    vi.spyOn(Date, 'now').mockReturnValue(remoteAt + 31 * 86400000)
    const leader = await device({ dbName: a.dbName, manual: true })
    leader.data.hold(x.id)
    vi.spyOn(TabSync.prototype, 'post').mockImplementation(() => {})
    if (status === 304) a.data.restoreRecords([x.id])
    else a.data.updateRecord(x.id, { text: 'Peer' })
    await a.data.flush()
    expect(x.updatedAt).toBeGreaterThan(remoteAt)
    expect(leader.data.records[x.id]!.updatedAt).toBeLessThan(remoteAt)

    s3.log.length = 0
    await leader.cloud.roundTrip()
    expect(s3.log[0]?.headers['if-none-match']).toBe(etag)
    expect(leader.data.records[x.id]!.updatedAt).toBeLessThan(remoteAt)
    expect(leader.data.waiting[x.id]?.updatedAt).toBe(x.updatedAt)
    const reopened = await device({ dbName: a.dbName, manual: true })
    for (const side of [reopened.data.side(), leader.data.side(), bucketFile()]) {
      expect.soft(side.records.find(r => r.id === x.id)).toMatchObject({ text: x.text, updatedAt: x.updatedAt, deletedAt: null })
      expect.soft(side.gone.records[x.id]).toBeUndefined()
    }
    leader.data.release(x.id)
    expect(leader.data.records[x.id]?.updatedAt).toBe(x.updatedAt)
  })

  it('uploads edits below another object’s clock, including one made while the PUT is in flight', async () => {
    const { data, cloud, dbName } = await device({ manual: true })
    const page = data.createPage({ title: 'Tasks' })
    const remote = data.addRecord({ pageId: page.id, text: 'First' })
    const row = data.addRecord({ pageId: page.id, text: 'Second' })
    await cloud.connect(FORM)
    const peer = await device({ dbName, manual: true })
    vi.spyOn(TabSync.prototype, 'post').mockImplementation(() => {})
    remoteEdit(remote.id, data.clockNow() + 86400000)
    await cloud.roundTrip()
    peer.data.updateRecord(row.id, { text: 'Offline edit' })
    await peer.data.flush()
    expect(peer.data.records[row.id]!.updatedAt!).toBeLessThan(data.cloud!.synced)
    s3.log.length = 0
    vi.stubGlobal('fetch', async (...args: Parameters<typeof fetch>) => {
      if (args[1]?.method === 'PUT' && s3.log.length === 1) {
        peer.data.updatePage(page.id, { title: 'During upload' })
        await peer.data.flush()
      }
      return s3.fetch(...args)
    })
    await cloud.roundTrip()
    expect(bucketFile().records.find(r => r.id === row.id)?.text).toBe('Offline edit')
    expect(bucketFile().pages.find(p => p.id === page.id)?.title).toBe('Tasks')
    await cloud.roundTrip()
    expect(bucketFile().pages.find(p => p.id === page.id)?.title).toBe('During upload')
    data.visitPage(page.id)
    await cloud.roundTrip()
    expect(s3.log.map(r => r.method)).toEqual(['GET', 'PUT', 'GET', 'PUT', 'GET'])
    expect(bucketFile().format).toBe(1)
    expect(bucketFile()).not.toHaveProperty('syncRevision')
  })

  it('a clean 304 picks up an existing row saved without a tab message or metadata write', async () => {
    const { data, cloud, dbName } = await device({ manual: true })
    const held = data.addRecord({ pageId: data.inbox.id, text: 'Before' })
    const visited = data.addRecord({ pageId: data.inbox.id, text: 'Visited' })
    expect((await cloud.connect(FORM)).ok).toBe(true)
    await cloud.roundTrip()
    const { etag, synced } = data.cloud!
    data.hold(held.id)
    const db = await Storage.open(dbName)
    const before = await db.load()
    const edit = { ...held, text: 'Peer', updatedAt: synced + 1 }
    // A previous client can write the same IDs and even leave a quiet visit's stamp untouched.
    await db.putMany('records', [edit, { ...visited, openedAt: synced + 2 }])
    const saved = await db.load()
    expect(saved.meta).toEqual(before.meta)
    expect(saved.records.map(r => r.id)).toEqual(before.records.map(r => r.id))
    expect(cloud.pending.count).toBe(0)
    s3.log.length = 0
    await cloud.roundTrip()
    expect(s3.log[0]?.headers['if-none-match']).toBe(etag)
    expect(s3.log.map(r => r.method)).toEqual(['GET', 'PUT'])
    expect(data.records[held.id]?.text).toBe('Before')
    expect(data.waiting[held.id]).toMatchObject({ text: 'Peer', updatedAt: edit.updatedAt })
    expect(data.records[visited.id]?.openedAt).toBe(synced + 2)
    expect(bucketFile().records.find(r => r.id === held.id)).toMatchObject({ text: 'Peer', updatedAt: edit.updatedAt })
    expect(cloud.pending.count).toBe(0)
    await cloud.roundTrip()
    expect(s3.log.map(r => r.method)).toEqual(['GET', 'PUT', 'GET'])
    data.release(held.id)
    expect(data.records[held.id]?.text).toBe('Peer')
  })

  it('a 304 reconciles a peer deletion and addition even when the record count stays the same', async () => {
    const { data, cloud, dbName } = await device({ manual: true })
    const pageId = data.inbox.id
    const old = data.addRecord({ pageId, text: 'Old' })
    await cloud.connect(FORM)
    const peer = await device({ dbName, manual: true })
    vi.spyOn(TabSync.prototype, 'post').mockImplementation(() => {})
    peer.data.purgeRecords([old.id])
    const added = peer.data.addRecord({ pageId, text: 'New' })
    await peer.data.flush()
    expect(Object.keys(data.records)).toHaveLength(Object.keys(peer.data.records).length)
    expect(data.records[old.id]).toBeDefined()
    expect(data.records[added.id]).toBeUndefined()
    s3.log.length = 0
    await cloud.roundTrip()
    expect(s3.log.map(r => r.method)).toEqual(['GET', 'PUT'])
    expect(data.records[old.id]).toBeUndefined()
    expect(data.records[added.id]?.text).toBe('New')
    expect(bucketFile().records.some(r => r.id === old.id)).toBe(false)
    expect(bucketFile().records.some(r => r.id === added.id)).toBe(true)
  })

  it('a held record accepts quiet order changes but defers a property also named order', async () => {
    const { data, cloud, dbName } = await device({ manual: true })
    const row = data.addRecord({ pageId: data.inbox.id, text: 'Open', doneAt: undefined })
    await cloud.connect(FORM)
    data.hold(row.id)
    const db = await Storage.open(dbName)
    // Saving drops undefined fields. Only the top-level order changed.
    await db.putMany('records', [{ ...row, order: 42 }])
    await cloud.roundTrip()
    expect(row.order).toBe(42)
    expect(data.waiting[row.id]).toBeUndefined()
    await db.putMany('records', [{ ...row, values: { order: 7 } }])
    await cloud.roundTrip()
    expect(row.values).toEqual({})
    expect(data.waiting[row.id]?.values).toEqual({ order: 7 })
    db.close()
  })

  it('checks old trash against the bucket before purging after a month offline', async () => {
    const a = await device()
    const page = a.data.createPage({ title: 'Plans' })
    const child = a.data.addRecord({ pageId: page.id, text: 'Child' })
    const x = a.data.addRecord({ pageId: a.data.inbox.id, text: 'X' })
    const old = a.data.addRecord({ pageId: a.data.inbox.id, text: 'Expired' })
    await a.cloud.connect(FORM)
    const b = await device()
    await b.cloud.connect(FORM)
    a.data.removePage(page.id)
    a.data.removeRecords([x.id, old.id])
    await a.cloud.roundTrip()
    await b.cloud.roundTrip()
    b.cloud.online = false
    const local = b.data.addRecord({ pageId: b.data.inbox.id, text: 'Offline' })
    await b.data.flush()
    a.data.restorePage(page.id)
    a.data.restoreRecords([x.id])
    a.data.updateRecord(x.id, { text: 'Restored' })
    await a.cloud.roundTrip()

    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 31 * 86400000)
    const reopened = await device({ dbName: b.dbName })
    expect(reopened.data.records[x.id]?.deletedAt).toBeTruthy()
    reopened.data.hold(x.id)
    await reopened.cloud.roundTrip()
    expect(reopened.data.waiting[x.id]?.text).toBe('Restored')
    expect(bucketFile().gone.records[old.id]).toBeTruthy()
    expect(bucketFile().records.map(r => r.id)).toEqual(expect.arrayContaining([x.id, child.id, local.id]))
    await a.cloud.roundTrip()
    expect(a.data.pages[page.id]?.deletedAt).toBeNull()
    expect(a.data.records[x.id]?.text).toBe('Restored')
    expect(a.data.records[child.id]?.text).toBe('Child')
  })

  it('purges expired trash on a 304 and on local-only startup', async () => {
    const a = await device()
    const x = a.data.addRecord({ pageId: a.data.inbox.id, text: 'Old' })
    a.data.removeRecords([x.id])
    await a.cloud.connect(FORM)
    await a.cloud.roundTrip()
    a.cloud.online = false
    await a.data.flush()
    const local = await device()
    const y = local.data.addRecord({ pageId: local.data.inbox.id, text: 'Local' })
    local.data.removeRecords([y.id])
    await local.data.flush()
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 31 * 86400000)
    const reopened = await device({ dbName: a.dbName })
    expect(reopened.data.records[x.id]?.deletedAt).toBeTruthy()
    s3.log.length = 0
    await reopened.cloud.roundTrip()
    expect(s3.log[0]?.headers['if-none-match']).toBeTruthy()
    expect(bucketFile().gone.records[x.id]).toBeTruthy()
    expect((await device({ dbName: local.dbName })).data.records[y.id]).toBeUndefined()
  })

  it('refuses an import that would restore a disconnected bucket before the tab message arrives', async () => {
    const { data, cloud, dbName } = await device({ manual: true })
    await cloud.connect(FORM)
    const peer = await device({ dbName, manual: true })
    const copy = parseSnapshot(toJSON(peer.data.snapshot()))
    const page = data.createPage({ title: 'Keep local' })
    await data.flush()
    vi.spyOn(TabSync.prototype, 'post').mockImplementation(() => {})
    expect(await cloud.disconnect()).toBeTypeOf('function')
    expect(peer.cloud.on).toBe(true)
    await expect(peer.data.importSnapshot(copy)).rejects.toThrow()
    expect(peer.cloud.on).toBe(false)
    const reopened = await device({ dbName, manual: true })
    expect(reopened.data.pages[page.id]).toBeDefined()
    expect(reopened.cloud.on).toBe(false)
    await reopened.cloud.roundTrip()
    expect(bucketFile().pages.some(p => p.id === page.id)).toBe(false)
  })

  it('a wipe in another tab clears all metadata even after the former leader syncs', async () => {
    const a = await device()
    a.data.setSettings({ homeRows: 'compact' })
    a.data.purgeRecords(['removed'])
    await a.cloud.connect(FORM)
    await a.cloud.roundTrip()
    await a.data.flush()
    const b = await device({ dbName: a.dbName })
    await b.data.wipe()
    await vi.waitFor(() => expect(a.data.inbox.id).toBe(b.data.inbox.id))
    await a.cloud.roundTrip()
    await a.data.flush()
    expect(a.cloud.on).toBe(false)
    expect(a.data.side().gone).toEqual(noneGone())
    expect(a.data.side().settings?.at).toBe(0)
    expect((await device({ dbName: a.dbName })).cloud.on).toBe(false)
  })

  it.each([
    ['wipe', 304], ['wipe', 200], ['peer wipe', 304], ['peer wipe', 200], ['import', 200]
  ] as const)('%s racing a GET %i cannot restore the old connection or records', async (action, status) => {
    const a = await device({ manual: true })
    const file = parseSnapshot(toJSON(a.data.snapshot()))
    const x = a.data.addRecord({ pageId: a.data.inbox.id, text: 'Before' })
    await a.cloud.connect(FORM)
    await a.data.flush()
    const owner = action === 'peer wipe' ? await device({ dbName: a.dbName }) : a
    // The leader still sees the old connection until the notification arrives.
    vi.spyOn(TabSync.prototype, 'post').mockImplementation(() => {})
    if (status === 200) remoteEdit(x.id, a.data.clockNow() + 1)

    // Return the waiting response inside the replacement transaction, before it commits.
    const clear = IDBObjectStore.prototype.clear
    let replaced!: Promise<void>
    let received = 0
    vi.spyOn(globalThis, 'fetch').mockImplementationOnce(async (...args) => {
      const result = await s3.fetch(...args)
      received = result.status
      await new Promise<void>((release) => {
        vi.spyOn(IDBObjectStore.prototype, 'clear').mockImplementationOnce(function (this: IDBObjectStore) {
          release()
          return clear.call(this)
        })
        replaced = action === 'import' ? owner.data.importSnapshot(file) : owner.data.wipe()
      })
      return result
    })
    await a.cloud.roundTrip()
    expect(received).toBe(status)
    await replaced
    await a.data.flush()
    const reopened = await device({ dbName: a.dbName })
    expect(reopened.cloud.on).toBe(action === 'import')
    expect(reopened.data.records[x.id]).toBeUndefined()
    expect(a.data.records[x.id]?.text).toBe(a === owner ? undefined : 'Before')
  })

  it('keeps syncing when a wipe starts during a metadata commit and then aborts', async () => {
    const a = await device({ manual: true })
    await a.cloud.connect(FORM)
    a.data.addRecord({ pageId: a.data.inbox.id, text: 'X' })
    await a.data.flush()

    vi.spyOn(console, 'error').mockImplementation(() => {})
    abortReplacement()
    let wipe!: Promise<void>
    afterNextPut((_, key) => {
      if (key === 'cloud') wipe = a.data.wipe()
    })
    await a.cloud.roundTrip()
    await expect(wipe).rejects.toThrow()
    const y = a.data.addRecord({ pageId: a.data.inbox.id, text: 'Y' })
    await a.cloud.roundTrip()
    expect(bucketFile().records.some(r => r.id === y.id)).toBe(true)
    expect(a.cloud.pending.count).toBe(0)
  })

  it.each([false, true])('retries an aborted pull without losing a later local edit (%s)', async (edit) => {
    const a = await device({ manual: true })
    const x = a.data.addRecord({ pageId: a.data.inbox.id, text: 'Before' })
    await a.cloud.connect(FORM)
    await a.data.flush()
    remoteEdit(x.id, a.data.clockNow() + 1)

    vi.spyOn(console, 'error').mockImplementation(() => {})
    afterNextPut((tx) => {
      if (edit) a.data.updateRecord(x.id, { text: 'Local' })
      tx.abort()
    })
    await a.cloud.roundTrip()
    expect(a.data.writeFailed).toBeTruthy()
    expect(a.data.cloud?.etag).not.toBe('"changed"')
    expect(a.data.records[x.id]?.text).toBe(edit ? 'Local' : 'Before')
    await a.cloud.roundTrip()
    await a.data.flush()
    const b = await device({ dbName: a.dbName, manual: true })
    const expected = edit ? 'Local' : 'Remote'
    expect(b.data.records[x.id]?.text).toBe(expected)
    const y = b.data.addRecord({ pageId: b.data.inbox.id, text: 'Y' })
    await b.cloud.roundTrip()
    expect(bucketFile().records.some(r => r.id === y.id)).toBe(true)
    expect(bucketFile().records.find(r => r.id === x.id)?.text).toBe(expected)
  })

  it('does not acknowledge an upload when the metadata transaction aborts', async () => {
    const a = await device({ manual: true })
    await a.cloud.connect(FORM)
    const before = a.data.cloud!
    a.data.addRecord({ pageId: a.data.inbox.id, text: 'Upload' })
    await a.data.flush()
    vi.spyOn(console, 'error').mockImplementation(() => {})
    afterNextPut(tx => tx.abort())
    await a.cloud.roundTrip()
    expect(s3.objects.get(`cerulean-test/${DATA_KEY}`)?.etag).not.toBe(before.etag)
    expect(a.data.cloud?.etag).toBe(before.etag)
    expect(a.data.cloud?.synced).toBe(before.synced)
    expect(a.cloud.pending.count).toBe(1)
    await a.cloud.roundTrip()
    expect(a.cloud.pending.count).toBe(0)
  })

  it.each(['edit', 'purge'])('an open record keeps a remote %s in the next upload and on reopen', async (action) => {
    const a = await device()
    const x = a.data.addRecord({ pageId: a.data.inbox.id, text: 'X' })
    await a.cloud.connect(FORM)
    const b = await device()
    await b.cloud.connect(FORM)
    await a.cloud.roundTrip()
    a.data.hold(x.id)
    if (action === 'edit') b.data.updateRecord(x.id, { text: 'Remote' })
    else b.data.purgeRecords([x.id])
    await b.cloud.roundTrip()
    a.data.addRecord({ pageId: a.data.inbox.id, text: 'Y' })
    await a.cloud.roundTrip()
    const expected = action === 'edit' ? 'Remote' : undefined
    const uploaded = () => bucketFile().records.find(r => r.id === x.id)?.text
    expect(a.data.records[x.id]?.text).toBe('X')
    expect(a.data.waiting[x.id]).toEqual(action === 'edit' ? b.data.records[x.id] : null)
    expect(uploaded()).toBe(expected)
    a.data.addRecord({ pageId: a.data.inbox.id, text: 'Another' })
    await a.cloud.roundTrip()
    expect(uploaded()).toBe(expected)
    await a.data.flush()
    expect((await device({ dbName: a.dbName })).data.records[x.id]?.text).toBe(expected)
    a.data.release(x.id)
    expect(a.data.records[x.id]?.text).toBe(expected)
  })

  it.each(['wipe', 'import'])('an aborted %s changes neither memory, disk, peers nor the bucket', async (operation) => {
    const a = await device()
    const file = parseSnapshot(toJSON(a.data.snapshot()))
    const x = a.data.addRecord({ pageId: a.data.inbox.id, text: 'Keep' })
    await a.cloud.connect(FORM)
    await a.cloud.roundTrip()
    await a.data.flush()
    const post = vi.spyOn(TabSync.prototype, 'post')
    vi.spyOn(console, 'error').mockImplementation(() => {})
    abortReplacement()
    const result = operation === 'wipe' ? a.data.wipe() : a.data.importSnapshot(file)
    expect(a.data.records[x.id]?.text).toBe('Keep')
    await expect(result).rejects.toThrow()
    expect(post).not.toHaveBeenCalledWith({ all: true })
    expect(a.cloud.on).toBe(true)
    expect(a.data.records[x.id]?.text).toBe('Keep')
    await a.cloud.roundTrip()
    expect(bucketFile().records.find(r => r.id === x.id)?.text).toBe('Keep')
    const y = a.data.addRecord({ pageId: a.data.inbox.id, text: 'Next' })
    await a.data.flush()
    const reopened = await device({ dbName: a.dbName })
    expect(reopened.cloud.on).toBe(true)
    expect(reopened.data.records[x.id]?.text).toBe('Keep')
    expect(reopened.data.records[y.id]?.text).toBe('Next')
  })

  it('«Подключить» checks first: a wrong key, no access and an unreachable bucket save nothing', async () => {
    const a = await device()
    expect(await a.cloud.connect({ ...FORM, secret: 'YCPbad' })).toEqual({ ok: false, reason: 'key' })
    expect(await a.cloud.connect({ ...FORM, bucket: 'noaccess-test' })).toEqual({ ok: false, reason: 'access' })
    expect(await a.cloud.connect({ ...FORM, bucket: 'cerulean-jos' })).toEqual({ ok: false, reason: 'reach' })
    expect(a.data.cloud).toBe(null)
    expect(s3.objects.has(`cerulean-test/${DATA_KEY}`)).toBe(false)
  })

  it('connects, merges, and changes, deletions and settings go both ways', async () => {
    const a = await device()
    const shopA = pageNamed(a.data, 'Покупки')[0]!
    for (const text of ['Молоко', 'Хлеб', 'Сыр']) a.data.addRecord({ pageId: shopA.id, text })
    expect(await a.cloud.connect(FORM)).toEqual({ ok: true, text: 'Синхронизация включена' })
    expect(a.cloud.state(Date.now()).text).toBe('Синхронизировано · только что')

    const b = await device()
    const shopB = b.on(() => pageNamed(b.data, 'Покупки')[0]!)
    b.on(() => ['Батарейки', 'Кофе в зёрнах'].forEach(text => b.data.addRecord({ pageId: shopB.id, text })))
    expect(await b.on(() => b.cloud.connect(FORM))).toEqual({ ok: true, text: 'Из бакета добавлено: 1 страница, 3 записи' })
    expect(pageNamed(b.data, 'Покупки')).toHaveLength(2)
    expect(b.data.livePages.filter(p => p.kind === 'inbox')).toHaveLength(1)

    // A takes what B added
    await a.on(() => a.cloud.roundTrip())
    expect(pageNamed(a.data, 'Покупки')).toHaveLength(2)
    expect(a.data.livePages.length).toBe(b.data.livePages.length)

    // A record added on A shows on B; a deletion goes and does not come back
    const rec = a.on(() => a.data.addRecord({ pageId: shopA.id, text: 'Яйца' }))
    await a.on(() => a.cloud.roundTrip())
    await b.on(() => b.cloud.roundTrip())
    expect(b.data.records[rec.id]?.text).toBe('Яйца')
    a.on(() => a.data.purgeRecords([rec.id]))
    await a.on(() => a.cloud.roundTrip())
    await b.on(() => b.cloud.roundTrip())
    expect(b.data.records[rec.id]).toBeUndefined()
    await b.on(() => b.cloud.roundTrip())
    await a.on(() => a.cloud.roundTrip())
    expect(a.data.records[rec.id]).toBeUndefined()

    // Edited on both while B is offline: the later edit wins whole on both
    const milk = Object.values(a.data.records).find(r => r.text === 'Молоко')!
    b.on(() => b.data.updateRecord(milk.id, { text: 'Молоко 2,5%' }))
    await new Promise(r => setTimeout(r, 5))
    a.on(() => a.data.updateRecord(milk.id, { text: 'Молоко 3,2%' }))
    await a.on(() => a.cloud.roundTrip())
    await b.on(() => b.cloud.roundTrip())
    expect(b.data.records[milk.id]?.text).toBe('Молоко 3,2%')

    // Appearance follows: Главная's mode changed on A is B's after its next round trip
    a.on(() => a.data.setSettings({ homeRows: 'compact' }))
    await a.on(() => a.cloud.roundTrip())
    await b.on(() => b.cloud.roundTrip())
    expect(b.data.settings.homeRows).toBe('compact')

    // The file never holds a key: neither the bucket's nor the model's
    a.on(() => a.data.setSettings({ apiKey: 'sk-made-up-model-key' }))
    a.on(() => a.data.setSettings({ homeRows: 'summary' }))
    await a.on(() => a.cloud.roundTrip())
    const body = s3.objects.get(`cerulean-test/${DATA_KEY}`)!.body
    expect(body).not.toContain(KEY.secret)
    expect(body).not.toContain(KEY.keyId)
    expect(body).not.toContain('sk-made-up-model-key')
    expect(toJSON(a.data.snapshot())).not.toContain(KEY.secret)
  })

  it('a device with its own pages joins a bucket of a new device: no second «Задачи»', async () => {
    const b = await device()
    const shopB = pageNamed(b.data, 'Покупки')[0]!
    b.data.addRecord({ pageId: shopB.id, text: 'Батарейки' })
    await b.cloud.connect(FORM)
    const tasksB = pageNamed(b.data, 'Задачи')[0]!

    const a = await device({ demo: true })
    const tasksA = a.on(() => pageNamed(a.data, 'Задачи')[0]!)
    expect(a.data.recordsOf(tasksA.id).length).toBeGreaterThan(0)
    await a.on(() => a.cloud.connect(FORM))
    expect(pageNamed(a.data, 'Задачи').map(p => p.id)).toEqual([tasksA.id])
    expect(pageNamed(a.data, 'Покупки')).toHaveLength(2)

    // B's empty Задачи goes, A's comes in its place
    await b.on(() => b.cloud.roundTrip())
    expect(pageNamed(b.data, 'Задачи').map(p => p.id)).toEqual([tasksA.id])
    expect(b.data.pages[tasksB.id]).toBeUndefined()
    await a.on(() => a.cloud.roundTrip())
    expect(pageNamed(a.data, 'Задачи')).toHaveLength(1)
  })

  it('a round trip with nothing new reads only the ETag and writes nothing', async () => {
    const a = await device()
    await a.cloud.connect(FORM)
    await new Promise(resolve => setTimeout(resolve, 0)) // let the scheduled connect run start
    await a.cloud.roundTrip()
    s3.log.length = 0
    await a.cloud.roundTrip()
    expect(s3.log.map(r => r.method)).toEqual(['GET'])
    expect(s3.log[0]!.headers['if-none-match']).toBeTruthy()
  })

  it('keeps the pending summary stable across clean 304s and updates it on edits', async () => {
    const { data, cloud } = await device({ manual: true })
    const record = data.addRecord({ pageId: data.inbox.id, text: 'Before' })
    await cloud.connect(FORM)
    await cloud.roundTrip()
    const pending = cloud.pending
    expect(pending.count).toBe(0)
    await cloud.roundTrip()
    expect(cloud.pending).toBe(pending)
    data.updateRecord(record.id, { text: 'After' })
    expect(cloud.pending).toEqual({ count: 1, first: record.updatedAt })
    await cloud.roundTrip()
    expect(cloud.pending.count).toBe(0)
  })

  it('uploads a journal-only change on a 304 without counting it in Settings', async () => {
    const { data, cloud } = await device({ manual: true })
    await cloud.connect(FORM)
    const entry = data.addEntry({ id: 'ask', at: 1, text: 'Tea', kind: 'ask' })
    await data.flush()
    expect(cloud.pending.count).toBe(0)
    s3.log.length = 0
    await cloud.roundTrip()
    await cloud.roundTrip()
    expect(s3.log.map(r => r.method)).toEqual(['GET', 'PUT', 'GET'])
    expect(bucketFile().entries).toContainEqual(entry)
  })

  it('uploads a valid edit on a 304 despite a malformed imported journal stamp', async () => {
    const { data, cloud } = await device({ manual: true })
    const { id } = data.addRecord({ pageId: data.inbox.id, text: 'Before' })
    const copy = JSON.parse(toJSON(data.snapshot()))
    copy.entries.push({ id: 'ask', at: 1, text: 'Tea', kind: 'ask', updatedAt: 'bad' })
    await data.importSnapshot(parseSnapshot(JSON.stringify(copy)))
    expect((await cloud.connect(FORM)).ok).toBe(true)
    const etag = data.cloud!.etag
    data.updateRecord(id, { text: 'Edited' })
    await data.flush()
    expect(cloud.pending.count).toBe(1)
    s3.log.length = 0
    await cloud.roundTrip()
    await cloud.roundTrip()
    expect(s3.log[0]?.headers['if-none-match']).toBe(etag)
    expect.soft(bucketFile().records.find(r => r.id === id)?.text).toBe('Edited')
    expect(cloud.pending.count).toBe(0)
    expect(s3.log.map(r => r.method)).toEqual(['GET', 'PUT', 'GET'])
  })

  it.each(SYNC_KINDS)('uploads imported %s once when connecting without a reload', async (kind) => {
    const { data, cloud, dbName } = await device({ demo: true, manual: true })
    const peer = await device({ dbName, manual: true })
    const file = parseSnapshot(toJSON(data.snapshot()))
    const imported = file[kind][0]!
    const at = Date.now() + 60000 // The exporting device's clock is ahead.
    imported.updatedAt = at
    await data.importSnapshot(file)
    await vi.waitFor(() => expect(peer.data.snapshot()[kind].find(x => x.id === imported.id)?.updatedAt).toBe(at))
    expect.soft(peer.data.clockNow()).toBe(at)

    expect((await cloud.connect(FORM)).ok).toBe(true)
    expect(bucketFile()[kind].find(x => x.id === imported.id)?.updatedAt).toBe(at)
    expect.soft(cloud.pending.count).toBe(0)
    const requests = () => s3.log.filter(r => r.url.endsWith(DATA_KEY)).map(r => r.method)
    expect(requests()).toEqual(['GET', 'PUT'])
    s3.log.length = 0
    await cloud.roundTrip()
    await cloud.roundTrip()
    expect(requests()).toEqual(['GET', 'GET'])
    expect(s3.log.every(r => r.headers['if-none-match'] === data.cloud!.etag)).toBe(true)

    const { id } = file.records[0]!
    data.updateRecord(id, { text: 'Edited' })
    await data.flush()
    s3.log.length = 0
    await cloud.roundTrip()
    await cloud.roundTrip()
    expect(requests()).toEqual(['GET', 'PUT', 'GET'])
    const edited = bucketFile().records.find(r => r.id === id)!
    expect(edited.text).toBe('Edited')
    expect(edited.updatedAt).toBeGreaterThan(at)
    expect(cloud.pending.count).toBe(0)
  })

  it('a round trip asked before connecting does not block the ones after', async () => {
    const a = await device()
    // On start nothing is connected: that run ends at once
    await a.cloud.roundTrip()
    await a.cloud.connect(FORM)
    // The round trip connecting schedules, then one asked here
    await new Promise(resolve => setTimeout(resolve, 0))
    await a.cloud.roundTrip()
    s3.log.length = 0
    await a.cloud.roundTrip()
    expect(s3.log.map(r => r.method)).toEqual(['GET'])
  })

  it('offline: changes wait and are counted; three failures of the key stop sync', async () => {
    const a = await device()
    await a.cloud.connect(FORM)
    a.cloud.online = false
    const page = pageNamed(a.data, 'Покупки')[0]!
    for (const text of ['Молоко', 'Хлеб', 'Сыр']) a.data.addRecord({ pageId: page.id, text })
    expect(a.cloud.state(Date.now()).text).toBe('Ждёт сети · 3 изменения не отправлены')
    a.cloud.online = true
    await a.cloud.roundTrip()
    expect(a.cloud.pending.count).toBe(0)

    // The key was revoked: one or two failures show nothing, the third stops sync
    s3 = fakeS3({})
    vi.stubGlobal('fetch', s3.fetch)
    a.data.addRecord({ pageId: page.id, text: 'Яйца' })
    await a.cloud.roundTrip()
    await a.cloud.roundTrip()
    expect(a.data.cloud?.error).toBe(null)
    await a.cloud.roundTrip()
    expect(a.data.cloud?.error).toBe('key')
    expect(a.cloud.state(Date.now())).toEqual({ text: 'Ошибка: ключ больше не подходит', warn: true })
    expect(a.cloud.working).toBe(false)
  })

  it('aborts the outstanding upload and never retries a late 501 as an unconditional PUT', async () => {
    const { cloud, data } = await device({ manual: true })
    await cloud.connect(FORM)
    data.addRecord({ pageId: data.inbox.id, text: 'Keep local' })
    const upload = Promise.withResolvers<AbortSignal | null | undefined>()
    const response = Promise.withResolvers<Response>()
    const requests = vi.fn(async (...args: Parameters<typeof fetch>) => {
      if (args[1]?.method !== 'PUT') return s3.fetch(...args)
      upload.resolve(args[1].signal)
      return response.promise
    })
    vi.stubGlobal('fetch', requests)
    const pending = cloud.roundTrip()
    const signal = await upload.promise
    const removing = cloud.disconnect()
    response.resolve(new Response('Not Implemented', { status: 501 }))
    expect(signal?.aborted).toBe(true)
    await Promise.all([pending, removing])
    expect(requests.mock.calls.map(([, opts]) => opts?.method)).toEqual(['GET', 'PUT'])
    expect(cloud.on).toBe(false)
  })

  it('only confirms a committed disconnect and refuses a superseded undo', async () => {
    const { cloud, dbName } = await device({ manual: true })
    await cloud.connect(FORM)
    vi.spyOn(console, 'error').mockImplementation(() => {})
    afterNextPut(tx => tx.abort())
    await expect(cloud.disconnect()).rejects.toThrow()
    expect(cloud.on).toBe(true)
    expect(cloud.disconnecting).toBe(false)
    const peer = await device({ dbName, manual: true })
    expect(peer.cloud.on).toBe(true)
    const restore = await cloud.disconnect()
    await vi.waitFor(() => expect(peer.cloud.on).toBe(false))
    expect((await device({ dbName, manual: true })).cloud.on).toBe(false)
    afterNextPut(tx => tx.abort())
    await expect(restore!()).rejects.toThrow()
    expect(cloud.on).toBe(false)
    expect(await restore!()).toBe(true)
    await vi.waitFor(() => expect(peer.cloud.on).toBe(true))
    await cloud.roundTrip()
    vi.spyOn(TabSync.prototype, 'post').mockImplementation(() => {})
    const stale = await cloud.disconnect()
    const other = await device({ dbName, manual: true })
    await other.cloud.connect({ ...FORM, bucket: 'another' })
    await other.cloud.disconnect()
    expect(await stale!()).toBe(false)
    expect((await device({ dbName, manual: true })).cloud.on).toBe(false)
  })

  it('«Отключить» keeps everything here and in the bucket; «Отменить» brings the same key back', async () => {
    const a = await device()
    await a.cloud.connect(FORM)
    const pages = a.data.livePages.length
    const undo = await a.cloud.disconnect()
    expect(a.data.cloud).toBe(null)
    expect(a.data.livePages.length).toBe(pages)
    expect(s3.objects.has(`cerulean-test/${DATA_KEY}`)).toBe(true)
    expect(await undo?.()).toBe(true)
    expect(a.data.cloud?.bucket).toBe('cerulean-test')
    // Connected again later with the key typed anew: the same things are not doubled
    await a.cloud.disconnect()
    expect(await a.cloud.connect(FORM)).toEqual({ ok: true, text: 'Синхронизация включена' })
    expect(a.data.livePages.length).toBe(pages)
  })

  it('a newer format in the bucket is only read', async () => {
    const a = await device()
    s3.objects.set(`cerulean-test/${DATA_KEY}`, { body: JSON.stringify({ ...fileOf(emptySide()), format: 99 }), etag: '"n1"' })
    expect((await a.cloud.connect(FORM)).ok).toBe(true)
    expect(a.data.cloud?.newer).toBe(true)
    a.data.addRecord({ pageId: a.data.inbox.id, text: 'Не уйдёт' })
    await a.cloud.roundTrip()
    expect(s3.objects.get(`cerulean-test/${DATA_KEY}`)!.body).not.toContain('Не уйдёт')
    expect(a.cloud.state(Date.now()).text).toBe('Только чтение: нужна новая версия')
  })

  it('«Заменить всё» while connected replaces the bucket\'s copy too, and the other device follows', async () => {
    const a = await device()
    const shop = pageNamed(a.data, 'Покупки')[0]!
    const milk = a.data.addRecord({ pageId: shop.id, text: 'Молоко' })
    const file = parseSnapshot(toJSON(a.data.snapshot()))
    const bread = a.data.addRecord({ pageId: shop.id, text: 'Хлеб' })
    await a.cloud.connect(FORM)
    const b = await device()
    await b.on(() => b.cloud.connect(FORM))
    expect(b.data.records[bread.id]?.text).toBe('Хлеб')

    // The copy was saved before «Хлеб»: replacing with it deletes «Хлеб» here, in the bucket and on B
    await a.on(() => a.data.importSnapshot(file))
    expect(a.data.cloud).not.toBe(null)
    await a.on(() => a.cloud.roundTrip())
    await b.on(() => b.cloud.roundTrip())
    expect(bucketFile().records.some(r => r.id === bread.id)).toBe(false)
    expect(b.data.records[bread.id]).toBeUndefined()
    expect(b.data.records[milk.id]?.text).toBe('Молоко')
  })

  it('«Удалить всё» clears this browser and forgets the key; the bucket stays', async () => {
    const a = await device()
    await a.cloud.connect(FORM)
    await a.data.wipe()
    expect(a.data.cloud).toBe(null)
    expect(bucketFile().pages.length).toBeGreaterThan(0)
  })

  it('caps consecutive 412 conflict retries in a single roundTrip instead of looping forever', async () => {
    const a = await device({ manual: true })
    expect((await a.cloud.connect(FORM)).ok).toBe(true)
    const baseFetch = s3.fetch
    let conflictPuts = 0
    vi.stubGlobal('fetch', (input: RequestInfo | URL, init?: RequestInit) => {
      const method = (init?.method ?? 'GET').toUpperCase()
      if (method === 'PUT' && String(input).endsWith(DATA_KEY)) {
        conflictPuts++
        return Promise.resolve(new Response('Precondition Failed', { status: 412 }))
      }
      return baseFetch(input, init)
    })
    a.data.addRecord({ pageId: a.data.inbox.id, text: 'Конфликт' })
    await a.cloud.roundTrip()
    // Initial attempt + 3 conflict retries = 4 PUTs, then yields instead of spinning indefinitely
    expect(conflictPuts).toBe(4)
  })

  it('resets plainWrites fallback when connecting to a new bucket or reconnecting', async () => {
    const a = await device({ manual: true })
    expect((await a.cloud.connect(FORM)).ok).toBe(true)
    const baseFetch = s3.fetch
    let rejectConditional = true
    const seenIfMatch: (string | null)[] = []
    vi.stubGlobal('fetch', (input: RequestInfo | URL, init?: RequestInit) => {
      const method = (init?.method ?? 'GET').toUpperCase()
      const headers = new Headers(init?.headers)
      if (method === 'PUT' && String(input).endsWith(DATA_KEY)) {
        const cond = headers.get('if-match') ?? headers.get('if-none-match')
        seenIfMatch.push(cond)
        if (rejectConditional && cond) return Promise.resolve(new Response('Not Implemented', { status: 501 }))
      }
      return baseFetch(input, init)
    })
    a.data.addRecord({ pageId: a.data.inbox.id, text: 'На старом сервере' })
    await a.cloud.roundTrip()
    // 501 triggered fallback to unconditional PUT
    expect(seenIfMatch).toEqual([expect.any(String), null])

    // Reconnecting to a bucket that supports conditional writes must try conditional PUT again
    rejectConditional = false
    seenIfMatch.length = 0
    await a.cloud.disconnect()
    expect((await a.cloud.connect(FORM)).ok).toBe(true)
    a.data.addRecord({ pageId: a.data.inbox.id, text: 'На новом сервере' })
    await a.cloud.roundTrip()
    expect(seenIfMatch.at(-1)).toBeTruthy()
  })
})
