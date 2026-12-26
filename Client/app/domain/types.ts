// The data model. Everything lives on pages: Журнал and Поиск only point at pages and records.

export type Id = string

export const PAGE_COLORS = ['green', 'blue', 'brown', 'yellow', 'pink', 'purple', 'gray', 'teal'] as const
export type PageColor = typeof PAGE_COLORS[number]

/** Names read by screen readers in the colour pickers */
export const COLOR_NAMES: Record<PageColor, string> = {
  green: 'Зелёный', blue: 'Синий', brown: 'Коричневый', yellow: 'Жёлтый', pink: 'Розовый', purple: 'Фиолетовый', gray: 'Серый', teal: 'Бирюзовый'
}

/** Optional recurrence rule on a record's Срок: ticking advances the date instead of archiving */
export interface RepeatRule {
  every: number
  unit: 'day' | 'week' | 'month' | 'year'
  /** For daily repeats: advance Monday–Friday only */
  weekdays?: boolean
}

/** A date with an optional time and repeat rule, all local. Stored as text so it never shifts with time zones. */
export interface Due {
  date: string // YYYY-MM-DD
  time?: string // HH:MM
  repeat?: RepeatRule
}

/** The keys are also the property types accepted when opening saved data. */
export const TYPE_NAMES = {
  text: 'текст',
  number: 'число',
  select: 'выбор',
  date: 'дата',
  checkbox: 'флажок',
  url: 'ссылка',
  created: 'создано',
  updated: 'изменено'
}
export type PropType = keyof typeof TYPE_NAMES

/** Visibility of a property on a record card (Notion-style) */
export type PropDisplay = 'always' | 'nonEmpty' | 'never'

export interface PropOption {
  id: Id
  name: string
  /** Its pill wherever the value shows; older data has none and reads one by position */
  color?: PageColor
}

export interface PropDef {
  id: Id
  name: string
  type: PropType
  options?: PropOption[]
  /** A «Выбор» changed to another type keeps its options here, so going back keeps their ids and colours */
  stash?: PropOption[]
  /** For a number: the property providing its stock target */
  normProp?: Id
  /** Unit shown after a number («шт», «л») */
  unit?: string
  /** Show step controls for a number or the text quantity. Omitted keeps the existing counter. */
  counter?: boolean
  /** How this property shows on a record card; defaults to 'always' for system/checkbox and 'nonEmpty' for others */
  display?: PropDisplay
}

/** The built-in properties every page has: Срок (`rec.due`) and Заметка (the body, `rec.body`) */
export type BuiltinProp = 'due' | 'note'

/** What «Как показывать» offers: exactly these four */
export type Layout = 'list' | 'board' | 'table' | 'calendar'

/** System fields a view can filter, group or show besides the page's own properties */
export type SystemField = 'done' | 'due'

export interface FilterRule {
  field: SystemField | Id
  op: 'is' | 'isNot' | 'contains' | 'gt' | 'lt' | 'empty' | 'notEmpty'
  value?: boolean | string | number
}

export type GroupBy = Id | 'due' | null

/** «Откуда записи» of a view (v24): this page's own records, every page's, or the chosen pages' */
export type ViewSource = 'self' | 'all' | 'pick'

/** A «Срок» chip of a view's «Фильтр» (v24): Просрочено, Сегодня, На неделе (today and the six days after), Без срока */
export type DueChip = 'late' | 'today' | 'week' | 'none'
export type DoneChoice = 'open' | 'done' | 'all'

