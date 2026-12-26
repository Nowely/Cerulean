// Pure domain catalog, schema cloning, instantiation, and live-preview builder for the unified Templates Gallery.
// Framework-free: no Vue, Pinia, or store imports.
import type {
  BuiltinProp,
  Glyph,
  Id,
  Page,
  PageColor,
  PageTemplateRec,
  PropDef,
  Rec,
  RecTemplate,
  StockConfig,
  TemplateKey,
  ViewDef
} from './types'
import { addDays, dayKey } from './dates'
import { mentionIds } from './body'
import { newPage, newRecord } from './factory'
import { uid } from './ids'
import { pageColor } from './look'
import { buildQuickStart } from './quickStart'
import { copyDoc } from './recordTemplates'
import { applyTemplate, LAYOUT_NAMES } from './templates'
import { count } from './text'
import { isPlainDoneView } from './archive'

export type BuiltinTemplateKey = 'quick-start' | TemplateKey

export interface BuiltinTemplateMeta {
  key: BuiltinTemplateKey
  name: string
  glyph: Glyph
  hint: string
  /** True when preview records are illustrative only and the created page starts empty. */
  sampleOnly: boolean
  /** Short labels of the main views shown in the gallery list. */
  viewLabels: string[]
}

export interface TemplatePreviewData {
  key: string
  title: string
  glyph: Glyph | null
  color: PageColor | null
  hint: string
  summary: string
  page: Page
  visibleViews: ViewDef[]
  records: Rec[]
  subitems: Record<Id, Rec[]>
  sampleOnly: boolean
  createdCount: number
}

const VIEW_FORMS = ['вид', 'вида', 'видов'] as const
const PROP_FORMS = ['свойство', 'свойства', 'свойств'] as const

export const BUILTIN_TEMPLATES: BuiltinTemplateMeta[] = [
  {
    key: 'quick-start',
    name: 'Быстрый старт',
    glyph: 'list',
    hint: 'Интерактивный гид с примерами видов, заметок и подпунктов',
    sampleOnly: false,
    viewLabels: ['Шаги', 'Доска', 'Таблица']
  },
  {
    key: 'projects',
    name: 'Проекты',
    glyph: 'work',
    hint: 'Доска по статусам, список, таблица и подпункты',
    sampleOnly: true,
    viewLabels: ['Доска', 'Список', 'Таблица']
  },
  {
    key: 'expenses',
    name: 'Расходы',
    glyph: 'money',
    hint: 'Таблица с итогом в ₽ и группировка по категориям',
    sampleOnly: true,
    viewLabels: ['Таблица', 'По категориям']
  },
  {
    key: 'shop',
    name: 'Покупки',
    glyph: 'basket',
    hint: 'Отделы, счётчик количества и готовность к «Запасам»',
    sampleOnly: true,
    viewLabels: ['Купить']
  },
  {
    key: 'todo',
    name: 'Задачи',
    glyph: 'check',
    hint: 'Список дел и календарь со сроками и повторами',
    sampleOnly: true,
    viewLabels: ['Список', 'Календарь']
  },
  {
    key: 'goal',
    name: 'Цели',
    glyph: 'target',
    hint: 'Крупные цели с управляемыми подпунктами',
    sampleOnly: true,
    viewLabels: ['Список']
  },
  {
    key: 'note',
    name: 'Идеи',
    glyph: 'bulb',
    hint: 'Заметки, ссылки и черновики без чекбоксов',
    sampleOnly: true,
    viewLabels: ['Список']
  },
  {
    key: 'week',
    name: 'На неделе',
    glyph: 'calweek',
    hint: 'Собирает просроченные дела и задачи на 7 дней со всех страниц',
    sampleOnly: true,
    viewLabels: ['Список']
  }
]

/** Visible views shown as tabs on a page (hides the canonical folded Done archive when open views exist). */
function visibleTemplateViews(page: Pick<Page, 'views' | 'hasDone' | 'stocks'>): ViewDef[] {
  const open = page.views.filter(v => !isPlainDoneView(page, v))
  return open.length ? open : page.views
}

