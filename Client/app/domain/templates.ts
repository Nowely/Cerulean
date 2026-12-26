// Starting points for a page. After a template is applied the page is an ordinary page.
import type { Glyph, Id, Layout, Page, PageColor, PropDef, TemplateKey, ViewDef } from './types'
import { uid } from './ids'
import { isPlainDoneView } from './archive'

export const RECORD_NOUN: Page['noun'] = ['запись', 'записи', 'записей']

export interface Template {
  key: TemplateKey
  name: string
  glyph: Glyph
  description: string
  hasDone: boolean
  hasSubitems?: boolean
  noun: Page['noun']
  props?: () => PropDef[]
  views: (props: PropDef[], quantityPropId?: Id) => ViewDef[]
}

/** «Как показывать», as a view's own name and in lower case after it («Купить · список») */
export const LAYOUT_NAMES: Record<Layout, string> = { list: 'Список', board: 'Доска', table: 'Таблица', calendar: 'Календарь' }

/** A new view is named after its type; a second one of a type is «Список 2» (v22, U14) */
export function nameForLayout(views: ViewDef[], layout: Layout, except?: string): string {
  const base = LAYOUT_NAMES[layout]
  const taken = new Set(views.filter(v => v.id !== except).map(v => v.name))
  let n = 1
  while (taken.has(n === 1 ? base : `${base} ${n}`)) n++
  return n === 1 ? base : `${base} ${n}`
}

export function listView(name: string, patch: Partial<ViewDef> = {}): ViewDef {
  return { id: uid('v'), name, layout: 'list', filter: [], groupBy: null, sort: 'manual', shown: ['due'], ...patch }
}

/** The view of finished records (v23, one meaning per word: «Готово» is only a button now) */
export const DONE_VIEW = 'Сделано'
const doneView = () => listView(DONE_VIEW, { filter: [{ field: 'done', op: 'is', value: true }] })

/** «Список» shows what is left, «Сделано» what is done; a page without a checkbox shows everything */
export function defaultViews(hasDone: boolean): ViewDef[] {
  if (!hasDone) return [listView('Список')]
  return [listView('Список', { filter: [{ field: 'done', op: 'is', value: false }] }), doneView()]
}

/**
 * A stored page as v23 reads it, with no step over the data: the done view a starter named «Готово» reads as
 * «Сделано» (a view the user named so, with other rules, keeps its name). The same object when nothing changes
 */
export function readPage(page: Page): Page {
  const isOldDone = (v: ViewDef) => v.name === 'Готово' && isPlainDoneView(page, v) && v.filter.length === 1
  if (!Array.isArray(page.views) || !page.views.some(isOldDone) || page.views.some(v => v.name === DONE_VIEW)) return page
  return { ...page, views: page.views.map(v => isOldDone(v) ? { ...v, name: DONE_VIEW } : v) }
}

const DEPARTMENTS = ['Хлеб и выпечка', 'Молочное', 'Овощи и фрукты', 'Мясо и рыба', 'Бакалея', 'Бытовая химия', 'Прочее']
/** Option dots of the departments in the property editor, as the mockups colour them */
const DEPARTMENT_COLORS: PageColor[] = ['yellow', 'blue', 'green', 'pink', 'brown', 'purple', 'gray']

export function shoppingProps() {
  const department: PropDef = {
    id: uid('f'), name: 'Отдел', type: 'select',
    options: DEPARTMENTS.map((name, i) => ({ id: uid('o'), name, color: DEPARTMENT_COLORS[i] }))
  }
  const quantity: PropDef = { id: uid('f'), name: 'Количество', type: 'text' }
  return { department, quantity }
}

/** The four starters, in the same order on first run and on a new page. A starter sets no colour (v23): a page is «Без цвета» until one is chosen */
export const TEMPLATES: Template[] = [
  {
    key: 'shop',
    name: 'Покупки',
    glyph: 'basket',
    description: 'что купить: еда, бытовое',
    hasDone: true,
    noun: ['купить', 'купить', 'купить'],
    views: (_, quantityPropId) => [
      listView('Купить', {
        filter: [{ field: 'done', op: 'is', value: false }],
        shown: quantityPropId ? [quantityPropId] : []
      }),
      listView('Куплено', { filter: [{ field: 'done', op: 'is', value: true }], shown: [] })
    ]
  },
  {
    key: 'todo',
    name: 'Задачи',
    glyph: 'check',
    description: 'дела и сроки',
    hasDone: true,
    noun: ['дело', 'дела', 'дел'],
    views: () => [
      listView('Список', { filter: [{ field: 'done', op: 'is', value: false }] }),
      listView('Календарь', { layout: 'calendar', filter: [{ field: 'done', op: 'is', value: false }] }),
      doneView()
    ]
  },
  {
    key: 'goal',
    name: 'Цели',
    glyph: 'target',
    description: 'цели с подпунктами',
    hasDone: true,
    hasSubitems: true,
    noun: ['цель', 'цели', 'целей'],
    views: () => defaultViews(true)
  },
  {
    key: 'note',
    name: 'Идеи',
    glyph: 'bulb',
    description: 'мысли, ссылки, черновики',
    hasDone: false,
    noun: ['идея', 'идеи', 'идей'],
    views: () => defaultViews(false)
  }
]

/**
 * «На неделе» (v24 fixes, 5): a page whose first view collects from every page, «Просрочено · На неделе · не сделано»,
 * so it holds nothing itself. Only a new page offers it; the first-run card keeps the four that make pages of records
 */
