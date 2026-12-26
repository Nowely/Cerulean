// v22 keeping data: items 27 (keeping data), 28 (import), 29 (two tabs) and the storage side of 9 (failure states).
//
// Storage states are made with Playwright init scripts that run before the app:
// - `breakStorage`: `indexedDB.open` throws, as in a private window or with site data blocked;
// - `fillStorage`: `IDBObjectStore.prototype.put` throws a QuotaExceededError once `window.__storageFull` is set,
//   so the app loads normally and the next write is refused (a full disk). The delta's check says
//   «make `localStorage.setItem` throw»; the client keeps its data in IndexedDB, so this is the same check here.
// - `keeping(persisted)`: a StorageManager that answers `persisted()` as given and counts `persist()` calls.
// Two tabs are two pages of one browser context: they share IndexedDB and BroadcastChannel like two real tabs.
import { readFile } from 'node:fs/promises'
import { DESKTOP, MOBILE, expect, open, send, shows, store } from './lib.mjs'

const DAY = 86400000

export const breakStorage = page => page.addInitScript(() => {
  indexedDB.open = () => {
    throw new DOMException('A mutation operation was attempted on a database that did not allow mutations.', 'InvalidStateError')
  }
})

export const fillStorage = page => page.addInitScript(() => {
  const put = IDBObjectStore.prototype.put
  IDBObjectStore.prototype.put = function (...args) {
    if (window.__storageFull || (this.name === 'records' && window.__rejectTitle && window.__rejectTitle === args[0].text)) {
      throw new DOMException('The quota has been exceeded.', 'QuotaExceededError')
    }
    return put.apply(this, args)
  }
})

const keeping = (page, persisted) => page.addInitScript((value) => {
  window.__persistCalls = 0
  Object.defineProperty(navigator, 'storage', {
    configurable: true,
    value: {
      persisted: async () => value,
      persist: async () => {
        window.__persistCalls++
        return value
      },
      estimate: async () => ({})
    }
  })
}, persisted)

/** A copy from another device, with one more page and two more records; stock identities can stay shared. */
const copyFile = (page, sharedStockIds = false) => store(page, (data, sharedStockIds) => {
  const s = JSON.parse(JSON.stringify(data.snapshot()))
  const ids = new Map()
  if (sharedStockIds) {
    for (const p of s.pages.filter(p => p.stocks?.length)) {
      ids.set(p.id, p.id)
      for (const r of s.records.filter(r => r.pageId === p.id)) ids.set(r.id, r.id)
    }
  }
  const id = x => x && (ids.get(x) ?? ids.set(x, `${x}-file`).get(x))
  for (const p of s.pages) {
    p.id = id(p.id)
    p.sectionId = id(p.sectionId)
  }
  for (const r of s.records) Object.assign(r, { id: id(r.id), pageId: id(r.pageId), parentId: id(r.parentId), links: (r.links ?? []).map(id) })
  for (const x of s.sections) x.id = id(x.id)
  const books = s.pages.find(p => p.title === 'Книги')
  s.pages.push({ ...books, id: 'p-films', title: 'Фильмы', favorite: null })
  s.records.push({ ...s.records.find(r => r.pageId === books.id), id: 'r-dune', pageId: 'p-films', text: 'Дюна', favorite: null })
  const products = s.pages.find(p => p.title === 'Покупки')
  s.records.push({ ...s.records.find(r => r.pageId === products.id && !r.parentId), id: 'r-kefir', text: 'Кефир', favorite: null, deletedAt: null })
  return JSON.stringify({ app: 'cerulean', version: 1, exportedAt: Date.now(), ...s, entries: [] })
}, sharedStockIds)

async function pickFile(page, text) {
  const chooser = page.waitForEvent('filechooser')
  await page.getByRole('button', { name: /^Загрузить копию/ }).first().click()
  await (await chooser).setFiles({ name: 'cerulean-2026-09-12.json', mimeType: 'application/json', buffer: Buffer.from(text) })
  await page.waitForTimeout(600)
}

/** What the user has, by id, for «the data is as before» */
const fingerprint = page => store(page, data => JSON.stringify({
  pages: Object.values(data.pages).map(p => [p.id, p.title, p.props.length]).sort(),
  records: Object.values(data.records).map(r => [r.id, r.text, r.done]).sort(),
  sections: Object.keys(data.sections).sort()
}))

async function selectBulkRecords(p) {
  await open(p, '/', false)
  const ids = await store(p, async (data) => {
    const { id: pageId } = data.createPage({ title: 'Платежи', hasDone: true, props: [{ id: 'amount', name: 'Сумма', type: 'number' }] })
    const bill = data.addRecord({ pageId, text: 'Связь', values: { amount: 1 }, due: { date: '2099-01-01', time: '10:30', repeat: { every: 1, unit: 'day' } } })
    const other = data.addRecord({ pageId, text: 'Аренда', due: { date: '2099-01-03' } })
    await data.flush()
    return { pageId, bill: bill.id, other: other.id }
  })
  await open(p, `/p/${ids.pageId}`, false)
  await p.getByRole('button', { name: 'Действия со страницей' }).click()
  await p.getByText('Выбрать записи', { exact: true }).click()
  await p.locator('[data-bulk-toggle-all]').click()
  return ids
}

async function startSelection(p) {
  await p.locator('header').getByRole('button', { name: 'Действия со страницей' }).click()
  await p.getByText('Выбрать записи', { exact: true }).click()
}

async function selectBoard(p) {
  await open(p, '/', false)
  const ids = await store(p, async (data) => {
    const { id: pageId, views } = data.createPage({ title: 'Переезд', props: [
      { id: 'stage', name: 'Этап', type: 'select', options: [{ id: 'plan', name: 'В планах' }, { id: 'doing', name: 'В работе' }] }
    ] })
    data.updateView(pageId, views[0].id, { layout: 'board', groupBy: 'stage' })
    const root = data.addRecord({ pageId, text: 'Собрать вещи', values: { stage: 'plan' } })
    const child = data.addRecord({ pageId, text: 'Книги', parentId: root.id })
    const leaf = data.addRecord({ pageId, text: 'Атласы', parentId: child.id })
    const other = data.addRecord({ pageId, text: 'Заказать машину', values: { stage: 'doing' } })
    await data.flush()
    return { pageId, branch: [root.id, child.id, leaf.id], other: other.id }
  })
  await open(p, `/p/${ids.pageId}`, false)
  await startSelection(p)
  const bar = p.locator('[data-bulk-bar]')
  const all = bar.locator('[data-bulk-toggle-all]')
  return { ids, bar, all }
}

// Keep the first tab's picker on its original snapshot while the other tab finishes a write.
export async function quietPeer(p) {
  const peer = await p.context().newPage()
  await open(peer, '/', false)
  await peer.evaluate(() => {
    BroadcastChannel.prototype.postMessage = () => {}
  })
  return peer
}

async function inboxMoves(p) {
  await open(p, '/', false)
  const ids = await store(p, async (data) => {
    const pageId = data.inbox.id
    const row = (text, dest) => data.addRecord({ pageId, text, guesses: [dest] }).id
    const travel = data.createPage({ title: 'Поездка' }).id
    const books = data.createPage({ title: 'Чтение' }).id
    const first = row('Взять билеты', travel)
    const second = row('Прочитать роман', books)
    const third = row('Проверить даты', travel)
    await data.flush()
    return { pageId, travel, books, first, second, third }
  })
  await open(p, `/p/${ids.pageId}`, false)
  return { ids, peer: await quietPeer(p) }
}

async function largeInbox(p, total, suggested) {
  await open(p, '/', false)
  const ids = await store(p, async (data, { total, suggested }) => {
    const pageId = data.inbox.id
    const travel = data.createPage({ title: 'Поездка' }).id
    const books = data.createPage({ title: 'Чтение' }).id
    // IndexedDB returns keys in reverse of the saved manual order.
    const rows = Array.from({ length: total }, (_, i) => data.addRecord({
      pageId, id: `r-batch-${999 - i}`, order: i, text: `№ ${i + 1}`,
      guesses: suggested.includes(i + 1) ? [travel] : []
    }).id)
    data.addRecord({ pageId, text: 'Готово', done: true })
    const child = data.addRecord({ pageId, text: 'Подпункт', parentId: rows[0] }).id
    data.updateRecord(rows[3], {
      text: 'Сверить даты бронирования гостиницы со всеми участниками поездки',
      note: 'Позвонить в гостиницу', due: { date: '2099-01-01', time: '10:30' }
    })
    await data.flush()
    return { pageId, travel, books, rows, child }
  }, { total, suggested })
  await open(p, `/p/${ids.pageId}`, false)
  const show = p.locator('[data-inbox-triage-btn]')
  await show.click()
  const triage = p.locator('[data-inbox-triage]')
  const apply = p.locator('[data-triage-apply]')
  await apply.waitFor()
  const more = n => triage.getByRole('button', { name: `Показать ещё ${n}`, exact: true })
  expect(await triage.getByRole('checkbox').count() === 25 && !await triage.getByText('№ 26', { exact: true }).count(),
    'triage must start with just the first 25 open roots')
  const counts = (await triage.innerText()).match(/\d+ из \d+/g)
  expect(counts?.length === 1 && counts[0] === `25 из ${total}`, 'expected a single visible/total counter')
  const check = n => triage.getByRole('checkbox', { name: `Выбрать «№ ${n}»` })
  const destination = n => triage.getByLabel(`Страница для «№ ${n}»`)
  const clear = triage.getByRole('button', { name: 'Снять выбор' })
  return { ids, show, triage, apply, more, check, destination, clear }
}

