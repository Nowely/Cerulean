// Page schema, property lifecycle, and view update actions for useDataStore.
// Zero db/* imports: all persistence flows through the callbacks supplied by stores/data.ts.
import type { ComputedRef, Ref } from 'vue'
import type { Id, Page, PageColor, PropDef, PropDisplay, PropOption, PropType, Rec, ViewDef } from '~/domain/types'
import { uid } from '~/domain/ids'
import { isPlainDoneView } from '~/domain/archive'
import { collects, doneChoice, doneFilter } from '~/domain/collect'
import { disableStock, undoDisableStock } from '~/domain/stock'
import { undoProps, type PropertyState } from '~/domain/propUndo'
import { convertValues, hasValue, isListCounter, isStockProperty, isSystemPropType, nextColor, orderFromListed, propKeys, propList, quantityProp } from '~/domain/props'
import { fold } from '~/domain/text'
import { clonePlain, same } from './helpers'

function pauseDone(view: ViewDef, primary: boolean): ViewDef {
  const choice = doneChoice(view)
  // Only the first list defaults to open items when checkboxes are first enabled.
  if (choice === 'all') return primary && view.layout === 'list' ? { ...view, pausedDone: choice } : view
  return { ...view, pausedDone: choice, ...doneFilter(view.filter, 'all') }
}

function resumeDone(view: ViewDef): ViewDef {
  if (!view.pausedDone) return view
  const { pausedDone, ...active } = view
  if (pausedDone === 'all' || doneChoice(view) !== 'all') return active
  return { ...active, ...doneFilter(view.filter, pausedDone) }
}

function withoutEmptyCounters(views: ViewDef[], ids: Id[]): ViewDef[] {
  return views.map((v) => {
    if (v.emptyCounters === undefined) return v
    const kept = v.emptyCounters.filter(k => !ids.includes(k))
    if (kept.length === v.emptyCounters.length && kept.length > 0) return v
    return { ...v, emptyCounters: kept.length ? kept : undefined }
  })
}

export type PropertyRecordChange = (
  rows: Record<Id, Rec>,
  hosts: Record<Id, Page>
) => { updates: Rec[], dropId?: Id, page?: Page, complete?: boolean }

export interface PropertyActionsContext {
  pages: Ref<Record<Id, Page>>
  records: Ref<Record<Id, Rec>>
  liveRecords: ComputedRef<Rec[]>
  isReadonlyPage: (id: Id) => boolean
  updatePage: (id: Id, patch: Partial<Page>) => void
  editable: (r: Rec | undefined) => r is Rec
  refreshSelection: (affected: Set<Id>, hostIds: Set<Id>, rows: Record<Id, Rec>, hosts: Record<Id, Page>) => void
  prepareRecordChange: (
    ids: Id[],
    change: PropertyRecordChange,
    scope: { pageId: Id, action: 'edit' | 'undo' }
  ) => () => Promise<boolean>
}

