// A short-lived receipt for «Добавить к текущим». IDs can change during merge, stamps during save.
import type { Id, Page, Rec } from './types'
import type { Merge, Snapshot } from './export'
import type { Learned } from './rules'
import { mentionIds } from './body'
import { count, RECORD_FORMS } from './text'

export interface Retained {
  pages: number
  records: number
  sections: number
  words?: number
}

export function retainedText(kept: Retained) {
  const parts = [
    kept.pages && count(kept.pages, ['страницу', 'страницы', 'страниц']),
    kept.records && count(kept.records, RECORD_FORMS),
    kept.sections && count(kept.sections, ['секцию', 'секции', 'секций']),
    kept.words && count(kept.words, ['слово', 'слова', 'слов'])
  ].filter(Boolean)
  return parts.length ? `Оставили из копии ${parts.join(', ').replace(/(\d) /g, '$1\u00a0')}` : ''
}

export type ImportData = Pick<Snapshot, 'pages' | 'records' | 'sections' | 'learned'>

export interface Added {
  changed: boolean
  datasetId?: string
  pages: Id[]
  records: Id[]
  sections: Id[]
  before: Page[]
  versions: Map<Id, number>
  learned: Learned
}

export function receipt(here: ImportData, merged: Merge, datasetId?: string): Added {
  const versions = new Map<Id, number>()
  for (const list of [merged.pages, merged.changed, merged.records, merged.sections]) {
    for (const item of list) versions.set(item.id, item.updatedAt!)
  }
  const changed = new Set(merged.changed.map(p => p.id))
  return {
    changed: versions.size > 0 || Object.keys(merged.learned).length > 0,
    datasetId,
    pages: merged.pages.map(p => p.id),
    records: merged.records.map(r => r.id),
    sections: merged.sections.map(s => s.id),
    before: here.pages.filter(p => changed.has(p.id)),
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
  for (const prop of imported.props) {
    const old = before.props.find(p => p.id === prop.id)
    const options = prop.options?.filter(o => records.some(r => r.values[prop.id] === o.id) && !old?.options?.some(x => x.id === o.id))
    if (old) {
      if (options?.length) props = props.map(p => p === old ? { ...p, options: [...(p.options ?? []), ...options] } : p)
    } else if (used(prop.id) || pairs?.some(s => s.amountProp === prop.id || s.normProp === prop.id)) {
      props = [...props, { ...prop, options }]
    }
  }
  if (props === before.props) return
  const page = { ...before, props }
  if (pairs?.length) page.stocks = [...(before.stocks ?? []), ...pairs.map(({ amountProp, normProp }) => ({ amountProp, normProp }))]
  return page
}

export function undoImport(here: ImportData, added: Added) {
  const kept = { pages: 0, records: 0, sections: 0, words: 0 }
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
    if (!unchanged(page) || !restore.has(old.id)) kept.pages++
    else changed.push({ ...old, seenAt: page.seenAt, openedAt: page.openedAt })
  }
  return { remove, changed, learned, kept }
}