async function pickInboxPage(p, trigger, name) {
  await trigger.click()
  const dialog = p.getByRole('dialog')
  await dialog.getByRole('button', { name, exact: true }).click()
  await dialog.waitFor({ state: 'hidden' })
}

async function moveDeletedRow(p, quick) {
  const { ids, peer } = await inboxMoves(p)
  if (quick) {
    await p.getByRole('button', { name: 'Переместить «Взять билеты»' }).click()
    await p.locator('[data-place-new] input').fill('Архив сборов')
  } else {
    await open(p, `/r/${ids.first}`, false)
    await p.getByRole('button', { name: 'Действия с записью' }).click()
    await p.getByText('Переместить на другую страницу', { exact: true }).click()
    await p.getByPlaceholder('Найти страницу').fill('Архив сборов')
  }
  await store(peer, async (data, id) => {
    data.purgeRecords([id])
    await data.flush()
  }, ids.first)
  expect(await store(p, (data, id) => !!data.records[id], ids.first), 'the deletion was not delayed')
  if (quick) await p.locator('[data-place-new] input').press('Enter')
  else await p.getByRole('button', { name: 'Новая страница «Архив сборов»' }).click()
  const notice = p.locator('[data-notice]')
  expect(await shows(notice.filter({ hasText: /изменил|удал[её]н/i })), 'move missed the deletion')
  expect(!await notice.getByRole('button', { name: 'Отменить' }).count(), 'false move success')
  await open(peer, '/', false)
  expect(await store(peer, (data, id) => !data.records[id] && !data.livePages.some(page => page.title === 'Архив сборов'), ids.first),
    'a stale picker revived the record or left an empty page')
}

