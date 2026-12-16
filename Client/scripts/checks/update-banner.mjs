// The update banner (handoff/update-banner.md, U1): «Есть новая версия · Обновить» after a new version waited 30 minutes
// with the app in front. `pnpm dev` has no service worker, so the page makes the update «ready» with the dev hook
// (`__updateReady`, plugins/app-update.client.ts) and the clock is Playwright's. Ids ub-<check>-<what>
import { DESKTOP, MOBILE, expect, open, store } from './lib.mjs'
import { fillStorage } from './data.mjs'

const NOW = new Date('2026-10-19T09:14:00+03:00')
const banner = p => p.locator('[data-update-banner]')
const pill = p => p.locator('[data-field="closed"]')
const title = p => p.getByRole('textbox', { name: 'Запись', exact: true })
// The native textarea owns the draft until the lazy editor takes over.
const titleText = p => title(p).evaluate(el => el instanceof HTMLTextAreaElement ? el.value : el.innerText)
const notice = p => p.locator('[data-notice]')
const card = (p, name) => p.locator('[data-home] [role="listitem"]').filter({ has: p.locator('[data-name]', { hasText: new RegExp(`^${name}$`) }) })
const MIN = 60_000

async function openField(p) {
  await title(p).click()
  await p.waitForTimeout(150)
}
async function write(p, words) {
  await title(p).fill('')
  await title(p).click()
  await p.keyboard.type(words)
  await p.waitForTimeout(120)
  await p.keyboard.press('Enter')
  await p.waitForTimeout(250)
}
async function tapFree(p) {
  const box = await p.locator('[data-home]').boundingBox()
  const last = await p.locator('[data-home] [role="listitem"]').last().boundingBox()
  await p.mouse.click(box.x + box.width / 2, Math.min(last.y + last.height + 60, box.y + box.height - 10))
  await p.waitForTimeout(200)
  expect(await pill(p).isVisible(), 'a tap on the free space left the field focused')
}
async function goPage(p, name) {
  await card(p, name).locator('a').click()
  await p.waitForURL(/\/p\//)
  await p.locator('main [data-rows], main [data-starters], main [data-phone-table]').first().waitFor({ timeout: 5000 }).catch(() => {})
  await p.waitForTimeout(250)
}
async function home(p) {
  await p.getByRole('link', { name: 'Главная' }).first().click()
  await p.waitForURL(u => new URL(u).pathname === '/')
  await p.waitForTimeout(300)
}

/** Visibility the check can switch: «hidden» stands for the app in the background */
function fakeVisibility() {
  let state = 'visible'
  Object.defineProperty(document, 'visibilityState', { get: () => state, configurable: true })
  Object.defineProperty(document, 'hidden', { get: () => state === 'hidden', configurable: true })
  window.__setVis = (v) => {
    state = v
    document.dispatchEvent(new Event('visibilitychange'))
  }
}

/** A first run with a new version ready `after` visible minutes ago */
async function ready(p, after = 31) {
  await p.addInitScript(fakeVisibility)
  await p.clock.install({ time: NOW })
  await open(p, '/', false)
  await p.evaluate(() => window.__updateReady())
  if (after) await p.clock.runFor(after * MIN)
  await p.waitForTimeout(200)
}

async function refuseDraft(p, button) {
  await p.evaluate(() => {
    const set = Storage.prototype.setItem
    Storage.prototype.setItem = function (key, value) {
      if (this === sessionStorage && key === 'cerulean:update-draft') {
        Storage.prototype.setItem = set
        throw new DOMException('Full', 'QuotaExceededError')
      }
      return set.call(this, key, value)
    }
  })
  await button.click()
  await notice(p).filter({ hasText: 'Не удалось перенести черновик' }).waitFor({ timeout: 5000 })
  expect(await p.evaluate(() => !sessionStorage.getItem('cerulean:update-draft')), 'refusal left a stale draft')
}

async function looks(p) {
  const b = banner(p)
  const s = await b.evaluate((e) => {
    const cs = getComputedStyle(e)
    const v = n => getComputedStyle(document.documentElement).getPropertyValue(n).trim()
    const probe = (n) => {
      const d = document.createElement('div')
      d.style.color = `var(${n})`
      document.body.append(d)
      const c = getComputedStyle(d).color
      d.remove()
      return c
    }
    return {
      h: e.getBoundingClientRect().height, bg: cs.backgroundColor, elev: probe('--elev'), edge: cs.borderTopColor,
      line2: probe('--line2'), width: cs.borderTopWidth, shadow: cs.boxShadow, radius: cs.borderTopLeftRadius, x: v('--elev') && 1
    }
  })
  expect(s.h === 48, `height ${s.h}`)
  expect(s.bg === s.elev && s.edge === s.line2 && s.width === '1px', `surface ${JSON.stringify(s)}`)
  expect(s.shadow === 'none' && s.radius === '12px', `shadow ${s.shadow}, radius ${s.radius}`)
  expect((await b.innerText()).replace(/\s+/g, ' ').trim() === 'Есть новая версия Обновить', `words: ${await b.innerText()}`)
  expect(await b.locator('svg, .iconify, [class*="i-lucide"]').count() >= 1, 'no glyph')
  // Over the closed field, at its width
  const bb = await b.boundingBox()
  const fb = await pill(p).boundingBox()
  expect(Math.abs(bb.width - fb.width) < 1 && bb.y + bb.height <= fb.y && fb.y - (bb.y + bb.height) < 16, `place ${JSON.stringify({ bb, fb })}`)
}

async function drag(p, dx) {
  const b = await banner(p).boundingBox()
  const y = b.y + b.height / 2
  await p.mouse.move(b.x + 40, y)
  await p.mouse.down()
  for (let i = 1; i <= 10; i++) {
    await p.mouse.move(b.x + 40 + dx * i / 10, y)
    await p.clock.runFor(40)
  }
  await p.mouse.up()
  await p.clock.runFor(400)
  // The spring back is a CSS transition, on the real clock
  await p.waitForTimeout(400)
}

export default [
  // 1. After 30 visible minutes: over the closed field on Главная, as drawn, in both themes
  { id: 'ub-1-look', device: MOBILE, run: async (p) => {
    await ready(p)
    expect(await banner(p).isVisible(), 'no banner after 31 visible minutes')
    await looks(p)
    await p.emulateMedia({ colorScheme: 'dark' })
    await p.waitForTimeout(200)
    await looks(p)
  } },

  // 2. Not before 30 visible minutes; hidden time does not count
  { id: 'ub-2-when', device: MOBILE, run: async (p) => {
    await ready(p, 29)
    expect(!(await banner(p).count()), 'shown after 29 minutes')
    await p.evaluate(() => window.__setVis('hidden'))
    await p.clock.runFor(60 * MIN)
    await p.evaluate(() => window.__setVis('visible'))
    await p.clock.runFor(MIN / 2)
    await p.waitForTimeout(100)
    expect(!(await banner(p).count()), 'hidden time counted')
    await p.clock.runFor(2 * MIN)
    await p.waitForTimeout(100)
    expect(await banner(p).isVisible(), 'no banner after 31 visible minutes in all')
  } },

  // 3. Gone while the field is open, back when it closes
  { id: 'ub-3-field', device: MOBILE, run: async (p) => {
    await ready(p)
    await openField(p)
    expect(!(await banner(p).count()), 'shown over the open field')
    await tapFree(p)
    expect(await banner(p).isVisible(), 'not back after the field closed')
  } },

  // 4. A notice takes the slot for its time, then the banner is back
  { id: 'ub-4-notice', device: MOBILE, run: async (p) => {
    await ready(p)
    await write(p, 'Купить молоко')
    await tapFree(p)
    expect(await notice(p).isVisible() && !(await banner(p).count()), 'the notice and the banner together')
    await p.clock.runFor(6500)
    await p.waitForTimeout(150)
    expect(!(await notice(p).count()) && await banner(p).isVisible(), 'the banner is not back after the notice')
  } },

  // 5. Over a page's closed field; none on a record or in Настройки
  { id: 'ub-5-screens', device: MOBILE, run: async (p) => {
    await ready(p)
    await goPage(p, 'Покупки')
    expect(await banner(p).isVisible(), 'no banner on a page')
    await home(p)
    await p.goto(`${new URL(p.url()).origin}/settings`)
    await p.waitForSelector('main')
    await p.evaluate(() => window.__updateReady())
    await p.clock.runFor(31 * MIN)
    await p.waitForTimeout(150)
    expect(!(await banner(p).count()), 'a banner in Настройки')
  } },

  // 6. A drag past a third hides it until a reload; a short one springs back
  { id: 'ub-6-swipe', device: MOBILE, run: async (p) => {
    await ready(p)
    const x0 = (await banner(p).boundingBox()).x
    await drag(p, 60)
    expect(await banner(p).isVisible(), 'a short drag hid it')
    const x = (await banner(p).boundingBox()).x
    expect(Math.abs(x - x0) < 2, `not back in place: ${x} vs ${x0}`)
    await drag(p, 160)
    expect(!(await banner(p).count()), 'a drag past a third did not hide it')
    await goPage(p, 'Покупки')
    expect(!(await banner(p).count()), 'back on a page')
  } },

  // 7. Computer: in the left column over its field; a mouse drag hides it
  { id: 'ub-7-computer', device: DESKTOP, run: async (p) => {
    await ready(p)
    const side = await p.locator('[data-side]').boundingBox()
    const b = await banner(p).boundingBox()
    expect(b && b.x >= side.x && b.x + b.width <= side.x + side.width, `not in the left column: ${JSON.stringify({ b, side })}`)
    await looks(p)
    await drag(p, -180)
    expect(!(await banner(p).count()), 'a mouse drag did not hide it')
  } },

  // Both Settings buttons force a reload via the dev hook while the desktop field holds an unsent draft.
  { id: 'ub-9-settings-draft', device: DESKTOP, run: async (p) => {
    await fillStorage(p)
    await open(p, '/settings', false)
    for (const selector of ['[data-settings-update-banner]', 'section[aria-labelledby="s-app"]']) {
      await p.evaluate(() => window.__updateReady())
      await card(p, 'Задачи').hover()
      await card(p, 'Задачи').locator('[data-target-context]').click()
      await title(p).fill('Проверить обновление')
      const note = p.getByRole('textbox', { name: 'Заметка', exact: true })
      if (!await note.count()) {
        await p.locator('[data-composer-add]').click()
        await p.getByRole('menuitem', { name: 'Добавить заметку' }).click()
      }
      await note.fill('После перезапуска')
      if (selector === '[data-settings-update-banner]') {
        await store(p, async (data) => {
          window.__storageFull = true
          const page = data.livePages.find(p => p.title === 'Задачи')
          data.updateView(page.id, page.views[0].id, { name: 'Список задач' })
          await data.flush()
        })
        const warning = p.locator('[data-side] [data-notice]', { hasText: 'Изменения не сохранены' })
        await warning.waitFor()
        await p.locator(selector).getByRole('button', { name: 'Обновить', exact: true }).click()
        await p.waitForTimeout(300)
        expect(await warning.isVisible() && await p.evaluate(() => !sessionStorage.getItem('cerulean:update-draft')), 'blocked update left a stale draft')
        await p.evaluate(() => {
          window.__storageFull = false
        })
        await warning.getByRole('button', { name: 'Повторить' }).click()
        await warning.waitFor({ state: 'hidden' })
        await refuseDraft(p, p.locator(selector).getByRole('button', { name: 'Обновить', exact: true }))
        expect(await titleText(p) === 'Проверить обновление' && await note.inputValue() === 'После перезапуска', 'refusal lost the draft')
        expect(await p.locator('[data-chip="main"]').innerText() === 'Задачи', 'refusal lost the manual destination')
      }
      await Promise.all([
        p.waitForEvent('load'),
        p.locator(selector).getByRole('button', { name: 'Обновить', exact: true }).click()
      ])
      await title(p).click()
      expect(await titleText(p) === 'Проверить обновление', `lost title after ${selector}`)
      expect(await note.inputValue() === 'После перезапуска', `lost note after ${selector}`)
      expect(await p.locator('[data-chip="main"]').innerText() === 'Задачи', `lost target after ${selector}`)
      expect(await store(p, data => data.livePages.find(x => x.title === 'Задачи').views[0].name === 'Список задач'), 'lost the view edit')
    }
  } },

  // A page reopens on its first view. A closed draft must keep the day, column or destination it would get on send.
  { id: 'ub-10-page-context', device: MOBILE, run: async (p) => {
    await ready(p)
    const { id, target } = await store(p, (data) => {
      const target = data.livePages.find(x => x.title === 'Задачи').id
      const page = data.createPage({ title: 'План', props: [
        { id: 'stage', name: 'Этап', type: 'select', options: [{ id: 'new', name: 'Новое' }, { id: 'review', name: 'Проверка' }] }
      ] })
      const list = page.views[0]
      data.updatePage(page.id, { views: [
        list,
        { ...list, id: 'calendar', name: 'Дни', layout: 'calendar' },
        { ...list, id: 'board', name: 'Этапы', layout: 'board', groupBy: 'stage' },
        { ...list, id: 'due', name: 'Сроки', layout: 'board', groupBy: 'due' },
        { ...list, id: 'collect', name: 'Сбор', from: 'pick', pages: [target] }
      ] })
      return { id: page.id, target }
    })
    await goPage(p, 'План')
    const update = banner(p).getByRole('button', { name: 'Обновить' })
    const sent = async (name, choice) => {
      await p.getByRole('tab', { name, exact: true }).click()
      if (choice) await choice.click()
      await openField(p)
      await title(p).fill(name)
      await title(p).blur()
      await pill(p).waitFor()
      await update.click()
      await notice(p).filter({ hasText: 'Сначала сохраните запись' }).waitFor({ timeout: 5000 })
      expect(await titleText(p) === name, `lost draft on ${name}`)
      expect(await p.evaluate(() => !sessionStorage.getItem('cerulean:update-draft')), 'blocked update left a stale draft')
      await openField(p)
      await title(p).press('Enter')
      await title(p).blur()
      await p.clock.runFor(6500)
      return store(p, (data, text) => data.liveRecords.find(r => r.text === text), name)
    }
    const day = await sent('Дни', p.getByRole('button', { name: '23 октября', exact: true }))
    expect(day?.pageId === id && day.due?.date === '2026-10-23', 'lost calendar day')
    const stage = await sent('Этапы', p.locator('[data-board-pill="review"]'))
    expect(stage?.pageId === id && stage.values.stage === 'review', 'lost stage')
    const due = await sent('Сроки', p.locator('[data-board-pill="tomorrow"]'))
    expect(due?.pageId === id && due.due?.date === '2026-10-20', 'lost due column')
    const collected = await sent('Сбор')
    expect(collected?.pageId === target, 'lost collecting destination')

    // A manually picked date travels with the draft and no longer depends on the calendar.
    await p.getByRole('tab', { name: 'Дни', exact: true }).click()
    await p.getByRole('button', { name: /^23 октября/ }).click()
    await openField(p)
    await title(p).fill('Явный срок')
    await p.locator('[data-composer-add]').click()
    await p.getByRole('menuitem', { name: 'Завтра' }).click()
    await title(p).blur()
    await pill(p).waitFor()
    await Promise.all([p.waitForEvent('load'), update.click()])
    await p.getByRole('button', { name: 'Записать', exact: true }).click()
    expect(await store(p, data => data.liveRecords.find(r => r.text === 'Явный срок')?.due?.date === '2026-10-20'), 'lost explicit date on reload')
  } },

  // 8. «Обновить» reloads on the same page and the field keeps its words
  { id: 'ub-8-update', device: MOBILE, run: async (p) => {
    await ready(p)
    await goPage(p, 'Покупки')
    const at = p.url()
    await openField(p)
    await title(p).fill('Хлеб')
    await p.locator('[data-field="open"]').evaluate(() => document.activeElement?.blur())
    await p.keyboard.press('Escape').catch(() => {})
    await tapFreePage(p)
    const update = banner(p).getByRole('button', { name: 'Обновить' })
    await refuseDraft(p, update)
    expect(await titleText(p) === 'Хлеб', 'refusal lost the page draft')
    await openField(p)
    await p.keyboard.press('End')
    await p.keyboard.type(' и сыр')
    await title(p).blur()
    await tapFreePage(p)
    expect(await titleText(p) === 'Хлеб и сыр', 'the refused draft was not editable')
    await p.clock.runFor(6000)
    await Promise.all([p.waitForEvent('load'), update.click()])
    await p.waitForSelector('main')
    await p.waitForTimeout(500)
    expect(p.url() === at, `another page: ${p.url()}`)
    const kept = await titleText(p)
    expect(kept === 'Хлеб и сыр', `the words went: ${kept}`)
  } }
]

/** Puts a page's field away by a tap over the list */
async function tapFreePage(p) {
  if (!(await pill(p).isVisible())) await p.mouse.click(195, 300)
  await p.waitForTimeout(200)
}
