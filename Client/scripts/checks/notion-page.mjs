// Unified Notion-like flexible page, collapsible «Сделано», inline row editors, 1-tap counter, and Notion record view.
import { DESKTOP, MOBILE, expect, open, store } from './lib.mjs'

const rowOf = (p, name) => p.locator('main [data-row-text]').filter({ hasText: name }).first().locator('xpath=ancestor::div[contains(@class,"group/row")][1]')

export default [
  // 1. Single-view pages hide redundant tab chrome («Список» / «Сделано») and offer one unified «Настроить» panel
  { id: 'np-1-single-view-clean', device: MOBILE, run: async (p) => {
    await open(p, '/', false)
    await p.locator('[data-home] [data-name]', { hasText: /^Быстрый старт$/ }).first().click()
    await p.locator('[data-page-bar]').waitFor()
    expect(!(await p.locator('[data-page-bar] [role="tablist"]').count()), 'single-view page still renders forced tablist')
    const custBtn = p.locator('[data-page-customize]')
    expect(await custBtn.isVisible(), 'unified customize button missing')
    expect((await custBtn.innerText()).trim() === '', `customize control should be icon-only, got: ${await custBtn.innerText()}`)
    const custBox = await custBtn.boundingBox()
    expect(!!custBox && custBox.x > 250, `customize icon should sit on the right side: ${JSON.stringify(custBox)}`)
    await custBtn.click()
    const sheet = p.getByRole('dialog', { name: 'Настроить вид', exact: true })
    await sheet.waitFor()
    expect(await sheet.getByRole('radio', { name: 'Таблица' }).isVisible(), 'visual layout switcher missing')
    expect(await sheet.getByText('Поля и свойства').isVisible(), 'unified properties section missing')
    expect(await sheet.getByRole('button', { name: 'Включить запасы' }).isVisible(), 'stock toggle missing')
    // Switch layout directly to Table and verify TableLayout renders with header icons
    await sheet.getByRole('radio', { name: 'Таблица' }).click()
    await p.keyboard.press('Escape')
    await p.locator('[data-phone-table]').waitFor()
  } },

  // 2. Completed items fold into collapsible «Сделано» / «Куплено» at the bottom instead of a permanent tab
  { id: 'np-2-collapsible-done', device: MOBILE, run: async (p) => {
    await open(p, '/', false)
    await p.locator('[data-home] [data-name]', { hasText: /^Быстрый старт$/ }).first().click()
    await p.locator('[data-row-text]').first().waitFor()
    expect(!(await p.locator('[data-done-section]').count()), 'done section shown before any item is ticked')
    const firstRow = rowOf(p, 'Запишите что-нибудь')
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
    expect(await section.locator('[data-row-text]', { hasText: 'Запишите что-нибудь' }).isVisible(), 'ticked record missing inside expanded done section')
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
    await p.locator('[data-page-bar]').waitFor()
    expect(!(await p.locator('[data-page-bar] [role="tablist"]').count()), 'Идеи should not show tabs with 1 view')
    await p.locator('[data-page-customize]').click()
    const pop = p.getByRole('dialog', { name: 'Настроить вид', exact: true })
    await pop.getByRole('button', { name: 'Добавить вкладку вида' }).click()
    await p.getByRole('dialog', { name: 'Новый вид', exact: true }).getByRole('button', { name: /Таблица/ }).click()
    await p.locator('[data-page-bar] [role="tab"]').first().waitFor()
    expect(await p.locator('[data-page-bar] [role="tab"]').count() === 2, 'adding a second view did not reveal 2 tabs')
    await p.locator('[data-page-customize]').click()
    await p.getByRole('dialog', { name: 'Настроить вид', exact: true }).getByRole('button', { name: 'Удалить вид' }).click()
    await p.waitForTimeout(150)
    expect(!(await p.locator('[data-page-bar] [role="tablist"]').count()), 'deleting second view did not hide tablist')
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
    // Tap existing «2 л» chip → inline stepper → tap + → «3 л»
    await milkRow.locator('[data-row-qty]').click()
    await milkRow.getByRole('button', { name: /Больше: Молоко/ }).click()
    await p.waitForTimeout(150)
    expect((await milkRow.locator('[data-row-qty]').innerText()).trim() === '3 л', `expected 3 л, got ${await milkRow.locator('[data-row-qty]').innerText()}`)

    // Tap quiet «+1» on uncounted «Хлеб» → starts at «1 шт» with inline stepper open
    const breadRow = rowOf(p, 'Хлеб')
    await breadRow.locator('[data-row-count-start]').click()
    await p.waitForTimeout(150)
    expect((await breadRow.locator('[data-row-qty]').innerText()).trim() === '1 шт', `expected 1 шт on Хлеб, got ${await breadRow.locator('[data-row-qty]').innerText()}`)

    // Tap tracked stock «Яблоки» (0/3) → expand → tap center value → opens StockEditor right from list
    const applesRow = rowOf(p, 'Яблоки')
    await applesRow.getByRole('button', { name: /Осталось.*Яблоки/ }).click()
    await applesRow.getByRole('button', { name: /Настроить остаток и норму: Яблоки/ }).click()
    const editor = p.getByRole('dialog', { name: 'Запас', exact: true })
    await editor.waitFor()
    expect(await editor.getByRole('button', { name: 'кг', exact: true }).isVisible(), 'quick unit chips missing in StockEditor')
    await editor.getByRole('button', { name: 'Отмена' }).click()
  } },

  // 6. Notion-style 2-column RecordView with inline stock/number stepper and separated note canvas
  { id: 'np-6-notion-record-view', device: MOBILE, run: async (p) => {
    await open(p, '/', true)
    const appleId = await store(p, data => data.liveRecords.find(r => r.text === 'Яблоки')?.id)
    expect(!!appleId, 'demo Яблоки not found')
    await p.goto(`http://localhost:3000/r/${appleId}`)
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
    const pop = p.getByRole('dialog', { name: 'Настроить вид', exact: true })
    await pop.getByRole('radio', { name: 'Таблица' }).click()
    await p.waitForTimeout(150)
    const tabNames = await p.locator('[data-page-bar] [role="tab"]').allInnerTexts()
    expect(tabNames[0] === 'Купить', `switching Купить to table overwrote tab name: ${tabNames[0]}`)
    expect(await p.getByRole('columnheader', { name: 'Количество' }).isVisible(), 'Количество columnheader missing in table')
    await pop.getByRole('switch', { name: 'Количество' }).click()
    await p.waitForTimeout(150)
    expect(!(await p.getByRole('columnheader', { name: 'Количество' }).count()), 'toggling Количество off did not hide table column')
    await p.keyboard.press('Escape')
  } },

  // 8. Покупки starts flat with no unexpected grouping and does not auto-assign Отдел without AI
  { id: 'np-8-flat-shop-no-auto-dept', device: MOBILE, run: async (p) => {
    await open(p, '/', false)
    await p.locator('[data-home] [data-name]', { hasText: /^Покупки$/ }).first().click()
    await p.locator('[data-composer] textarea').first().click()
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
  } }
]
