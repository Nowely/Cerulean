// Dec 2026 current UI showcase shots (mobile 390px + desktop 1440px, light & dark)
// Used by `pnpm shots` + `python3 docs/report/current-2026-12.py` to refresh docs/ui-current-state.html.
import { BUCKET, KEY_ID, SECRET, fakeBucket } from '../checks/sync.mjs'

export default ({ MOBILE, DESKTOP, open, openPage, settle, data }) => {
  const ready = p => p.waitForFunction(() => !!document.querySelector('#__nuxt')?.__vue_app__, null, { timeout: 15000 })
  return [
    { name: 'CurrentMobileHome', device: MOBILE, run: async (p) => {
      await open(p, '/')
      await ready(p)
      await settle(p, 300)
    } },
    { name: 'CurrentMobileShop', device: MOBILE, run: async (p) => {
      await openPage(p, 'Покупки')
      await settle(p, 300)
    } },
    { name: 'CurrentMobilePageSettings', device: MOBILE, run: async (p) => {
      await openPage(p, 'Покупки')
      await p.locator('[data-page-customize]').click()
      await p.getByRole('dialog', { name: 'Настройки страницы' }).waitFor()
      await settle(p, 350)
    } },
    { name: 'CurrentMobileDatePicker', device: MOBILE, run: async (p) => {
      await openPage(p, 'Задачи')
      await p.locator('main button', { hasText: /сегодня|завтра|10:00/i }).first().click()
      await p.locator('[data-date-picker]').waitFor()
      await settle(p, 300)
    } },
    { name: 'CurrentMobileRecord', device: MOBILE, run: async (p) => {
      await open(p, '/')
      await ready(p)
      const id = await data(p, (d) => {
        const rec = d.liveRecords.find(r => r.text === 'Яблоки')
        if (rec) {
          const pg = d.pages[rec.pageId]
          if (pg && !pg.props.some(x => x.type === 'created')) d.addProp(pg.id, { name: 'Создано', type: 'created' })
          const fresh = d.pages[rec.pageId]
          let paid = fresh.props.find(x => x.type === 'checkbox')
          if (!paid) paid = d.addProp(fresh.id, { name: 'Взять с собой', type: 'checkbox' })
          d.updateRecord(rec.id, {
            values: { ...rec.values, ...(paid ? { [paid.id]: true } : {}) },
            body: {
              type: 'doc',
              content: [
                {
                  type: 'callout',
                  content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Лучше зелёные гренни смит — для шарлотки.' }] }]
                },
                {
                  type: 'details',
                  attrs: { open: true },
                  content: [
                    { type: 'detailsSummary', content: [{ type: 'text', text: 'Пропорции на форму 24 см' }] },
                    {
                      type: 'detailsContent',
                      content: [{ type: 'paragraph', content: [{ type: 'text', text: '4 яблока, 3 яйца, стакан муки и щепотка корицы.' }] }]
                    }
                  ]
                },
                {
                  type: 'codeBlock',
                  content: [{ type: 'text', text: '180°C · 35 мин · верх-низ' }]
                }
              ]
            }
          })
        }
        return rec?.id
      })
      await data(p, d => d.flush())
      await open(p, `/r/${id}`, false)
      await settle(p, 350)
    } },
    { name: 'CurrentMobileSyncShare', device: MOBILE, run: async (p) => {
      // Made-up test credentials against the in-memory fake bucket (AGENTS.md)
      const b = fakeBucket()
      await b.attach(p.context())
      await open(p, '/settings', false)
      await ready(p)
      await p.evaluate(async ({ bucket, keyId, secret }) => {
        const s = document.querySelector('#__nuxt').__vue_app__.config.globalProperties.$pinia._s
        await s.get('cloud').connect({ bucket, keyId, secret })
      }, { bucket: BUCKET, keyId: KEY_ID, secret: SECRET })
      await settle(p, 200)
      await p.locator('main button').filter({ hasText: /^Синхронизация/ }).first().click()
      const sheet = p.getByRole('dialog', { name: 'Синхронизация' })
      await sheet.waitFor()
      await sheet.locator('[data-sync-share-btn]').click()
      const shareView = p.locator('[data-sync-share-view]')
      await shareView.waitFor()
      await shareView.getByRole('switch', { name: 'Защитить паролем' }).click()
      await p.waitForFunction(() => !document.querySelector('[data-sync-copy-link]')?.disabled, { timeout: 10000 })
      await shareView.locator('[data-sync-qr] svg path').waitFor()
      await settle(p, 350)
    } },
    { name: 'CurrentDesktopToday', device: DESKTOP, run: async (p) => {
      await open(p, '/')
      await ready(p)
      await p.locator('[data-home] [data-name]', { hasText: /^Сегодня$/ }).first().click()
      await settle(p, 400)
    } },
    { name: 'CurrentDesktopTableSummary', device: DESKTOP, run: async (p) => {
      await open(p, '/')
      await ready(p)
      const pageId = await data(p, (d) => {
        const page = d.createPage({
          title: 'Бюджет',
          hasDone: true,
          props: [
            { id: 'sum', name: 'Сумма', type: 'number', unit: '₽' },
            { id: 'paid', name: 'Оплачено', type: 'checkbox' }
          ]
        })
        d.updatePage(page.id, { views: [{ ...page.views[0], layout: 'table', shown: ['sum', 'paid'], summary: { propId: 'sum', op: 'sum' } }] })
        d.addRecord({ pageId: page.id, text: 'Аренда квартиры', values: { sum: 42000, paid: true } })
        d.addRecord({ pageId: page.id, text: 'Интернет', values: { sum: 750, paid: true } })
        d.addRecord({ pageId: page.id, text: 'Продукты на неделю', values: { sum: 5400, paid: false } })
        return page.id
      })
      await data(p, d => d.flush())
      await open(p, `/p/${pageId}`, false)
      await p.locator('[data-view-summary]').waitFor()
      await settle(p, 300)
    } },
    { name: 'CurrentDesktopBoard', device: DESKTOP, run: async (p) => {
      await open(p, '/')
      await ready(p)
      await p.locator('[data-home] [data-name]', { hasText: /^Цели$/ }).first().click()
      await settle(p, 250)
      await p.getByRole('tab', { name: 'По статусу' }).click()
      await settle(p, 350)
    } },
    { name: 'CurrentDesktopCalendar', device: DESKTOP, run: async (p) => {
      await open(p, '/')
      await ready(p)
      const pageId = await data(p, (d) => {
        const key = '2026-10-19'
        const page = d.createPage({ title: 'Календарь дел', hasDone: true })
        d.updatePage(page.id, { views: [{ ...page.views[0], layout: 'calendar' }] })
        for (let i = 1; i <= 5; i++) d.addRecord({ pageId: page.id, text: `Событие ${i}`, due: { date: key } })
        return page.id
      })
      await data(p, d => d.flush())
      await open(p, `/p/${pageId}`, false)
      await p.locator('main button', { hasText: '+2 ещё' }).first().click()
      await settle(p, 300)
    } },
    { name: 'CurrentDesktopInboxTriage', device: DESKTOP, run: async (p) => {
      await open(p, '/')
      await ready(p)
      await data(p, (d) => {
        d.addRecord({ pageId: d.inbox.id, text: 'Купить молоко и кефир' })
        d.addRecord({ pageId: d.inbox.id, text: 'Позвонить стоматологу завтра' })
      })
      await p.locator('[data-home] [data-name]', { hasText: /^Входящие$/ }).first().click()
      await p.locator('[data-inbox-triage-btn]').click()
      await p.locator('[data-inbox-triage]').waitFor()
      await settle(p, 300)
    } },
    { name: 'CurrentMobileTemplates', device: MOBILE, run: async (p) => {
      await open(p, '/')
      await ready(p)
      await p.getByRole('button', { name: 'Меню Главной' }).click()
      await p.locator('[data-home-menu]').getByRole('menuitem', { name: 'Шаблоны' }).click()
      const gallery = p.locator('[data-templates-gallery]')
      await gallery.waitFor()
      await gallery.locator('[data-template-item="builtin:projects"]').click()
      await settle(p, 350)
    } },
    { name: 'CurrentDesktopTemplates', device: DESKTOP, run: async (p) => {
      await open(p, '/')
      await ready(p)
      await p.getByRole('button', { name: 'Меню Главной' }).click()
      await p.locator('[data-home-menu]').getByRole('menuitem', { name: 'Шаблоны' }).click()
      const gallery = p.locator('[data-templates-gallery]')
      await gallery.waitFor()
      await gallery.locator('[data-template-item="builtin:projects"]').click()
      await settle(p, 350)
    } }
  ]
}
