// Unit tests for shared-page sanitization, per-record LWW merge, #snapshot= URL codec,
// E2E AES-256-GCM crypto with roomId AAD, Shared S3 invite encryption, and FORMAT=1 bucket shares sync.
import { describe, expect, it } from 'vitest'
import type { BodyDoc, Page, Rec } from '~/domain/types'
import { newPage, newRecord } from '~/domain/factory'
import { listView } from '~/domain/templates'
import {
  decodeSnapshotToken, encodeSnapshotToken, extractSharedPageMeta, formatSnapshotLink,
  materializeSharedPage, mergeSharedDocs, metaFingerprint, packSharedPage, parseSharedPageText,
  SHARED_PAGE_FORMAT, SHARED_SELF_ID
} from '~/domain/sharedPage'
import {
  decryptRoomPayload, decryptS3ShareToken, encodeS3ShareInvite, encryptRoomPayload,
  formatRelayShareLink, formatS3ShareLink, generateRoomSecrets, parseRelayHash, parseS3ShareInput,
  sha256Hex, type RelayShareBinding
} from '~/domain/sharedCrypto'
import { emptySide, fileOf, FORMAT, mergeSides, parseFile } from '~/domain/bucket'
import { YANDEX } from '~/domain/s3'

function makeShopPage(overrides: Partial<Page> = {}): Page {
  return newPage({
    id: 'p_shop',
    title: 'Покупки',
    glyph: 'basket',
    color: 'green',
    sectionId: 'sec_home',
    order: 3,
    homeOrder: { sectionId: 'sec_home', position: 1 },
    favorite: 2,
    description: 'Личная подсказка для ИИ',
    departmentMemory: { f_dep: { молок: 'o_dairy' } },
    hasDone: true,
    hasSubitems: true,
    props: [
      { id: 'f_dep', name: 'Отдел', type: 'select', options: [{ id: 'o_dairy', name: 'Молочка', color: 'blue' }] }
    ],
    views: [
      listView('Список', { from: 'pick', pages: ['p_private_other'], shown: ['f_dep'] })
    ],
    noun: ['покупка', 'покупки', 'покупок'],
    updatedAt: 1000,
    ...overrides
  })
}

function makeRec(overrides: Partial<Rec> = {}): Rec {
  return newRecord({
    id: 'r_milk',
    pageId: 'p_shop',
    text: 'Молоко',
    done: false,
    values: { f_dep: 'o_dairy' },
    addedAt: 900,
    order: 0,
    updatedAt: 1000,
    ...overrides
  })
}

