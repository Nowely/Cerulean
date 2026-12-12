// Antigravity-inspired UX & visual polish round (Option B): pages as writing contexts, context-anchored layered
// composer with progressive disclosure (+) and adaptive sub-context tray, direct header settings & compact top
// shortcuts, desktop page-follow context, and unified visual polish across pages, records, filters and settings.
import { DESKTOP, MOBILE, expect, open, store } from './lib.mjs'

const card = (p, name) => p.locator('[data-home] [role="listitem"]').filter({ has: p.locator('[data-name]', { hasText: new RegExp(`^${name}$`) }) })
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

export default [
  // 1. Clean Home surfaces, compact top shortcuts (Входящие, Сегодня, Журнал), direct Settings in header, no dimming wash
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
      expect(await p.locator('[data-home-journal]').isVisible(), 'no compact Журнал shortcut on Home')
      expect(await p.locator('[data-context-bar]').isVisible(), 'no context bar above composer')
      expect(await p.locator('[data-composer]').isVisible(), 'no layered composer')
      // Focusing composer does not mount a dimming wash over the list
      await titleBox(p).click()
      await p.waitForTimeout(150)
      expect(!(await p.locator('.field-wash').count()), 'dimming wash still mounted over list')
      expect(await card(p, 'Покупки').isVisible(), 'page list obscured while composer focused')
    }
  })),

  // 2. Pages as contexts: tapping + on a page row targets the composer without leaving Главная
  { id: 'ag-2-page-row-target-phone', device: MOBILE, run: async (p) => {
    await open(p, '/', false)
    await card(p, 'Покупки').locator('[data-target-context]').click()
    await p.waitForTimeout(150)
    expect(new URL(p.url()).pathname === '/', 'tapping + navigated away from Главная')
    expect(await text(mainChip(p)) === 'Покупки', `context chip: ${await text(mainChip(p))}`)
    expect(await card(p, 'Покупки').getAttribute('data-active-context') === 'true', 'targeted page row not highlighted')
    expect(await isFocused(titleBox(p)), 'tapping + did not focus composer input')
    await p.keyboard.type('Купить сыр')
    await p.keyboard.press('Enter')
    await p.waitForTimeout(250)
    expect((await recs(p, 'Покупки')).some(r => r.text === 'Сыр'), `record not filed in Покупки: ${JSON.stringify(await recs(p))}`)
    expect((await text(notice(p))).startsWith('Добавлено в Покупки'), `notice: ${await text(notice(p))}`)
    // Reset returns context to Входящие
    await p.locator('[data-context-reset]').click()
    await p.waitForTimeout(120)
    expect(await text(mainChip(p)) === 'Входящие', `reset chip: ${await text(mainChip(p))}`)
  } },

  // 3. Progressive disclosure (+) inside composer + adaptive lower tray
  { id: 'ag-3-progressive-disclosure', device: MOBILE, run: async (p) => {
    await open(p, '/', false)
    expect(!(await noteBox(p).count()), 'note field visible before requested')
    expect(!(await tray(p).count()), 'adaptive lower tray visible while empty')
    await p.locator('[data-composer-add]').click()
    await p.locator('[data-composer-add-menu]').waitFor()
    await p.locator('[data-composer-add-menu]').getByRole('menuitem', { name: 'Добавить заметку' }).click()
    await p.waitForTimeout(120)
    expect(await noteBox(p).isVisible() && await isFocused(noteBox(p)), 'note field not revealed and focused')
    await p.keyboard.type('Из фермерской лавки')
    // Pick quick due date «Завтра» via + menu
    await p.locator('[data-composer-add]').click()
    await p.locator('[data-composer-add-menu]').getByRole('menuitem', { name: 'Завтра' }).click()
    await p.waitForTimeout(120)
    expect(await tray(p).isVisible(), 'adaptive tray did not appear for manual due date')
    expect(await text(p.locator('[data-date-chip]')) === 'завтра', `date chip: ${await text(p.locator('[data-date-chip]'))}`)
    await titleBox(p).click()
    await p.keyboard.type('Забрать заказ')
    await p.keyboard.press('Enter')
    await p.waitForTimeout(250)
    const saved = (await recs(p, 'Входящие')).find(r => r.text === 'Забрать заказ')
    expect(!!saved && saved.note === 'Из фермерской лавки' && !!saved.due, `saved record: ${JSON.stringify(saved)}`)
    expect(!(await noteBox(p).count()) && !(await tray(p).count()), 'note field or adaptive tray stayed open after send')
  } },

  // 4. Adaptive lower tray shows detected due date + shopping department
  { id: 'ag-4-adaptive-tray-dept', device: MOBILE, run: async (p) => {
    await open(p, '/', false)
    await card(p, 'Покупки').locator('[data-target-context]').click()
    await p.waitForTimeout(120)
    await p.keyboard.type('молоко завтра в 10')
    await p.waitForTimeout(200)
    expect(await tray(p).isVisible(), 'adaptive tray not shown for dated shopping item')
    expect((await text(p.locator('[data-date-chip]'))).includes('завтра, 10:00'), `date chip: ${await text(p.locator('[data-date-chip]'))}`)
    expect(await text(p.locator('[data-tray-dept]')) === 'Молочное', `dept in tray: ${await text(p.locator('[data-tray-dept]'))}`)
    // Dropping date leaves typed words intact
    await p.locator('[data-date-chip]').click()
    await p.waitForTimeout(120)
    expect(!(await p.locator('[data-date-chip]').count()), 'date chip did not clear')
    expect((await text(titleBox(p))).includes('завтра в 10'), 'dropping date erased typed words')
  } },

  // 5. Density toggle in section header & direct Settings grouped cards
  { id: 'ag-5-density-and-settings', device: MOBILE, run: async (p) => {
    await open(p, '/', false)
    const toggle = p.locator('[data-density-toggle]')
    expect(await toggle.isVisible(), 'no density toggle on Мои страницы')
    expect(await card(p, 'Быстрый старт').locator('[data-line]').isVisible(), 'summary line missing initially')
    await toggle.click()
    await p.waitForTimeout(200)
    expect(!(await card(p, 'Быстрый старт').locator('[data-line]').count()), 'summary line still shown in compact mode')
    await toggle.click()
    await p.waitForTimeout(200)
    expect(await card(p, 'Быстрый старт').locator('[data-line]').isVisible(), 'summary line did not return')
    // Direct 1-tap Settings from header
    await p.locator('[data-header-settings]').click()
    await p.waitForURL(/\/settings/)
    await p.waitForTimeout(250)
    expect(await p.locator('section[aria-labelledby="s-auto"] .rounded-2xl').isVisible(), 'Settings section not in grouped card')
  } },

  // 6. Desktop two-column: composer context follows open page, + pins another page without navigating, draft protects context
  { id: 'ag-6-desktop-context-follow', device: DESKTOP, run: async (p) => {
    await open(p, '/', false)
    await p.waitForURL(/\/p\//)
    await p.waitForTimeout(300)
    expect(await text(mainChip(p)) === 'Быстрый старт', `initial desktop context: ${await text(mainChip(p))}`)
    // Opening Покупки on the right automatically switches composer context to Покупки
    await card(p, 'Покупки').locator('a').click()
    await p.waitForFunction(() => document.title.startsWith('Покупки ·'))
    await p.waitForTimeout(200)
    expect(await text(mainChip(p)) === 'Покупки', `desktop follow context: ${await text(mainChip(p))}`)
    // Clicking + on Задачи targets Задачи without changing the right pane
    await card(p, 'Задачи').locator('[data-target-context]').click()
    await p.waitForTimeout(150)
    expect(await p.title().then(t => t.startsWith('Покупки ·')), 'clicking + navigated right pane')
    expect(await text(mainChip(p)) === 'Задачи', `pinned context: ${await text(mainChip(p))}`)
    // Typing draft protects context when navigating to another page
    await p.keyboard.type('Позвонить мастеру')
    await card(p, 'Идеи').locator('a').click()
    await p.waitForFunction(() => document.title.startsWith('Идеи ·'))
    await p.waitForTimeout(200)
    expect(await text(mainChip(p)) === 'Задачи', `context changed mid-draft: ${await text(mainChip(p))}`)
    await titleBox(p).click()
    await p.keyboard.press('Enter')
    await p.waitForTimeout(250)
    expect((await recs(p, 'Задачи')).some(r => r.text === 'Позвонить мастеру'), 'mid-draft record did not go to Задачи')
    // Context popover still lists places and creates new page inline
    await mainChip(p).click()
    await places(p).waitFor()
    await places(p).locator('[data-place-new]').click()
    await p.keyboard.type('Подарки')
    await p.keyboard.press('Enter')
    await p.waitForTimeout(200)
    expect(await text(mainChip(p)) === 'Подарки', `new inline page context: ${await text(mainChip(p))}`)
  } }
]
