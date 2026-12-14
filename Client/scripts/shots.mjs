// Milestone screenshots of the running app for docs/ui-current-state.html (run only on milestones or Josh's request).
// Usage: serve production or dev build, then `SHOTS_URL=http://127.0.0.1:3099 pnpm shots [filter,filter2]`
// (SHOTS_OUT, SHOTS_CHROMIUM to override). Every shot starts from a fresh browser profile with the demo data and
// the clock at 19 Oct 2026, 9:14; light and dark come from the system preference.
import { readdirSync } from 'node:fs'
import { mkdir } from 'node:fs/promises'
import { chromium } from 'playwright'

const BASE = process.env.SHOTS_URL ?? 'http://127.0.0.1:3000'
const OUT = process.env.SHOTS_OUT ?? 'shots'
const filter = process.argv[2]
const NOW = new Date('2026-10-19T09:14:00+03:00')
const DAY = 86400000

const MOBILE = { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true }
const DESKTOP = { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 }

async function settle(page, ms = 250) {
  await page.waitForTimeout(ms)
}

async function open(page, path, demo = true) {
  await page.goto(`${BASE}${path}${demo ? `${path.includes('?') ? '&' : '?'}demo` : ''}`)
  await page.waitForSelector('main, [data-app-ready]', { timeout: 15000 }).catch(() => {})
  await page.evaluate(() => document.fonts.ready)
  await settle(page, 400)
}

/** Opens a page by its title from Главная (or the desktop left column) */
async function openPage(page, title, exact = true) {
  await open(page, '/')
  await page.getByRole('link', { name: new RegExp(exact ? `^${title}` : title) }).first().click()
  await page.waitForURL(/\/(p|r)\//)
  await settle(page, 400)
}

/** The data store, read or changed in the page */
function data(page, fn, arg) {
  return page.evaluate(([src, a]) => {
    const d = document.querySelector('#__nuxt').__vue_app__.config.globalProperties.$pinia._s.get('data')
    return new Function('d', 'a', `return (${src})(d, a)`)(d, a)
  }, [fn.toString(), arg])
}

await mkdir(OUT, { recursive: true })

const helpers = { MOBILE, DESKTOP, NOW, DAY, settle, open, openPage, data }
/** @type {{ name: string, device: object, clip?: object, run: (page: import('playwright').Page) => Promise<void> }[]} */
const scenarios = []
for (const file of readdirSync(new URL('./shots/', import.meta.url)).filter(f => f.endsWith('.mjs')).sort()) {
  scenarios.push(...(await import(new URL(`./shots/${file}`, import.meta.url).href)).default(helpers))
}

const browser = await chromium.launch({ executablePath: process.env.SHOTS_CHROMIUM ?? undefined })
const failed = []
for (const s of scenarios.filter(s => !filter || filter.split(',').some(f => s.name.toLowerCase().includes(f.toLowerCase())))) {
  for (const scheme of ['light', 'dark']) {
    const context = await browser.newContext({ ...s.device, colorScheme: scheme, locale: 'ru-RU', timezoneId: 'Europe/Moscow' })
    const page = await context.newPage()
    const errors = []
    page.on('pageerror', e => errors.push(e.message))
    page.on('console', m => m.type() === 'error' && errors.push(m.text()))
    // The clock starts at NOW and keeps running, so timers and animations behave as usual
    await page.clock.setSystemTime(NOW)
    // The dev server's DevTools button is not part of the app
    await page.addInitScript(() => addEventListener('DOMContentLoaded', () => {
      const style = document.createElement('style')
      style.textContent = '#nuxt-devtools-container { display: none !important }'
      document.head.append(style)
    }))
    try {
      await s.run(page)
      await page.screenshot({ path: `${OUT}/${s.name}-${scheme}.png`, clip: s.clip })
      console.log(`✓ ${s.name}-${scheme}${errors.length ? `  (${errors.length} console errors: ${errors[0]})` : ''}`)
    } catch (e) {
      failed.push(`${s.name}-${scheme}`)
      console.log(`✗ ${s.name}-${scheme}: ${e.message.split('\n')[0]}`)
      await page.screenshot({ path: `${OUT}/${s.name}-${scheme}.png` }).catch(() => {})
    }
    await context.close()
  }
}
await browser.close()
if (failed.length) process.exitCode = 1