describe('sharedPage sanitization, packing, and materialization', () => {
  it('strips personal layout/AI fields, strips external view sources, and flattens external @mentions while preserving internal ones', () => {
    const body: BodyDoc = {
      type: 'doc',
      content: [{
        type: 'paragraph',
        content: [
          { type: 'text', text: 'См. ' },
          { type: 'mention', attrs: { id: 'p_private', label: 'Секреты' } },
          { type: 'text', text: ', ' },
          { type: 'mention', attrs: { id: 'r_milk', label: 'Молоко' } },
          { type: 'text', text: ' и ' },
          { type: 'mention', attrs: { id: 'p_shop', label: 'Покупки' } }
        ]
      }]
    }
    const page = makeShopPage({ body, mentions: ['p_private', 'r_milk', 'p_shop'] })
    const milk = makeRec({
      links: ['p_private', 'r_bread', 'p_shop'],
      favorite: 1,
      guesses: ['p_private']
    })
    const bread = makeRec({ id: 'r_bread', text: 'Хлеб', order: 1, updatedAt: 1001 })

    const doc = packSharedPage(page, [milk, bread], {
      metaAt: 1500,
      nameOf: (id, label) => id === 'p_private' ? 'Личные заметки' : (label ?? '')
    })

    const raw = JSON.stringify(doc)
    // Personal layout & private IDs must never appear in the shared document
    expect(raw).not.toContain('sec_home')
    expect(raw).not.toContain('Личная подсказка')
    expect(raw).not.toContain('departmentMemory')
    expect(raw).not.toContain('p_private')
    expect(raw).not.toContain('p_private_other')
    expect(doc.page.views[0]?.from).toBeUndefined()
    expect(doc.page.views[0]?.pages).toBeUndefined()

    // External mention flattened to plain text; internal record & self mentions kept
    const inline = doc.page.body?.content?.[0]?.content ?? []
    expect(inline.some(n => n.type === 'text' && n.text === 'Личные заметки')).toBe(true)
    expect(inline.some(n => n.type === 'mention' && n.attrs?.id === 'r_milk')).toBe(true)
    expect(inline.some(n => n.type === 'mention' && n.attrs?.id === SHARED_SELF_ID)).toBe(true)

    // Record links filtered strictly to shared page & its records
    const packedMilk = doc.records.find(r => r.id === 'r_milk')!
    expect(packedMilk.links).toEqual(['r_bread', SHARED_SELF_ID])

    // Materializing with freshIds remaps all IDs cleanly so repeated imports never collide
    const copy = materializeSharedPage(doc, { freshIds: true, stamp: 2000 })
    expect(copy.page.id).not.toBe('p_shop')
    expect(copy.records.map(r => r.id)).not.toContain('r_milk')
    const copiedMilk = copy.records.find(r => r.text === 'Молоко')!
    const copiedBread = copy.records.find(r => r.text === 'Хлеб')!
    expect(copiedMilk.pageId).toBe(copy.page.id)
    expect(copiedMilk.links).toEqual([copiedBread.id, copy.page.id])
    expect(copy.page.mentions).toContain(copiedMilk.id)
    expect(copy.page.mentions).toContain(copy.page.id)
  })

  it('keeps metaFingerprint invariant under personal layout changes and sensitive to real shared content edits', () => {
    const base = makeShopPage()
    const allowed = new Set(['r_milk'])
    const fp1 = metaFingerprint(extractSharedPageMeta(base, allowed))

    // Personal-only changes (favorite, section, homeOrder, description, seenAt) must NOT alter fingerprint
    const personalChanged: Page = {
      ...base,
      favorite: null,
      sectionId: null,
      order: 99,
      homeOrder: undefined,
      description: 'Другое описание',
      seenAt: 999999,
      updatedAt: 999999
    }
    expect(metaFingerprint(extractSharedPageMeta(personalChanged, allowed))).toBe(fp1)

    // Shared content change (title rename) MUST change fingerprint
    const renamed: Page = { ...base, title: 'Продукты на выходные' }
    expect(metaFingerprint(extractSharedPageMeta(renamed, allowed))).not.toBe(fp1)
  })

  it('isolates snapshot fields and remaps explicit shopping roles, choices, templates and view bindings together', async () => {
    const page = makeShopPage({ quantityPropId: 'qty', departmentPropId: 'f_dep' })
    page.props.push({ id: 'qty', name: 'Count', type: 'number' })
    const values = { f_dep: 'o_dairy', qty: 0, private: 'Личное' }
    page.templates = [{ id: 't', name: 'Пример', body: null, subs: [], values }]
    const row = makeRec({ values, valueOrigins: { qty: 'old' }, stockBuy: { private: true }, stockUnits: { private: 'кг' } })
    const doc = packSharedPage(page, [row], { metaAt: 123, includeDeleted: false })
    expect(JSON.stringify(doc)).not.toContain('private')
    expect(doc.records[0]?.values).toEqual({ f_dep: 'o_dairy', qty: 0 })
    const decoded = await decodeSnapshotToken(await encodeSnapshotToken(doc))
    const copy = materializeSharedPage(decoded.doc, { freshIds: true })
    const [department, quantity] = copy.page.props
    expect(department!.id).not.toBe('f_dep')
    expect(quantity!.id).not.toBe('qty')
    expect(copy.page.departmentPropId).toBe(department!.id)
    expect(copy.page.quantityPropId).toBe(quantity!.id)
    expect(copy.page.views[0]!.shown).toContain(department!.id)
    const copiedValues = { [department!.id]: department!.options![0]!.id, [quantity!.id]: 0 }
    expect(copy.records[0]?.values).toEqual(copiedValues)
    expect(copy.page.templates![0]!.values).toEqual(copiedValues)
    expect(copy.records[0]?.valueOrigins).toBeUndefined()
    const unassigned = { ...doc, page: { ...doc.page, quantityPropId: null, departmentPropId: null } }
    const older = { ...unassigned, records: [{ ...doc.records[0], values }] }
    const parsed = parseSharedPageText(JSON.stringify(older)).doc
    expect(parsed.page).toMatchObject({ quantityPropId: null, departmentPropId: null })
    expect(parsed.records[0]?.values).toEqual({ f_dep: 'o_dairy', qty: 0 })

    const narrower = makeShopPage()
    const newerSchema = packSharedPage(narrower, [], { metaAt: 456 })
    const merged = mergeSharedDocs(newerSchema, doc, narrower, new Map())
    expect(merged.mergedDoc.records[0]?.values).toEqual({ f_dep: 'o_dairy' })
    expect(merged.takeRecords[0]?.values).toEqual({ f_dep: 'o_dairy' })
  })

  it('flags newer format read-only when parsing a future SHARED_PAGE_FORMAT document', () => {
    const doc = packSharedPage(makeShopPage(), [makeRec()], { metaAt: 1000 })
    const future = JSON.stringify({ ...doc, format: SHARED_PAGE_FORMAT + 1 })
    const parsed = parseSharedPageText(future)
    expect(parsed.newer).toBe(true)
    expect(parsed.doc.page.title).toBe('Покупки')
  })
})

