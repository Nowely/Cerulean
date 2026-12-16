// Авто: where a line goes and what records it becomes. The stores run it; this file only decides.
import type { Due, Id, Page, Rec } from './types'
import type { ModelItem, ModelResult } from './model'
import { classify, guessOption, pageTopic, textTopics, type Learned, type RuleResult } from './rules'
import { cleanRecordText, dropListVerb, dropPrefix, dueWords, parseDue, parseQty, readDue, splitItems, splitParts, type Span } from './parse'
import { dayKey } from './dates'
import { capitalize, fold } from './text'
import { applyDepartment, departmentProp } from './departmentMemory'
import { isListPage, isSystemPropType, quantityProp, readDate, readNumber, safeHref } from './props'
import { extractCapture, type CaptureResult } from './capture'

/** A part of a send and where the rules put it; no page: the part goes to Входящие */
export interface Part extends RuleResult {
  text: string
}

/**
 * A send whose parts belong to different pages (v22, U3): «сыр, позвонить бабушке» → Покупки and Задачи.
 * Commas, semicolons and new lines make the parts. A part with no clue of its own («вафли» after «молоко»)
 * stays with the list it is in; a part about something no page holds («подарок Лене») goes to Входящие.
 * Null when the send goes to one place as a whole.
 */
function splitRoute(text: string, pages: Page[], learned: Learned, recent: Id[], live = false): Part[] | null {
  const texts = splitParts(text, live)
  if (texts.length < 2) return null
  const parts: Part[] = texts.map(t => ({ text: t, ...classify(t, pages, learned, recent) }))
  const clue = (p: Part) => p.pageId ?? (textTopics(p.text).length ? 'inbox' : null)
  const targets = new Set(parts.map(clue).filter(Boolean))
  if (targets.size < 2) return null
  // Clueless parts join the nearest placed part before them, else after them
  return parts.map((p, i) => {
    if (clue(p)) return p
    const near = [...parts.slice(0, i)].reverse().find(clue) ?? parts.slice(i + 1).find(clue)
    return near?.pageId ? { ...p, pageId: near.pageId } : p
  })
}

export { isListPage }

export interface Draft {
  text: string
  due: Due | null
  values: Rec['values']
}

/** The lines a send becomes on a page: on a list of things «и» splits too */
function linesFor(text: string, page: Page, live = false): string[] {
  // «покупки: хлеб» is a routing prefix on a list page too: the page says it, the record does not
  return isListPage(page) ? splitItems(dropPrefix(text), live) : splitParts(dropPrefix(text), live)
}

/** One line as a record on a page: its date (unless `dates` is off), the quantity and the department */
function draftOf(line: string, page: Page, now: number, dates: boolean, department: boolean, capture?: CaptureResult): Draft | null {
  const qtyProp = capture ? undefined : quantityProp(page)
  const select = departmentProp(page)
  const { due, rest } = dates ? parseDue(line, now) : { due: null, rest: line }
  const values: Rec['values'] = capture?.values ?? {}
  let body = capture?.rest ?? rest
  if (qtyProp?.type === 'text') {
    const q = parseQty(body)
    if (q.qty) {
      values[qtyProp.id] = q.qty
      body = q.rest
    }
  }
  if (select && department) {
    const option = guessOption(body, select)
    if (option) values[select.id] = option
  }
  const text = capture && /^https?:\/\//i.test(body) ? body : cleanRecordText(body || line)
  return text ? { text, due, values: applyDepartment(page, text, values, department) } : null
}

// ---------- the field: one reading for the preview and the send (main flow, items 5–8, 23) ----------

/**
 * Who chose where a record goes: Авто (the chip is tinted with the place it chose), the person by hand, or the page
 * the field is on (both plain)
 */
export type PlaceBy = 'auto' | 'user' | 'page'

/** A record the field will add: what it says, where it goes and who chose that */
export interface LineDraft extends Draft {
  pageId: Id
  by: PlaceBy
  /** The record's text under its title, one paragraph per line */
  note: string
}

