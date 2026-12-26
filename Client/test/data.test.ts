// Keeping data (v22 items 27, 28, 29 and the storage side of 9): the copy reminder, import, two tabs, refused writes
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { useJournalStore } from '~/stores/journal'
import { useDataStore } from '~/stores/data'
import { demo } from '~/domain/seed'
import { addedText, measure, mergeSnapshot, sizeText, toJSON, parseSnapshot, StockImportConflict, type Snapshot } from '~/domain/export'
import { copyDue } from '~/domain/keep'
import { retainedText } from '~/domain/importUndo'
import { DEFAULT_SETTINGS, newPage, newRecord, newSection } from '~/domain/factory'
import { TabSync } from '~/db/sync'
import { noteDoc } from '~/domain/body'
import { enableStock } from '~/domain/stock'
import { groupRecords } from '~/domain/views'
import { listView } from '~/domain/templates'
import { emptySide, mergeSides } from '~/domain/bucket'

const DAY = 86400000
let n = 0

/** One tab of the app; two of them on the same database name are two tabs of one browser */
async function tab(dbName = `data-${++n}`, opts: { demo?: boolean } = {}) {
  setActivePinia(createPinia())
  const data = useDataStore()
  await data.init({ ...opts, dbName })
  return { data, dbName }
}

/** A copy saved on another device, as a file reads it back */
function fileFrom(change?: (d: ReturnType<typeof demo>) => void, source = demo()): Snapshot {
  const d = parseSnapshot(toJSON({ ...source, settings: { ...DEFAULT_SETTINGS }, learned: {} }))
  change?.(d)
  return parseSnapshot(toJSON(d))
}

/** What the user has, for comparing before and after (ids, order of keys and the sync stamp of an undone change aside) */
function state(data: ReturnType<typeof useDataStore>) {
  const sort = <T extends { id: string }>(xs: T[]) => JSON.parse(JSON.stringify([...xs].sort((a, b) => a.id.localeCompare(b.id)), (k, v) => k === 'updatedAt' ? undefined : v))
  return {
    pages: sort(Object.values(data.pages)),
    records: sort(Object.values(data.records)),
    sections: sort(Object.values(data.sections)),
    learned: { ...data.learned }
  }
}

afterEach(() => {
  vi.restoreAllMocks()
  Reflect.deleteProperty(globalThis.navigator, 'storage')
})

describe('the copy reminder on Главная', () => {
  const now = Date.UTC(2026, 9, 19)
  const recs = (k: number, at: number) => Array.from({ length: k }, () => newRecord({ pageId: 'p', text: 'x', addedAt: at }))
  const fresh = { copiedAt: 0, copyHiddenAt: 0, startedAt: now - 5 * DAY }

  it('never shows once the browser keeps the data', () => {
    expect(copyDue(fresh, recs(40, now), now, true)).toBe(false)
    expect(copyDue({ ...fresh, copiedAt: now - 90 * DAY }, [], now, true)).toBe(false)
  })

  it('before any copy: after 20 records written here, or a month after the first run', () => {
    expect(copyDue(fresh, recs(19, now), now, false)).toBe(false)
    expect(copyDue(fresh, recs(20, now), now, false)).toBe(true)
    expect(copyDue(fresh, recs(20, now), now, null)).toBe(true)
    // The demo's records were there before the first run: they do not count
    expect(copyDue(fresh, recs(40, now - 6 * DAY), now, false)).toBe(false)
    expect(copyDue({ ...fresh, startedAt: now - 31 * DAY }, recs(1, now), now, false)).toBe(true)
    expect(copyDue({ ...fresh, startedAt: now - 31 * DAY }, [], now, false)).toBe(false)
  })

  it('after a copy: once a month; «Не сейчас» puts it off for a month', () => {
    const at = new Date(2026, 0, 1, 15).getTime()
    for (const reset of [{ copiedAt: at }, { copiedAt: at - DAY, copyHiddenAt: at }]) {
      expect(copyDue({ ...fresh, ...reset }, [], at + 30 * DAY - 1, false)).toBe(false)
      expect(copyDue({ ...fresh, ...reset }, [], at + 30 * DAY, false)).toBe(true)
    }
    expect(copyDue({ ...fresh, copiedAt: now - 10 * DAY }, recs(40, now), now, false)).toBe(false)
    expect(copyDue({ ...fresh, copiedAt: now - 37 * DAY }, [], now, false)).toBe(true)
    expect(copyDue({ ...fresh, copiedAt: now - 37 * DAY, copyHiddenAt: now - 2 * DAY }, [], now, false)).toBe(false)
    expect(copyDue({ ...fresh, copiedAt: now - 70 * DAY, copyHiddenAt: now - 31 * DAY }, [], now, false)).toBe(true)
  })

  it('does not show on the demo, which starts counting at its first run', async () => {
    const { data } = await tab(undefined, { demo: true })
    expect(data.settings.startedAt).toBeGreaterThan(0)
    expect(copyDue(data.settings, Object.values(data.records), Date.now(), false)).toBe(false)
  })

  it('asks the browser to keep the data once, at the first record', async () => {
    const persist = vi.fn(async () => true)
    Object.defineProperty(globalThis.navigator, 'storage', {
      value: { persist, persisted: async () => false },
      configurable: true
    })
    const { data } = await tab(undefined, { demo: true })
    await vi.waitFor(() => expect(data.persisted).toBe(false))
    const inbox = data.inbox.id
    data.addRecord({ pageId: inbox, text: 'первая' })
    data.addRecord({ pageId: inbox, text: 'вторая' })
    await vi.waitFor(() => expect(data.persisted).toBe(true))
    expect(persist).toHaveBeenCalledTimes(1)
    expect(data.settings.persistAsked).toBe(true)
  })
})

