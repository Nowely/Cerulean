// Core polish, unified DatePicker/repeat, universal filters/sort/summary, search/hub, capture/triage/distill & /journal.
import { DESKTOP, MOBILE, expect, open, send, shows, store } from './lib.mjs'

async function flush(p) {
  await store(p, data => data.flush())
}

function enteredRows(p, pageId) {
  return store(p, (data, id) => data.recordsOf(id).filter(r => !r.seed).map(r => ({ text: r.text, values: r.values })), pageId)
}

export default [
  { id: 'cbn-collect-destination-phone', device: MOBILE, run: async (p) => {
    await open(p, '/')
    const { ideas, tasks, inbox } = await store(p, data => ({
      ideas: data.livePages.find(q => q.title === 'Идеи').id,
      tasks: data.livePages.find(q => q.title === 'Задачи').id,
      inbox: data.inbox.id
    }))
    await open(p, `/p/${ideas}`, false)
    const sources = async () => {
      await p.locator('[data-page-customize]').click()
      await p.getByRole('button', { name: /Источник записей/ }).click()
    }
    const closeSettings = async () => {
      await p.keyboard.press('Escape')
      await p.getByRole('button', { name: /Источник записей/ }).waitFor()
      await p.keyboard.press('Escape')
      await p.getByRole('dialog').waitFor({ state: 'hidden' })
    }
    const field = p.getByRole('textbox', { name: 'Запись', exact: true })
    const chip = p.locator('[data-chip="main"]')
    const submit = async (text, name, id) => {
      await field.fill(text)
      expect((await chip.innerText()).trim() === name, `wrong destination before sending «${text}»`)
      await p.keyboard.press('Enter')
      await flush(p)
      expect((await enteredRows(p, id)).some(r => r.text === text), `«${text}» did not land in ${name}`)
    }

    await sources()
    await p.getByRole('radio', { name: 'Выбранные' }).click()
    const own = p.getByRole('checkbox', { name: 'Идеи', exact: true })
    expect(await own.isChecked(), 'the existing source was hidden or unchecked')
    await own.click()
    expect(!await own.isChecked(), 'could not deselect the page and keep it available')
    await own.click()
    await p.getByRole('radio', { name: 'Все страницы' }).click()
    await p.locator('[data-notice]').getByRole('button', { name: 'Отменить' }).click()
    expect(await own.isChecked(), 'undo lost the selected source')
    await closeSettings()
    await p.getByText('Семейный бюджет в приложении', { exact: true }).waitFor()
    await field.click()
    await submit('План поездки', 'Входящие', inbox)
    await chip.click()
    const places = p.locator('[data-places]')
    expect(!await places.getByRole('button', { name: 'Идеи' }).count(), 'a read-only source was offered for writing')
    await places.getByRole('button', { name: 'Задачи', exact: true }).click()
    await submit('Проверить рейс', 'Задачи', tasks)
    expect((await chip.innerText()).trim() === 'Входящие', 'manual destination outlived its send')

    await p.keyboard.press('Escape')
    await sources()
    await own.click()
    await p.getByRole('checkbox', { name: 'Задачи', exact: true }).click()
    await closeSettings()
    await field.click()
    await submit('Забрать билеты', 'Задачи', tasks)
  } },

  ...[MOBILE, DESKTOP].map(device => ({
    id: `cbn-record-copy-${device === MOBILE ? 'phone' : 'desktop'}`,
    device,
    run: async (p) => {
      await p.addInitScript(() => {
        const writeText = async (text) => {
          window.copied = text
        }
        Object.defineProperty(navigator, 'clipboard', { value: { writeText } })
      })
      await open(p, '/', false)
      const { pageId, collection, board, rec, mockup, code, plain } = await store(p, (data) => {
        const pageId = data.createPage({ title: 'План' }).id
        const overview = data.createPage({ title: 'Сводка' })
        data.updateView(overview.id, overview.views[0].id, { from: 'pick', pages: [pageId] })
        const body = { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Детали', marks: [{ type: 'bold' }] }] }] }
        const rec = data.addRecord({ pageId, text: 'Релиз', body }).id
        const mockup = data.addRecord({ pageId, parentId: rec, text: 'Макет', done: true, note: 'Замечания' })
        const code = data.addRecord({ pageId, parentId: rec, text: 'Код' })
        const plain = data.addRecord({ pageId, parentId: code.id, text: 'Сборка' }).id
        const board = data.createPage({ title: 'Архив', props: [
          { id: 'stage', name: 'Этап', type: 'select', options: [{ id: 'finished', name: 'Готово', color: 'green' }] }
        ] })
        data.updateView(board.id, board.views[0].id, { layout: 'board', groupBy: 'stage' })
        data.addRecord({ pageId: board.id, text: 'Релиз', body, values: { stage: 'finished' } })
        return { pageId, collection: overview.id, board: board.id, rec, mockup: mockup.id, code: code.id, plain }
      })
      await flush(p)
      const copy = async (label) => {
        const command = p.getByText(/^Скопировать /)
        const actual = await command.innerText()
        expect(actual === label, `expected «${label}», got «${actual}»`)
        await command.click()
        await p.waitForFunction(() => window.copied !== undefined)
        return p.evaluate(() => window.copied)
      }
      for (const id of [pageId, collection, board]) {
        await open(p, `/p/${id}`, false)
        if (id === board) {
          await p.getByRole('region', { name: 'Готово, 1' }).waitFor()
          expect(!await p.locator('[data-board-card]').getByRole('checkbox').isChecked(), 'custom stage triggered completion')
        }
        await p.getByRole('button', { name: 'Действия: Релиз', exact: true }).press('Enter')
        expect(await copy('Скопировать название') === 'Релиз', 'row copy included more than the title')
        await p.getByText('Название скопировано', { exact: true }).waitFor()
      }
      await open(p, `/r/${rec}`, false)
      await p.getByRole('button', { name: 'Действия с записью' }).click()
      const hint = p.getByText('Название, заметка в Markdown, подпункты первого уровня (названия и отметки)', { exact: true })
      await hint.waitFor()
      if (device === MOBILE) {
        await p.setViewportSize({ width: 320, height: 640 })
        await p.emulateMedia({ colorScheme: 'dark' })
        await p.locator('html.dark').waitFor()
      }
      for (const line of [p.getByText('Скопировать текст записи', { exact: true }), hint]) {
        expect(await line.evaluate(el => el.scrollWidth <= el.clientWidth && el.scrollHeight <= el.clientHeight), 'copy label or hint clipped')
      }
      expect(await copy('Скопировать текст записи') === 'Релиз\n\n**Детали**\n\n- [x] Макет\n- [ ] Код', 'wrong note, checklist depth or child details')
      await p.getByText('Текст записи скопирован', { exact: true }).waitFor()
      for (const [id, scope, text] of [
        [mockup, 'Название, заметка в Markdown', 'Макет\n\nЗамечания'],
        [code, 'Название, подпункты первого уровня (названия и отметки)', 'Код\n\n- [ ] Сборка'],
        [plain, '', 'Сборка']
      ]) {
        await open(p, `/r/${id}`, false)
        await p.getByRole('button', { name: 'Действия с записью' }).click()
        if (scope) await p.getByText(scope, { exact: true }).waitFor()
        expect(await copy(scope ? 'Скопировать текст записи' : 'Скопировать название') === text, 'wrong subitem text')
      }
      await open(p, `/p/${pageId}`, false)
      await p.locator('main header').getByRole('button', { name: 'Действия со страницей' }).click()
      const pageText = await copy('Скопировать как текст')
      expect(pageText.startsWith('### План') && pageText.includes('Замечания') && pageText.includes('    - [ ] Сборка'), 'page export lost nested details')
    }
  })),

  { id: 'cbn-board-starter-stage', device: MOBILE, run: async (p) => {
    await p.clock.setFixedTime(new Date('2026-12-15T12:00:00+03:00'))
    await open(p, '/', false)
    const { pageId, today } = await store(p, data => ({
      pageId: data.createPage({ title: 'Проект' }).id, today: data.livePages.find(page => page.kind === 'today').id
    }))
    await flush(p)
    await open(p, `/p/${pageId}`, false)
    await p.locator('[data-starters]').getByRole('button', { name: 'Доска' }).tap()
    await p.locator('[data-board-pill]').first().waitFor()
    const status = await store(p, (data, id) => data.pages[id].props[0], pageId)
    const [todo, active, review] = status.options
    expect(todo.name === 'К выполнению' && active.name === 'В работе' && review.name === 'На проверке' && review.color === 'yellow',
      `starter suggested completion: ${review.name}, ${review.color}`)
    await store(p, (data, { pageId, status, active }) => {
      data.addRecord({ pageId, text: 'Проверить', due: { date: '2026-12-15' }, values: { [status.id]: active.id } })
    }, { pageId, status, active })
    await p.locator(`[data-board-pill="${active.id}"]`).tap()
    const card = p.locator('[data-board-card]', { hasText: 'Проверить' })
    await card.getByRole('button', { name: 'В «На проверке»' }).tap()
    await p.locator(`[data-board-pill="${review.id}"]`).tap()
    await card.waitFor()
    await flush(p)
    await open(p, `/p/${today}`, false)
    const todayRow = p.locator('[data-rows]').getByText('Проверить', { exact: true })
    await todayRow.waitFor()
    await open(p, `/p/${pageId}`, false)
    const checkbox = card.getByRole('checkbox')
    expect(!await checkbox.isChecked(), 'moving between stages completed the task')
    await checkbox.tap()
    await card.waitFor({ state: 'hidden' })
    await flush(p)
    await open(p, `/p/${today}`, false)
    expect(!await todayRow.isVisible(), 'completed card still listed as due today')
    await p.getByRole('button', { name: /Выполнено сегодня/ }).tap()
    await todayRow.waitFor()
    await open(p, `/p/${pageId}`, false)
    await p.getByRole('button', { name: 'Фильтр и сортировка' }).tap()
    await p.getByRole('button', { name: /^Сделано/ }).tap()
    await p.getByRole('radio', { name: 'Сделано', exact: true }).tap()
    await flush(p)
    await open(p, `/p/${pageId}`, false)
    await p.locator(`[data-board-pill="${review.id}"]`).tap()
    expect(await checkbox.isChecked(), 'completed filter lost the card or changed its stage')
  } },

  { id: 'cbn-page-capture-quantity', device: MOBILE, run: async (p) => {
    await open(p, '/', false)
    const shop = await store(p, data => data.livePages.find(page => page.template === 'shop'))
    const addProduct = text => store(p, (data, { pageId, key, text }) =>
      data.addRecord({ pageId, text, values: { [key]: '2 л' } }).id, { pageId: shop.id, key: shop.quantityPropId, text })
    await addProduct('Молоко')
    await flush(p)
    await open(p, `/p/${shop.id}`, false)
    await p.locator('[data-page-customize]').tap()
    await p.getByRole('button', { name: /^Поля и свойства/ }).tap()
    await p.getByRole('button', { name: 'Изменить свойство «Количество»' }).tap()
    const name = p.locator('#prop-name')
    await name.fill('Объём')
    await name.press('Enter')
    await flush(p)
    await open(p, `/p/${shop.id}`, false)
    await addProduct('Кефир')
    const products = await enteredRows(p, shop.id)
    expect(products.length === 2, 'expected two products after reopening')
    for (const product of ['Молоко', 'Кефир']) {
      expect(products.find(row => row.text === product)?.values[shop.quantityPropId] === '2 л', `missing quantity on ${product}`)
      await p.getByRole('button', { name: `Количество 2 л: ${product}` }).tap()
      const stepper = p.getByRole('button', { name: `Изменить количество: ${product}` })
      expect(await stepper.getByText('Объём', { exact: true }).isVisible(), 'counter lost the new name')
      await p.getByRole('button', { name: `Больше: ${product}` }).tap()
      const row = (await enteredRows(p, shop.id)).find(row => row.text === product)
      expect(row.values[shop.quantityPropId] === '3 л', `counter lost the unit on ${product}`)
    }

    const [litres, flag] = await store(p, data => ['number', 'checkbox'].map((type) => {
      const prop = { id: 'qty', name: 'Количество', type }
      const view = { shown: ['qty'] }
      if (type === 'number') {
        prop.unit = 'л'
        view.summary = { propId: 'qty', op: 'sum' }
      }
      const page = data.createPage({ title: type, quantityPropId: type === 'number' ? prop.id : null, props: [prop] })
      data.updatePage(page.id, { views: [{ ...page.views[0], ...view }] })
      return page.id
    }))
    await flush(p)
    await store(p, (data, pageId) => data.addRecord({ pageId, text: 'Молоко', values: { qty: 2 } }).id, litres)
    await store(p, (data, id) => data.updateProp(id, 'qty', { name: 'Объём' }), litres)
    await flush(p)
    await open(p, `/p/${litres}`, false)
    const milk = await enteredRows(p, litres)
    expect(milk.length === 1 && milk[0].text === 'Молоко' && milk[0].values.qty === 2, `expected numeric litres: ${JSON.stringify(milk)}`)
    expect((await p.locator('[data-view-summary]').innerText()).includes('2 л'), 'wrong litres total')
    await p.locator('[data-row-qty]').tap()
    await p.getByRole('button', { name: 'Больше: Молоко' }).tap()
    expect((await enteredRows(p, litres))[0].values.qty === 3, 'increment did not save 3 as a number')
    await send(p, 'Сыр 2 кг')
    expect((await enteredRows(p, litres)).some(r => r.text === 'Сыр 2 кг' && r.values.qty === undefined), 'mismatched unit captured as litres')

    await open(p, `/p/${flag}`, false)
    await send(p, 'Молоко 2 л')
    const before = (await enteredRows(p, flag))[0].values.qty
    expect(before === undefined || before === false, 'quantity text stored in a checkbox')
    const checkbox = p.getByRole('checkbox', { name: 'Количество — Молоко 2 л' })
    expect(await checkbox.isVisible() && !(await checkbox.isChecked()), 'quantity name replaced the checkbox with a counter')
    await checkbox.tap()
    expect((await enteredRows(p, flag))[0].values.qty === true, 'quantity checkbox did not save a boolean')
  } },

  ...[MOBILE, DESKTOP].map(device => ({
    id: `cbn-page-capture-${device === MOBILE ? 'phone' : 'desktop'}`,
    device,
    run: async (p) => {
      await open(p, '/', false)
      const { id, time } = await store(p, (data) => {
        const page = data.livePages.find(page => page.title === 'Быстрый старт')
        return { id: page.id, time: page.props.find(prop => prop.name === 'Время').id }
      })
      await open(p, `/p/${id}`, false)
      const desktop = device === DESKTOP
      const field = p.getByRole('textbox', { name: desktop ? 'Новая запись' : 'Запись', exact: true })
      if (desktop) await p.locator('[data-add-row]').filter({ hasText: 'Новая запись' }).first().click()
      await field.click()
      const titles = ['Репетиция 30 мин', '排练 30 分钟']
      for (const title of titles) {
        await field.fill(title)
        expect(!await p.locator('[data-captured-chip]').count(), `unexpected capture for ${title}`)
        await p.keyboard.press('Enter')
      }
      await flush(p)
      await open(p, `/p/${id}`, false)
      await p.getByRole('tab', { name: 'Таблица' }).click()
      const total = await p.locator('[data-view-summary]').innerText()
      const saved = await enteredRows(p, id)
      expect(saved.length === titles.length && titles.every(t => saved.some(r => r.text === t && r.values[time] === undefined)) && total.includes('10 мин'),
        `unexpected Quick Start capture: ${JSON.stringify(saved)}, total: ${total}`)

      // Dismissing a chip must not submit the row on blur, or suppress the next row's chip.
      const trips = await store(p, (data) => {
        const page = data.createPage({
          title: 'Маршруты',
          props: [
            { id: 'distance', name: 'Путь', type: 'number', unit: 'км' },
            { id: 'start', name: 'Туда', type: 'number', unit: 'мин' },
            { id: 'back', name: 'Обратно', type: 'number', unit: 'мин' },
            { id: 'url', name: 'Ссылка', type: 'url' }
          ]
        })
        data.updatePage(page.id, { views: [{ ...page.views[0], layout: 'table' }] })
        return page.id
      })
      await flush(p)
      await open(p, `/p/${trips}`, false)
      if (desktop) await p.locator('[data-table-add-row]').click()
      const input = desktop ? p.getByRole('textbox', { name: 'Новая запись в таблице' }) : field
      await input.click()
      await input.fill('Парк 2,50 км 15 мин https://map.test/park')
      const chips = p.locator('[data-captured-chip]')
      const link = chips.filter({ hasText: 'Ссылка' })
      await link.waitFor()
      expect(await chips.count() === 1, 'expected only a URL chip')
      if (desktop) await link.click()
      else await link.tap()
      expect(!await chips.count() && !(await enteredRows(p, trips)).length, 'dismissing the link submitted the row or kept the chip')
      await p.keyboard.press('Enter')
      await input.fill('Лес 3 км https://map.test/forest')
      await link.waitFor()
      await p.keyboard.press('Enter')
      await flush(p)
      await open(p, `/p/${trips}`, false)
      const records = await enteredRows(p, trips)
      const park = records.find(r => r.text === 'Парк 2,50 км 15 мин https://map.test/park')
      expect(records.length === 2 && park && !Object.keys(park.values).length
        && records.some(r => r.text === 'Лес 3 км' && r.values.url === 'https://map.test/forest' && Object.keys(r.values).length === 1),
      `incorrect table rows: ${JSON.stringify(records)}`)
      if (desktop) {
        await send(p, 'Встреча 4 км')
        expect(await store(p, data => data.recordsOf(data.inbox.id).some(r => r.text === 'Встреча 4 км')), 'quick capture followed the right pane')

        // A saved department applies on the page, unless a specific column was chosen.
        const shop = await store(p, (data) => {
          const page = data.livePages.find(q => q.template === 'shop')
          const dept = page.props.find(q => q.type === 'select')
          const [saved, column] = dept.options
          data.setSettings({ provider: 'custom', baseUrl: location.origin + '/composer-test', apiKey: 'fixture', modelId: 'fixture', keyState: 'ok', aiDepartment: true })
          data.updatePage(page.id, { departmentMemory: { [dept.id]: { zulu: saved.id } } })
          return { id: page.id, prop: dept.id, saved: saved.id, column: column.id }
        })
        await flush(p)
        await open(p, `/p/${shop.id}`, false)
        await p.locator('[data-add-row]').filter({ hasText: 'Новая запись' }).first().click()
        await field.fill('Zulu')
        await p.keyboard.press('Enter')
        expect((await enteredRows(p, shop.id))[0]?.values[shop.prop] === shop.saved, 'page add ignored a saved department')
        await store(p, (data, shop) => {
          const page = data.pages[shop.id]
          data.updatePage(page.id, { views: [{ ...page.views[0], layout: 'board', groupBy: shop.prop }] })
        }, shop)
        await flush(p)
        await open(p, `/p/${shop.id}`, false)
        const column = p.locator(`[data-board-col="${shop.column}"]`)
        await column.locator('[data-add-row]').click()
        await column.getByRole('textbox', { name: 'Новая запись' }).fill('Zulu')
        await p.keyboard.press('Enter')
        const products = await enteredRows(p, shop.id)
        expect(products.length === 2 && products.some(r => r.values[shop.prop] === shop.column), 'department history overrode an explicit column')
      }
    }
  })),

  ...[MOBILE, DESKTOP].map(device => ({
    id: `cbn-inbox-due-${device === MOBILE ? 'phone' : 'desktop'}`,
    device,
    run: async (p) => {
      const phone = device === MOBILE
      const press = locator => phone ? locator.tap() : locator.click()
      await p.clock.install({ time: new Date('2026-12-15T12:00:00+03:00') })
      await open(p, '/', false)
      const { inbox, today, id, other } = await store(p, (data, grouped) => {
        const pageId = data.inbox.id
        if (grouped) data.updateView(pageId, data.inbox.views[0].id, { groupBy: 'due' })
        return {
          inbox: pageId, today: data.livePages.find(q => q.kind === 'today').id,
          id: data.addRecord({ pageId, text: 'Позвонить в сервис' }).id,
          other: data.addRecord({ pageId, text: 'Забрать заказ' }).id
        }
      }, phone)
      await flush(p)
      await open(p, `/p/${inbox}`, false)
      const selector = `[data-tree-row="${id}"]`
      const row = p.locator(selector)
      const empty = row.getByRole('button', { name: /^Добавить срок/ })
      const filled = row.getByRole('button', { name: /^Срок:/ })
      const picker = p.locator('[data-date-picker]')
      const pick = name => press(picker.getByRole('button', { name, exact: true }))
      const read = () => store(p, (data, id) => data.records[id], id)
      if (phone) await p.getByRole('region', { name: 'Без срока' }).locator(selector).waitFor()
      else await row.hover()
      await press(empty)
      await pick('Сегодня')
      await pick('19:00')
      await pick('Каждый день')
      await pick('Готово')
      await picker.waitFor({ state: 'hidden' })
      const { pageId, due } = await read()
      expect(pageId === inbox && due?.date === '2026-12-15' && due.time === '19:00' && due.repeat?.unit === 'day', 'wrong Inbox date, time or recurrence')
      if (phone) await p.getByRole('region', { name: 'Сегодня' }).locator(selector).waitFor()
      expect(!await empty.count() && await filled.count() === 1, 'duplicate or missing due button')
      await flush(p)
      await open(p, `/p/${today}`, false)
      await press(p.locator('[data-rows]').getByText('Позвонить в сервис', { exact: true }))
      await p.waitForURL(`**/r/${id}`)
      await open(p, `/p/${inbox}`, false)
      await press(filled)
      await pick('Без срока')
      await empty.waitFor()
      expect(!(await read()).due && !await filled.count(), 'clearing the date left a value or a second button')
      await press(row.locator('[data-row-text]'))
      await p.waitForURL(`**/r/${id}`)
      await open(p, `/p/${inbox}`, false)
      const show = shown => store(p, (data, shown) => data.updateView(data.inbox.id, data.inbox.views[0].id, { shown }), shown)
      await empty.waitFor()
      await show([])
      await empty.waitFor({ state: 'detached' })
      await show(['due'])
      await empty.waitFor()
      await press(p.locator(`[data-tree-row="${other}"]`).getByRole('checkbox'))
      expect(await store(p, (data, id) => data.records[id].done, other), 'Inbox completion stopped working')
      await press(row.locator('[data-move]'))
      await press(p.locator('[data-places]').getByRole('button', { name: 'Задачи', exact: true }))
      await row.waitFor({ state: 'hidden' })
      expect((await read()).pageId !== inbox, 'move left the record in Inbox')
    }
  })),

  // 1. Unified DatePicker + native tick-to-reschedule with 8s undo
  { id: 'cbn-datepicker-repeat', device: MOBILE, run: async (p) => {
    await open(p, '/', false)
    const { pageId, recId, beforeDate } = await store(p, (data) => {
      const today = new Date()
      const pad = n => String(n).padStart(2, '0')
      const key = `${today.getFullYear()}-${pad(today.getMonth() + 1)}-${pad(today.getDate())}`
      const page = data.createPage({ title: 'Привычки', hasDone: true })
      const rec = data.addRecord({ pageId: page.id, text: 'Утренняя зарядка', due: { date: key } })
      return { pageId: page.id, recId: rec.id, beforeDate: key }
    })
    await flush(p)
    await open(p, `/p/${pageId}`, false)
    // Open DatePicker from inline DueButton on row
    await p.locator('main button', { hasText: /сегодня/i }).first().click()
    const picker = p.locator('[data-date-picker]')
    await picker.waitFor()
    const pick = name => picker.getByRole('button', { name, exact: true }).click()
    await pick('10:00')
    await pick('Каждый день')
    await pick('Нет')
    const timeOnly = await store(p, (data, id) => data.records[id].due, recId)
    await pick('Каждый день')
    await pick('Убрать время')
    const repeatOnly = await store(p, (data, id) => data.records[id].due, recId)
    const custom = picker.getByLabel('Своё время')
    await custom.fill('17:35')
    await picker.getByText('Убрать время').waitFor()
    await custom.fill('')
    await pick('Готово')
    await flush(p)
    await open(p, `/p/${pageId}`, false)
    await p.getByRole('button', { name: /^Срок:/ }).click()
    const reopened = await store(p, (data, id) => data.records[id].due, recId)
    const daily = due => due.date === beforeDate && !due.time && due.repeat?.unit === 'day'
    expect(timeOnly.date === beforeDate && timeOnly.time === '10:00' && !timeOnly.repeat && daily(repeatOnly) && daily(reopened),
      `clearing repeat, preset time and custom time: ${JSON.stringify({ timeOnly, repeatOnly, reopened })}`)
    expect(await custom.inputValue() === '' && await picker.getByRole('button', { name: 'Каждый день', pressed: true }).count(), 'incorrect schedule in reopened picker')
    await pick('10:00')
    await pick('Готово')
    await p.waitForTimeout(150)

    const updated = await store(p, (data, id) => data.records[id]?.due, recId)
    expect(updated?.time === '10:00' && updated?.repeat?.unit === 'day', `expected 10:00 daily repeat, got ${JSON.stringify(updated)}`)

    // Tick the recurring record -> advances due date, stays open, offers undo toast
    await p.locator('main [role="checkbox"]').first().click()
    await p.waitForTimeout(250)
    const afterTick = await store(p, (data, id) => ({ done: data.records[id]?.done, due: data.records[id]?.due }), recId)
    expect(!afterTick.done && afterTick.due?.date > beforeDate, `expected rescheduled open record, got ${JSON.stringify(afterTick)}`)
    const notice = p.locator('[data-notice]')
    await notice.waitFor()
    expect((await notice.innerText()).includes('Перенесено на'), `expected repeat toast, got ${await notice.innerText()}`)
    await notice.getByRole('button', { name: 'Отменить' }).click()
    await p.waitForTimeout(200)
    const afterUndo = await store(p, (data, id) => data.records[id]?.due?.date, recId)
    expect(afterUndo === beforeDate, `undo did not restore ${beforeDate}, got ${afterUndo}`)
  } },

  ...[MOBILE, DESKTOP].map(device => ({
    id: `cbn-board-department-${device === MOBILE ? 'phone' : 'desktop'}`,
    device,
    run: async (p) => {
      await open(p, '/', false)
      const { id, dept, dairy, qty } = await store(p, (data) => {
        const shop = data.livePages.find(page => page.template === 'shop')
        const dept = shop.props.find(prop => prop.name === 'Отдел')
        const qty = shop.props.find(prop => prop.name === 'Количество')
        const dairy = dept.options.find(option => option.name === 'Молочное')
        data.updatePage(shop.id, { views: [{ ...shop.views[0], layout: 'board', groupBy: dept.id }] })
        return { id: shop.id, dept: dept.id, dairy: dairy.id, qty: qty.id }
      })
      await flush(p)
      await open(p, `/p/${id}`, false)
      const col = p.locator(`[data-board-col="${dairy}"]`)
      if (device === MOBILE) {
        await p.locator(`[data-board-pill="${dairy}"]`).tap()
        await col.waitFor()
        await send(p, 'Молоко 2 л')
      } else {
        await col.locator('[data-add-row]').click()
        await col.getByRole('textbox', { name: 'Новая запись' }).fill('Молоко 2 л')
        await p.keyboard.press('Enter')
      }
      await flush(p)
      await open(p, `/p/${id}`, false)
      const rows = await enteredRows(p, id)
      expect(rows.length === 1 && rows[0].text === 'Молоко 2 л' && rows[0].values[qty] === undefined && rows[0].values[dept] === dairy,
        `expected milk in the chosen department after reload: ${JSON.stringify(rows)}`)
    }
  })),

  // 2. Upgraded BoardLayout: InlinePropChip, clickable DueButton, desktop per-column AddRow
  { id: 'cbn-board-props', device: DESKTOP, run: async (p) => {
    await open(p, '/', true)
    await p.locator('[data-home] [data-name]', { hasText: /^Цели$/ }).first().click()
    // The previous page already has a toolbar while navigation to Цели is pending.
    await p.locator('[data-page-bar]').getByRole('tab', { name: 'По статусу' }).waitFor()
    // Switch Цели to Board layout
    await p.locator('[data-page-customize]').click()
    const pop = p.getByRole('dialog', { name: 'Настройки страницы', exact: true })
    await pop.getByRole('button', { name: /Макет/ }).click()
    await p.getByRole('dialog', { name: 'Макет', exact: true }).getByRole('radio', { name: 'Доска' }).click()
    await p.keyboard.press('Escape')
    await p.keyboard.press('Escape')
    await p.waitForTimeout(200)

    const cols = p.locator('main section')
    await cols.first().waitFor()
    const colCount = await cols.count()
    expect(colCount >= 2, `expected board columns, got ${colCount}`)
    // Add card via per-column AddRow on second column
    const secondCol = cols.nth(1)
    await secondCol.getByRole('button', { name: /Новая запись/ }).click()
    await p.keyboard.type('Прочитать 12 книг')
    await p.keyboard.press('Enter')
    await p.waitForTimeout(250)
    expect((await secondCol.innerText()).includes('Прочитать 12 книг'), 'new board card not created inside target column')

    // Drag the new card from second column back into first column via pointer drag-and-drop
    const firstCol = cols.nth(0)
    const card = secondCol.locator('[data-board-card]', { hasText: 'Прочитать 12 книг' }).first()
    const cardBox = await card.boundingBox()
    const colBox = await firstCol.boundingBox()
    expect(cardBox && colBox, 'missing card or column bounding box for board drag')
    await p.mouse.move(cardBox.x + cardBox.width / 2, cardBox.y + cardBox.height / 2)
    await p.mouse.down()
    await p.mouse.move(cardBox.x + cardBox.width / 2 - 20, cardBox.y + cardBox.height / 2, { steps: 4 })
    await p.locator('[data-board-ghost]').waitFor()
    await p.mouse.move(colBox.x + colBox.width / 2, colBox.y + 80, { steps: 8 })
    await p.mouse.up()
    await p.waitForTimeout(250)
    expect((await firstCol.innerText()).includes('Прочитать 12 книг'), 'dragged board card did not land in first column')
    const notice = p.locator('[data-notice]')
    await notice.waitFor()
    await notice.getByRole('button', { name: 'Отменить' }).click()
    await p.waitForTimeout(250)
    expect((await secondCol.innerText()).includes('Прочитать 12 книг'), 'undo did not return dragged board card to second column')
  } },

  { id: 'cbn-calendar-month', device: MOBILE, run: async (p) => {
    await p.clock.setFixedTime(new Date('2027-12-16T12:00:00+03:00'))
    await open(p, '/', false)
    const pageId = await store(p, (data) => {
      const { id, views } = data.createPage({ title: 'Встречи' })
      data.updateView(id, views[0].id, { layout: 'calendar' })
      data.addRecord({ pageId: id, text: 'Обзор', due: { date: '2028-01-16' } })
      return id
    })
    await flush(p)
    await open(p, `/p/${pageId}`, false)
    const tap = name => p.getByRole('button', { name, exact: true }).tap()
    const next = () => tap('Следующий месяц')
    const selected = async (label) => {
      const days = p.getByRole('button', { name: /^\d+ /, pressed: true })
      const day = await days.count() === 1 && await days.getAttribute('aria-label')
      expect(day && day.split(',')[0] === label, `expected one selected date ${label}, got ${day}`)
    }
    await next()
    await p.getByRole('heading', { name: 'Январь 2028' }).waitFor()
    await selected('16 января')
    await p.getByText('Обзор', { exact: true }).waitFor()
    await p.getByRole('textbox', { name: 'Запись', exact: true }).tap()
    await p.getByText('На вс, 16 янв 2028', { exact: true }).waitFor()
    await send(p, 'Доклад')
    const date = await store(p, (data, id) => data.recordsOf(id).find(r => r.text === 'Доклад')?.due?.date, pageId)
    expect(date === '2028-01-16', `wrong calendar capture date: ${date}`)

    await tap('31 января')
    await next()
    await selected('29 февраля')
    await tap('Свернуть до недели')
    await selected('29 февраля')
    await tap('Показать месяц')
    await next()
    await selected('31 марта')
    await tap('Предыдущий месяц')
    await selected('29 февраля')
    await tap('29 февраля')
    await next()
    await selected('29 марта')
    await tap('Свернуть до недели')
    await tap('Следующая неделя')
    await selected('5 апреля')
    await tap('Показать месяц')
    await next()
    await selected('5 мая')
    await tap('Сегодня')
    await next()
    await selected('16 января')
  } },

  // 3. CalendarLayout desktop +N overflow popover and quick-add
  { id: 'cbn-calendar-overflow', device: DESKTOP, run: async (p) => {
    await p.clock.setFixedTime(new Date('2027-01-31T12:00:00+03:00'))
    await open(p, '/', false)
    const { pageId, day } = await store(p, (data) => {
      const now = new Date()
      const pad = n => String(n).padStart(2, '0')
      const key = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`
      const page = data.createPage({ title: 'События', hasDone: true })
      const calView = { ...page.views[0], layout: 'calendar' }
      data.updatePage(page.id, { views: [calView] })
      for (const [order, text] of ['Встреча', 'Поезд', 'Событие 3', 'Событие 4'].entries()) {
        data.addRecord({ pageId: page.id, text, order, due: { date: key, time: '07:30', repeat: { every: 1, unit: 'week' } } })
      }
      return { pageId: page.id, day: key }
    })
    await flush(p)
    await open(p, `/p/${pageId}`, false)
    await p.getByRole('button', { name: 'Следующий месяц' }).click()
    await p.getByRole('gridcell').getByRole('button', { name: '28 февраля', pressed: true }).waitFor()
    await p.getByRole('button', { name: 'Предыдущий месяц' }).click()
    await p.getByRole('gridcell').getByRole('button', { name: /^31 января/, pressed: true }).waitFor()
    for (const width of [900, 1024, 1440]) {
      await p.setViewportSize({ width, height: 900 })
      const title = p.getByRole('gridcell').getByText('Встреча', { exact: true })
      expect(await title.evaluate(el => el.clientWidth > 0 && el.scrollWidth <= el.clientWidth && el.scrollHeight <= el.clientHeight + 1),
        `recurring event title clipped at ${width}px`)
    }
    const moreBtn = p.locator('main button', { hasText: '+1 ещё' }).first()
    await moreBtn.waitFor()
    await moreBtn.click()
    const dialog = p.getByRole('dialog').last()
    await dialog.waitFor()
    expect((await dialog.innerText()).includes('Событие 4'), 'overflow 4th record missing from calendar day popover')
    await dialog.getByRole('button', { name: /Новая запись/ }).click()
    await p.keyboard.type('Событие 5')
    await p.keyboard.press('Enter')
    await p.waitForTimeout(250)
    const added = await store(p, (data, args) =>
      data.recordsOf(args.pageId).find(r => r.text === 'Событие 5')?.due?.date, { pageId, day })
    expect(added === day, `expected Событие 5 due on ${day}, got ${added}`)
  } },

  { id: 'cbn-page-search', device: MOBILE, run: async (p) => {
    await p.clock.setFixedTime(new Date('2026-12-15T12:00:00+03:00'))
    await open(p, '/', false)
    const pageId = await store(p, (data) => {
      const { id, views } = data.createPage({ title: 'План', props: [
        { id: 'stage', name: 'Этап', type: 'select', options: [{ id: 'draft', name: 'Черновик' }, { id: 'review', name: 'Проверка' }] }
      ] })
      const [list, done] = views
      data.updatePage(id, { views: [
        { ...list, groupBy: 'stage' },
        { ...list, id: 'board', name: 'Доска', layout: 'board', groupBy: 'stage' },
        { ...list, id: 'table', name: 'Таблица', layout: 'table' },
        { ...list, id: 'calendar', name: 'Календарь', layout: 'calendar' },
        done
      ] })
      const root = data.addRecord({ pageId: id, text: 'Проект А', values: { stage: 'draft' } })
      data.addRecord({ pageId: id, parentId: root.id, text: 'Деталь сметы' })
      data.addRecord({ pageId: id, parentId: root.id, text: 'Черновая сумма' })
      data.setSettings({ folded: [...data.settings.folded, `record:${root.id}`] })
      data.addRecord({ pageId: id, text: 'Деталь отчёта', done: true })
      data.addRecord({ pageId: id, text: 'Проект Б', values: { stage: 'review' }, due: { date: '2027-02-11' } })
      return id
    })
    await flush(p)
    await open(p, `/p/${pageId}`, false)
    const rows = p.locator('[data-rows]')
    const row = text => rows.getByText(text, { exact: true })
    const tap = name => p.getByRole('button', { name, exact: true }).tap()
    const tab = name => p.getByRole('tab', { name, exact: true }).tap()
    const search = p.getByRole('textbox', { name: 'Найти на странице' })
    const find = async (text) => {
      await tap('Найти на странице')
      await search.fill(text)
    }
    const close = () => tap('Закрыть поиск')
    const group = rows.getByRole('button', { name: /^Черновик/ })
    await group.tap()
    await row('Проект А').waitFor({ state: 'hidden' })
    await find('Деталь')
    await row('Деталь сметы').waitFor()
    await row('Деталь отчёта').waitFor()
    expect(await rows.locator('[data-row-text]').count() === 2, 'search included a parent or sibling')
    await close()
    expect(await group.getAttribute('aria-expanded') === 'false', 'search opened a saved group')
    await group.tap()
    await row('Проект А').waitFor()
    // The completed section may still be leaving while the active group is opening.
    await row('Деталь отчёта').waitFor({ state: 'hidden' })
    expect(!await row('Деталь сметы').isVisible() && !await row('Деталь отчёта').isVisible(), 'search changed folds')

    await tab('Доска')
    const draft = rows.locator('[data-board-pill="draft"]')
    await draft.tap()
    await find('Проект')
    await row('Проект Б').waitFor()
    await p.locator('main header').getByRole('button', { name: 'Действия со страницей' }).tap()
    await p.getByText('Выбрать записи', { exact: true }).tap()
    await tap('Все видимые')
    await p.locator('[data-bulk-bar]').getByText('Выбрано: 2').waitFor()
    await p.locator('[data-bulk-cancel]').tap()
    await search.fill('Проект Б')
    await row('Проект А').waitFor({ state: 'hidden' })
    expect(await row('Проект Б').isVisible(), 'inactive column hid a match')
    await close()
    await row('Проект А').waitFor()
    expect(await draft.getAttribute('aria-selected') === 'true' && !await row('Проект Б').isVisible(), 'search changed board stage')

    await tab('Таблица')
    await rows.locator('table').waitFor()
    await find('Деталь')
    await row('Проект А').waitFor({ state: 'hidden' })
    expect(await rows.locator('tbody tr').count() === 1 && await row('Деталь сметы').isVisible(), 'wrong table subtree')
    await search.fill('неизвестно')
    const empty = row('Ничего не нашлось')
    await empty.waitFor()
    expect(await empty.evaluate(el => el.getBoundingClientRect().right <= innerWidth), 'empty state outside viewport')
    await close()

    await tab('Календарь')
    await tap('17 декабря')
    await tap('Свернуть до недели')
    await find('Проект')
    await row('Проект Б').waitFor()
    await rows.getByRole('heading', { name: /11 февраля 2027/ }).waitFor()
    expect(await row('Проект А').isVisible(), 'calendar lost undated match')
    await close()
    await p.getByRole('button', { name: 'Показать месяц' }).waitFor()
    await rows.getByRole('button', { name: '17 декабря', pressed: true }).waitFor()
  } },

  { id: 'cbn-today-search', device: MOBILE, run: async (p) => {
    await p.clock.setFixedTime(new Date('2026-12-15T12:00:00+03:00'))
    await open(p, '/', false)
    const [pageA, pageB] = await store(p, (data) => {
      const projectPage = id => data.createPage({
        title: `Проекты ${id}`, hasDone: true,
        props: [{ id, name: 'Проект', type: 'select', options: [{ id: `north-${id}`, name: 'Север' }, { id: 'south', name: 'Юг' }] }]
      })
      const a = projectPage('a')
      const b = projectPage('b')
      const parent = data.addRecord({ pageId: a.id, text: 'Текущая задача', values: { a: 'north-a' }, due: { date: '2026-12-15' } })
      data.addRecord({ pageId: a.id, parentId: parent.id, text: 'Подпункт со сроком', due: { date: '2026-12-15' } })
      data.addRecord({ pageId: a.id, parentId: parent.id, text: 'Подпункт без срока', done: true, doneAt: Date.now() })
      data.addRecord({ pageId: b.id, text: 'Просроченная задача', values: { b: 'north-b' }, due: { date: '2026-12-14' } })
      data.addRecord({ pageId: b.id, text: 'Будущая задача', values: { b: 'north-b' }, due: { date: '2026-12-17' } })
      data.addRecord({ pageId: a.id, text: 'Завершённая задача', values: { a: 'north-a' }, done: true, doneAt: Date.now() })
      data.addRecord({ pageId: b.id, text: 'Другая задача', values: { b: 'south' }, due: { date: '2026-12-15' } })
      data.setSettings({ folded: [...data.settings.folded, 'today-week:folded'] })
      return [a.id, b.id]
    })
    await flush(p)
    await p.locator('[data-home] [data-name]', { hasText: /^Сегодня$/ }).first().tap()
    const week = p.getByRole('button', { name: /На неделе/ })
    const done = p.getByRole('button', { name: /Выполнено сегодня/ })
    const row = text => p.locator('[data-rows]').getByText(text, { exact: true })
    expect(await week.getAttribute('aria-expanded') === 'false', 'week should start folded')
    await p.getByRole('button', { name: 'Найти на странице' }).tap()
    const search = p.getByRole('textbox', { name: 'Найти на странице' })
    await search.fill('Север')
    await row('Другая задача').waitFor({ state: 'hidden' })
    const matches = [
      [pageA, 'Сегодня', 'Текущая задача'],
      [pageB, 'Просрочено', 'Просроченная задача'],
      [pageB, 'На неделе', 'Будущая задача'],
      [pageA, 'Выполнено сегодня', 'Завершённая задача']
    ]
    for (const [, name, text] of matches) {
      const group = p.locator('[data-rows]').getByRole('region', { name, exact: true })
      expect(await row(text).count() === 1, `expected one result for ${text}`)
      expect(await group.getByText(text, { exact: true }).isVisible(), `owner property search missed ${text} in ${name}`)
    }
    expect(!await week.isVisible() && !await done.isVisible(), 'search results should have static headings')
    await search.fill('Будущая')
    await row('Текущая задача').waitFor({ state: 'hidden' })
    expect(await row('Будущая задача').isVisible(), 'folded week hid a title match')
    await search.fill('')
    await row('Другая задача').waitFor()
    expect(await week.getAttribute('aria-expanded') === 'false' && await done.getAttribute('aria-expanded') === 'false', 'search changed the folds')
    expect(!await row('Будущая задача').isVisible() && !await row('Завершённая задача').isVisible(), 'clearing search left folded rows visible')
    await search.fill('Подпункт')
    const dated = p.getByRole('checkbox', { name: 'Отметить «Подпункт со сроком»' })
    await dated.tap()
    const completed = p.getByRole('region', { name: 'Выполнено сегодня' })
    await completed.getByText('Подпункт со сроком').waitFor()
    expect(!await row('Подпункт без срока').isVisible(), 'undated checklist item leaked into Today')
    await dated.tap()
    await completed.waitFor({ state: 'hidden' })
    await dated.waitFor()
    expect(!await dated.isChecked(), 'reopened child did not return to today')

    await flush(p)
    for (const pageId of [pageA, pageB]) {
      await open(p, `/p/${pageId}`, false)
      await p.getByRole('button', { name: 'Найти на странице' }).tap()
      await search.fill('Север')
      const expected = matches.filter(([id]) => id === pageId)
      for (const [, , text] of expected) await row(text).waitFor()
      expect(await p.locator('[data-rows] [data-row-text]').count() === expected.length, 'source search included an unrelated record')
    }
  } },

  // 4. Сегодня: undo only deadlines that still match, even before a tab notification arrives.
  ...['notified', 'delayed', 'solo'].map(mode => ({
    id: mode === 'solo' ? 'cbn-today-rescue' : `cbn-today-rescue-phone-${mode}`,
    device: mode === 'solo' ? DESKTOP : MOBILE,
    run: async (p) => {
      await open(p, '/', false)
      const ids = await store(p, (data) => {
        const pageId = data.createPage({ title: 'Дела', template: 'todo', hasDone: true }).id
        const first = data.addRecord({ pageId, text: 'Счёт', due: { date: '2026-01-10' } })
        const second = data.addRecord({ pageId, text: 'Урок', due: { date: '2026-01-11', time: '10:00', repeat: { every: 1, unit: 'week' } } })
        return [first.id, second.id]
      })
      await flush(p)
      const press = locator => mode === 'solo' ? locator.click() : locator.tap()
      await press(p.locator('[data-home] [data-name]', { hasText: /^Сегодня$/ }).first())
      const rescue = p.getByRole('button', { name: 'Перенести на сегодня' })
      await press(rescue)
      await rescue.waitFor({ state: 'detached' })
      const notice = p.locator('[data-notice]')
      await notice.waitFor()
      expect((await notice.innerText()).includes('Перенесено на сегодня: 2'), `unexpected rescue toast: ${await notice.innerText()}`)
      const undo = notice.getByRole('button', { name: 'Отменить' })
      if (mode === 'solo') {
        await press(undo)
        await rescue.waitFor()
        const [first, second] = await store(p, (data, ids) => ids.map(id => data.records[id].due.date), ids)
        expect(first === '2026-01-10' && second === '2026-01-11', 'undo did not restore both overdue items')
        return
      }

      const delayed = mode === 'delayed'
      await flush(p)
      const peer = await p.context().newPage()
      await open(peer, '/', false)
      await store(peer, async (data, { ids, delayed }) => {
        const [bill, lesson] = ids.map(id => data.records[id].due)
        const today = new Date().toLocaleDateString('sv-SE')
        if (bill.date !== today || lesson.date !== today || lesson.time !== '10:00' || lesson.repeat?.unit !== 'week')
          throw new Error('rescue did not move both records to today with their schedules')
        if (delayed) BroadcastChannel.prototype.postMessage = () => {}
        data.updateRecord(ids[0], { due: { date: '2099-01-07' } })
        await data.flush()
      }, { ids, delayed })
      const bill = p.locator('[data-rows]').getByText('Счёт', { exact: true })
      await bill.waitFor({ state: delayed ? 'visible' : 'hidden' })
      await press(undo)
      await rescue.waitFor()
      const warned = await shows(notice.filter({ hasText: 'Не всё удалось отменить' }))
      await flush(p)
      await open(p, '/', false)
      const [saved, restored] = await store(p, (data, ids) => ids.map(id => data.records[id].due), ids)
      expect(saved.date === '2099-01-07', `rescue undo overwrote the peer deadline with ${saved.date}`)
      expect(restored.date === '2026-01-11' && restored.time === '10:00' && restored.repeat?.unit === 'week', 'undo did not restore the unchanged lesson')
      expect(warned, 'partial rescue undo did not report the conflict')
    }
  })),

  // 5. Universal filters (checkbox), Table column sort, and opt-in Итого metric strip
  { id: 'cbn-filter-sort-summary', device: DESKTOP, run: async (p) => {
    await open(p, '/', false)
    const pageId = await store(p, (data) => {
      const page = data.createPage({
        title: 'Бюджет',
        hasDone: true,
        props: [
          { id: 'sum', name: 'Сумма', type: 'number', unit: '₽' },
          { id: 'paid', name: 'Оплачено', type: 'checkbox' }
        ]
      })
      const v = {
        ...page.views[0],
        layout: 'table',
        shown: ['sum', 'paid'],
        summary: { propId: 'sum', op: 'sum' }
      }
      data.updatePage(page.id, { views: [v] })
      data.addRecord({ pageId: page.id, text: 'Интернет', values: { sum: 700, paid: true } })
      data.addRecord({ pageId: page.id, text: 'Аренда', values: { sum: 35000, paid: false } })
      data.addRecord({ pageId: page.id, text: 'Кофе', values: { sum: 300, paid: true } })
      return page.id
    })
    await flush(p)
    await open(p, `/p/${pageId}`, false)
    const summary = p.locator('[data-view-summary]')
    await summary.waitFor()
    expect((await summary.innerText()).includes('36') && (await summary.innerText()).includes('₽'), `unexpected summary: ${await summary.innerText()}`)

    // Sort by Сумма descending via Table column header
    await p.locator('[data-table-col]', { hasText: 'Сумма' }).click()
    await p.getByRole('button', { name: 'По убыванию' }).click()
    await p.waitForTimeout(200)
    const firstRow = await p.locator('tbody tr').first().innerText()
    expect(firstRow.includes('Аренда'), `expected Аренда first after desc sort, got ${firstRow}`)

    // Filter by checkbox Оплачено = Отмечено via ViewFilter
    await p.getByRole('button', { name: 'Фильтр и сортировка' }).click()
    const filterDialog = p.getByRole('dialog', { name: 'Фильтр и сортировка' })
    await filterDialog.waitFor()
    await filterDialog.getByRole('button', { name: /Оплачено/ }).click()
    await p.getByRole('dialog', { name: 'Оплачено' }).getByRole('radio', { name: 'Отмечено', exact: true }).click()
    await p.keyboard.press('Escape')
    await p.waitForTimeout(200)
    expect(await p.locator('tbody tr').count() === 2, `expected 2 paid rows, got ${await p.locator('tbody tr').count()}`)
    expect((await summary.innerText()).includes('1') && (await summary.innerText()).includes('000'), `filtered summary should be 1 000 ₽, got ${await summary.innerText()}`)
  } },

  // 6. Property-indexed global search with status pills + inline + Связать LinkPicker & progress
  { id: 'cbn-search-hub', device: DESKTOP, run: async (p) => {
    await open(p, '/', false)
    const recId = await store(p, (data) => {
      const page = data.createPage({
        title: 'Покупки онлайн',
        hasDone: true,
        props: [{ id: 'url', name: 'Сайт', type: 'url' }]
      })
      const r2 = data.addRecord({ pageId: page.id, text: 'Куртка', done: true, values: { url: 'https://ozon.ru/jacket' } })
      data.addRecord({ pageId: page.id, text: 'Сравнить размеры' })
      const r1 = data.addRecord({ pageId: page.id, text: 'Кроссовки', values: { url: 'https://ozon.ru/sneakers' }, due: { date: '2026-12-20' }, links: [r2.id] })
      return r1.id
    })
    await flush(p)
    // Open Ctrl+K search and match by custom URL property
    await p.keyboard.press('Control+k')
    const searchInput = p.getByRole('combobox').or(p.locator('input[placeholder*="Найти"]')).first()
    await searchInput.waitFor()
    await searchInput.fill('ozon.ru')
    await p.waitForTimeout(200)
    const dialog = p.getByRole('dialog').last()
    const list = dialog.locator('#find-list')
    expect((await list.innerText()).includes('Кроссовки') && (await list.innerText()).includes('Куртка'), 'property-indexed search missed URL matches')
    await dialog.getByRole('button', { name: 'Со сроком', exact: true }).click()
    await p.waitForTimeout(150)
    expect((await list.innerText()).includes('Кроссовки') && !(await list.innerText()).includes('Куртка'), 'Со сроком pill did not filter search results')
    await p.keyboard.press('Escape')

    // Open record and link an existing record directly via inline + Связать («Связано»)
    await open(p, `/r/${recId}`, false)
    await p.locator('[data-hub-progress]').waitFor()
    expect((await p.locator('[data-hub-progress]').innerText()).includes('Выполнено 1 из 1'), 'initial hub progress mismatch')
    await p.locator('[data-inline-link]').click()
    const linkDialog = p.getByRole('dialog', { name: 'Связать' })
    await linkDialog.waitFor()
    await linkDialog.getByPlaceholder('Страницы и записи').fill('Сравнить размеры')
    await p.waitForTimeout(150)
    await linkDialog.getByRole('button', { name: /Сравнить размеры/ }).click()
    await p.keyboard.press('Escape')
    await p.waitForTimeout(200)
    expect((await p.locator('[data-hub-progress]').innerText()).includes('Выполнено 1 из 2'), 'hub progress did not update after linking record')
  } },

  // 7. Capture pills (with × restore), Batch Inbox Triage, Note Distillation, and clean /journal redirect
  { id: 'cbn-capture-triage-distill', device: DESKTOP, run: async (p) => {
    await open(p, '/', false)
    const { shopId, recId } = await store(p, (data) => {
      const shop = data.createPage({
        title: 'Вишлист',
        hasDone: true,
        props: [
          { id: 'price', name: 'Цена', type: 'number', unit: '₽' },
          { id: 'url', name: 'Ссылка', type: 'url' }
        ]
      })
      data.addRecord({ pageId: data.inbox.id, text: 'Входящая задача 1' })
      data.addRecord({ pageId: data.inbox.id, text: 'Входящая задача 2' })
      const rec = data.addRecord({
        pageId: shop.id,
        text: 'План поездки',
        body: {
          type: 'doc',
          content: [
            { type: 'paragraph', content: [{ type: 'text', text: '- Купить билеты завтра в 07:30' }] },
            { type: 'paragraph', content: [{ type: 'text', text: '- Забронировать отель' }] }
          ]
        }
      })
      return { shopId: shop.id, recId: rec.id }
    })
    await flush(p)

    // A) Only the URL is extracted. The amount stays in the title.
    await open(p, `/p/${shopId}`, false)
    const box = p.getByRole('textbox', { name: 'Запись', exact: true })
    await box.click()
    await p.locator('[data-chip="main"]').click()
    await p.locator('[data-places]').getByRole('button', { name: 'Вишлист', exact: true }).click()
    await p.keyboard.type('Рюкзак 4500 ₽ https://bag.test/pro')
    await p.waitForTimeout(150)
    const chips = p.locator('[data-captured-chip]')
    expect(await chips.count() === 1 && await chips.filter({ hasText: 'Ссылка' }).isVisible(), 'expected one URL chip')
    await p.keyboard.press('Enter')
    await p.waitForTimeout(250)
    const saved = await store(p, (data, id) => data.recordsOf(id).find(r => r.text.includes('Рюкзак')), shopId)
    expect(!!saved && saved.text.includes('4500') && saved.values.url === 'https://bag.test/pro' && saved.values.price === undefined,
      `unexpected captured record: ${JSON.stringify(saved)}`)

    // B) Batch Inbox Triage
    await p.keyboard.press('Escape')
    await p.locator('[data-home] [data-name]', { hasText: /^Входящие$/ }).first().click()
    const triageBtn = p.locator('[data-inbox-triage-btn]')
    await triageBtn.waitFor()
    await triageBtn.click()
    const triage = p.locator('[data-inbox-triage]')
    await triage.waitFor()
    expect((await triage.innerText()).includes('Входящая задача 1'), 'inbox triage sheet missing open inbox items')
    await p.keyboard.press('Escape')

    // C) Explicit Note Distillation on record -> creates subitems with undo
    await flush(p)
    await open(p, `/r/${recId}`, false)
    await p.getByRole('button', { name: 'Действия с записью' }).first().click()
    await p.getByRole('menuitem', { name: 'Разложить заметку на подпункты' }).click()
    const distill = p.locator('[data-distill-sheet]')
    await distill.waitFor()
    await distill.locator('[data-distill-apply]').click()
    await p.waitForTimeout(250)
    const subs = await store(p, (data, id) => data.subitemsOf(id).map(r => ({ text: r.text, due: r.due })), recId)
    expect(subs.length === 2, `expected 2 distilled subitems, got ${subs.length}`)
    expect(subs.some(r => r.text === 'Купить билеты завтра в 07:30' && !r.due), 'offline distillation changed a typed schedule')

    // D) Retired /journal route redirects cleanly off /journal (to / or desktop's open /p/ page) with one unified FlowField
    await open(p, '/journal', false)
    expect(new URL(p.url()).pathname !== '/journal', `expected /journal to redirect away from /journal, got ${p.url()}`)
    expect(await p.locator('[data-composer]').count() === 1, `expected single unified FlowField after /journal redirect, got ${await p.locator('[data-composer]').count()}`)
  } },

  // 8. Rich note blocks: Callout (::), Code block (``` + copy), Toggle (>> + collapse/persist)
  { id: 'cbn-rich-blocks', device: DESKTOP, run: async (p) => {
    await open(p, '/', false)
    const recId = await store(p, (data) => {
      const page = data.createPage({ title: 'Заметки', hasDone: false })
      const rec = data.addRecord({ pageId: page.id, text: 'Блоки редактора' })
      return rec.id
    })
    await flush(p)
    await open(p, `/r/${recId}`, false)
    const editor = p.locator('.body-text[role="textbox"]').first()
    await editor.waitFor()
    await editor.click()

    // 1) Callout via :: input rule
    await p.keyboard.type(':: Важное напоминание')
    await p.locator('[data-type="callout"]').waitFor()
    await p.keyboard.press('Enter')
    await p.keyboard.press('Enter')

    // 2) Code block via slash command (/код) + copy button
    await p.keyboard.type('/код')
    const slash = p.getByRole('listbox', { name: 'Вставить' })
    await slash.waitFor()
    await p.keyboard.press('Enter')
    await p.locator('[data-type="codeBlock"]').waitFor()
    await p.keyboard.type('const x = 42')
    const copyBtn = p.locator('.body-code-copy').first()
    await copyBtn.click()
    await copyBtn.filter({ hasText: 'Скопировано' }).waitFor({ timeout: 3000 })

    // Exit code block with triple Enter and create Toggle via >> input rule
    await p.keyboard.press('Enter')
    await p.keyboard.press('Enter')
    await p.keyboard.press('Enter')
    await p.keyboard.type('>> Секция деталей')
    const toggle = p.locator('[data-type="details"]').first()
    await toggle.waitFor()
    await p.keyboard.press('Enter')
    await p.keyboard.type('Скрытый текст внутри')

    // Collapse toggle -> hides content and persists after save & reload
    await toggle.locator('.body-toggle-btn').click()
    await p.waitForTimeout(550)
    expect((await toggle.getAttribute('data-open')) === 'false', 'toggle did not collapse')
    expect(!(await toggle.locator('.body-toggle-content').isVisible()), 'collapsed toggle content is still visible')
    await flush(p)

    await open(p, `/r/${recId}`, false)
    const reloaded = p.locator('[data-type="details"]').first()
    await reloaded.waitFor()
    expect((await reloaded.getAttribute('data-open')) === 'false', 'collapsed toggle state did not persist after reload')
    await reloaded.locator('.body-toggle-btn').click()
    expect(await reloaded.locator('.body-toggle-content').isVisible(), 're-expanded toggle content did not appear')
  } },

  ...[MOBILE, DESKTOP].map(device => ({
    id: `cbn-templates-gallery-${device === MOBILE ? 'phone' : 'desktop'}`,
    device,
    run: async (p) => {
      const phone = device === MOBILE
      const press = locator => phone ? locator.tap() : locator.click()
      await open(p, '/', false)

      // 1) Open gallery from Главная «⋯ → Шаблоны»
      await press(p.getByRole('button', { name: 'Меню Главной' }))
      await press(p.locator('[data-home-menu]').getByRole('menuitem', { name: 'Шаблоны' }))
      const gallery = p.locator('[data-templates-gallery]')
      await gallery.waitFor()

      // 2) Inspect «Проекты» live preview & switch tabs inside preview
      await press(gallery.locator('[data-template-item="builtin:projects"]'))
      const preview = gallery.locator('[data-template-preview]')
      await preview.waitFor()
      const tableTab = preview.getByRole('tab', { name: 'Таблица' })
      await press(tableTab)
      expect((await tableTab.getAttribute('aria-selected')) === 'true', 'preview tab did not switch to Таблица')

      // 3) Switch to «Быстрый старт» and create a new page -> verify zero fresh-tint / fresh-bar flash
      if (phone) await press(gallery.locator('[data-template-back]'))
      await press(gallery.locator('[data-template-item="builtin:quick-start"]'))
      await press(gallery.locator('[data-template-apply]'))
      await p.waitForURL(/\/p\//)
      await p.locator('[data-rows]').waitFor()
      expect((await p.locator('.fresh-tint, .fresh-bar').count()) === 0, 'Quick Start flashed fresh-tint/fresh-bar')

      // 4) Save page as a personal template via PageMenu «Сохранить как шаблон» (with records)
      await press(p.locator('main header').getByRole('button', { name: 'Действия со страницей' }))
      await press(p.getByText('Сохранить как шаблон', { exact: true }))
      const form = p.locator('[data-save-template-form]')
      await form.waitFor()
      await form.locator('[data-save-template-title] input, input[data-save-template-title]').first().fill('Мой старт')
      await press(form.locator('[data-save-template-include-records]'))
      await press(form.locator('[data-save-template-submit]'))
      await form.waitFor({ state: 'hidden' })

      // 5) Create a blank page with a custom title and apply the saved template from PageStarters «Шаблоны»
      const blankId = await store(p, async (data) => {
        const page = data.createPage({ title: 'Копия старта' })
        await data.flush()
        return page.id
      })
      await open(p, `/p/${blankId}`, false)
      const starters = p.locator('[data-starters]')
      await starters.waitFor()
      await press(starters.getByRole('button', { name: 'Шаблоны' }))
      await gallery.waitFor()
      const userItem = gallery.locator('[data-user-templates] button', { hasText: 'Мой старт' }).first()
      await userItem.waitFor()
      await press(userItem)
      await press(gallery.locator('[data-template-apply]'))
      await gallery.waitFor({ state: 'hidden' })
      await p.locator('[data-rows]').waitFor()
      expect((await p.locator('.fresh-tint, .fresh-bar').count()) === 0, 'User template records flashed fresh-tint/fresh-bar')
      const applied = await store(p, (data, id) => ({
        title: data.pages[id]?.title,
        rows: data.recordsOf(id).length,
        inLive: data.livePages.some(x => x.kind === 'template')
      }), blankId)
      expect(applied.title === 'Копия старта', `custom blank title overwritten: ${applied.title}`)
      expect(applied.rows === 7, `expected 7 starter rows from user template, got ${applied.rows}`)
      expect(!applied.inLive, 'saved template leaked into livePages')
    }
  }))
]
