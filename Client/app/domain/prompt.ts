// What Авто asks a model: the instructions, the answer's shape, the input, and a careful reading of the answer.
// The same for every provider, so experiments with one model carry over to another.
import type { Id, Page, RepeatRule } from './types'
import { dayKey } from './dates'
import { isListPage } from './auto'
import { isNorm, isSystemPropType } from './props'

export interface ModelItem {
  text: string
  /** Details that are not the name («2,5%, большую пачку»), the record's text under its title */
  note: string
  /** The page the record goes to; null when no page clearly fits (it waits in Входящие) */
  pageId: string | null
  date: string | null
  time: string | null
  qty: string | null
  option: string | null
  /** Optional recurrence rule parsed by the model */
  repeat?: RepeatRule | null
  /** Optional schema-aware property values keyed by PropDef.id */
  values?: Record<string, string>
}

/**
 * A line is records, each on its own page (main flow, item 23), or an explicit search. Nothing is unclear: a
 * record no page fits has no page and goes to Входящие, so nothing asks
 */
export interface ModelResult {
  kind: 'record' | 'question'
  items: ModelItem[]
}

const nullable = (type: string) => ({ type: [type, 'null'] })

/** JSON Schema of the answer: strict, so OpenAI's structured outputs and Anthropic's tool input both accept it */
export const SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['kind', 'items'],
  properties: {
    kind: { type: 'string', enum: ['record', 'question'] },
    items: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['text', 'note', 'pageId', 'date', 'time', 'qty', 'option', 'repeat', 'fields'],
        properties: {
          text: { type: 'string' },
          note: { type: 'string' },
          pageId: nullable('string'),
          date: nullable('string'),
          time: nullable('string'),
          qty: nullable('string'),
          option: nullable('string'),
          repeat: {
            anyOf: [
              { type: 'null' },
              {
                type: 'object',
                additionalProperties: false,
                required: ['every', 'unit', 'weekdays'],
                properties: {
                  every: { type: 'integer' },
                  unit: { type: 'string', enum: ['day', 'week', 'month', 'year'] },
                  weekdays: { type: 'boolean' }
                }
              }
            ]
          },
          fields: {
            type: 'array',
            items: {
              type: 'object',
              additionalProperties: false,
              required: ['propId', 'value'],
              properties: {
                propId: { type: 'string' },
                value: { type: 'string' }
              }
            }
          }
        }
      }
    }
  }
}

export const INSTRUCTIONS = `You file short notes into the pages of a personal organiser. The user writes in Russian.
Decide what the line is:
- "question": only an explicit search for what is already stored («найди…», «где…»). No items. Any other question («когда менять фильтр воды?») is something the user keeps: a "record" like any line.
- "record": one or more records. A line often holds several («Купить молоко и позвонить маме завтра» is two: a thing to buy and a call). Each item is one record with its own pageId: the page it belongs to, or null when no page clearly fits (it then waits in the inbox; never guess).
Each page has a description that says what goes there; it matters more than the title. Pages the user made («own»: true) are fair targets: «пазл для Пети» belongs on «Подарки» when there is one.
items: on a page with "list": true (shopping) each thing is its own item.
text: a short title in the user's words, starting with a capital letter, without the date, time, repeat phrase, or extracted field values. A thing to buy keeps only its name, wherever it goes: no «купить» («Купить пазл для Пети» → «Пазл для Пети»), in the nominative case («2 л молока» → «Молоко»). Also without a first word that only repeats the page («почитать» or «книга» on a book list, «идея:» on ideas).
note: details that are not the name, as typed («Купить молоко 2,5% большую пачку» → text «Молоко», note «2,5%, большую пачку»); "" when there are none.
qty: on a list page only, like «2 л», «300 г», «10 шт»; elsewhere numbers stay in fields or text and qty is null.
date: YYYY-MM-DD of one specific day, resolved from today («завтра», «в пятницу», «25-го», or the next matching day for a repeating task); null for vague times («к лету»). time: HH:MM or null.
repeat: recurrence rule when the user specifies one («каждый день» -> {every:1,unit:"day",weekdays:false}, «по будням» -> {every:1,unit:"day",weekdays:true}, «по вторникам»/«каждую неделю» -> {every:1,unit:"week",weekdays:false}, «каждый месяц» -> {every:1,unit:"month",weekdays:false}), else null.
option: the name of a choice from the page's select property that fits the item (for shopping, the store department), else null.
fields: array of {propId, value} matching the chosen page's "props" when the line explicitly contains a value for that property (e.g. a number with its unit, a URL, a date, a checkbox, or an option name). Never invent values not present in the line; [] when none.`

/** The user message: today, the pages (or only the pinned page) with full non-system schema, and the line */
export function promptInput(text: string, pages: Page[], now: number, pinnedPageId?: Id | null): string {
  const scoped = pinnedPageId
    ? pages.filter(p => p.id === pinnedPageId)
    : pages.filter(p => p.kind === 'page')
  const context = scoped.map(p => ({
    id: p.id,
    title: p.title,
    description: p.description,
    list: isListPage(p),
    own: !p.template,
    selects: p.props.filter(f => f.type === 'select').map(f => ({ name: f.name, options: f.options?.map(o => o.name) ?? [] })),
    props: p.props
      .filter(f => !isSystemPropType(f.type) && f.type !== 'relation' && !isNorm(p, f))
      .map(f => ({
        id: f.id,
        name: f.name,
        type: f.type,
        ...(f.unit ? { unit: f.unit } : {}),
        ...(f.type === 'select' ? { options: f.options?.map(o => o.name) ?? [] } : {})
      }))
  }))
  const d = new Date(now)
  return JSON.stringify({ today: dayKey(now), weekday: d.toLocaleDateString('ru-RU', { weekday: 'long' }), time: d.toTimeString().slice(0, 5), pages: context, line: text })
}