describe('«Загрузить копию»', () => {
  it('counts what a copy holds, in Russian plural forms', () => {
    expect(sizeText({ pages: 24, records: 594 })).toBe('24 страницы и 594 записи')
    expect(sizeText({ pages: 6, records: 26 })).toBe('6 страниц и 26 записей')
    expect(addedText({ pages: 24, records: 594 })).toBe('Добавлено 24 страницы и 594 записи')
    expect(addedText({ pages: 0, records: 3 })).toBe('Добавлено 3 записи')
    expect(addedText({ pages: 1, records: 21 })).toBe('Добавлена 1 страница и 21 запись')
    expect(addedText({ pages: 0, records: 11 })).toBe('Добавлено 11 записей')
    const d = demo()
    expect(measure(d).pages).toBe(d.pages.filter(p => p.kind === 'page' && !p.deletedAt).length)
  })

  it('keeps namesakes separate on reimport and never guesses between two matching titles', async () => {
    const { data } = await tab()
    const first = data.createPage({ title: 'Plans' })
    const second = data.createPage({ title: 'Plans' })
    data.addRecord({ pageId: second.id, text: 'Parent' })
    const parent = data.addRecord({ pageId: second.id, text: 'Parent', links: [first.id] })
    data.addRecord({ pageId: second.id, parentId: parent.id, text: 'Child' })
    await data.flush()
    const file = parseSnapshot(toJSON(data.snapshot()))
    const added = await data.addSnapshot(file)
    expect(added.records).toEqual([])
    expect(added.pages).toEqual([])
    expect(data.records[parent.id]).toMatchObject({ pageId: second.id, links: [first.id] })
    const remote = newPage({ title: 'Plans' })
    const row = newRecord({ pageId: remote.id, text: 'Independent' })
    const other = await data.addSnapshot({ ...file, pages: [remote], records: [row] })
    expect(other.pages).toEqual([remote.id])
    expect(data.records[row.id]!.pageId).toBe(remote.id)
  })

  it('merges pages by title and does not double records', () => {
    const here = demo()
    const file = fileFrom((d) => {
      const products = d.pages.find(p => p.title === 'Покупки')!
      const dept = products.props.find(p => p.name === 'Отдел')!
      const dairy = dept.options!.find(o => o.name === 'Молочное')!
      d.records.push(newRecord({ pageId: products.id, text: 'Кефир', values: { [dept.id]: dairy.id } }))
      d.records.find(r => r.pageId === products.id && r.text === 'Молоко')!.text = 'молоко'
      const tasks = d.pages.find(p => p.title === 'Задачи')!
      const tasksId = tasks.id
      tasks.id = 'p-tasks-file'
      for (const r of d.records) {
        if (r.pageId === tasksId) r.pageId = tasks.id
        if (r.guesses) r.guesses = r.guesses.map(id => id === tasksId ? tasks.id : id)
      }
      for (const e of d.entries) if (e.pageId === tasksId) e.pageId = tasks.id
      d.records.push(newRecord({ pageId: tasks.id, text: 'позвонить стоматологу' })) // the same as «Позвонить стоматологу» here
      const personal = d.sections.find(s => s.name === 'Личное')!
      const gifts = { ...d.pages.find(p => p.title === 'Книги')!, id: 'p-gifts', title: 'Подарки', sectionId: personal.id, props: [], favorite: null }
      d.pages.push(gifts)
      d.records.push(newRecord({ pageId: gifts.id, text: 'Книга маме' }))
    }, here)
    const m = mergeSnapshot({ ...here, learned: {} }, file)
    expect(m.sections).toEqual([])
    expect(m.pages.map(p => p.title)).toEqual(['Подарки'])
    expect(m.pages[0]!.sectionId).toBe(here.sections.find(s => s.name === 'Личное')!.id)
    expect(m.records.map(r => r.text).sort()).toEqual(['Кефир', 'Книга маме'])
    // Кефир lands on Покупки here, with the «Молочное» option of this Покупки
    const products = here.pages.find(p => p.title === 'Покупки')!
    const kefir = m.records.find(r => r.text === 'Кефир')!
    const dept = products.props.find(p => p.name === 'Отдел')!
    expect(kefir.pageId).toBe(products.id)
    expect(kefir.values[dept.id]).toBe(dept.options!.find(o => o.name === 'Молочное')!.id)
    expect(m.changed).toEqual([])
  })

  it('adds a file to what is here, and «Отменить» leaves the data as before', async () => {
    const { data, dbName } = await tab(undefined, { demo: true })
    const before = state(data)
    const file = fileFrom((d) => {
      const products = d.pages.find(p => p.title === 'Покупки')!
      // A property and an option this Покупки does not have
      products.props.push({ id: 'f-shop', name: 'Магазин', type: 'select', options: [{ id: 'o-x', name: 'Перекрёсток' }] })
      d.records.push(newRecord({ pageId: products.id, text: 'Кефир', values: { 'f-shop': 'o-x' } }))
      d.pages.push({ ...d.pages.find(p => p.title === 'Книги')!, id: 'p-films', title: 'Фильмы', favorite: null })
      d.records.push(newRecord({ pageId: 'p-films', text: 'Дюна' }))
    }, data.snapshot())
    const added = await data.addSnapshot(file)
    expect(addedText({ pages: added.pages.length, records: added.records.length })).toBe('Добавлена 1 страница и 2 записи')
    const products = data.livePages.find(p => p.title === 'Покупки')!
    expect(products.props.map(p => p.name)).toContain('Магазин')
    expect(data.livePages.filter(p => p.title === 'Покупки')).toHaveLength(1)
    expect(data.recordsOf(products.id).some(r => r.text === 'Кефир')).toBe(true)

    await data.takeBack(added)
    expect(state(data)).toEqual(before)
    await data.flush()
    setActivePinia(createPinia())
    const again = useDataStore()
    await again.init({ dbName })
    expect(state(again)).toEqual(before)
  })

  it('a copy of the same data adds nothing', async () => {
    const { data } = await tab(undefined, { demo: true })
    const file = parseSnapshot(toJSON(data.snapshot()))
    const added = await data.addSnapshot(file)
    expect(added.changed).toBe(false)
    expect([added.pages, added.records, added.sections]).toEqual([[], [], []])
  })

  it.each([
    ['https://example.test/Ab', 'https://example.test/ab', false],
    ['https://example.test/Ab', 'https://example.test/ab', true],
    ['example.test/Ab', 'example.test/ab', true],
    ['mailto:Ab@example.test', 'mailto:ab@example.test', true]
  ] as const)('keeps %s and %s distinct on a same-title page (existing choice: %s)', async (upper, lower, existing) => {
    const { data: source } = await tab()
    const title = 'Чтение'
    const page = source.createPage({ title, props: [
      { id: 'link', name: 'Адрес', type: 'url' },
      { id: 'status', name: 'Статус', type: 'select', options: [{ id: 'read', name: 'Прочитано' }] }
    ] })
    const urls = [upper, lower, upper]
    const ids = urls.map((link, i) => source.addRecord({
      pageId: page.id, text: `Статья ${i}`, values: { link, status: 'read' }
    }).id)
    await source.retypeProp(page.id, 'link', 'select')
    const file = parseSnapshot(toJSON(source.snapshot()))

    const { data, dbName } = await tab()
    const target = newPage({ title, props: [
      { id: 'state', name: 'Статус', type: 'select', options: [{ id: 'done', name: 'прочитано' }] }
    ] })
    if (existing) target.props.push({ id: 'address', name: 'Адрес', type: 'select', options: [{ id: 'local', name: lower }] })
    // Load the destination from a v1 backup without a schemaVersion.
    await data.importSnapshot(parseSnapshot(JSON.stringify({
      app: 'cerulean', version: 1, pages: [...data.snapshot().pages, target], records: []
    })))
    const before = state(data)
    const added = await data.addSnapshot(file)
    const { data: reopened } = await tab(dbName)
    const copy = parseSnapshot(toJSON(reopened.snapshot()))
    const props = copy.pages.find(p => p.id === target.id)!.props
    const link = props.find(p => p.name === 'Адрес')!
    const rows = ids.map(id => copy.records.find(r => r.id === id && r.pageId === target.id)!)
    expect(rows.map(r => link.options!.find(o => o.id === r.values[link.id])?.name)).toEqual(urls)
    expect(link.options).toHaveLength(2)
    if (existing) expect(rows[1]!.values[link.id]).toBe('local')
    expect(rows.map(r => r.values.state)).toEqual(['done', 'done', 'done'])
    expect((await reopened.addSnapshot(file)).changed).toBe(false)
    expect((await reopened.addSnapshot(copy)).changed).toBe(false)
    await reopened.takeBack(added)
    expect(state((await tab(dbName)).data)).toEqual(before)
  })

  it.each(['sections', 'pages', 'records', 'learned'])('rolls back a refused %s write before notifying anyone and can retry the same file', async (part) => {
    const { data, dbName } = await tab()
    const before = state(data)
    const section = newSection('Каталог', 0)
    const page = newPage({ title: 'Кино', sectionId: section.id })
    const rec = newRecord({ pageId: page.id, text: 'Дюна' })
    const file = parseSnapshot(toJSON({ ...data.snapshot(), sections: [section], pages: [page], records: [rec], learned: { кино: page.id } }))
    const change = vi.fn()
    data.onChange(change)
    const post = vi.spyOn(TabSync.prototype, 'post')
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const put = IDBObjectStore.prototype.put
    const fail = vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(function (this: IDBObjectStore, value, key) {
      const request = put.call(this, value, key)
      if (this.name === part || (this.name === 'meta' && key === part)) request.onsuccess = () => this.transaction.abort()
      return request
    })
    await expect(data.addSnapshot(file)).rejects.toThrow()
    expect(state((await tab(dbName)).data)).toEqual(before)
    expect(state(data)).toEqual(before)
    expect(change).not.toHaveBeenCalled()
    expect(post).not.toHaveBeenCalled()
    fail.mockRestore()
    await data.addSnapshot(file)
    expect(change).toHaveBeenCalledOnce()
    expect(data.learned.кино).toBe(page.id)
    const { data: reopened } = await tab(dbName)
    expect(reopened.sections[section.id]?.name).toBe('Каталог')
    expect(reopened.pages[page.id]?.sectionId).toBe(section.id)
    expect(reopened.records[rec.id]?.text).toBe('Дюна')
    expect(reopened.records[rec.id]?.pageId).toBe(page.id)
    expect(reopened.learned.кино).toBe(page.id)
    expect((await reopened.addSnapshot(file)).changed).toBe(false)
  })

  it('aborts undo if a new child is queued as its parent is deleted, then retries safely', async () => {
    const { data, dbName } = await tab()
    const page = newPage({ title: 'Кино' })
    const rec = newRecord({ pageId: page.id, text: 'Дюна' })
    const added = await data.addSnapshot(parseSnapshot(toJSON({ ...data.snapshot(), pages: [page], records: [rec] })))
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const remove = IDBObjectStore.prototype.delete
    vi.spyOn(IDBObjectStore.prototype, 'delete').mockImplementationOnce(function (this: IDBObjectStore, key) {
      const request = remove.call(this, key)
      request.onsuccess = () => data.addRecord({ pageId: page.id, parentId: rec.id, text: 'Часть 2' })
      return request
    })
    await expect(data.takeBack(added)).rejects.toThrow()
    await data.flush()
    expect(data.records[rec.id]).toBeDefined()
    expect(data.side().gone.records[rec.id]).toBeUndefined()
    const again = (await tab(dbName)).data
    expect(again.subitemsOf(rec.id).map(r => r.text)).toEqual(['Часть 2'])
    expect(again.records[rec.id]).toBeDefined()
    expect(await data.takeBack(added)).toMatchObject({ pages: 1, records: 1 })
  })

  it.each(['new page', 'existing page', 'top level', 'existing section'])('restores just the path for a queued peer creation on %s', async (kind) => {
    const { data, dbName } = await tab()
    const section = kind === 'existing section' ? data.createSection('Каталог') : newSection('Каталог', 0)
    const page = kind === 'existing page' ? data.inbox : newPage({ title: 'Кино', sectionId: section.id })
    const root = newRecord({ pageId: page.id, text: 'Список' })
    const parent = newRecord({ pageId: page.id, parentId: root.id, text: 'Дюна' })
    const unused = newRecord({ pageId: page.id, text: 'Другое' })
    const added = await data.addSnapshot(parseSnapshot(toJSON({
      ...data.snapshot(), sections: [section], pages: [page], records: [root, parent, unused]
    })))
    const peer = (await tab(dbName)).data
    const nested = kind !== 'top level'
    let child = ''
    const remove = IDBObjectStore.prototype.delete
    vi.spyOn(IDBObjectStore.prototype, 'delete').mockImplementationOnce(function (this: IDBObjectStore, key) {
      const request = remove.call(this, key)
      request.onsuccess = () => {
        peer.visitPage(page.id)
        child = peer.addRecord({ pageId: page.id, parentId: nested ? parent.id : null, text: 'Часть 2' }).id
        peer.updateRecord(child, { text: 'Новое название' })
        peer.visitPage(page.id)
      }
      return request
    })
    await data.takeBack(added)
    await Promise.all([data.flush(), peer.flush()])
    const again = (await tab(dbName)).data
    expect(again.records[child]?.text).toBe('Новое название')
    expect(again.pages[page.id]).toBeDefined()
    expect(peer.pages[page.id]?.updatedAt).toBe(again.pages[page.id]?.updatedAt)
    if (kind !== 'existing page') {
      expect(again.pages[page.id]!.sectionId).toBe(section.id)
      expect(again.sections[section.id]).toBeDefined()
    }
    expect(again.recordsOf(page.id).map(r => r.id)).toContain(nested ? root.id : child)
    if (nested) {
      expect(again.subitemsOf(root.id).map(r => r.id)).toContain(parent.id)
      expect(again.subitemsOf(parent.id).map(r => r.id)).toContain(child)
    } else expect(again.records[root.id]).toBeUndefined()
    expect(again.records[unused.id]).toBeUndefined()
    expect(again.side().gone.records[unused.id]).toBeGreaterThan(0)
    const merged = mergeSides(again.side(), { ...emptySide(), gone: again.side().gone })
    expect(merged.drop.pages).not.toContain(page.id)
    expect(merged.drop.sections).not.toContain(section.id)
    expect(merged.drop.records).toEqual([])
    expect(peer.restoredImport).toMatchObject({
      pages: kind === 'existing page' ? 0 : 1,
      records: nested ? 2 : 0,
      sections: kind === 'existing page' || kind === 'existing section' ? 0 : 1
    })
  })

  it('publishes the recovery only after the new record commits and preserves the newer page', async () => {
    const { data, dbName } = await tab()
    const page = newPage({ title: 'Кино' })
    const parent = newRecord({ pageId: page.id, text: 'Фильм' })
    const added = await data.addSnapshot(parseSnapshot(toJSON({ ...data.snapshot(), pages: [page], records: [parent] })))
    const peer = (await tab(dbName)).data
    vi.spyOn(TabSync.prototype, 'post').mockImplementation(() => {})
    data.updatePage(page.id, { title: 'Фильмы' })
    data.visitPage(page.id)
    await data.takeBack(added)
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const put = IDBObjectStore.prototype.put
    const abort = vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(function (this: IDBObjectStore, value, key) {
      const request = put.call(this, value, key)
      if (this.name === 'records' && value.text === 'Часть 2') request.onsuccess = () => this.transaction.abort()
      return request
    })
    const init = { pageId: page.id, parentId: parent.id, text: 'Часть 2' }
    const failed = peer.addRecord(init)
    await peer.flush()
    expect(peer.writeFailed?.ids).toContain(failed.id)
    expect(peer.restoredImport).toBeUndefined()
    expect((await tab(dbName)).data.records[parent.id]).toBeUndefined()
    abort.mockRestore()
    const retry = peer.addRecord(init)
    await peer.flush()
    expect(peer.restoredImport).toMatchObject({ pages: 0, records: 1, sections: 0 })
    const again = (await tab(dbName)).data
    expect(again.pages[page.id]?.title).toBe('Фильмы')
    expect(again.subitemsOf(parent.id).map(r => r.id)).toEqual([retry.id])
  })

  it.each(['purge', 'wipe', 'replace'])('does not restore a stale chain after %s, even with a queued edit', async (action) => {
    const { data, dbName } = await tab()
    const page = newPage({ title: 'Кино' })
    const file = parseSnapshot(toJSON({ ...data.snapshot(), pages: [page], records: [] }))
    const added = await data.addSnapshot(file)
    const peer = (await tab(dbName)).data
    vi.spyOn(TabSync.prototype, 'post').mockImplementation(() => {})
    vi.spyOn(console, 'error').mockImplementation(() => {})
    await data.takeBack(added)
    if (action === 'purge') {
      await data.addSnapshot(file)
      data.purgePages([page.id])
    } else if (action === 'wipe') await data.wipe()
    else await data.importSnapshot(parseSnapshot(toJSON(data.snapshot())))
    await data.flush()
    peer.visitPage(page.id)
    const child = peer.addRecord({ pageId: page.id, text: 'Часть 2' })
    peer.updateRecord(child.id, { text: 'Новое название' })
    await peer.flush()
    const again = (await tab(dbName)).data
    expect(again.pages[page.id]).toBeUndefined()
    expect(again.records[child.id]).toBeUndefined()
    expect(peer.writeFailed?.ids).toContain(child.id)
    expect(peer.restoredImport).toBeUndefined()
  })

  it('merges with a peer edit before notification and cannot undo across full replacement', async () => {
    const { data, dbName } = await tab()
    const page = data.createPage({ title: 'Кино' })
    await data.flush()
    const peer = (await tab(dbName)).data
    vi.spyOn(TabSync.prototype, 'post').mockImplementation(() => {})
    peer.updatePage(page.id, { description: 'Позже' })
    await peer.flush()
    const file = parseSnapshot(toJSON({ ...data.snapshot(), pages: [page], records: [] }))
    file.pages[0]!.props.push({ id: 'release', type: 'number', name: 'Год' })
    const added = await data.addSnapshot(file)
    expect(data.pages[page.id]?.description).toBe('Позже')
    await peer.importSnapshot(parseSnapshot(toJSON(data.snapshot())))
    vi.spyOn(console, 'error').mockImplementation(() => {})
    await expect(data.takeBack(added)).rejects.toThrow()
    const again = (await tab(dbName)).data
    expect(again.pages[page.id]?.props[0]?.id).toBe('release')
  })

  it.each([false, true])('undo keeps peer edits and their remapped parents, dropping only unused siblings (notified: %s)', async (notify) => {
    const { data, dbName } = await tab()
    const section = newSection('Каталог', 0)
    const page = newPage({ title: 'Кино', sectionId: section.id, id: data.inbox.id })
    const record = (text: string) => newRecord({ pageId: page.id, text })
    const parent = record('Список')
    const child = { ...record('Фильм'), parentId: parent.id }
    const edited = record('Правка')
    const linked = record('Ссылка')
    const unused = record('Лишнее')
    const file = parseSnapshot(toJSON({ ...data.snapshot(), sections: [section], pages: [page], records: [parent, child, edited, linked, unused] }))
    if (!notify) vi.spyOn(TabSync.prototype, 'post').mockImplementation(() => {})
    const added = await data.addSnapshot(file)
    const pageId = added.pages[0]!
    expect(pageId).not.toBe(page.id)
    await data.flush()
    const peer = (await tab(dbName)).data
    data.hold(edited.id)
    const later = peer.addRecord({ pageId, parentId: child.id, text: 'Новый' })
    peer.updateRecord(edited.id, { text: 'Исправлено' })
    peer.addRecord({ pageId: peer.inbox.id, text: 'К просмотру', links: [linked.id] })
    await peer.flush()
    if (notify) {
      await vi.waitFor(() => expect(data.waiting[edited.id]?.text).toBe('Исправлено'))
      expect(data.records[later.id]?.text).toBe('Новый')
    } else expect(data.records[later.id]).toBeUndefined()
    expect(data.records[edited.id]?.text).toBe('Правка')
    const kept = await data.takeBack(added)
    await data.flush()
    const again = (await tab(dbName)).data
    expect(again.records[later.id]?.parentId).toBe(child.id)
    expect(again.records[child.id]?.parentId).toBe(parent.id)
    expect(again.records[parent.id]?.pageId).toBe(pageId)
    expect(again.pages[pageId]?.sectionId).toBe(section.id)
    expect(again.sections[section.id]).toBeDefined()
    expect(again.records[edited.id]?.text).toBe('Исправлено')
    expect(again.records[linked.id]).toBeDefined()
    expect(again.records[unused.id]).toBeUndefined()
    expect(again.side().gone.records[unused.id]).toBeGreaterThan(0)
    expect(again.side().gone.records[later.id]).toBeUndefined()
    expect(kept).toMatchObject({ pages: 1, records: 4, sections: 1 })
  })

  it.each(['parent', 'group'])('keeps only the imported schema needed by a delayed %s after undo', async (kind) => {
    const { data, dbName } = await tab()
    const page = data.createPage({ title: 'Кино', props: [
      { id: 'color', type: 'select', name: 'Цвет', options: [{ id: 'red', name: 'Красный' }] },
      { id: 'old', type: 'text', name: 'Описание' }
    ] })
    const file = parseSnapshot(toJSON({ ...data.snapshot(), pages: [page], records: [] }))
    const source = file.pages[0]!
    source.props[0]!.options!.push({ id: 'blue', name: 'Синий' }, { id: 'green', name: 'Зелёный' })
    source.props.push({ id: 'amount', type: 'number', name: 'Объём' }, { id: 'unused', type: 'text', name: 'Лишнее' })
    const parent = newRecord({ pageId: page.id, text: 'Дюна', values: { color: 'blue', amount: 0 } })
    if (kind === 'parent') file.records.push(parent)
    const added = await data.addSnapshot(file)
    const peer = (await tab(dbName)).data
    vi.spyOn(TabSync.prototype, 'post').mockImplementation(() => {})
    if (kind === 'parent') peer.hold(parent.id)
    await data.takeBack(added)
    expect(page.props[0]!.options!.map(o => o.id)).toEqual(['red'])
    data.updatePage(page.id, { seenAt: 123, openedAt: 456 })
    await data.flush()
    const child = peer.addRecord({ pageId: page.id, text: 'Часть 2',
      ...(kind === 'parent' ? { parentId: parent.id } : { values: { color: 'blue' } }) })
    await peer.flush()
    const again = (await tab(dbName)).data
    const saved = again.pages[page.id]!
    const record = again.records[kind === 'parent' ? parent.id : child.id]!
    expect(record.values.color).toBe('blue')
    expect(groupRecords([record], 'color', saved, Date.now())[0]!.label).toBe('Синий')
    expect(saved.props[0]!.options!.map(o => o.id)).toEqual(['red', 'blue'])
    expect(saved.props.map(p => p.id)).toEqual(kind === 'parent' ? ['color', 'old', 'amount'] : ['color', 'old'])
    expect(saved).toMatchObject({ seenAt: 123, openedAt: 456 })
    expect(peer.restoredImport).toMatchObject({ pages: 0, records: kind === 'parent' ? 1 : 0 })
    expect(retainedText(peer.restoredImport!).replaceAll('\u00a0', ' ')).toBe(kind === 'parent'
      ? 'Сохранено в «Дюна». Вернули запись, 1 поле и 1 вариант'
      : 'Сохранено в «Кино». Вернули вариант «Синий»')
  })

  it('adds only missing choices across delayed sends and stops after a manual edit', async () => {
    const { data, dbName } = await tab()
    const page = data.createPage({ title: 'Кино' })
    const file = parseSnapshot(toJSON({ ...data.snapshot(), pages: [page], records: [] }))
    file.pages[0]!.props.push({ id: 'color', type: 'select', name: 'Цвет', options: [
      { id: 'blue', name: 'Синий' }, { id: 'red', name: 'Красный' }, { id: 'green', name: 'Зелёный' }
    ] })
    const added = await data.addSnapshot(file)
    const peers = await Promise.all([tab(dbName), tab(dbName), tab(dbName)])
    vi.spyOn(TabSync.prototype, 'post').mockImplementation(() => {})
    await data.takeBack(added)
    const send = async (index: number, color: string) => {
      const sender = peers[index]!.data
      sender.addRecord({ pageId: page.id, text: color, values: { color } })
      await sender.flush()
      return (await tab(dbName)).data
    }
    const first = await send(0, 'blue')
    expect(first.pages[page.id]!.props[0]!.options!.map(o => o.id)).toEqual(['blue'])
    const next = await send(1, 'red')
    expect(next.pages[page.id]!.props[0]!.options!.map(o => o.id)).toEqual(['blue', 'red'])
    await next.removeOption(page.id, 'color', 'blue')
    next.updatePage(page.id, { title: 'Мои фильмы' })
    await next.flush()
    const edited = await send(2, 'blue')
    expect(edited.pages[page.id]!.props[0]!.options!.map(o => o.id)).toEqual(['red'])
    expect(edited.pages[page.id]!.title).toBe('Мои фильмы')
    expect(peers[2]!.data.restoredImport).toBeUndefined()
  })

  it('restores a required stock pair without the unused views', async () => {
    const { data, dbName } = await tab()
    const page = data.createPage({ title: 'Склад' })
    const stock = enableStock(page, { amount: 'left', norm: 'norm', buy: 'buy', stock: 'stock' })
    const added = await data.addSnapshot(parseSnapshot(toJSON({ ...data.snapshot(), pages: [stock], records: [] })))
    const peer = (await tab(dbName)).data
    vi.spyOn(TabSync.prototype, 'post').mockImplementation(() => {})
    await data.takeBack(added)
    peer.addRecord({ pageId: page.id, text: 'Чай', stockBuy: { left: false } })
    await peer.flush()
    const saved = (await tab(dbName)).data.pages[page.id]!
    expect(saved.props.map(p => p.id)).toEqual(['left', 'norm'])
    expect(saved.stocks).toEqual([{ amountProp: 'left', normProp: 'norm' }])
    expect(saved.views).toEqual(page.views)
  })

  it('keeps new options, properties and templates in use, and later word choices', async () => {
    const { data, dbName } = await tab()
    const a = data.createPage({ title: 'А', props: [{ id: 'color', type: 'select', name: 'Цвет', options: [] }] })
    const b = data.createPage({ title: 'Б' })
    const c = data.createPage({ title: 'В' })
    data.teach('дом', a.id)
    const file = parseSnapshot(toJSON({ ...data.snapshot(), pages: [a, b, c], records: [], learned: { дом: b.id, сад: a.id, зал: c.id } }))
    file.pages[0]!.props[0]!.options!.push({ id: 'blue', name: 'Синий' })
    for (const p of file.pages.slice(1)) p.props.push({ id: 'amount', type: 'number', name: 'Объём' })
    const added = await data.addSnapshot(file)
    data.addRecord({ pageId: a.id, text: 'Цвет', values: { color: 'blue' } })
    data.addRecord({ pageId: b.id, text: 'Размер', values: { amount: 0 } })
    data.updatePage(c.id, { templates: [{ id: 'tpl', name: 'Пример', values: { amount: 1 }, body: null, subs: [] }] })
    data.teach('сад', b.id)
    data.teach('лес', c.id)
    const kept = await data.takeBack(added)
    await data.flush()
    const again = (await tab(dbName)).data
    expect(again.pages[a.id]?.props[0]?.options?.[0]?.id).toBe('blue')
    expect(again.pages[b.id]?.props[0]?.id).toBe('amount')
    expect(again.pages[c.id]?.templates?.[0]?.values?.amount).toBe(1)
    expect(again.learned).toEqual({ дом: a.id, сад: b.id, лес: c.id })
    expect(kept).toMatchObject({ pages: 0, words: 1 })
    expect(retainedText(kept).replaceAll('\u00a0', ' ')).toBe('Оставили 1 слово и правки на 3 страницах')
  })

  it.each([
    { names: ['Полка'], expected: 'поле «Полка»' },
    { names: ['Полка', 'Тираж'], expected: 'поля «Полка» и «Тираж»' },
    { names: ['Место хранения издания'], expected: '1 поле' }
  ])('reports all imported fields ($names) when only one is used, excluding later additions', async ({ names, expected }) => {
    const { data } = await tab()
    const page = data.createPage({ title: 'Чтение' })
    const file = parseSnapshot(toJSON({ ...data.snapshot(), pages: [page], records: [] }))
    for (const [i, name] of names.entries()) file.pages[0]!.props.push({ id: `field-${i}`, type: 'text', name })
    const added = await data.addSnapshot(file)
    data.addRecord({ pageId: page.id, text: 'Сборник', values: { 'field-0': 'Эссе' } })
    data.addProp(page.id, { type: 'text', name: 'Автор' })
    const kept = await data.takeBack(added)
    expect(kept.pages).toBe(0)
    expect(retainedText(kept).replaceAll('\u00a0', ' ')).toBe(`На странице «Чтение» оставили ${expected}`)
  })

  it('reports the current name of a retained choice without counting removed fields', async () => {
    const { data } = await tab()
    const page = data.createPage({ title: 'Чтение', props: [{ id: 'color', type: 'select', name: 'Цвет', options: [] }] })
    const file = parseSnapshot(toJSON({ ...data.snapshot(), pages: [page], records: [] }))
    file.pages[0]!.props[0]!.options!.push({ id: 'blue', name: 'Синий' })
    file.pages[0]!.props.push({ id: 'size', type: 'number', name: 'Тираж' })
    const added = await data.addSnapshot(file)
    await data.removeProp(page.id, 'size')
    data.updateProp(page.id, 'color', { options: [{ id: 'blue', name: 'Лазурный' }, { id: 'red', name: 'Красный' }] })
    expect(retainedText(await data.takeBack(added))).toBe('На странице «Чтение» оставили вариант «Лазурный»')
  })

  it.each(['property', 'section', 'word'])('reports and undoes a %s without new pages or records', async (kind) => {
    const { data } = await tab()
    const before = state(data)
    const file = parseSnapshot(toJSON(data.snapshot()))
    if (kind === 'property') file.pages.find(p => p.title === 'Задачи')!.props.push({ id: 'project', type: 'text', name: 'Проект' })
    else if (kind === 'word') file.learned.план = file.pages.find(p => p.title === 'Задачи')!.id
    else file.sections.push({ id: 'section', name: 'Проекты', order: 0, collapsed: false })
    const added = await data.addSnapshot(file)
    expect(added.changed).toBe(true)
    expect([added.pages, added.records]).toEqual([[], []])
    expect(state(data)).not.toEqual(before)
    expect(retainedText(await data.takeBack(added))).toBe('')
    expect(state(data)).toEqual(before)
  })

  it('rejects independent conflicting stock data without changing the store', async () => {
    const { data, dbName } = await tab(undefined, { demo: true })
    data.setSettings({ apiKey: 'sk-test', copiedAt: 123, homeRows: 'compact' })
    await data.flush()
    const contents = (store: typeof data) => {
      const snapshot = store.snapshot()
      const sort = <T extends { id: string }>(items: T[]) => [...items].sort((a, b) => a.id.localeCompare(b.id))
      return JSON.parse(JSON.stringify({ ...snapshot, pages: sort(snapshot.pages), records: sort(snapshot.records),
        sections: sort(snapshot.sections), entries: sort(snapshot.entries), settings: store.settings }))
    }
    const before = contents(data)
    const file = fileFrom((d) => {
      const books = d.pages.find(p => p.title === 'Книги')!
      d.pages.push({ ...books, id: 'p-films', title: 'Фильмы', favorite: null })
      d.records.push(newRecord({ pageId: 'p-films', text: 'Дюна' }))
    })
    const products = file.pages.find(p => p.title === 'Покупки')!
    expect(products.id).not.toBe(data.livePages.find(p => p.title === 'Покупки')!.id)

    await expect(data.addSnapshot(file)).rejects.toThrow(StockImportConflict)
    expect(contents(data)).toEqual(before)
    await data.flush()
    setActivePinia(createPinia())
    const again = useDataStore()
    await again.init({ dbName })
    expect(contents(again)).toEqual(before)
  })

  it('«Заменить всё» keeps the key and how this browser keeps its data', async () => {
    const { data } = await tab(undefined, { demo: true })
    data.setSettings({ apiKey: 'sk-test', copiedAt: 123, persistAsked: true })
    const file = fileFrom(d => d.pages.splice(d.pages.findIndex(p => p.title === 'Книги'), 1))
    await data.importSnapshot(file)
    expect(data.settings).toMatchObject({ apiKey: 'sk-test', copiedAt: 123, persistAsked: true })
    expect(data.livePages.some(p => p.title === 'Книги')).toBe(false)
    expect('copiedAt' in data.snapshot().settings).toBe(false)
  })
})

