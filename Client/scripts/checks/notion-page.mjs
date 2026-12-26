// Unified Notion-like flexible page, collapsible «Сделано», inline row editors, 1-tap counter, and Notion record view.
import { fillStorage, quietPeer } from './data.mjs'
import { BASE, DESKTOP, MOBILE, expect, open, shows, store } from './lib.mjs'

const rowOf = (p, name) => p.locator('main [data-row-text]').filter({ hasText: name }).first().locator('xpath=ancestor::div[contains(@class,"group/row")][1]')

async function hasFill(control) {
  return control.evaluate(async (el) => {
    await Promise.all(el.getAnimations().map(animation => animation.finished))
    return getComputedStyle(el).backgroundColor !== 'rgba(0, 0, 0, 0)'
  })
}

async function showEmptyCounter(p, name) {
  expect(!await p.getByRole('button', { name: 'Счётчики', exact: true }).count(), 'global counter mode still available')
  await p.locator('[data-page-customize]').click()
  await p.getByRole('button', { name: /^Поля и свойства/ }).click()
  await p.getByRole('button', { name: `Изменить свойство «${name}»` }).click()
  const display = p.getByRole('radiogroup', { name: 'В этом списке' })
  const card = p.getByRole('radiogroup', { name: 'В записях этой страницы' }).getByRole('radio', { checked: true })
  const before = await card.innerText()
  expect(await display.getByRole('radio', { name: 'Если заполнено' }).isChecked(), 'list did not default to filled values')
  await display.getByRole('radio', { name: 'С плюсом' }).click()
  expect(await card.innerText() === before, 'list visibility changed the record card')
  await store(p, data => data.flush())
  await open(p, new URL(p.url()).pathname, false)
  await p.locator('[data-page-customize]').waitFor()
}

async function openShelfOption(p) {
  await open(p, '/', false)
  const id = await store(p, async (data) => {
    const { id: pageId } = data.createPage({ title: 'Чтение', props: [{
      id: 'shelf', name: 'Полка', type: 'select', display: 'always',
      options: [{ id: 'a', name: 'Проза' }, { id: 'b', name: 'Эссе' }]
    }] })
    const rec = data.addRecord({ pageId, text: 'Сборник', values: { shelf: 'a' } })
    await data.flush()
    return rec.id
  })
  await open(p, `/r/${id}`, false)
  await p.getByRole('button', { name: 'Полка: Проза' }).tap()
  await p.getByRole('button', { name: 'Параметры варианта' }).first().tap()
  return id
}

async function openCounterPage(p, layout) {
  await open(p, '/', false)
  const id = await store(p, async (data, layout) => {
    const { id, views } = data.createPage({
      title: 'Мастерская', hasDone: true,
      props: [
        { id: 'boxes', type: 'number', name: 'Коробки' },
        { id: 'sets', type: 'number', name: 'Наборы' },
        { id: 'left', type: 'number', name: 'На складе', normProp: 'norm' },
        { id: 'norm', type: 'number', name: 'Норма 2' }
      ],
      stocks: [{ amountProp: 'left', normProp: 'norm' }]
    })
    data.updateView(id, views[0].id, { layout, groupBy: layout === 'board' ? 'due' : null, shown: layout === 'board' ? ['boxes', 'left'] : ['boxes', 'sets'] })
    data.addRecord({ pageId: id, text: 'Кисти', values: { boxes: 2, sets: 2, left: 1, norm: 3 } })
    data.addRecord({ pageId: id, text: 'Мел' })
    await data.flush()
    return id
  }, layout)
  await open(p, `/p/${id}`, false)
  return id
}

async function selectStockTab(p, name) {
  const tab = p.getByRole('tab', { name, exact: true })
  // Tapping the current tab opens its settings.
  if (await tab.getAttribute('aria-selected') !== 'true') await tab.click()
}

async function checkSectionAdd(add) {
  const box = await add.boundingBox()
  const toggle = add.locator('xpath=ancestor::h3[1]').locator('button[aria-expanded]').first()
  const label = await toggle.evaluate((el) => {
    const rect = el.lastElementChild.getBoundingClientRect()
    return { right: rect.right, center: rect.top + rect.height / 2, size: getComputedStyle(el.children[1]).fontSize }
  })
  const icon = await add.evaluate(el => el.firstElementChild.getBoundingClientRect().width)
  expect(label.size === '13px' && icon === 16, `section label and plus sizes: ${label.size}, ${icon}px`)
  const gap = box.x + box.width / 2 - label.right
  expect(gap >= 16 && gap <= 28 && Math.abs(box.y + box.height / 2 - label.center) < 3,
    `section plus offset from caption: ${gap}px`)
}

// Repeat the same inventory cycle on the demo record. Only a tick in «Купить» is a purchase.
async function stockCycle(p, id, surface) {
  const pageId = await store(p, async (data, { id, surface }) => {
    const apple = data.records[id]
    const { amountProp, buyViewId, stockViewId } = data.pages[apple.pageId].stocks[0]
    const layout = surface === 'record' ? 'list' : surface
    for (const viewId of [buyViewId, stockViewId]) {
      data.updateView(apple.pageId, viewId, { layout, groupBy: layout === 'board' ? 'due' : null })
    }
    data.updateRecord(id, { values: { ...apple.values, [amountProp]: 0.5 } })
    await data.flush()
    return apple.pageId
  }, { id, surface })
  async function check(amount, done) {
    const state = await store(p, (data, id) => {
      const rec = data.records[id]
      const { amountProp, normProp } = data.pages[rec.pageId].stocks[0]
      return [rec.values[amountProp], rec.values[normProp], rec.stockUnits?.[amountProp], rec.done]
    }, id)
    expect(state.join() === [amount, 3, 'кг', done].join(), `${surface}: expected ${amount}/3 кг, done=${done}, got ${state}`)
  }
  const button = name => p.getByRole('button', { name, exact: true })
  const purchase = p.getByRole('checkbox', { name: /«Яблоки»/ })
  async function checkRowFields(visible) {
    if (surface !== 'list' && surface !== 'calendar') return
    const row = rowOf(p, 'Яблоки')
    for (const text of ['2 кг', 'Для пирога']) {
      expect(await row.getByText(text, { exact: true }).isVisible() === visible, `${surface}: expected ${text} visible=${visible}`)
    }
  }
  let firstTone
  async function checkTone(control) {
    await control.waitFor()
    const tone = await control.evaluate((el) => {
      const css = getComputedStyle(el)
      return [css.color, css.backgroundColor].join()
    })
    firstTone ??= tone
    expect(tone === firstTone, `${surface}: crossing the norm changed stock colour`)
  }
  async function inventory(amount) {
    if (surface === 'record') {
      await store(p, data => data.flush())
      await open(p, `/r/${id}`, false)
      await checkTone(button(`Осталось: ${amount} из 3 кг`))
      expect(!await p.getByText('мало', { exact: true }).count(), 'counter labelled a valid amount as low')
      return
    }
    await selectStockTab(p, 'Запасы')
    if (surface === 'board') await p.locator('[data-board-pill="none"][aria-selected="true"]').waitFor()
    if (surface === 'calendar') await button('Свернуть до недели').waitFor()
    if (surface === 'list') await p.locator(`[data-tree-row="${id}"]`).waitFor()
    const row = surface === 'calendar' || surface === 'list' ? rowOf(p, 'Яблоки') : null
    const height = row && (await row.boundingBox()).height
    const control = button(surface === 'table' ? `Осталось: ${amount}/3 кг — Яблоки` : `Осталось ${amount}/3 кг: Яблоки`)
    await checkTone(control)
    if (surface !== 'table') await control.click()
    await checkRowFields(true)
    if (row) expect((await row.boundingBox()).height === height, `${surface}: stock controls moved the next row`)
    expect(!await purchase.count(), `${surface}: inventory has a completion checkbox`)
  }
  async function decrement() {
    if (surface === 'table') {
      await p.getByRole('row').filter({ hasText: 'Яблоки' }).getByRole('button', { name: /Осталось/ }).click()
      const editor = p.getByRole('dialog', { name: 'Запас', exact: true })
      await editor.getByRole('button', { name: 'Уменьшить остаток' }).click()
      await editor.getByRole('button', { name: 'Готово' }).click()
      await editor.waitFor({ state: 'hidden' })
    } else {
      await button(surface === 'record' ? 'Уменьшить «Осталось»' : 'Уменьшить остаток: Яблоки').click()
    }
  }
  async function buy() {
    await store(p, data => data.flush())
    await open(p, `/p/${pageId}`, false)
    await selectStockTab(p, 'Купить')
    await purchase.waitFor()
    await checkRowFields(false)
    expect(!await purchase.isChecked(), `${surface}: purchase still checked`)
  }

  await inventory('0,5')
  await decrement()
  await check(0, false)
  await decrement()
  await check(0, false)
  await buy()
  await purchase.click()
  await purchase.waitFor({ state: 'detached' })
  await check(3, true)
  await inventory('3')
  await decrement()
  await check(2, false)
  await buy()
  await check(2, false)
}

async function openRepeatPage(p, enabled) {
  await open(p, '/', false)
  const fixture = await store(p, async (data, enabled) => {
    const { id, views } = data.createPage({
      title: 'На неделю',
      props: [{ id: 'amount', name: 'Объём', type: 'number', unit: 'л' }, { id: 'skip', name: 'Отложено', type: 'checkbox' }]
    })
    data.updateView(id, views[0].id, {
      shown: ['amount'], filter: [...views[0].filter, { field: 'skip', op: 'empty' }],
      ...(enabled && { repeatDone: true })
    })
    const titles = [
      'Молоко', 'Молоко', 'Яйца', 'Бананы', 'Зубная паста', 'Сыр', 'Хлеб', 'Чай', 'Оливковое масло', 'Кофе в зёрнах',
      'Яблоки', 'Огурцы', 'Творог', 'Гречка', 'Кефир', 'Салфетки', 'Шоколад', 'Лимоны', 'Печенье', 'Морковь',
      'Груши', 'Бумага', 'Спагетти', 'Какао', 'Тыква', 'Конфеты', 'Орехи', 'Батон', 'Фасоль', 'Рис'
    ]
    const now = Date.now()
    const done = titles.map((text, i) => data.addRecord({
      pageId: id, text, done: true, doneAt: now - (i + 1) * 60000,
      note: ['Для кофе', 'Безлактозное'][i] ?? '', values: i < 2 ? { amount: i + 1 } : {}
    }).id)
    // A newer exact match outside this view must be absent from both surfaces.
    data.addRecord({ pageId: id, text: 'Молоко', done: true, doneAt: now, values: { skip: true } })
    for (const text of ['Помидоры', 'Фильтр для воды', 'Корм для кота']) data.addRecord({ pageId: id, text })
    await data.flush()
    return { id, done }
  }, enabled)
  await open(p, `/p/${fixture.id}`, false)
  return fixture
}

const undoRepeat = p => p.locator('[data-notice]').getByRole('button', { name: 'Отменить' })

async function repeatPage(p, desktop) {
  const { id, done } = await openRepeatPage(p, true)
  const press = button => desktop ? button.click() : button.tap()
  const field = p.getByRole('textbox', { name: desktop ? 'Новая запись' : 'Запись', exact: true })
  const draft = () => desktop ? field.inputValue() : field.innerText().then(s => s.trim())
  const hints = p.locator('[data-repeat-suggestions]')
  if (desktop) await p.locator('main [data-add-row]').click()
  await press(field)
  await field.fill('М')
  expect(!await hints.isVisible(), 'one letter showed repeat suggestions')
  await field.fill('Мо')
  await hints.getByText(/Безлактозное/).first().waitFor()
  const matches = hints.locator('[data-repeat-id]')
  expect(await matches.nth(1).getAttribute('data-repeat-id') === done[1], 'wrong second milk')
  const details = await hints.innerText()
  expect(['Для кофе', '1 л', '2 л'].every(s => details.includes(s)), `ambiguous milk suggestions: ${details}`)
  await press(matches.nth(1))
  const restored = p.locator(`[data-tree-row="${done[1]}"]`)
  await restored.waitFor()
  expect(!await draft() && !await hints.isVisible(), 'return left a pending draft')
  expect(await store(p, (data, { id, done }) => {
    const r = data.records[done[1]]
    return data.recordsOf(id).length === 34 && !r.done && r.values.amount === 2 && r.note === 'Безлактозное'
      && data.records[done[0]].done
  }, { id, done }), 'repeat created a copy or changed the wrong milk or its fields')
  await press(undoRepeat(p))
  await restored.waitFor({ state: 'detached' })
  await hints.waitFor()
  expect(await draft() === 'Мо', 'undo lost the draft')
  await press(hints.getByRole('button', { name: 'Скрыть подсказки' }))
  expect(!await hints.isVisible() && await draft() === 'Мо', 'dismissal submitted or cleared the draft')
  await field.fill('Молоко')
  await hints.waitFor()
  expect(await matches.count() === 2, 'filtered match leaked into suggestions')
  await field.press('Enter')
  if (desktop) {
    const home = p.getByRole('textbox', { name: 'Запись', exact: true })
    await home.click() // Blur the page add row.
    await home.fill('Молоко')
    expect(!await hints.isVisible(), 'page suggestions leaked into Home')
    await home.press('Enter')
    expect(await store(p, data => data.recordsOf(data.inbox.id).some(r => r.text === 'Молоко')), 'quick capture followed the page')
  }
  expect(await store(p, (data, { id, done }) => {
    const rows = data.recordsOf(id)
    const milk = rows.filter(r => r.text === 'Молоко' && !r.done)
    return rows.length === 35 && milk.length === 1 && !milk[0].note && !milk[0].values.amount && done.every(key => data.records[key].done)
  }, { id, done }), 'ordinary submit reused a record or created duplicates')

  if (desktop) {
    // The archive sits outside the add form. Its controls must not submit the draft on blur.
    await p.locator('main [data-add-row]').click()
    await field.fill('Мо')
    await hints.waitFor()
    await p.locator('[data-done-toggle]').click()
    await p.locator('[data-done-section] [data-repeat-id]').first().click()
    expect(await store(p, (data, { id, done }) => !data.records[done[0]].done
      && !data.recordsOf(id).some(r => r.text === 'Мо'), { id, done }), 'archive action missed its target or submitted the draft')
    expect(await field.isVisible() && await draft() === 'Мо', 'archive action lost the open draft')
  }
}