const str = (v: unknown) => typeof v === 'string' && v.trim() ? v.trim() : null

function readRepeat(raw: unknown): RepeatRule | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  const unit = r.unit
  if (unit !== 'day' && unit !== 'week' && unit !== 'month' && unit !== 'year') return null
  const every = typeof r.every === 'number' && Number.isFinite(r.every) && r.every >= 1 ? Math.round(r.every) : 1
  return { every, unit, ...(r.weekdays === true && unit === 'day' ? { weekdays: true } : {}) }
}

function readFields(it: Record<string, unknown>): Record<string, string> | undefined {
  const out: Record<string, string> = {}
  if (Array.isArray(it.fields)) {
    for (const f of it.fields) {
      if (!f || typeof f !== 'object') continue
      const id = str((f as Record<string, unknown>).propId)
      const val = str((f as Record<string, unknown>).value)
      if (id && val) out[id] = val
    }
  } else if (it.values && typeof it.values === 'object' && !Array.isArray(it.values)) {
    for (const [k, v] of Object.entries(it.values as Record<string, unknown>)) {
      if (v !== null && v !== undefined && String(v).trim()) out[k] = String(v).trim()
    }
  }
  return Object.keys(out).length ? out : undefined
}

function parseJsonLoose(answer: unknown): Record<string, unknown> {
  let raw = answer
  if (typeof raw === 'string') {
    const body = raw.replace(/^\s*```(?:json)?\s*/i, '').replace(/\s*```\s*$/, '')
    try {
      raw = JSON.parse(body)
    } catch {
      raw = {}
    }
  }
  return (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
}

/**
 * Reads an answer whatever the model made of the schema: text with or without a code fence, or an object.
 * Anything missing or of the wrong type becomes empty, so a sloppy answer ends in Входящие, not an error.
 */
export function readResult(answer: unknown): ModelResult {
  const o = parseJsonLoose(answer)
  const kind = o.kind === 'question' ? 'question' : 'record'
  const top = o.kind === 'record' ? str(o.pageId) : null
  const items = (Array.isArray(o.items) ? o.items : [])
    .map((it: Record<string, unknown>): ModelItem => {
      const repeat = readRepeat(it?.repeat)
      const values = readFields(it ?? {})
      return {
        text: str(it?.text) ?? '',
        note: str(it?.note) ?? '',
        pageId: str(it?.pageId) ?? top,
        date: str(it?.date),
        time: str(it?.time),
        qty: str(it?.qty),
        option: str(it?.option),
        ...(repeat ? { repeat } : {}),
        ...(values ? { values } : {})
      }
    })
    .filter(it => it.text)
  return { kind, items: kind === 'question' ? [] : items }
}

// ---------- Batch Inbox Triage (1 batched API call for up to 25 Inbox items) ----------

export const TRIAGE_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['assignments'],
  properties: {
    assignments: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['id', 'pageId'],
        properties: {
          id: { type: 'string' },
          pageId: nullable('string')
        }
      }
    }
  }
}

export const TRIAGE_INSTRUCTIONS = `You sort a user's Russian inbox notes into existing pages of a personal organiser.
For each item in "items", choose the single best matching pageId from "pages" based on each page's title and description.
Return pageId: null when no page clearly fits — never guess or force a weak match.`

export function triageInput(items: { id: Id, text: string }[], pages: Page[]): string {
  return JSON.stringify({
    pages: pages.filter(p => p.kind === 'page').map(p => ({ id: p.id, title: p.title, description: p.description })),
    items: items.slice(0, 25)
  })
}

export function readTriageResult(answer: unknown): { id: Id, pageId: Id | null }[] {
  const o = parseJsonLoose(answer)
  return (Array.isArray(o.assignments) ? o.assignments : [])
    .map((row: Record<string, unknown>) => ({
      id: str(row?.id) ?? '',
      pageId: str(row?.pageId)
    }))
    .filter(row => row.id)
}

// ---------- Explicit Note Distillation (free-form prose -> concise actionable items) ----------

export const DISTILL_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['items'],
  properties: {
    items: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['text', 'date', 'time'],
        properties: {
          text: { type: 'string' },
          date: nullable('string'),
          time: nullable('string')
        }
      }
    }
  }
}

export const DISTILL_INSTRUCTIONS = `Extract clear, concise actionable items from the user's Russian note.
Each item should be a short task or bullet starting with a capital letter, without dates/times in text.
Resolve explicit dates from "today" as YYYY-MM-DD (or null) and times as HH:MM (or null). Preserve the user's meaning; never invent items.`

export function distillInput(text: string, now: number): string {
  const d = new Date(now)
  return JSON.stringify({ today: dayKey(now), weekday: d.toLocaleDateString('ru-RU', { weekday: 'long' }), note: text.slice(0, 4000) })
}

export function readDistillResult(answer: unknown): { text: string, date: string | null, time: string | null }[] {
  const o = parseJsonLoose(answer)
  return (Array.isArray(o.items) ? o.items : [])
    .map((row: Record<string, unknown>) => ({
      text: str(row?.text) ?? '',
      date: str(row?.date),
      time: str(row?.time)
    }))
    .filter(row => row.text)
}