describe('two tabs', () => {
  it('concurrent first visits share the winning dataset and both keep working storage', async () => {
    const dbName = `first-${++n}`
    const [{ data: a }, { data: b }] = await Promise.all([tab(dbName), tab(dbName)])
    expect([a.storageError, b.storageError, a.writeFailed, b.writeFailed]).toEqual([null, null, null, null])
    expect(a.inbox.id).toBe(b.inbox.id)
    const ids = [a, b].map(data => data.createPage({ title: 'Планы' }).id)
    await Promise.all([a.flush(), b.flush()])
    const { data } = await tab(dbName)
    expect(ids.every(id => data.pages[id])).toBe(true)
  })

  it.each(['wipe', 'import'])('rejects ordinary writes queued in a stale tab after %s', async (action) => {
    const { data, dbName } = await tab()
    const page = data.createPage({ title: 'Before' })
    const row = data.addRecord({ pageId: page.id, text: 'Keep on import' })
    data.setSettings({ apiKey: 'example' })
    await data.flush()
    const peer = (await tab(dbName)).data
    vi.spyOn(TabSync.prototype, 'post').mockImplementation(() => {})
    if (action === 'wipe') await data.wipe()
    else {
      const file = parseSnapshot(toJSON(data.snapshot()))
      file.pages.find(p => p.id === page.id)!.title = 'Imported'
      await data.importSnapshot(file)
    }
    peer.updatePage(page.id, { title: 'Stale' })
    peer.purgeRecords([row.id])
    peer.setSettings({ aiRoute: false })
    expect(await peer.markCopied(42)).toBe(false)
    await peer.flush()
    await vi.waitFor(() => expect(peer.pages[page.id]?.title).toBe(data.pages[page.id]?.title))
    const again = (await tab(dbName)).data
    for (const store of [peer, again]) {
      expect(store.settings).toEqual(data.settings)
      expect(store.records[row.id]).toEqual(data.records[row.id])
      expect(store.pages[page.id]).toEqual(data.pages[page.id])
      expect(store.side().gone.records[row.id]).toBeUndefined()
      expect(store.unsaved).toBe(false)
    }
    peer.updatePage(peer.inbox.id, { title: 'Current' })
    await peer.flush()
    expect((await tab(dbName)).data.inbox.title).toBe('Current')
  })

  it('checks the sent branches on disk before undo and keeps later edits and subitems', async () => {
    vi.spyOn(TabSync.prototype, 'post').mockImplementation(() => {})
    const { data, dbName } = await tab()
    const journal = useJournalStore()
    const drafts = ['Edited', 'Parent', 'Unchanged'].map(text => ({
      text, pageId: data.inbox.id, due: null, note: '', values: {}, by: 'page' as const
    }))
    const sent = journal.write('Three', drafts, { here: () => false })
    const edited = sent.ids[0]!
    const parent = sent.ids[1]!
    const clean = sent.ids[2]!
    await data.flush()
    const { data: peer } = await tab(dbName)
    peer.updateRecord(edited, { text: 'New' })
    const child = peer.addRecord({ text: 'Child', pageId: peer.inbox.id, parentId: parent })
    await peer.flush()
    expect(await journal.undo(sent)).toBe(false)
    const { data: after } = await tab(dbName)
    expect(after.records[edited]?.text).toBe('New')
    expect(after.records[parent]?.text).toBe('Parent')
    expect(after.records[child.id]?.parentId).toBe(parent)
    expect(after.records[clean]).toBeUndefined()
    expect(after.entries.find(e => e.id === sent.entryId)?.recordIds).toEqual([edited, parent])
  })

  it('rolls back a late split, its receipt and an undo together on refusal, then allows a retry', async () => {
    const { data, dbName } = await tab()
    const journal = useJournalStore()
    const draft = { pageId: data.inbox.id, due: null, note: '', values: {}, by: 'page' as const }
    const here = () => true
    const sent = journal.write('One and two', [{ ...draft, text: 'One and two' }], { here })
    await data.flush()
    const parts = ['One', 'Two'].map(text => ({ ...draft, text }))
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const put = IDBObjectStore.prototype.put
    const fail = vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(function (this: IDBObjectStore, value, key) {
      if (this.name === 'entries' || (this.name === 'records' && value.text === 'Two')) throw new DOMException('Full', 'QuotaExceededError')
      return put.call(this, value, key)
    })
    await expect(journal.refile(sent, parts, { here })).rejects.toThrow()
    await expect(journal.undo(sent)).rejects.toThrow()
    fail.mockRestore()
    for (const d of [data, (await tab(dbName)).data]) {
      expect(d.recordsOf(d.inbox.id).map(r => r.text)).toEqual(['One and two'])
      expect(d.entries.find(e => e.id === sent.entryId)).toMatchObject({ kind: 'routed', recordIds: sent.ids })
    }
    const applied = await journal.refile(sent, parts, { here })
    expect(applied?.ids[0]).toBe(sent.ids[0])
    expect(await journal.undo(applied!)).toBe(true)
    const { data: after } = await tab(dbName)
    expect(after.recordsOf(after.inbox.id)).toHaveLength(0)
    expect(after.entries.find(e => e.id === sent.entryId)?.kind).toBe('undone')
  })

  it('creates a new section only if its page can move into it', async () => {
    const { data, dbName } = await tab()
    const page = data.createPage({ title: 'Travel' })
    await data.flush()
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const put = IDBObjectStore.prototype.put
    let refuse = true
    vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(function (this: IDBObjectStore, value, key) {
      if (refuse && this.name === 'pages') throw new DOMException('Full', 'QuotaExceededError')
      return put.call(this, value, key)
    })
    const move = data.prepareSectionMove(page.id, { name: 'Work' })
    await expect(move()).rejects.toThrow()
    refuse = false
    for (const d of [data, (await tab(dbName)).data]) {
      expect(d.pages[page.id]?.sectionId).toBeNull()
      expect(d.sectionList.some(s => s.name === 'Work')).toBe(false)
    }
    const moved = (await move())!
    const id = moved.section!.id
    const { data: after } = await tab(dbName)
    expect(after.pages[page.id]?.sectionId).toBe(id)
    expect(after.sections[id]?.name).toBe('Work')
    refuse = true
    await expect(moved.undo()).rejects.toThrow()
    refuse = false
    expect(page.sectionId).toBe(id)
    expect((await tab(dbName)).data.pages[page.id]?.sectionId).toBe(id)
    expect(await moved.undo()).toBe(true)
    expect((await tab(dbName)).data.pages[page.id]?.sectionId).toBeNull()
  })

  it('moves and undoes against the latest page without overwriting peer edits or a later move', async () => {
    vi.spyOn(TabSync.prototype, 'post').mockImplementation(() => {})
    const { data, dbName } = await tab()
    const page = data.createPage({ title: 'Travel' })
    const section = data.createSection('Work')
    await data.flush()
    const { data: peer } = await tab(dbName)
    peer.updatePage(page.id, { title: 'Peer title' })
    await peer.flush()
    const moved = (await data.prepareSectionMove(page.id, section.id)())!
    expect(page.title).toBe('Peer title')
    const { data: other } = await tab(dbName)
    other.updatePage(page.id, { description: 'Peer notes' })
    await other.flush()
    expect(await moved.undo()).toBe(true)
    expect((await tab(dbName)).data.pages[page.id]).toMatchObject({ title: 'Peer title', description: 'Peer notes', sectionId: null })

    const again = (await data.prepareSectionMove(page.id, { name: 'Plans' })())!
    const { data: latest } = await tab(dbName)
    latest.updatePage(page.id, { sectionId: section.id })
    await latest.flush()
    expect(await again.undo()).toBe(false)
    expect((await tab(dbName)).data.pages[page.id]?.sectionId).toBe(section.id)
  })

  it('a change in one tab applies in the other at once, without being written back', async () => {
    const a = await tab(undefined, { demo: true })
    const b = await tab(a.dbName)
    const heard: unknown[] = []
    const ear = new BroadcastChannel(`${a.dbName}:changed`)
    ear.onmessage = e => heard.push(e.data)

    const milk = Object.values(a.data.records).find(r => r.text === 'Молоко')!
    expect(b.data.records[milk.id]!.done).toBe(false)
    const shown = b.data.records[milk.id]
    a.data.toggleDone(milk.id)
    await vi.waitFor(() => expect(b.data.records[milk.id]!.done).toBe(true))
    // The same object took the change, so a row holding it stays as it is
    expect(b.data.records[milk.id]).toBe(shown)

    a.data.setSettings({ homeRows: 'compact' })
    await vi.waitFor(() => expect(b.data.settings.homeRows).toBe('compact'))

    const fresh = a.data.addRecord({ pageId: milk.pageId, text: 'Кефир' })
    await vi.waitFor(() => expect(b.data.records[fresh.id]?.text).toBe('Кефир'))
    a.data.purgeRecords([fresh.id])
    await vi.waitFor(() => expect(b.data.records[fresh.id]).toBeUndefined())

    // Four changes, four messages, all from the first tab: the second applied them without writing them back
    await new Promise(r => setTimeout(r, 50))
    expect(heard).toHaveLength(4)
    ear.close()
  })

  it('the record open here waits for «Обновить» when its fields changed elsewhere', async () => {
    const a = await tab(undefined, { demo: true })
    const b = await tab(a.dbName)
    const eggs = Object.values(a.data.records).find(r => r.text === 'Яйца')!
    const sub = Object.values(a.data.records).find(r => r.parentId === eggs.id)!
    b.data.hold(eggs.id)

    a.data.updateRecord(eggs.id, { text: 'Яйца С0' })
    a.data.toggleDone(sub.id)
    await vi.waitFor(() => expect(b.data.waiting[eggs.id]?.text).toBe('Яйца С0'))
    expect(b.data.records[eggs.id]!.text).toBe('Яйца')
    // Its subitems are other records: they apply at once
    expect(b.data.records[sub.id]!.done).toBe(true)

    b.data.takeWaiting(eggs.id)
    expect(b.data.records[eggs.id]!.text).toBe('Яйца С0')
    expect(b.data.waiting[eggs.id]).toBeUndefined()

    // A change to what does not show (the order) goes in quietly; letting go takes in what waited
    a.data.updateRecord(eggs.id, { order: 99 })
    await vi.waitFor(() => expect(b.data.records[eggs.id]!.order).toBe(99))
    a.data.updateRecord(eggs.id, { note: 'другая' })
    await vi.waitFor(() => expect(b.data.waiting[eggs.id]).toBeDefined())
    b.data.release(eggs.id)
    expect(b.data.records[eggs.id]!.note).toBe('другая')
  })

  it('an import in one tab reloads the other', async () => {
    const a = await tab(undefined, { demo: true })
    const b = await tab(a.dbName)
    await a.data.importSnapshot(fileFrom(d => d.pages.splice(d.pages.findIndex(p => p.title === 'Книги'), 1)))
    await vi.waitFor(() => expect(b.data.livePages.some(p => p.title === 'Книги')).toBe(false))
  })

  it('counts a held change from a second tab until a newer local write wins', async () => {
    const a = await tab()
    const x = a.data.addRecord({ pageId: a.data.inbox.id, text: 'X' })
    await a.data.flush()
    const b = await tab(a.dbName)
    const since = b.data.clockNow()
    b.data.hold(x.id)
    a.data.updateRecord(x.id, { text: 'Other tab' })
    await vi.waitFor(() => expect(b.data.waiting[x.id]?.text).toBe('Other tab'))
    expect(b.data.pendingAfter(since).count).toBe(1)
    b.data.updateRecord(x.id, { text: 'New local edit' })
    expect(b.data.side().records.find(r => r.id === x.id)?.text).toBe('New local edit')
    b.data.release(x.id)
    expect(b.data.records[x.id]?.text).toBe('New local edit')
  })
})

