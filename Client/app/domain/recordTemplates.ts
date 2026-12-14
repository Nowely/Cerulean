// Record templates (v24, И9, И7): helpers for reading and cloning template bodies without mounting the editor.
// A template is a record's body and subitems kept on its page; it is never a record, so nothing that lists records
// (rows, counts, Сегодня, Поиск, «@») reads `page.templates`.
import type { BodyDoc, Id, Page, RecTemplate } from './types'
import { isEmptyDoc } from './body'
import { count } from './text'

const SUB_FORMS = ['подпункт', 'подпункта', 'подпунктов'] as const
const PROP_FORMS = ['свойство', 'свойства', 'свойств'] as const

/** What a template brings, on its rows: «2 свойства, текст и 3 подпункта», «текст», «только название» */
export function templateBrings(t: Pick<RecTemplate, 'body' | 'subs' | 'values'>): string {
  const propCount = Object.values(t.values ?? {}).filter(v => v !== null && v !== undefined && v !== '' && v !== false).length
  const parts = [
    propCount ? count(propCount, PROP_FORMS) : '',
    isEmptyDoc(t.body) ? '' : 'текст',
    t.subs.length ? count(t.subs.length, SUB_FORMS) : ''
  ].filter(Boolean)
  if (!parts.length) return 'только название'
  if (parts.length === 1) return parts[0]!
  return `${parts.slice(0, -1).join(', ')} и ${parts.at(-1)}`
}

/** The template with this id and the page it belongs to, among live pages */
export function findTemplate(pages: Page[], id: Id): { page: Page, tpl: RecTemplate } | null {
  for (const page of pages) {
    const tpl = page.templates?.find(t => t.id === id)
    if (tpl) return { page, tpl }
  }
  return null
}

/** A deep copy, so a template and the records made by it never share a body */
export function copyDoc(doc: BodyDoc | null | undefined): BodyDoc | null {
  return doc && !isEmptyDoc(doc) ? JSON.parse(JSON.stringify(doc)) as BodyDoc : null
}
