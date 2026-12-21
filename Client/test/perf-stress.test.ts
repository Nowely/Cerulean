import { afterEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { effectScope, watch } from 'vue'
import { useDataStore } from '~/stores/data'
import { useToday } from '~/composables/useNow'
import { newPage, newRecord } from '~/domain/factory'
import { docText, mentionOptions, previewText } from '~/domain/body'
import { search } from '~/domain/search'
import { computeViewSummary, filterRecords, listGroups, sortRecords } from '~/domain/views'
import { cardLine } from '~/domain/summary'
import { toMarkdown } from '~/domain/export'
import { copyDue } from '~/domain/keep'
import type { BodyDoc, Page, PropDef, Rec, Section, ViewDef } from '~/domain/types'

let seq = 0
async function fresh() {
  setActivePinia(createPinia())
  const data = useDataStore()
  const dbName = `perf-stress-${++seq}`
  await data.init({ dbName })
  return { data, dbName }
}

async function reload(dbName: string) {
  setActivePinia(createPinia())
  const data = useDataStore()
  await data.init({ dbName })
  return data
}

function buildLargeDataset(now: number) {
  const sections: Section[] = Array.from({ length: 5 }, (_, i) => ({
    id: `sec-${i}`,
    name: `Секция ${i + 1}`,
    order: i,
    collapsed: false,
    updatedAt: now - 10_000 + i
  }))

  const statusProp: PropDef = {
    id: 'p-status',
    name: 'Статус',
    type: 'select',
    options: [
      { id: 'o-todo', name: 'К выполнению' },
      { id: 'o-doing', name: 'В работе' },
      { id: 'o-done', name: 'Готово' }
    ]
  }
  const costProp: PropDef = { id: 'p-cost', name: 'Сумма', type: 'number', unit: '₽' }

  const pages: Page[] = [
    newPage({ id: 'inbox', kind: 'inbox', title: 'Входящие', order: 0, createdAt: now - 50_000, updatedAt: now - 50_000 }),
    newPage({ id: 'today', kind: 'today', title: 'Сегодня', order: 1, createdAt: now - 50_000, updatedAt: now - 50_000 })
  ]

  for (let i = 0; i < 40; i++) {
    pages.push(newPage({
      id: `page-${i}`,
      title: `Проект ${i + 1}`,
      sectionId: i < 30 ? `sec-${i % 5}` : null,
      order: i + 2,
      props: [statusProp, costProp],
      hasSubitems: i === 1 ? false : undefined,
      createdAt: now - 40_000 + i * 10,
      openedAt: now - (40 - i) * 1000,
      updatedAt: now - 40_000 + i * 10
    }))
  }

  const records: Rec[] = []
  const optionIds = ['o-todo', 'o-doing', 'o-done'] as const
  const dates = ['2026-10-18', '2026-10-19', '2026-10-20', '2026-10-23', '2026-11-15']
  let rOrder = 0
  // 1,800 root records across 40 pages (45 per page) + 200 subitems on pages 0..9 = 2,000 records total
  for (let p = 0; p < 40; p++) {
    const pageId = `page-${p}`
    for (let k = 0; k < 45; k++) {
      const id = `rec-${p}-${k}`
      const hasDue = k % 3 === 0
      const rec = newRecord({
        id,
        pageId,
        text: k === 0 ? `Альфа задача ${p}` : `Задача ${p}-${k} по проекту`,
        done: k > 0 && k % 7 === 0,
        order: rOrder++,
        addedAt: now - 30_000 + rOrder,
        updatedAt: now - 30_000 + rOrder,
        due: hasDue ? { date: dates[(p + k) % dates.length]!, ...(k % 6 === 0 ? { time: `${String(9 + (k % 9)).padStart(2, '0')}:30` } : {}) } : null,
        values: {
          'p-status': optionIds[(p + k) % optionIds.length]!,
          'p-cost': (k + 1) * 100
        },
        note: k % 10 === 0 ? `Подробная заметка для записи ${p}-${k}\nВторая строка заметки` : ''
      })
      records.push(rec)
    }
  }
  for (let p = 0; p < 10; p++) {
    const parentId = `rec-${p}-0`
    for (let s = 0; s < 20; s++) {
      records.push(newRecord({
        id: `sub-${p}-${s}`,
        pageId: `page-${p}`,
        parentId,
        text: `Подпункт ${p}-${s}`,
        done: s % 4 === 0,
        order: s,
        addedAt: now - 5_000 + p * 20 + s,
        updatedAt: now - 5_000 + p * 20 + s
      }))
    }
  }
  return { sections, pages, records, statusProp, costProp }
}

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('performance & large-dataset guarantees', () => {
  it('useToday stays stable across 30s ticks on the same day and flips at midnight', async () => {
    vi.useFakeTimers()
    const listeners = new Map<string, Set<EventListener>>()
    vi.stubGlobal('window', {})
    vi.stubGlobal('document', {
      visibilityState: 'visible',
      addEventListener: (ev: string, fn: EventListener) => {
        const set = listeners.get(ev) ?? new Set()
        set.add(fn)
        listeners.set(ev, set)
      },
      removeEventListener: (ev: string, fn: EventListener) => {
        listeners.get(ev)?.delete(fn)
      }
    })
    vi.setSystemTime(new Date(2026, 9, 19, 23, 58, 0))

    const scope = effectScope()
    let changes = 0
    let latest = 0
    scope.run(() => {
      const today = useToday()
      latest = today.value
      watch(today, (v) => {
        changes++
        latest = v
      }, { flush: 'sync' })
    })

    const oct19 = new Date(2026, 9, 19).getTime()
    const oct20 = new Date(2026, 9, 20).getTime()
    expect(latest).toBe(oct19)

    // Three 30-second ticks inside Oct 19 must not invalidate useToday subscribers
    vi.advanceTimersByTime(90_000)
    expect(changes).toBe(0)
    expect(latest).toBe(oct19)

    // Crossing midnight triggers exactly one invalidation
    vi.advanceTimersByTime(60_000)
    expect(changes).toBe(1)
    expect(latest).toBe(oct20)

    // Further 30-second ticks on Oct 20 stay silent
    vi.advanceTimersByTime(90_000)
    expect(changes).toBe(1)

    scope.stop()
  })

  it('preserves shallow bucket references for untouched pages, subitems, and sections at 2,000 records', async () => {
    const now = new Date(2026, 9, 19, 12, 0).getTime()
    const { sections, pages, records } = buildLargeDataset(now)
    const { data } = await fresh()
    await data.importSnapshot({
      app: 'cerulean',
      version: 1,
      exportedAt: now,
      pages,
      records,
      sections,
      entries: [],
      settings: { model: 'fast', rulesFirst: true, aiRoute: true, aiSplit: true, aiDepartment: true, aiIcon: true, homeRows: 'summary', dismissed: [], folded: [] },
      learned: {}
    })

    expect(data.liveRecords).toHaveLength(2000)
    expect(data.hasSubitems('page-0')).toBe(true)
    expect(data.hasSubitems('page-1')).toBe(true)
    expect(data.hasSubitems('page-20')).toBe(false)
    // Explicit page.hasSubitems === false overrides actual subitems presence, matching domain/props.ts
    expect(data.pageHasSubitems(data.pages['page-1']!)).toBe(false)
    expect(data.pageHasSubitems(data.pages['page-0']!)).toBe(true)
    expect(data.pageHasSubitems(data.pages['page-20']!)).toBe(false)

    const page0Before = data.recordsOf('page-0')
    const page20Before = data.recordsOf('page-20')
    const subParent0Before = data.subitemsOf('rec-0-0')
    const subParent2Before = data.subitemsOf('rec-2-0')
    const sec0Before = data.homePages('sec-0')
    const sec1Before = data.homePages('sec-1')

    // In-place record edit mutates the proxy without even rebuilding unaffected buckets
    data.updateRecord('rec-0-1', { text: 'Обновлённая задача' })
    expect(data.recordsOf('page-20')).toBe(page20Before)
    expect(data.subitemsOf('rec-0-0')).toBe(subParent0Before)
    expect(data.subitemsOf('rec-2-0')).toBe(subParent2Before)

    // Structural add on page-0 rebuilds page-0's bucket while untouched pages/subitems preserve exact array refs
    data.addRecord({ pageId: 'page-0', text: 'Новая задача на первой странице' })
    expect(data.recordsOf('page-0')).not.toBe(page0Before)
    expect(data.recordsOf('page-20')).toBe(page20Before)
    expect(data.subitemsOf('rec-0-0')).toBe(subParent0Before)
    expect(data.subitemsOf('rec-2-0')).toBe(subParent2Before)

    // Adding a page in sec-0 rebuilds sec-0's homePages bucket while sec-1 preserves its exact array ref
    data.createPage({ title: 'Новый проект в секции 0', sectionId: 'sec-0' })
    expect(data.homePages('sec-0')).not.toBe(sec0Before)
    expect(data.homePages('sec-1')).toBe(sec1Before)

    // Removing the only subitems of a page updates O(1) hasSubitems immediately
    const added = data.addRecord({ pageId: 'page-20', text: 'Подпункт 20', parentId: 'rec-20-0' })
    expect(data.hasSubitems('page-20')).toBe(true)
    data.removeRecords([added.id])
    expect(data.hasSubitems('page-20')).toBe(false)
    data.restoreRecords([added.id])
    expect(data.hasSubitems('page-20')).toBe(true)
    await data.flush()
  })

  it('keeps pendingAfter O(1) when clean and tracks edits, settings, sections, and drops accurately', async () => {
    const now = new Date(2026, 9, 19, 12, 0).getTime()
    const { sections, pages, records } = buildLargeDataset(now)
    const { data } = await fresh()
    await data.importSnapshot({
      app: 'cerulean',
      version: 1,
      exportedAt: now,
      pages,
      records,
      sections,
      entries: [],
      settings: { model: 'fast', rulesFirst: true, aiRoute: true, aiSplit: true, aiDepartment: true, aiIcon: true, homeRows: 'summary', dismissed: [], folded: [] },
      learned: {}
    })

    const since = data.clockNow()
    const clean1 = data.pendingAfter(since)
    const clean2 = data.pendingAfter(since)
    expect(clean1).toEqual({ count: 0, first: null })
    expect(clean2).toBe(clean1)

    // Record edit invalidates fast path and reports exact pending count
    data.updateRecord('rec-0-1', { text: 'Правка для синка' })
    const afterRec = data.pendingAfter(since)
    expect(afterRec.count).toBe(1)
    expect(afterRec.first).toBeGreaterThan(since)

    const since2 = data.clockNow()
    expect(data.pendingAfter(since2)).toEqual({ count: 0, first: null })

    // Settings edit also advances lastStamp
    data.setSettings({ homeRows: 'compact' })
    const afterSettings = data.pendingAfter(since2)
    expect(afterSettings.count).toBe(1)
    expect(afterSettings.first).toBeGreaterThan(since2)

    const since3 = data.clockNow()
    expect(data.pendingAfter(since3)).toEqual({ count: 0, first: null })

    // Section creation also advances lastStamp
    data.createSection('Новая секция')
    const afterSection = data.pendingAfter(since3)
    expect(afterSection.count).toBe(1)
    expect(afterSection.first).toBeGreaterThan(since3)
    await data.flush()
  })

  it('persists batched placeHomePage and placeRecord reorders and undo cleanly across reload', async () => {
    const { data, dbName } = await fresh()
    const secA = data.createSection('Работа')
    const secB = data.createSection('Личное')
    const p1 = data.createPage({ title: 'Первая', sectionId: secA.id })
    const p2 = data.createPage({ title: 'Вторая', sectionId: secA.id })
    const p3 = data.createPage({ title: 'Третья', sectionId: secB.id })

    const moved = data.placeHomePage(p1.id, secB.id, p3.id)
    expect(moved).not.toBeNull()
    await data.flush()

    const reloaded = await reload(dbName)
    expect(reloaded.homePages(secB.id).map(p => p.id)).toEqual([p1.id, p3.id])
    expect(reloaded.homePages(secA.id).map(p => p.id)).toEqual([p2.id])

    // Undo restores original sections and order
    moved!.undo()
    await data.flush()
    const afterUndo = await reload(dbName)
    expect(afterUndo.homePages(secA.id).map(p => p.id)).toEqual([p1.id, p2.id])
    expect(afterUndo.homePages(secB.id).map(p => p.id)).toEqual([p3.id])

    // Batched placeRecord reorder + undo
    afterUndo.addRecord({ pageId: p1.id, text: 'Раз' })
    afterUndo.addRecord({ pageId: p1.id, text: 'Два' })
    afterUndo.addRecord({ pageId: p1.id, text: 'Три' })
    const groups = listGroups(afterUndo.pages[p1.id]!, afterUndo.recordsOf(p1.id), afterUndo.pages[p1.id]!.views[0]!, Date.now())
    const initial = groups[0]!.records.map(r => r.id)
    expect(initial).toHaveLength(3)
    const placed = afterUndo.placeRecord(p1.id, afterUndo.pages[p1.id]!.views[0]!.id, groups, initial[2]!, groups[0]!.key, 0)
    expect(placed).not.toBeNull()
    await afterUndo.flush()
    const reloadedRecs = await reload(dbName)
    expect([...reloadedRecs.recordsOf(p1.id)].sort((a, b) => a.order - b.order).map(r => r.id)).toEqual([initial[2], initial[0], initial[1]])

    expect(placed!.undo()).toBe('restored')
    await afterUndo.flush()
    const afterRecUndo = await reload(dbName)
    const restoredView = afterRecUndo.pages[p1.id]!.views[0]!
    expect(listGroups(afterRecUndo.pages[p1.id]!, afterRecUndo.recordsOf(p1.id), restoredView, Date.now())[0]!.records.map(r => r.id)).toEqual(initial)
  })

  it('previewText short-circuits legacy notes and bounds large BodyDoc previews with mention resolution', () => {
    const hugeNote = `   Первая строка   \n\n  Вторая строка  \n${'x'.repeat(50_000)}`
    const legacy = previewText({ note: hugeNote }, undefined, 40)
    expect(legacy).toBe('Первая строка Вторая строка xxxxxxxxxxxx')
    expect(legacy.length).toBe(40)

    const hugeDoc: BodyDoc = {
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          content: [
            { type: 'text', text: 'Связано с ' },
            { type: 'mention', attrs: { id: 'p-1', label: 'Старое имя' } }
          ]
        },
        {
          type: 'codeBlock',
          content: [{ type: 'text', text: 'const a = 1\n  const b = 2' }]
        },
        ...Array.from({ length: 500 }, (_, i) => ({
          type: 'paragraph',
          content: [{ type: 'text', text: `Параграф номер ${i} с длинным текстом` }]
        }))
      ]
    }
    const nameOf = (id: string, label?: string) => id === 'p-1' ? 'Живое имя' : (label ?? '')
    const preview = previewText({ body: hugeDoc }, nameOf, 80)
    expect(preview.startsWith('Связано с Живое имя const a = 1 const b = 2')).toBe(true)
    expect(preview.length).toBeLessThanOrEqual(80)
    // Short docs match docText single-line output identically
    const shortDoc: BodyDoc = {
      type: 'doc',
      content: [
        { type: 'paragraph', content: [{ type: 'text', text: 'Первая' }] },
        { type: 'paragraph', content: [{ type: 'text', text: 'Вторая' }] }
      ]
    }
    expect(previewText({ body: shortDoc }, nameOf, 200)).toBe(docText(shortDoc, nameOf).replace(/\n/g, ' '))
  })

  it('keeps search, views, summary, export, mentions, and copyDue fast and accurate at 2,000 records', () => {
    const now = new Date(2026, 9, 19, 12, 0).getTime()
    const { sections, pages, records, statusProp, costProp } = buildLargeDataset(now)
    const samplePage = pages.find(p => p.id === 'page-0')!
    const page0Recs = records.filter(r => r.pageId === 'page-0' && !r.parentId)

    const t0 = performance.now()
    const hits = search('альфа', pages, records, { titlesOnly: false, sectionId: null, now })
    expect(hits.length).toBe(40)
    expect(hits[0]!.kind).toBe('record')

    const noteHits = search('Подробная заметка для записи 15-0', pages, records, { titlesOnly: false, sectionId: null, now })
    expect(noteHits).toHaveLength(1)
    expect(noteHits[0]!.snippet).toBeDefined()

    const dueView: ViewDef = {
      id: 'v-due',
      name: 'Сроки',
      layout: 'list',
      shown: ['due', statusProp.id, costProp.id],
      filter: [{ field: 'done', op: 'is', value: false }],
      dues: ['today', 'week'],
      selectFilters: { [statusProp.id]: ['o-todo', 'o-doing'] },
      sort: 'name',
      groupBy: statusProp.id,
      summary: { propId: costProp.id, op: 'sum' }
    }
    const filtered = filterRecords(records, dueView, undefined, now, samplePage)
    expect(filtered.length).toBeGreaterThan(0)
    expect(filtered.every(r => !r.done && r.due && (r.values[statusProp.id] === 'o-todo' || r.values[statusProp.id] === 'o-doing'))).toBe(true)

    const sorted = sortRecords(filtered, 'name')
    expect(sorted).toHaveLength(filtered.length)
    const groups = listGroups(samplePage, records, dueView, now)
    expect(groups.length).toBeGreaterThan(0)
    const sum = computeViewSummary(samplePage, filtered, dueView.summary)
    expect(sum).not.toBeNull()
    expect(sum!.filled).toBe(filtered.length)

    const card = cardLine(samplePage, page0Recs, now, [])
    expect(card.open).toBeGreaterThan(0)
    expect(card.line.length).toBeGreaterThan(0)

    const md = toMarkdown(pages, records, sections, now)
    expect(md).toContain('### Проект 1')
    expect(md).toContain('Подпункт 0-0')

    const mentions = mentionOptions({
      query: 'Альфа',
      context: '',
      records: records.map(r => ({ id: r.id, kind: 'record', name: r.text, done: r.done, pageId: r.pageId })),
      pages: pages.map(p => ({ id: p.id, kind: 'page', name: p.title, openedAt: p.openedAt })),
      linked: [],
      limit: 5
    })
    expect(mentions).toHaveLength(5)
    expect(mentions.every(m => m.kind === 'record' && !m.done && m.name.startsWith('Альфа'))).toBe(true)

    expect(copyDue({ copiedAt: 0, copyHiddenAt: 0, startedAt: now - 50_000 }, records, now, false, false)).toBe(true)
    expect(copyDue({ copiedAt: 0, copyHiddenAt: 0, startedAt: now + 10_000 }, records, now, false, false)).toBe(false)
    expect(copyDue({ copiedAt: 0, copyHiddenAt: 0, startedAt: now - 31 * 86400000 }, [records[0]!], now, false, false)).toBe(true)

    const elapsedMs = performance.now() - t0
    // Generous ceiling so even slow CI runners stay flake-free while catching O(N^2) regressions
    expect(elapsedMs).toBeLessThan(2000)
  })
})
