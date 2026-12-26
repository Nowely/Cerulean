import { isStockProperty, isSystemPropType } from './props'
import type { Id, Page, PropDef, Rec } from './types'

export interface PropertyState {
  page: Pick<Page, 'props' | 'propOrder' | 'templates' | 'views' | 'quantityPropId' | 'departmentPropId'>
  values: Map<Id, Rec['values']>
}

/** Undo one property edit against the latest saved page, including its templates and trash. */
export function undoProps(ids: Id[], before: PropertyState, after: PropertyState, page: Page | undefined,
  rows: Record<Id, Rec>, editable: (r: Rec) => boolean, same: (a: unknown, b: unknown) => boolean) {
  const conflict = { updates: [], complete: false }
  if (!page || page.deletedAt || ids.some(id => isStockProperty(page, id))) return conflict
  const id = ids[0]!
  const was = before.page.props.find(p => p.id === id)!
  const written = after.page.props.find(p => p.id === id)
  const current = page.props.find(p => p.id === id)
  const props = [...page.props]
  const propOrder = page.propOrder?.slice()
  const retype = written && was.type !== written.type && current?.type !== was.type
  if (!written) {
    // Reinsert the deleted property (and its norm) without replacing later additions or ordering.
    for (const [index, prop] of before.page.props.entries()) {
      if (!ids.includes(prop.id)) continue
      if (props.some(p => p.id === prop.id || (isSystemPropType(prop.type) && p.type === prop.type))) return conflict
      props.splice(index, 0, prop)
    }
    before.page.propOrder?.forEach((key, index) => {
      if (ids.includes(key) && !propOrder?.includes(key)) propOrder?.splice(index, 0, key)
    })
  } else if (!current) return conflict
  else if (was.type === written.type) {
    const options = [...(current.options ?? [])]
    const index = was.options?.findIndex(o => !written.options?.some(w => w.id === o.id)) ?? -1
    const option = was.options?.[index]
    if (current.type !== 'select' || !option || options.some(o => o.id === option.id)) return conflict
    options.splice(index, 0, option)
    props[props.indexOf(current)] = { ...current, options }
  } else {
    // A round trip back to the original type may still need its old filters and groups.
    const schema = ({ type, options, stash, unit }: PropDef) => ({ type, options, stash, unit })
    if (!same(schema(current), schema(retype ? written : was))) return conflict
    if (isSystemPropType(was.type) && props.some(p => p.id !== id && p.type === was.type)) return conflict
    if (retype) {
      // The new type can also be in use without a single value.
      if (page.views.some(v => v.summary?.propId === id || v.groupBy === id || v.selectFilters?.[id]?.length
        || v.filter.some(f => f.field === id && f.op !== 'empty' && f.op !== 'notEmpty'))) return conflict
      props[props.indexOf(current)] = { ...current, ...schema(was) }
    }
  }

  let complete = true
  // Only restore cells changed by this action. A newer value of the converted type
  // (even in a new row) must keep its schema, so in that case skip the entire inverse.
  function restore(values: Rec['values'], old: Rec['values'] = {}, saved: Rec['values'] = {}) {
    let next = values
    for (const key of ids) {
      if (values[key] !== saved[key]) {
        if (retype || (old[key] !== saved[key] && values[key] !== old[key])) complete = false
        continue
      }
      if (old[key] === saved[key]) continue
      if (next === values) next = { ...values }
      if (old[key] === undefined) delete next[key]
      else next[key] = old[key]
    }
    return next
  }
  const updates: Rec[] = []
  for (const row of Object.values(rows)) {
    if (row.pageId !== page.id) continue
    const values = restore(row.values, before.values.get(row.id), after.values.get(row.id))
    if (values === row.values) continue
    if (editable(row)) updates.push({ ...row, values })
    else complete = false
  }
  const templates = page.templates?.map((t) => {
    const old = before.page.templates?.find(x => x.id === t.id)
    const saved = after.page.templates?.find(x => x.id === t.id)
    const values = restore(t.values ?? {}, old?.values, saved?.values)
    return values === t.values ? t : { ...t, values: Object.keys(values).length ? values : undefined }
  })
  if (retype && !complete) return conflict
  for (const [key, values] of before.values) {
    if (rows[key]?.pageId !== page.id && !same(values, after.values.get(key))) complete = false
  }

  const views = page.views.map((v) => {
    const old = before.page.views.find(x => x.id === v.id)
    const saved = after.page.views.find(x => x.id === v.id)
    if (!old || !saved) return v
    const view = { ...v }
    if (old.sortProp !== saved.sortProp) {
      if (v.sort === saved.sort && v.sortProp === saved.sortProp && v.sortDir === saved.sortDir) {
        view.sortProp = old.sortProp
        view.sortDir = old.sortDir
      } else complete = false
    }
    for (const key of ['filter', 'shown', 'emptyCounters', 'hiddenCols', 'groupBy', 'summary'] as const) {
      if (same(old[key], saved[key]) || same(old[key], v[key])) continue
      if (same(v[key], saved[key])) Object.assign(view, { [key]: old[key] })
      else complete = false
    }
    for (const key of ids) {
      const selected = old.selectFilters?.[key]
      if (!selected || same(selected, saved.selectFilters?.[key]) || same(selected, v.selectFilters?.[key])) continue
      if (same(v.selectFilters?.[key], saved.selectFilters?.[key])) view.selectFilters = { ...view.selectFilters, [key]: selected }
      else complete = false
    }
    return view
  })
  const restored = { ...page, props, propOrder, templates, views }
  for (const role of ['quantityPropId', 'departmentPropId'] as const) {
    if (before.page[role] === after.page[role]) continue
    if (page[role] === after.page[role]) restored[role] = before.page[role]
    else if (page[role] !== before.page[role]) complete = false
  }
  return { page: restored, updates, complete }
}