export interface LineContext {
  /** Pages Авто may file to, Входящие among them */
  pages: Page[]
  inboxId: Id
  learned: Learned
  recent: Id[]
  now: number
  /** The place in the chip when the person or the page chose it; none while Авто chooses */
  place?: { pageId: Id, by: 'user' | 'page' } | null
  /** Places picked by hand on rows of the list, by the record's title: a new reading of the same title keeps them */
  rows?: Record<string, Id>
  /** While these words stay the same, keep them as text instead of a date. */
  noDate?: string | null
  /** A model-only date has no known words. Its dismissal belongs to the whole title. */
  noModelDue?: string | null
  /** The person chose to keep these properties in the title, even if a model reads them later. */
  skippedProps?: ReadonlySet<Id>
  /** Written on Сегодня: a record with no date of its own is due today */
  today?: boolean
  /** A record with no date of its own gets this day: a collecting view's first day, a calendar's selected day */
  day?: string | null
  /** The preview while typing: the word being typed is not read as a detail word yet (acceptance 1). Off on send */
  live?: boolean
  /**
   * Model available for this input. Without it, keep schedule words in the title,
   * create one record and use the selected destination.
   */
  sort?: boolean
  /** Independent field capabilities; omitted by older callers to preserve their behaviour. */
  route?: boolean
  split?: boolean
  department?: boolean
}

/** A date read in the field: where its words were typed (to tint them), the words, and the date */
export interface FieldDate {
  spans: Span[]
  words: string
  due: Due
}

export interface LineRead {
  drafts: LineDraft[]
  date: FieldDate | null
  capture?: CaptureResult
}

/** Parse a title's due date once: returns the live date (unless tapped away) and whether the user explicitly dropped it */
function parseFieldDate(title: string, now: number, noDate?: string | null): { date: FieldDate | null, dropped: boolean } {
  const found = readDue(title, now)
  if (!found.due) return { date: null, dropped: false }
  const words = dueWords(title, found.spans)
  if (noDate && noDate === words) return { date: null, dropped: true }
  return { date: { spans: found.spans, words, due: found.due }, dropped: false }
}

/** Задачи, where a dated line goes when no page claims it (main flow, item 7) */
function todoPage(pages: Page[]): Page | undefined {
  return pages.find(p => p.kind === 'page' && p.template === 'todo') ?? pages.find(p => p.kind === 'page' && pageTopic(p) === 'todo')
}

/**
 * What the field makes of its two lines by the rules, without a model: the records with their places. The same
 * function draws the list before the send and files on send, so what is filed is what was on screen
 */
export function readLine(title: string, note: string, ctx: LineContext): LineRead {
  const text = title.trim()
  if (!text) return { drafts: [], date: null }
  // A space after the last word finishes it: the reading below sees the trimmed text, so it is told here
  const live = !!ctx.live && !/\s$/.test(title)
  const schedule = ctx.sort ? parseFieldDate(title, ctx.now, ctx.noDate) : null
  const dates = schedule !== null && !schedule.dropped
  const page = (id: Id | null | undefined) => id ? ctx.pages.find(p => p.id === id) : undefined
  const inbox = page(ctx.inboxId)!
  const out: LineDraft[] = []
  const department = ctx.department ?? !!ctx.sort
  let capture: CaptureResult | undefined
  const put = (line: string, to: Page, by: PlaceBy) => {
    const d = draftOf(line, to, ctx.now, dates, department, capture)
    if (d) out.push({ ...d, pageId: to.id, by, note: '' })
  }

  const chosen = page(ctx.place?.pageId)
  const route = ctx.route ?? !!ctx.sort
  const split = ctx.split ?? !!ctx.sort
  if (!route && !split) {
    // One line, one record, as typed: a list of things still drops «купить», the page says it (no department guessing without AI)
    const to = chosen ?? inbox
    const line = isListPage(to) ? dropListVerb(dropPrefix(text)) : text
    if (!ctx.sort && chosen) capture = extractCapture(line, chosen, { skip: ctx.skippedProps })
    put(line, to, chosen ? ctx.place!.by : 'auto')
  } else if (chosen || !route) {
    const to = chosen ?? inbox
    const lines = split ? linesFor(text, to, live) : [isListPage(to) ? dropListVerb(dropPrefix(text)) : text]
    for (const line of lines) put(line, to, chosen ? ctx.place!.by : 'auto')
  } else {
    const parts = (split && splitRoute(text, ctx.pages, ctx.learned, ctx.recent, live)) || [{ text, ...classify(text, ctx.pages, ctx.learned, ctx.recent) }]
    for (const part of parts) {
      let to = page(part.pageId)
      // Unsure, but dated: a to-do (Задачи); anything else unsure waits in Входящие, and nothing asks
      if (!to && dates && parseDue(part.text, ctx.now).due) to = todoPage(ctx.pages)
      to ??= inbox
      // The last part ends the text: only it can hold the word being typed
      const lines = split ? linesFor(part.text, to, live && part === parts[parts.length - 1]) : [isListPage(to) ? dropListVerb(dropPrefix(part.text)) : part.text]
      for (const line of lines) {
        // A line of a list that clearly belongs elsewhere goes there: «молоко и позвонить маме» is Покупки and Задачи
        const own = lines.length > 1 ? page(classify(line, ctx.pages, ctx.learned, ctx.recent).pageId) : undefined
        put(line, own ?? to, 'auto')
      }
    }
  }
  return { drafts: finish(out, note, ctx), date: schedule?.date ?? null, capture }
}