export default [
  { id: 'bulk-scope-board', device: MOBILE, run: async (p) => {
    const { ids, bar, all } = await selectBoard(p)
    expect(await all.innerText() === 'Все в колонке', 'select all must name the current column')
    await all.click()
    expect(await shows(bar.getByText('Выбрано: 1')), 'selected records outside this column')
    expect(await shows(bar.getByText('Удаление и перенос затронут ещё 2 подпункта')), 'missing nested scope')
    for (const width of [320, 390]) {
      await p.setViewportSize({ width, height: 844 })
      expect(await bar.evaluate(el => [el, ...el.querySelectorAll('span, button')].every(e => e.scrollWidth <= e.clientWidth)), `clipped label at ${width}px`)
    }
    await p.getByRole('tab', { name: /В работе/ }).click()
    expect(await shows(bar.getByText('Выбрано: 0')), 'selection carried over to a different column')
    await p.getByRole('tab', { name: /В планах/ }).click()
    const notice = p.locator('[data-notice]')
    const deleted = () => store(p, (data, { branch, other }) => [...branch, other].map(id => !!data.records[id].deletedAt), ids)
    async function deleteBranchAndUndo(attribute) {
      await all.click()
      const selected = p.locator(`[${attribute}]`).filter({ has: p.getByRole('checkbox', { checked: true }) })
      expect(await selected.getAttribute(attribute) === ids.branch[0], 'wrong selected root')
      expect(await shows(bar.getByText('Выбрано: 1', { exact: true })), 'selected hidden records')
      expect(await shows(bar.getByText('Удаление и перенос затронут ещё 2 подпункта')), 'wrong subtree disclosure')
      expect(!(await deleted()).some(Boolean), 'records already in trash before deletion')
      await bar.locator('[data-bulk-delete]').click()
      expect(await shows(notice.getByText('3 записи в корзине')), 'wrong deletion total')
      expect((await deleted()).join() === 'true,true,true,false', 'wrong records in trash')
      await notice.getByRole('button', { name: 'Отменить' }).click()
      await store(p, data => data.flush())
      await open(p, `/p/${ids.pageId}`, false)
      expect(!(await deleted()).some(Boolean), 'incomplete undo after reload')
    }

    await deleteBranchAndUndo('data-board-card')
    await store(p, (data, { pageId, branch }) => {
      data.updateView(pageId, data.pages[pageId].views[0].id, {
        layout: 'list', groupBy: null, filter: [{ field: 'stage', op: 'is', value: 'plan' }]
      })
      data.setSettings({ folded: [...data.settings.folded, `record:${branch[0]}`] })
    }, ids)
    const rows = p.locator('[data-tree-row]')
    await rows.first().waitFor()
    expect(await rows.getAttribute('data-tree-row') === ids.branch[0], 'filter or fold exposed extra rows')
    await startSelection(p)
    await deleteBranchAndUndo('data-tree-row')
    expect(await rows.getAttribute('data-tree-row') === ids.branch[0], 'undo changed the visible root')
  } },
  { id: 'bulk-scope-page', device: { ...MOBILE, colorScheme: 'dark' }, run: async (p) => {
    await open(p, '/', false)
    const pageId = await store(p, async (data) => {
      const { id: pageId } = data.createPage({ title: 'Поручения' })
      for (let i = 0; i < 101; i++) data.addRecord({ pageId, text: `Поручение ${i + 1}` })
      data.addRecord({ pageId, text: 'Уже сделано', done: true })
      await data.flush()
      return pageId
    })
    await open(p, `/p/${pageId}`, false)
    await p.getByRole('button', { name: 'Действия со страницей' }).click()
    await p.getByText('Выбрать записи', { exact: true }).click()
    const bar = p.locator('[data-bulk-bar]')
    await bar.getByRole('button', { name: 'Все видимые' }).click()
    expect(await shows(bar.getByText('Выбрано: 100', { exact: true })), 'selected hidden or filtered records')
    expect(!await bar.locator('p').count(), 'no subitems should need disclosure')
    await p.getByRole('button', { name: 'Показать ещё · скрыто 1', exact: true }).click()
    await bar.getByRole('button', { name: 'Все видимые' }).click()
    expect(await shows(bar.getByText('Выбрано: 101', { exact: true })), 'newly shown records missing')
  } },
  { id: 'bulk-scope-desktop', device: DESKTOP, run: async (p) => {
    const { ids, bar, all } = await selectBoard(p)
    expect(await all.innerText() === 'Все видимые', 'desktop board selection spans columns')
    await all.click()
    expect(await shows(bar.getByText('Выбрано: 2')), 'both columns must be selected')
    await bar.getByRole('button', { name: 'Переместить' }).click()
    expect(await shows(p.getByText('4 записи', { exact: true })), 'picker missed nested records')
    await p.getByRole('dialog').getByText('Входящие', { exact: true }).click()
    const notice = p.locator('[data-notice]')
    expect(await shows(notice.filter({ hasText: '4 записи → Входящие' })), 'wrong move total')
    const pages = () => store(p, (data, { branch, other }) => [...branch, other].map(id => data.records[id].pageId), ids)
    const target = await store(p, data => data.inbox.id)
    expect((await pages()).every(id => id === target), 'incomplete move')
    await notice.getByRole('button', { name: 'Отменить' }).click()
    await store(p, data => data.flush())
    await open(p, `/p/${ids.pageId}`, false)
    expect((await pages()).every(id => id === ids.pageId), 'incomplete move undo after reload')
  } },
  { id: 'move-picker-branch', device: MOBILE, run: async (p) => {
    const { ids, bar, all } = await selectBoard(p)
    const peer = await p.context().newPage()
    await open(peer, '/', false)
    await all.click()
    const move = bar.locator('[data-bulk-move]')
    const picker = p.getByRole('dialog')
    const inbox = picker.getByText('Входящие', { exact: true })
    await move.click()
    await picker.getByText('3 записи', { exact: true }).waitFor()
    const extra = await store(peer, async (data, { pageId, branch }) => {
      const child = data.addRecord({ pageId, parentId: branch[0], text: 'Билеты' })
      await data.flush()
      return child.id
    }, ids)
    // Let the real tab notification reach the selection behind the open picker.
    await bar.getByText(/ещё 3 подпункта/).waitFor()
    await inbox.click()
    const notice = p.locator('[data-notice]')
    expect(await shows(notice.filter({ hasText: /изменил/i })), 'the picker moved an unannounced child')
    const branch = [...ids.branch, extra]
    const onPage = (page, id) => store(page, (data, { branch, id }) => branch.every(key => data.records[key]?.pageId === id), { branch, id })
    expect(await onPage(p, ids.pageId), 'a changed branch was partially moved')
    await move.click()
    await picker.getByText('4 записи', { exact: true }).waitFor()
    await inbox.click()
    expect(await shows(notice.filter({ hasText: '4 записи → Входящие' })), 'a fresh selection could not move')
    expect(await onPage(p, await store(p, data => data.inbox.id)), 'the confirmed move missed part of the branch')
    await notice.getByRole('button', { name: 'Отменить' }).click()
    await store(p, data => data.flush())
    await open(peer, '/', false)
    expect(await onPage(peer, ids.pageId), 'undo did not restore the full branch')
  } },
  { id: 'move-picker-deleted', device: DESKTOP, run: p => moveDeletedRow(p, false) },
  { id: 'inbox-move-quick', device: MOBILE, run: p => moveDeletedRow(p, true) },
  { id: 'inbox-move-triage', device: MOBILE, run: async (p) => {
    const { ids, peer } = await inboxMoves(p)
    const show = p.locator('[data-inbox-triage-btn]')
    const triage = p.locator('[data-inbox-triage]')
    const apply = p.locator('[data-triage-apply]')
    const notice = p.locator('[data-notice]')
    await store(p, (data) => {
      const { id, views } = data.inbox
      data.updatePage(id, { views: [...views, { ...views[0], id: 'v2', name: 'Планы' }] })
    })
    const tab = p.getByRole('tab', { name: 'Планы' })
    await tab.tap()
    const draft = p.getByRole('textbox', { name: 'Запись', exact: true })
    await draft.fill('Черновик')
    await show.tap()
    await apply.waitFor()
    expect(await triage.isVisible() && !await p.getByRole('dialog').count() && !await draft.isVisible()
      && !await p.locator('[data-page-bar]').isVisible(), 'expected inline triage without the ordinary toolbar or composer')
    await triage.getByRole('button', { name: 'Снять выбор' }).tap()
    expect(await apply.isDisabled() && !await triage.getByRole('checkbox', { checked: true }).count(), 'cannot clear a short list')
    await triage.getByRole('button', { name: 'Выбрать все' }).tap()
    expect(await triage.getByRole('checkbox', { checked: true }).count() === 3 && await apply.isEnabled(), 'lost saved suggestions')
    await p.goBack()
    await show.waitFor()
    expect(await tab.getAttribute('aria-selected') === 'true' && await draft.innerText() === 'Черновик', 'Back lost the view or draft')
    await show.tap()
    await apply.waitFor()
    await store(peer, async (data, id) => {
      data.updateRecord(id, { text: 'Уточнить даты' })
      await data.flush()
    }, ids.third)
    await apply.click()
    expect(await shows(notice.filter({ hasText: /изменил/i })), 'triage missed a later edit')
    const inboxIntact = (page, title) => store(page, (data, { ids, title }) =>
      [ids.first, ids.second, ids.third].every(id => data.records[id].pageId === ids.pageId)
      && data.records[ids.third].text === title, { ids, title })
    expect(await inboxIntact(p, 'Уточнить даты'), 'a stale batch moved some records or lost the edit')
    await show.click()
    await triage.getByRole('checkbox', { name: 'Выбрать «Уточнить даты»' }).tap()
    await store(peer, async (data, id) => {
      data.updateRecord(id, { text: 'Отложить' })
      await data.flush()
    }, ids.third)
    await apply.click()
    expect(await shows(notice.filter({ hasText: 'Разобрано: 2 записи' })), 'an unchecked row blocked triage')
    expect(await store(p, (data, ids) => data.records[ids.first].pageId === ids.travel && data.records[ids.second].pageId === ids.books, ids),
      'triage lost the separate destinations')
    await notice.getByRole('button', { name: 'Отменить' }).click()
    await store(p, data => data.flush())
    await open(peer, '/', false)
    expect(await inboxIntact(peer, 'Отложить'), 'undo lost a record or overwrote the unchecked row')
  } },
  { id: 'inbox-triage-more-26', device: MOBILE, run: async (p) => {
    await p.setViewportSize({ width: 320, height: 568 })
    const { ids, show, triage, apply, more, clear, check } = await largeInbox(p, 26, Array.from({ length: 26 }, (_, i) => i + 1))
    expect(await triage.getByRole('checkbox', { checked: true }).count() === 25, 'expected all first-batch suggestions selected')
    expect(await clear.count() === 1, 'cannot clear the first 25 suggestions together')
    await clear.tap()
    expect(await apply.isDisabled() && !await clear.count() && !await triage.getByRole('checkbox', { checked: true }).count(),
      'clearing did not empty the selection')
    expect(await shows(more(1)), 'cannot reach the 26th record without moving the first 25')
    await store(p, async (data, id) => {
      data.updateRecord(id, { note: 'Новые даты' })
      await data.flush()
    }, ids.rows[25])
    await more(1).click()
    await check(26).waitFor()
    expect(await triage.getByRole('checkbox').count() === 26, 'included a done record or child')
    expect(await apply.isDisabled() && !await check(26).isChecked(), 'a later suggestion restored the cleared selection')
    await check(26).tap()
    await apply.click()
    expect(await shows(p.locator('[data-notice]').filter({ hasText: /изменил/i })), 'appending lost the original snapshot')
    await show.click()
    await clear.tap()
    await more(1).click()
    await check(26).tap()
    await apply.click()
    expect(await shows(p.locator('[data-notice]').filter({ hasText: 'Разобрано: 1 запись' })), 'cannot apply just row 26')
    expect(await store(p, (data, ids) => ids.rows.every((id, i) =>
      data.records[id].pageId === (i === 25 ? ids.travel : ids.pageId)), ids), 'triage moved the wrong records')
    await p.locator('[data-notice]').getByRole('button', { name: 'Отменить' }).click()
    await store(p, data => data.flush())
    expect(await store(p, (data, ids) => ids.rows.every(id => data.records[id].pageId === ids.pageId), ids),
      'undo did not restore the Inbox after moving row 26')
  } },
  { id: 'inbox-triage-more-51', device: MOBILE, run: async (p) => {
    await p.setViewportSize({ width: 320, height: 568 })
    const { ids, show, triage, apply, more, clear, check, destination } = await largeInbox(p, 51, [1, 2, 26, 51])
    expect(await shows(more(25)), 'cannot reveal another 25 records')
    const title = triage.getByText(/^Сверить даты/)
    expect(await title.evaluate((el) => {
      const scroller = el.closest('.scroll-fade')
      const box = el.closest('button').getBoundingClientRect()
      const text = document.createRange()
      text.selectNodeContents(el)
      const lines = [...text.getClientRects()]
      return scroller.scrollWidth <= scroller.clientWidth && lines.length > 1
        && lines.every(r => r.left >= box.left - 1 && r.right <= box.right + 1 && r.bottom <= box.bottom + 1)
    }), 'a long title is clipped or pushes controls off screen at 320px')
    expect(await triage.getByText(/10:30/).isVisible() && await triage.getByText(/Позвонить в гостиницу/).isVisible(),
      'missing the deadline or note preview')
    await pickInboxPage(p, destination(1), 'Чтение')
    await check(2).tap()
    await more(25).click()
    await more(1).waitFor()
    expect(await check(26).evaluate((el) => {
      const list = el.closest('.scroll-fade')
      const bounds = list.getBoundingClientRect()
      const row = el.closest('li').getBoundingClientRect()
      const toolbar = list.querySelector('[role="status"]').parentElement.getBoundingClientRect()
      return row.top >= toolbar.bottom - 1 && row.bottom <= bounds.bottom + 1
    }), 'first added row is not fully visible')
    expect(await triage.getByText('50 из 51', { exact: true }).count() === 1, 'progress did not advance')
    await apply.click()
    const notice = p.locator('[data-notice]')
    expect(await shows(notice.filter({ hasText: 'Разобрано: 2 записи' })), 'wrong selection across batches')
    expect(await store(p, (data, ids) => data.records[ids.child].pageId === ids.books && ids.rows.every((id, i) =>
      data.records[id].pageId === (i === 0 ? ids.books : i === 25 ? ids.travel : ids.pageId)), ids),
    'lost a manual choice or subitem, or moved a hidden or unchecked record')
    await notice.getByRole('button', { name: 'Отменить' }).click()
    await store(p, data => data.flush())
    expect(await store(p, (data, ids) => [...ids.rows, ids.child].every(id => data.records[id].pageId === ids.pageId), ids),
      'one undo did not restore both batches')
    await show.click()
    await more(25).click()
    await more(1).click()
    await triage.getByText('№ 51', { exact: true }).waitFor()
    expect(!await triage.getByText(/Показать ещё/).count(), 'offered another batch after the last open record')
    await pickInboxPage(p, destination(51), 'Чтение')
    await clear.tap()
    expect(await apply.isDisabled() && !await triage.getByRole('checkbox', { checked: true }).count(),
      'partial selection remained across batches')
    await check(51).tap()
    expect(await apply.isEnabled() && (await destination(51).innerText()).includes('Чтение'), 'clearing lost the manual destination')
    await p.locator('[data-triage-cancel]').tap()
    await show.tap()
    await clear.tap()
    await more(25).tap()
    expect(!await check(26).isChecked() && (await destination(26).innerText()).includes('Поездка'),
      'loading more after clear should keep the suggestion unchecked')
  } },
  { id: 'inbox-triage-desktop', device: DESKTOP, run: async (p) => {
    const { ids, show, triage, apply, more, clear, check, destination } = await largeInbox(p, 26, [1])
    const common = p.locator('[data-triage-common]')
    const assigned = async (n, name) => await check(n).isChecked() && (await destination(n).innerText()).includes(name)
    expect(await p.getByRole('textbox', { name: 'Запись', exact: true }).isVisible()
      && !await p.getByRole('dialog').count(), 'desktop triage hid quick capture')
    await clear.click()
    await check(2).click()
    await check(3).click()
    await pickInboxPage(p, common, 'Чтение')
    expect(await assigned(2, 'Чтение') && await assigned(3, 'Чтение') && !await check(1).isChecked(), 'wrong common destination scope')
    await pickInboxPage(p, destination(3), 'Поездка')
    expect(await assigned(2, 'Чтение') && await assigned(3, 'Поездка'), 'single override changed the group')
    await pickInboxPage(p, destination(2), 'Оставить во Входящих')
    expect(!await check(2).isChecked(), 'leaving in Inbox must uncheck the row')
    await p.keyboard.press('Escape')
    await show.waitFor()

    // Intercept the local fixture endpoint and hold replies until the user has made a choice.
    const endpoint = '**/triage-test/chat/completions'
    const requests = []
    await p.route(endpoint, (route) => {
      requests.push(route)
    })
    await store(p, data => data.setSettings({
      provider: 'custom', baseUrl: location.origin + '/triage-test', apiKey: 'fixture', modelId: 'fixture', keyState: 'ok', aiRoute: false
    }))
    await show.click()
    await check(2).click()
    expect(!await apply.isVisible(), 'offered a partial move before filling missing destinations')
    await pickInboxPage(p, p.locator('[data-triage-missing]'), 'Чтение')
    expect(await assigned(1, 'Поездка') && await assigned(2, 'Чтение') && await apply.isEnabled(), 'filling a gap replaced another destination')
    expect(!requests.length, 'asked the model with routing disabled')
    await p.locator('[data-triage-cancel]').click()

    await store(p, data => data.setSettings({ aiRoute: true }))
    const content = JSON.stringify({ assignments: [
      { id: ids.rows[0], pageId: null }, { id: ids.rows[1], pageId: ids.travel }, { id: ids.rows[2], pageId: ids.travel }
    ] })
    const reply = { json: { choices: [{ message: { content } }] } }
    await Promise.all([p.waitForRequest(endpoint), show.click()])
    await clear.click()
    await requests[0].fulfill(reply)
    await more(1).click()
    expect(await apply.isDisabled() && !await triage.getByRole('checkbox', { checked: true }).count(), 'late suggestions undid clear')
    await p.locator('[data-triage-cancel]').click()

    await Promise.all([p.waitForRequest(endpoint), show.click()])
    await pickInboxPage(p, destination(2), 'Чтение')
    expect(await apply.isEnabled(), 'a pending suggestion blocked a complete manual choice')
    const { items } = JSON.parse(requests[1].request().postDataJSON().messages.at(-1).content)
    expect(items.length === 25 && items.every((row, i) => row.id === ids.rows[i]), 'model saw records outside the first batch')
    await requests[1].fulfill(reply)
    await triage.getByText('Подсказки ИИ').waitFor()
    await more(1).click()
    expect(requests.length === 2 && await assigned(2, 'Чтение') && await assigned(3, 'Поездка'),
      'another model call or a lost manual choice')
    await apply.click()
    await p.locator('[data-notice]').getByText('Разобрано: 2 записи').waitFor()
    await open(p, `/p/${ids.pageId}`, false)
    expect(await store(p, (data, ids) => ids.rows.every((id, i) =>
      data.records[id].pageId === (i === 2 ? ids.travel : i === 1 ? ids.books : ids.pageId)), ids), 'wrong saved destinations')
  } },
  { id: 'bulk-undo-repeat', device: MOBILE, run: async (p) => {
    const ids = await selectBulkRecords(p)
    await p.locator('[data-bulk-done]').click()
    const undo = p.locator('[data-notice]').getByRole('button', { name: 'Отменить' })
    await undo.waitFor()
    await store(p, async (data, { bill, other }) => {
      const rec = data.records[bill]
      if (rec.done || rec.due?.date !== '2099-01-02' || rec.values.amount !== 1 || !data.records[other].done) throw new Error('bulk completion did not advance the repeat and finish the other bill')
      data.updateRecord(bill, { values: { amount: 77 } })
      await data.flush()
    }, ids)
    await undo.click()
    await store(p, data => data.flush())
    await p.reload()
    await p.waitForSelector('main')
    const [bill, other] = await store(p, (data, ids) => [data.records[ids.bill], data.records[ids.other]], ids)
    expect(!bill.done && bill.due?.date === '2099-01-01' && bill.due.repeat?.unit === 'day' && !other.done, 'undo did not restore both bills')
    expect(bill.values.amount === 77, `undo overwrote the new amount 77 with ${bill.values.amount}`)
  } },
  { id: 'bulk-change-day', device: MOBILE, run: async (p) => {
    await p.clock.setFixedTime(new Date('2026-12-31T12:00:00+03:00'))
    const ids = await selectBulkRecords(p)
    await p.locator('[data-bulk-due]').click()
    await p.locator('[data-date-picker]').getByRole('button', { name: 'Завтра', exact: true }).click()
    await store(p, data => data.flush())
    await open(p, `/p/${ids.pageId}`, false)
    const [bill, other] = await store(p, (data, ids) => [data.records[ids.bill].due, data.records[ids.other].due], ids)
    expect(bill.date === '2027-01-01' && other.date === bill.date, 'both records should move to tomorrow')
    expect(bill.time === '10:30' && bill.repeat?.unit === 'day', `changed schedule: ${JSON.stringify(bill)}`)
    expect(!other.time && !other.repeat, `unexpected schedule: ${JSON.stringify(other)}`)
  } },
  { id: 'bulk-undo-due-tabs', device: MOBILE, run: async (p) => {
    const ids = await selectBulkRecords(p)
    await p.locator('[data-bulk-due]').click()
    await p.locator('[data-date-picker]').getByRole('button', { name: 'Без срока' }).click()
    const notice = p.locator('[data-notice]')
    const undo = notice.getByRole('button', { name: 'Отменить' })
    await undo.waitFor()
    await store(p, data => data.flush())
    const peer = await p.context().newPage()
    await open(peer, `/p/${ids.pageId}`, false)
    await store(peer, async (data, { bill, other }) => {
      if (data.records[bill].due || data.records[other].due) throw new Error('cleared dates did not reach the other tab')
      data.updateRecord(bill, { due: { date: '2099-01-07' } })
      await data.flush()
    }, ids)
    expect(await shows(p.getByRole('button', { name: /Срок: 7 янв/ })), 'the peer deadline did not reach the first tab')
    await undo.click()
    const warned = await shows(notice.filter({ hasText: 'Не всё удалось отменить' }))
    await store(p, data => data.flush())
    await p.reload()
    await p.waitForSelector('main')
    const [bill, other] = await store(p, (data, ids) => [data.records[ids.bill], data.records[ids.other]], ids)
    expect(bill.due?.date === '2099-01-07', `undo overwrote the peer deadline with ${bill.due?.date}`)
    expect(other.due?.date === '2099-01-03', 'undo skipped the untouched bill')
    expect(warned, 'partial undo did not report the conflict')
  } },
  // 27: «block site data and open the app: the block shows on Главная, «Как исправить» opens Настройки with the same words»
  { id: 'v22-27-nostore', device: MOBILE, run: async (p) => {
    await breakStorage(p)
    await open(p, '/')
    const block = p.getByRole('alert').filter({ hasText: 'Изменения не сохраняются' })
    expect(await shows(block), 'no warning block on Главная')
    expect(await block.getByText(/так бывает в приватном окне/).count(), 'the block does not say why')
    await block.getByRole('button', { name: 'Как исправить' }).click()
    await p.waitForURL(/\/settings/)
    expect(await shows(p.getByText('Изменения не сохраняются')), 'Настройки do not say «Изменения не сохраняются»')
    expect(await p.getByText(/Открой сайт в обычном окне/).count(), 'Настройки do not say what to do')
    expect(!(await p.getByText(/^Работает офлайн/).count()), 'the status line still shows')
    expect(!(await p.getByText('Не удалять при нехватке места').count()), '«Не удалять при нехватке места» shows without storage')
    expect(await p.getByText('Сейчас', { exact: true }).count(), '«Сохранить копию» does not say «Сейчас»')
  } },
  { id: 'v22-27-nostore-desk', device: DESKTOP, run: async (p) => {
    await breakStorage(p)
    await open(p, '/')
    // Desktop addendum (canvas 60): the same tinted block as on the phone, above Входящие; in the left column since the
    // computer delta (item 1)
    const block = p.locator('[data-home]').getByRole('alert').filter({ hasText: 'Изменения не сохраняются' })
    expect(await shows(block), 'no warning block on desktop Главная')
    const [first, inbox] = await Promise.all([block.boundingBox(), p.locator('[data-home]').getByRole('link', { name: /^Входящие/ }).first().boundingBox()])
    expect(first.y < inbox.y, 'the block is not above Входящие')
    await block.getByRole('button', { name: 'Как исправить' }).click()
    await p.waitForURL(/\/settings/)
  } },
  // 27: persist() is asked once, at the first record, with no screen of ours
  { id: 'v22-27-persist', device: MOBILE, run: async (p) => {
    await keeping(p, false)
    await open(p, '/', false)
    expect(await p.evaluate(() => window.__persistCalls) === 0, 'persist() asked before any record')
    await send(p, 'хлеб')
    await send(p, 'молоко')
    expect(await p.evaluate(() => window.__persistCalls) === 1, `persist() asked ${await p.evaluate(() => window.__persistCalls)} times`)
    await p.goto(p.url().replace(/\/(\?.*)?$/, '/settings'))
    await p.waitForSelector('main')
    const data = p.getByRole('region', { name: 'Данные' })
    // Sync (28 Oct, item 1) is the first row of «Данные» now; the shield row comes right after it
    const rows = (await data.locator(':scope > div > button, :scope > div > div').allInnerTexts()).filter(t => !/^Синхронизация/.test(t))
    expect(/^Не удалять при нехватке места/.test(rows[0] ?? ''), `the first row of «Данные» after «Синхронизация» is «${rows[0]?.split('\n')[0]}»`)
    expect(/Включить/.test(rows[0] ?? ''), 'no «Включить»')
    // v23 (M11): before the first copy line 2 is just «JSON или Markdown»; the status line says «копии нет»
    expect(/Сохранить копию\s*JSON или Markdown\s*$/.test(rows[1] ?? ''), 'the second row is not «Сохранить копию · JSON или Markdown»')
    // One-letter words are glued to the next one with a no-break space, which \s matches
    expect(/Загрузить копию[\s\S]*Добавить к\sтекущим или заменить всё/.test(rows[2] ?? ''), 'the third row is not «Загрузить копию»')
  } },
  // 27: the monthly row under the sections; a tap downloads, × is «Не сейчас»; never once storage is persistent.
  // v23 (M11): the tap opens the one format choice first, and a pick downloads
  { id: 'v22-27-backup', device: MOBILE, run: async (p) => {
    await keeping(p, false)
    await open(p, '/')
    const row = p.getByRole('button', { name: /^Сохранить копию/ })
    expect(!(await row.count()), 'the row shows on a fresh demo')
    await store(p, (data, at) => data.setSettings({ copiedAt: at }), Date.now() - 40 * DAY)
    expect(await shows(row), 'no «Сохранить копию» row a month after the last copy')
    expect(await p.getByText(/Последняя копия \d+ [а-я]+/).count(), 'no «Последняя копия …»')
    const download = p.waitForEvent('download')
    await row.click()
    await p.getByRole('dialog').getByRole('button', { name: /^JSON/ }).click()
    expect(/^cerulean-.*\.json$/.test((await download).suggestedFilename()), 'the copy is not a JSON file')
    expect(!(await p.getByRole('button', { name: /^Сохранить копию/ }).count()), 'the row stayed after saving')
    expect(!(await p.locator('[data-notice]').count()), 'saving a copy toasted')
    await store(p, (data, at) => data.setSettings({ copiedAt: at }), Date.now() - 40 * DAY)
    await p.getByRole('button', { name: 'Не сейчас' }).click()
    expect(!(await p.getByRole('button', { name: /^Сохранить копию/ }).count()), '× did not hide the row')
  } },
  { id: 'v22-27-backup-kept', device: MOBILE, run: async (p) => {
    await keeping(p, true)
    await open(p, '/')
    await store(p, (data, at) => data.setSettings({ copiedAt: at }), Date.now() - 90 * DAY)
    await p.waitForTimeout(300)
    expect(!(await p.getByRole('button', { name: /^Сохранить копию/ }).count()), 'the row shows while storage is persistent')
  } },
  // 28: «import a file with «Добавить к текущим», then «Отменить»: the data is as before»
  { id: 'v22-28-add', device: MOBILE, run: async (p) => {
    await open(p, '/settings')
    const before = await fingerprint(p)
    await pickFile(p, await copyFile(p, true))
    const sheet = p.getByRole('alertdialog')
    expect(await shows(sheet.getByText(/В файле cerulean-2026-09-12\.json \d+ страниц\S* и \d+ запис\S*\. Здесь сейчас \d+ страниц\S* и \d+ запис\S*\./)), 'the sheet does not give both counts')
    await sheet.getByRole('button', { name: 'Добавить к текущим' }).click()
    expect(await shows(p.getByText('Добавлена 1 страница и 2 записи')), 'no «Добавлена 1 страница и 2 записи»')
    expect(await store(p, data => data.livePages.filter(x => x.title === 'Покупки').length) === 1, 'Покупки doubled')
    await p.getByRole('button', { name: 'Отменить' }).click()
    await p.waitForTimeout(300)
    expect(await fingerprint(p) === before, 'the data is not as before after «Отменить»')
  } },
  { id: 'v22-28-add-retry', device: MOBILE, run: async (p) => {
    await fillStorage(p)
    await open(p, '/settings')
    const before = await fingerprint(p)
    const file = JSON.parse(await copyFile(p, true))
    file.sections.push({ id: 'catalog', name: 'Каталог', order: 0, collapsed: false })
    file.pages.find(x => x.id === 'p-films').sectionId = 'catalog'
    await pickFile(p, JSON.stringify(file))
    const sheet = p.getByRole('alertdialog')
    const add = sheet.getByRole('button', { name: 'Добавить к текущим' })
    await p.evaluate(() => {
      window.__rejectTitle = 'Дюна'
    })
    await add.click()
    expect(await shows(sheet.getByRole('alert').filter({ hasText: 'Не удалось добавить копию' })), 'the failed add did not offer a retry')
    expect(!await p.locator('[data-notice]').count() && await fingerprint(p) === before, 'failed import leaked a notice or data')
    await p.evaluate(() => {
      window.__rejectTitle = null
    })
    await add.click()
    expect(await shows(p.getByText('Добавлена 1 страница и 2 записи')), 'retry did not add the file')
    await store(p, (data) => {
      data.addRecord({ pageId: 'p-films', parentId: 'r-dune', text: 'Посмотреть фильм' })
    })
    await p.getByRole('button', { name: 'Отменить' }).click()
    expect(await shows(p.getByText('Оставили из копии 1 страницу, 1 запись, 1 секцию')), 'undo did not report retained items')
    await p.reload()
    await p.waitForSelector('main')
    expect(await store(p, data => data.subitemsOf('r-dune').some(x => x.text === 'Посмотреть фильм') && !data.records['r-kefir']), 'partial undo did not persist')
  } },
  { id: 'v22-28-existing-page', device: MOBILE, run: async (p) => {
    await p.setViewportSize({ width: 320, height: 720 })
    await open(p, '/settings', false)
    const fixture = await store(p, async (data) => {
      const page = data.createPage({ title: 'Чтение' })
      const record = data.addRecord({ pageId: page.id, text: 'Собрать список книг' })
      await data.flush()
      const source = JSON.parse(JSON.stringify(page))
      source.props.push({ id: 'shelf', name: 'Полка', type: 'text' }, { id: 'size', name: 'Тираж', type: 'number' })
      const copy = { app: 'cerulean', version: 1, exportedAt: Date.now(), ...data.snapshot(), pages: [source], records: [], sections: [], entries: [], learned: {} }
      return { pages: data.livePages.length, page: page.id, record: record.id, file: JSON.stringify(copy) }
    })
    await pickFile(p, fixture.file)
    await p.getByRole('button', { name: 'Добавить к текущим' }).click()
    const notice = p.locator('[data-notice]')
    const undo = notice.getByRole('button', { name: 'Отменить' })
    await undo.waitFor()
    await store(p, async (data, id) => {
      data.updateRecord(id, { values: { shelf: 'Эссе' } })
      await data.flush()
    }, fixture.record)
    await undo.click()
    const message = notice.getByText('На странице «Чтение» оставили поля «Полка» и «Тираж»', { exact: true })
    expect(await shows(message), 'undo counted a page or missed an unused field')
    expect(await message.evaluate(el => el.scrollHeight <= el.clientHeight + 1), 'field names are clipped on a narrow phone')
    await p.reload()
    await p.waitForSelector('main')
    expect(await store(p, (data, { pages, page, record }) => data.livePages.length === pages
      && data.pages[page].props.map(x => x.name).join() === 'Полка,Тираж'
      && data.records[record].values.shelf === 'Эссе', fixture), 'retained fields or page count differ after reload')
  } },
  ...['addSnapshot', 'importSnapshot'].map(operation => ({
    id: operation === 'addSnapshot' ? 'v22-28-dismiss' : 'v22-28-dismiss-replace',
    device: MOBILE,
    run: async (p) => {
      await fillStorage(p)
      await open(p, '/settings')
      const before = await fingerprint(p)
      await pickFile(p, await copyFile(p, true))
      await store(p, (data, operation) => {
        const save = data[operation]
        data[operation] = async (file) => {
          await new Promise((resolve) => {
            window.__resumeImport = resolve
          })
          return save(file)
        }
        window.__rejectTitle = 'Дюна'
      }, operation)
      const sheet = p.getByRole('alertdialog')
      const replace = operation === 'importSnapshot'
      if (replace) await sheet.getByRole('button', { name: 'Заменить всё' }).click()
      await sheet.getByRole('button', { name: replace ? 'Заменить' : 'Добавить к текущим', exact: true }).click()
      await p.keyboard.press('Escape')
      await sheet.waitFor({ state: 'hidden' })
      await p.evaluate(() => window.__resumeImport())
      const error = replace ? 'Не удалось заменить данные' : 'Не удалось добавить копию'
      expect(await shows(p.locator('[data-notice]').filter({ hasText: error })), 'the failure disappeared with the sheet')
      expect(await fingerprint(p) === before, 'failed import changed the data')
    }
  })),
  { id: 'v22-28-chain', device: MOBILE, run: async (p) => {
    await open(p, '/settings')
    const file = JSON.parse(await copyFile(p, true))
    file.sections.push({ id: 'catalog', name: 'Каталог', order: 0, collapsed: false })
    Object.assign(file.pages.find(x => x.id === 'p-films'), { sectionId: 'catalog', hasSubitems: true, subitemsDisplay: 'always' })
    await pickFile(p, JSON.stringify(file))
    await p.getByRole('button', { name: 'Добавить к текущим' }).click()
    expect(await shows(p.getByText('Добавлена 1 страница и 2 записи')), 'the file did not load')
    const peer = await p.context().newPage()
    await open(peer, '/r/r-dune')
    await peer.locator('[data-subitems-add]').click()
    const input = peer.getByRole('textbox', { name: 'Подпункт', exact: true })
    await input.fill('Посмотреть фильм')
    // Keep the sender on its pre-undo copy while IndexedDB already has the deletion.
    await p.evaluate(() => {
      BroadcastChannel.prototype.postMessage = () => {}
    })
    await p.getByRole('button', { name: 'Отменить' }).click()
    await store(p, data => data.flush())
    expect(await store(p, data => !data.pages['p-films']), 'undo did not remove the page')
    await input.press('Enter')
    const message = peer.locator('[data-notice]').getByText('Сохранено в «Дюна». Вернули страницу, запись и секцию', { exact: true })
    expect(await shows(message), 'sender did not see the restored path')
    expect(await message.evaluate(el => el.scrollHeight <= el.clientHeight + 1), 'sender cannot see the full restored path')
    await peer.reload()
    expect(await shows(peer.getByText('Посмотреть фильм', { exact: true })), 'new child is unreachable after reload')
    expect(await store(peer, data => data.sections.catalog && !data.records['r-kefir']), 'section missing or unrelated sibling restored')
  } },
  // 28: «Заменить всё» asks with both numbers and saves a copy first
  { id: 'v22-28-replace', device: MOBILE, run: async (p) => {
    await open(p, '/settings')
    await pickFile(p, await copyFile(p))
    await p.getByRole('alertdialog').getByRole('button', { name: 'Заменить всё' }).click()
    const ask = p.getByRole('alertdialog')
    expect(await shows(ask.getByText(/Здесь удалятся \d+ страниц\S* и \d+ запис\S*, вместо них будут данные из файла\. Перед этим сохранится копия того, что есть сейчас\./)), 'the confirm does not name what goes')
    const download = p.waitForEvent('download')
    await ask.getByRole('button', { name: 'Заменить', exact: true }).click()
    expect(/\.json$/.test((await download).suggestedFilename()), 'no copy saved before replacing')
    await p.waitForURL(u => new URL(u).pathname === '/')
    expect(await store(p, data => data.livePages.some(x => x.title === 'Фильмы')), 'the file did not replace the data')
  } },
  // 29: «open the app in two tabs, tick a record in one: the other shows it ticked without a reload»
  { id: 'v22-29-two-tabs', device: MOBILE, run: async (p) => {
    await open(p, '/')
    await p.getByRole('link', { name: /^Покупки/ }).first().click()
    await p.waitForURL(/\/p\//)
    const other = await p.context().newPage()
    await other.goto(p.url())
    await other.waitForSelector('main')
    await other.waitForTimeout(500)
    // Words typed in the page's field and put away, not sent: the closed field keeps them
    await p.locator('[data-field="closed"] button').nth(1).click()
    await p.getByRole('textbox', { name: 'Запись', exact: true }).fill('несохранённый текст')
    await p.keyboard.press('Escape')
    await other.getByRole('checkbox', { name: 'Отметить «Молоко»' }).click()
    await p.waitForTimeout(800)
    expect(await store(p, data => Object.values(data.records).find(r => r.text === 'Молоко').done), 'the tick did not reach the other tab')
    expect(await shows(p.getByRole('button', { name: 'Продолжить: несохранённый текст' })), 'the unsent text went')
    await other.getByRole('checkbox', { name: 'Купить снова «Молоко»' }).click().catch(async () => {
      await store(other, data => data.toggleDone(Object.values(data.records).find(r => r.text === 'Молоко').id))
    })
    await p.waitForTimeout(800)
    expect(!(await store(p, data => Object.values(data.records).find(r => r.text === 'Молоко').done)), 'the untick did not reach the other tab')
    // The list stays where it was scrolled while a row changes under it
    const scroller = p.locator('.scroll-fade').first()
    const top = await scroller.evaluate((el) => {
      el.scrollTop = 120
      return el.scrollTop
    })
    await store(other, data => data.updateRecord(Object.values(data.records).find(r => r.text === 'Хлеб').id, { text: 'Хлеб белый' }))
    expect(await shows(p.getByText('Хлеб белый')), 'a rename in the other tab did not show')
    expect(await scroller.evaluate(el => el.scrollTop) === top, 'the list jumped')
    await other.close()
  } },
  // 29: the record open here waits with «Запись изменили в другой вкладке» · «Обновить»
  { id: 'v22-29-record', device: MOBILE, run: p => recordWaits(p) },
  { id: 'v22-29-record-desk', device: DESKTOP, run: p => recordWaits(p) },
  { id: 'unsaved-edit-recovery', device: MOBILE, run: async (p) => {
    const first = await p.context().newPage()
    await first.setViewportSize({ width: 320, height: 640 })
    await fillStorage(first)
    await open(first, '/')
    const id = await store(first, data => data.liveRecords.find(r => r.text === 'Яйца').id)
    await open(first, `/r/${id}`, false)
    await first.evaluate(() => {
      window.__rejectTitle = 'Яйца С0'
    })
    const field = first.getByRole('textbox', { name: 'Текст записи' })
    await field.fill('Яйца С0')
    await field.blur()
    const notice = first.locator('[data-notice]', { hasText: 'Запись «Яйца С0»' })
    await notice.getByRole('button', { name: 'Повторить' }).waitFor()
    const download = first.waitForEvent('download')
    await notice.getByRole('button', { name: 'Скачать копию' }).click()
    const snapshot = JSON.parse(await readFile(await (await download).path(), 'utf8'))
    expect(snapshot.records.some(r => r.id === id && r.text === 'Яйца С0'), 'ordinary failure download lost the edit')
    await first.reload()
    await notice.getByRole('button', { name: 'Восстановить' }).waitFor()
    expect(await field.inputValue() === 'Яйца', 'reload replaced the saved title without consent')
    expect(await notice.evaluate(el => el.scrollWidth <= el.clientWidth), 'recovery actions overflowed at 320px')
    await first.close()
    await open(p, `/r/${id}`, false)
    await p.locator('[data-notice]').getByRole('button', { name: 'Восстановить' }).tap()
    await p.locator('[data-notice]').waitFor({ state: 'hidden' })
    expect(await p.getByRole('textbox', { name: 'Текст записи' }).inputValue() === 'Яйца С0', 'held card missed recovery')
    await open(p, '/', false)
    expect(await store(p, (data, id) => !data.recovery && data.records[id].text === 'Яйца С0'
      && data.liveRecords.filter(r => r.text === 'Яйца С0').length === 1, id), 'recovery did not persist exactly once')
  } },
  { id: 'unsaved-card-refresh', device: MOBILE, run: async (p) => {
    await fillStorage(p)
    await open(p, '/')
    const id = await store(p, data => data.liveRecords.find(r => r.text === 'Яйца').id)
    await open(p, `/r/${id}`, false)
    const other = await p.context().newPage()
    await open(other, `/r/${id}`, false)
    await p.evaluate(() => {
      window.__rejectTitle = 'Яйца С0'
    })
    const field = p.getByRole('textbox', { name: 'Текст записи' })
    await field.fill('Яйца С0')
    await field.blur()
    const notice = p.locator('[data-notice]', { hasText: 'Запись «Яйца С0»' })
    await notice.getByRole('button', { name: 'Повторить' }).waitFor()
    await store(other, (data, id) => data.updateRecord(id, { text: 'Яйца С1' }), id)
    const refresh = p.getByRole('button', { name: 'Обновить', exact: true })
    const confirm = p.getByRole('dialog', { name: 'Сбросить свои правки?' })
    await refresh.tap()
    await confirm.getByRole('button', { name: 'Отмена' }).tap()
    await confirm.waitFor({ state: 'hidden' })
    expect(await field.inputValue() === 'Яйца С0', 'cancel lost the local edit')
    await notice.getByRole('button', { name: 'Скачать копию' }).waitFor()
    await refresh.tap()
    await confirm.getByRole('button', { name: 'Сбросить правки' }).tap()
    await refresh.waitFor({ state: 'hidden' })
    expect(await field.inputValue() === 'Яйца С1' && !await notice.count(), 'confirmed refresh did not accept the saved edit')
    await other.close()
  } },
  { id: 'v22-9-create-child', device: MOBILE, run: p => refusedAddition(p, true) },
  { id: 'v22-9-create-inline', device: DESKTOP, run: p => refusedAddition(p, false) },
  { id: 'template-retry-create', device: MOBILE, run: p => refusedBatch(p, 'template') },
  { id: 'template-retry-send', device: MOBILE, run: p => refusedBatch(p, 'composer') },
  { id: 'distill-retry-child', device: MOBILE, run: p => refusedBatch(p, 'record') },
  { id: 'distill-retry-row', device: DESKTOP, run: p => refusedBatch(p, 'page') },
  { id: 'distill-retry-undo', device: MOBILE, run: async (p) => {
    await fillStorage(p)
    await open(p, '/', false)
    const id = await store(p, async (data) => {
      const page = data.createPage({ title: 'Планы', note: 'Заказать билеты' })
      await data.flush()
      return page.id
    })
    await open(p, `/p/${id}`, false)
    await store(p, async (data, id) => {
      window.__storageFull = true
      data.updatePage(id, { title: 'Поездки' })
      await data.flush()
      window.__storageFull = false
    }, id)
    const retry = p.locator('[data-notice]').getByRole('button', { name: 'Повторить' })
    await retry.waitFor()
    await p.locator('main header').getByRole('button', { name: 'Действия со страницей' }).click()
    await p.getByText('Разложить заметку на записи', { exact: true }).click()
    await p.locator('[data-distill-apply]').click()
    const undo = p.locator('[data-notice]').getByRole('button', { name: 'Отменить' })
    expect(await shows(undo), 'a refused page edit hid undo for a successful breakdown')
    await undo.click()
    await retry.click()
    await retry.waitFor({ state: 'hidden' })
    await open(p, `/p/${id}`, false)
    expect(await store(p, (data, id) => data.pages[id].title === 'Поездки' && data.pages[id].note === 'Заказать билеты'
      && !data.recordsOf(id).length, id), 'undo or retry changed the source note or left a row behind')
  } },
  { id: 'v22-9-late-edit', device: MOBILE, run: async (p) => {
    await fillStorage(p)
    await open(p, '/')
    const id = await store(p, data => data.liveRecords.find(r => r.text === 'Яйца').id)
    await open(p, `/r/${id}`, false)
    await p.evaluate(() => {
      window.__rejectTitle = 'Яйца С0'
    })
    const field = p.getByRole('textbox', { name: 'Текст записи' })
    await field.fill('Яйца С0')
    await field.blur()
    const warning = p.locator('[data-notice]').filter({ hasText: 'Изменения не сохранены' })
    expect(await shows(warning), 'no warning on the record')
    expect(await warning.getByText('Запись «Яйца С0»', { exact: true }).isVisible(), 'missing the affected record')
    const retry = warning.getByRole('button', { name: 'Повторить' })
    await retry.click()
    await store(p, data => data.flush())
    expect(await warning.isVisible(), 'failed retry hid the warning')
    await p.getByRole('link', { name: 'Покупки' }).first().click()
    await p.getByRole('link', { name: 'Главная' }).first().click()
    await send(p, 'Вторая запись')
    await p.locator('[data-header-settings]').click()
    await p.waitForURL(/\/settings/)
    await p.evaluate(() => window.__updateReady())
    await retry.waitFor({ timeout: 12000 })
    expect(await warning.getByText('Запись «Яйца С0»', { exact: true }).isVisible(), 'new send replaced the unsaved title')
    await p.locator('[data-settings-update-banner]').getByRole('button', { name: 'Обновить' }).click()
    await p.waitForTimeout(300)
    expect(await warning.isVisible(), 'forced update lost the edit')
    await p.getByRole('button', { name: /Сбросить кеш приложения/ }).click()
    await p.getByRole('button', { name: 'Сбросить', exact: true }).click()
    await p.getByRole('button', { name: 'Сбросить', exact: true }).waitFor({ state: 'hidden' })
    expect(await shows(warning) && !(await p.getByText(/Нет сети — без интернета/).count()), 'cache reset lost the edit or claimed the browser was offline')
    await p.emulateMedia({ colorScheme: 'dark' })
    await p.locator('html.dark').waitFor()
    expect(await shows(retry), 'retry missing in dark mode')
    await p.evaluate(() => {
      delete window.__rejectTitle
    })
    await retry.click()
    await warning.waitFor({ state: 'hidden' })
    await Promise.all([
      p.waitForEvent('load'),
      p.locator('[data-settings-update-banner]').getByRole('button', { name: 'Обновить' }).click()
    ])
    await p.waitForSelector('main')
    expect(await store(p, (data, id) => data.records[id]?.text === 'Яйца С0'
      && data.liveRecords.some(r => r.text === 'Вторая запись'), id), 'the edit or send did not survive update')
  } },
  // 9 (storage side): a refused write is reported to the writing loop; the card itself belongs to the writing loop
  { id: 'v22-9-save-failed', device: MOBILE, run: async (p) => {
    await fillStorage(p)
    await open(p, '/')
    await send(p, 'Первая запись')
    const savedId = await store(p, async (data) => {
      await data.flush()
      const rec = data.liveRecords.find(r => r.text === 'Первая запись')
      window.__storageFull = true
      data.updateRecord(rec.id, { text: 'Поздняя правка' })
      await data.flush()
      return rec.id
    })
    expect(await store(p, (data, id) => data.writeFailed?.ids.includes(id) && !!data.records[id], savedId), 'a refused edit removed a saved send')
    await open(p, '/', false)
    expect(await store(p, (data, id) => data.records[id]?.text === 'Первая запись', savedId), 'saved send disappeared after reload')
    await p.evaluate(() => {
      window.__storageFull = true
    })
    const title = p.getByRole('textbox', { name: 'Запись', exact: true })
    // The plain textarea remains usable while the rich editor is loading.
    const draftText = () => title.evaluate(el => el instanceof HTMLTextAreaElement ? el.value : el.innerText)
    await title.click()
    await p.locator('[data-chip="main"]').click()
    await p.locator('[data-places]').getByRole('button', { name: 'Задачи', exact: true }).click()
    await title.fill('купить батарейки @Покупки')
    await p.getByRole('button', { name: 'Упомянуть «Покупки»' }).click()
    await p.locator('[data-composer-add]').click()
    await p.getByRole('menuitem', { name: 'Добавить заметку' }).click()
    const note = p.getByRole('textbox', { name: 'Заметка', exact: true })
    await note.fill('Две упаковки')
    await p.locator('[data-composer-add]').click()
    await p.getByRole('menuitem', { name: 'Завтра' }).click()
    await p.keyboard.press('Enter')
    await p.waitForTimeout(500)
    const failed = await store(p, data => data.writeFailed)
    expect(failed, 'writeFailed is not set')
    expect(failed.reason === 'quota', `writeFailed.reason is ${failed.reason}`)
    expect(!(await store(p, data => data.storageError)), 'a full disk reads as storage unavailable')
    // The field (main flow): a notice that says so with «Повторить», the words back in the field, nothing that claims it was saved
    const notice = p.locator('[data-notice]')
    expect(await shows(notice.filter({ hasText: 'Не сохранилось: в браузере нет места' })), 'no «Не сохранилось» notice')
    expect((await draftText()).includes('купить батарейки'), 'the text is not back in the field')
    expect(await note.isVisible() && await note.inputValue() === 'Две упаковки', 'refused send lost the note')
    expect(await p.locator('[data-date-chip]').innerText() === 'завтра', 'refused send lost the date')
    expect(await p.locator('[data-chip="main"]').innerText() === 'Задачи', 'refused send lost the target')
    expect(!(await store(p, data => Object.values(data.records).some(r => /батарейки/i.test(r.text) && !r.deletedAt))), 'the refused record is still shown')
    expect(!(await shows(p.getByText(/^Добавлено в /))), 'a notice still claims it was saved')
    // «Повторить» once there is room again
    await p.evaluate(() => {
      window.__storageFull = false
    })
    await notice.getByRole('button', { name: 'Повторить' }).click()
    await p.waitForTimeout(600)
    await open(p, '/', false)
    const saved = await store(p, data => data.liveRecords.filter(r => /батарейки/i.test(r.text)).map(r => ({
      page: data.pages[r.pageId].title, due: r.due, note: r.body, link: data.pages[r.links?.[0]]?.title
    })))
    expect(saved.length === 1 && saved[0].page === 'Задачи' && saved[0].due && saved[0].link === 'Покупки'
      && JSON.stringify(saved[0].note).includes('Две упаковки'), '«Повторить» did not save the whole draft exactly once')

    // Keep a transaction ahead of the sends in IndexedDB so the refusal arrives after the next draft.
    await store(p, async (data, id) => {
      await data.flush()
      const request = indexedDB.open('cerulean')
      await new Promise((resolve) => {
        request.onsuccess = () => {
          const db = request.result
          const tx = db.transaction('records', 'readwrite')
          const hold = () => {
            if (window.__holdWrites) tx.objectStore('records').get(id).onsuccess = hold
          }
          window.__holdWrites = true
          hold()
          db.close()
          resolve()
        }
      })
      data.updateRecord(id, { text: 'Первая запись' })
      window.__rejectTitle = 'Отказ'
    }, savedId)
    for (const words of ['Отказ', 'Вторая запись']) {
      await title.fill(words)
      await p.keyboard.press('Enter')
    }
    await title.fill('Следующая мысль')
    await store(p, async (data) => {
      window.__holdWrites = false
      await data.flush()
    })
    expect(await draftText() === 'Следующая мысль', 'refusal replaced a newer draft')
    expect(await store(p, data => !data.liveRecords.some(r => r.text === 'Отказ') && data.liveRecords.some(r => r.text === 'Вторая запись')), 'overlapping writes rolled back the wrong send')
    await p.evaluate(() => {
      delete window.__rejectTitle
    })
    await notice.getByRole('button', { name: 'Повторить' }).click()
    expect(await draftText() === 'Следующая мысль', 'retry consumed the newer draft')
    expect(await store(p, data => data.liveRecords.some(r => r.text === 'Отказ') && !data.liveRecords.some(r => r.text === 'Следующая мысль')), 'retry submitted the newer draft')
  } }
]

// Reject just the second generated row. A retry must keep its edited text and the first row's identity.
async function refusedBatch(p, source) {
  await fillStorage(p)
  await open(p, '/', false)
  const { pageId, host } = await store(p, async (data, source) => {
    const body = { type: 'doc', content: ['Забронировать отель', 'Купить билет'].map(text =>
      ({ type: 'paragraph', content: [{ type: 'text', text }] })) }
    const page = data.createPage({ title: 'Планы', hasSubitems: true, subitemsDisplay: 'always' })
    let host = null
    if (source === 'record') host = data.addRecord({ pageId: page.id, text: 'Поездка', body }).id
    else if (source === 'page') data.setBody({ kind: 'page', id: page.id }, body)
    else {
      const tpl = data.createTemplate(page.id, 'Поездка')
      data.updateTemplate(tpl.id, { subs: ['Забронировать отель', 'Купить билет на поезд'] })
    }
    await data.flush()
    return { pageId: page.id, host }
  }, source)
  const path = host ? `/r/${host}` : `/p/${pageId}`
  await open(p, path, false)
  await p.evaluate(() => {
    window.__rejectTitle = 'Купить билет на поезд'
  })
  const title = p.getByRole('textbox', { name: 'Запись', exact: true })
  if (source === 'composer') {
    await title.fill('Отпуск')
    await p.locator('[data-composer-add]').click()
    await p.getByRole('menuitem', { name: 'Поездка', exact: true }).click()
    await title.press('Enter')
    await title.fill('Следующая мысль')
  } else {
    await p.locator('main header').getByRole('button', { name: host ? 'Действия с записью' : 'Действия со страницей' }).click()
    if (source === 'template') {
      await p.getByText('Шаблоны записей', { exact: true }).click()
      await p.getByRole('button', { name: 'Запись по шаблону «Поездка»' }).click()
      await p.waitForURL(/\/r\//)
    } else {
      await p.getByText(host ? 'Разложить заметку на подпункты' : 'Разложить заметку на записи', { exact: true }).click()
      await p.getByRole('textbox', { name: 'Текст пункта' }).nth(1).fill('Купить билет на поезд')
      await p.locator('[data-distill-apply]').click()
    }
  }
  const retry = p.locator('[data-notice]').getByRole('button', { name: 'Повторить' })
  expect(await shows(retry), 'no recovery action for the refused row')
  const read = () => store(p, (data, id) => data.liveRecords.filter(r => r.pageId === id)
    .map(r => [r.id, r.parentId, r.text]).sort(), pageId)
  const before = await read()
  const parent = source === 'page' ? null : before.find(([, parentId]) => !parentId)?.[0]
  expect(before.length === (parent ? 3 : 2) && (source === 'page' || parent), 'missing or duplicated rows')
  for (const text of ['Забронировать отель', 'Купить билет на поезд']) {
    expect(before.some(([, id, name]) => id === parent && name === text), 'wrong parent or words')
  }
  await retry.click()
  expect(!await store(p, data => data.canReload()), 'failed retry released the reload guard')
  await p.evaluate(() => {
    delete window.__rejectTitle
  })
  await retry.click()
  await retry.waitFor({ state: 'hidden' })
  if (source === 'composer') expect(await title.innerText() === 'Следующая мысль', 'retry replaced the next draft')
  await open(p, path, false)
  expect(JSON.stringify(await read()) === JSON.stringify(before), 'retry lost or recreated a row')
}

async function refusedAddition(p, child) {
  await fillStorage(p)
  await open(p, '/', false)
  const path = await store(p, async (data, child) => {
    const page = data.createPage({ title: 'Подготовка', hasSubitems: true })
    const parent = data.addRecord({ pageId: page.id, text: 'Собрать рюкзак' })
    data.addRecord({ pageId: page.id, parentId: parent.id, text: 'Бутылка воды' })
    await data.flush()
    return child ? '/r/' + parent.id : '/p/' + page.id
  }, child)
  await open(p, path, false)
  const label = child ? 'Подпункт' : 'Новая запись'
  await p.locator('main [data-add-row]').filter({ hasText: label }).first().click()
  const input = p.getByRole('textbox', { name: label, exact: true })
  await p.evaluate(() => {
    window.__rejectTitle = 'Взять билеты'
  })
  await input.fill('Взять билеты')
  await input.press('Enter')
  await input.fill('Проверить маршрут')
  const warning = p.locator('[data-notice]').filter({ hasText: 'Изменения не сохранены' })
  const retry = warning.getByRole('button', { name: 'Повторить' })
  expect(await shows(retry) && await shows(p.getByText('Взять билеты', { exact: true })), 'refused row or warning missing')
  await retry.click()
  expect(!await store(p, data => data.canReload()), 'failed retry allowed reload')
  expect(await input.inputValue() === 'Проверить маршрут', 'retry consumed the next line')
  await input.blur()
  if (child) {
    await p.getByRole('link', { name: 'Подготовка' }).first().click()
    await p.waitForURL(/\/p\//)
    expect(await shows(retry), 'warning lost on leaving the parent')
  }
  await p.evaluate(() => {
    delete window.__rejectTitle
  })
  await retry.click()
  await warning.waitFor({ state: 'hidden' })
  await open(p, path, false)
  for (const text of ['Взять билеты', 'Проверить маршрут']) {
    expect(await shows(p.getByText(text, { exact: true })), 'line missing after reload')
    expect(await store(p, (data, text) => data.liveRecords.filter(r => r.text === text).length === 1, text), 'line duplicated')
  }
}

/** 29: the record open here waits with «Запись изменили в другой вкладке» · «Обновить» */
async function recordWaits(p) {
  await open(p, '/')
  const id = await store(p, data => Object.values(data.records).find(r => r.text === 'Яйца').id)
  await p.goto(new URL(`/r/${id}`, p.url()).href)
  await p.waitForSelector('main')
  const other = await p.context().newPage()
  await other.goto(p.url())
  // The other tab writes only once its record is on screen (its data is loaded)
  await other.getByRole('textbox', { name: 'Текст записи' }).waitFor()
  await store(other, (data, rid) => data.updateRecord(rid, { text: 'Яйца С0' }), id)
  const line = p.getByText('Запись изменили в другой вкладке')
  expect(await shows(line), 'no «Запись изменили в другой вкладке»')
  expect(await p.getByRole('textbox', { name: 'Текст записи' }).inputValue() === 'Яйца', 'the record changed before «Обновить»')
  await p.getByRole('button', { name: 'Обновить' }).click()
  await p.waitForTimeout(300)
  expect(await p.getByRole('textbox', { name: 'Текст записи' }).inputValue() === 'Яйца С0', '«Обновить» did not bring the change')
  expect(!(await line.count()), 'the line stayed after «Обновить»')
  await other.close()
}