export const WEEK_STARTER: Template = {
  key: 'week',
  name: 'На неделе',
  // The calendar family's second glyph: Сегодня wears the calendar (item 22)
  glyph: 'calweek',
  description: '',
  hasDone: true,
  noun: ['дело', 'дела', 'дел'],
  views: () => [listView('Список', { from: 'all', dues: ['late', 'week'], filter: [{ field: 'done', op: 'is', value: false }] })]
}

/** «Начать с шаблона» on a new page: the four starters, then «На неделе» */
export const STARTERS: Template[] = [...TEMPLATES, WEEK_STARTER]

/** Built-in gallery template: Projects (Board + List + Table + folded Done, Status & Priority & Created, subitems). */
const PROJECTS_TEMPLATE: Template = {
  key: 'projects',
  name: 'Проекты',
  glyph: 'work',
  description: 'проекты, этапы, релизы',
  hasDone: true,
  hasSubitems: true,
  noun: ['задача', 'задачи', 'задач'],
  props: () => [
    {
      id: uid('f'),
      name: 'Статус',
      type: 'select',
      display: 'always',
      options: [
        { id: uid('o'), name: 'План', color: 'gray' },
        { id: uid('o'), name: 'В работе', color: 'blue' },
        { id: uid('o'), name: 'На проверке', color: 'yellow' }
      ]
    },
    {
      id: uid('f'),
      name: 'Приоритет',
      type: 'select',
      display: 'nonEmpty',
      options: [
        { id: uid('o'), name: 'Высокий', color: 'pink' },
        { id: uid('o'), name: 'Средний', color: 'yellow' },
        { id: uid('o'), name: 'Низкий', color: 'gray' }
      ]
    },
    { id: uid('f'), name: 'Создано', type: 'created', display: 'always' }
  ],
  views: ([status, priority, created]) => [
    listView('Доска', {
      layout: 'board',
      groupBy: status!.id,
      filter: [{ field: 'done', op: 'is', value: false }],
      shown: ['due', priority!.id],
      named: true
    }),
    listView('Список', {
      filter: [{ field: 'done', op: 'is', value: false }],
      shown: [status!.id, priority!.id, 'due'],
      named: true
    }),
    listView('Таблица', {
      layout: 'table',
      filter: [],
      shown: [status!.id, priority!.id, 'due', created!.id],
      named: true
    }),
    doneView()
  ]
}

/** Built-in gallery template: Expenses (Table with sum footer + grouped List by Category, no done checkboxes). */
const EXPENSES_TEMPLATE: Template = {
  key: 'expenses',
  name: 'Расходы',
  glyph: 'money',
  description: 'расходы, чеки, подписки',
  hasDone: false,
  noun: ['трата', 'траты', 'трат'],
  props: () => [
    { id: uid('f'), name: 'Сумма', type: 'number', unit: '₽', counter: false, display: 'always' },
    {
      id: uid('f'),
      name: 'Категория',
      type: 'select',
      display: 'always',
      options: [
        { id: uid('o'), name: 'Еда', color: 'green' },
        { id: uid('o'), name: 'Дом', color: 'brown' },
        { id: uid('o'), name: 'Транспорт', color: 'blue' },
        { id: uid('o'), name: 'Подписки', color: 'purple' },
        { id: uid('o'), name: 'Прочее', color: 'gray' }
      ]
    },
    { id: uid('f'), name: 'Оплачено', type: 'checkbox', display: 'always' },
    { id: uid('f'), name: 'Создано', type: 'created', display: 'always' }
  ],
  views: ([amount, category, paid, created]) => [
    listView('Таблица', {
      layout: 'table',
      filter: [],
      shown: [amount!.id, category!.id, paid!.id, created!.id],
      summary: { propId: amount!.id, op: 'sum' },
      named: true
    }),
    listView('По категориям', {
      layout: 'list',
      groupBy: category!.id,
      filter: [],
      shown: [amount!.id, paid!.id],
      summary: { propId: amount!.id, op: 'sum' },
      named: true
    })
  ]
}

const ALL_TEMPLATES: Template[] = [...STARTERS, PROJECTS_TEMPLATE, EXPENSES_TEMPLATE]

function templateByKey(key: TemplateKey): Template {
  return ALL_TEMPLATES.find(t => t.key === key)!
}

/** Fields a template sets on a page; an empty title takes the template's name */
export function applyTemplate(page: Page, key: TemplateKey): Partial<Page> {
  const t = templateByKey(key)
  const shop = key === 'shop' ? shoppingProps() : undefined
  const props = shop ? [shop.department, shop.quantity] : t.props?.() ?? []
  const views = t.views(props, shop?.quantity.id)
  return {
    template: key,
    title: page.title.trim() ? page.title : t.name,
    glyph: t.glyph,
    // A page that only collects has no «Что сюда класть»: nothing is filed there by words
    description: key === 'week' ? '' : page.description.trim() ? page.description : t.description,
    hasDone: t.hasDone,
    hasSubitems: t.hasSubitems ? true : undefined,
    subitemsDisplay: undefined,
    dueDisplay: undefined,
    titles: undefined,
    departmentMemory: undefined,
    templates: undefined,
    propOrder: undefined,
    noun: t.noun,
    props,
    quantityPropId: shop?.quantity.id ?? null,
    departmentPropId: shop?.department.id ?? null,
    views,
    stocks: []
  }
}