export interface ViewDef {
  id: Id
  name: string
  layout: Layout
  filter: FilterRule[]
  /** Local completion filter to restore when the page shows checkboxes again. */
  pausedDone?: DoneChoice
  groupBy: GroupBy
  sort: 'manual' | 'due' | 'name' | 'created' | 'updated'
  /** Optional sort by any custom property id (takes precedence over `sort`) */
  sortProp?: Id
  /** Optional sort direction ('asc' | 'desc') */
  sortDir?: 'asc' | 'desc'
  /** Optional bottom metric summary strip (opt-in, default off) */
  summary?: { propId: Id, op: 'sum' | 'avg' } | null
  /** «Справа в строке»: what a row shows on its right */
  shown: (Id | 'due' | 'note')[]
  /** List counters that show a plus when empty. Only applies to visible fields. */
  emptyCounters?: Id[]
  /** Group captions folded in this view (group keys), kept per page and view */
  folded?: string[]
  /** The name was typed: it no longer follows the type («Список», «Доска 2») */
  named?: boolean
  /** «Откуда записи» (v24); absent: this page's own records */
  from?: ViewSource
  /** «Выбранные»: the pages the view collects from */
  pages?: Id[]
  /** «Срок» chips picked in «Фильтр» (v24): a record passes when it matches any; empty or absent is «Любой» */
  dues?: DueChip[]
  /** Legacy FORMAT = 1 filter flag retained for read compatibility; ignored by active filtering. */
  asking?: boolean
  /** Choice option IDs per property: OR within a property, AND between properties and legacy filters. */
  selectFilters?: Record<Id, Id[]>
  /** «Заметка» switched off in «Справа в строке» (v24): rows draw no note glyph; absent is on */
  noteOff?: boolean
  /** Offer explicit reuse of completed records in this list's inputs and archive. */
  repeatDone?: boolean
  /** Columns explicitly hidden by the user in «Таблица» layout */
  hiddenCols?: Id[]
  /** Stock semantics are independent of the view's name and ordinary user filters. */
  stock?: { mode: 'buy' | 'stock', amountProp: Id, normProp: Id, section?: boolean }
}

export interface StockConfig {
  amountProp: Id
  normProp: Id
  buyViewId?: Id
  stockViewId?: Id
}

/** A mark in a body: bold, italic (drawn oblique) or a link */
export interface BodyMark {
  type: string
  attrs?: { href?: string, [k: string]: unknown }
}

/**
 * A node of a body (v23+): the editor's JSON. Holds doc, paragraph, heading (level 2), bulletList, orderedList,
 * listItem, blockquote, callout, codeBlock, details (detailsSummary + detailsContent), horizontalRule, text and
 * mention (`attrs.id`, `attrs.label` the name it had)
 */
export interface BodyNode {
  type: string
  attrs?: Record<string, unknown>
  content?: BodyNode[]
  text?: string
  marks?: BodyMark[]
}

export interface BodyDoc extends BodyNode {
  type: 'doc'
}

export type PageKind = 'page' | 'inbox' | 'today' | 'template'

/** System singleton pages (Входящие and Сегодня); distinct from user pages and saved page templates. */
export const isSystemPageKind = (kind: PageKind): kind is 'inbox' | 'today' => kind === 'inbox' || kind === 'today'

/** The starters and built-in gallery page templates; 'week' makes a page whose first view collects «На неделе» */
export type TemplateKey = 'shop' | 'todo' | 'goal' | 'note' | 'week' | 'projects' | 'expenses'

/** Self-contained record snapshot stored on a page template (never lives in `data.records`). */
export interface PageTemplateRec {
  text: string
  note?: string
  body?: BodyDoc | null
  values?: Rec['values']
  stockUnits?: Record<Id, string>
  stockBuy?: Record<Id, boolean>
  subs?: string[]
}

/**
 * A record template of a page (v24, И9): what «Сделать шаблоном» saved of a record, its body and its subitems'
 * texts. It belongs to its page and is never a record: no row, count, Сегодня, Поиск or «@» sees it
 */
export interface RecTemplate {
  id: Id
  name: string
  body: BodyDoc | null
  /** The subitems, in order; a record made by the template gets them unticked */
  subs: string[]
  /** Optional non-system property values copied into records created from this template */
  values?: Rec['values']
}

