import type { Page, PropDef, Rec } from './types'
import { isListPage } from './props'
import { words } from './text'

/** The same property that the model uses. */
export function departmentProp(page: Page): PropDef | undefined {
  if (page.departmentPropId === null || !isListPage(page)) return
  if (page.departmentPropId !== undefined) {
    return page.props.find(p => p.id === page.departmentPropId && p.type === 'select')
  }
  // Legacy copies may have a renamed department and more than one choice field.
  const choices = page.props.filter(p => p.type === 'select')
  if (choices.length === 1) return choices[0]
  const remembered = choices.filter(p => page.departmentMemory?.[p.id])
  return remembered.length === 1 ? remembered[0] : undefined
}

/** Keep the whole sequence so two different items starting with the same verb stay separate. */
export function departmentStem(text: string): string | undefined {
  return words(text).join(' ') || undefined
}

/** An invalid or removed property/option never becomes a record value. */
export function applyDepartment(page: Page, text: string, values: Rec['values'], enabled = true): Rec['values'] {
  if (!enabled || page.deletedAt) return values
  const prop = departmentProp(page)
  const memory = prop && page.departmentMemory?.[prop.id]
  if (!prop || !memory) return values
  const stem = departmentStem(text)
  if (!stem) return values
  // Earlier versions stored just the first five characters of the first word.
  const first = [...stem.split(' ')[0]!].slice(0, 5)
  const option = memory[stem] ?? (first.length >= 3 ? memory[first.join('')] : undefined)
  return option && prop.options?.some(o => o.id === option) ? { ...values, [prop.id]: option } : values
}