/** Compact structural summary shown in the gallery header and custom template cards. */
export function templateSummary(page: Pick<Page, 'views' | 'props' | 'hasDone' | 'hasSubitems' | 'stocks'>): string {
  const views = visibleTemplateViews(page)
  const parts: string[] = []
  if (views.length > 1) parts.push(count(views.length, VIEW_FORMS))
  else if (views[0]) parts.push(LAYOUT_NAMES[views[0].layout] ?? views[0].name)
  if (page.props.length) parts.push(count(page.props.length, PROP_FORMS))
  if (page.hasSubitems) parts.push('Подпункты')
  if (page.stocks?.length) parts.push('Запасы')
  return parts.join(' · ')
}

// ---------- schema deep-cloning with fresh internal IDs ----------

interface RemapTables {
  props: Map<Id, Id>
  options: Map<Id, Map<Id, Id>>
  views: Map<Id, Id>
}

function remapValues(
  values: Rec['values'] | undefined,
  sourceProps: PropDef[],
  tables: RemapTables
): Rec['values'] {
  const out: Rec['values'] = {}
  if (!values) return out
  for (const [oldPropId, raw] of Object.entries(values)) {
    const newPropId = tables.props.get(oldPropId)
    if (!newPropId) continue
    const prop = sourceProps.find(p => p.id === oldPropId)
    if (!prop || prop.type === 'created' || prop.type === 'updated') continue
    if (prop.type === 'select' && typeof raw === 'string') {
      const mappedOpt = tables.options.get(oldPropId)?.get(raw)
      if (mappedOpt) out[newPropId] = mappedOpt
    } else if (raw !== undefined) {
      out[newPropId] = raw
    }
  }
  return out
}