export interface Page {
  id: Id
  kind: PageKind
  title: string
  glyph: Glyph | null
  /** The initial title of a newly created blank page is still being chosen. */
  autoGlyph?: boolean
  /** Chosen in «Значок и цвет»; null is «Без цвета» (read through `pageColor`: older data has a grey that means none) */
  color: PageColor | null
  sectionId: Id | null
  order: number
  /** Manual order on Главная, valid only in the section where it was set. */
  homeOrder?: { sectionId: Id | null, position: number, importGroup?: string }
  /** Pages with the checkbox (a «Сделано» view) show checkboxes, the rest show a dot */
  hasDone: boolean
  /** Opt-in Notion-style subitems capability on a page; off by default on plain lists */
  hasSubitems?: boolean
  /** Card visibility mode for the Подпункты property row when subitems are enabled (default 'nonEmpty') */
  subitemsDisplay?: PropDisplay
  /** Card visibility of Срок, independent of the current view's fields. */
  dueDisplay?: PropDisplay
  /** «Что сюда класть»: the words that tell Авто what goes here (v23: never called «описание» on screen) */
  description: string
  /** «Заметка к странице» (v23): the page's body, drawn between the title block and the view tabs; null or absent: none */
  body?: BodyDoc | null
  /** Records and pages the body mentions, read out of it on every change (they show in «Связано» of each) */
  mentions?: Id[]
  props: PropDef[]
  /** Stable shopping roles. Null means unassigned, missing keys belong to older copies. */
  quantityPropId?: Id | null
  departmentPropId?: Id | null
  /** Hand-corrected shopping departments, by property ID and item key. */
  departmentMemory?: Record<Id, Record<string, Id>>
  /** The order of «Свойства»: property ids with 'due' and 'note' among them. Without it the page's own come first */
  propOrder?: (Id | BuiltinProp)[]
  views: ViewDef[]
  /** Explicitly enabled stock pairs; absent on older pages. */
  stocks?: StockConfig[]
  /** Position in Избранное, or null */
  favorite: number | null
  /** How the summary counts: [one, few, many], e.g. ['дело', 'дела', 'дел'] or ['купить', 'купить', 'купить'] */
  noun: [string, string, string]
  /** Records are titles (books, films): the summary keeps their capital letter */
  titles?: boolean
  template?: TemplateKey
  /** Record templates made here (v24); absent on older pages: none */
  templates?: RecTemplate[]
  /** Optional starter records snapshotted on a saved page template (`kind === 'template'`). */
  starterRecords?: PageTemplateRec[]
  /** Optional short gallery description on a saved page template (`kind === 'template'`). */
  templateHint?: string
  createdAt: number
  /** Last time the page was opened (search groups) */
  openedAt: number
  /** «новых» counts records added after this */
  seenAt: number
  deletedAt: number | null
  /** The last change made by the person, on the clock sync compares (`stores/data.ts` `stamp`); absent: before sync */
  updatedAt?: number
}

export type Tag = 'clarify' | 'offline'

export interface Rec {
  id: Id
  pageId: Id
  /** A subitem (Подпункт) belongs to a record */
  parentId: Id | null
  text: string
  done: boolean
  doneAt?: number
  /** Last tick or untick */
  tickedAt?: number
  /** The plain «Заметка» from before v23: read as a one-paragraph body until the body is first written, then '' */
  note: string
  /** The body (v23): the editor's JSON; null or absent: empty (or the old `note`) */
  body?: BodyDoc | null
  /** Records and pages the body mentions, read out of it on every change: «Связано» on both sides, apart from `links` */
  mentions?: Id[]
  values: Record<Id, string | number | boolean | null>
  /** Source property identity for values copied by a move. Unlinked values belong to independent fields. */
  valueOrigins?: Record<Id, Id>
  /** Per-record unit overrides and explicit requests to buy, keyed by amount property ID. */
  stockUnits?: Record<Id, string>
  stockBuy?: Record<Id, boolean>
  due: Due | null
  /** A record with its own icon shows its tile instead of the checkbox or dot */
  glyph?: Glyph | null
  /** Not read since v23: a record's own tile is neutral (older demo data has one) */
  color?: PageColor | null
  tags: Tag[]
  /** Pages Авто would offer for a record tagged «уточнить» */
  guesses?: Id[]
  /** «Связано»: records and pages this one is linked to by hand. A link reads both ways: the other side lists it too */
  links?: Id[]
  via: 'chat' | 'manual'
  /** Made by the first run («Быстрый старт»), not by the person: the field's example stays until a record of their own */
  seed?: boolean
  addedAt: number
  order: number
  favorite: number | null
  openedAt?: number
  /** Favorite and other personal fields can change independently of the shared content. */
  personalUpdatedAt?: number
  /** Shared content timestamp when a later personal edit advanced updatedAt. */
  contentUpdatedAt?: number
  deletedAt: number | null
  /** See `Page.updatedAt` */
  updatedAt?: number
}

export const recordContentAt = (rec: Rec) => rec.contentUpdatedAt ?? rec.updatedAt ?? rec.addedAt ?? 0

export interface Section {
  id: Id
  name: string
  order: number
  collapsed: boolean
  /** See `Page.updatedAt` */
  updatedAt?: number
}

