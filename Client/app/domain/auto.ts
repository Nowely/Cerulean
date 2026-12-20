// Авто: where a line goes and what records it becomes. The stores run it; this file only decides.
import type { Due, Id, Page, Rec } from './types'
import type { ModelItem, ModelResult } from './model'
import { cleanRecordText } from './parse'
import { dayKey } from './dates'
import { capitalize } from './text'
import { applyDepartment, departmentProp } from './departmentMemory'
import { isSystemPropType, quantityProp, readCheckbox, readDate, readNumber, safeHref } from './props'
import { extractCapture, type CaptureResult } from './capture'

export { isListPage } from './props'

/**
 * Who chose where a record goes: Авто (the chip is tinted with the place it chose), the person by hand, or the page
 * the field is on (both plain)
 */
export type PlaceBy = 'auto' | 'user' | 'page'

/** A record the field will add: what it says, where it goes and who chose that */
export interface LineDraft {
  text: string
  due: Due | null
  values: Rec['values']
  pageId: Id
  by: PlaceBy
  /** The record's text under its title, one paragraph per line */
  note: string
}

export interface LineContext {
  /** Pages Авто may file to, Входящие among them */
  pages: Page[]
  inboxId: Id
  now: number
  /** The place in the chip when the person or the page chose it; none while Авто chooses */
  place?: { pageId: Id, by: 'user' | 'page' } | null
  /** Places picked by hand on rows of the list, by the record's title: a new reading of the same title keeps them */
  rows?: Record<string, Id>
  /** Keep this exact title when the person dismisses a model date or chooses one manually. */
  noModelDue?: string | null
  /** The person chose to keep these properties in the title, even if a model reads them later. */
  skippedProps?: ReadonlySet<Id>
  /** Written on Сегодня: a record with no date of its own is due today */
  today?: boolean
  /** A record with no date of its own gets this day: a collecting view's first day, a calendar's selected day */
  day?: string | null
  route?: boolean
  split?: boolean
  department?: boolean
}

export interface LineRead {
  drafts: LineDraft[]
  capture?: CaptureResult
}

function viewDue(ctx: LineContext): Due | null {
  const date = ctx.day ?? (ctx.today ? dayKey(ctx.now) : null)
  return date ? { date } : null
}

function literalTitle(text: string): string {
  return /^https?:\/\//i.test(text) ? text : cleanRecordText(text) || text.trim()
}

/** Offline and while waiting for the model, one line stays on the selected page or in the Inbox. */
export function readLine(title: string, note: string, ctx: LineContext): LineRead {
  const chosen = ctx.pages.find(p => p.id === ctx.place?.pageId)
  const capture = extractCapture(title.trim(), chosen, { skip: ctx.skippedProps })
  const text = literalTitle(capture.rest)
  if (!text) return { drafts: [] }
  const draft: LineDraft = {
    pageId: chosen?.id ?? ctx.inboxId,
    by: chosen ? ctx.place!.by : 'auto',
    text,
    note: note.trim(),
    due: viewDue(ctx),
    values: chosen ? applyDepartment(chosen, text, capture.values, !!ctx.department) : capture.values
  }
  return { drafts: [draft], capture }
}

/** Highlight only a complete sequence of literal fragments in title order. */
export function modelDateSpans(title: string, item: ModelItem): [number, number][] {
  if (!item.repeat && !readDate(item.date ?? '')) return []
  const spans: [number, number][] = []
  let from = 0
  for (const part of item.dateParts ?? []) {
    const start = title.indexOf(part, from)
    if (start < 0 || !part.trim()) return []
    from = start + part.length
    spans.push([start, from])
  }
  return spans
}

/** A numeric clock can correct a model's time only inside its confirmed schedule. */
export function modelDue(title: string, item: ModelItem, now: number): Due | null {
  const date = readDate(item.date ?? '') ?? (item.repeat ? dayKey(now) : null)
  if (!date) return null
  const phrase = modelDateSpans(title, item).map(([a, b]) => title.slice(a, b)).join(' ')
  const clock = phrase.match(/(?<!\d)(?:[01]\d|2[0-3]):[0-5]\d(?!\d)/)?.[0]
  const time = clock ?? item.time?.match(/^(?:[01]?\d|2[0-3]):[0-5]\d$/)?.[0]
  return { date, ...(time ? { time: time.replace(/^0(\d)/, '$1') } : {}), ...(item.repeat ? { repeat: item.repeat } : {}) }
}

/** A ready or late answer. Apply the same switches, manual choices and view defaults in both cases. */
export function readModel(result: ModelResult, title: string, note: string, ctx: LineContext): LineDraft[] {
  if (result.kind !== 'record' || !result.items.length) return []
  const page = (id?: Id | null) => ctx.pages.find(p => p.id === id)
  const inbox = page(ctx.inboxId)!
  const chosen = page(ctx.place?.pageId)
  const items = ctx.split === false ? result.items.slice(0, 1) : result.items
  const single = items.length === 1
  const fixed = ctx.route === false || single ? chosen : undefined
  // Several returned items cannot supply properties or a deadline for one unsplit record.
  const combined = items.length !== result.items.length
  const dismissed = single && ctx.noModelDue === title
  const department = ctx.department !== false
  const skip = ctx.skippedProps
  const drafts = items.map((item, index): LineDraft => {
    const to = fixed ?? (ctx.route === false ? inbox : page(item.pageId) ?? inbox)
    const capture = single ? extractCapture(title.trim(), to, { skip }) : null
    const text = capture && (dismissed || ctx.split === false) ? literalTitle(capture.rest) : capitalize(item.text)
    const target = single ? to : page(ctx.rows?.[text]) ?? to
    const moved = target !== to
    const values = combined || moved ? {} : modelValues(item, to, department)
    const due = dismissed || combined ? null : modelDue(title, item, ctx.now)
    return {
      pageId: target.id,
      by: moved ? 'user' : fixed ? ctx.place!.by : 'auto',
      text,
      note: (index === 0 && note.trim()) || (ctx.split === false ? '' : item.note.trim()),
      due: due ?? viewDue(ctx),
      values: applyDepartment(target, text, { ...values, ...capture?.values }, department)
    }
  })
  // Dismissing a URL on the first item must not discard a second item's own link.
  if (skip?.size) {
    const host = chosen ?? page(drafts[0]!.pageId)
    for (const { propId, value, raw } of extractCapture(title, host, { firstMatch: true }).chips) {
      if (!skip.has(propId)) continue
      const draft = drafts.find(d => d.values[propId] === value)
        ?? drafts.find(d => d.text.includes(raw)) ?? drafts[0]!
      if (single || draft.values[propId] === value) delete draft.values[propId]
      if (!draft.text.includes(raw)) draft.text += ` ${raw}`
    }
  }
  return drafts
}

/** Map only the model's explicit fields onto existing properties. */
function modelValues(item: ModelItem, page: Page, department: boolean): Rec['values'] {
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
        const opt = prop.options?.find(o => o.id === clean || o.name.toLowerCase() === clean.toLowerCase())
        if (opt) values[prop.id] = opt.id
      } else if (prop.type === 'number') {
        const n = readNumber(clean)
        if (n !== null) values[prop.id] = n
      } else if (prop.type === 'checkbox') {
        if (readCheckbox(clean)) values[prop.id] = true
      } else if (prop.type === 'date') {
        const d = readDate(clean)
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
      const o = prop.options?.find(x => x.name.toLowerCase() === item.option!.toLowerCase())
      if (o) values[prop.id] = o.id
    }
  }
  return values
}
