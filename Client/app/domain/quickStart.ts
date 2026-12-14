// Single source of truth for the interactive «Быстрый старт» showcase page.
// Used both on first run (`domain/seed.ts`, `seed: true`) and when an existing user picks
// «Быстрый старт» in «Начать с» (`PageStarters.vue` -> `data.applyQuickStart`, `seed: false`).
import type { BodyDoc, BodyNode, Id, Page, PropDef, Rec } from './types'
import { addDays, dayKey } from './dates'
import { newRecord } from './factory'
import { DONE_VIEW, listView } from './templates'
import { uid } from './ids'
import { mentionIds } from './body'

const tx = (text: string, bold = false): BodyNode => bold ? { type: 'text', text, marks: [{ type: 'bold' }] } : { type: 'text', text }
const men = (page: Page): BodyNode => ({ type: 'mention', attrs: { id: page.id, label: page.title, mentionSuggestionChar: '@' } })
const para = (...content: (BodyNode | string)[]): BodyNode => ({ type: 'paragraph', content: content.map(c => typeof c === 'string' ? tx(c) : c) })
const heading = (text: string): BodyNode => ({ type: 'heading', attrs: { level: 2 }, content: [tx(text)] })
const callout = (...content: BodyNode[]): BodyNode => ({ type: 'callout', content })
const codeBlock = (text: string): BodyNode => ({ type: 'codeBlock', content: [tx(text)] })
const bullets = (...items: (BodyNode | string)[][]): BodyNode => ({
  type: 'bulletList',
  content: items.map(c => ({ type: 'listItem', content: [para(...c)] }))
})
const taskList = (...items: [boolean, ...(BodyNode | string)[]][]): BodyNode => ({
  type: 'taskList',
  content: items.map(([checked, ...parts]) => ({
    type: 'taskItem',
    attrs: { checked },
    content: [para(...parts)]
  }))
})
const details = (summary: string, open: boolean, ...content: BodyNode[]): BodyNode => ({
  type: 'details',
  attrs: { open },
  content: [
    { type: 'detailsSummary', content: [tx(summary)] },
    { type: 'detailsContent', content }
  ]
})

function withBody(...content: BodyNode[]): { body: BodyDoc, mentions: Id[] } {
  const body: BodyDoc = { type: 'doc', content }
  return { body, mentions: mentionIds(body) }
}

export interface QuickStartOptions {
  now?: number
  desk?: boolean
  /** True for first-run examples (keeps composer placeholder and first-sync deduplication); false when created manually */
  seed?: boolean
  /** Custom title typed by the user before picking the starter (falls back to «Быстрый старт») */
  title?: string
  /** Optional live starter pages to cross-link via clickable @mentions */
  shopPage?: Page
  todoPage?: Page
}