export type EntryKind = 'pending' | 'routed' | 'ask' | 'found' | 'undone' | 'offline'

/** One line of the Журнал journal: what was written and where it went */
export interface Entry {
  id: Id
  at: number
  text: string
  kind: EntryKind
  pageId?: Id
  recordIds?: Id[]
  /** Records were moved with «Не туда» */
  moved?: boolean
  /** Found records for a question */
  hits?: Id[]
  /** A guessed name for «Новая страница «…»» */
  newName?: string | null
  /** Авто made the page for this line from a template: «Отменить» and «Не туда» take the page back while it is empty */
  made?: boolean
  /** Filed when the network came back: the receipt says «разобрано, когда появилась сеть» */
  resumed?: boolean
  /** Its parts went to different pages (v22, U3): one receipt, a «→» on every row, no «Не туда» in the header */
  split?: boolean
  /**
   * Why Авто filed it the plain way: `slow` the model did not answer in 10 s (the record waits in Входящие),
   * `key` the key was refused (filed by the simple rules)
   */
  note?: 'slow' | 'key'
  /** A question written down: up to three records like it, «Похожее в записях» under the receipt */
  similar?: Id[]
  /** Records of this send merged into an open one like them (v22, G3): the new record's id → the record it went into */
  merged?: Record<Id, Id>
  /** The page was chosen by hand (Уточнение, «Не туда», «Ещё…»): the receipt offers «Запомнить» (v22, U5) */
  learn?: boolean
  /** «Запомнить» was tapped: the line is an example in the page's «Что сюда класть» */
  learned?: boolean
  /**
   * The names picked after «@» in the composer (v24, item 13): each record of the line links to those its own text holds
   * with their marker («Позвонить @Стоматолог»), and «Отменить» gives them back as chips
   */
  links?: Id[]
  /** See `Page.updatedAt` */
  updatedAt?: number
}

export type ModelChoice = 'fast' | 'exact'
export type HomeRows = 'summary' | 'compact'
/** Where Авто's model runs: «Другой» is any OpenAI-compatible API at its own address */
export type Provider = 'openai' | 'anthropic' | 'openrouter' | 'custom'

export interface Settings {
  provider: Provider
  apiKey: string
  /** «Другой»: the API address, like https://example.com/v1 */
  baseUrl: string
  /** A model id typed in by hand; empty: Быстрая or Точная of the service */
  modelId: string
  keyState: 'unknown' | 'ok' | 'bad'
  model: ModelChoice
  /** Legacy FORMAT = 1 compatibility field (no active UI toggle) */
  rulesFirst: boolean
  aiRoute: boolean
  aiSplit: boolean
  aiDepartment: boolean
  aiIcon: boolean
  homeRows: HomeRows
  /** Legacy FORMAT = 1 compatibility field for retired one-time tips (no active UI consumer) */
  dismissed: string[]
  /** Folded system sections on Главная: 'favorites', 'recent' (user sections keep their own flag) */
  folded: string[]
  /** Keeping data: when a copy was last saved and when «Не сейчас» hid the reminder (0: never) */
  copiedAt: number
  copyHiddenAt: number
  /** Records count towards the first reminder from here (the first run); 0 for a database older than the reminder */
  startedAt: number
  /** `navigator.storage.persist()` is asked once by itself, at the first record; then only by «Включить» */
  persistAsked: boolean
}

/** The connection to a model stays in this browser: never in an export, kept through an import */
export type ConnectionField = 'provider' | 'apiKey' | 'baseUrl' | 'modelId' | 'keyState'

/** How this browser keeps the data: about this browser, not the data, so never in an export either */
export type KeepingField = 'copiedAt' | 'copyHiddenAt' | 'startedAt' | 'persistAsked'

/**
 * Page glyphs in Lucide's stroke. The first 36 are what «Значок и цвет» offers (v23, M10; v24 adds the week); the last
 * ones are kept so older pages still draw (Входящие's tray, and icons the picker offered before v23)
 */