/** The places picked on rows, Сегодня's date and the note: the same for the rules and a model's reading */
function finish(drafts: LineDraft[], note: string, ctx: LineContext): LineDraft[] {
  const today = dayKey(ctx.now)
  const valid = (id: Id) => ctx.pages.some(p => p.id === id)
  const out = drafts.map((d) => {
    const row = drafts.length > 1 ? ctx.rows?.[d.text] : undefined
    const placed = row && valid(row) && row !== d.pageId ? { ...d, ...retarget(d, row, ctx), pageId: row, by: 'user' as const } : d
    const day = ctx.day ?? (ctx.today ? today : null)
    return day && !placed.due ? { ...placed, due: { date: day } } : placed
  })
  // The note line is one record's: with several, what was typed there goes with the first
  if (out.length && note.trim()) out[0] = { ...out[0]!, note: note.trim() }
  return out
}

/** A record moved to another page by its row's chip keeps what it says; values follow the page's own properties */
function retarget(d: LineDraft, pageId: Id, ctx: LineContext): Pick<Draft, 'values'> {
  const to = ctx.pages.find(p => p.id === pageId)
  if (!to) return { values: {} }
  const again = draftOf(d.text, to, ctx.now, false, ctx.department ?? !!ctx.sort)
  return { values: again?.values ?? {} }
}

/**
 * A model's reading of the field (main flow, item 23): its records, each on its page (unsure: Входящие), with the
 * note it read. One record keeps the title as typed on screen; the composer decides which title is filed
 */