function clonePageSchema(source: Page): {
  props: PropDef[]
  propOrder: (Id | BuiltinProp)[] | undefined
  quantityPropId: Id | null
  departmentPropId: Id | null
  views: ViewDef[]
  stocks: StockConfig[]
  templates: RecTemplate[]
  tables: RemapTables
} {
  const tables: RemapTables = {
    props: new Map(),
    options: new Map(),
    views: new Map()
  }

  // First pass: assign fresh IDs for all properties and options
  const props: PropDef[] = source.props.map((p) => {
    const id = uid('f')
    tables.props.set(p.id, id)
    const optMap = new Map<Id, Id>()
    tables.options.set(p.id, optMap)
    const options = p.options?.map((o) => {
      const oid = uid('o')
      optMap.set(o.id, oid)
      return { ...o, id: oid }
    })
    const stash = p.stash?.map((o) => {
      const oid = optMap.get(o.id) ?? uid('o')
      optMap.set(o.id, oid)
      return { ...o, id: oid }
    })
    return {
      ...p,
      id,
      ...(options ? { options } : {}),
      ...(stash ? { stash } : {})
    }
  })

  // Second pass: remap `normProp` cross-references between stock properties
  for (let i = 0; i < props.length; i++) {
    const norm = source.props[i]?.normProp
    if (norm) props[i] = { ...props[i]!, normProp: tables.props.get(norm) }
  }

  const mapField = (id: Id): Id => tables.props.get(id) ?? id

  const views: ViewDef[] = source.views.map((v) => {
    const id = uid('v')
    tables.views.set(v.id, id)
    const filter = v.filter.map((rule) => {
      const nextField = mapField(rule.field)
      const mappedValue = typeof rule.value === 'string'
        ? tables.options.get(rule.field)?.get(rule.value) ?? rule.value
        : rule.value
      return { ...rule, field: nextField, ...(rule.value !== undefined ? { value: mappedValue } : {}) }
    })
    let selectFilters: Record<Id, Id[]> | undefined
    if (v.selectFilters) {
      const entries = Object.entries(v.selectFilters)
        .map(([propId, ids]) => {
          const nextProp = tables.props.get(propId)
          const optMap = tables.options.get(propId)
          if (!nextProp || !optMap) return null
          const nextIds = ids.map(oid => optMap.get(oid)).filter((x): x is Id => !!x)
          return nextIds.length ? [nextProp, nextIds] as const : null
        })
        .filter((x): x is readonly [Id, Id[]] => !!x)
      if (entries.length) selectFilters = Object.fromEntries(entries)
    }
    return {
      ...v,
      id,
      filter,
      groupBy: v.groupBy && v.groupBy !== 'due' ? mapField(v.groupBy) : v.groupBy,
      ...(v.sortProp ? { sortProp: mapField(v.sortProp) } : {}),
      ...(v.summary ? { summary: { ...v.summary, propId: mapField(v.summary.propId) } } : {}),
      shown: v.shown.map(k => (k === 'due' || k === 'note') ? k : mapField(k)),
      ...(selectFilters ? { selectFilters } : { selectFilters: undefined }),
      ...(v.emptyCounters?.length ? { emptyCounters: v.emptyCounters.map(mapField) } : { emptyCounters: undefined }),
      ...(v.hiddenCols ? { hiddenCols: v.hiddenCols.map(mapField) } : {}),
      ...(v.folded ? { folded: [...v.folded] } : {}),
      ...(v.dues ? { dues: [...v.dues] } : {}),
      ...(v.pages ? { pages: [...v.pages] } : {}),
      ...(v.stock
        ? {
            stock: {
              ...v.stock,
              amountProp: mapField(v.stock.amountProp),
              normProp: mapField(v.stock.normProp)
            }
          }
        : {})
    }
  })

  const stocks: StockConfig[] = (source.stocks ?? [])
    .map((s): StockConfig | null => {
      const amountProp = tables.props.get(s.amountProp)
      const normProp = tables.props.get(s.normProp)
      if (!amountProp || !normProp) return null
      return {
        amountProp,
        normProp,
        ...(s.buyViewId && tables.views.has(s.buyViewId) ? { buyViewId: tables.views.get(s.buyViewId) } : {}),
        ...(s.stockViewId && tables.views.has(s.stockViewId) ? { stockViewId: tables.views.get(s.stockViewId) } : {})
      }
    })
    .filter((s): s is StockConfig => !!s)

  const propOrder = source.propOrder?.map(k => (k === 'due' || k === 'note') ? k : mapField(k))
  const quantityPropId = source.quantityPropId ? tables.props.get(source.quantityPropId) ?? null : null
  const departmentPropId = source.departmentPropId ? tables.props.get(source.departmentPropId) ?? null : null

  const templates: RecTemplate[] = (source.templates ?? []).map(t => ({
    id: uid('t'),
    name: t.name,
    body: copyDoc(t.body),
    subs: [...t.subs],
    ...(t.values ? { values: remapValues(t.values, source.props, tables) } : {})
  }))

  return { props, propOrder, quantityPropId, departmentPropId, views, stocks, templates, tables }
}

function remapStockMap<T>(
  map: Record<Id, T> | undefined,
  tables: RemapTables
): Record<Id, T> | undefined {
  if (!map) return undefined
  const entries = Object.entries(map)
    .flatMap(([oldPropId, value]) => {
      const next = tables.props.get(oldPropId)
      return next ? [[next, value] as const] : []
    })
  return entries.length ? Object.fromEntries(entries) : undefined
}