export const GLYPHS = {
  basket: 'i-lucide-shopping-basket',
  check: 'i-lucide-square-check',
  home: 'i-lucide-house',
  bulb: 'i-lucide-lightbulb',
  flag: 'i-lucide-flag',
  target: 'i-lucide-target',
  book: 'i-lucide-book',
  gift: 'i-lucide-gift',
  cal: 'i-lucide-calendar',
  // The calendar family's second glyph (v24 fixes, 13): Lucide's calendar with one row of three dots (app/assets/icons)
  calweek: 'cer:calendar-week',
  doc: 'i-lucide-file-text',
  bag: 'i-lucide-shopping-bag',
  car: 'i-lucide-car',
  plane: 'i-lucide-plane',
  phone: 'i-lucide-smartphone',
  pill: 'i-lucide-pill',
  paw: 'i-lucide-paw-print',
  plant: 'i-lucide-sprout',
  tree: 'i-lucide-tree-deciduous',
  roller: 'i-lucide-paint-roller',
  tool: 'i-lucide-wrench',
  key: 'i-lucide-key-round',
  cup: 'i-lucide-coffee',
  money: 'i-lucide-banknote',
  // Lucide has no pram: the mockup's own, drawn in the same stroke (app/assets/icons)
  stroller: 'cer:stroller',
  music: 'i-lucide-music',
  camera: 'i-lucide-camera',
  heart: 'i-lucide-heart',
  gym: 'i-lucide-dumbbell',
  work: 'i-lucide-briefcase',
  pin: 'i-lucide-map-pin',
  film: 'i-lucide-film',
  sun: 'i-lucide-sun',
  study: 'i-lucide-graduation-cap',
  globe: 'i-lucide-globe',
  food: 'i-lucide-utensils',
  moon: 'i-lucide-moon',
  hills: 'i-lucide-mountain',
  inbox: 'i-lucide-inbox',
  star: 'i-lucide-star',
  run: 'i-lucide-footprints',
  wallet: 'i-lucide-wallet',
  leaf: 'i-lucide-leaf',
  cook: 'i-lucide-cooking-pot',
  people: 'i-lucide-users',
  pen: 'i-lucide-pen-line',
  // «Начать с» → «Список» (main flow, item 16): a plain list; not among the picker's words
  list: 'i-lucide-list'
} as const

export type Glyph = keyof typeof GLYPHS

/**
 * «Значок и цвет»: the icons offered, six to a row, each with the Russian words that find it; the first word is its
 * name for screen readers (v23, A9, M10)
 */
export const GLYPH_WORDS: [Glyph, string][] = [
  ['basket', 'Корзинка покупки магазин еда продукты'],
  ['check', 'Дела задачи галочка список'],
  ['home', 'Дом квартира ремонт дача'],
  ['bulb', 'Идея лампочка мысль'],
  ['flag', 'Флаг цель забег финиш'],
  ['target', 'Мишень цель план'],
  ['book', 'Книга чтение учёба'],
  ['gift', 'Подарок праздник день рождения'],
  ['cal', 'Календарь дата встреча'],
  ['calweek', 'Неделя календарь план расписание'],
  ['doc', 'Документ заметка текст файл'],
  ['bag', 'Сумка магазин покупки одежда'],
  ['car', 'Машина авто дорога ремонт'],
  ['plane', 'Самолёт поездка отпуск путешествие'],
  ['phone', 'Телефон звонок связь'],
  ['pill', 'Таблетка лекарство здоровье врач аптека'],
  ['paw', 'Лапа питомец кошка собака'],
  ['plant', 'Растение цветы сад дача'],
  ['tree', 'Дерево дача сад'],
  ['roller', 'Валик ремонт покраска'],
  ['tool', 'Инструмент ремонт мастер'],
  ['key', 'Ключ квартира замок'],
  ['cup', 'Чашка кофе чай кафе'],
  ['money', 'Деньги бюджет финансы счета'],
  ['stroller', 'Коляска ребёнок дети малыш'],
  ['music', 'Музыка песни концерт'],
  ['camera', 'Камера фото снимки'],
  ['heart', 'Сердце любовь семья'],
  ['gym', 'Гантели спорт тренировки зал'],
  ['work', 'Портфель работа офис проект'],
  ['pin', 'Место адрес карта'],
  ['film', 'Плёнка кино фильмы сериалы'],
  ['sun', 'Солнце лето отдых погода'],
  ['study', 'Учёба школа курсы'],
  ['globe', 'Глобус мир языки'],
  ['food', 'Еда рецепты кухня ужин'],
  ['moon', 'Луна сон ночь'],
  ['hills', 'Горы поход природа']
]
