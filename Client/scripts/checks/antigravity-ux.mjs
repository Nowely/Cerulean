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
const notice = p => p.locator('[data-notice]')
const text = l => l.innerText().then(t => t.replace(/\s+/g, ' ').trim())
const isFocused = l => l.evaluate(e => e === document.activeElement || e.contains(document.activeElement))
const recs = (p, page) => store(p, (data, name) => data.liveRecords
  .filter(r => !r.seed && (!name || data.pages[r.pageId]?.title === name))
  .map(r => ({ text: r.text, page: data.pages[r.pageId]?.title, due: r.due, note: (r.body?.content ?? []).map(b => (b.content ?? []).map(c => c.text ?? '').join('')).join('\n') })), page)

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
    expect(await tray(p).isVisible(), 'adaptive footer did not appear for manual due date')
    expect(await text(p.locator('[data-date-chip]')) === 'завтра', `date chip: ${await text(p.locator('[data-date-chip]'))}`)
    await titleBox(p).click()
    await p.keyboard.type('Забрать заказ')
    await noteBox(p).click()
    await p.keyboard.press('ControlOrMeta+Enter')
    await p.waitForTimeout(250)
    const saved = (await recs(p, 'Входящие')).find(r => r.text === 'Забрать заказ')
    expect(!!saved && saved.note === 'Из фермерской лавки' && !!saved.due, `saved record: ${JSON.stringify(saved)}`)
    expect(!(await noteBox(p).count()) && !(await tray(p).count()), 'note field or adaptive footer stayed open after send')
  } },

  // 4. Adaptive interior footer shows detected due date without guessing department when no AI model is connected
  { id: 'ag-4-adaptive-tray-dept', device: MOBILE, run: async (p) => {
    await open(p, '/', false)
    await titleBox(p).click()
    await p.waitForTimeout(120)
    await mainChip(p).click()
    await places(p).getByRole('button', { name: 'Покупки', exact: true }).click()
    await p.waitForTimeout(120)
    await p.keyboard.type('молоко завтра в 10')
    await p.waitForTimeout(200)
    expect(await tray(p).isVisible(), 'adaptive footer not shown for dated shopping item')
    expect((await text(p.locator('[data-date-chip]'))).includes('завтра, 10:00'), `date chip: ${await text(p.locator('[data-date-chip]'))}`)
    expect(!(await p.locator('[data-tray-dept]').count()), 'department should not auto-guess without AI model')
    // Dropping date leaves typed words intact
    await p.locator('[data-date-chip]').click()
    await p.waitForTimeout(120)
    expect(!(await p.locator('[data-date-chip]').count()), 'date chip did not clear')
    expect((await text(titleBox(p))).includes('завтра в 10'), 'dropping date erased typed words')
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

  // 6. Desktop two-column: selected page hidden at rest, follows open page when active, hover-reveal target, draft protection, isolated Search outbox
  { id: 'ag-6-desktop-context-follow', device: DESKTOP, run: async (p) => {
    await open(p, '/', false)
    await p.waitForURL(/\/p\//)
    await p.waitForTimeout(300)
    expect(!(await mainChip(p).count()), 'desktop composer chip visible at rest')
    await titleBox(p).click()
    await p.waitForTimeout(120)
    expect(await text(mainChip(p)) === 'Быстрый старт', `initial desktop context: ${await text(mainChip(p))}`)
    await p.keyboard.press('Escape')
    await p.waitForTimeout(120)
    expect(!(await mainChip(p).count()), 'desktop composer chip stayed visible after Escape')
    // Opening Покупки on the right automatically switches composer context to Покупки (shown once focused)
    await card(p, 'Покупки').locator('a').click()
    await p.waitForFunction(() => document.title.startsWith('Покупки ·'))
    await p.waitForTimeout(200)
    expect(!(await mainChip(p).count()), 'desktop composer chip visible at rest after navigation')
    await titleBox(p).click()
    await p.waitForTimeout(120)
    expect(await text(mainChip(p)) === 'Покупки', `desktop follow context: ${await text(mainChip(p))}`)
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
    // Search outbox writes standalone inbox record without stealing draft note/due or wiping draft
    await p.getByRole('button', { name: 'Найти', exact: true }).first().click()
    await p.getByRole('combobox', { name: 'Найти' }).fill('изолированнаямысль')
    await p.getByRole('button', { name: /Записать «изолированнаямысль»/ }).click()
    await p.waitForTimeout(250)
    const outboxRec = (await recs(p, 'Входящие')).find(r => r.text.toLowerCase() === 'изолированнаямысль')
    expect(!!outboxRec && !outboxRec.note && !outboxRec.due, `outbox leaked draft: ${JSON.stringify(outboxRec)}`)
    expect((await text(titleBox(p))) === 'Позвонить мастеру' && (await noteBox(p).inputValue()) === 'Личный черновик', 'outbox wiped unsent draft')
    // Re-focusing composer confirms Задачи stayed pinned mid-draft, then submit
    await titleBox(p).click()
    await p.waitForTimeout(120)
    expect(await text(mainChip(p)) === 'Задачи', `context changed mid-draft: ${await text(mainChip(p))}`)
    await p.keyboard.press('Enter')
    await p.waitForTimeout(250)
    expect((await recs(p, 'Задачи')).some(r => r.text === 'Позвонить мастеру' && r.note === 'Личный черновик'), 'mid-draft record did not go to Задачи')
    // Context popover lists places and creates new page inline
    await mainChip(p).click()
    await places(p).waitFor()
    await places(p).locator('[data-place-new]').click()
    await p.keyboard.type('Подарки')
    await p.keyboard.press('Enter')
    await p.waitForTimeout(200)
    expect(await text(mainChip(p)) === 'Подарки', `new inline page context: ${await text(mainChip(p))}`)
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
  } }
]
