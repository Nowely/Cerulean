// Starting points for a page. After a template is applied the page is an ordinary page.
import type { Glyph, Layout, Page, PageColor, PropDef, TemplateKey, ViewDef } from './types'
import { uid } from './ids'

export const RECORD_NOUN: Page['noun'] = ['запись', 'записи', 'записей']

export interface Template {
  key: TemplateKey
  name: string
  glyph: Glyph
  description: string
  hasDone: boolean
  hasSubitems?: boolean
  noun: Page['noun']
  props: () => PropDef[]
  views: (props: PropDef[]) => ViewDef[]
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

const isOldDone = (v: ViewDef) => v.name === 'Готово' && v.filter.length === 1 && v.filter[0]!.field === 'done' && v.filter[0]!.value === true

/**
 * A stored page as v23 reads it, with no step over the data: the done view a starter named «Готово» reads as
 * «Сделано» (a view the user named so, with other rules, keeps its name). The same object when nothing changes
 */
export function readPage(page: Page): Page {
  if (!page.views?.some(isOldDone) || page.views.some(v => v.name === DONE_VIEW)) return page
  return { ...page, views: page.views.map(v => isOldDone(v) ? { ...v, name: DONE_VIEW } : v) }
}

export const DEPARTMENTS = ['Хлеб и выпечка', 'Молочное', 'Овощи и фрукты', 'Мясо и рыба', 'Бакалея', 'Бытовая химия', 'Прочее']
/** Option dots of the departments in the property editor, as the mockups colour them */
const DEPARTMENT_COLORS: PageColor[] = ['yellow', 'blue', 'green', 'pink', 'brown', 'purple', 'gray']

export function shoppingProps(): PropDef[] {
  const norm = uid('f')
  return [
    { id: uid('f'), name: 'Отдел', type: 'select', options: DEPARTMENTS.map((name, i) => ({ id: uid('o'), name, color: DEPARTMENT_COLORS[i] })) },
    { id: uid('f'), name: 'Количество', type: 'text' },
    { id: uid('f'), name: 'Осталось', type: 'number', unit: 'шт', normProp: norm },
    { id: norm, name: 'Норма', type: 'number', unit: 'шт' }
  ]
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
    props: shoppingProps,
    views: (props) => {
      const left = props.find(p => p.name === 'Осталось')!
      const norm = props.find(p => p.id === left.normProp)!
      return [
        listView('Купить', {
          filter: [{ field: 'done', op: 'is', value: false }],
          shown: props.filter(p => p.name === 'Количество' || p.name === 'Осталось').map(p => p.id),
          stock: { mode: 'buy', amountProp: left.id, normProp: norm.id }
        }),
        listView('Запасы', { filter: [{ field: left.id, op: 'notEmpty' }], shown: [left.id], stock: { mode: 'stock', amountProp: left.id, normProp: norm.id } }),
        listView('Куплено', { filter: [{ field: 'done', op: 'is', value: true }, { field: left.id, op: 'empty' }], shown: [] })
      ]
    }
  },
  {
    key: 'todo',
    name: 'Задачи',
    glyph: 'check',
    description: 'дела и сроки',
    hasDone: true,
    noun: ['дело', 'дела', 'дел'],
    props: () => [],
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
    props: () => [],
    views: () => defaultViews(true)
  },
  {
    key: 'note',
    name: 'Идеи',
    glyph: 'bulb',
    description: 'мысли, ссылки, черновики',
    hasDone: false,
    noun: ['идея', 'идеи', 'идей'],
    props: () => [],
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
  props: () => [],
  views: () => [listView('Список', { from: 'all', dues: ['late', 'week'], filter: [{ field: 'done', op: 'is', value: false }] })]
}

/** «Начать с шаблона» on a new page: the four starters, then «На неделе» */
export const STARTERS: Template[] = [...TEMPLATES, WEEK_STARTER]

export function templateByKey(key: TemplateKey): Template {
  return STARTERS.find(t => t.key === key)!
}

/** Fields a template sets on a page; an empty title takes the template's name */
export function applyTemplate(page: Page, key: TemplateKey): Partial<Page> {
  const t = templateByKey(key)
  const props = t.props()
  const views = t.views(props)
  const left = key === 'shop' ? props.find(p => p.name === 'Осталось')! : undefined
  return {
    template: key,
    title: page.title.trim() ? page.title : t.name,
    glyph: t.glyph,
    // A page that only collects has no «Что сюда класть»: nothing is filed there by words
    description: key === 'week' ? '' : page.description.trim() ? page.description : t.description,
    hasDone: t.hasDone,
    ...(t.hasSubitems ? { hasSubitems: true } : {}),
    noun: t.noun,
    props,
    views,
    stocks: left ? [{ amountProp: left.id, normProp: left.normProp!, buyViewId: views[0]!.id, stockViewId: views[1]!.id }] : []
  }
}
