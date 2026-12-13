// Dec 2026 current UI showcase shots (mobile 390px + desktop 1440px, light & dark)
// Used by `pnpm shots Current` to regenerate the live section of docs/ui-current-state.html.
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
        }
        return rec?.id
      })
      await data(p, d => d.flush())
      await open(p, `/r/${id}`, false)
      await settle(p, 300)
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
      await p.locator('[data-page-customize]').click()
      await p.getByRole('dialog', { name: 'Настроить вид', exact: true }).getByRole('radio', { name: 'Доска' }).click()
      await p.keyboard.press('Escape')
      await settle(p, 300)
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
    { name: 'CurrentDesktopJournal', device: DESKTOP, run: async (p) => {
      await open(p, '/journal')
      await ready(p)
      await settle(p, 300)
    } }
  ]
}