describe('mergeSharedDocs per-record LWW, personal layout safety, and move-out tombstones', () => {
  it('merges concurrent edits to distinct records while preserving personal page fields', () => {
    const localPage = makeShopPage({ favorite: 7, sectionId: 'sec_my', description: 'Моё' })
    const milkLocal = makeRec({ id: 'r_milk', text: 'Молоко', done: true, doneAt: 2000, updatedAt: 2000 })
    const breadLocal = makeRec({ id: 'r_bread', text: 'Хлеб', done: false, updatedAt: 1000 })
    const here = packSharedPage(localPage, [milkLocal, breadLocal], { metaAt: 1000 })

    // Partner renamed the page, kept milk old, and added Eggs
    const remotePage = makeShopPage({ title: 'Покупки · Суббота', views: [listView('Новый вид'), ...localPage.views] })
    const milkRemote = makeRec({ id: 'r_milk', text: 'Молоко', done: false, updatedAt: 1000 })
    const eggsRemote = makeRec({ id: 'r_eggs', text: 'Яйца', done: false, updatedAt: 2500 })
    const there = packSharedPage(remotePage, [milkRemote, breadLocal, eggsRemote], { metaAt: 2200 })

    const res = mergeSharedDocs(
      here,
      there,
      localPage,
      new Map([[milkLocal.id, milkLocal], [breadLocal.id, breadLocal]])
    )

    expect(res.ahead).toBe(true) // milkLocal (2000) > milkRemote (1000)
    expect(res.pageUpdate?.title).toBe('Покупки · Суббота')
    // Personal layout fields strictly preserved on pageUpdate
    expect(res.pageUpdate?.favorite).toBe(7)
    expect(res.pageUpdate?.sectionId).toBe('sec_my')
    expect(res.pageUpdate?.description).toBe('Моё')
    expect(res.pageUpdate?.views[0]?.from).toBeUndefined()
    expect(res.pageUpdate?.views[1]).toMatchObject({ from: 'pick', pages: ['p_private_other'] })
    expect(JSON.stringify(res.mergedDoc)).not.toContain('p_private_other')

    // Remote eggs taken locally with exact remote updatedAt
    expect(res.takeRecords.map(r => r.id)).toEqual(['r_eggs'])
    expect(res.takeRecords[0]?.updatedAt).toBe(2500)
    expect(res.takeRecords[0]?.pageId).toBe(localPage.id)

    // Merged document contains BOTH Josh's ticked milk and Partner's eggs
    const mergedMilk = res.mergedDoc.records.find(r => r.id === 'r_milk')!
    const mergedEggs = res.mergedDoc.records.find(r => r.id === 'r_eggs')!
    expect(mergedMilk.done).toBe(true)
    expect(mergedEggs.text).toBe('Яйца')
  })

  it('takes newer room content with identical personal stamps regardless of device clock order', () => {
    const page = makeShopPage()
    const binding: RelayShareBinding = { kind: 'relay', roomId: 'room', role: 'editor', encKey: 'example', createdAt: 1 }
    const shares = { [page.id]: { binding, updatedAt: 1 } }
    const a = makeRec({ updatedAt: 500, contentUpdatedAt: 200, favorite: 3, personalUpdatedAt: 300 })
    const b = { ...a, updatedAt: 400, contentUpdatedAt: 250, text: 'Новый текст' }
    const side = (record: Rec) => ({ ...emptySide(), shares, records: [record] })
    const result = mergeSides(side(a), side(b))
    const merged = result.take.records[0]!
    expect(merged).toMatchObject({ favorite: 3, contentUpdatedAt: 250, text: b.text })
    expect(mergeSides(side(b), side(a)).take.records).toEqual([merged])
    expect(mergeSides(side(merged), side(merged)).ahead).toBe(false)
  })

  it('emits a room tombstone without clobbering a record moved out to a private page', () => {
    const localPage = makeShopPage()
    const milkLocal = makeRec({ id: 'r_milk', updatedAt: 1000 })
    // User moved r_bread to private page p_home at timestamp 3000
    const movedBread = makeRec({ id: 'r_bread', pageId: 'p_home', text: 'Хлеб', updatedAt: 3000 })
    const here = packSharedPage(localPage, [milkLocal], { metaAt: 1000 })

    // Remote still has r_bread with older timestamp 1500
    const remoteBread = makeRec({ id: 'r_bread', text: 'Хлеб', updatedAt: 1500 })
    const there = packSharedPage(localPage, [milkLocal, remoteBread], { metaAt: 1000 })

    const res = mergeSharedDocs(
      here,
      there,
      localPage,
      new Map([[milkLocal.id, milkLocal]]),
      new Map([[movedBread.id, movedBread]])
    )

    expect(res.ahead).toBe(true)
    expect(res.takeRecords).toEqual([])
    expect(res.dropRecords).toEqual([])
    expect(res.mergedDoc.records.map(r => r.id)).toEqual(['r_milk'])
    // Move-out tombstone sits at fStamp - 1: beats older room edits (1500), loses to moved record (3000) in personal S3
    expect(res.mergedDoc.gone.r_bread).toBe(2999)
  })

  it('tracks ignoredForeignIds when remote record is newer than a colliding local foreign record and produces order-independent canonicalDocHash', async () => {
    const { canonicalDocHash } = await import('~/domain/sharedPage')
    const localPage = makeShopPage()
    const milk = makeRec({ id: 'r_milk', updatedAt: 1000 })
    const foreignBread = makeRec({ id: 'r_bread', pageId: 'p_home', text: 'Старый хлеб', updatedAt: 1000 })
    const here = packSharedPage(localPage, [milk], { metaAt: 1000 })
    const remoteBread = makeRec({ id: 'r_bread', text: 'Новый хлеб', updatedAt: 2000 })
    const there = packSharedPage(localPage, [milk, remoteBread], { metaAt: 1000 })

    const res = mergeSharedDocs(
      here,
      there,
      localPage,
      new Map([[milk.id, milk]]),
      new Map([[foreignBread.id, foreignBread]])
    )
    expect(res.takeRecords).toEqual([])
    expect(res.dropRecords).toEqual([])
    expect(res.ignoredForeignIds).toEqual(['r_bread'])

    const docA = packSharedPage(localPage, [milk, remoteBread], { metaAt: 1000 })
    const docB = packSharedPage(localPage, [remoteBread, milk], { metaAt: 1000 })
    expect(canonicalDocHash(docA)).toBe(canonicalDocHash(docB))
  })
})