describe('a refused write', () => {
  function localCopies() {
    const storage: Record<string, string> = {}
    vi.stubGlobal('localStorage', Object.assign(storage, {
      getItem: (key: string) => storage[key] ?? null,
      setItem: (key: string, value: string) => { storage[key] = value },
      removeItem: (key: string) => { delete storage[key] }
    }))
    return () => Object.keys(storage).filter(k => k.includes(':recovery:')).map(k => storage[k]!)
  }

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  function fullDisk() {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    return vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(() => {
      throw new DOMException('Full', 'QuotaExceededError')
    })
  }

  it('offers only refused objects after reopening, keeps their latest text through another abort and commits once', async () => {
    const copies = localCopies()
    const { data, dbName } = await tab()
    data.setSettings({ apiKey: 'fake-test-key' })
    const page = data.createPage({ title: 'Plans' })
    const row = data.addRecord({ text: 'Before', pageId: page.id })
    data.addRecord({ text: 'Unrelated', pageId: page.id })
    await data.flush()
    expect(copies()).toHaveLength(0)
    const disk = fullDisk()
    data.updateRecord(row.id, { text: 'After' })
    await data.flush()
    data.setBody({ kind: 'record', id: row.id }, noteDoc('Latest'))
    data.updatePage(page.id, { title: 'New plans' })
    const created = data.addRecord({ text: 'New', pageId: page.id }, 'inline')
    await data.flush()
    const child = data.addRecord({ text: 'Child', pageId: page.id, parentId: created.id }, 'inline')
    data.updateRecord(created.id, { text: 'Final' })
    // Neither last-edit time nor key enumeration order puts the parent first.
    const key = Object.keys(localStorage).find(k => k.endsWith('records:' + created.id))!
    const parentCopy = localStorage.getItem(key)!
    localStorage.removeItem(key)
    localStorage.setItem(key, parentCopy)
    expect(copies()).toHaveLength(4)
    expect(copies().join('')).not.toMatch(/fake-test-key|Unrelated|settings|parents|host/)
    const next = (await tab(dbName)).data
    next.hold(row.id)
    expect(next.records[row.id]!.text).toBe('Before')
    expect(next.records[created.id]).toBeUndefined()
    expect(next.recovery).toMatchObject({ more: 3, conflict: false, value: { text: 'After', body: noteDoc('Latest') } })
    expect(await next.restoreRecovery()).toBe(false)
    expect(next.records[row.id]!.text).toBe('Before')
    expect(copies()).toHaveLength(4)
    disk.mockRestore()
    await Promise.all([next.restoreRecovery(), next.restoreRecovery()])
    expect(next.records[row.id]!.body).toEqual(noteDoc('Latest'))
    expect(next.waiting[row.id]).toBeUndefined()
    expect(next.recovery?.more).toBe(2)
    await next.restoreRecovery()
    expect(next.recovery?.value.id).toBe(created.id)
    await next.restoreRecovery()
    expect(next.recovery?.value.id).toBe(child.id)
    await next.restoreRecovery()
    expect(copies()).toHaveLength(0)
    const saved = (await tab(dbName)).data
    expect(saved.recovery).toBeNull()
    expect(saved.records[row.id]).toMatchObject({ text: 'After', body: noteDoc('Latest') })
    expect(saved.pages[page.id]!.title).toBe('New plans')
    expect(saved.recordsOf(page.id).map(r => r.text).sort()).toEqual(['After', 'Final', 'Unrelated'])
    expect(saved.subitemsOf(created.id)).toEqual([expect.objectContaining({ id: child.id, text: 'Child' })])
  })

  it.each(['removed', 'pending'])('protects an inline value when its field is %s on reopening', async (field) => {
    const copies = localCopies()
    const { data, dbName } = await tab()
    const qty = { id: 'qty', name: 'Количество', type: 'text' } as const
    const page = data.createPage({ title: 'Plans', props: field === 'removed' ? [qty] : [] })
    await data.flush()
    const peer = (await tab(dbName)).data
    const disk = fullDisk()
    if (field === 'pending') data.updatePage(page.id, { props: [qty] })
    const row = data.addRecord({ text: 'Milk', pageId: page.id, values: { qty: '2 л' } }, 'inline')
    await data.flush()
    if (field === 'pending') data.updatePage(page.id, { title: 'Shopping' })
    await data.flush()
    disk.mockRestore()
    if (field === 'removed') expect(await peer.removeProp(page.id, qty.id)).toBeTruthy()
    const next = (await tab(dbName)).data
    if (field === 'pending') {
      expect(next.recovery?.value.id).toBe(page.id)
      await next.restoreRecovery()
    }
    await next.restoreRecovery()
    const saved = (await tab(dbName)).data
    if (field === 'removed') {
      expect(next.recovery).toMatchObject({ conflict: true, value: { values: { qty: '2 л' } } })
      expect(saved.records[row.id]).toBeUndefined()
      expect(copies()).toHaveLength(1)
    } else {
      expect(saved.pages[page.id]?.props).toContainEqual(qty)
      expect(saved.records[row.id]?.values.qty).toBe('2 л')
      expect(copies()).toHaveLength(0)
    }
  })

  it('restores a moved row with its unchanged hidden copy but refuses changed or unknown hidden fields', async () => {
    localCopies()
    const { data, dbName } = await tab()
    const a = data.createPage({ title: 'A', props: [{ id: 'a', type: 'number', name: 'Cost' }] })
    const b = data.createPage({ title: 'B', props: [{ id: 'b', type: 'number', name: 'Cost' }] })
    const rows = ['Valid', 'Changed', 'Unknown'].map(text => data.addRecord({ text, pageId: a.id, values: { a: 300 } }))
    await data.prepareMove(rows.map(row => row.id)).run({ page: b, create: false })
    const disk = fullDisk()
    const [valid, changed, unknown] = rows
    data.updateRecord(valid!.id, { text: 'Recovered', values: { a: 300, b: 400 } })
    data.updateRecord(changed!.id, { values: { a: 500, b: 300 } })
    data.updateRecord(unknown!.id, { values: { a: 300, b: 300, c: 500 } })
    await data.flush()
    disk.mockRestore()
    const next = (await tab(dbName)).data
    expect(next.recovery).toMatchObject({ conflict: false, value: { id: valid!.id } })
    await next.restoreRecovery()
    expect(next.recovery).toMatchObject({ conflict: true, more: 1 })
    const saved = (await tab(dbName)).data
    expect(saved.records[valid!.id]).toMatchObject({ text: 'Recovered', values: { a: 300, b: 400 } })
    for (const row of [changed!, unknown!]) expect(saved.records[row.id]!.values).toEqual({ a: 300, b: 300 })
  })

  it('offers an unrelated recovery before an earlier conflict without discarding either', async () => {
    const copies = localCopies()
    const { data, dbName } = await tab()
    const page = data.createPage({ title: 'Plans' })
    await data.flush()
    const peer = (await tab(dbName)).data
    const disk = fullDisk()
    data.updatePage(page.id, { title: 'First' })
    const row = data.addRecord({ text: 'Second', pageId: data.inbox.id }, 'inline')
    await data.flush()
    disk.mockRestore()
    peer.updatePage(page.id, { title: 'Saved' })
    await peer.flush()
    const next = (await tab(dbName)).data
    expect(next.recovery?.value.id).toBe(row.id)
    await next.restoreRecovery()
    expect(next.records[row.id]?.text).toBe('Second')
    expect(next.recovery).toMatchObject({ conflict: true, value: { title: 'First' } })
    expect(copies()).toHaveLength(1)
  })

  it('retires the proposal when its original tab retries successfully', async () => {
    localCopies()
    const { data, dbName } = await tab()
    const row = data.addRecord({ text: 'Before', pageId: data.inbox.id })
    await data.flush()
    const disk = fullDisk()
    data.updateRecord(row.id, { text: 'After' })
    await data.flush()
    const next = (await tab(dbName)).data
    expect(next.recovery?.value.id).toBe(row.id)
    disk.mockRestore()
    await data.retryEdits()
    await vi.waitFor(() => expect(next.records[row.id]?.text).toBe('After'))
    expect(next.recovery).toBeNull()
  })

  it('separates tabs and checks the committed version again despite a delayed notification', async () => {
    const copies = localCopies()
    const { data, dbName } = await tab()
    const row = data.addRecord({ text: 'Before', pageId: data.inbox.id })
    await data.flush()
    const peer = (await tab(dbName)).data
    vi.spyOn(TabSync.prototype, 'post').mockImplementation(() => {})
    const disk = fullDisk()
    data.updateRecord(row.id, { text: 'First' })
    await data.flush()
    peer.updateRecord(row.id, { text: 'Second' })
    await peer.flush()
    expect(copies()).toHaveLength(2)
    const next = (await tab(dbName)).data
    expect(next.recovery?.conflict).toBe(false)
    disk.mockRestore()
    await peer.retryEdits()
    expect(copies()).toHaveLength(1)
    await next.restoreRecovery()
    expect(next.recovery).toMatchObject({ conflict: true })
    const reopened = (await tab(dbName)).data
    expect(reopened.records[row.id]!.text).toBe('Second')
    expect(reopened.recovery).toMatchObject({ conflict: true, value: { text: 'First' } })
    reopened.discardRecovery(reopened.recovery!)
    expect(copies()).toHaveLength(0)
  })

  it('never restores over a newer unsaved edit or across a wipe before its notification arrives', async () => {
    const copies = localCopies()
    const { data, dbName } = await tab()
    const page = data.createPage({ title: 'Before' })
    await data.flush()
    vi.spyOn(TabSync.prototype, 'post').mockImplementation(() => {})
    const disk = fullDisk()
    data.updatePage(page.id, { title: 'First' })
    await data.flush()
    const next = (await tab(dbName)).data
    const stale = (await tab(dbName)).data
    next.updatePage(page.id, { title: 'Second' })
    await next.flush()
    disk.mockRestore()
    await next.restoreRecovery()
    expect(next.pages[page.id]?.title).toBe('Second')
    expect(copies()).toHaveLength(2)
    await next.wipe()
    expect(copies()).toHaveLength(0)
    await stale.restoreRecovery()
    expect(stale.recovery).toBeNull()
    expect((await tab(dbName)).data.pages[page.id]).toBeUndefined()
  })

  it('keeps the first 64 recovery copies and flags the next edit until a retry saves it', async () => {
    const copies = localCopies()
    const { data, dbName } = await tab()
    const page = data.createPage({ title: 'Tasks', hasDone: true })
    const rows = Array.from({ length: 65 }, (_, i) => data.addRecord({ pageId: page.id, text: String(i) }))
    await data.flush()
    const peer = (await tab(dbName)).data
    const disk = fullDisk()
    peer.updatePage(page.id, { title: 'Other tab' })
    await peer.flush()
    const other = copies()[0]
    data.bulkToggleDone(rows.slice(0, 64), true)
    await data.flush()
    expect(data.noBackup).toBe(false)
    const saved = copies()
    expect(saved).toHaveLength(65)
    data.bulkToggleDone(rows.slice(64), true)
    await data.flush()
    expect(data.noBackup).toBe(true)
    expect(copies()).toEqual(saved)
    expect(await data.canReload()).toBe(false)
    disk.mockRestore()
    await data.retryEdits()
    expect(data.noBackup).toBe(false)
    expect(await data.canReload()).toBe(true)
    expect(copies()).toEqual([other])
    const again = (await tab(dbName)).data
    expect(again.recordsOf(page.id).filter(r => r.done)).toHaveLength(65)
  })

  it('warns when both stores refuse an edit, without losing the live retry', async () => {
    const copies = localCopies()
    const { data, dbName } = await tab()
    const disk = fullDisk()
    vi.spyOn(localStorage, 'setItem').mockImplementation(() => {
      throw new DOMException('Full', 'QuotaExceededError')
    })
    const row = data.addRecord({ pageId: data.inbox.id, text: 'Still here' }, 'inline')
    await data.flush()
    expect(data.noBackup).toBe(true)
    expect(copies()).toHaveLength(0)
    disk.mockRestore()
    await data.retryEdits()
    expect(data.noBackup).toBe(false)
    expect((await tab(dbName)).data.records[row.id]?.text).toBe('Still here')
  })

  it('keeps late edits recoverable across a new send, a failed retry and a blocked import', async () => {
    const { data, dbName } = await tab()
    const page = data.createPage({ title: 'Weekly', views: [listView('Initial')] })
    const rec = data.addRecord({ text: 'Before', pageId: page.id })
    await data.flush()
    const disk = fullDisk()
    data.updateRecord(rec.id, { text: 'After' })
    data.setBody({ kind: 'record', id: rec.id }, noteDoc('New note'))
    data.updateView(page.id, page.views[0]!.id, { name: 'Changed' })
    await data.flush()
    expect(data.unsaved).toBe(true)
    expect(data.unsavedEdit).toEqual({ kind: 'records', title: 'After', more: 1 })
    expect((await tab(dbName)).data.records[rec.id]!.text).toBe('Before')
    await data.retryEdits()
    expect(data.unsaved).toBe(true)
    disk.mockRestore()
    data.clearWriteFailed()
    const other = data.addRecord({ text: 'Unrelated', pageId: page.id })
    await data.flush()
    expect(data.unsavedEdit).toEqual({ kind: 'records', title: 'After', more: 1 })
    await expect(data.addSnapshot(fileFrom())).rejects.toThrow()
    expect(data.unsaved).toBe(true)
    expect(data.snapshot().records.find(r => r.id === rec.id)?.body).toEqual(noteDoc('New note'))
    await data.retryEdits()
    expect(data.unsaved).toBe(false)
    expect(data.unsavedEdit).toBeNull()
    const next = (await tab(dbName)).data
    expect(next.records[rec.id]).toMatchObject({ text: 'After', body: noteDoc('New note'), updatedAt: rec.updatedAt })
    expect(next.records[other.id]?.text).toBe('Unrelated')
    expect(next.pages[page.id]!.views[0]!.name).toBe('Changed')
  })

  it('names the next retryable edit before a conflict and tracks later changes to either title', async () => {
    const { data, dbName } = await tab()
    const page = data.createPage({ title: 'Plans' })
    const rec = data.addRecord({ text: 'Before', pageId: page.id })
    await data.flush()
    const peer = (await tab(dbName)).data
    const disk = fullDisk()
    data.updateRecord(rec.id, { text: 'Here' })
    data.updatePage(page.id, { title: '', body: noteDoc('Private note') })
    await data.flush()
    expect(data.unsavedEdit).toEqual({ kind: 'records', title: 'Here', more: 1 })
    disk.mockRestore()
    peer.updateRecord(rec.id, { text: 'There' })
    await vi.waitFor(() => expect(data.unsavedEdit).toEqual({ kind: 'pages', title: 'Без названия', more: 1 }))
    expect(data.editConflict).toBe(false)
    const full = fullDisk()
    data.updatePage(page.id, { title: 'Trip' })
    await data.flush()
    expect(data.unsavedEdit).toEqual({ kind: 'pages', title: 'Trip', more: 1 })
    full.mockRestore()
    await data.retryEdits()
    data.updateRecord(rec.id, { text: 'Here again' })
    expect(data.editConflict).toBe(true)
    expect(data.unsavedEdit).toEqual({ kind: 'records', title: 'Here again', more: 0 })
    expect(await data.canReload()).toBe(false)
    const next = (await tab(dbName)).data
    expect(next.pages[page.id]?.title).toBe('Trip')
    expect(next.records[rec.id]?.text).toBe('There')
  })

  it('retires only the edit saved again or superseded by deletion or replacement', async () => {
    const { data, dbName } = await tab()
    const page = data.createPage({ title: 'Before' })
    const rec = data.addRecord({ text: 'First', pageId: page.id })
    await data.flush()
    const disk = fullDisk()
    data.visitPage(page.id)
    await data.flush()
    expect(data.unsaved).toBe(false)
    data.updateRecord(rec.id, { text: 'Refused' })
    data.updatePage(page.id, { title: 'Refused' })
    await data.flush()
    disk.mockRestore()
    data.updatePage(page.id, { title: 'Saved' })
    await data.flush()
    expect(data.unsaved).toBe(true)
    data.purgeRecords([rec.id])
    await data.flush()
    expect(data.unsaved).toBe(false)
    await data.retryEdits()
    const next = (await tab(dbName)).data
    expect(next.records[rec.id]).toBeUndefined()
    expect(next.pages[page.id]!.title).toBe('Saved')
    const again = fullDisk()
    data.updatePage(page.id, { title: 'Failed' })
    await data.flush()
    expect(data.unsavedEdit).toEqual({ kind: 'pages', title: 'Failed', more: 0 })
    again.mockRestore()
    await data.wipe()
    await data.retryEdits()
    expect(data.unsaved).toBe(false)
    expect((await tab(dbName)).data.pages[page.id]).toBeUndefined()
  })

  it('protects both copies when a peer writes before the retry and its notification is delayed', async () => {
    const { data, dbName } = await tab()
    const rec = data.addRecord({ text: 'Before', pageId: data.inbox.id })
    await data.flush()
    const peer = (await tab(dbName)).data
    vi.spyOn(TabSync.prototype, 'post').mockImplementation(() => {})
    const disk = fullDisk()
    data.updateRecord(rec.id, { text: 'Here' })
    await data.flush()
    disk.mockRestore()
    peer.updateRecord(rec.id, { text: 'There' })
    await peer.flush()
    await data.retryEdits()
    expect(data.editConflict).toBe(true)
    expect(data.snapshot().records.find(r => r.id === rec.id)?.text).toBe('Here')
    expect((await tab(dbName)).data.records[rec.id]!.text).toBe('There')
  })

  it.each([false, true])('guards later changes to refused edits (peer notified: %s)', async (notified) => {
    const { data, dbName } = await tab()
    const page = data.createPage({ title: 'Before' })
    const rec = data.addRecord({ text: 'Before', pageId: page.id })
    await data.flush()
    const peer = (await tab(dbName)).data
    data.hold(rec.id)
    if (!notified) vi.spyOn(TabSync.prototype, 'post').mockImplementation(() => {})
    const disk = fullDisk()
    data.updateRecord(rec.id, { text: 'Here' })
    data.updatePage(page.id, { title: 'Here' })
    await data.flush()
    disk.mockRestore()
    peer.updateRecord(rec.id, { text: 'There' })
    peer.updatePage(page.id, { title: 'There' })
    await peer.flush()
    if (notified) await vi.waitFor(() => expect(data.editConflict).toBe(true))
    data.toggleFavorite({ kind: 'record', id: rec.id })
    data.updatePage(page.id, { title: 'Still here' })
    await data.flush()
    await data.retryEdits()
    const next = (await tab(dbName)).data
    expect(next.records[rec.id]).toMatchObject({ text: 'There', favorite: null })
    expect(next.pages[page.id]!.title).toBe('There')
    expect(data.editConflict).toBe(true)
    expect(await data.canReload()).toBe(false)
    const copy = parseSnapshot(toJSON(data.snapshot()))
    expect(copy.records.find(r => r.id === rec.id)).toMatchObject({ text: 'Here', favorite: expect.any(Number) })
    expect(copy.pages.find(p => p.id === page.id)?.title).toBe('Still here')
    expect(data.waiting[rec.id]?.text).toBe('There')
  })

  it('saves corrections made before and during a successful write after a refusal', async () => {
    const { data, dbName } = await tab()
    const rec = data.addRecord({ text: 'Before', pageId: data.inbox.id })
    await data.flush()
    const disk = fullDisk()
    data.updateRecord(rec.id, { text: 'Here' })
    await data.flush()
    disk.mockRestore()
    const put = IDBObjectStore.prototype.put
    vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementationOnce(function (this: IDBObjectStore, value, key) {
      const request = put.call(this, value, key)
      request.onsuccess = () => data.updateRecord(rec.id, { text: 'Final' })
      return request
    })
    data.updateRecord(rec.id, { text: 'Correction' })
    data.toggleFavorite({ kind: 'record', id: rec.id })
    expect(await data.canReload()).toBe(true)
    const next = (await tab(dbName)).data
    expect(next.records[rec.id]).toMatchObject({ text: 'Final', favorite: expect.any(Number), updatedAt: rec.updatedAt })
  })

  it('drains edits queued after a reload request and respects an abort after put succeeds', async () => {
    const { data, dbName } = await tab()
    const rec = data.addRecord({ pageId: data.inbox.id, text: 'Before' })
    await data.flush()
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const put = IDBObjectStore.prototype.put
    const disk = vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(function (this: IDBObjectStore, value, key) {
      const request = put.call(this, value, key)
      request.onsuccess = () => this.transaction.abort()
      return request
    })
    const ready = data.canReload()
    data.updateRecord(rec.id, { text: 'First edit' })
    expect(await ready).toBe(false)
    const retry = data.retryEdits()
    data.updateRecord(rec.id, { text: 'Second edit' })
    await retry
    expect(await data.canReload()).toBe(false)
    disk.mockRestore()
    await data.retryEdits()
    expect(await data.canReload()).toBe(true)
    expect((await tab(dbName)).data.records[rec.id]!.text).toBe('Second edit')
  })

  it.each(['unchanged', 'edited', 'purged'])('keeps a failed held edit until the person accepts the latest peer version (%s)', async (later) => {
    const { data, dbName } = await tab()
    const rec = data.addRecord({ text: 'Before', pageId: data.inbox.id })
    await data.flush()
    const peer = (await tab(dbName)).data
    data.hold(rec.id)
    const disk = fullDisk()
    data.updateRecord(rec.id, { text: 'Here' })
    await data.flush()
    disk.mockRestore()
    peer.updateRecord(rec.id, { text: 'There' })
    await vi.waitFor(() => expect(data.editConflict).toBe(true))
    data.release(rec.id)
    if (later !== 'unchanged') {
      if (later === 'edited') peer.updateRecord(rec.id, { text: 'Latest' })
      else peer.purgeRecords([rec.id])
      // Wait for delivery while the card is closed. The unchanged case reopens immediately.
      const marker = peer.addRecord({ text: 'Marker', pageId: peer.inbox.id })
      await vi.waitFor(() => expect(data.records[marker.id]).toBeDefined())
    }
    expect(data.records[rec.id]!.text).toBe('Here')
    data.hold(rec.id)
    data.takeWaiting(rec.id)
    if (later === 'purged') expect(data.records[rec.id]).toBeUndefined()
    else expect(data.records[rec.id]!.text).toBe(later === 'edited' ? 'Latest' : 'There')
    expect(await data.canReload()).toBe(true)
  })

  it('a synchronous put error rolls back the clears in a whole-database write', async () => {
    const { data, dbName } = await tab()
    const id = data.inbox.id
    vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementationOnce(() => {
      throw new DOMException('Refused', 'QuotaExceededError')
    })
    await expect(data.wipe()).rejects.toThrow('Refused')
    expect(data.inbox.id).toBe(id)
    expect((await tab(dbName)).data.inbox.id).toBe(id)
  })

  it('is reported with what it was about, and memory keeps the change', async () => {
    const { data } = await tab(undefined, { demo: true })
    vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(() => {
      throw new DOMException('The quota has been exceeded.', 'QuotaExceededError')
    })
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const rec = data.addRecord({ pageId: data.inbox.id, text: 'купить батарейки' })
    await data.flush()
    expect(data.writeFailed).toMatchObject({ reason: 'quota' })
    expect(data.writeFailed!.kinds).toContain('records')
    expect(data.writeFailed!.ids).toContain(rec.id)
    expect(data.storageError).toBeNull()
    expect(data.records[rec.id]?.text).toBe('купить батарейки')
    data.clearWriteFailed()
    expect(data.writeFailed).toBeNull()
    expect(data.unsaved).toBe(false)
  })

  it('storage that cannot open leaves the app working in memory', async () => {
    vi.spyOn(indexedDB, 'open').mockImplementation(() => {
      throw new DOMException('A mutation operation was attempted on a database that did not allow mutations.', 'InvalidStateError')
    })
    const { data } = await tab(undefined, { demo: true })
    expect(data.storageError).toBeTruthy()
    expect(data.livePages.some(p => p.title === 'Покупки')).toBe(true)
    const rec = data.addRecord({ pageId: data.inbox.id, text: 'хлеб' })
    expect(data.writeFailed).toBeNull()
    await expect(data.wipe()).rejects.toThrow()
    await expect(data.importSnapshot(fileFrom())).rejects.toThrow()
    await expect(data.addSnapshot(fileFrom())).rejects.toThrow()
    expect(data.records[rec.id]?.text).toBe('хлеб')
  })
})
