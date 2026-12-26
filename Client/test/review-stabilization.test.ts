import 'fake-indexeddb/auto'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { keepDraft, takeDraft } from '~/composables/useAppUpdate'
import { viewFilters } from '~/components/page/viewFilterModel'
import { RecoveryCopies } from '~/db/recovery'
import { Storage } from '~/db/idb'
import { modelDateSpans, modelDue, readModel, type LineContext } from '~/domain/auto'
import { DATA_KEY, firstMerge, FORMAT, noneGone, type Side } from '~/domain/bucket'
import { departmentStem } from '~/domain/departmentMemory'
import type { Snapshot } from '~/domain/export'
import { newEntry, newPage, newRecord } from '~/domain/factory'
import { planMove } from '~/domain/move'
import { promptInput, type ModelItem } from '~/domain/prompt'
import { convertValues, readDate } from '~/domain/props'
import { restoreStockView } from '~/domain/stock'
import { pageSubline } from '~/domain/summary'
import { listView } from '~/domain/templates'
import { stems, words } from '~/domain/text'
import type { PropDef } from '~/domain/types'
import { useCloudStore } from '~/stores/cloud'
import { useDataStore } from '~/stores/data'
import { useJournalStore } from '~/stores/journal'
import { fakeS3 } from './fakeS3'

const NOW = new Date(2026, 11, 21, 9, 0).getTime()
const TODAY = '2026-12-21'

function modelItem(part: Partial<ModelItem> & { text: string }): ModelItem {
  return {
    note: '',
    pageId: null,
    date: null,
    time: null,
    qty: null,
    option: null,
    ...part
  }
}

function dbName() {
  return `cerulean-stab-${Math.random().toString(36).slice(2)}`
}

