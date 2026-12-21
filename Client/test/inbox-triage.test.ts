import { createPinia, setActivePinia } from 'pinia'
import { effectScope } from 'vue'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useInboxTriage } from '~/composables/useInboxTriage'
import * as model from '~/domain/model'
import { useDataStore } from '~/stores/data'

function setup(total = 3) {
  setActivePinia(createPinia())
  const data = useDataStore()
  data.setSettings({ apiKey: 'test-only' })
  const inbox = data.createPage({ kind: 'inbox' }).id
  const a = data.createPage({ title: 'A' }).id
  const b = data.createPage({ title: 'B' }).id
  const records = Array.from({ length: total }, (_, order) => data.addRecord({
    pageId: inbox, order, text: String(order), guesses: order % 2 ? [] : [a]
  }))
  const response = Promise.withResolvers<Awaited<ReturnType<typeof model.askBatchTriage>>>()
  const ask = vi.spyOn(model, 'askBatchTriage').mockReturnValue(response.promise)
  const scope = effectScope()
  const open = () => scope.run(() => useInboxTriage([...records].reverse()))!
  const suggestB = async () => {
    response.resolve(records.map(r => ({ id: r.id, pageId: b })))
    await response.promise
  }
  return { data, inbox, a, b, records, open, ask, response, suggestB, scope }
}

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('Inbox triage', () => {
  it('fills only gaps, then lets a common assignment and individual overrides win over a late answer', async () => {
    const { a, b, inbox, records, open, suggestB } = setup(4)
    const s = open()
    const rows = s.rows.value
    s.toggle(rows[1]!)
    expect(await s.apply()).toBe(false)
    expect(records.every(r => r.pageId === inbox)).toBe(true)
    s.assign(s.missing.value, b)
    expect(s.selected.value.map(r => r.pageId)).toEqual([a, b, a])
    s.assign(s.selected.value, a)
    s.assign([rows[1]!], b)
    s.toggle(rows[2]!)
    await suggestB()
    expect(rows.map(r => [r.pageId, r.checked])).toEqual([[a, true], [b, true], [a, false], [b, true]])
    s.assign([rows[3]!], null)
    expect(s.selected.value.map(r => r.rec.id)).toEqual([records[0]!.id, records[1]!.id])
  })

  it('confirms the current complete selection without waiting for the model', async () => {
    const { ask, a, inbox, records, open, suggestB } = setup()
    const s = open()
    expect(s.loading.value).toBe(true)
    expect(await s.apply()).toBe('moved')
    expect(ask.mock.calls[0]![3]?.aborted).toBe(true)
    await suggestB()
    expect(records.map(r => r.pageId)).toEqual([a, inbox, a])
    expect(s.selected.value.map(r => r.pageId)).toEqual([a, a])
  })

  it('clears across batches, retaining later suggestions without checking them or asking again', async () => {
    const { ask, a, open, suggestB } = setup(27)
    const s = open()
    s.toggleAll()
    expect(ask.mock.calls[0]![3]?.aborted).toBe(true)
    s.showMore()
    await suggestB()
    expect(ask).toHaveBeenCalledOnce()
    expect(ask.mock.calls[0]![1]).toHaveLength(25)
    expect(s.selected.value).toHaveLength(0)
    expect(s.rows.value[0]?.pageId).toBe(a)
    expect(s.rows.value[26]?.pageId).toBe(a)
    s.toggleAll()
    expect(s.selected.value).toHaveLength(27)
    expect(s.missing.value).toHaveLength(13)
  })

  it.each(['offline', 'no key', 'disabled'])('skips the model when %s', (reason) => {
    const { data, open, ask } = setup()
    if (reason === 'offline') vi.stubGlobal('navigator', { onLine: false })
    if (reason === 'no key') data.setSettings({ apiKey: '' })
    if (reason === 'disabled') data.setSettings({ aiRoute: false })
    expect(open().selected.value).toHaveLength(2)
    expect(ask).not.toHaveBeenCalled()
  })

  it('keeps history on failure', async () => {
    const { a, open, response } = setup()
    const s = open()
    response.reject(new Error('offline'))
    await expect(response.promise).rejects.toThrow('offline')
    expect(s.failed.value).toBe(true)
    expect(s.selected.value.map(r => r.pageId)).toEqual([a, a])
  })

  it.each(['empty', 'unknown'])('keeps history and reports a failure for %s assignments', async (kind) => {
    const { a, open, response } = setup()
    const s = open()
    response.resolve(kind === 'empty' ? [] : [{ id: 'outside-batch', pageId: a }])
    await response.promise
    expect(s.failed.value).toBe(true)
    expect(s.selected.value.map(r => r.pageId)).toEqual([a, a])
  })

  it('distinguishes an omitted record from an explicit null in a partial reply', async () => {
    const { a, records, open, response } = setup()
    const s = open()
    response.resolve([{ id: records[0]!.id, pageId: null }])
    await response.promise
    expect(s.failed.value).toBe(false)
    expect(s.rows.value.map(r => [r.pageId, r.checked])).toEqual([[null, false], [null, false], [a, true]])
  })

  it('treats a removed destination as a gap instead of moving the rest', async () => {
    const { data, a, b, inbox, records, open } = setup()
    data.setSettings({ aiRoute: false })
    const s = open()
    s.assign([s.rows.value[0]!], b)
    data.removePage(a)
    expect(s.missing.value.map(r => r.rec.id)).toEqual([records[2]!.id])
    expect(await s.apply()).toBe(false)
    expect(records.every(r => r.pageId === inbox)).toBe(true)
  })

  it('returns stale when a selected record changed before confirmation', async () => {
    const { data, inbox, records, open } = setup()
    data.setSettings({ aiRoute: false })
    const s = open()
    data.updateRecord(records[0]!.id, { text: 'Edited elsewhere' })
    expect(await s.apply()).toBe('stale')
    expect(s.applying.value).toBe(false)
    expect(records.every(r => r.pageId === inbox)).toBe(true)
  })

  it('cancels the outstanding request on exit', async () => {
    const { a, ask, open, scope, suggestB } = setup()
    const s = open()
    scope.stop()
    expect(ask.mock.calls[0]![3]?.aborted).toBe(true)
    await suggestB()
    expect(s.selected.value.map(r => r.pageId)).toEqual([a, a])
  })
})
