import { afterEach, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { TabSync } from '~/db/sync'
import { parseSnapshot, toJSON } from '~/domain/export'
import { newPage, newRecord, newSection } from '~/domain/factory'
import { neededSchema } from '~/domain/importUndo'
import { quantityProp } from '~/domain/props'
import { useDataStore } from '~/stores/data'

async function tab(dbName: string) {
  setActivePinia(createPinia())
  const data = useDataStore()
  await data.init({ dbName })
  return data
}

function refuse() {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  return vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(() => {
    throw new DOMException('Full', 'QuotaExceededError')
  })
}

afterEach(() => {
  vi.restoreAllMocks()
})

it('keeps new inline rows and their edits across failed retries and a newer successful addition', async () => {
  const data = await tab('inline')
  const pageId = data.inbox.id
  const parentId = data.addRecord({ pageId, text: 'Packing' }).id
  await data.flush()
  const disk = refuse()
  const first = data.addRecord({ pageId, parentId, text: 'Tickets' }, 'inline')
  const second = data.addRecord({ pageId, text: 'Towels', values: { count: 2 }, due: { date: '2026-09-10' } }, 'inline')
  expect(await data.canReload()).toBe(false)
  const child = data.addRecord({ pageId, parentId: second.id, text: 'Beach towel' }, 'inline')
  data.updateRecord(first.id, { text: 'Train tickets' })
  await data.flush()
  await data.retryEdits()
  expect(data.unsaved).toBe(true)
  expect(data.editConflict).toBe(false)
  disk.mockRestore()
  data.clearWriteFailed()
  const third = data.addRecord({ pageId, parentId, text: 'Cash' }, 'inline')
  await data.flush()
  expect(data.unsaved).toBe(true)
  await Promise.all([data.retryEdits(), data.retryEdits()])
  expect(await data.canReload()).toBe(true)
  const next = await tab('inline')
  expect(next.subitemsOf(parentId)).toEqual([first, third])
  expect(next.records[second.id]).toEqual(second)
  expect(next.subitemsOf(second.id)).toEqual([child])
})

it('does not replace another tab’s row with the same id when retrying a refused addition', async () => {
  const data = await tab('inline-conflict')
  const peer = await tab('inline-conflict')
  vi.spyOn(TabSync.prototype, 'post').mockImplementation(() => {})
  const disk = refuse()
  const row = data.addRecord({ pageId: data.inbox.id, text: 'Here' }, 'inline')
  expect(await data.canReload()).toBe(false)
  disk.mockRestore()
  peer.addRecord({ id: row.id, pageId: row.pageId, text: 'There' })
  await peer.flush()
  data.updateRecord(row.id, { text: 'Here again' })
  await data.flush()
  await data.retryEdits()
  expect(data.editConflict).toBe(true)
  expect(data.records[row.id]!.text).toBe('Here again')
  expect((await tab('inline-conflict')).records[row.id]!.text).toBe('There')
})

it.each([
  ['move', 'inline'], ['trash', 'inline'], ['trash page', 'inline'], ['move', 'create']
] as const)('keeps a new subitem local when its destination changed (%s before %s)', async (action, mode) => {
  const name = `stale-${action}-${mode}`
  const data = await tab(name)
  const pageId = data.createPage({ title: 'Trip' }).id
  const parentId = data.addRecord({ pageId, text: 'Bag' }).id
  await data.flush()
  const peer = await tab(name)
  data.hold(parentId)
  if (action === 'move') peer.updateRecord(parentId, { pageId: peer.inbox.id })
  else if (action === 'trash') peer.removeRecords([parentId])
  else peer.removePage(pageId)
  await peer.flush()
  if (action !== 'trash page') await vi.waitFor(() => expect(data.waiting[parentId]).toBeDefined())
  vi.spyOn(console, 'error').mockImplementation(() => {})
  const child = data.addRecord({ pageId, parentId, text: 'Book' }, mode)
  await data.flush()
  data.updateRecord(child.id, { text: 'Two books' })
  await data.flush()
  await data.retryEdits()
  const next = await tab(name)
  expect(next.records[child.id]).toBeUndefined()
  expect(next.records[parentId]).toEqual(peer.records[parentId])
  expect(next.pages[pageId]?.deletedAt).toBe(peer.pages[pageId]?.deletedAt)
  expect(data.editConflict).toBe(true)
  expect(await data.canReload()).toBe(false)
  const copy = parseSnapshot(toJSON(data.snapshot()))
  expect(copy.records.find(r => r.id === child.id)?.text).toBe('Two books')
})

it('blocks an immediate reload on a refused child before any other write', async () => {
  const data = await tab('inline-single')
  const pageId = data.inbox.id
  const parentId = data.addRecord({ pageId, text: 'Trip' }).id
  await data.flush()
  const disk = refuse()
  const row = data.addRecord({ pageId, parentId, text: 'Ticket' }, 'inline')
  expect(await data.canReload()).toBe(false)
  disk.mockRestore()
  const saving = data.retryEdits()
  data.updateRecord(row.id, { text: 'Pass' })
  await saving
  await data.flush()
  await data.retryEdits()
  expect(await data.canReload()).toBe(true)
  expect((await tab('inline-single')).records[row.id]?.text).toBe('Pass')
})

it.each(['undo', 'wipe'])('rechecks the destination after a peer %s before retrying', async (action) => {
  const name = 'inline-' + action
  const data = await tab(name)
  const page = newPage({ title: 'Packing' })
  const parent = newRecord({ pageId: page.id, text: 'Bag' })
  const added = await data.addSnapshot(parseSnapshot(toJSON({ ...data.snapshot(), pages: [page], records: [parent] })))
  const peer = await tab(name)
  vi.spyOn(TabSync.prototype, 'post').mockImplementation(() => {})
  const disk = refuse()
  const row = peer.addRecord({ pageId: page.id, parentId: parent.id, text: 'Book' }, 'inline')
  expect(await peer.canReload()).toBe(false)
  disk.mockRestore()
  if (action === 'undo') await data.takeBack(added)
  else await data.wipe()
  peer.updateRecord(row.id, { text: 'Books' })
  await peer.retryEdits()
  const next = await tab(name)
  if (action === 'undo') {
    expect(next.subitemsOf(parent.id)).toEqual([row])
    expect(peer.restoredImport).toMatchObject({ pages: 1, records: 1 })
    expect(peer.unsaved).toBe(false)
  } else {
    expect(next.records[row.id]).toBeUndefined()
    expect(next.pages[page.id]).toBeUndefined()
    expect(peer.editConflict).toBe(true)
  }
})

it.each(['undo', 'purge', 'move'])('retries after TabSync removes the original path (%s)', async (action) => {
  const name = 'inline-notified-' + action
  const data = await tab(name)
  const section = newSection('Travel', 0)
  const page = newPage({ title: 'Packing', sectionId: section.id })
  const parent = newRecord({ pageId: page.id, text: 'Bag' })
  const unused = newRecord({ pageId: page.id, text: 'Spare bag' })
  const added = await data.addSnapshot(parseSnapshot(toJSON({
    ...data.snapshot(), sections: [section], pages: [page], records: [parent, unused]
  })))
  const peer = await tab(name)
  peer.hold(parent.id)
  const disk = refuse()
  const row = peer.addRecord({ pageId: page.id, parentId: parent.id, text: 'Book' }, 'inline')
  expect(await peer.canReload()).toBe(false)
  disk.mockRestore()
  if (action === 'purge') data.purgePages([page.id])
  else await data.takeBack(added)
  await vi.waitFor(() => {
    expect(peer.pages[page.id]).toBeUndefined()
    expect(peer.waiting[parent.id]).toBeNull()
    if (action !== 'purge') expect(peer.sections[section.id]).toBeUndefined()
  })
  peer.release(parent.id)
  expect(peer.records[parent.id]).toBeUndefined()
  if (action === 'move') peer.updateRecord(row.id, { pageId: peer.inbox.id, parentId: null })
  if (action === 'undo') {
    const stillFull = refuse()
    await peer.retryEdits()
    expect(peer.editConflict).toBe(false)
    expect(peer.pages[page.id]).toBeUndefined()
    stillFull.mockRestore()
  }
  await peer.retryEdits()
  const next = await tab(name)
  expect(next.records[unused.id]).toBeUndefined()
  if (action === 'undo') {
    expect(next.subitemsOf(parent.id)).toEqual([row])
    expect(peer.restoredImport).toMatchObject({ pages: 1, records: 1, sections: 1 })
    expect(peer.unsaved).toBe(false)
  } else {
    expect(next.pages[page.id]).toBeUndefined()
    expect(next.records[parent.id]).toBeUndefined()
    if (action === 'purge') {
      expect(next.records[row.id]).toBeUndefined()
      expect(peer.editConflict).toBe(true)
      expect(peer.snapshot().records).toContainEqual(row)
    } else {
      expect(next.records[row.id]).toMatchObject({ pageId: peer.inbox.id, parentId: null })
      expect(peer.unsaved).toBe(false)
    }
  }
})

it.each([false, true])('uses the original field after TabSync delivers schema undo (page later edited: %s)', async (edited) => {
  const name = 'inline-schema-' + edited
  const data = await tab(name)
  const page = data.createPage({ title: 'Packing' })
  const file = parseSnapshot(toJSON({ ...data.snapshot(), pages: [page], records: [] }))
  file.pages[0]!.props.push({ id: 'size', type: 'number', name: 'Объём' }, { id: 'other', type: 'text', name: 'Other' })
  file.pages[0]!.quantityPropId = 'size'
  const added = await data.addSnapshot(file)
  const peer = await tab(name)
  expect(peer.pages[page.id]!.quantityPropId).toBe('size')
  const disk = refuse()
  const row = peer.addRecord({ pageId: page.id, text: 'Bag', values: { size: 0 } }, 'inline')
  expect(await peer.canReload()).toBe(false)
  disk.mockRestore()
  await data.takeBack(added)
  await vi.waitFor(() => expect(peer.pages[page.id]!.props).toEqual([]))
  expect(peer.pages[page.id]!.quantityPropId).toBeNull()
  if (edited) {
    data.updatePage(page.id, { title: 'Renamed' })
    await data.flush()
  }
  await peer.retryEdits()
  const next = await tab(name)
  expect(next.pages[page.id]!.props.map(p => p.id)).toEqual(edited ? [] : ['size'])
  expect(next.pages[page.id]!.quantityPropId).toBe(edited ? null : 'size')
  if (edited) {
    expect(next.pages[page.id]!.title).toBe('Renamed')
    expect(peer.editConflict).toBe(true)
    expect(next.records[row.id]).toBeUndefined()
  } else {
    expect(next.records[row.id]!.values).toEqual({ size: 0 })
    expect(peer.unsaved).toBe(false)
  }
})

it('restores a quantity role only with its field and keeps a local counter', () => {
  const before = newPage()
  const imported = newPage({ id: before.id, quantityPropId: 'size', props: [
    { id: 'size', type: 'number', name: 'Объём' }, { id: 'other', type: 'text', name: 'Other' }
  ] })
  const row = newRecord({ pageId: before.id, text: 'Packing', values: { other: 'Bag' } })
  expect(neededSchema(before, imported, [row])!.quantityPropId).toBeNull()
  expect(neededSchema({ ...before, props: [imported.props[0]!] }, imported, [row])!.quantityPropId).toBeNull()
  const local = newPage({ id: before.id, quantityPropId: undefined, props: [{ id: 'local', type: 'text', name: 'Количество' }] })
  for (const name of ['Объём', 'Количество']) {
    const source = { ...imported, props: [{ ...imported.props[0]!, name }] }
    const restored = neededSchema(local, source, [{ ...row, values: { size: 0 } }])!
    expect(quantityProp(restored)?.id).toBe('local')
  }
})