/** Builds page metadata, 3 visible views + folded archive, properties, and 7 interactive steps (+2 subitems). */
export function buildQuickStart(pageId: Id, opts: QuickStartOptions = {}): { patch: Partial<Page>, records: Rec[] } {
  const now = opts.now ?? Date.now()
  const desk = Boolean(opts.desk)
  const seed = Boolean(opts.seed)
  const tomorrow = addDays(dayKey(now), 1)

  // Properties: Topic (select -> Board columns), Time (number -> Table sum footer), Created (system timestamp)
  const optCapture = { id: uid('o'), name: 'Запись', color: 'blue' as const }
  const optViews = { id: uid('o'), name: 'Виды', color: 'purple' as const }
  const optNotes = { id: uid('o'), name: 'Заметки', color: 'teal' as const }
  const optSync = { id: uid('o'), name: 'Синк и ИИ', color: 'green' as const }

  const topicProp: PropDef = {
    id: uid('f'),
    name: 'Тема',
    type: 'select',
    display: 'always',
    options: [optCapture, optViews, optNotes, optSync]
  }
  const timeProp: PropDef = {
    id: uid('f'),
    name: 'Время',
    type: 'number',
    unit: 'мин',
    display: 'nonEmpty'
  }
  const createdProp: PropDef = {
    id: uid('f'),
    name: 'Создано',
    type: 'created',
    display: 'always'
  }

  // 3 visible tabs (Шаги | Доска | Таблица) + canonical folded «Сделано» archive at the bottom of Шаги
  const views = [
    listView('Шаги', {
      filter: [{ field: 'done', op: 'is', value: false }],
      shown: [topicProp.id, 'due'],
      named: true
    }),
    listView('Доска', {
      layout: 'board',
      groupBy: topicProp.id,
      filter: [{ field: 'done', op: 'is', value: false }],
      shown: ['due', timeProp.id],
      named: true
    }),
    listView('Таблица', {
      layout: 'table',
      filter: [],
      shown: [topicProp.id, timeProp.id, 'due', createdProp.id],
      summary: { propId: timeProp.id, op: 'sum' },
      named: true
    }),
    listView(DONE_VIEW, {
      filter: [{ field: 'done', op: 'is', value: true }],
      shown: []
    })
  ]

  // Compact page note: 1 short callout + 1 collapsed cheatsheet toggle (keeps steps visible above the fold on phone)
  const pageBody = withBody(
    callout(para('Cerulean работает офлайн и хранит данные в браузере. Отмечайте шаги, пробуйте виды сверху и удалите страницу, когда освоитесь.')),
    details(
      'Шпаргалка: [], /, @, сроки и поиск',
      false,
      bullets(
        ['В заметке: ', tx('[] ', true), '— чек-лист, ', tx('/ ', true), '— блоки на компьютере (выноска, спойлер, код), ', tx('@', true), ' — ссылка на страницу или запись'],
        ['В поле записи даты и суммы понимаются словами: «завтра в 10», «каждую среду», «1450 ₽»'],
        ['Быстрый поиск по всему: лупа сверху или ', tx('Ctrl+K', true), ' на компьютере']
      )
    )
  )

  const records: Rec[] = []
  const addStep = (
    order: number,
    text: string,
    topicId: Id,
    mins: number,
    bodyNodes: BodyNode[],
    extra: Partial<Rec> = {}
  ): Rec => {
    const r = newRecord({
      pageId,
      text,
      order,
      addedAt: now - order,
      values: { [topicProp.id]: topicId, [timeProp.id]: mins },
      ...withBody(...bodyNodes),
      ...(seed ? { seed: true } : {}),
      ...extra
    }, now)
    records.push(r)
    return r
  }

  // 1. Capture
  addStep(
    0,
    desk ? 'Запишите мысль в поле слева внизу' : 'Запишите мысль в поле внизу',
    optCapture.id,
    1,
    [
      para('Нажмите на поле ввода — над ним появится выбор страницы. Можно писать естественно: ', tx('«позвонить маме завтра в 10»', true), ' или ', tx('«оплатить интернет 750 ₽»', true), ' — дата и суммы распознаются сами.'),
      callout(para('Нажмите на распознанный чип срока или суммы, чтобы уточнить его или убрать в один тап.'))
    ]
  )

  // 2. DatePicker + repeat (tomorrow 10:00 weekly -> keeps «Сегодня» clean on day one!)
  addStep(
    1,
    'Попробуйте срок и повтор',
    optCapture.id,
    1,
    [
      para('Нажмите на чип «Завтра» у этой записи — откроется компактный календарь со временем и повтором.'),
      para('Если отметить повторяющуюся запись выполненной, она не исчезнет, а перенесётся на следующую неделю (внизу появится кнопка «Отменить»).')
    ],
    {
      due: { date: tomorrow, time: '10:00', repeat: { every: 1, unit: 'week' } }
    }
  )

  // 3. Rich document showcase + native [ ] checklist + Вариант В subitems property
  const docStep = addStep(
    2,
    'Откройте эту запись — внутри мини-документ',
    optNotes.id,
    2,
    [
      heading('Блоки и чек-лист прямо в заметке'),
      callout(para('Наберите «/» с новой строки на компьютере или полистайте панель форматирования над клавиатурой на телефоне.')),
      taskList(
        [true, 'Чек-лист в заметке отмечается в один тап прямо при чтении'],
        [false, 'Нажмите Enter внутри чек-листа — появится следующий пункт'],
        [false, 'Сверните или раскройте спойлер ниже']
      ),
      details(
        'Сворачиваемый блок для деталей',
        true,
        bullets(
          ['Управляемые «Подпункты» выше — опциональное свойство страницы (включается в «Настройки страницы → Параметры страницы»)'],
          ['Через «⋯ → Разложить заметку» любой список можно превратить в подпункты или записи']
        )
      ),
      codeBlock('[] чек-лист  ·  :: выноска  ·  >> спойлер  ·  ``` код  ·  @ссылка')
    ]
  )

  // 2 subitems under step 3 (1 done, 1 open -> immediately showcases «Подпункты | 1 из 2 ⌄» in RecordView & «1/2 ⌄» in list)
  records.push(
    newRecord({
      pageId,
      parentId: docStep.id,
      text: 'Открыть свойства сверху и нажать на «Подпункты»',
      done: true,
      doneAt: now - 2,
      order: 0,
      addedAt: now - 10,
      ...(seed ? { seed: true } : {})
    }, now),
    newRecord({
      pageId,
      parentId: docStep.id,
      text: 'Настроить видимость свойства: «Всегда / Если заполнено / Скрывать»',
      order: 1,
      addedAt: now - 9,
      ...(seed ? { seed: true } : {})
    }, now)
  )

  // 4. Views: Board & Table
  addStep(
    3,
    'Переключите вид на «Доску» или «Таблицу»',
    optViews.id,
    2,
    [
      para('У одной страницы может быть сколько угодно видов одних и тех же записей:'),
      bullets(
        [tx('«Доска»', true), ' — перетаскивайте карточки между колонками (мышью на компьютере или долгим нажатием на телефоне)'],
        [tx('«Таблица»', true), ' — свойства столбцами, сортировка по заголовкам и строка ', tx('«Итого: 10 мин»', true), ' внизу'],
        ['Иконка ползунков справа открывает ', tx('«Настройки страницы»', true), ': фильтры, группировку, свойства, флажки и подпункты']
      )
    ]
  )

  // 5. Explore Покупки & Задачи with live clickable @mentions
  const exploreNodes: BodyNode[] = []
  if (opts.shopPage) {
    exploreNodes.push(para('Откройте ', men(opts.shopPage), ' — там чистый плоский список с 1-тап счётчиками «−/+», а учёт остатков («Запасы») при желании включается в настройках страницы.'))
  } else {
    exploreNodes.push(para('В «Покупках» удобно вести чистый плоский список с 1-тап счётчиками «−/+», а учёт остатков («Запасы») при желании включается в настройках страницы.'))
  }
  if (opts.todoPage) {
    exploreNodes.push(para('В ', men(opts.todoPage), ' и на экране «Сегодня» удобно вести дела со сроками и переносить просроченное в один тап.'))
  } else {
    exploreNodes.push(para('В «Задачах» и на экране «Сегодня» удобно вести дела со сроками и переносить просроченное в один тап.'))
  }
  exploreNodes.push(para('Упоминания через @ автоматически появляются в блоке «Связано» у обеих сторон.'))
  addStep(4, 'Загляните в «Покупки» и «Задачи»', optViews.id, 1, exploreNodes)

  // 6. S3 Sync + QR + BYOK AI
  addStep(
    5,
    'Подключите S3-синхронизацию или ИИ (по желанию)',
    optSync.id,
    2,
    [
      bullets(
        [tx('Синхронизация через свой S3-бакет', true), ': перенести подключение на второе устройство можно за секунду через QR-код или ссылку с паролем AES-256'],
        [tx('Свой ключ ИИ', true), ' (OpenAI, OpenRouter или свой адрес): усиливает «Разобрать» во «Входящих», добавляет умную раскладку списков и автозаполнение свойств']
      ),
      callout(para('Ключи хранятся только в этом браузере — в бакет и резервные копии они никогда не попадают.'))
    ]
  )

  // 7. Delete or recreate anytime
  addStep(
    6,
    'Удалите «Быстрый старт», когда освоитесь',
    optSync.id,
    1,
    [
      para('Это обычная страница: нажмите «⋯ → Удалить», когда она станет не нужна. Вернуть её в любой момент можно через «Новая страница → Быстрый старт».')
    ]
  )

  const patch: Partial<Page> = {
    title: opts.title?.trim() ? opts.title.trim() : 'Быстрый старт',
    glyph: 'list',
    hasDone: true,
    hasSubitems: true,
    subitemsDisplay: 'nonEmpty',
    description: '',
    noun: ['шаг', 'шага', 'шагов'],
    ...pageBody,
    props: [topicProp, timeProp, createdProp],
    views,
    stocks: []
  }

  return { patch, records }
}