function fakeLocalStorage() {
  const map = new Map<string, string>()
  const api = {
    get length() { return map.size },
    key: (i: number) => [...map.keys()][i] ?? null,
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => { map.set(k, v) },
    removeItem: (k: string) => { map.delete(k) },
    clear: () => { map.clear() }
  }
  const proxy = new Proxy(api, {
    ownKeys: () => [...map.keys()],
    getOwnPropertyDescriptor: (_, k) => typeof k === 'string' && map.has(k)
      ? { enumerable: true, configurable: true, value: map.get(k) }
      : undefined
  })
  vi.stubGlobal('localStorage', proxy)
  return map
}

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('PR #30–#31 stabilization regressions', () => {
  it('folds ё to е in words(), stems() and departmentStem()', () => {
    expect(words('Мёд и свёкла')).toEqual(['мед', 'и', 'свекла'])
    expect(stems('Мёд')).toEqual(stems('Мед'))
    expect(departmentStem('Свёкла')).toBe(departmentStem('Свекла'))
  })

  it('excludes stock amount properties from promptInput and readModel, rejects bogus URLs/dates, and supports 7:30 + bounded spans', () => {
    const amountProp: PropDef = { id: 'amt', name: 'Осталось', type: 'number', normProp: 'nrm' }
    const normProp: PropDef = { id: 'nrm', name: 'Норма', type: 'number' }
    const urlProp: PropDef = { id: 'url', name: 'Ссылка', type: 'url' }
    const dateProp: PropDef = { id: 'dt', name: 'Дата', type: 'date' }
    const page = newPage({
      id: 'p1',
      title: 'Продукты',
      props: [amountProp, normProp, urlProp, dateProp],
      stocks: [{ amountProp: 'amt', normProp: 'nrm', buyViewId: 'v1' }]
    })
    const inbox = newPage({ id: 'in', kind: 'inbox', title: 'Входящие' })

    const prompt = JSON.parse(promptInput('Молоко', [page], NOW)) as { pages: { props: { id: string }[] }[] }
    expect(prompt.pages[0]!.props.map(p => p.id)).toEqual(['url', 'dt'])

    expect(readDate('2026-02-31')).toBeNull()
    expect(readDate('2026-02-28')).toBe('2026-02-28')

    const item = modelItem({
      text: 'Молоко',
      pageId: page.id,
      date: TODAY,
      time: '19:30',
      dateParts: ['7:30'],
      values: { amt: '99', nrm: '5', url: 'нет', dt: '2026-02-31' }
    })
    const ctx: LineContext = { pages: [inbox, page], inboxId: inbox.id, now: NOW, place: null, rows: {}, today: false, day: null }
    const drafts = readModel({ kind: 'record', items: [item] }, 'Молоко в 7:30', '', ctx)
    expect(drafts[0]!.values).toEqual({})
    expect(drafts[0]!.due).toEqual({ date: TODAY, time: '7:30' })

    expect(modelDateSpans('Завтрак и сразу дело', modelItem({
      text: 'Дело', date: TODAY, dateParts: ['в', 'ср']
    }))).toEqual([])
    expect(modelDue('Поезд в 7:30', modelItem({
      text: 'Поезд', date: TODAY, time: '19:30', dateParts: ['в', '7:30']
    }), NOW)).toEqual({ date: TODAY, time: '7:30' })
  })

  it('respects skipped captured URL across distinct model-routed pages', () => {
    const linkProp: PropDef = { id: 'u1', name: 'Ссылка', type: 'url' }
    const inbox = newPage({ id: 'in', kind: 'inbox', title: 'Входящие' })
    const p1 = newPage({ id: 'p1', title: 'Статьи', props: [linkProp] })
    const item = modelItem({
      text: 'Прочитать',
      pageId: p1.id,
      values: { u1: 'https://example.com/' }
    })
    const ctx: LineContext = {
      pages: [inbox, p1],
      inboxId: inbox.id,
      now: NOW,
      place: null,
      rows: {},
      today: false,
      day: null,
      skippedProps: new Set(['u1'])
    }
    const drafts = readModel({ kind: 'record', items: [item] }, 'Прочитать https://example.com', '', ctx)
    expect(drafts[0]!.values.u1).toBeUndefined()
    expect(drafts[0]!.text).toContain('https://example.com')
  })

  it('preserves prop unit when converting text to select and remaps same-id select options on planMove', () => {
    const qty: PropDef = { id: 'q', name: 'Количество', type: 'text', unit: 'л' }
    const rec = newRecord({ id: 'r1', pageId: 'p1', text: 'Молоко', values: { q: '2' } })
    const converted = convertValues(qty, 'select', [[rec.id, rec.values.q!]], NOW, () => 'opt-1')
    expect(converted.prop.options?.map(o => o.name)).toEqual(['2 л'])

    const from = newPage({
      id: 'p1',
      title: 'A',
      props: [{ id: 'dept', name: 'Отдел', type: 'select', options: [{ id: 'optA', name: 'Молочное' }] }]
    })
    const to = newPage({
      id: 'p2',
      title: 'B',
      props: [{ id: 'dept', name: 'Отдел', type: 'select', options: [{ id: 'optB', name: 'молочное' }] }]
    })
    const row = newRecord({ id: 'r2', pageId: from.id, text: 'Кефир', values: { dept: 'optA' } })
    const planned = planMove([[row]], to, { [row.id]: row }, { [from.id]: from, [to.id]: to }, {})
    expect(planned?.updates[0]!.values.dept).toBe('optB')
  })

  it('restores stock buy view honoring hasDone=false and enables inline stock section when no separate stock view exists', () => {
    const page = newPage({
      id: 'p1',
      title: 'Инвентарь',
      hasDone: false,
      props: [
        { id: 'amt', name: 'Осталось', type: 'number', normProp: 'nrm' },
        { id: 'nrm', name: 'Норма', type: 'number' }
      ],
      stocks: [{ amountProp: 'amt', normProp: 'nrm' }],
      views: []
    })
    const restored = restoreStockView(page, page.stocks![0]!, 'buy', 'v-buy')
    expect(restored).not.toBeNull()
    const buyView = restored!.views.find(v => v.id === 'v-buy')!
    expect(buyView.filter).toEqual([])
    expect(buyView.stock?.section).toBe(true)
  })

  it('evaluates firstView filters with page and now in pageSubline', () => {
    const flag: PropDef = { id: 'f1', name: 'Важно', type: 'checkbox' }
    const page = newPage({
      id: 'p1',
      title: 'Дела',
      props: [flag],
      views: [listView('Список', { filter: [{ field: 'f1', op: 'is', value: true }] })]
    })
    const r1 = newRecord({ id: 'r1', pageId: page.id, text: 'Важное', values: { f1: true }, addedAt: NOW })
    const r2 = newRecord({ id: 'r2', pageId: page.id, text: 'Обычное', values: {}, addedAt: NOW })
    expect(pageSubline(page, [r1, r2], NOW)).toBe('1 запись')
  })

  it('remaps template body mentions and entry links during firstMerge', () => {
    const localInbox = newPage({ id: 'in-local', kind: 'inbox', title: 'Входящие', updatedAt: 10 })
    const remoteInbox = newPage({ id: 'in-remote', kind: 'inbox', title: 'Входящие', updatedAt: 20 })
    const localPage = newPage({
      id: 'p-local',
      title: 'Заметки',
      updatedAt: 30,
      templates: [{
        id: 't1',
        name: 'Шаблон',
        subs: [],
        body: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'mention', attrs: { id: localInbox.id, label: 'Входящие' } }] }] }
      }]
    })
    const entry = newEntry({ at: 30, text: 'test', kind: 'routed', recordIds: [], links: [localInbox.id], updatedAt: 30 })
    const here: Side = {
      pages: [localInbox, localPage],
      records: [],
      sections: [],
      entries: [entry],
      gone: noneGone(),
      settings: null,
      learned: { at: 0, value: {} }
    }
    const there: Side = {
      pages: [remoteInbox],
      records: [],
      sections: [],
      entries: [],
      gone: noneGone(),
      settings: null,
      learned: { at: 0, value: {} }
    }
    const res = firstMerge(here, there)
    const mergedPage = res.here.pages.find(p => p.id === localPage.id)!
    const mentionId = mergedPage.templates![0]!.body!.content![0]!.content![0]!.attrs!.id
    expect(mentionId).toBe(remoteInbox.id)
    expect(res.here.entries[0]!.links).toEqual([remoteInbox.id])
  })

  it('cleans stale entry links and links split records on journal.refile', async () => {
    setActivePinia(createPinia())
    const data = useDataStore()
    await data.init({ dbName: dbName() })
    const journal = useJournalStore()
    const target = data.createPage({ title: 'Задачи' })
    const linked = data.createPage({ title: 'Проект А' })
    const raw = 'Первая задача, вторая про @Проект А'
    const filed = journal.write(raw, [{ pageId: data.inbox.id, by: 'auto', text: raw, note: '', due: null, values: {} }], {
      here: () => false,
      links: [linked.id]
    })
    expect(data.records[filed.ids[0]!]!.links).toEqual([linked.id])

    const refiled = await journal.refile(filed, [
      { pageId: target.id, by: 'auto', text: 'Первая задача', note: '', due: null, values: {} },
      { pageId: target.id, by: 'auto', text: 'Вторая про @Проект А', note: '', due: null, values: {} }
    ], { here: () => false })
    expect(refiled).not.toBeNull()
    expect(refiled!.ids).toHaveLength(2)
    expect(data.records[refiled!.ids[0]!]!.links).toBeUndefined()
    expect(data.records[refiled!.ids[1]!]!.links).toEqual([linked.id])
  })

  it('backdates Quick Start records past the fresh-highlight window while keeping seed unset', async () => {
    setActivePinia(createPinia())
    const data = useDataStore()
    await data.init({ dbName: dbName() })
    const blank = data.createPage({ title: '' })
    const before = Date.now()
    const applied = data.applyQuickStart(blank.id)
    expect(applied).not.toBeNull()
    const rows = data.recordsOf(blank.id)
    expect(rows.length).toBeGreaterThan(0)
    for (const r of rows) {
      expect(r.seed).toBeFalsy()
      expect(before - r.addedAt).toBeGreaterThanOrEqual(9_500)
      expect(r.addedAt).toBeLessThanOrEqual(applied!.seenAt)
    }
  })

  it('unblocks deadlocked conflicted edits via discardConflictedEdits and clears storage on init error', async () => {
    fakeLocalStorage()
    setActivePinia(createPinia())
    const data = useDataStore()
    const name = dbName()
    await data.init({ dbName: name })
    const rec = data.addRecord({ pageId: data.inbox.id, text: 'Initial' })
    await data.flush()

    const putSpy = vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(() => {
      throw new DOMException('Full', 'QuotaExceededError')
    })
    data.updateRecord(rec.id, { text: 'Local conflicting edit' })
    await data.flush()
    putSpy.mockRestore()

    // Simulate peer committing a newer version while this tab has an unsaved edit.
    const peer = await Storage.open(name)
    await peer.putMany('records', [{ ...rec, text: 'Peer saved', updatedAt: (rec.updatedAt ?? 0) + 5000 }])
    await peer.flush()
    peer.close()

    await data.retryEdits()
    expect(data.unsaved).toBe(true)
    expect(data.editConflict).toBe(true)
    expect(await data.canReload()).toBe(false)

    await data.discardConflictedEdits()
    expect(data.unsaved).toBe(false)
    expect(data.editConflict).toBe(false)
    expect(data.records[rec.id]!.text).toBe('Peer saved')
    expect(await data.canReload()).toBe(true)

    // Init catch must close storage and block canReload()
    setActivePinia(createPinia())
    const broken = useDataStore()
    vi.spyOn(Storage, 'open').mockRejectedValueOnce(new Error('IDB blocked'))
    await broken.init({ dbName: dbName() })
    expect(broken.storageError).toContain('IDB blocked')
    expect(await broken.canReload()).toBe(false)
  })

  it('migrates legacy schemaVersion=0 snapshots inside addSnapshot', async () => {
    setActivePinia(createPinia())
    const data = useDataStore()
    await data.init({ dbName: dbName() })
    const legacyPage = newPage({
      id: 'legacy-p1',
      title: 'Архивный список',
      props: [{ id: 'rel', name: 'Связь', type: 'relation' as unknown as PropDef['type'] }],
      views: [listView('Список')]
    })
    const legacyRec = newRecord({
      id: 'legacy-r1',
      pageId: legacyPage.id,
      text: 'Старая заметка',
      values: { rel: 'Проект' }
    })
    const snap: Snapshot = {
      app: 'cerulean',
      version: 1,
      schemaVersion: 0,
      exportedAt: NOW,
      pages: [legacyPage],
      records: [legacyRec],
      sections: [],
      entries: [],
      settings: data.snapshot().settings,
      learned: {}
    }
    const added = await data.addSnapshot(snap)
    expect(added.records).toHaveLength(1)
    const importedPage = data.livePages.find(p => p.title === 'Архивный список')
    expect(importedPage?.props.find(p => p.name === 'Связь')?.type).toBe('text')
  })

  it('preserves pending local changes when remote S3 bucket has a newer format', async () => {
    const keyId = 'YCAJEtestkey'
    const secret = 'YCPtestsecret0042'
    const s3 = fakeS3({ [keyId]: secret })
    vi.stubGlobal('fetch', s3.fetch)

    setActivePinia(createPinia())
    const data = useDataStore()
    await data.init({ dbName: dbName() })
    const cloud = useCloudStore()

    const localRec = data.addRecord({ pageId: data.inbox.id, text: 'Локальная запись' })
    await data.flush()

    const remoteBody = JSON.stringify({
      app: 'cerulean',
      format: FORMAT + 1,
      updatedAt: NOW,
      by: 'other-device',
      pages: [newPage({ id: 'remote-in', kind: 'inbox', title: 'Входящие', updatedAt: NOW - 1000 })],
      records: [],
      sections: [],
      entries: [],
      gone: noneGone(),
      settings: null,
      learned: { at: 0, value: {} }
    })
    s3.objects.set(`cerulean-test/${DATA_KEY}`, { body: remoteBody, etag: '"e1"' })

    const res = await cloud.connect({
      bucket: 'cerulean-test',
      keyId,
      secret
    })
    expect(res.ok).toBe(true)
    expect(data.cloud?.newer).toBe(true)
    expect(data.cloud?.synced).toBe(0)
    expect(data.pendingAfter(data.cloud!.synced).count).toBeGreaterThan(0)
    expect(Object.values(data.records).some(r => r.id === localRec.id)).toBe(true)

    // Subsequent 304 round trip must also keep synced at 0 while newer=true and local changes are ahead
    await cloud.roundTrip()
    expect(data.cloud?.synced).toBe(0)
    await cloud.disconnect()
  })

  it('clears corrupt/stale update drafts, cleans corrupt recovery keys, and hides raw filter IDs', () => {
    const store = new Map<string, string>()
    vi.stubGlobal('sessionStorage', {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => { store.set(k, v) },
      removeItem: (k: string) => { store.delete(k) }
    })

    store.set('cerulean:update-draft', '{corrupt-json')
    expect(takeDraft('home')).toBeNull()
    expect(store.size).toBe(0)

    store.set('cerulean:update-draft', JSON.stringify({
      where: 'page:p1', title: 'Stale', note: '', links: [], picked: null, savedAt: Date.now() - 300_000
    }))
    expect(keepDraft({ where: 'home', title: 'Fresh', note: '', links: [], picked: null })).toBe(true)
    expect(takeDraft('home')).toEqual({ where: 'home', title: 'Fresh', note: '', links: [], picked: null })

    const ls = fakeLocalStorage()
    const name = dbName()
    ls.set(`${name}:recovery:ds-new:other-tab:records:bad`, '{broken')
    ls.set(`${name}:recovery:ds-old:other-tab:records:old`, JSON.stringify({ kind: 'records', base: 1, value: newRecord({ id: 'old', pageId: 'p1', text: 'Old' }) }))
    const recCopies = new RecoveryCopies(name, 'ds-new')
    expect(recCopies.load()).toEqual([])
    expect(ls.has(`${name}:recovery:ds-new:other-tab:records:bad`)).toBe(false)
    recCopies.pruneOtherDatasets()
    expect(ls.has(`${name}:recovery:ds-old:other-tab:records:old`)).toBe(false)

    const p = newPage({ id: 'p1', title: 'Test', props: [{ id: 'sel', name: 'Отдел', type: 'select', options: [] }] })
    const v = listView('Список', {
      filter: [{ field: 'done', op: 'is', value: false }],
      selectFilters: { sel: ['opt_raw_id_1'], deleted_prop_id: ['opt_raw_id_2'] }
    })
    const { chips } = viewFilters(p, v)
    expect(chips.map(c => c.label)).toEqual(['Отдел: Удалённый вариант', 'Удалённое свойство: Удалённый вариант'])
    expect(chips.map(c => c.label).join(' ')).not.toMatch(/opt_raw_id|deleted_prop_id/)
  })

  it('batches bulk record operations into single IDB writes without double-writing rehomed descendants', async () => {
    setActivePinia(createPinia())
    const data = useDataStore()
    const name = dbName()
    await data.init({ dbName: name })
    const page = data.createPage({ title: 'Массовые' })
    const recs = [1, 2, 3, 4].map(i => data.addRecord({ pageId: page.id, text: `Строка ${i}` }))
    const child = data.addRecord({ pageId: page.id, parentId: recs[0]!.id, text: 'Подпункт' })
    await data.flush()

    const txSpy = vi.spyOn(Storage.prototype, 'putMany')

    data.bulkSetDue(recs, { date: '2026-12-25' })
    await data.flush()
    expect(txSpy).toHaveBeenCalledTimes(1)

    txSpy.mockClear()
    data.bulkToggleDone(recs, true)
    await data.flush()
    expect(txSpy).toHaveBeenCalledTimes(1)

    txSpy.mockClear()
    data.removeRecords(recs.map(r => r.id))
    await data.flush()
    expect(txSpy).toHaveBeenCalledTimes(1)
    expect(data.records[child.id]?.deletedAt).not.toBeNull()

    // Rehome restore (when host page is deleted) must write every record + child once in a single batch
    data.removePage(page.id)
    await data.flush()
    txSpy.mockClear()
    data.restoreRecords([recs[0]!.id, recs[1]!.id])
    await data.flush()
    expect(txSpy).toHaveBeenCalledTimes(1)
    expect(txSpy.mock.calls[0]![1]).toHaveLength(3) // recs[0], child, recs[1] — zero double-write
    expect(data.records[child.id]?.pageId).toBe(data.inbox.id)
  })

  it('keeps markCopied best-effort under QuotaExceededError and auto-retires identical recovery copies on startup', async () => {
    const ls = fakeLocalStorage()
    setActivePinia(createPinia())
    const data = useDataStore()
    const name = dbName()
    await data.init({ dbName: name })
    const rec = data.addRecord({ pageId: data.inbox.id, text: 'Сохранено' })
    await data.flush()

    const beforeCopied = data.settings.copiedAt
    const origPut = IDBObjectStore.prototype.put
    const spy = vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(function (this: IDBObjectStore, value, key) {
      if (this.name === 'meta' && key === 'settings') throw new DOMException('Full', 'QuotaExceededError')
      return origPut.call(this, value, key)
    })

    const ok = await data.markCopied(NOW)
    expect(ok).toBe(false)
    expect(data.writeFailed).toBeNull()
    expect(data.settings.copiedAt).toBe(beforeCopied)
    spy.mockRestore()

    expect(await data.markCopied(NOW)).toBe(true)
    expect(data.settings.copiedAt).toBe(NOW)

    // Seed a recovery copy from another tab whose content is already identical to IDB, plus a stray dataset key
    const db = await Storage.open(name)
    const loaded = await db.load()
    const ds = loaded.meta.get('datasetId') as string
    db.close()
    const identicalKey = `${name}:recovery:${ds}:dead-tab:records:${rec.id}`
    ls.set(identicalKey, JSON.stringify({ kind: 'records', base: rec.updatedAt!, value: data.records[rec.id] }))
    const strayKey = `${name}:recovery:ancient-ds:dead-tab:records:x`
    ls.set(strayKey, JSON.stringify({ kind: 'records', base: 1, value: newRecord({ id: 'x', pageId: 'p1', text: 'Old' }) }))

    setActivePinia(createPinia())
    const reopened = useDataStore()
    await reopened.init({ dbName: name })
    expect(reopened.recovery).toBeNull()
    expect(ls.has(identicalKey)).toBe(false)
    expect(ls.has(strayKey)).toBe(false)
  })
})