describe('serverless #snapshot= codec', () => {
  it('round-trips compressed snapshot links and rejects tampered tokens', async () => {
    const page = makeShopPage()
    const recs = [
      makeRec({ id: 'r1', text: 'Молоко 2л' }),
      makeRec({ id: 'r2', text: 'Сыр пармезан', parentId: 'r1' })
    ]
    const doc = packSharedPage(page, recs, { metaAt: 5000, includeDeleted: false })
    const token = await encodeSnapshotToken(doc)
    const link = formatSnapshotLink(token, 'https://cerulean.example')
    expect(link.startsWith('https://cerulean.example/share#snapshot=s1')).toBe(true)

    const decoded = await decodeSnapshotToken(link)
    expect(decoded.newer).toBe(false)
    expect(decoded.doc.page.title).toBe('Покупки')
    expect(decoded.doc.records.map(r => r.text)).toEqual(['Молоко 2л', 'Сыр пармезан'])

    await expect(decodeSnapshotToken('https://cerulean.example/share#snapshot=s1z.notvalid!!!')).rejects.toThrow()
    await expect(decodeSnapshotToken('https://cerulean.example/share#snapshot=s1z.AAAA')).rejects.toThrow()
  })
})

describe('E2E room crypto and Relay / Shared S3 invite links', () => {
  it('encrypts/decrypts with AES-256-GCM and rejects tampered ciphertext or roomId AAD swap', async () => {
    const secrets = generateRoomSecrets()
    const plain = JSON.stringify({ hello: 'Покупки', n: 42 })
    const ct = await encryptRoomPayload(plain, secrets.encKey, secrets.roomId)

    expect(await decryptRoomPayload(ct, secrets.encKey, secrets.roomId)).toBe(plain)
    // Swapping roomId AAD must fail authentication
    await expect(decryptRoomPayload(ct, secrets.encKey, generateRoomSecrets().roomId)).rejects.toThrow()
    // Wrong key must fail authentication
    await expect(decryptRoomPayload(ct, generateRoomSecrets().encKey, secrets.roomId)).rejects.toThrow()
    // Tampering ciphertext byte must fail authentication
    const tampered = `${ct.slice(0, -4)}${ct.endsWith('AAAA') ? 'BBBB' : 'AAAA'}`
    await expect(decryptRoomPayload(tampered, secrets.encKey, secrets.roomId)).rejects.toThrow()
  })

  it('formats and parses Relay links without ever embedding ownerToken', async () => {
    const s = generateRoomSecrets()
    const editLink = formatRelayShareLink(s.roomId, s.encKey, 'https://cerulean.example', s.writeToken)
    const viewLink = formatRelayShareLink(s.roomId, s.encKey, 'https://cerulean.example')

    expect(editLink).not.toContain(s.ownerToken)
    expect(viewLink).not.toContain(s.ownerToken)
    expect(viewLink).not.toContain(s.writeToken)

    const parsedEdit = parseRelayHash(new URL(editLink).hash)
    expect(parsedEdit).toEqual({ encKey: s.encKey, writeToken: s.writeToken })
    const parsedView = parseRelayHash(new URL(viewLink).hash)
    expect(parsedView).toEqual({ encKey: s.encKey })

    expect(await sha256Hex(s.writeToken)).toMatch(/^[0-9a-f]{64}$/)
  })

  it('encodes/decodes plain and passphrase-protected Shared S3 invite links', async () => {
    const s = generateRoomSecrets()
    const invite = {
      roomId: s.roomId,
      encKey: s.encKey,
      s3: { bucket: 'family-bucket', keyId: 'YCAJEshared', secret: 'YCPsharedsecret', ...YANDEX },
      readonly: false
    }

    const plain = await encodeS3ShareInvite(invite)
    expect(plain.encrypted).toBe(false)
    const plainLink = formatS3ShareLink(plain.token, 'https://cerulean.example')
    const parsedPlain = parseS3ShareInput(plainLink)
    expect(parsedPlain?.kind).toBe('plain')
    if (parsedPlain?.kind === 'plain') expect(parsedPlain.invite).toEqual({ roomId: s.roomId, encKey: s.encKey, s3: invite.s3 })

    // Passphrase-encrypted (low iterations in unit test for speed)
    const enc = await encodeS3ShareInvite({ ...invite, readonly: true }, 'secret-code', { iterations: 1000 })
    expect(enc.encrypted).toBe(true)
    const encLink = formatS3ShareLink(enc.token, 'https://cerulean.example')
    const parsedEnc = parseS3ShareInput(encLink)
    expect(parsedEnc?.kind).toBe('encrypted')

    const decrypted = await decryptS3ShareToken(encLink, 'secret-code', { iterations: 1000 })
    expect(decrypted.roomId).toBe(s.roomId)
    expect(decrypted.readonly).toBe(true)
    expect(decrypted.s3.bucket).toBe('family-bucket')

    await expect(decryptS3ShareToken(encLink, 'wrong-pass', { iterations: 1000 })).rejects.toThrow()
  })
})