export function createPropertyActions(ctx: PropertyActionsContext) {
  const { pages, records, liveRecords, updatePage, editable, refreshSelection, prepareRecordChange } = ctx

  /** Every record of a page, in Корзина too, so a value comes back with a record restored later */
  const allOf = (pageId: Id) => Object.values(records.value).filter(r => r.pageId === pageId)

  /** How many records show a value of a property (or of one of its options) */
  function propUsage(pageId: Id, propIds: Id[], optionId?: Id): number {
    return liveRecords.value.filter(r => r.pageId === pageId && propIds.some(id => optionId ? r.values[id] === optionId : hasValue(r.values[id]))).length
  }

  /** Keep only the projected fields for undo, including unchanged cells like an explicit false. */
  function propertyUndo(pageId: Id, propIds: Id[], before: PropertyState, after: PropertyState) {
    return prepareRecordChange([...before.values.keys()], (rows, hosts) =>
      undoProps(propIds, before, after, hosts[pageId], rows, editable, same), { pageId, action: 'undo' })
  }

  /** Change the schema and every affected cell together. */
  async function changeProps(
    page: Page,
    propIds: Id[],
    patch: PropertyState['page'],
    affects: (row: Rec) => boolean,
    converted?: Map<Id, Rec['values'][string]>
  ) {
    const pageId = page.id
    const expected = clonePlain(page)
    const recordsHere = allOf(pageId)
    const affected = new Map(recordsHere.filter(affects).map(r => [r.id, clonePlain(r)]))
    const { props, views, propOrder, templates, quantityPropId, departmentPropId } = expected
    const before: PropertyState = { page: { props, views, propOrder, templates, quantityPropId, departmentPropId }, values: new Map() }
    if (quantityPropId && !quantityProp({ ...expected, ...patch })) patch.quantityPropId = null
    if (departmentPropId && !patch.props.some(p => p.id === departmentPropId && p.type === 'select')) patch.departmentPropId = null
    for (const r of recordsHere) {
      before.values.set(r.id, Object.fromEntries(propIds.filter(id => id in r.values).map(id => [id, r.values[id]!])))
    }
    const after: PropertyState = { page: clonePlain({ ...before.page, ...patch }), values: new Map(before.values) }
    const commit = prepareRecordChange([...affected.keys()], (rows, hosts) => {
      const saved = hosts[pageId]
      const current = Object.values(rows).filter(r => r.pageId === pageId && affects(r))
      // A visit can change the timestamps. Keep them and the latest record ordering from disk.
      if (!saved || saved.deletedAt || !same(saved, { ...expected, seenAt: saved.seenAt, openedAt: saved.openedAt })
        || current.length !== affected.size || current.some(r => !editable(r) || !same(r, affected.get(r.id), true))) {
        const ids = new Set([...affected.keys(), ...current.map(r => r.id)])
        refreshSelection(ids, new Set([pageId]), rows, hosts)
        return { updates: [], complete: false }
      }
      const updates = current.map((row) => {
        const values = { ...row.values }
        for (const id of propIds) delete values[id]
        const next = converted?.get(row.id)
        const cells = hasValue(next) ? { [propIds[0]!]: next } : {}
        after.values.set(row.id, cells)
        return { ...row, values: Object.assign(values, cells) }
      })
      return { page: { ...saved, ...patch }, updates, complete: true }
    }, { pageId, action: 'edit' })
    if (!await commit()) return null
    return propertyUndo(pageId, propIds, before, after)
  }

  async function disablePageStocks(pageId: Id) {
    const stocks = pages.value[pageId]?.stocks
    if (!stocks?.length) return null
    const expected = clonePlain(stocks)
    let undo: (() => Promise<boolean>) | undefined
    const commit = prepareRecordChange([], (_, hosts) => {
      const page = hosts[pageId]
      if (!page || page.deletedAt || !same(page.stocks, expected)) return { updates: [], complete: false }
      const before = { stocks: expected, views: clonePlain(page.views) }
      const next = disableStock(page)
      const disabled = clonePlain(next.views)
      undo = prepareRecordChange([], (_, current) => {
        const saved = current[pageId]
        const restored = saved && undoDisableStock(saved, before, disabled)
        if (!restored) return { updates: [], complete: false }
        return { updates: [], page: { ...saved, ...restored }, complete: true }
      }, { pageId, action: 'undo' })
      return { updates: [], page: next, complete: true }
    }, { pageId, action: 'edit' })
    return await commit() && undo ? { undo } : null
  }

  /** A new property goes after the page's own ones, before Срок and Заметка */
  function addProp(pageId: Id, init: Omit<PropDef, 'id'>): PropDef | null {
    const page = pages.value[pageId]
    if (!page || ctx.isReadonlyPage(pageId)) return null
    if (isSystemPropType(init.type) && page.props.some(p => p.type === init.type)) return null
    const prop: PropDef = { ...init, id: uid('f') }
    const next = { ...page, props: [...page.props, prop] }
    updatePage(pageId, { props: next.props, propOrder: propKeys(next) })
    return prop
  }

  /** Light edits: the name, the options (names, colours, order, a new empty one) */
  function updateProp(pageId: Id, propId: Id, patch: Partial<Omit<PropDef, 'id'>>) {
    const page = pages.value[pageId]
    if (!page) return
    const prop = page.props.find(p => p.id === propId)
    if (prop && isStockProperty(page, propId) && 'type' in patch && patch.type !== prop.type) {
      const { type: _type, ...safe } = patch
      if (!Object.keys(safe).length) return
      patch = safe
    }
    const props = page.props.map(p => p.id === propId ? { ...p, ...patch } : p)
    // Pin an older page's counter before its original name disappears.
    const pin = patch.name !== undefined && patch.name !== prop?.name && quantityProp(page)?.id === propId
    const nextPatch: Partial<Page> = { props }
    if (pin || page.quantityPropId === propId) {
      nextPatch.quantityPropId = quantityProp({ ...page, props, quantityPropId: propId })?.id ?? null
    }
    const updatedProp = props.find(p => p.id === propId)
    if (updatedProp && !isListCounter({ ...page, ...nextPatch }, updatedProp) && page.views.some(v => v.emptyCounters?.includes(propId))) {
      nextPatch.views = withoutEmptyCounters(page.views, [propId])
    }
    updatePage(pageId, nextPatch)
  }

  function setPropDisplay(pageId: Id, key: Id, display: PropDisplay) {
    if (key === 'due') updatePage(pageId, { dueDisplay: display })
    else updateProp(pageId, key, { display })
  }

  /** Reorders «Свойства», Срок and Заметка included; `to` is the place in the list as it shows (without «Норма») */
  function moveProp(pageId: Id, key: Id, to: number) {
    const page = pages.value[pageId]
    if (!page) return
    const listed = propList(page).map(p => p.key).filter(k => k !== key)
    listed.splice(Math.max(0, Math.min(to, listed.length)), 0, key)
    const order = orderFromListed(page, listed)
    // The page's own list follows, so groups and Доска columns read the same order
    const props = [...page.props].sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id))
    updatePage(pageId, { props, propOrder: order })
  }

  /** Creates a new option on a select property (reusing an existing case-insensitive match) for inline pickers. */
  function addPropOption(pageId: Id, propId: Id, rawName: string, color?: PageColor): PropOption | null {
    const page = pages.value[pageId]
    const prop = page?.props.find(p => p.id === propId && p.type === 'select')
    const clean = rawName.trim()
    if (!page || !prop || !clean || ctx.isReadonlyPage(pageId)) return null
    const existing = (prop.options ?? []).find(o => fold(o.name.trim()) === fold(clean))
    if (existing) return existing
    const list = prop.options ?? []
    const option: PropOption = { id: uid('o'), name: clean, color: color ?? nextColor(list) }
    updateProp(pageId, propId, { options: [...list, option] })
    return option
  }

  /** Toggles completion checkboxes on a page cleanly without trapping done records invisible. */
  function setPageHasDone(pageId: Id, hasDone: boolean) {
    const page = pages.value[pageId]
    if (!page || page.kind !== 'page' || page.hasDone === hasDone) return
    const hasMainView = page.views.some(v => !isPlainDoneView(page, v))
    const views = page.views.map((v, i) => {
      // Other pages' records and the folded archive keep their own rules.
      if (collects(v) || (hasMainView && isPlainDoneView(page, v))) return v
      if (!hasDone) return pauseDone(v, i === 0)
      if (v.pausedDone) return resumeDone(v)
      return i === 0 && v.layout === 'list' && !v.filter.length ? { ...v, ...doneFilter(v.filter, 'open') } : v
    })
    updatePage(pageId, { hasDone, views })
  }

  /** Patches one view on a page through a single clean write path. */
  function updateView(pageId: Id, viewId: Id, patch: Partial<ViewDef>) {
    const page = pages.value[pageId]
    if (!page) return
    const normalized = 'emptyCounters' in patch
      ? { ...patch, emptyCounters: patch.emptyCounters?.length ? patch.emptyCounters : undefined }
      : patch
    const views = page.views.map((v, i) => {
      if (v.id !== viewId) return v
      const next = { ...v, ...normalized }
      if (page.hasDone || collects(v) === collects(next)) return next
      return collects(next) ? resumeDone(next) : pauseDone(next, i === 0)
    })
    updatePage(pageId, { views })
  }

  /** Deleting an option: records and templates that had it lose the value */
  async function removeOption(pageId: Id, propId: Id, optionId: Id) {
    const page = pages.value[pageId]
    const prop = page?.props.find(p => p.id === propId)
    if (!page || !prop?.options?.some(o => o.id === optionId)) return null
    const count = propUsage(pageId, [propId], optionId)
    const templates = page.templates?.map((t) => {
      if (!t.values || t.values[propId] !== optionId) return t
      const { [propId]: _old, ...rest } = t.values
      return { ...t, values: Object.keys(rest).length ? rest : undefined }
    })
    const undo = await changeProps(page, [propId], {
      props: page.props.map(p => p.id === propId ? { ...p, options: (p.options ?? []).filter(o => o.id !== optionId) } : p),
      ...(templates ? { templates } : {}),
      views: page.views.map((v) => {
        const selected = v.selectFilters?.[propId]
        const selectFilters = selected?.includes(optionId) ? { ...v.selectFilters } : v.selectFilters
        if (selected?.includes(optionId) && selectFilters) {
          const remaining = selected.filter(id => id !== optionId)
          if (remaining.length) selectFilters[propId] = remaining
          else delete selectFilters[propId]
        }
        const filter = v.filter.filter(f => !(f.field === propId && f.op === 'is' && f.value === optionId))
        return { ...v, ...(selectFilters ? { selectFilters } : {}), filter }
      })
    }, r => r.values[propId] === optionId)
    return undo && { count, undo }
  }

  /** A type change converts what it can; a grouping by a property that is no longer «Выбор» falls back to «Без групп» */
  async function retypeProp(pageId: Id, propId: Id, type: PropType) {
    const page = pages.value[pageId]
    const prop = page?.props.find(p => p.id === propId)
    if (!page || !prop || prop.type === type || isStockProperty(page, propId)) return null
    if (isSystemPropType(type) && page.props.some(p => p.id !== propId && p.type === type)) return null
    const entries = allOf(pageId).map(r => [r.id, r.values[propId] ?? null] as [Id, Rec['values'][string]])
    const tplPrefix = '__tpl:'
    const tplEntries = (page.templates ?? [])
      .filter(t => t.values && propId in t.values)
      .map(t => [`${tplPrefix}${t.id}`, t.values![propId] ?? null] as [Id, Rec['values'][string]])
    const out = convertValues(prop, type, [...entries, ...tplEntries], Date.now(), () => uid('o'))
    const templates = page.templates?.map((t) => {
      if (!t.values || !(propId in t.values)) return t
      const converted = isSystemPropType(type) ? null : out.values.get(`${tplPrefix}${t.id}`)
      const { [propId]: _old, ...rest } = t.values
      const nextValues = hasValue(converted) ? { ...rest, [propId]: converted! } : rest
      return { ...t, values: Object.keys(nextValues).length ? nextValues : undefined }
    })
    const nextProps = page.props.map(p => p.id === propId ? out.prop : p)
    const nextPagePreview = { ...page, props: nextProps }
    const stillCounter = isListCounter(nextPagePreview, out.prop)
    const filtersRemoved = type === 'select' ? 0 : page.views.filter(v => (v.selectFilters?.[propId]?.length ?? 0) > 0).length
    const live = new Set(liveRecords.value.map(r => r.id))
    const undo = await changeProps(page, [propId], {
      props: nextProps,
      ...(templates ? { templates } : {}),
      // A filter on one value no longer matches anything; «пусто» and «не пусто» still mean the same
      views: page.views.map((v) => {
        const selectFilters = v.selectFilters && { ...v.selectFilters }
        if (type !== 'select' && selectFilters) delete selectFilters[propId]
        const dropSummary = v.summary?.propId === propId && type !== 'number'
        const nextEmpty = !stillCounter && v.emptyCounters !== undefined
          ? v.emptyCounters.filter(k => k !== propId)
          : undefined
        return {
          ...v,
          ...(selectFilters ? { selectFilters } : {}),
          ...(dropSummary ? { summary: null } : {}),
          ...(nextEmpty !== undefined ? { emptyCounters: nextEmpty.length ? nextEmpty : undefined } : {}),
          filter: v.filter.filter(f => f.field !== propId || f.op === 'empty' || f.op === 'notEmpty'),
          groupBy: v.groupBy === propId && type !== 'select' ? null : v.groupBy
        }
      })
    }, r => hasValue(r.values[propId]), out.values)
    return undo && { dropped: out.dropped.filter(id => live.has(id)).length, filtersRemoved, undo }
  }

  /** A property leaves with every value it had (a number takes its «Норма» along) and with its place in the views */
  async function removeProp(pageId: Id, propId: Id) {
    const page = pages.value[pageId]
    const prop = page?.props.find(p => p.id === propId)
    if (!page || !prop) return null
    const ids = [propId, ...(prop.normProp ? [prop.normProp] : [])]
    if (ids.some(id => isStockProperty(page, id))) return null
    const count = propUsage(pageId, ids)
    const templates = page.templates?.map((t) => {
      if (!t.values || !ids.some(id => id in t.values!)) return t
      const rest = { ...t.values }
      for (const id of ids) delete rest[id]
      return { ...t, values: Object.keys(rest).length ? rest : undefined }
    })
    const undo = await changeProps(page, ids, {
      props: page.props.filter(p => !ids.includes(p.id)),
      propOrder: page.propOrder?.filter(k => !ids.includes(k)),
      ...(templates ? { templates } : {}),
      views: page.views.map((v) => {
        const selectFilters = v.selectFilters && { ...v.selectFilters }
        if (selectFilters) for (const id of ids) delete selectFilters[id]
        const hiddenCols = v.hiddenCols?.filter(k => !ids.includes(k))
        const nextEmpty = v.emptyCounters?.filter(k => !ids.includes(k))
        const dropSort = v.sortProp && ids.includes(v.sortProp)
        const dropSummary = v.summary && ids.includes(v.summary.propId)
        return {
          ...v,
          ...(selectFilters ? { selectFilters } : {}),
          ...(hiddenCols ? { hiddenCols } : {}),
          ...(v.emptyCounters !== undefined ? { emptyCounters: nextEmpty?.length ? nextEmpty : undefined } : {}),
          ...(dropSort ? { sortProp: undefined, sortDir: undefined } : {}),
          ...(dropSummary ? { summary: null } : {}),
          shown: v.shown.filter(k => !ids.includes(k)),
          filter: v.filter.filter(f => !ids.includes(f.field)),
          groupBy: v.groupBy === propId ? null : v.groupBy
        }
      })
    }, r => ids.some(id => id in r.values))
    return undo && { count, undo }
  }

  return {
    propUsage,
    disablePageStocks,
    addProp,
    updateProp,
    setPropDisplay,
    moveProp,
    addPropOption,
    setPageHasDone,
    updateView,
    removeOption,
    retypeProp,
    removeProp
  }
}
