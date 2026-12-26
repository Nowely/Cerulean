// A short-lived receipt for «Добавить к текущим». IDs can change during merge, stamps during save.
import type { Id, Page, Rec } from './types'
import type { Merge, Snapshot } from './export'
import type { Learned } from './rules'
import { mentionIds } from './body'
import { quantityProp } from './props'
import { clip, count, RECORD_FORMS } from './text'

/** Match by the IDs assigned during the merge, but use today's names. A manually added
 * field must not be credited to the copy, even when it replaces one with the same name. */
export function pageEdit(before: Page, current: Page, imported = current.props) {
  const fields: string[] = []
  const choices: string[] = []
  for (const prop of imported) {
    const now = current.props.find(p => p.id === prop.id)
    if (!now) continue
    const old = before.props.find(p => p.id === prop.id)
    if (!old) fields.push(now.name)
    else for (const option of prop.options ?? []) {
      if (old.options?.some(o => o.id === option.id)) continue
      const choice = now.options?.find(o => o.id === option.id)
      if (choice) choices.push(choice.name)
    }
  }
  return { title: current.title, fields, choices }
}

export interface Retained {
  pages: number
  records: number
  sections: number
  words: number
  edits: ReturnType<typeof pageEdit>[]
  destination?: string
}

const list = new Intl.ListFormat('ru')

function editParts({ fields, choices }: Retained['edits'][number]): string[] {
  const names = fields.length ? fields : choices
  if (!names.length) return ['правки']
  if (!(fields.length && choices.length) && names.length <= 2 && names.every(Boolean) && names.join('').length <= 16) {
    const label = fields.length ? (names.length === 1 ? 'поле' : 'поля') : (names.length === 1 ? 'вариант' : 'варианты')
    return [`${label} ${list.format(names.map(n => `«${n}»`))}`]
  }
  const parts = []
  if (fields.length) parts.push(count(fields.length, ['поле', 'поля', 'полей']))
  if (choices.length) parts.push(count(choices.length, ['вариант', 'варианта', 'вариантов']))
  return parts
}

export function retainedText(kept: Retained) {
  const edit = kept.edits[0]
  const sending = kept.destination !== undefined
  const parts = [
    kept.pages && (sending ? 'страницу' : count(kept.pages, ['страницу', 'страницы', 'страниц'])),
    kept.records && (sending && kept.records === 1 ? 'запись' : count(kept.records, RECORD_FORMS)),
    kept.sections && (sending ? 'секцию' : count(kept.sections, ['секцию', 'секции', 'секций'])),
    kept.words && count(kept.words, ['слово', 'слова', 'слов'])
  ].filter((part): part is string => !!part)
  const summary = (s: string) => s.replace(/(\d) /g, '$1\u00a0')
  if (sending) {
    if (edit) parts.push(...editParts(edit))
    const where = kept.destination ? ` в «${clip(kept.destination, 12)}»` : ''
    return summary(`Сохранено${where}. Вернули ${list.format(parts)}`)
  }
  if (edit) {
    if (!parts.length && kept.edits.length === 1) {
      return summary(`На странице «${clip(edit.title || 'Без названия', 14)}» оставили ${list.format(editParts(edit))}`)
    }
    const pages = count(kept.edits.length, ['странице', 'страницах', 'страницах'])
    return summary(`Оставили ${parts.length ? `${parts.join(', ')} и ` : ''}правки на ${pages}`)
  }
  return parts.length ? summary(`Оставили из копии ${parts.join(', ')}`) : ''
}

export type ImportData = Pick<Snapshot, 'pages' | 'records' | 'sections' | 'learned'>

export interface Added {
  changed: boolean
  datasetId?: string
  pages: Id[]
  records: Id[]
  sections: Id[]
  before: Page[]
  imported: Map<Id, Page['props']>
  versions: Map<Id, number>
  learned: Learned
}

export function receipt(here: ImportData, merged: Merge, datasetId?: string): Added {
  const versions = new Map<Id, number>()
  for (const list of [merged.pages, merged.changed, merged.records, merged.sections]) {
    for (const item of list) versions.set(item.id, item.updatedAt!)
  }
  const imported = new Map(merged.changed.map(p => [p.id, p.props]))
  return {
    changed: versions.size > 0 || Object.keys(merged.learned).length > 0,
    datasetId,
    pages: merged.pages.map(p => p.id),
    records: merged.records.map(r => r.id),
    sections: merged.sections.map(s => s.id),
    before: here.pages.filter(p => imported.has(p.id)),
    imported,
    versions,
    learned: merged.learned
  }
}