/** Captures a live user page as a self-contained reusable page template (`kind: 'template'`). */
export function snapshotPageAsTemplate(
  source: Page,
  openRootRecords: Rec[],
  subitemsOf: (recId: Id) => Rec[],
  opts: { title: string, hint?: string, includeRecords?: boolean, now?: number }
): Page {
  const now = opts.now ?? Date.now()
  const schema = clonePageSchema(source)
  const title = opts.title.trim() || source.title.trim() || 'Без названия'
  const templateHint = opts.hint?.trim() || undefined

  let starterRecords: PageTemplateRec[] | undefined
  if (opts.includeRecords) {
    const roots = [...openRootRecords]
      .filter(r => !r.deletedAt && !r.parentId && !r.done)
      .sort((a, b) => a.order - b.order)
    if (roots.length) {
      starterRecords = roots.map((r) => {
        const subs = subitemsOf(r.id)
          .filter(s => !s.deletedAt)
          .sort((a, b) => a.order - b.order)
          .map(s => s.text)
        const body = copyDoc(r.body)
        const values = remapValues(r.values, source.props, schema.tables)
        const stockUnits = remapStockMap(r.stockUnits, schema.tables)
        const stockBuy = remapStockMap(r.stockBuy, schema.tables)
        return {
          text: r.text,
          ...(r.note ? { note: r.note } : {}),
          ...(body ? { body } : {}),
          ...(Object.keys(values).length ? { values } : {}),
          ...(stockUnits ? { stockUnits } : {}),
          ...(stockBuy ? { stockBuy } : {}),
          ...(subs.length ? { subs } : {})
        }
      })
    }
  }

  return newPage({
    kind: 'template',
    title,
    glyph: source.glyph,
    color: pageColor(source),
    sectionId: null,
    order: 0,
    favorite: null,
    hasDone: source.hasDone,
    ...(source.hasSubitems ? { hasSubitems: true } : {}),
    ...(source.subitemsDisplay ? { subitemsDisplay: source.subitemsDisplay } : {}),
    ...(source.dueDisplay ? { dueDisplay: source.dueDisplay } : {}),
    description: source.description,
    body: copyDoc(source.body),
    mentions: [],
    props: schema.props,
    quantityPropId: schema.quantityPropId,
    departmentPropId: schema.departmentPropId,
    ...(schema.propOrder ? { propOrder: schema.propOrder } : {}),
    views: schema.views,
    stocks: schema.stocks,
    noun: [...source.noun] as Page['noun'],
    ...(source.titles ? { titles: true } : {}),
    ...(source.template ? { template: source.template } : {}),
    ...(schema.templates.length ? { templates: schema.templates } : {}),
    ...(starterRecords ? { starterRecords } : {}),
    ...(templateHint ? { templateHint } : {}),
    createdAt: now,
    openedAt: 0,
    seenAt: now
  }, now)
}

/** Instantiates a saved page template into fresh page fields + independent records (backdated past the fresh tint window). */
export function instantiatePageTemplate(
  tpl: Page,
  targetPageId: Id,
  opts: { title?: string, now?: number } = {}
): { patch: Partial<Page>, records: Rec[] } {
  const now = opts.now ?? Date.now()
  const schema = clonePageSchema(tpl)
  const records: Rec[] = []
  let hasSubitems = Boolean(tpl.hasSubitems)

  // Backdate starter rows past the 5 s fresh window so newly created pages never flash as "just added"
  const baseAdded = now - 10_000
  const starters = tpl.starterRecords ?? []
  starters.forEach((item, index) => {
    const values = remapValues(item.values, tpl.props, schema.tables)
    const stockUnits = remapStockMap(item.stockUnits, schema.tables)
    const stockBuy = remapStockMap(item.stockBuy, schema.tables)
    const body = copyDoc(item.body)
    const root = newRecord({
      pageId: targetPageId,
      text: item.text,
      order: index,
      addedAt: baseAdded - index,
      note: item.note ?? '',
      body,
      mentions: body ? mentionIds(body) : [],
      values,
      ...(stockUnits ? { stockUnits } : {}),
      ...(stockBuy ? { stockBuy } : {})
    }, now)
    records.push(root)
    if (item.subs?.length) {
      hasSubitems = true
      item.subs.forEach((subText, subIndex) => {
        records.push(newRecord({
          pageId: targetPageId,
          parentId: root.id,
          text: subText,
          order: subIndex,
          addedAt: baseAdded - starters.length - index * 10 - subIndex
        }, now))
      })
    }
  })

  const pageBody = copyDoc(tpl.body)
  const patch: Partial<Page> = {
    title: opts.title?.trim() ? opts.title.trim() : tpl.title,
    glyph: tpl.glyph,
    autoGlyph: false,
    color: pageColor(tpl),
    hasDone: tpl.hasDone,
    hasSubitems: hasSubitems ? true : undefined,
    subitemsDisplay: tpl.subitemsDisplay,
    dueDisplay: tpl.dueDisplay,
    description: tpl.description,
    body: pageBody,
    mentions: pageBody ? mentionIds(pageBody) : [],
    props: schema.props,
    quantityPropId: schema.quantityPropId,
    departmentPropId: schema.departmentPropId,
    propOrder: schema.propOrder,
    views: schema.views,
    stocks: schema.stocks,
    noun: [...tpl.noun] as Page['noun'],
    titles: tpl.titles ? true : undefined,
    departmentMemory: undefined,
    template: tpl.template,
    templates: schema.templates.length ? schema.templates : undefined,
    seenAt: now
  }

  return { patch, records }
}

