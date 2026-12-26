// Notion-minimal UX & visual polish round (Antigravity context-anchored composer): pages as writing contexts,
// single-surface FlowField with inline bottom action row & interior adaptive footer, calm borderless headers/settings,
// mobile long-press «Записать сюда» + desktop hover-reveal target, and verified logic fixes (no search hijack,
// isolated Search outbox, collecting-page context).
import { DESKTOP, MOBILE, expect, open, store } from './lib.mjs'

const card = (p, name) => p.locator('[data-home] [role="listitem"]').filter({ has: p.locator('[data-name]', { hasText: new RegExp(`^${name}$`) }) }).first()
const titleBox = p => p.getByRole('textbox', { name: 'Запись', exact: true })
const noteBox = p => p.getByRole('textbox', { name: 'Заметка', exact: true })
const mainChip = p => p.locator('[data-chip="main"]')
const places = p => p.locator('[data-places]')
const tray = p => p.locator('[data-composer-tray]')
const deadline = p => p.locator('[data-context-bar] [data-date-chip]')
const notice = p => p.locator('[data-notice]')
const text = l => l.innerText().then(t => t.replace(/\s+/g, ' ').trim())
const isFocused = l => l.evaluate(e => e === document.activeElement || e.contains(document.activeElement))
const recs = (p, page) => store(p, (data, name) => data.liveRecords
  .filter(r => !r.seed && (!name || data.pages[r.pageId]?.title === name))
  .map(r => ({ text: r.text, page: data.pages[r.pageId]?.title, due: r.due, note: (r.body?.content ?? []).map(b => (b.content ?? []).map(c => c.text ?? '').join('')).join('\n') })), page)

async function openToday(p) {
  await p.getByRole('link', { name: 'Сегодня' }).first().tap()
  await p.waitForURL(/\/p\//)
  await p.waitForFunction(() => document.title.startsWith('Сегодня ·'))
  await p.locator('[aria-placeholder="Записать на сегодня…"]').tap()
}

async function hold(p, locator) {
  const box = await locator.boundingBox()
  const x = box.x + box.width / 2
  const y = box.y + box.height / 2
  const cdp = await p.context().newCDPSession(p)
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] })
  await p.waitForTimeout(500)
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
  await cdp.detach()
}