/** Only bring back definitions needed by surviving values, including zero and false. */
export function neededSchema(before: Page, imported: Page, records: Rec[]): Page | undefined {
  const used = (id: Id) => records.some(r => id in r.values || id in (r.stockBuy ?? {}) || id in (r.stockUnits ?? {}))
  const pairs = imported.stocks?.filter(s => !before.stocks?.some(old => old.amountProp === s.amountProp)
    && (used(s.amountProp) || used(s.normProp)))
  let props = before.props
  let restoredQuantity: Id | undefined
  let restoredDepartment: Id | undefined
  for (const prop of imported.props) {
    const old = before.props.find(p => p.id === prop.id)
    const options = prop.options?.filter(o => records.some(r => r.values[prop.id] === o.id) && !old?.options?.some(x => x.id === o.id))
    if (old) {
      if (options?.length) props = props.map(p => p === old ? { ...p, options: [...(p.options ?? []), ...options] } : p)
    } else if (used(prop.id) || pairs?.some(s => s.amountProp === prop.id || s.normProp === prop.id)) {
      props = [...props, { ...prop, options }]
      if (prop.id === imported.quantityPropId) restoredQuantity = prop.id
      if (prop.id === imported.departmentPropId && prop.type === 'select') restoredDepartment = prop.id
    }
  }
  if (props === before.props) return
  const page = { ...before, props }
  if (pairs?.length) page.stocks = [...(before.stocks ?? []), ...pairs.map(({ amountProp, normProp }) => ({ amountProp, normProp }))]
  const local = quantityProp(before)
  if (local && !quantityProp(page)) page.quantityPropId = local.id
  else if (!local && restoredQuantity) page.quantityPropId = quantityProp({ ...page, quantityPropId: restoredQuantity })?.id ?? null
  if (!before.departmentPropId && restoredDepartment) page.departmentPropId = restoredDepartment
  return page
}

export function undoImport(here: ImportData, added: Added) {
  const kept: Retained = { pages: 0, records: 0, sections: 0, words: 0, edits: [] }
  const learned = { ...here.learned }
  for (const [word, id] of Object.entries(added.learned)) {
    if (learned[word] === id) delete learned[word]
    else if (word in learned) kept.words++
  }

  // Start with every survivor, including trash. Only follow a reference into an imported object once:
  // a cycle wholly inside the import can go, a new child keeps the whole path up to its section.
  const pages = new Map(here.pages.map(p => [p.id, p]))
  const records = new Map(here.records.map(r => [r.id, r]))
  const sections = new Map(here.sections.map(s => [s.id, s]))
  const candidates = new Set<Id>()
  const unchanged = (x: { id: Id, updatedAt?: number }) => x.updatedAt !== undefined && added.versions.get(x.id) === x.updatedAt
  for (const id of [...added.pages, ...added.records, ...added.sections]) {
    const item = pages.get(id) ?? records.get(id) ?? sections.get(id)
    if (item && unchanged(item)) candidates.add(id)
  }
  const refs = Object.values(learned)
  const follow = (item: Page | Rec) => {
    for (const id of item.mentions ?? []) refs.push(id)
    if ('pageId' in item) {
      refs.push(item.pageId)
      if (item.parentId) refs.push(item.parentId)
      for (const id of item.links ?? []) refs.push(id)
    } else {
      if (item.sectionId) refs.push(item.sectionId)
      for (const view of item.views) for (const id of view.pages ?? []) refs.push(id)
      for (const t of item.templates ?? []) for (const id of mentionIds(t.body)) refs.push(id)
    }
  }
  for (const list of [here.pages, here.records]) {
    for (const item of list) if (!candidates.has(item.id)) follow(item)
  }
  while (refs.length) {
    const id = refs.pop()!
    if (!candidates.delete(id)) continue
    const item = pages.get(id) ?? records.get(id)
    if (item) follow(item)
  }

  const remove = { pages: [] as Id[], records: [] as Id[], sections: [] as Id[] }
  for (const kind of ['pages', 'records', 'sections'] as const) {
    const current = { pages, records, sections }[kind]
    for (const id of added[kind]) {
      if (candidates.has(id)) remove[kind].push(id)
      else if (current.has(id)) kept[kind]++
    }
  }

  const restore = new Map(added.before.map(p => [p.id, p]))
  for (const rec of here.records) {
    const old = restore.get(rec.pageId)
    const page = pages.get(rec.pageId)
    if (old && page && !candidates.has(rec.id) && neededSchema(old, page, [rec])) restore.delete(rec.pageId)
  }
  const changed: Page[] = []
  for (const old of added.before) {
    const page = pages.get(old.id)
    if (!page) continue
    if (!unchanged(page) || !restore.has(old.id)) kept.edits.push(pageEdit(old, page, added.imported.get(old.id)))
    else changed.push({ ...old, seenAt: page.seenAt, openedAt: page.openedAt })
  }
  return { remove, changed, learned, kept }
}