// ---------- live preview builders (ephemeral in-memory only, never persisted) ----------

function groupSubitems(records: Rec[]): { roots: Rec[], subitems: Record<Id, Rec[]> } {
  const roots: Rec[] = []
  const subitems: Record<Id, Rec[]> = {}
  for (const r of records) {
    if (!r.parentId) {
      roots.push(r)
    } else {
      const list = subitems[r.parentId] ?? []
      list.push(r)
      subitems[r.parentId] = list
    }
  }
  return { roots, subitems }
}

/** Builds an in-memory interactive preview dataset for any of the 8 built-in gallery templates. */
export function buildBuiltinPreview(key: BuiltinTemplateKey, now = Date.now(), desk = false): TemplatePreviewData {
  const meta = BUILTIN_TEMPLATES.find(t => t.key === key)!
  const pageId = `preview-${key}`
  const today = dayKey(now)
  const tomorrow = addDays(today, 1)
  const inTwo = addDays(today, 2)
  const inFour = addDays(today, 4)

  if (key === 'quick-start') {
    const built = buildQuickStart(pageId, { now, desk, seed: true })
    const page = newPage({ id: pageId, ...built.patch }, now)
    const { roots, subitems } = groupSubitems(built.records)
    return {
      key: `builtin:${key}`,
      title: meta.name,
      glyph: page.glyph,
      color: pageColor(page),
      hint: meta.hint,
      summary: templateSummary(page),
      page,
      visibleViews: visibleTemplateViews(page),
      records: roots,
      subitems,
      sampleOnly: false,
      createdCount: roots.length
    }
  }

  const base = newPage({ id: pageId, title: '' }, now)
  const patch = applyTemplate(base, key)
  const page: Page = { ...base, ...patch }
  const recs: Rec[] = []
  const subitems: Record<Id, Rec[]> = {}

  const addSample = (order: number, text: string, extra: Partial<Rec> = {}, subs: string[] = []) => {
    const rec = newRecord({ pageId, text, order, addedAt: now - (order + 1) * 3600_000, ...extra }, now)
    recs.push(rec)
    if (subs.length) {
      subitems[rec.id] = subs.map((s, idx) => newRecord({
        pageId,
        parentId: rec.id,
        text: s,
        order: idx,
        done: idx === 0,
        addedAt: now - (order + 2) * 3600_000
      }, now))
    }
  }

  if (key === 'projects') {
    const status = page.props[0]!
    const prio = page.props[1]!
    const [plan, active, review] = status.options!
    const [high, mid, low] = prio.options!
    addSample(0, 'Обновить мобильную навигацию', {
      values: { [status.id]: active!.id, [prio.id]: high!.id },
      due: { date: tomorrow }
    }, ['Проверить отступы шапки', 'Прогнать тест на 360 px'])
    addSample(1, 'Собрать галерею шаблонов', {
      values: { [status.id]: review!.id, [prio.id]: high!.id },
      due: { date: today }
    })
    addSample(2, 'Настроить S3-синк на втором телефоне', {
      values: { [status.id]: plan!.id, [prio.id]: mid!.id },
      due: { date: inFour }
    })
    addSample(3, 'Почистить архив заметок', {
      values: { [status.id]: plan!.id, [prio.id]: low!.id }
    })
  } else if (key === 'expenses') {
    const amount = page.props[0]!
    const cat = page.props[1]!
    const paid = page.props[2]!
    const [food, home, transport, subs] = cat.options!
    addSample(0, 'Продукты на неделю', { values: { [amount.id]: 4200, [cat.id]: food!.id, [paid.id]: true } })
    addSample(1, 'Коммунальные услуги', { values: { [amount.id]: 6850, [cat.id]: home!.id, [paid.id]: true } })
    addSample(2, 'Проездной на месяц', { values: { [amount.id]: 2800, [cat.id]: transport!.id, [paid.id]: false } })
    addSample(3, 'Облачное хранилище S3', { values: { [amount.id]: 490, [cat.id]: subs!.id, [paid.id]: true } })
  } else if (key === 'shop') {
    const dept = page.props.find(p => p.id === page.departmentPropId)!
    const qty = page.props.find(p => p.id === page.quantityPropId)!
    const [bread, dairy, produce] = dept.options!
    addSample(0, 'Молоко 3,2%', { values: { [dept.id]: dairy!.id, [qty.id]: '2 л' } })
    addSample(1, 'Хлеб на закваске', { values: { [dept.id]: bread!.id, [qty.id]: '1 шт' } })
    addSample(2, 'Яблоки зелёные', { values: { [dept.id]: produce!.id, [qty.id]: '1 кг' } })
    addSample(3, 'Творог 5%', { values: { [dept.id]: dairy!.id, [qty.id]: '2 пачки' } })
  } else if (key === 'todo') {
    addSample(0, 'Позвонить стоматологу', { due: { date: today, time: '14:00' } })
    addSample(1, 'Отправить отчёт по проекту', { due: { date: tomorrow, time: '11:00' } })
    addSample(2, 'Оплатить интернет', { due: { date: inTwo, repeat: { every: 1, unit: 'month' } } })
    addSample(3, 'Купить подарок на день рождения', { due: { date: inFour } })
  } else if (key === 'goal') {
    addSample(0, 'Пробежать 10 км весной', { due: { date: inFour } }, ['3 тренировки в неделю', 'Подобрать кроссовки', 'Зарегистрироваться на забег'])
    addSample(1, 'Прочитать 12 книг за год', {}, ['Составить список чтения', 'Читать по 20 минут вечером'])
    addSample(2, 'Навести порядок в финансах')
  } else if (key === 'note') {
    addSample(0, 'Идея для маршрута на майские', { note: 'Горы, термальные источники и короткие переезды' })
    addSample(1, 'Подборка статей про локальные базы данных')
    addSample(2, 'Список подарков друзьям на год вперёд')
  } else if (key === 'week') {
    addSample(0, 'Сдать анализы до обеда', { due: { date: today, time: '10:30' } })
    addSample(1, 'Подготовить презентацию', { due: { date: tomorrow } })
    addSample(2, 'Забрать посылку из пункта выдачи', { due: { date: inTwo } })
    addSample(3, 'Продлить страховку', { due: { date: inFour } })
  }

  return {
    key: `builtin:${key}`,
    title: meta.name,
    glyph: page.glyph,
    color: pageColor(page),
    hint: meta.hint,
    summary: templateSummary(page),
    page,
    visibleViews: visibleTemplateViews(page),
    records: recs,
    subitems,
    sampleOnly: meta.sampleOnly,
    createdCount: 0
  }
}

/** Builds an in-memory interactive preview dataset from a user's saved page template (`kind === 'template'`). */
export function buildUserTemplatePreview(tpl: Page, now = Date.now()): TemplatePreviewData {
  const { patch, records } = instantiatePageTemplate(tpl, `preview-${tpl.id}`, { title: tpl.title, now })
  const page = newPage({ id: `preview-${tpl.id}`, ...patch }, now)
  const { roots, subitems } = groupSubitems(records)
  const summary = templateSummary(page)
  return {
    key: `user:${tpl.id}`,
    title: tpl.title || 'Без названия',
    glyph: tpl.glyph,
    color: pageColor(tpl),
    hint: tpl.templateHint || summary,
    summary,
    page,
    visibleViews: visibleTemplateViews(page),
    records: roots,
    subitems,
    sampleOnly: false,
    createdCount: roots.length
  }
}