export default [
  // 1. Clean Notion-minimal Home surfaces, compact top shortcuts, direct Settings in header, single-surface composer, no clutter
  ...['light', 'dark'].map(colorScheme => ({
    id: `ag-1-home-surfaces-${colorScheme}`,
    device: { ...MOBILE, colorScheme },
    run: async (p) => {
      await open(p, '/', false)
      const bg = await p.locator('[data-home]').evaluate((el) => {
        const screen = el.parentElement.parentElement
        return getComputedStyle(screen).backgroundColor
      })
      const expected = colorScheme === 'light' ? 'rgb(255, 255, 255)' : 'rgb(19, 27, 34)'
      expect(bg === expected, `phone home bg: ${bg} (expected ${expected})`)
      expect(await p.locator('[data-header-settings]').isVisible(), 'no direct Settings button in header')
      expect(!(await p.locator('[data-home-journal]').count()), 'retired Журнал shortcut still shown on Home')
      expect(await p.locator('[data-composer]').isVisible(), 'no single-surface composer')
      // Selected page chip and + toolbar stay hidden while composer input is inactive (Antigravity behavior)
      expect(!(await mainChip(p).count()), 'selected page chip visible at rest')
      expect(!(await p.locator('[data-composer-add]').count()), '+ trigger visible at rest')
      // Mobile rows keep zero permanent + buttons and no resting active-context fill on Входящие
      expect(!(await p.locator('[data-home] [data-target-context]').count()), 'permanent + target buttons shown on mobile Home rows')
      const inboxBg = await card(p, 'Входящие').evaluate(el => getComputedStyle(el).backgroundColor)
      expect(inboxBg === 'rgba(0, 0, 0, 0)', `resting fill shown on mobile Входящие: ${inboxBg}`)
      // Focusing composer reveals selected page chip ABOVE the card (Antigravity) and + trigger without mounting a dimming wash
      await titleBox(p).click()
      await p.waitForTimeout(150)
      expect(await mainChip(p).isVisible() && await p.locator('[data-composer-add]').isVisible(), 'composer chip or + trigger missing when input active')
      const [chipBox, cardBox] = await Promise.all([mainChip(p).boundingBox(), p.locator('[data-composer]').boundingBox()])
      expect(chipBox.y + chipBox.height <= cardBox.y + 1, `selected page chip not above composer card: ${JSON.stringify({ chipBox, cardBox })}`)
      expect(!(await p.locator('.field-wash').count()), 'dimming wash still mounted over list')
      expect(await card(p, 'Покупки').isVisible(), 'page list obscured while composer focused')
      // Pressing Escape hides the selected page chip again
      await p.keyboard.press('Escape')
      await p.waitForTimeout(120)
      expect(!(await mainChip(p).count()), 'selected page chip stayed visible after closing input')
    }
  })),

  // 2. Pages as contexts on phone (long-press «Записать сюда») + no Search hijack on «Найти…» records
  { id: 'ag-2-page-row-target-phone', device: MOBILE, run: async (p) => {
    await open(p, '/', false)
    const prompt = await titleBox(p).getAttribute('aria-placeholder')
    await hold(p, card(p, 'Покупки').locator('a'))
    await p.locator('[data-home-hold-menu]').getByRole('menuitem', { name: 'Записать сюда' }).click()
    await p.waitForTimeout(150)
    expect(new URL(p.url()).pathname === '/', 'Записать сюда navigated away from Главная')
    expect(await text(mainChip(p)) === 'Покупки', `context chip: ${await text(mainChip(p))}`)
    expect(await isFocused(titleBox(p)), 'Записать сюда did not focus composer input')
    await p.keyboard.type('Купить сыр')
    await p.keyboard.press('Enter')
    await p.waitForTimeout(250)
    expect((await recs(p, 'Покупки')).some(r => r.text === 'Сыр'), `record not filed in Покупки: ${JSON.stringify(await recs(p))}`)
    expect((await text(notice(p))).startsWith('Добавлено в Покупки'), `notice: ${await text(notice(p))}`)
    // Typing «Найти нового стоматолога» saves a record instead of hijacking into Search
    await mainChip(p).click()
    await places(p).getByRole('button', { name: 'Входящие', exact: true }).click()
    await p.waitForTimeout(100)
    await p.keyboard.type('Найти нового стоматолога')
    await p.keyboard.press('Enter')
    await p.waitForTimeout(250)
    expect((await recs(p, 'Входящие')).some(r => r.text === 'Найти нового стоматолога'), `search-like phrase hijacked: ${JSON.stringify(await recs(p))}`)
    // On a page, switching the destination also switches the available template and its contents.
    await store(p, (data) => {
      const ideas = data.livePages.find(page => page.title === 'Идеи')
      const tpl = data.createTemplate(ideas.id, 'Шаблон идеи')
      data.updateTemplate(tpl.id, { body: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Из шаблона' }] }] } })
    })
    await p.keyboard.press('Escape')
    await card(p, 'Задачи').locator('a').click()
    await p.waitForURL(/\/p\//)
    await titleBox(p).click()
    await mainChip(p).click()
    await places(p).getByRole('button', { name: 'Идеи', exact: true }).click()
    await p.locator('[data-composer-add]').click()
    await p.getByRole('menuitem', { name: 'Шаблон идеи' }).click()
    await titleBox(p).fill('Новая идея')
    await p.keyboard.press('Enter')
    expect((await recs(p, 'Идеи')).some(r => r.text === 'Новая идея' && r.note === 'Из шаблона'), 'template from selected page not applied')
    expect(prompt === 'Записать во Входящие…', 'unclear initial phone prompt')
  } },

  // 3. Progressive disclosure (+) inside active composer, Escape/dismiss/Ctrl+Enter, zero popover overlap
  { id: 'ag-3-progressive-disclosure', device: MOBILE, run: async (p) => {
    await open(p, '/', false)
    expect(!(await noteBox(p).count()), 'note field visible before requested')
    expect(!(await tray(p).count()), 'adaptive footer visible while empty')
    await titleBox(p).click()
    await p.waitForTimeout(120)
    await p.locator('[data-composer-add]').click()
    const addMenu = p.locator('[data-composer-add-menu]')
    await addMenu.waitFor()
    const [menuBox, cardBox] = await Promise.all([addMenu.boundingBox(), p.locator('[data-composer]').boundingBox()])
    expect(menuBox.y + menuBox.height <= cardBox.y + 1, `addMenu overlaps composer: ${JSON.stringify({ menuBox, cardBox })}`)
    await p.keyboard.press('Escape')
    await addMenu.waitFor({ state: 'hidden' })
    await p.locator('[data-composer-add]').click()
    await addMenu.getByRole('menuitem', { name: 'Добавить заметку' }).click()
    await p.waitForTimeout(120)
    expect(await noteBox(p).isVisible() && await isFocused(noteBox(p)), 'note field not revealed and focused')
    // Dismissing empty note via × returns focus to title
    await p.getByRole('button', { name: 'Скрыть заметку' }).click()
    await p.waitForTimeout(100)
    expect(!(await noteBox(p).count()), 'empty note not dismissed via ×')
    // Re-open note, type note + Завтра due date, submit via Ctrl+Enter from note field
    await p.locator('[data-composer-add]').click()
    await addMenu.getByRole('menuitem', { name: 'Добавить заметку' }).click()
    await p.keyboard.type('Из фермерской лавки')
    await p.locator('[data-composer-add]').click()
    await addMenu.getByRole('menuitem', { name: 'Завтра' }).click()
    await p.waitForTimeout(120)
    expect(await text(deadline(p)) === 'завтра' && !await tray(p).count(), 'manual date must appear only beside the page')
    await titleBox(p).click()
    await p.keyboard.type('Забрать заказ')
    await noteBox(p).click()
    await p.keyboard.press('ControlOrMeta+Enter')
    await p.waitForTimeout(250)
    const saved = (await recs(p, 'Входящие')).find(r => r.text === 'Забрать заказ')
    expect(!!saved && saved.note === 'Из фермерской лавки' && !!saved.due, `saved record: ${JSON.stringify(saved)}`)
    expect(!(await noteBox(p).count()) && !(await tray(p).count()), 'note field or adaptive footer stayed open after send')
  } },

  // 4. Without a model, schedule words stay in the title. Only an explicit date opens the date chip.
  { id: 'ag-4-adaptive-tray-dept', device: { ...MOBILE, viewport: { width: 320, height: 640 }, colorScheme: 'dark' }, run: async (p) => {
    await p.clock.install({ time: new Date('2026-12-16T12:00:00+03:00') })
    await open(p, '/', false)
    const train = 'Поезд завтра в 07:30'
    await titleBox(p).click()
    await titleBox(p).fill(train)
    expect(!(await p.locator('[data-date-chip], .date-mark').count()), 'unexpected automatic schedule')
    await p.getByRole('button', { name: 'Записать', exact: true }).click()
    await store(p, data => data.flush())
    await open(p, '/', false)
    await titleBox(p).waitFor()
    expect((await recs(p, 'Входящие')).some(r => r.text === train && !r.due), 'train title or date changed on reload')
    await titleBox(p).click()
    await p.waitForTimeout(120)
    await mainChip(p).click()
    await places(p).getByRole('button', { name: 'Покупки', exact: true }).click()
    await p.waitForTimeout(120)
    await p.keyboard.type('молоко завтра в 10')
    await p.waitForTimeout(200)
    expect(!(await p.locator('[data-date-chip]').count()), 'shopping item acquired a date')
    expect(!(await p.locator('[data-tray-dept]').count()), 'department should not auto-guess without AI model')
    await p.locator('[data-composer-add]').click()
    await p.locator('[data-composer-add-menu]').getByRole('menuitem', { name: 'Завтра' }).click()
    expect(await text(p.locator('[data-date-chip]')) === 'завтра', 'manual date not shown')
    await p.keyboard.press('Escape')
    await card(p, 'Идеи').locator('a').tap()
    await p.getByRole('link', { name: 'Главная', exact: true }).tap()
    await deadline(p).waitFor()
    expect(!await isFocused(titleBox(p)) && await text(mainChip(p)) === 'Покупки' && await text(deadline(p)) === 'завтра',
      'returning to Home hid the manual destination or date, or raised the keyboard')
    await p.locator('[data-date-chip-clear]').click()
    await p.waitForTimeout(120)
    expect(!(await p.locator('[data-date-chip]').count()), 'date chip did not clear')
    expect((await text(titleBox(p))).includes('завтра в 10'), 'dropping date erased typed words')
    await p.keyboard.press('Escape')
    await openToday(p)
    await titleBox(p).fill(train)
    expect(await text(mainChip(p)) === 'Задачи' && await text(deadline(p)) === 'сегодня', 'Today hid the actual destination or day')
    await p.locator('[data-composer-add]').tap()
    await p.getByRole('menuitem', { name: 'Завтра' }).tap()
    expect(await text(deadline(p)) === 'завтра' && !await p.locator('[data-composer-tray], .date-mark').count(), 'manual day duplicated or in the wrong place')
    const [page, date, field] = await Promise.all([mainChip(p).boundingBox(), deadline(p).boundingBox(), p.locator('[data-composer]').boundingBox()])
    expect(page.x + page.width <= date.x && page.y === date.y && date.y + date.height <= field.y && date.x + date.width <= field.x + field.width, 'page and date must fit one row above the field')
    await mainChip(p).tap()
    await places(p).getByRole('button', { name: 'Идеи', exact: true }).tap()
    expect(await text(deadline(p)) === 'завтра', 'a place change lost the manual date')
    await p.locator('[data-date-chip-clear]').tap()
    expect(await text(mainChip(p)) === 'Идеи' && await text(deadline(p)) === 'сегодня' && !await p.locator('[data-date-chip-clear]').count(), 'Today did not restore its day')
    await p.keyboard.press('Enter')
    expect((await recs(p, 'Идеи')).some(r => r.text === train && r.due?.date === '2026-12-16' && !r.due.time), 'Today changed the words, destination or default day')
  } },

  { id: 'ag-4-inline-due', device: MOBILE, run: async (p) => {
    await p.clock.install({ time: new Date('2026-12-16T12:00:00+03:00') })
    await open(p, '/', false)
    await openToday(p)
    await store(p, data => data.setSettings({ provider: 'custom', baseUrl: location.origin + '/composer-test', apiKey: 'fixture', modelId: 'fixture', keyState: 'ok' }))
    let reply = { text: 'Поезд', date: '2026-12-17', time: '19:30', dateParts: ['завтра в 07:30'] }
    await p.route('**/composer-test/chat/completions', (route) => {
      const content = JSON.stringify({ kind: 'record', items: [{ ...reply, note: 'Ответ модели' }] })
      return route.fulfill({ json: { choices: [{ message: { content } }] } })
    })
    const train = 'Поезд завтра в 07:30'
    const mark = p.locator('.date-mark')
    const picker = p.locator('[data-date-picker]')
    for (const dismiss of [false, true]) {
      await titleBox(p).fill(train)
      expect(!await mark.count() && await text(deadline(p)) === 'сегодня', 'local parsing ran before the model replied')
      await noteBox(p).waitFor() // The model has returned its cleaned title and a conflicting evening time.
      expect(await text(mark) === 'завтра в 07:30' && !await deadline(p).count() && !await tray(p).count(), 'expected a single inline date')
      await mark.tap()
      expect(await picker.locator('[aria-label="17 декабря 2026"]').getAttribute('aria-pressed') === 'true'
        && await picker.getByLabel('Своё время').inputValue() === '07:30', 'wrong day or time in the date picker')
      await picker.getByRole('button', { name: dismiss ? 'Оставить текстом' : 'Готово' }).tap()
      await picker.waitFor({ state: 'hidden' })
      if (dismiss) expect(!await mark.count() && await text(titleBox(p)) === train && await text(deadline(p)) === 'сегодня', 'dismissal lost the words or the view day')
      await p.getByRole('button', { name: 'Записать', exact: true }).tap()
    }
    // Clearing a date chosen before typing restores Today, even if a reading is still pending.
    const trips = ['Автобус', 'Трамвай']
    for (const trip of trips) {
      reply = { ...reply, text: trip }
      await p.locator('[data-composer-add]').tap()
      await p.getByRole('menuitem', { name: 'Завтра' }).tap()
      await titleBox(p).fill(`${trip} завтра в 07:30`)
      if (trip === trips[0]) await noteBox(p).waitFor()
      await p.locator('[data-date-chip-clear]').tap()
      await noteBox(p).waitFor()
      expect(!await mark.count() && await text(deadline(p)) === 'сегодня', 'clearing a manual date restored a model suggestion')
      await p.getByRole('button', { name: 'Записать', exact: true }).tap()
    }
    await store(p, data => data.flush())
    await open(p, '/', false)
    const saved = await recs(p, 'Задачи')
    for (const trip of trips) {
      expect(saved.some(r => r.text === `${trip} завтра в 07:30` && r.due?.date === '2026-12-16' && !r.due.time), 'cleared date did not keep Today and the title on reload')
    }
    expect(saved.some(r => r.text === 'Поезд' && r.due?.date === '2026-12-17' && r.due.time === '7:30'), 'the morning deadline did not survive reload')
    expect(saved.some(r => r.text === train && r.due?.date === '2026-12-16' && !r.due.time), 'dismissal did not survive reload')

    // Choose a day before typing. Send once before a reading, then with a model-only date.
    await titleBox(p).tap()
    reply = { text: 'Атлас', date: '2026-12-18', time: '12:00' }
    for (const line of ['Подарок Оле завтра в 07:30', 'Атлас после лекции']) {
      await p.locator('[data-composer-add]').tap()
      await p.getByRole('menuitem', { name: 'Завтра' }).tap()
      await titleBox(p).fill(line)
      if (line.startsWith('Атлас')) await noteBox(p).waitFor()
      expect(await text(mainChip(p)) === 'Авто' && await text(deadline(p)) === 'завтра' && !await mark.count(), 'a hidden date redirected the preview')
      await p.keyboard.press('Enter')
      expect((await recs(p, 'Входящие')).some(r => r.text === line && r.due?.date === '2026-12-17' && !r.due.time), 'the manual day, words or destination changed on send')
    }

    // With no matching words the date stays accessible next to the destination.
    reply = { text: 'Проба', date: '2026-12-17', dateParts: ['tomorrow'] }
    await titleBox(p).fill('Проба')
    await deadline(p).waitFor()
    expect(!await mark.count() && await text(deadline(p)) === 'завтра', 'invented words were highlighted')
    await titleBox(p).fill('Новая строка')
    expect(!await deadline(p).count() && !await noteBox(p).count(), 'a previous deadline or note leaked into the next title')

    // A mention is one indivisible node, so a date inside its name needs the button.
    reply = { text: 'Посетить', date: '2026-12-17', dateParts: ['завтра'] }
    await store(p, data => data.createPage({ title: 'Выставка завтра' }).id)
    await titleBox(p).fill('Посетить @Выставка')
    await p.getByRole('button', { name: 'Упомянуть «Выставка завтра»' }).tap()
    await deadline(p).waitFor()
    expect(await text(deadline(p)) === 'завтра' && !await mark.count(), 'deadline inside a mention is inaccessible')
    await deadline(p).getByRole('button', { name: /^Срок:/ }).tap()
    await picker.getByRole('button', { name: 'Оставить текстом' }).tap()
    await picker.waitFor({ state: 'hidden' })
    expect(!await deadline(p).count() && await titleBox(p).locator('.mention').isVisible(), 'date dismissal broke the mention')
  } },

  // 5. Density switcher in HomeHeader «⋯» & borderless Notion Settings (AI switches disabled without API key)
  { id: 'ag-5-density-and-settings', device: MOBILE, run: async (p) => {
    await open(p, '/', false)
    expect(await card(p, 'Быстрый старт').locator('[data-line]').isVisible(), 'summary line missing initially')
    await p.getByRole('button', { name: 'Меню Главной' }).click()
    await p.getByRole('menuitemradio', { name: 'Компактный' }).click()
    await p.waitForTimeout(200)
    expect(!(await card(p, 'Быстрый старт').locator('[data-line]').count()), 'summary line still shown in compact mode')
    await p.getByRole('button', { name: 'Меню Главной' }).click()
    await p.getByRole('menuitemradio', { name: 'Со сводкой' }).click()
    await p.waitForTimeout(200)
    expect(await card(p, 'Быстрый старт').locator('[data-line]').isVisible(), 'summary line did not return')
    // Direct 1-tap Settings from header
    await p.locator('[data-header-settings]').click()
    await p.waitForURL(/\/settings/)
    await p.waitForTimeout(250)
    expect(await p.locator('section[aria-labelledby="s-auto"]').isVisible(), 'Settings Auto section missing')
    const aiToggle = p.getByRole('button', { name: /Возможности ИИ/ })
    expect(await aiToggle.getAttribute('aria-expanded') === 'false', 'AI switches should start collapsed without cluttering Settings')
    await aiToggle.click()
    const routeSwitch = p.getByRole('switch', { name: 'Раскладывать по страницам' })
    expect(await routeSwitch.isDisabled(), 'aiRoute switch enabled without API key')
    expect(!(await p.getByRole('switch', { name: 'Сначала простые правила' }).count()), 'removed rulesFirst switch still rendered')
  } },

  // 6. Desktop two-column: independent Inbox default, hover-reveal target, draft protection and isolated Search outbox
  { id: 'ag-6-desktop-context-follow', device: DESKTOP, run: async (p) => {
    await open(p, '/', false)
    await p.waitForURL(/\/p\//)
    await p.waitForTimeout(300)
    expect(!(await mainChip(p).count()), 'desktop composer chip visible at rest')
    expect(await titleBox(p).getAttribute('aria-placeholder') === 'Записать во Входящие…', 'unclear Inbox default')
    await titleBox(p).click()
    await p.waitForTimeout(120)
    expect(await text(mainChip(p)) === 'Входящие', `initial desktop context: ${await text(mainChip(p))}`)
    await p.keyboard.press('Escape')
    await p.waitForTimeout(120)
    expect(!(await mainChip(p).count()), 'desktop composer chip stayed visible after Escape')
    // Neither an empty composer nor a draft follows the page on the right.
    await card(p, 'Задачи').locator('a').click()
    await titleBox(p).click()
    await titleBox(p).fill('Новая мысль')
    await card(p, 'Идеи').locator('a').click()
    await p.waitForFunction(() => document.title.startsWith('Идеи ·'))
    expect(!(await mainChip(p).count()), 'the default Inbox chip stayed visible on blur')
    await titleBox(p).click()
    await p.keyboard.press('Enter')
    const quick = (await recs(p)).filter(r => r.text === 'Новая мысль')
    expect(quick.length === 1 && quick[0].page === 'Входящие' && !quick[0].due, 'the right page redirected the quick capture')
    expect((await p.title()).startsWith('Идеи ·'), 'quick capture navigated the right pane')
    await card(p, 'Покупки').locator('a').click()
    await p.waitForFunction(() => document.title.startsWith('Покупки ·'))
    await p.waitForTimeout(200)
    expect(!(await mainChip(p).count()), 'desktop composer chip visible at rest after navigation')
    await titleBox(p).click()
    await p.waitForTimeout(120)
    expect(await text(mainChip(p)) === 'Входящие', `desktop context: ${await text(mainChip(p))}`)
    // Hover-revealing pen-line target button on Задачи aims & activates composer without navigating right pane
    await card(p, 'Задачи').hover()
    await card(p, 'Задачи').locator('[data-target-context]').click()
    await p.waitForTimeout(150)
    expect(await p.title().then(t => t.startsWith('Покупки ·')), 'clicking target button navigated right pane')
    expect(await text(mainChip(p)) === 'Задачи', `pinned context: ${await text(mainChip(p))}`)
    // Typing draft + note + manual due protects context across navigation AND survives Search «Записать «…»»
    await p.keyboard.type('Позвонить мастеру')
    await p.locator('[data-composer-add]').click()
    await p.locator('[data-composer-add-menu]').getByRole('menuitem', { name: 'Добавить заметку' }).click()
    await p.keyboard.type('Личный черновик')
    await p.locator('[data-composer-add]').click()
    await p.locator('[data-composer-add-menu]').getByRole('menuitem', { name: 'Завтра' }).click()
    await card(p, 'Идеи').locator('a').click()
    await p.waitForFunction(() => document.title.startsWith('Идеи ·'))
    await p.waitForTimeout(200)
    expect(!await isFocused(titleBox(p)) && await mainChip(p).isVisible() && await text(mainChip(p)) === 'Задачи', 'navigation hid the chosen destination')
    await p.locator('[data-add-row]').filter({ hasText: 'Новая запись' }).first().click()
    await p.getByRole('textbox', { name: 'Новая запись', exact: true }).fill('Позвонить через 2 часа')
    await p.keyboard.press('Enter')
    await p.keyboard.press('Escape')
    expect((await recs(p, 'Идеи')).some(r => r.text === 'Позвонить через 2 часа' && !r.due), 'right-hand add changed the text, date or destination')
    // Search outbox writes standalone inbox record without stealing draft note/due or wiping draft
    await p.getByRole('button', { name: 'Найти', exact: true }).first().click()
    await p.getByRole('combobox', { name: 'Найти' }).fill('изолированнаямысль')
    await p.getByRole('button', { name: /Записать «изолированнаямысль»/ }).click()
    await p.waitForTimeout(250)
    const outboxRec = (await recs(p, 'Входящие')).find(r => r.text.toLowerCase() === 'изолированнаямысль')
    expect(!!outboxRec && !outboxRec.note && !outboxRec.due, `outbox leaked draft: ${JSON.stringify(outboxRec)}`)
    expect((await text(titleBox(p))) === 'Позвонить мастеру' && (await noteBox(p).inputValue()) === 'Личный черновик', 'outbox wiped unsent draft')
    await notice(p).getByRole('button', { name: 'Отменить' }).click()
    expect(!(await recs(p)).some(r => r.text.toLowerCase() === 'изолированнаямысль'), 'outbox undo kept its record')
    expect(await text(titleBox(p)) === 'Позвонить мастеру' && await noteBox(p).inputValue() === 'Личный черновик', 'outbox undo replaced the draft')
    // Send directly from the resting field, without first clicking the title.
    expect(!await isFocused(titleBox(p)) && await text(mainChip(p)) === 'Задачи', 'the resting draft lost its destination')
    await p.getByRole('button', { name: 'Записать', exact: true }).click()
    await p.waitForTimeout(250)
    expect((await recs(p, 'Задачи')).some(r => r.text === 'Позвонить мастеру' && r.note === 'Личный черновик' && r.due), 'mid-draft record did not go to Задачи')
    expect(await text(mainChip(p)) === 'Входящие', 'manual destination carried into next draft')
    await notice(p).getByRole('button', { name: 'Отменить' }).click()
    expect(await text(mainChip(p)) === 'Задачи' && await text(titleBox(p)) === 'Позвонить мастеру'
      && await noteBox(p).inputValue() === 'Личный черновик' && await text(p.locator('[data-date-chip]')) === 'завтра', 'undo lost draft context')
    await titleBox(p).blur()
    await p.locator('[data-field="closed"]').waitFor()
    await titleBox(p).click()
    expect(await text(mainChip(p)) === 'Задачи', 'refocusing the restored draft changed its destination')
    await p.keyboard.press('Enter')
    const restored = (await recs(p)).filter(r => r.text === 'Позвонить мастеру')
    expect(restored.length === 1 && restored[0].page === 'Задачи' && restored[0].note === 'Личный черновик' && restored[0].due, 'the restored draft was duplicated or changed')
    await titleBox(p).fill('Следующая мысль')
    await p.keyboard.press('Enter')
    expect((await recs(p, 'Входящие')).some(r => r.text === 'Следующая мысль'), 'the next send reused the manual destination')
    // Context popover lists places and creates new page inline
    await mainChip(p).click()
    await places(p).waitFor()
    await places(p).locator('[data-place-new]').click()
    await p.keyboard.type('Подарки')
    await p.keyboard.press('Enter')
    await p.waitForTimeout(200)
    expect(await text(mainChip(p)) === 'Подарки', `new inline page context: ${await text(mainChip(p))}`)
    await store(p, data => data.flush())
    await open(p, '/', false)
    expect((await recs(p, 'Входящие')).filter(r => r.text === 'Новая мысль').length === 1, 'quick capture missing after reload')
    expect((await recs(p, 'Задачи')).filter(r => r.text === 'Позвонить мастеру' && r.due).length === 1, 'manual draft missing after reload')
  } },

  // A fixed local reply exercises both the preview and the background reading after sending.
  { id: 'ag-8-model-capture', device: DESKTOP, run: async (p) => {
    await open(p, '/', false)
    const pageId = await store(p, (data) => {
      const page = data.createPage({ title: 'Подарки', props: [
        { id: 'url', name: 'Ссылка', type: 'url' },
        { id: 'brand', name: 'Марка', type: 'text' }
      ] })
      data.setSettings({ provider: 'custom', baseUrl: location.origin + '/composer-test', apiKey: 'fixture', modelId: 'fixture', keyState: 'ok' })
      return page.id
    })
    await p.route('**/composer-test/chat/completions', (route) => {
      const content = JSON.stringify({ kind: 'record', items: [{ text: 'Рюкзак', pageId, note: 'Ответ модели', values: { url: 'https://bag.test/Pro', brand: 'Тест' } }] })
      return route.fulfill({ json: { choices: [{ message: { content } }] } })
    })
    const readings = []
    for (const ready of [true, false]) {
      await titleBox(p).click()
      await mainChip(p).click()
      await places(p).getByRole('button', { name: 'Подарки', exact: true }).click()
      await titleBox(p).fill('Рюкзак https://bag.test/Pro')
      if (ready) await noteBox(p).waitFor()
      await p.locator('[data-captured-chip]').click()
      await p.keyboard.press('Enter')
      await p.waitForFunction(({ id, count }) => {
        const data = document.querySelector('#__nuxt').__vue_app__.config.globalProperties.$pinia._s.get('data')
        return data.recordsOf(id).filter(r => r.values.brand === 'Тест').length === count
      }, { id: pageId, count: readings.length + 1 })
      const saved = await store(p, (data, id) => data.recordsOf(id).at(-1), pageId)
      readings.push(saved.text === 'Рюкзак https://bag.test/Pro' && saved.values.url === undefined)
    }
    expect(readings.every(Boolean), `dismissed URL retention (ready, late): ${readings}`)
    const learned = await store(p, data => JSON.stringify(data.learned))
    for (const auto of [false, true]) {
      if (auto) {
        await mainChip(p).click()
        await places(p).locator('[data-place-auto]').click()
      }
      await titleBox(p).fill('Другой рюкзак')
      await noteBox(p).waitFor()
      await p.keyboard.press('Enter')
      expect((await recs(p, auto ? 'Подарки' : 'Входящие')).some(r => r.text === 'Рюкзак'), 'incorrect model routing')
      expect(await text(mainChip(p)) === 'Входящие', 'auto remained selected after send')
      expect(await store(p, data => JSON.stringify(data.learned)) === learned, 'automatic routing taught a manual selection')
    }
  } },

  { id: 'ag-phone-find-status', device: MOBILE, run: async (p) => {
    await open(p, '/', true)
    const find = p.getByRole('button', { name: 'Найти', exact: true })
    await find.tap()
    const panel = p.getByRole('dialog', { name: 'Поиск' })
    const due = panel.getByRole('button', { name: 'Со сроком' })
    await due.tap()
    await panel.getByText('Вернуть книгу в библиотеку', { exact: true }).tap()
    await p.waitForURL(/\/r\//)
    await p.goBack()
    await due.waitFor()
    expect(await due.getAttribute('aria-pressed') === 'true', 'returning to recent results lost the status')
    expect(!await panel.getByRole('searchbox').evaluate(el => el === document.activeElement), 'Back raised the keyboard')
    await panel.getByRole('button', { name: 'Отмена' }).tap()
    await find.tap()
    expect(await panel.getByRole('button', { name: 'Все', exact: true }).getAttribute('aria-pressed') === 'true', 'a new search inherited the old status')
  } },

  { id: 'find-url-mention', device: { ...MOBILE, viewport: { width: 320, height: 640 } }, run: async (p) => {
    await p.clock.install({ time: new Date('2026-12-15T12:00:00+03:00') })
    await open(p, '/', false)
    const tail = 'pioneer-8293'
    const url = `https://example.test/guide/archive/${'W'.repeat(40)}/${tail}`
    const { source, pages } = await store(p, async (data, address) => {
      const page = data.createPage({ title: 'Чтение', props: [{ id: 'link', type: 'url', name: 'Ссылка' }] })
      const overview = data.createPage({ title: 'Подборка' })
      data.updateView(page.id, page.views[0].id, { dues: ['today'] })
      data.updateView(overview.id, overview.views[0].id, { from: 'pick', pages: [page.id], dues: ['today'] })
      const target = data.addRecord({ pageId: page.id, text: 'Созвездие' })
      const due = { date: '2026-12-15' }
      const source = data.addRecord({ pageId: page.id, text: 'Атлас', due, values: { link: address } })
      data.addRecord({ pageId: page.id, text: 'Карта', due, values: { link: address.slice(0, -1) + '4' } })
      const hidden = data.addRecord({ pageId: page.id, text: 'Без срока' })
      for (const { id } of [source, hidden]) {
        const mention = { type: 'mention', attrs: { id: target.id, label: target.text, mentionSuggestionChar: '@' } }
        data.setBody({ kind: 'record', id }, { type: 'doc', content: [{ type: 'paragraph', content: [mention] }] })
      }
      data.updateRecord(target.id, { text: 'Полярная звезда' })
      await data.flush()
      return { source: source.id, pages: [page.id, overview.id, data.livePages.find(x => x.kind === 'today').id] }
    }, url)
    await p.getByRole('button', { name: 'Найти', exact: true }).tap()
    const panel = p.getByRole('dialog', { name: 'Поиск' })
    const global = panel.getByRole('searchbox')
    const result = panel.getByRole('button', { name: /Атлас/ })
    const wide = 'W'.repeat(21) + '/'
    for (const [query, hasText] of [[url, /^https:.*pioneer-8293$/], [wide, /^W.*W\/$/], [tail, /^pioneer-8293$/]]) {
      await global.fill(query)
      const mark = result.locator('mark').filter({ hasText })
      await mark.waitFor()
      expect(await mark.evaluate((el) => {
        const rect = el.getBoundingClientRect()
        const line = el.parentElement.getBoundingClientRect()
        return rect.left >= line.left && rect.right <= Math.min(innerWidth, line.right)
      }), 'the highlighted URL was clipped on a narrow phone')
      expect(await panel.getByText('Карта', { exact: true }).count() === (query === wide ? 1 : 0), 'wrong matches for identical chips')
    }
    await result.tap()
    await p.waitForURL(`**/r/${source}`)
    await p.goBack()
    await result.waitFor()
    expect(await global.inputValue() === tail, 'Back lost the URL query')
    for (const id of pages) {
      await open(p, `/p/${id}`, false)
      await p.getByRole('button', { name: 'Найти на странице' }).tap()
      const search = p.getByRole('textbox', { name: 'Найти на странице' })
      const row = text => p.locator('[data-rows]').getByText(text, { exact: true })
      await row('Карта').waitFor()
      await search.fill(tail)
      await row('Карта').waitFor({ state: 'hidden' })
      await row('Атлас').waitFor()
      await search.fill('Созвездие')
      await row('Атлас').waitFor({ state: 'hidden' })
      await search.fill('Полярная звезда')
      await row('Атлас').waitFor()
      expect(!await row('Без срока').isVisible(), 'a mention bypassed the due filter')
      await row('Атлас').tap()
      await p.waitForURL(`**/r/${source}`)
    }
  } },

  { id: 'ag-desktop-find-enter', device: DESKTOP, run: async (p) => {
    await open(p, '/', true)
    await p.getByRole('button', { name: 'Найти', exact: true }).first().click()
    const input = p.getByRole('combobox', { name: 'Найти' })
    const active = p.locator('#find-list [aria-selected=true]')
    const linked = () => input.evaluate(el => document.getElementById(el.getAttribute('aria-activedescendant'))?.getAttribute('aria-selected') === 'true')
    expect(await input.getAttribute('placeholder') === 'Поиск по всем страницам', 'global search scope missing')
    const openedAt = () => store(p, data => data.livePages.find(page => page.title === 'Покупки').openedAt)
    const before = await openedAt()
    await input.fill('Покупки')
    await active.filter({ hasText: 'Покупки' }).waitFor()
    expect(await openedAt() === before, 'preview marked the page as visited')
    expect(await linked(), 'selected result is not linked to input')
    // Paste and press Enter in one task, before the 80 ms search delay can elapse.
    await input.evaluate((el) => {
      el.value = 'Задачи'
      el.dispatchEvent(new Event('input', { bubbles: true }))
      el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
    })
    await p.waitForFunction(() => document.title.startsWith('Задачи ·'))
    await p.goBack()
    await active.filter({ hasText: 'Задачи' }).waitFor()
    expect(await input.inputValue() === 'Задачи' && await linked(), 'back did not restore query and selection')
    await input.fill('п')
    await p.locator('#find-list [data-find-idx="1"]').waitFor()
    const first = await active.getAttribute('id')
    await input.press('ArrowDown')
    expect(await linked() && await active.getAttribute('id') !== first, 'ArrowDown lost selection')
    await input.press('ArrowUp')
    expect(await linked() && await active.getAttribute('id') === first, 'ArrowUp did not restore selection')
    await input.fill('несуществующееслово')
    await p.getByText('Ничего не нашлось', { exact: true }).waitFor()
    expect(await input.getAttribute('aria-activedescendant') === null, 'empty result retains active id')
    await input.fill('Покупки')
    await active.filter({ hasText: 'Покупки' }).waitFor()
    await input.press('Enter')
    await p.waitForFunction(() => document.title.startsWith('Покупки ·'))
    expect(await openedAt() !== before, 'opening a result no longer marks the page as visited')
    await p.goBack()
    await active.filter({ hasText: 'Покупки' }).waitFor()
    await input.press('Escape')
    await input.waitFor({ state: 'hidden' })
  } },

  // 7. Mobile browser-style scroll-hiding header (40px/44px, zero-jump scroller, aligned collapsed title on 360px, tap-to-top, table scroll-through & compact Home rows)
  { id: 'ag-7-mobile-scroll-header', device: { ...MOBILE, viewport: { width: 360, height: 640 } }, run: async (p) => {
    await open(p, '/', false)
    const homeHeader = p.locator('header').first()
    const homeH = (await homeHeader.boundingBox()).height
    expect(Math.round(homeH) === 44, `phone HomeHeader height: ${homeH}`)
    // Single-line pages without summary stay compact (38px) instead of 50px two-line cards
    const emptyRowH = (await card(p, 'Покупки').boundingBox()).height
    expect(emptyRowH <= 40, `single-line Home row too tall: ${emptyRowH}`)
    // Teleported HomeHeader menu renders inside viewport even with AppScreen overflow-hidden
    await p.getByRole('button', { name: 'Меню Главной' }).click()
    const menuBox = await p.locator('[data-home-menu]').boundingBox()
    expect(!!menuBox && menuBox.y >= 40 && menuBox.x + menuBox.width <= 360, `home menu box: ${JSON.stringify(menuBox)}`)
    await p.keyboard.press('Escape')
    await p.waitForTimeout(120)

    // Open «Быстрый старт» and verify 40px neutral header + zero-jump scroll hide/reveal + aligned collapsed title
    await card(p, 'Быстрый старт').locator('a').click()
    await p.waitForURL(/\/p\//)
    await p.locator('[data-rows]').first().waitFor({ timeout: 5000 })
    await p.waitForTimeout(200)

    const pageHeader = p.locator('header').first()
    const pageH = (await pageHeader.boundingBox()).height
    expect(Math.round(pageH) === 40, `phone ScreenHeader height: ${pageH}`)
    const backLink = p.getByRole('link', { name: 'Главная' }).first()
    const backColor = await backLink.evaluate(el => getComputedStyle(el).color)
    expect(backColor !== 'rgb(30, 108, 176)' && backColor !== 'rgb(166, 210, 244)', `back link still accent-blue: ${backColor}`)
    const uncollapsedChevronX = (await backLink.locator('span').first().boundingBox()).x

    const scroller = p.locator('.overflow-y-auto').first()
    const beforeH = await scroller.evaluate(el => el.clientHeight)
    const maxScroll = await scroller.evaluate(el => el.scrollHeight - el.clientHeight)
    expect(maxScroll >= 140, `expected scrollable Быстрый старт on 360x640, got maxScroll=${maxScroll}`)

    // Step down past topPin + hideThreshold -> header hides without changing scroller.clientHeight
    await scroller.evaluate((el) => {
      el.scrollTop = 60
      el.dispatchEvent(new Event('scroll'))
    })
    await p.waitForTimeout(50)
    await scroller.evaluate((el) => {
      el.scrollTop = 180
      el.dispatchEvent(new Event('scroll'))
    })
    await p.waitForTimeout(250)
    expect(await p.locator('[data-header-hidden]').count() === 1, 'header did not auto-hide on scroll down')
    const hiddenH = await scroller.evaluate(el => el.clientHeight)
    expect(hiddenH === beforeH, `scroller height jumped on hide: ${beforeH} -> ${hiddenH}`)

    // Scroll up 30px -> header reveals with aligned chevron, non-overlapping collapsed title, and accessible Главная link
    await scroller.evaluate((el) => {
      el.scrollTop = 150
      el.dispatchEvent(new Event('scroll'))
    })
    await p.waitForTimeout(250)
    expect(await p.locator('[data-header-hidden]').count() === 0, 'header did not reveal on scroll up')
    const collapsedTitle = p.locator('[data-collapsed-title]').first()
    expect(await collapsedTitle.isVisible(), 'collapsed title missing after scroll up')
    const collapsedChevronX = (await backLink.locator('span').first().boundingBox()).x
    expect(Math.abs(uncollapsedChevronX - collapsedChevronX) <= 0.5, `chevron shifted horizontally on collapse: ${uncollapsedChevronX} -> ${collapsedChevronX}`)
    const backBox = await backLink.boundingBox()
    const titleBoxRect = await collapsedTitle.boundingBox()
    expect(backBox.x + backBox.width <= titleBoxRect.x + 1, `collapsed title overlapped back link: back=${JSON.stringify(backBox)} title=${JSON.stringify(titleBoxRect)}`)

    // Tap collapsed title -> smooth-scrolls to top and uncollapses
    await collapsedTitle.click()
    await p.waitForFunction(() => document.querySelector('.overflow-y-auto')?.scrollTop === 0, null, { timeout: 3000 })
    await p.waitForTimeout(200)
    expect(await p.locator('[data-collapsed-title]').count() === 0, 'collapsed title stayed visible at top')
    expect(await p.locator('[data-header-hidden]').count() === 0, 'header hidden at top')

    // Table view must never create a nested vertical scroll container (blocks mobile scroll-through)
    await p.getByRole('tab', { name: 'Таблица' }).click()
    await p.locator('[data-phone-table]').waitFor()
    await p.waitForTimeout(200)
    const tableScroll = await p.locator('[data-phone-table]').evaluate((el) => {
      const cs = getComputedStyle(el)
      return { overflowY: cs.overflowY, scrollHeight: el.scrollHeight, clientHeight: el.clientHeight }
    })
    expect(tableScroll.overflowY === 'hidden' && tableScroll.scrollHeight === tableScroll.clientHeight, `table traps vertical scroll: ${JSON.stringify(tableScroll)}`)
  } },

  { id: 'ag-8-mobile-scroll-history', device: MOBILE, run: async (p) => {
    for (const layout of ['list', 'table', 'calendar']) {
      await open(p, '/', false)
      const title = `Чтение ${layout}`
      await store(p, async (data, { layout, title }) => {
        const page = data.createPage({ title })
        data.updatePage(page.id, { views: [page.views[0], { ...page.views[0], id: 'later', name: 'На потом', layout }] })
        for (let i = 0; i < 200; i++) data.addRecord({ pageId: page.id, text: `Книга ${i}` })
        await data.flush()
      }, { layout, title })
      const homeLink = card(p, title).locator('a')
      await homeLink.click()
      const tab = p.getByRole('tab', { name: 'На потом' })
      await tab.click()
      const rows = layout === 'table'
        ? p.locator('main [data-phone-table] tbody tr td:first-child button').filter({ hasText: 'Книга' })
        : p.locator('main [data-row-text]')
      await rows.first().waitFor()
      expect(await rows.count() === 100, 'the first visit should show 100 rows')
      await p.getByRole('button', { name: 'Показать ещё · скрыто 100' }).click()
      const row = rows.nth(179)
      const top = () => p.locator('main .scroll-fade').first().evaluate(el => el.scrollTop)
      await row.evaluate(el => el.scrollIntoView({ block: 'center' }))
      const saved = await top()
      expect(saved > 0, 'row should be below the fold')
      await row.click()
      const link = p.getByRole('link', { name: title, exact: true })
      await link.waitFor()
      const checkReturn = async () => {
        await tab.waitFor()
        expect(await tab.getAttribute('aria-selected') === 'true', 'the second view was lost')
        await rows.first().waitFor()
        expect(await rows.count() === 200, `the expanded ${layout} was lost`)
        await p.waitForFunction(y => document.querySelector('main .scroll-fade')?.scrollTop === y, saved)
        expect(await p.locator('[data-header-hidden]').count() === 0, 'restoring scroll hid the header')
      }
      await p.goBack()
      await checkReturn()
      await p.goBack()
      await homeLink.waitFor()
      await p.goForward()
      await checkReturn()
      await p.goForward()
      await link.click()
      await tab.waitFor()
      expect(await tab.getAttribute('aria-selected') === 'false', 'a new visit kept the second view')
      expect(await p.locator('main [data-row-text]').count() === 100, 'a new visit kept the expanded limit')
      expect(await top() === 0, 'opening the page as a new entry restored an old offset')
    }
  } }
]