export function readModel(result: ModelResult, title: string, note: string, ctx: LineContext): LineDraft[] {
  if (result.kind !== 'record' || !result.items.length) return []
  const { date, dropped } = parseFieldDate(title, ctx.now, ctx.noDate)
  const page = (id: Id | null) => id ? ctx.pages.find(p => p.id === id) : undefined
  const inbox = page(ctx.inboxId)!
  const chosen = page(ctx.place?.pageId ?? null)
  const skip = ctx.skippedProps
  const first = result.items[0]!
  const one = result.items.length === 1
  // The model may already have removed the dismissed words, including separate day and time spans.
  const keepWords = one && (dropped || (!date && ctx.noModelDue === title))
  if (ctx.split === false || keepWords) {
    const target = ctx.route !== false && !chosen ? page(first.pageId) : undefined
    const capture = skip?.size || keepWords ? extractCapture(title, chosen ?? target, { skip, includeQuantity: false }) : null
    const body = ctx.split !== false && !note.trim() ? first.note : note
    const place = chosen ? ctx.place : target ? { pageId: target.id, by: 'page' as const } : null
    const drafts = readLine(capture?.rest ?? title, body, { ...ctx, place, split: false, route: false }).drafts
    const draft = drafts[0]
    if (!draft) return drafts
    const to = page(draft.pageId)
    const model = to && one ? fromModel(first, to, ctx.department !== false) : null
    const values = { ...(keepWords && capture?.values), ...draft.values, ...model?.values }
    if (skip) for (const id of skip) delete values[id]
    return [{ ...draft, by: target ? 'auto' : draft.by, values: to ? applyDepartment(to, draft.text, values, ctx.department !== false) : values }]
  }
  const drafts = result.items.map((item): LineDraft | null => {
    // A page or a hand pick holds one record; several records each go where the model put them
    const fixed = ctx.route === false ? chosen ?? inbox : one && chosen ? chosen : null
    const to = fixed || page(item.pageId) || inbox
    const by: PlaceBy = fixed && chosen ? ctx.place!.by : 'auto'
    const d = fromModel(item, to, ctx.department !== false)
    if (!d) return null
    const due = dropped ? null : one && date ? { ...d.due, ...date.due } : d.due
    return { ...d, due, pageId: to.id, by, note: item.note?.trim() ?? '' }
  }).filter((d): d is LineDraft => !!d)
  // A dismissed token belongs to one item. Another split item can have a price of its own.
  if (skip?.size && drafts.length) {
    const host = chosen ?? page(drafts[0]!.pageId)
    for (const { propId, value, raw } of extractCapture(title, host, { includeQuantity: false, firstMatch: true }).chips) {
      if (!skip.has(propId)) continue
      const draft = drafts.find(d => d.values[propId] === value)
        ?? drafts.find(d => d.text.includes(raw)) ?? drafts[0]!
      if (one || draft.values[propId] === value) delete draft.values[propId]
      if (!draft.text.includes(raw)) draft.text += ` ${raw}`
    }
  }
  return finish(drafts, note, ctx)
}

/** A record the model asked for, mapped onto the page's properties */
function fromModel(item: ModelItem, page: Page, department = true, now = Date.now()): Draft | null {
  const values: Rec['values'] = {}
  const deptProp = departmentProp(page)
  if (item.values) {
    for (const [propId, raw] of Object.entries(item.values)) {
      const prop = page.props.find(p => p.id === propId)
      if (!prop || isSystemPropType(prop.type)) continue
      if (!department && prop.id === deptProp?.id) continue
      const clean = raw.trim()
      if (!clean) continue
      if (prop.type === 'select') {
        const opt = prop.options?.find(o => o.id === clean || fold(o.name) === fold(clean))
        if (opt) values[prop.id] = opt.id
      } else if (prop.type === 'number') {
        const n = readNumber(clean)
        if (n !== null) values[prop.id] = n
      } else if (prop.type === 'checkbox') {
        if (/^(true|да|yes|1|\+)$/i.test(clean)) values[prop.id] = true
      } else if (prop.type === 'date') {
        const d = readDate(clean, now)
        if (d) values[prop.id] = d
      } else if (prop.type === 'url') {
        if (safeHref(clean)) values[prop.id] = clean
      } else {
        values[prop.id] = clean
      }
    }
  }
  const qtyProp = quantityProp(page)
  if (item.qty && qtyProp?.type === 'text' && !(qtyProp.id in values)) values[qtyProp.id] = item.qty
  if (item.option) {
    for (const prop of page.props.filter(p => p.type === 'select' && (department || p !== deptProp))) {
      if (prop.id in values) continue
      const o = prop.options?.find(x => fold(x.name) === fold(item.option!))
      if (o) values[prop.id] = o.id
    }
  }
  // No department from the model: the rules guess it, so a model never files worse than the rules
  if (department && deptProp && !values[deptProp.id]) {
    const option = guessOption(item.text, deptProp)
    if (option) values[deptProp.id] = option
  }
  const parsedDate = item.date && /^\d{4}-\d{2}-\d{2}$/.test(item.date) ? item.date : null
  const date = parsedDate ?? (item.repeat ? dayKey(now) : null)
  const time = item.time && /^\d{1,2}:\d{2}$/.test(item.time) ? item.time.replace(/^0(\d)/, '$1') : undefined
  const due: Due | null = date
    ? { date, ...(time ? { time } : {}), ...(item.repeat ? { repeat: item.repeat } : {}) }
    : null
  const text = capitalize(item.text)
  return text ? { text, due, values: applyDepartment(page, text, values, department) } : null
}