export default [
  { id: 'repeat-page-phone', device: MOBILE, run: p => repeatPage(p, false) },
  { id: 'repeat-page-desktop', device: DESKTOP, run: p => repeatPage(p, true) },
  { id: 'repeat-recent', device: MOBILE, run: async (p) => {
    const { id, done } = await openRepeatPage(p, false)
    const section = p.locator('[data-done-section]')
    const toggle = section.locator('[data-done-toggle]')
    const rows = section.locator('[data-repeat-id]')
    async function configure(enabled) {
      await p.locator('[data-page-customize]').tap()
      const option = p.locator('[data-repeat-toggle]')
      expect(await option.getAttribute('aria-checked') === String(!enabled), 'unexpected repeat setting')
      await option.tap()
      await store(p, data => data.flush())
      await open(p, `/p/${id}`, false)
      await toggle.tap()
    }
    expect((await toggle.innerText()).includes('Сделано'), 'recent enabled by default')
    await configure(true)
    await section.locator('[data-repeat-more]').waitFor()
    expect(await rows.count() === 10 && await rows.first().getAttribute('data-repeat-id') === done[0], 'expected ten most recent matches')
    await rows.first().tap()
    const first = p.locator(`[data-tree-row="${done[0]}"]`)
    await first.waitFor()
    await undoRepeat(p).tap()
    await first.waitFor({ state: 'detached' })

    await section.locator('[data-repeat-select]').tap()
    const confirm = p.locator('[data-repeat-confirm]')
    expect(await confirm.isDisabled(), 'empty selection can be restored')
    const selected = [done[1], done[3]]
    for (const key of selected) await section.locator(`[data-repeat-pick="${key}"]`).tap()
    await confirm.tap()
    expect(await store(p, (data, { done, selected }) => done.every(key => data.records[key].done !== selected.includes(key)), { done, selected }),
      'batch restored the wrong records')
    await undoRepeat(p).tap()
    for (const key of selected) await section.locator(`[data-repeat-id="${key}"]`).waitFor()
    expect(await store(p, (data, done) => done.every(key => data.records[key].done), done), 'one undo did not restore the full batch')
    await section.getByRole('button', { name: 'Действия с завершёнными записями' }).tap()
    await p.getByRole('button', { name: 'Очистить все · 30' }).tap()
    await section.waitFor({ state: 'detached' })
    expect(await store(p, (data, id) => data.recordsOf(id).filter(r => r.done).every(r => r.values.skip)
      && data.recordsOf(id).length === 4, id), 'clearing missed hidden rows or included a filtered one')
    await undoRepeat(p).tap()
    await section.locator('[data-repeat-more]').tap()
    expect(await rows.count() === 30 && await rows.last().getAttribute('data-repeat-id') === done.at(-1), 'archive lost records or ignored the filter')

    await p.getByRole('button', { name: 'Найти на странице' }).tap()
    await p.getByRole('textbox', { name: 'Найти на странице' }).fill('а')
    await section.locator('[data-row-text]', { hasText: 'Фасоль' }).waitFor()
    expect(await section.locator('[data-row-text]').count() > 10 && !await rows.count(), 'search kept the recent limit or repeat actions')
    await p.getByRole('button', { name: 'Закрыть поиск' }).tap()
    await configure(false)
    expect(!await rows.count() && await section.locator('[data-row-text]').count() === 30, 'disabling repeat did not restore the full archive')
  } },

  { id: 'np-cut-child', device: MOBILE, run: p => cutNote(p, true) },
  { id: 'np-cut-page', device: MOBILE, run: p => cutNote(p, false) },
  { id: 'np-cut-full', device: MOBILE, run: p => cutNote(p, false, true) },
  { id: 'np-board-start', device: MOBILE, run: async (p) => {
    await open(p, '/', false)
    const inboxId = await store(p, async (data) => {
      const { id, views } = data.inbox
      data.addRecord({ pageId: id, text: 'Подготовить отчёт', due: { date: '2099-01-01' } })
      data.updateView(id, views[0].id, { layout: 'board' })
      await data.flush()
      return id
    })
    await open(p, `/p/${inboxId}`, false)
    const add = p.getByRole('button', { name: 'Добавить свойство', exact: true })
    await add.tap()
    const editor = p.getByRole('dialog', { name: 'Новое свойство', exact: true })
    await editor.waitFor()
    await p.keyboard.press('Escape')
    await editor.waitFor({ state: 'hidden' })
    expect(await store(p, data => !data.inbox.props.length && data.inbox.views[0].groupBy === null), 'opening the board or editor changed the schema or grouping')
    await p.getByRole('button', { name: 'По сроку', exact: true }).tap()
    const card = p.locator('[data-board-col="later"] [data-board-card]', { hasText: 'Подготовить отчёт' })
    await card.waitFor()
    await store(p, data => data.flush())
    await p.reload()
    await card.waitFor()
    expect(await store(p, data => !data.inbox.props.length && data.inbox.views[0].groupBy === 'due'), 'due board did not persist without a new property')

    // The Inbox can create a column property from the empty board, then edit it in settings.
    const settings = p.locator('[data-page-customize]')
    const fields = p.getByRole('button', { name: /^Поля и свойства/ })
    await settings.tap()
    await p.getByRole('button', { name: 'Макет: Доска' }).waitFor()
    expect(!await fields.count(), 'empty Inbox board offers an empty properties sheet')
    await p.keyboard.press('Escape')
    await store(p, data => data.updateView(data.inbox.id, data.inbox.views[0].id, { groupBy: null }))
    await add.tap()
    await editor.getByLabel('Название', { exact: true }).fill('Этап')
    await editor.getByRole('button', { name: 'Вариант', exact: true }).tap()
    await editor.getByLabel('Название варианта').fill('Черновик')
    await editor.getByRole('button', { name: 'Создать' }).tap()
    await p.getByRole('tab', { name: /Черновик/ }).waitFor()
    await settings.tap()
    await p.getByRole('button', { name: 'Группировка: Этап' }).waitFor()
    expect(await fields.isVisible(), 'Inbox lost its only column property in settings')
    await fields.tap()
    const edit = p.getByRole('button', { name: 'Изменить свойство «Этап»' })
    await edit.waitFor()
    expect(!await p.getByText('0 из 0').count() && !await p.getByRole('switch').count(), 'empty counter or redundant column switch')
    await edit.tap()
    await p.getByLabel('Название варианта').fill('Проверка')
    await p.keyboard.press('Escape')
    await edit.waitFor()
    await store(p, data => data.flush())
    await p.reload()
    await p.getByRole('tab', { name: /Проверка/ }).waitFor()
    await settings.tap()
    await fields.tap()
    await edit.tap()
    await p.getByRole('button', { name: 'Удалить свойство' }).tap()
    const undo = p.locator('[data-notice]').getByRole('button', { name: 'Отменить' })
    await undo.waitFor()
    expect(await p.getByRole('button', { name: 'Макет: Доска' }).isVisible() && !await fields.count(), 'deleting the only Inbox property left an empty sheet')
    await undo.tap()
    await fields.tap()
    await edit.waitFor()
  } },

  { id: 'np-board-grouping', device: MOBILE, run: async (p) => {
    await open(p, '/', false)
    const ids = await store(p, async (data) => {
      const { id, views } = data.createPage({ title: 'Планы' })
      const stage = data.addProp(id, { type: 'select', name: 'Этап', options: [{ id: 'draft', name: 'Черновик' }] })
      const team = data.addProp(id, { type: 'select', name: 'Отдел', options: [{ id: 'design', name: 'Дизайн' }, { id: 'dev', name: 'Разработка' }] })
      const rec = data.addRecord({ pageId: id, text: 'Макет', values: { [stage.id]: 'draft', [team.id]: 'design' } })
      data.updateView(id, views[0].id, { layout: 'board' })
      await data.flush()
      return { id, rec: rec.id, stage: stage.id, team: team.id }
    })
    await open(p, `/p/${ids.id}`, false)
    await p.locator('[data-board-col="draft"] [data-board-card]').waitFor()
    await p.locator('[data-page-customize]').tap()
    const group = p.getByRole('button', { name: /^Группировка:/ })
    expect(await group.getAttribute('aria-label') === 'Группировка: Этап', 'settings missed the first select used by the board')
    await group.tap()
    const choices = p.getByRole('radiogroup', { name: 'Группировка' })
    expect(await choices.getByRole('radio', { name: 'Этап', checked: true }).count() === 1, 'fallback field is not checked')
    expect(await choices.getByRole('radio', { name: 'Без групп' }).count() === 0, 'board offers a grouping it cannot show')
    expect(await store(p, (data, id) => data.pages[id].views[0].groupBy === null, ids.id), 'fallback was written on open')
    await choices.getByRole('radio', { name: 'Отдел' }).tap()
    await p.keyboard.press('Escape')
    await group.waitFor()
    await p.keyboard.press('Escape')
    await p.locator('[data-board-col="design"]').getByRole('button', { name: 'В «Разработка»' }).tap()
    await store(p, data => data.flush())
    await p.reload()
    await p.locator('[data-board-col="dev"] [data-board-card]').waitFor()
    expect(await store(p, (data, { id, rec, team, stage }) => {
      const { values } = data.records[rec]
      return data.pages[id].views[0].groupBy === team && values[stage] === 'draft' && values[team] === 'dev'
    }, ids), 'move did not persist on the displayed field alone')
  } },

  { id: 'np-board-fields', device: MOBILE, run: async (p) => {
    await p.clock.setFixedTime(new Date('2026-12-15T12:00:00+03:00'))
    await open(p, '/', false)
    const id = await store(p, async (data) => {
      const { id, views } = data.createPage({ title: 'Переезд' })
      const stage = data.addProp(id, { type: 'select', name: 'Этап', options: [{ id: 'plan', name: 'Планы' }] })
      const owner = data.addProp(id, { type: 'text', name: 'Ответственный' })
      data.updatePage(id, { propOrder: ['due', stage.id, 'note', owner.id] })
      data.addRecord({
        pageId: id, text: 'Заказать машину', values: { [stage.id]: 'plan', [owner.id]: 'Иван' },
        due: { date: '2026-12-15', time: '14:00' }, note: 'Уточнить адрес'
      })
      data.updateView(id, views[0].id, { layout: 'board', shown: [stage.id] })
      await data.flush()
      return id
    })
    await open(p, `/p/${id}`, false)
    const card = p.locator('[data-board-card]')
    await card.getByRole('button', { name: /^Срок:.*14:00/ }).tap()
    await p.locator('[data-date-picker]').waitFor()
    await p.keyboard.press('Escape')
    expect(!await card.getByText('Уточнить адрес').count(), 'board shows the list note')
    const settings = p.locator('[data-page-customize]')
    await settings.tap()
    const fields = p.getByRole('button', { name: /^Поля и свойства/ })
    await fields.tap()
    const stage = p.getByRole('button', { name: 'Изменить свойство «Этап»' })
    await stage.waitFor()
    expect(await p.getByRole('switch').count() === 1, 'board offers switches for fixed fields or the grouping column')
    await p.getByRole('switch', { name: 'Ответственный' }).tap()
    await stage.press('Alt+ArrowDown')
    expect(await store(p, (data, id) => {
      const page = data.pages[id]
      return page.props[0].name === 'Ответственный' && page.propOrder[0] === 'due'
    }, id), 'board reorder used a filtered index in the full property list')
    await p.getByText('1 из 1', { exact: true }).waitFor()
    await store(p, data => data.flush())
    await p.reload()
    await card.getByText('Иван').waitFor()
    await settings.tap()
    await p.getByRole('button', { name: 'Макет: Доска' }).tap()
    await p.getByRole('radio', { name: 'Список' }).tap()
    await p.keyboard.press('Escape')
    await fields.waitFor()
    await p.keyboard.press('Escape')
    const row = rowOf(p, 'Заказать машину')
    await row.getByText('Уточнить адрес').waitFor()
    expect(!await row.getByRole('button', { name: /^Срок:/ }).count() && await row.getByText('Планы').isVisible(), 'list lost its field preferences')
  } },

  { id: 'np-calendar-list-settings', device: MOBILE, run: async (p) => {
    await p.clock.setFixedTime(new Date('2026-12-15T12:00:00+03:00'))
    await open(p, '/', false)
    const id = await store(p, async (data) => {
      const { id, views } = data.createPage({ title: 'Встречи' })
      const room = data.addProp(id, { type: 'select', name: 'Зал', options: [{ id: 'blue', name: 'Синий' }] })
      const size = data.addProp(id, { type: 'number', name: 'Участники' })
      const date = '2026-12-15'
      data.addRecord({ pageId: id, text: 'Обзор', values: { [room.id]: 'blue', [size.id]: 5 }, due: { date, time: '16:00' } })
      data.addRecord({ pageId: id, text: 'План', values: { [room.id]: 'blue', [size.id]: 2 }, due: { date, time: '10:00' } })
      data.updateView(id, views[0].id, { groupBy: room.id, shown: [room.id, 'due'], sortProp: size.id, sortDir: 'desc' })
      await data.flush()
      return id
    })
    await open(p, `/p/${id}`, false)
    const layout = async (name, count) => {
      await p.locator('[data-page-customize]').tap()
      await p.getByRole('button', { name: `Поля и свойства: ${count}` }).waitFor()
      if (name === 'Список') await p.getByRole('button', { name: 'Фильтр: Не сделано' }).waitFor()
      await p.getByRole('button', { name: /^Макет:/ }).tap()
      await p.getByRole('radio', { name }).tap()
      await p.keyboard.press('Escape')
      await p.getByRole('button', { name: `Макет: ${name}` }).waitFor()
      await p.keyboard.press('Escape')
    }
    const sort = p.getByRole('button', { name: 'Участники ↓' })
    const room = rowOf(p, 'Обзор').getByText('Синий')
    const first = p.locator('main [data-row-text]').first()
    await sort.waitFor()
    expect(await first.innerText() === 'Обзор' && !await room.count(), 'list is not sorted and grouped')
    await layout('Календарь', '2 из 3')
    await p.getByRole('button', { name: 'Свернуть до недели' }).waitFor()
    expect(!await sort.count() && await room.isVisible(), 'calendar retained the list sort button or hid the room')
    expect(await first.innerText() === 'План', 'calendar lost time order')
    await p.getByRole('button', { name: 'Фильтр', exact: true }).tap()
    const filter = p.getByRole('dialog', { name: 'Фильтр', exact: true })
    await filter.waitFor()
    expect(!await filter.getByText('Сортировка').count(), 'calendar offers custom sorting')
    await p.keyboard.press('Escape')
    await layout('Список', '3 из 4')
    await sort.waitFor()
    expect(await first.innerText() === 'Обзор' && !await room.count(), 'returning to list lost the property sort or grouping')
  } },

  { id: 'np-open-matching-title', device: DESKTOP, run: async (p) => {
    await open(p, '/', false)
    const { target, source, titleOnly } = await store(p, async (data) => {
      const target = data.createPage({ title: 'Планы' })
      const source = data.createPage({ title: 'Проект' })
      const titleOnly = data.createPage({ title: 'Идеи' })
      data.setBody({ kind: 'page', id: source.id }, { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Моя заметка' }] }] })
      await data.flush()
      return { target: target.id, source: source.id, titleOnly: titleOnly.id }
    })
    const title = p.getByRole('textbox', { name: 'Название страницы', exact: true })
    const openMatch = async () => {
      await title.fill('Планы')
      const previous = await title.elementHandle()
      await p.locator('[data-title-block]').getByRole('button', { name: 'Открыть', exact: true }).click()
      await p.waitForURL(`${BASE}/p/${target}`)
      await p.waitForFunction(el => !el.isConnected, previous)
      await store(p, data => data.flush())
      await p.reload()
      await title.waitFor()
    }
    await open(p, `/p/${source}`, false)
    await p.locator('.page-note').getByText('Моя заметка', { exact: true }).waitFor()
    await openMatch()
    expect(await store(p, (data, id) => data.pages[id]?.body?.content[0].content[0].text === 'Моя заметка', source), 'opening a match lost the renamed page or its note')
    await open(p, `/p/${titleOnly}`, false)
    await openMatch()
    const savedTitle = await store(p, (data, id) => data.pages[id]?.title, titleOnly)
    expect(savedTitle === 'Планы', `opening a match lost a title-only page, got: ${savedTitle}`)

    const create = async () => {
      await p.locator('[data-new-page]').first().click()
      await p.waitForFunction(() => document.activeElement?.getAttribute('aria-label') === 'Название страницы')
      return new URL(p.url()).pathname.split('/').pop()
    }
    const withTrash = await create()
    const trashed = await store(p, (data, pageId) => {
      const rec = data.addRecord({ pageId, text: 'Архив' })
      data.removeRecords([rec.id])
      return rec.id
    }, withTrash)
    await openMatch()
    expect(await store(p, (data, id) => data.records[id]?.deletedAt, trashed), 'opening a match purged a trashed record')

    // The page can change between the click and completed navigation.
    const withRule = await create()
    await store(p, (data, id) => {
      const router = document.querySelector('#__nuxt').__vue_app__.config.globalProperties.$router
      const off = router.beforeEach(() => {
        off()
        data.setBody({ kind: 'page', id }, { type: 'doc', content: [{ type: 'horizontalRule' }] })
      })
    }, withRule)
    await openMatch()
    expect(await store(p, (data, id) => data.pages[id]?.body?.content[0].type === 'horizontalRule', withRule), 'opening a match lost a non-text note')

    const draft = await create()
    await openMatch()
    expect(await store(p, (data, id) => !data.pages[id], draft), 'empty new page left behind after opening a match')
  } },

  { id: 'np-starter-guard', device: MOBILE, run: async (p) => {
    await open(p, '/', false)
    const id = await store(p, async (data) => {
      const page = data.createPage({ title: 'Чтение' })
      await data.flush()
      return page.id
    })
    await open(p, `/p/${id}`, false)
    const starters = p.locator('[data-starters]')
    await starters.waitFor()
    expect(await starters.getByRole('button').count() === 4, 'a page title alone hid starter actions')
    expect(!await p.locator('[data-page-bar]').count(), 'a fresh page still has an empty toolbar')
    await p.locator('.page-note [data-placeholder="Заметка к странице"]').waitFor({ state: 'attached' })
    await p.locator('[aria-placeholder="Добавить в список…"]').first().waitFor()
    const search = p.getByRole('button', { name: 'Найти на странице' })
    expect(!await search.count(), 'a fresh page offered search before there was anything to find')
    const views = await store(p, (data, id) => data.pages[id].views, id)
    for (const change of [{ named: true, name: 'Романы' }, { dues: ['today'] }, { sort: 'name' }, { shown: [] }]) {
      await store(p, (data, { id, views, change }) => {
        data.updatePage(id, { views: [{ ...views[0], ...change }, views[1]] })
      }, { id, views, change })
      expect(!await starters.count(), `starters could overwrite ${JSON.stringify(change)}`)
      expect(await search.isVisible(), 'an empty configured view lost search')
    }
    await store(p, (data, { id, views }) => {
      data.updatePage(id, { views })
      data.setBody({ kind: 'page', id }, { type: 'doc', content: [{ type: 'horizontalRule' }] })
    }, { id, views })
    expect(!await starters.count(), 'starters could overwrite a divider')
    await store(p, (data, id) => data.setBody({ kind: 'page', id }, null), id)
    await starters.waitFor()
    await p.getByRole('button', { name: 'Действия со страницей' }).tap()
    await p.getByRole('button', { name: 'Настройки страницы', exact: true }).tap()
    await p.getByRole('dialog').getByRole('button', { name: 'Новый вид' }).tap()
    await p.getByRole('dialog', { name: 'Новый вид' }).getByRole('button', { name: 'Список' }).tap()
    const second = p.getByRole('tab', { name: 'Список 2' })
    await second.waitFor()
    expect(!await starters.count(), 'second list still allows replacing all views')
    await store(p, data => data.flush())
    await p.reload()
    await second.waitFor()
    expect(!await starters.count() && await p.getByRole('textbox', { name: 'Запись', exact: true }).isVisible(),
      'reopening a configured list restored starters or lost capture')

    // Leaving an untitled page should only discard a pristine list, never a configured one.
    for (const configured of [true, false]) {
      const empty = await store(p, async (data, configured) => {
        const page = data.createPage()
        if (configured) data.updateView(page.id, page.views[0].id, { sort: 'name' })
        await data.flush()
        return page.id
      }, configured)
      await open(p, `/p/${empty}`, false)
      await p.getByRole('link', { name: 'Главная' }).first().tap()
      await p.locator('[data-home]').first().waitFor()
      const saved = await store(p, (data, id) => data.pages[id]?.views[0].sort, empty)
      expect(saved === (configured ? 'name' : undefined), `wrong untitled page cleanup, configured=${configured}`)
    }
  } },

  { id: 'np-untitled-note-back', device: MOBILE, run: async (p) => {
    await open(p, '/', false)
    await p.locator('[data-new-page]').first().tap()
    const note = p.locator('.page-note .ProseMirror[contenteditable="true"]')
    await note.tap()
    const path = new URL(p.url()).pathname
    // Go back before the editor's debounced save. A tap outside would flush it.
    await p.keyboard.insertText('Сохранить первую мысль')
    await p.goBack()
    await p.locator('[data-home]').first().waitFor()
    await store(p, data => data.flush())
    await open(p, path, false)
    expect(await shows(p.locator('.page-note').getByText('Сохранить первую мысль')), 'Back discarded the pending page note')
  } },

  { id: 'np-narrow-inbox-tabs', device: { ...MOBILE, viewport: { width: 320, height: 680 } }, run: async (p) => {
    await open(p, '/', false)
    const id = await store(p, async (data) => {
      const { id, views } = data.inbox
      data.addRecord({ pageId: id, text: 'Билеты' })
      data.addRecord({ pageId: id, text: 'Взять вещи' })
      data.updatePage(id, { views: [...views, { ...views[0], id: 'v2', name: 'Список 2' }] })
      await data.flush()
      return id
    })
    await open(p, `/p/${id}`, false)
    const bar = p.locator('[data-page-bar]')
    // Measure before a Playwright action can scroll the selected tab into view for us.
    async function visibleTab(name) {
      const tab = bar.getByRole('tab', { selected: true, name, exact: true })
      expect(await tab.evaluate((el) => {
        const strip = el.closest('[role="tablist"]').getBoundingClientRect()
        const box = el.getBoundingClientRect()
        return box.left >= strip.left - 1 && box.right <= strip.right + 1
      }), `selected tab outside the strip: ${name}`)
    }
    await visibleTab('Список')
    const add = bar.getByRole('button', { name: 'Новый вид' })
    const search = bar.getByRole('button', { name: 'Найти на странице' })
    for (const button of [add, search, bar.getByRole('button', { name: /Фильтр/ }), bar.locator('[data-page-customize]')]) {
      const box = await button.boundingBox()
      expect(box.width >= 44 && box.height >= 44, 'a toolbar tap target shrank')
    }
    await add.tap()
    await p.getByRole('dialog', { name: 'Новый вид' }).getByRole('button', { name: 'Таблица' }).tap()
    await visibleTab('Таблица')
    await search.tap()
    await bar.getByRole('button', { name: 'Закрыть поиск' }).tap()
    await visibleTab('Таблица')
    await bar.locator('[data-page-customize]').tap()
    await p.getByRole('dialog').getByRole('button', { name: 'Удалить вид' }).tap()
    await visibleTab('Список')
    await p.locator('[data-notice]').getByRole('button', { name: 'Отменить' }).tap()
    await visibleTab('Таблица')
    await p.locator('[data-inbox-triage-btn]').tap()
    await p.locator('[data-inbox-triage]').waitFor()
  } },

  // 1. Single-view pages hide redundant tab chrome («Список» / «Сделано») and offer one compact «Настройки страницы» hub
  { id: 'np-1-single-view-clean', device: MOBILE, run: async (p) => {
    await open(p, '/', true)
    await p.locator('[data-home] [data-name]', { hasText: /^Идеи$/ }).first().click()
    await p.locator('[data-page-bar]').waitFor()
    expect(!(await p.locator('[data-page-bar] [role="tablist"]').count()), 'single-view page still renders forced tablist')
    const custBtn = p.locator('[data-page-customize]')
    expect(await custBtn.isVisible(), 'unified customize button missing')
    expect((await custBtn.innerText()).trim() === '', `customize control should be icon-only, got: ${await custBtn.innerText()}`)
    const custBox = await custBtn.boundingBox()
    expect(!!custBox && custBox.x > 250, `customize icon should sit on the right side: ${JSON.stringify(custBox)}`)
    await custBtn.click()
    const sheet = p.getByRole('dialog', { name: 'Настройки страницы', exact: true })
    await sheet.waitFor()
    expect(await sheet.getByRole('button', { name: /Поля и свойства/ }).isVisible(), 'unified properties drill-down missing')
    expect(await sheet.getByRole('button', { name: /Параметры страницы/ }).isVisible(), 'page options drill-down missing')
    // Drill into «Макет» and switch directly to Table
    await sheet.getByRole('button', { name: /Макет/ }).click()
    const layoutSheet = p.getByRole('dialog', { name: 'Макет', exact: true })
    await layoutSheet.waitFor()
    await layoutSheet.getByRole('radio', { name: 'Таблица' }).click()
    await p.keyboard.press('Escape')
    await p.keyboard.press('Escape')
    await p.locator('[data-phone-table]').waitFor()
  } },

  { id: 'np-option-peer-edit', device: MOBILE, run: async (p) => {
    const id = await openShelfOption(p)
    const peer = await quietPeer(p)
    await store(peer, async (data, id) => {
      data.updateRecord(id, { text: 'Новый сборник', values: { shelf: 'b' } })
      await data.flush()
    }, id)
    expect(await store(p, (data, id) => !(id in data.waiting) && data.records[id].values.shelf === 'a', id), 'peer edit was not delayed')
    const remove = p.getByRole('button', { name: 'Удалить вариант «Проза»' })
    await remove.tap()
    const notice = p.locator('[data-notice]')
    await notice.waitFor()
    const undo = notice.getByRole('button', { name: 'Отменить' })
    expect(!await undo.count(), 'a stale option deletion reported success')
    expect(/обновите/i.test(await notice.innerText()), 'missing instructions to refresh the open card')
    await open(peer, '/', false)
    expect(await store(peer, (data, id) => {
      const rec = data.records[id]
      return rec.text === 'Новый сборник' && rec.values.shelf === 'b' && data.pages[rec.pageId].props[0].options.length === 2
    }, id), 'a stale deletion changed the page or the peer edit')
    await p.keyboard.press('Escape')
    await p.getByRole('button', { name: 'Обновить', exact: true }).tap()
    await p.getByRole('button', { name: 'Полка: Эссе' }).tap()
    await p.getByRole('button', { name: 'Параметры варианта' }).first().tap()
    await remove.tap()
    await undo.waitFor()
    const option = p.getByText('Проза', { exact: true })
    expect(!await option.count(), 'retry did not remove the option')
    await undo.tap()
    await option.waitFor()
    await open(p, `/r/${id}`, false)
    await p.getByRole('button', { name: 'Полка: Эссе' }).tap()
    expect(await shows(option), 'retry and undo did not restore the option')
  } },

  { id: 'np-option-undo-after-choice', device: MOBILE, run: async (p) => {
    const id = await openShelfOption(p)
    const name = p.getByRole('textbox', { name: 'Название варианта' })
    expect(await name.evaluate(el => document.activeElement === el), 'the active option did not receive focus')
    // A rename can arrive while the editor is focused but untouched.
    await store(p, (data, id) => {
      const { pageId } = data.records[id]
      const options = data.pages[pageId].props[0].options
      data.updateProp(pageId, 'shelf', { options: options.map(o => o.id === 'a' ? { ...o, name: 'Романы' } : o) })
    }, id)
    await name.blur()
    expect(await name.inputValue() === 'Романы', 'leaving an untouched field reverted a rename')
    await name.fill('Проза')
    await name.blur()
    await p.getByRole('button', { name: 'Удалить вариант «Проза»' }).tap()
    await p.getByText('Эссе', { exact: true }).tap()
    const notice = p.locator('[data-notice]')
    await notice.getByRole('button', { name: 'Отменить' }).tap()
    expect(await shows(notice.filter({ hasText: 'Есть новые правки' })), 'missing partial undo notice')
    await open(p, `/r/${id}`, false)
    await p.getByRole('button', { name: 'Полка: Эссе' }).tap()
    expect(await shows(p.getByText('Проза', { exact: true })), 'undo did not restore the option')
  } },

  { id: 'np-source-layout-name', device: MOBILE, run: async (p) => {
    await open(p, '/', true)
    await p.locator('[data-home] [data-name]', { hasText: /^Идеи$/ }).first().tap()
    await p.locator('[data-page-customize]').tap()
    await p.getByRole('dialog').getByRole('button', { name: 'Новый вид' }).tap()
    await p.getByRole('dialog', { name: 'Новый вид' }).getByRole('button', { name: 'Таблица' }).tap()
    const active = p.locator('[data-page-bar] [role="tab"][aria-selected="true"]')
    await p.locator('[data-phone-table]').waitFor()
    await active.tap()
    await p.getByRole('button', { name: /^Источник записей/ }).tap()
    await p.getByRole('radio', { name: 'Все страницы' }).tap()
    const notice = p.locator('[data-notice]')
    await notice.waitFor()
    expect(await active.innerText() === 'Список 2', 'collecting list kept the table title or duplicated the first list')
    expect((await notice.innerText()).includes('«Список 2»'), 'source notice names the wrong view')
    await notice.getByRole('button', { name: 'Отменить' }).tap()
    await p.getByRole('radio', { name: 'Эта страница', checked: true }).waitFor()
    await p.locator('[data-phone-table]').waitFor()
    expect(await active.innerText() === 'Таблица', 'source undo lost the original tab name')

    // Undo the source after a later layout choice. Keep Calendar, but never collect into a Board.
    const back = p.getByRole('dialog').getByRole('button', { name: 'Назад', exact: true })
    async function changeThenUndo(source, layout, restoredSource) {
      await p.getByRole('radio', { name: source }).tap()
      await back.tap()
      await p.getByRole('button', { name: /^Макет:/ }).tap()
      await p.getByRole('radio', { name: layout }).tap()
      expect(await active.innerText() === layout, `did not switch to ${layout}`)
      await notice.getByRole('button', { name: 'Отменить' }).tap()
      expect(await p.getByRole('radio', { name: 'Календарь' }).isChecked(), `source undo after ${layout} lost Calendar`)
      expect(await active.innerText() === 'Календарь', `source undo kept the wrong title after ${layout}`)
      await back.tap()
      await p.getByRole('button', { name: `Источник записей: ${restoredSource}` }).tap()
    }
    await changeThenUndo('Все страницы', 'Календарь', 'Эта страница')
    await p.getByRole('radio', { name: 'Все страницы' }).tap()
    await changeThenUndo('Эта страница', 'Доска', 'Все страницы')
  } },

  // 2. Completed items fold into collapsible «Сделано» / «Куплено» at the bottom instead of a permanent tab
  { id: 'np-2-collapsible-done', device: MOBILE, run: async (p) => {
    await open(p, '/', false)
    await p.locator('[data-home] [data-name]', { hasText: /^Быстрый старт$/ }).first().click()
    await p.locator('[data-row-text]').first().waitFor()
    expect(!(await p.locator('[data-done-section]').count()), 'done section shown before any item is ticked')
    const firstRow = rowOf(p, 'Добавьте «Купить лимон»')
    await firstRow.getByRole('checkbox').first().click()
    await p.waitForTimeout(1750)
    const section = p.locator('[data-done-section]')
    await section.waitFor()
    const toggle = p.locator('[data-done-toggle]')
    expect((await toggle.innerText()).includes('Сделано') && (await toggle.innerText()).includes('1'), `unexpected done toggle: ${await toggle.innerText()}`)
    expect(await toggle.getAttribute('aria-expanded') === 'false', 'done section should start collapsed')
    await toggle.click()
    expect(await toggle.getAttribute('aria-expanded') === 'true', 'done section did not expand')
    expect(await section.getByRole('button', { name: 'Очистить' }).isVisible(), 'clear button missing when expanded')
    expect(await section.locator('[data-row-text]', { hasText: 'Добавьте «Купить лимон»' }).isVisible(), 'ticked record missing inside expanded done section')
  } },

  // 3. Multi-view pages show clean tabs (without «Куплено» tab); adding/removing views toggles tab strip automatically
  { id: 'np-3-multi-view-tabs', device: DESKTOP, run: async (p) => {
    await open(p, '/', true)
    await p.locator('[data-home] [data-name]', { hasText: /^Покупки$/ }).first().click()
    const tabs = p.locator('[data-page-bar] [role="tab"]')
    await tabs.first().waitFor()
    const names = await tabs.allInnerTexts()
    expect(names.join(',') === 'Купить,Запасы', `Покупки tabs should exclude Куплено: ${names.join(',')}`)
    // Bought items live in collapsible «Куплено» footer at the bottom of «Купить»
    expect(await p.locator('[data-done-toggle]').innerText(), 'Куплено collapsible footer missing')
    expect((await p.locator('[data-done-toggle]').innerText()).includes('Куплено'), 'footer should be labelled Куплено')

    // Adding a second view on a single-view page reveals tabs; deleting it hides tabs again
    await p.locator('[data-home] [data-name]', { hasText: /^Идеи$/ }).first().click()
    await p.waitForFunction(() => (document.querySelector('main [aria-label="Название страницы"]')?.value ?? '') === 'Идеи')
    await p.locator('[data-page-bar]').waitFor()
    expect(!(await p.locator('[data-page-bar] [role="tablist"]').count()), 'Идеи should not show tabs with 1 view')
    await p.locator('[data-page-customize]').click()
    const pop = p.getByRole('dialog', { name: 'Настройки страницы', exact: true })
    await pop.getByRole('button', { name: 'Новый вид' }).click()
    await p.getByRole('dialog', { name: 'Новый вид', exact: true }).getByRole('button', { name: /Таблица/ }).click()
    await p.locator('[data-page-bar] [role="tab"]').first().waitFor()
    expect(await p.locator('[data-page-bar] [role="tab"]').count() === 2, 'adding a second view did not reveal 2 tabs')
    await p.locator('[data-page-customize]').click()
    await p.getByRole('dialog', { name: 'Настройки страницы', exact: true }).getByRole('button', { name: 'Удалить вид' }).click()
    await p.waitForTimeout(150)
    expect(!(await p.locator('[data-page-bar] [role="tablist"]').count()), 'deleting second view did not hide tablist')
  } },

  { id: 'np-inline-link', device: MOBILE, run: async (p) => {
    await open(p, '/', false)
    const id = await store(p, async (data) => {
      const page = data.createPage({ title: 'Книги', props: [{ id: 'url', type: 'url', name: 'Адрес' }] })
      data.updateView(page.id, page.views[0].id, { shown: ['url'] })
      data.addRecord({ pageId: page.id, text: 'Книга', values: { url: 'ftp://example.org' } })
      await data.flush()
      return page.id
    })
    await open(p, `/p/${id}`, false)
    await p.getByRole('button', { name: /^Адрес:/ }).tap()
    const form = p.getByRole('dialog')
    await form.getByRole('textbox').fill('example.org/Read')
    await form.getByRole('button', { name: 'Готово' }).tap()
    await form.waitFor({ state: 'hidden' })
    await store(p, data => data.flush())
    await open(p, `/p/${id}`, false)
    const link = p.getByRole('link', { name: /^Адрес:/ })
    expect(await link.getAttribute('href') === 'https://example.org/Read', 'bare link did not survive inline editing')
  } },

  // 4. Inline row editing for Select options and Due dates without leaving the list
  { id: 'np-4-inline-row-edit', device: MOBILE, run: async (p) => {
    await open(p, '/', true)
    await p.locator('[data-home] [data-name]', { hasText: /^Цели$/ }).first().click()
    const goalRow = rowOf(p, 'Полумарафон к маю')
    await goalRow.waitFor()
    const beforePath = new URL(p.url()).pathname
    await goalRow.locator('[data-inline-prop]').first().click()
    const sheet = p.getByRole('dialog', { name: 'Статус', exact: true })
    await sheet.waitFor()
    await sheet.getByRole('button', { name: 'Достигнута' }).click()
    await p.waitForTimeout(150)
    expect(new URL(p.url()).pathname === beforePath, 'inline select edit navigated away from page')
    expect((await goalRow.innerText()).includes('Достигнута'), 'row did not update select option inline')
  } },

  // 5. Effortless 1-tap −/+ counter on quantities, uncounted shopping items, and direct StockEditor from row
  { id: 'np-5-counter-and-stock', device: MOBILE, run: async (p) => {
    await open(p, '/', true)
    await p.locator('[data-home] [data-name]', { hasText: /^Покупки$/ }).first().click()
    const milkRow = rowOf(p, 'Молоко')
    await milkRow.waitFor()
    // An existing two-view page can opt in without losing its custom inventory view.
    const section = p.locator('section[aria-label="Запасы"]')
    expect(!await section.count(), 'changed a legacy view before opt-in')
    await p.locator('[data-page-customize]').tap()
    await p.getByRole('switch', { name: 'Раздел «Запасы»' }).tap()
    await p.keyboard.press('Escape')
    await p.getByRole('dialog').waitFor({ state: 'hidden' })
    await section.getByText('Макароны', { exact: true }).waitFor()
    expect(await p.getByRole('tab', { name: 'Запасы' }).isVisible()
      && await section.getByText('Яблоки', { exact: true }).count() === 1
      && !await section.getByText('Молоко', { exact: true }).count(), 'wrong section membership or missing legacy tab')
    const milkHeight = (await milkRow.boundingBox()).height
    expect(!(await milkRow.getByText('Количество', { exact: true }).count()), 'property name visible at rest')
    expect(!await hasFill(milkRow.locator('[data-row-qty]')), 'quantity has a resting fill')
    // Tap existing «2 л» chip → inline stepper → tap + → «3 л»
    await milkRow.locator('[data-row-qty]').click()
    expect(await milkRow.getByText('Количество', { exact: true }).isVisible(), 'quantity property label missing')
    expect((await milkRow.boundingBox()).height === milkHeight, 'quantity stepper changed row height')
    expect(!await hasFill(milkRow.getByRole('button', { name: 'Изменить количество: Молоко' })), 'open quantity has a persistent fill')
    await milkRow.getByRole('button', { name: /Больше: Молоко/ }).click()
    await p.waitForTimeout(150)
    expect((await milkRow.locator('[data-row-qty]').innerText()).trim() === '3 л', `expected 3 л, got ${await milkRow.locator('[data-row-qty]').innerText()}`)

    // A bare value follows the property unit even after stepping. Explicit units stay intact.
    const breadRow = rowOf(p, 'Хлеб')
    expect(!await breadRow.locator('[data-row-count-start]').count(), 'empty list counter visible at rest')
    await showEmptyCounter(p, 'Количество')
    expect(!await milkRow.locator('[data-counter-open]').count(), 'view setting expanded all filled counters')
    const applesRow = rowOf(p, 'Яблоки')
    const stock = applesRow.getByRole('button', { name: 'Осталось 0/3 шт: Яблоки' })
    const increase = applesRow.getByRole('button', { name: 'Больше: Яблоки' })
    await p.setViewportSize({ width: 320, height: 844 })
    expect(await p.getByRole('tablist', { name: 'Виды' }).evaluate(strip => strip.scrollWidth <= strip.clientWidth + 1),
      'Купить and Запасы should fit together at 320px')
    await applesRow.scrollIntoViewIfNeeded()
    expect(await stock.isVisible() && !await section.locator('[data-row-count-start]').count(),
      'stock, including zero, must suppress the extra quantity starter')
    expect(!await hasFill(stock), 'stock has a resting fill')
    // An explicitly filled second property stays visible and interactive.
    await store(p, (data) => {
      const rec = data.liveRecords.find(r => r.text === 'Яблоки')
      data.updateRecord(rec.id, { values: { ...rec.values, [data.pages[rec.pageId].quantityPropId]: '0' } })
    })
    await applesRow.locator('[data-row-qty]').tap()
    for (const control of [applesRow.getByRole('button', { name: 'Меньше: Яблоки' }), increase, stock]) {
      const box = await control.boundingBox()
      expect(box && box.x >= 0 && box.x + box.width <= 320, 'quantity and stock controls do not fit at 320px')
    }
    await increase.tap()
    expect(await applesRow.locator('[data-row-qty]').innerText() === '1' && await stock.isVisible(), 'quantity step changed the stock')
    await p.setViewportSize(MOBILE.viewport)
    await breadRow.locator('[data-row-count-start]').tap()
    expect(!await increase.count(), 'previous counter stayed open')
    expect(await breadRow.locator('[data-row-qty]').innerText() === '—' && await store(p, (data) => {
      const rec = data.liveRecords.find(r => r.text === 'Хлеб')
      return !(data.pages[rec.pageId].quantityPropId in rec.values)
    }), 'opening the plus wrote a value')
    await breadRow.getByRole('button', { name: 'Больше: Хлеб' }).tap()
    expect(await breadRow.locator('[data-row-qty]').innerText() === '1', 'starter invented a unit')
    await p.locator('[data-page-customize]').tap()
    await p.getByRole('button', { name: /^Поля и свойства/ }).tap()
    await p.getByRole('button', { name: 'Изменить свойство «Количество»' }).tap()
    const display = p.getByRole('radiogroup', { name: 'В этом списке' })
    expect(await display.getByRole('radio', { name: 'С плюсом' }).isChecked(), 'lost the list setting on reload')
    await display.getByRole('radio', { name: 'Если заполнено' }).tap()
    await p.getByLabel('Единица измерения').fill('分钟')
    await p.getByLabel('Единица измерения').blur()
    await store(p, data => data.flush())
    await p.reload()
    await breadRow.getByRole('button', { name: 'Количество 1 分钟: Хлеб' }).tap()
    expect(!await p.locator('main [data-row-count-start]').count(), 'empty plus stayed after switching back to compact')
    await breadRow.getByRole('button', { name: 'Больше: Хлеб' }).tap()
    expect(await breadRow.locator('[data-row-qty]').innerText() === '2 分钟', 'missing configured unit')
    expect(await milkRow.locator('[data-row-qty]').innerText() === '3 л', 'property replaced a manual unit')
    expect(await store(p, (data) => {
      const rec = data.liveRecords.find(r => r.text === 'Хлеб')
      return rec.values[data.pages[rec.pageId].quantityPropId] === '2'
    }), 'stepping wrote a property unit into the record')

    // Tap tracked stock «Яблоки» (0/3) → expand → tap center value → opens StockEditor right from list
    await applesRow.locator('[data-row-qty]').tap()
    expect(await increase.isVisible(), 'filled quantity no longer interactive beside stock in compact mode')
    await stock.click()
    expect(!await increase.count(), 'tapping stock left the quantity editor open')
    const center = applesRow.getByRole('button', { name: /Настроить остаток и норму: Яблоки/ })
    expect(await center.getByText('Осталось', { exact: true }).isVisible(), 'stock property label missing')
    expect(!await hasFill(center), 'open stock has a persistent fill')
    await applesRow.getByRole('button', { name: /Увеличить остаток: Яблоки/ }).click()
    expect((await center.innerText()).includes('1/3 шт'), 'stock step changed the norm or lost its unit')
    await center.click()
    const editor = p.getByRole('dialog', { name: 'Запас', exact: true })
    await editor.waitFor()
    expect(await editor.getByLabel('Единица', { exact: true }).getAttribute('placeholder') === 'шт', 'stock editor lost its property unit')
    await editor.getByRole('button', { name: 'Отмена' }).click()
  } },

  { id: 'np-stock-section', device: { ...MOBILE, viewport: { width: 320, height: 844 } }, run: async (p) => {
    await open(p, '/', false)
    const id = await store(p, async (data) => {
      const page = data.createPage({ title: 'Палитра' })
      await data.flush()
      return page.id
    })
    await open(p, `/p/${id}`, false)
    const settings = p.locator('[data-page-customize]')
    const dialog = p.getByRole('dialog')
    const section = p.locator('section[aria-label="Запасы"]')
    const toggle = dialog.getByRole('switch', { name: 'Раздел «Запасы»' })
    await settings.tap()
    await dialog.getByRole('button', { name: /^Параметры страницы/ }).tap()
    await dialog.getByRole('button', { name: 'Включить запасы' }).tap()
    await dialog.getByRole('button', { name: 'Включить', exact: true }).tap()
    await dialog.getByRole('button', { name: 'Добавить вид «Запасы»' }).waitFor()
    await dialog.getByRole('button', { name: 'Назад', exact: true }).tap()
    expect(await toggle.isChecked(), 'new stock setup did not enable the section')
    await toggle.tap()
    await p.keyboard.press('Escape')
    await dialog.waitFor({ state: 'hidden' })
    expect(!await section.count() && !await p.getByRole('tab', { name: 'Запасы' }).count(), 'section stayed visible or setup created an extra tab')
    await settings.tap()
    await toggle.tap()
    await p.keyboard.press('Escape')
    await dialog.waitFor({ state: 'hidden' })

    const add = section.getByRole('button', { name: 'Добавить запас', exact: true })
    const form = p.locator('[data-section-form]')
    const name = form.getByLabel('Название')
    const submit = form.getByRole('button', { name: 'Добавить', exact: true })
    await checkSectionAdd(add)
    await add.tap()
    await name.fill('Проба')
    await form.getByRole('button', { name: 'Отмена' }).tap()
    await form.waitFor({ state: 'hidden' })
    expect(await store(p, (data, id) => !data.recordsOf(id).length, id), 'cancel created a record')
    await add.tap()
    expect(!await name.inputValue() && await form.getByLabel('Осталось').inputValue() === '0'
      && await form.getByLabel('Норма').inputValue() === '1' && !await form.getByLabel('Единица').inputValue(), 'wrong new stock defaults')
    await name.fill('Акрил')
    await form.getByLabel('Осталось').fill('8')
    await form.getByLabel('Норма').fill('6')
    await form.getByLabel('Единица').fill('ml')
    await submit.tap()
    await section.getByText('8/6 ml', { exact: true }).waitFor()
    await section.locator('h3 button[aria-expanded="true"]').tap()
    const rows = section.locator('[data-row-text]')
    await rows.waitFor({ state: 'hidden' })
    await add.tap()
    await name.fill('Гуашь')
    await submit.tap()
    await section.getByText('0/1', { exact: true }).waitFor()
    expect((await rows.allInnerTexts()).join() === 'Гуашь,Акрил', 'new low stock did not move above full stock')
    expect(!await rowOf(p, 'Акрил').getByRole('checkbox').count(), 'full stock has a completion action')
    const beforeFold = await add.boundingBox()
    await section.locator('h3 button[aria-expanded="true"]').tap()
    await section.getByText('Пополнить 1', { exact: true }).waitFor()
    expect((await add.boundingBox()).x === beforeFold.x, 'folding moved the section add button')
    await section.locator('h3 button[aria-expanded="false"]').tap()
    await rows.first().waitFor()

    await p.getByRole('button', { name: 'Действия со страницей' }).tap()
    await p.getByText('Выбрать записи', { exact: true }).tap()
    await p.locator('[data-bulk-bar]').waitFor()
    await rows.filter({ hasText: 'Акрил' }).tap()
    await p.locator('[data-bulk-bar]').getByText('Выбрано: 1').waitFor()
    expect(!await p.locator('[data-bulk-done]').count(), 'bulk completion offered for full stock')
    await p.locator('[data-bulk-toggle-all]').tap()
    await p.locator('[data-bulk-done]').tap()
    await store(p, data => data.flush())
    await p.reload()
    await section.getByText('1/1', { exact: true }).waitFor()
    await section.getByText('8/6 ml', { exact: true }).waitFor()
    expect((await rows.allInnerTexts()).join() === 'Акрил,Гуашь', 'refill did not restore manual order within full stock')
    expect(!await section.getByRole('checkbox').count() && !await p.locator('[data-done-section]').count(), 'inventory treated as completed tasks')
    expect(await rows.evaluateAll(els => els.every(el => !getComputedStyle(el.firstElementChild).textDecorationLine.includes('line-through'))),
      'full stock is struck through')
    expect(await store(p, (data, id) => {
      const records = data.recordsOf(id)
      const { amountProp, normProp } = data.pages[id].stocks[0]
      const full = records.find(r => r.text === 'Акрил')
      return records.length === 2 && records.find(r => r.text === 'Гуашь').done && !full.done
        && full.values[amountProp] === 8 && full.values[normProp] === 6 && full.stockUnits[amountProp] === 'ml'
    }, id), 'bulk refill changed full inventory')
  } },

  { id: 'np-group-counters', device: DESKTOP, run: async (p) => {
    await open(p, '/', false)
    const id = await store(p, async (data) => {
      const { id, views } = data.createPage({ title: 'Киносъёмка', props: [
        { id: 'shift', name: 'Смена', type: 'select', options: [{ id: 'day', name: 'День' }, { id: 'night', name: 'Ночь' }] },
        { id: 'frames', name: 'Кадры', type: 'number', display: 'always' },
        { id: 'takes', name: 'Дубли', type: 'number', display: 'always' },
        { id: 'left', name: 'Осталось', type: 'number', normProp: 'norm' },
        { id: 'norm', name: 'Норма', type: 'number' }
      ] })
      const pair = { amountProp: 'left', normProp: 'norm' }
      data.updatePage(id, { stocks: [{ ...pair, buyViewId: views[0].id }] })
      data.updateView(id, views[0].id, { groupBy: 'shift', shown: ['frames', 'takes', 'shift', 'left'], stock: { ...pair, mode: 'buy', section: true } })
      data.addRecord({ pageId: id, text: 'Мост', values: { shift: 'day', frames: 4 } })
      data.addRecord({ pageId: id, text: 'Плёнка', values: { shift: 'day', left: 0, norm: 3 } })
      await data.flush()
      return id
    })
    await open(p, `/p/${id}`, false)
    const button = name => p.getByRole('button', { name, exact: true })
    const form = p.locator('[data-section-form]')
    async function add(text, group) {
      await form.getByLabel('Название').fill(text)
      await form.getByRole('button', { name: 'Добавить', exact: true }).click()
      await form.waitFor({ state: 'detached' })
      await p.locator(`section[aria-label="${group}"] [data-row-text]`, { hasText: text }).waitFor()
    }
    const frames = button('Кадры: 4 — Мост')
    const bounds = await frames.boundingBox()
    expect(!await hasFill(frames), 'number has a resting fill')
    await frames.hover()
    expect(await hasFill(frames), 'number lost hover feedback')
    await rowOf(p, 'Мост').locator('[data-row-text]').hover()
    expect(!await hasFill(frames), 'hovering the row filled the number')
    await p.keyboard.press('Tab')
    await frames.focus()
    expect(await hasFill(frames), 'number lost keyboard focus feedback')
    await frames.blur()
    expect(!await hasFill(frames), 'number kept its fill on blur')
    const after = await frames.boundingBox()
    expect(bounds.width === after.width && bounds.height === after.height, 'highlight resized the counter')
    await checkSectionAdd(button('Добавить в «День»'))
    await checkSectionAdd(button('Добавить запас'))
    await button('Добавить в «День»').click()
    await add('Берег', 'День')
    await button('Добавить в группу').click()
    await button('Ночь').click()
    await add('Луна', 'Ночь')
    const inventory = p.locator('section[aria-label="Запасы"]')
    await inventory.getByRole('button', { name: 'Смена: День — Плёнка' }).waitFor()
    expect(await inventory.getByRole('checkbox').isVisible(), 'low stock has no refill action in the list')
    expect(!await p.locator('main [data-row-count-start]').count(), 'empty numeric fields clutter the list')
    await showEmptyCounter(p, 'Дубли')
    const starter = button('Задать «Дубли»: Луна')
    await starter.waitFor()
    expect(await p.getByRole('button', { name: /^Задать «Дубли»:/ }).count() === 2
      && !await button('Задать «Кадры»: Луна').count()
      && !await rowOf(p, 'Мост').locator('[data-row-count-start]').count()
      && !await inventory.locator('[data-row-count-start]').count(), 'extra plus beside a filled counter or stock')
    expect(await starter.evaluate(el => getComputedStyle(el).opacity) === '1', 'desktop plus hidden until hover')
    await starter.click()
    const step = button('Увеличить «Дубли»: Луна')
    await step.waitFor()
    expect(await p.getByRole('button', { name: /^Увеличить «Дубли»:/ }).count() === 1 && !await button('Увеличить «Кадры»: Луна').count(),
      'opening one empty counter expanded other rows or properties')
    const rec = await store(p, (data, id) => {
      const records = data.recordsOf(id)
      return records.length === 4 && records.every(r => !('takes' in r.values))
        && records.find(r => r.text === 'Берег').values.shift === 'day' && records.find(r => r.text === 'Луна' && r.values.shift === 'night')?.id
    }, id)
    expect(rec, 'group add lost the selected option or opening counters wrote values')
    await p.keyboard.press('Escape')
    await starter.waitFor()
    await showEmptyCounter(p, 'Кадры')
    const pick = button('Выбрать свойство: Луна')
    await pick.click()
    await p.getByRole('menuitem', { name: 'Дубли', exact: true }).click()
    await step.click()
    expect(await step.isVisible(), 'internal click collapsed the stepper')
    await p.locator('[data-page-bar]').click({ position: { x: 2, y: 2 } })
    expect(!await step.count() && !await pick.count(), 'outside click did not dismiss number counter or plus survived first value')
    await p.locator('[data-page-customize]').click()
    await p.getByRole('button', { name: /^Поля и свойства/ }).click()
    await button('Изменить свойство «Дубли»').click()
    const format = p.getByRole('radiogroup', { name: 'Формат' })
    expect(await format.getByRole('radio', { name: 'Счётчик' }).isChecked(), 'number did not default to a counter')
    await format.getByRole('radio', { name: 'Значение' }).click()
    await store(p, data => data.flush())
    await open(p, `/p/${id}`, false)
    expect(await button('Задать «Кадры»: Луна').isVisible(), 'plain number incorrectly suppressed the starter')
    await button('Дубли: 1 — Луна').click()
    await p.getByRole('dialog', { name: 'Дубли', exact: true }).waitFor()
    expect(await store(p, (data, rec) => {
      const row = data.records[rec]
      return row.values.takes === 1 && row.values.frames === undefined && data.pages[row.pageId].views[0].shown.join() === 'frames,takes,shift,left'
    }, rec), 'step or format changed other fields or view visibility')
    await open(p, `/r/${rec}`, false)
    await button('Дубли: 1').waitFor()
    expect(!await button('Увеличить «Дубли»').count() && await button('Увеличить «Кадры»').isVisible(), 'record ignored the field formats')

    await button('Найти').first().click()
    await p.getByRole('combobox', { name: 'Найти' }).fill('Киносъёмка')
    const preview = p.getByRole('dialog').filter({ has: p.locator('#find-list') })
    await preview.locator('[data-row-text]', { hasText: 'Луна' }).waitFor()
    const stock = preview.locator('section[aria-label="Запасы"]')
    await stock.getByText('0/3', { exact: true }).waitFor()
    expect(await stock.getByText('День', { exact: true }).isVisible() && !await stock.getByRole('checkbox').count(), 'stock preview lost the group or offers completion')
    expect(!await preview.getByRole('button', { name: /^(Счётчики|Добавить в |Кадры:)/ }).count(), 'read-only preview offers list edits')
  } },

  { id: 'np-numeric-input', device: MOBILE, run: async (p) => {
    const id = await openCounterPage(p, 'list')
    const row = rowOf(p, 'Кисти')
    const editor = p.getByRole('dialog', { name: 'Наборы', exact: true })
    const input = editor.getByPlaceholder('Наборы')
    const edit = async (before, text) => {
      await row.getByRole('button', { name: `Наборы: ${before} — Кисти` }).tap()
      await row.getByRole('button', { name: /Изменить «Наборы»/ }).tap()
      await input.fill(text)
      await editor.getByRole('button', { name: 'Готово' }).tap()
      await editor.waitFor({ state: 'hidden' })
    }
    await edit('2', '1e3')
    await edit('1000', '0x10')
    await store(p, data => data.flush())
    await open(p, `/p/${id}`, false)
    await row.getByRole('button', { name: 'Наборы: 1000 — Кисти' }).waitFor()
    expect(await store(p, (data, id) => data.recordsOf(id).find(r => r.text === 'Кисти').values.sets, id) === 1000,
      'invalid input changed the saved numeric value')
  } },

  { id: 'np-counter-fields', device: MOBILE, run: async (p) => {
    await p.setViewportSize({ width: 320, height: 844 })
    const id = await openCounterPage(p, 'list')
    const row = rowOf(p, 'Кисти')
    const height = (await row.boundingBox()).height
    expect(!await row.getByText('Наборы', { exact: true }).count(), 'counter label visible at rest')
    await row.getByRole('button', { name: /Наборы: 2/ }).tap()
    const center = row.getByRole('button', { name: /Изменить «Наборы»/ })
    expect(await center.getByText('Наборы', { exact: true }).isVisible(), 'open counter did not name the edited field')
    expect(!await hasFill(center), 'open number has a persistent fill')
    expect((await row.boundingBox()).height === height, 'counter changed row height')
    await row.getByRole('button', { name: /Коробки: 2/ }).tap()
    expect(!await center.count() && await row.getByRole('button', { name: /Изменить «Коробки»/ }).isVisible(),
      'one tap on a sibling must switch the active field')
    await p.goBack()
    await row.getByRole('button', { name: /Коробки: 2/ }).waitFor()
    await showEmptyCounter(p, 'Коробки')
    await showEmptyCounter(p, 'Наборы')
    const blank = rowOf(p, 'Мел')
    const pick = blank.locator('[data-row-count-start]')
    expect(await pick.count() === 1 && !await row.locator('[data-row-count-start]').count(), 'expected one starter per empty row')
    await pick.tap()
    await p.getByRole('button', { name: 'Наборы', exact: true }).tap()
    await blank.getByRole('button', { name: 'Изменить «Наборы»: Мел' }).waitFor()
    await p.touchscreen.tap(118, 510)
    await pick.waitFor()
    expect(await store(p, (data, id) => Object.keys(data.recordsOf(id).find(r => r.text === 'Мел').values).length === 0, id),
      'choosing and dismissing a counter wrote a value')
    await store(p, (data, id) => data.updateView(id, data.pages[id].views[0].id, { shown: ['left'] }), id)
    await showEmptyCounter(p, 'На складе')
    const blankStock = rowOf(p, 'Мел').getByRole('button', { name: 'Добавить запас: Мел' })
    await blankStock.tap()
    const stockForm = p.getByRole('dialog', { name: 'Запас', exact: true })
    await stockForm.getByRole('button', { name: 'Отмена' }).tap()
    await stockForm.waitFor({ state: 'hidden' })
    expect(await blankStock.isVisible() && await store(p, (data, id) => {
      const row = data.recordsOf(id).find(r => r.text === 'Мел')
      return !('left' in row.values) && !('norm' in row.values)
    }, id), 'cancelled starter wrote stock fields')
    await row.getByRole('button', { name: 'На складе 1/3: Кисти' }).tap()
    const stock = row.getByRole('button', { name: /Настроить остаток/ })
    expect(await stock.getByText('На складе', { exact: true }).isVisible(), 'stock counter lost the property name')
    const box = await row.boundingBox()
    await p.touchscreen.tap(box.x + box.width / 2, box.y + box.height + 60)
    expect(!await stock.count(), 'outside tap did not dismiss stock')
    await row.getByRole('button', { name: 'На складе 1/3: Кисти' }).tap()
    await stock.tap()
    const editor = p.getByRole('dialog', { name: 'Запас', exact: true })
    await editor.waitFor()
    expect(await editor.getByLabel('На складе').isVisible() && await editor.getByLabel('Норма 2').isVisible(), 'stock editor lost the property names')
    await editor.getByRole('button', { name: 'Отмена' }).tap()
    await editor.waitFor({ state: 'hidden' })
    const check = row.getByRole('checkbox')
    expect(await check.isVisible(), 'showing stock removed completion in a regular list')
    await store(p, (data, id) => data.updateView(id, data.pages[id].views[0].id, { layout: 'calendar' }), id)
    await p.getByRole('button', { name: 'Свернуть до недели' }).waitFor()
    await row.getByText('1/3', { exact: true }).waitFor()
    expect(await check.isVisible(), 'showing stock removed completion in a regular calendar')
    await check.tap()
    expect(await check.isChecked() && await row.getByText('1/3', { exact: true }).isVisible(), 'ordinary tick refilled stock')
  } },

  { id: 'np-counter-hover', device: DESKTOP, run: async (p) => {
    await openCounterPage(p, 'board')
    const card = p.locator('[data-board-card]', { hasText: 'Мел' })
    const height = (await card.boundingBox()).height
    const starters = card.locator('[data-row-count-start]')
    const opacity = () => starters.evaluateAll(els => els.map(el => getComputedStyle(el).opacity).join())
    expect(await opacity() === '0,0', 'empty counters should stay quiet at rest')
    await card.locator('[data-board-open]').hover()
    await starters.evaluateAll(els => Promise.all(els.flatMap(el => el.getAnimations().map(a => a.finished))))
    expect(await opacity() === '1,1', 'hovering the card did not reveal both counter starters')
    expect((await card.boundingBox()).height === height, 'hover changed the card height')
  } },

  { id: 'np-stock-board-calendar', device: MOBILE, run: async (p) => {
    await open(p, '/', true)
    const { id, pageId } = await store(p, async (data) => {
      const apple = data.liveRecords.find(r => r.text === 'Яблоки')
      const { amountProp, buyViewId, stockViewId } = data.pages[apple.pageId].stocks[0]
      const qty = data.pages[apple.pageId].props.find(p => p.name === 'Количество')
      data.updateRecord(apple.id, { values: { ...apple.values, [qty.id]: '2 кг' }, stockUnits: { [amountProp]: 'кг' } })
      data.setBody({ kind: 'record', id: apple.id }, { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Для пирога' }] }] })
      data.updateView(apple.pageId, buyViewId, { layout: 'board', shown: [amountProp], noteOff: true })
      data.updateView(apple.pageId, stockViewId, { layout: 'calendar', shown: [amountProp, qty.id], noteOff: false })
      await data.flush()
      return { id: apple.id, pageId: apple.pageId }
    })
    await open(p, `/p/${pageId}`, false)
    const card = p.locator('[data-board-card]', { hasText: 'Яблоки' })
    const button = name => p.getByRole('button', { name, exact: true })
    const step = direction => button(`${direction} остаток: Яблоки`).click()
    const center = button('Настроить остаток и норму: Яблоки')
    const height = (await card.boundingBox()).height
    await button('Осталось 0/3 кг: Яблоки').click()
    // The move action below the stock controls must not intercept the bottom of the minus button.
    const minus = button('Уменьшить остаток: Яблоки')
    const box = await minus.boundingBox()
    await minus.click({ position: { x: box.width / 2, y: box.height - 2 } })
    expect((await center.innerText()).includes('0/3 кг'), 'board decremented below zero')
    expect((await card.boundingBox()).height === height, 'opening stock changed the card height')
    await center.click()
    const editor = p.getByRole('dialog', { name: 'Запас', exact: true })
    await editor.getByLabel('Осталось', { exact: true }).fill('0,5')
    await editor.getByRole('button', { name: 'Готово' }).click()
    await editor.waitFor({ state: 'hidden' })
    await step('Уменьшить')
    expect((await center.innerText()).includes('0/3 кг'), 'fractional stock did not stop at zero')
    for (let i = 0; i < 3; i++) await step('Увеличить')
    expect(await center.isVisible() && (await center.innerText()).includes('3/3 кг'), 'board lost the open stepper at the norm')
    await step('Уменьшить')
    await card.getByRole('checkbox').click()
    expect((await card.innerText()).includes('3/3 кг') && !await center.count(), 'purchase must refill and lock the leaving stock')
    await card.waitFor({ state: 'detached' })
    await p.getByRole('tab', { name: 'Запасы' }).click()
    const row = rowOf(p, 'Яблоки')
    await row.waitFor()
    expect(!await row.getByRole('checkbox').count(), 'inventory has an ordinary completion mark')
    await button('Осталось 3/3 кг: Яблоки').click()
    await step('Уменьшить')
    await store(p, data => data.flush())
    await p.reload()
    await selectStockTab(p, 'Купить')
    await button('Осталось 2/3 кг: Яблоки').waitFor()

    for (const surface of ['board', 'list', 'calendar', 'table', 'record']) await stockCycle(p, id, surface)
  } },

  { id: 'np-stock-table-record', device: MOBILE, run: async (p) => {
    await open(p, '/', true)
    const { id, pageId } = await store(p, async (data) => {
      const apple = data.liveRecords.find(r => r.text === 'Яблоки')
      const { stockViewId } = data.pages[apple.pageId].stocks[0]
      data.updateView(apple.pageId, stockViewId, { layout: 'table' })
      await data.flush()
      return { id: apple.id, pageId: apple.pageId }
    })
    await open(p, `/p/${pageId}`, false)
    await p.getByRole('tab', { name: 'Запасы' }).click()
    const row = p.getByRole('row').filter({ hasText: 'Яблоки' })
    await row.getByRole('button', { name: /Осталось/ }).click()
    const editor = p.getByRole('dialog', { name: 'Запас', exact: true })
    const amount = editor.getByLabel('Осталось', { exact: true })
    await amount.fill('0,1234')
    await editor.getByRole('button', { name: 'Увеличить остаток' }).click()
    expect(await amount.inputValue() === '1,1234', 'stock editor rounded the amount')
    await editor.getByLabel('Норма', { exact: true }).fill('')
    await editor.getByLabel('Единица', { exact: true }).fill('кг')
    await editor.getByRole('button', { name: 'Готово' }).click()
    await editor.waitFor({ state: 'hidden' })
    expect(!await row.getByRole('checkbox').count(), 'inventory table still has an ordinary tick')
    expect((await row.innerText()).includes('1,1234 кг'), 'table lost the unit without a norm')
    await store(p, data => data.flush())
    await open(p, `/r/${id}`, false)
    const fields = p.locator('[data-record-values]')
    expect((await fields.innerText()).includes('1,1234 кг'), 'record lost the unit without a norm')
  } },

  // 6. Notion-style 2-column RecordView with inline stock/number stepper and separated note canvas
  { id: 'np-6-notion-record-view', device: MOBILE, run: async (p) => {
    await open(p, '/', true)
    const appleId = await store(p, data => data.liveRecords.find(r => r.text === 'Яблоки')?.id)
    expect(!!appleId, 'demo Яблоки not found')
    await p.goto(`${BASE}/r/${appleId}`)
    const propsBlock = p.locator('[data-record-values]')
    await propsBlock.waitFor()
    // Left label «Осталось» + right inline stepper (− / value / +)
    expect((await propsBlock.innerText()).includes('Осталось'), 'property label column missing')
    await propsBlock.getByRole('button', { name: /Увеличить «Осталось»/ }).click()
    await p.waitForTimeout(150)
    expect((await propsBlock.innerText()).includes('1 из 3'), `expected 1 из 3 after stepping on record view: ${await propsBlock.innerText()}`)
    expect(await propsBlock.getByRole('button', { name: 'Добавить свойство' }).isVisible(), 'add property row missing')
    expect(!(await p.locator('[data-record-added]').count()), 'hardcoded Добавлено footer should not clutter record by default')
  } },

  // 7. Desktop inline QuantityChip editor stays in-viewport, Table hides toggled columns & preserves Купить name
  { id: 'np-7-desktop-inline-and-table', device: DESKTOP, run: async (p) => {
    await open(p, '/', true)
    await p.locator('[data-home] [data-name]', { hasText: /^Покупки$/ }).first().click()
    const milkRow = rowOf(p, 'Молоко')
    await milkRow.waitFor()
    await milkRow.locator('[data-row-qty]').click()
    await milkRow.locator('[data-row-qty]').click()
    const dialog = p.getByRole('dialog', { name: 'Количество', exact: true })
    await dialog.waitFor()
    const box = await dialog.boundingBox()
    expect(!!box && box.y > 0 && box.y + box.height <= 900, `desktop QuantityChip dialog off-screen: ${JSON.stringify(box)}`)
    await p.keyboard.press('Escape')
    await p.waitForTimeout(200)

    // Switching Купить to Table keeps «Купить» name and toggling «Количество» actually hides its column
    await p.locator('[data-page-customize]').click()
    const pop = p.getByRole('dialog', { name: 'Настройки страницы', exact: true })
    await pop.getByRole('button', { name: /Макет/ }).click()
    await p.getByRole('dialog', { name: 'Макет', exact: true }).getByRole('radio', { name: 'Таблица' }).click()
    await p.waitForTimeout(150)
    const tabNames = await p.locator('[data-page-bar] [role="tab"]').allInnerTexts()
    expect(tabNames[0] === 'Купить', `switching Купить to table overwrote tab name: ${tabNames[0]}`)
    expect(await p.getByRole('columnheader', { name: 'Количество' }).isVisible(), 'Количество columnheader missing in table')
    await p.keyboard.press('Escape')
    await pop.getByRole('button', { name: /Поля и свойства/ }).click()
    await p.getByRole('dialog', { name: 'Поля и свойства', exact: true }).getByRole('switch', { name: 'Количество' }).click()
    await p.waitForTimeout(150)
    expect(!(await p.getByRole('columnheader', { name: 'Количество' }).count()), 'toggling Количество off did not hide table column')
    await p.keyboard.press('Escape')
    await p.keyboard.press('Escape')
  } },

  // 8. Покупки starts flat with no unexpected grouping and does not auto-assign Отдел without AI
  { id: 'np-8-flat-shop-no-auto-dept', device: MOBILE, run: async (p) => {
    await open(p, '/', false)
    await p.locator('[data-home] [data-name]', { hasText: /^Покупки$/ }).first().click()
    await p.getByRole('textbox', { name: 'Запись' }).first().click()
    await p.keyboard.type('Хлеб')
    await p.keyboard.press('Enter')
    await p.waitForTimeout(150)
    await p.keyboard.type('Молоко')
    await p.keyboard.press('Enter')
    await p.waitForTimeout(200)
    expect(!(await p.locator('main h3').count()), 'unexpected group headings appeared on Покупки')
    const assigned = await store(p, (data) => {
      const shop = data.livePages.find(x => x.title === 'Покупки')
      const dept = shop.props.find(x => x.name === 'Отдел')
      return data.recordsOf(shop.id).map(r => r.values[dept.id] ?? null)
    })
    expect(assigned.every(v => v === null), `department auto-assigned without AI: ${JSON.stringify(assigned)}`)
  } },

  // 9. 1-tap property catalog with System types («Время создания») & Checkbox directly on RecordView
  { id: 'np-9-system-props-1tap', device: MOBILE, run: async (p) => {
    await open(p, '/', true)
    const appleId = await store(p, data => data.liveRecords.find(r => r.text === 'Яблоки')?.id)
    await p.goto(`${BASE}/r/${appleId}`)
    const propsBlock = p.locator('[data-record-values]')
    await propsBlock.waitFor()
    await propsBlock.locator('[data-add-prop]').click()
    const dlg = p.getByRole('dialog', { name: 'Тип свойства' })
    await dlg.waitFor()
    expect(await dlg.getByText('Системные').isVisible(), 'system property group missing')
    // 1-tap instant creation of Время создания
    await dlg.getByRole('button', { name: /Время создания/ }).click()
    await dlg.waitFor({ state: 'hidden' })
    expect((await propsBlock.innerText()).includes('Создано'), 'Создано did not appear immediately on record')
    // 1-tap instant creation of Флажок + verify Время создания is now disabled («уже есть»)
    await propsBlock.locator('[data-add-prop]').click()
    await dlg.waitFor()
    const createdBtn = dlg.getByRole('button', { name: /Время создания/ })
    expect(await createdBtn.isDisabled(), 'already-added Время создания should be disabled')
    expect((await createdBtn.innerText()).includes('уже есть'), `expected уже есть badge: ${await createdBtn.innerText()}`)
    await dlg.getByRole('button', { name: /Флажок/ }).click()
    await dlg.waitFor({ state: 'hidden' })
    const cb = propsBlock.getByRole('checkbox', { name: 'Флажок' })
    await cb.waitFor()
    expect(await cb.getAttribute('aria-checked') === 'false', 'new checkbox should start unchecked')
    await cb.click()
    expect(await cb.getAttribute('aria-checked') === 'true', 'checkbox did not toggle in 1 tap')
  } },

  // 10. Inline Select option creation inside OptionPicker with Enter
  { id: 'np-10-inline-option-create', device: MOBILE, run: async (p) => {
    await open(p, '/', true)
    await p.locator('[data-home] [data-name]', { hasText: /^Цели$/ }).first().click()
    const goalRow = rowOf(p, 'Полумарафон к маю')
    await goalRow.waitFor()
    await goalRow.locator('[data-inline-prop]').first().click()
    const sheet = p.getByRole('dialog', { name: 'Статус', exact: true })
    await sheet.waitFor()
    const search = sheet.getByRole('textbox', { name: 'Найти или создать вариант' })
    await search.fill('На паузе')
    await p.keyboard.press('Enter')
    await sheet.waitFor({ state: 'hidden' })
    expect((await goalRow.innerText()).includes('На паузе'), 'inline created select option not applied to row')
  } },

  { id: 'np-due-card', device: MOBILE, run: async (p) => {
    await open(p, '/', false)
    const { inbox, empty, filled, other } = await store(p, async (data) => {
      const inbox = data.inbox.id
      const empty = data.addRecord({ pageId: inbox, text: 'Позвонить в сервис' }).id
      const filled = data.addRecord({ pageId: inbox, text: 'Билеты', due: { date: '2026-12-19' } }).id
      const other = data.addRecord({ pageId: data.createPage({ title: 'Планы' }).id, text: 'Книги' }).id
      await data.flush()
      return { inbox, empty, filled, other }
    })
    const card = p.locator('[data-record-values]')
    const label = card.getByRole('button', { name: 'Свойство «Срок»' })
    const choose = card.getByRole('button', { name: 'Выбрать дату' })
    const hidden = card.locator('[data-toggle-hidden-props]')
    const menu = p.getByRole('dialog', { name: 'Срок', exact: true })
    async function setFromCard(mode) {
      await label.tap()
      await menu.waitFor()
      expect(!await menu.getByRole('button', { name: /Изменить свойство|Удалить/ }).count(), 'built-in date offered schema edits')
      await menu.getByRole('button', { name: mode, exact: true }).tap()
      await menu.waitFor({ state: 'hidden' })
      await store(p, data => data.flush())
    }

    await open(p, `/r/${empty}`, false)
    expect(await choose.innerText() === 'Выбрать дату', 'empty date should invite a choice at rest')
    await choose.tap()
    await p.locator('[data-date-picker]').waitFor()
    await p.keyboard.press('Escape')
    await setFromCard('Если заполнено')
    await hidden.waitFor()
    expect(!await label.count(), 'empty date stayed visible')
    await open(p, `/r/${filled}`, false)
    await card.getByRole('button', { name: /^Срок:/ }).waitFor()
    await setFromCard('Скрывать')
    await p.reload()
    await hidden.waitFor()
    expect(!await label.count(), 'filled date reappeared on reload')
    await hidden.tap()
    await setFromCard('Всегда')

    await open(p, `/p/${inbox}`, false)
    await p.locator('[data-page-customize]').tap()
    await p.getByRole('button', { name: /^Поля и свойства/ }).tap()
    await p.getByRole('switch', { name: 'Срок' }).tap()
    await p.getByRole('button', { name: 'Изменить свойство «Срок»' }).tap()
    await menu.getByRole('radio', { name: 'Всегда', checked: true }).waitFor()
    expect(!await menu.locator('input, [aria-label^="Тип свойства"]').count() && !await menu.getByText('Удалить свойство').count(), 'Срок must keep its name and type')
    for (const name of ['Если заполнено', 'Скрывать', 'Всегда']) {
      await menu.getByRole('radio', { name }).tap()
      await menu.getByRole('radio', { name, checked: true }).waitFor()
    }
    await store(p, data => data.flush())
    await open(p, `/r/${empty}`, false)
    await choose.waitFor()
    expect(await store(p, data => !data.inbox.views[0].shown.includes('due')), 'card edit changed the list switch')
    await open(p, `/r/${other}`, false)
    await hidden.waitFor()
    expect(!await label.count(), 'Inbox settings leaked to another page')
  } },

  // 11. Clickable record property label menu (card visibility) & inline collapsible «Ещё N свойств»
  { id: 'np-11-record-label-visibility', device: DESKTOP, run: async (p) => {
    await open(p, '/', true)
    const appleId = await store(p, data => data.liveRecords.find(r => r.text === 'Яблоки')?.id)
    await p.goto(`${BASE}/r/${appleId}`)
    const propsBlock = p.locator('[data-record-values]')
    await propsBlock.waitFor()
    // Click «Осталось» label → set to «Скрывать»
    await propsBlock.locator('[data-prop-label]', { hasText: 'Осталось' }).click()
    const menu = p.getByRole('dialog', { name: /Осталось/ })
    await menu.waitFor()
    await menu.getByRole('button', { name: 'Скрывать' }).click()
    await menu.waitFor({ state: 'hidden' })
    expect(!(await propsBlock.locator('[data-prop-label]', { hasText: 'Осталось' }).count()), 'hidden property stayed visible')
    // Expand inline hidden properties via «Ещё N свойств»
    const toggle = propsBlock.locator('[data-toggle-hidden-props]')
    await toggle.waitFor()
    expect(await toggle.getAttribute('aria-expanded') === 'false', 'hidden props should start collapsed')
    await toggle.click()
    expect(await toggle.getAttribute('aria-expanded') === 'true', 'hidden props did not expand inline')
    expect((await toggle.innerText()).includes('Скрыть пустые'), `unexpected expanded toggle label: ${await toggle.innerText()}`)
    expect(await propsBlock.locator('[data-prop-label]', { hasText: 'Осталось' }).isVisible(), 'hidden property missing after inline expand')
  } },

  // 12. Unified in-place drill-down in Настройки страницы + «Флажки выполнения» toggle
  { id: 'np-12-settings-drilldown-and-hasdone', device: DESKTOP, run: async (p) => {
    await open(p, '/', true)
    await p.locator('[data-home] [data-name]', { hasText: /^Задачи$/ }).first().click()
    await p.locator('[data-page-customize]').click()
    const dlg = p.getByRole('dialog', { name: 'Настройки страницы', exact: true })
    await dlg.waitFor()
    // Drill into «Поля и свойства» -> «Новое свойство» and 1-tap create «Время изменения»
    await dlg.getByRole('button', { name: /Поля и свойства/ }).click()
    const propsDlg = p.getByRole('dialog', { name: 'Поля и свойства', exact: true })
    await propsDlg.waitFor()
    await propsDlg.getByRole('button', { name: 'Новое свойство' }).click()
    const createDlg = p.getByRole('dialog', { name: 'Тип свойства', exact: true })
    await createDlg.waitFor()
    await createDlg.getByRole('button', { name: /Время изменения/ }).click()
    // Returns smoothly to «Поля и свойства» with «Изменено» toggled ON
    await propsDlg.waitFor()
    expect(await propsDlg.getByRole('switch', { name: 'Изменено' }).getAttribute('aria-checked') === 'true', 'new system property not enabled in view')
    // Back to hub -> «Параметры страницы» -> toggle «Флажки выполнения» OFF
    await p.keyboard.press('Escape')
    await dlg.waitFor()
    await dlg.getByRole('button', { name: /Параметры страницы/ }).click()
    const optsDlg = p.getByRole('dialog', { name: 'Параметры страницы', exact: true })
    await optsDlg.waitFor()
    const hasDoneSwitch = optsDlg.getByRole('switch', { name: 'Флажки выполнения' })
    expect(await hasDoneSwitch.getAttribute('aria-checked') === 'true', 'Задачи should start with hasDone=true')
    await hasDoneSwitch.click()
    await p.keyboard.press('Escape')
    await p.keyboard.press('Escape')
    await p.waitForTimeout(150)
    expect(await p.locator('main [role="checkbox"]').count() === 0, 'turning off Флажки выполнения left checkboxes on rows')
  } },

  // 13. Notion TableLayout: no hardcoded «Добавлено», bottom «+ Новая запись», and column menu «Скрыть в таблице»
  { id: 'np-13-table-menu-and-add', device: DESKTOP, run: async (p) => {
    await open(p, '/', true)
    await p.locator('[data-home] [data-name]', { hasText: /^Покупки$/ }).first().click()
    await p.locator('[data-page-customize]').click()
    const pop = p.getByRole('dialog', { name: 'Настройки страницы', exact: true })
    await pop.getByRole('button', { name: /Макет/ }).click()
    await p.getByRole('dialog', { name: 'Макет', exact: true }).getByRole('radio', { name: 'Таблица' }).click()
    await p.keyboard.press('Escape')
    await p.keyboard.press('Escape')
    const table = p.locator('[data-phone-table]')
    await table.waitFor()
    expect(!(await table.getByRole('columnheader', { name: 'Добавлено' }).count()), 'hardcoded Добавлено column still present')
    // Bottom «+ Новая запись» row inside table
    await table.locator('[data-table-add-row]').click()
    await table.getByRole('textbox', { name: 'Новая запись в таблице' }).fill('Сыр Гауда')
    await p.keyboard.press('Enter')
    await table.locator('tbody').getByText('Сыр Гауда', { exact: true }).waitFor()
    // Column header menu → Скрыть в таблице
    await table.locator('[data-table-col]', { hasText: 'Количество' }).click()
    const colMenu = p.getByRole('dialog', { name: 'Количество', exact: true })
    await colMenu.waitFor()
    await colMenu.getByRole('button', { name: 'Скрыть в таблице' }).click()
    await colMenu.waitFor({ state: 'hidden' })
    expect(!(await table.getByRole('columnheader', { name: 'Количество' }).count()), 'column menu hide did not remove column')
  } },

  // 14. Rich 3-view Quick Start, Variant B managed Subitems property, AddRow submit, and 1-tap [ ] note checklist
  { id: 'np-14-quickstart-subitems-checklist', device: MOBILE, run: async (p) => {
    await open(p, '/', false)
    await p.locator('[data-home] [data-name]', { hasText: /^Быстрый старт$/ }).first().click()
    const tabs = p.locator('[data-page-bar] [role="tab"]')
    await tabs.first().waitFor()
    const tabNames = await tabs.allInnerTexts()
    expect(tabNames.join(',') === 'Шаги,Доска,Таблица', `expected 3 Quick Start tabs, got: ${tabNames.join(',')}`)

    const first = rowOf(p, 'Добавьте «Купить лимон»').locator('[data-row-text]')
    expect((await first.boundingBox()).y < 314, 'first task still pushed down by introduction')
    expect(!(await p.locator('.page-note').getByRole('button', { name: 'Ещё' }).count()), 'short note unnecessarily folded')
    expect(await first.locator('[data-row-note]').evaluate(el => el.scrollWidth <= el.clientWidth && el.scrollHeight <= el.clientHeight + 1), 'first instruction clipped')
    expect(await p.getByRole('button', { name: /^Подпункты Откройте/ }).getAttribute('aria-expanded') === 'false', 'sample children already expanded')

    // Switch to Таблица and verify numeric summary «Итого: 10 мин»
    await tabs.filter({ hasText: 'Таблица' }).click()
    await p.locator('[data-phone-table]').waitFor()
    expect((await p.locator('main').innerText()).includes('10 мин'), 'Quick Start Table missing «10 мин» sum footer')

    // Return to Шаги and open Step 3 («Откройте эту запись — внутри мини-документ»)
    await tabs.filter({ hasText: 'Шаги' }).click()
    await rowOf(p, 'Откройте эту запись').locator('[data-row-text]').click()
    const propsBlock = p.locator('[data-record-values]')
    await propsBlock.waitFor()

    // Variant B: Subitems live inside the 2-column properties block (expanded by default when non-empty)
    const subRow = propsBlock.locator('[data-subitems-prop]')
    await subRow.waitFor()
    expect((await subRow.innerText()).includes('1 из 2'), `expected «1 из 2» subitems summary, got: ${await subRow.innerText()}`)
    const subList = propsBlock.locator('[data-subitems-list]')
    await subList.waitFor()
    // Collapse and re-expand via the property value toggle
    await subRow.locator('[data-subitems-toggle]').click()
    await subList.waitFor({ state: 'hidden' })
    await subRow.locator('[data-subitems-toggle]').click()
    await subList.waitFor()

    // Submit a new subitem via AddRow form Enter
    await subList.locator('[data-add-row]').click()
    const input = subList.locator('[data-add-line] input')
    await input.fill('Проверить Enter с телефона')
    await input.press('Enter')
    await subList.getByText('Проверить Enter с телефона', { exact: true }).waitFor()
    expect((await subRow.innerText()).includes('1 из 3'), `expected «1 из 3» after adding subitem, got: ${await subRow.innerText()}`)

    // 1-tap toggle an unchecked [ ] checklist item inside the read-mode note body
    const uncheckedItem = p.locator('[data-type="taskItem"][data-checked="false"]').first()
    await uncheckedItem.waitFor()
    await uncheckedItem.getByRole('checkbox').click()
    await p.waitForFunction(() => document.querySelectorAll('[data-type="taskItem"][data-checked="true"]').length === 2)
  } }
]

async function cutNote(p, child, full = false) {
  await fillStorage(p)
  await open(p, '/', false)
  const { pageId, parentId } = await store(p, async (data, child) => {
    const page = data.createPage({ title: 'Поездка' })
    const parent = child ? data.addRecord({ pageId: page.id, text: 'Собрать вещи' }) : null
    data.setBody(parent ? { kind: 'record', id: parent.id } : { kind: 'page', id: page.id }, {
      type: 'doc',
      content: ['Взять билеты.', 'Маршрут'].map(text => ({ type: 'paragraph', content: [{ type: 'text', text }] }))
    })
    await data.flush()
    return { pageId: page.id, parentId: parent?.id ?? null }
  }, child)
  const path = child ? `/r/${parentId}` : `/p/${pageId}`
  await open(p, path, false)
  const note = p.getByRole('textbox', { name: child ? 'Заметка' : 'Заметка к странице', exact: true })
  const cut = async () => {
    await note.locator('p').first().tap()
    await note.press('Home')
    await note.press('Shift+End')
    await p.getByRole('button', { name: child ? 'Сделать подпунктом' : 'Сделать записью' }).tap()
    await store(p, data => data.flush())
    expect(await note.textContent() === 'Маршрут', 'cut did not remove the selected line')
  }
  await cut()
  const undo = p.locator('[data-notice]').getByRole('button', { name: 'Отменить' })
  await undo.waitFor()
  if (full) await undo.tap()
  else if (child) await p.getByRole('button', { name: 'Отменить ввод' }).tap()
  else await note.press('ControlOrMeta+z')
  expect(await note.textContent() === 'Взять билеты.Маршрут', 'editor undo did not restore the original note')
  expect(await store(p, data => !data.liveRecords.some(r => r.text === 'Взять билеты')), 'undo left the new row')

  // Refuse just the new row, or both the note and row when the disk is full.
  await p.evaluate((full) => {
    if (full) window.__storageFull = true
    else window.__rejectTitle = 'Взять билеты'
  }, full)
  await cut()
  const warning = p.locator('[data-notice]', { hasText: 'Изменения не сохранены' })
  const retry = warning.getByRole('button', { name: 'Повторить' })
  expect(await shows(retry), 'refused cut did not offer retry')
  expect(await shows(p.getByText('Взять билеты', { exact: true })), 'refused row is missing')
  await note.press('End')
  await p.keyboard.insertText(' готов')
  await note.blur()
  await retry.tap()
  expect(!await store(p, data => data.canReload()) && await warning.isVisible(), 'failed retry lost the warning')
  await p.evaluate(() => {
    delete window.__rejectTitle
    delete window.__storageFull
  })
  await retry.tap()
  await warning.waitFor({ state: 'hidden' })
  await open(p, path, false)
  expect(await note.textContent() === 'Маршрут готов', 'retry lost later edits or repeated the cut text')
  expect(await store(p, (data, { pageId, parentId }) => {
    const rows = data.liveRecords.filter(r => r.text === 'Взять билеты')
    return rows.length === 1 && rows[0].pageId === pageId && rows[0].parentId === parentId
  }, { pageId, parentId }), 'retry lost, duplicated or misplaced the cut words')
}
