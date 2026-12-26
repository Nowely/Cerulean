// Navigation (v22 items 18, 21, 36): the page picker shows every page once, deleting a section comes back on
// «Отменить», and «Записать «…»» from an empty search writes the words down even when they read as a search
import { describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { useDataStore } from '~/stores/data'
import { useJournalStore } from '~/stores/journal'
import { usePlaces } from '~/composables/usePlaces'
import { startPage } from '~/composables/useOpened'
import { readLine } from '~/domain/auto'
import { pickerGroups } from '~/domain/picker'

vi.mock('#imports', () => ({ useRoute: () => ({ path: '/', query: {} }) }))

let n = 0
async function fresh() {
  setActivePinia(createPinia())
  const data = useDataStore()
  await data.init({ demo: true, dbName: `nav-${++n}` })
  return { data, journal: useJournalStore() }
}

const idOf = (data: ReturnType<typeof useDataStore>, title: string) => data.livePages.find(p => p.title === title)!.id
const titles = (groups: ReturnType<typeof pickerGroups>) => groups.flatMap(g => g.pages.map(p => p.title))

describe('the page picker (v22, U8, B31)', () => {
  it('lists every page once: «Открыто недавно», sections, «Системные»', async () => {
    const { data } = await fresh()
    const ideas = idOf(data, 'Идеи')
    data.updatePage(ideas, { openedAt: Math.max(Date.now(), ...data.livePages.map(p => p.openedAt)) + 1 })
    const groups = pickerGroups({ pages: data.livePages, sections: data.sectionList })
    const all = titles(groups)
    expect(all.length).toBe(new Set(all).size)
    expect(groups[0]!.label).toBe('Открыто недавно')
    expect(groups[0]!.pages[0]!.title).toBe('Идеи')
    expect(groups.at(-1)!.label).toBe('Системные')
    // Every page a record can go to is there; Сегодня has no records of its own, На неделе only collects (v24)
    const choosable = data.livePages.filter(p => (p.kind === 'page' || p.kind === 'inbox') && p.title !== 'На неделе').map(p => p.title)
    expect([...all].sort()).toEqual([...choosable].sort())
  })

  it('shows the page the records are on once, in its section, never among the recent', async () => {
    const { data } = await fresh()
    const shop = idOf(data, 'Покупки')
    data.updatePage(shop, { openedAt: Date.now() })
    const groups = pickerGroups({ pages: data.livePages, sections: data.sectionList, current: shop })
    expect(titles(groups).filter(t => t === 'Покупки')).toHaveLength(1)
    const home = data.sections[data.pages[shop]!.sectionId!]!.name
    expect(groups.find(g => g.pages.some(p => p.id === shop))!.label).toBe(home)
  })

  it('finds by any part of the title', async () => {
    const { data } = await fresh()
    const found = pickerGroups({ pages: data.livePages, sections: data.sectionList, query: 'ПОК' })
    expect(found).toEqual([expect.objectContaining({ label: 'Найдено' })])
    expect(titles(found)).toEqual(['Покупки'])
  })

  it('puts pages without a section under «Мои страницы», newest first', async () => {
    const { data } = await fresh()
    // Not opened lately, or «Открыто недавно» would take them first
    const a = data.createPage({ title: 'Подарки' })
    const b = data.createPage({ title: 'Ремонт' })
    data.updatePage(a.id, { openedAt: 0, createdAt: Date.now() - 1000 })
    data.updatePage(b.id, { openedAt: 0 })
    const mine = pickerGroups({ pages: data.livePages, sections: data.sectionList }).find(g => g.label === 'Мои страницы')!
    expect(mine.pages.map(p => p.id)).toEqual([b.id, a.id])
  })

  it('usePlaces follows manual dragged homeOrder in sections and unsectioned pages', async () => {
    const { data } = await fresh()
    const places = usePlaces()
    const home = data.sectionList.find(s => s.name === 'Дом')!
    const inHome = data.homePages(home.id)
    expect(inHome.length).toBeGreaterThanOrEqual(2)
    const [first, second] = inHome as [typeof inHome[number], typeof inHome[number]]
    data.placeHomePage(second.id, home.id, first.id)
    const afterHome = places.value.filter(p => p.sectionId === home.id).map(p => p.id)
    expect(afterHome.indexOf(second.id)).toBeLessThan(afterHome.indexOf(first.id))

    const a = data.createPage({ title: 'Первая без секции' })
    const b = data.createPage({ title: 'Вторая без секции' })
    data.placeHomePage(a.id, null, b.id)
    const unsectioned = places.value.filter(p => !p.sectionId && p.kind === 'page' && p.favorite === null).map(p => p.id)
    expect(unsectioned.indexOf(a.id)).toBeLessThan(unsectioned.indexOf(b.id))
  })

  it('startPage skips template and deleted pages stored as last-page', async () => {
    const { data } = await fresh()
    const storage = new Map<string, string>()
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => storage.get(k) ?? null,
      setItem: (k: string, v: string) => storage.set(k, v)
    })
    try {
      const tpl = data.createPage({ title: 'Шаблон недели', kind: 'template' })
      storage.set('cerulean:last-page', tpl.id)
      expect(startPage()).toBe(data.inbox.id)

      const regular = data.createPage({ title: 'Живая страница' })
      storage.set('cerulean:last-page', regular.id)
      expect(startPage()).toBe(regular.id)

      data.removePage(regular.id)
      expect(startPage()).toBe(data.inbox.id)
    } finally {
      vi.unstubAllGlobals()
    }
  })
})