describe('bucket.ts FORMAT = 1 backwards-compatible shares sync', () => {
  it('merges shared-page bindings across devices by LWW, validates schema, and propagates revoke tombstones', () => {
    expect(FORMAT).toBe(1)
    const s = generateRoomSecrets()
    const binding: RelayShareBinding = {
      kind: 'relay',
      roomId: s.roomId,
      encKey: s.encKey,
      writeToken: s.writeToken,
      ownerToken: s.ownerToken,
      role: 'owner',
      createdAt: 1000
    }

    // Phone shares p_shop -> Laptop (no shares yet) pulls from personal S3
    const phoneSide = { ...emptySide(), shares: { p_shop: { binding, updatedAt: 2000 } } }
    const serialized = JSON.stringify(fileOf(phoneSide, 2000))
    const parsed = parseFile(serialized)
    expect(parsed.newer).toBe(false)
    expect(parsed.side.shares?.p_shop?.binding?.roomId).toBe(s.roomId)

    // Malformed share entries in an external file are dropped cleanly without crashing parseFile
    const rawWithBad = JSON.parse(serialized) as Record<string, unknown>
    ;(rawWithBad.shares as Record<string, unknown>).p_bad = { binding: { kind: 'relay', roomId: 123 }, updatedAt: 2500 }
    const parsedCleaned = parseFile(JSON.stringify(rawWithBad))
    expect(parsedCleaned.side.shares?.p_shop?.binding?.roomId).toBe(s.roomId)
    expect(parsedCleaned.side.shares?.p_bad).toBeUndefined()

    const laptopMerge = mergeSides(emptySide(), parsed.side)
    expect(laptopMerge.shares?.p_shop?.binding?.roomId).toBe(s.roomId)
    expect(laptopMerge.ahead).toBe(false)

    // Older client without `shares` field must not wipe newer client's shares
    const vsOldClient = mergeSides(phoneSide, emptySide())
    expect(vsOldClient.shares).toBeNull()
    expect(vsOldClient.ahead).toBe(true)

    // Phone revokes share (binding: null tombstone at 3000) -> Laptop pulls tombstone
    const revokedPhone = { ...emptySide(), shares: { p_shop: { binding: null, updatedAt: 3000 } } }
    const revokeMerge = mergeSides(phoneSide, revokedPhone)
    expect(revokeMerge.shares?.p_shop).toEqual({ binding: null, updatedAt: 3000 })
  })
})