describe('deleting a section (v22, G12)', () => {
  it('moves its pages to «Мои страницы», and «Отменить» brings it back in its place with its pages', async () => {
    const { data } = await fresh()
    const before = data.sectionList.map(s => s.name)
    const home = data.sectionList.find(s => s.name === 'Дом')!
    const pages = data.livePages.filter(p => p.sectionId === home.id).map(p => p.id)
    const { pages: moved, undo } = data.removeSection(home.id)
    expect(moved).toEqual(pages)
    expect(data.sections[home.id]).toBeUndefined()
    expect(pages.every(id => data.pages[id]!.sectionId === null)).toBe(true)
    undo()
    expect(data.sectionList.map(s => s.name)).toEqual(before)
    expect(pages.every(id => data.pages[id]!.sectionId === home.id)).toBe(true)
    expect(data.livePages.filter(p => p.sectionId === home.id).map(p => p.id)).toEqual(pages)
  })

  it('leaves a page where it is when it was moved somewhere else before «Отменить»', async () => {
    const { data } = await fresh()
    const home = data.sectionList.find(s => s.name === 'Дом')!
    const own = data.sectionList.find(s => s.name === 'Личное')!
    const shop = idOf(data, 'Покупки')
    const { undo } = data.removeSection(home.id)
    data.updatePage(shop, { sectionId: own.id })
    undo()
    expect(data.pages[shop]!.sectionId).toBe(own.id)
    expect(data.pages[idOf(data, 'Дела по дому')]!.sectionId).toBe(home.id)
  })

  it('says there is nothing to move for an empty section', async () => {
    const { data } = await fresh()
    const empty = data.createSection('Работа')
    expect(data.removeSection(empty.id).pages).toEqual([])
  })
})

describe('«Записать «…»» from an empty search (v22, N19)', () => {
  it('writes search-like words down directly as records', async () => {
    const { data, journal } = await fresh()
    const drafts = readLine('где гараж', '', { pages: journal.targets(), inboxId: data.inbox.id, now: Date.now() }).drafts
    const filed = journal.write('где гараж', drafts, { here: () => false })
    expect(filed.ids.map(id => data.records[id]!.text)).toEqual(['Где гараж'])
  })

  it('files a plain word into Входящие when no model sorts it', async () => {
    const { data, journal } = await fresh()
    const drafts = readLine('гараж', '', { pages: journal.targets(), inboxId: data.inbox.id, now: Date.now() }).drafts
    const filed = journal.write('гараж', drafts, { here: () => false })
    expect(data.records[filed.ids[0]!]!.text).toBe('Гараж')
    expect(data.records[filed.ids[0]!]!.pageId).toBe(data.inbox.id)
  })
})
