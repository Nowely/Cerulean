// Independent schema IDs for page templates and standalone copies of shared pages.
import type { BuiltinProp, Id, Page, PropDef, Rec, RecTemplate, StockConfig, ViewDef } from './types'
import { uid } from './ids'
import { copyDoc } from './recordTemplates'

interface RemapTables {
  props: Map<Id, Id>
  options: Map<Id, Map<Id, Id>>
  views: Map<Id, Id>
}

export function remapValues(
  values: Rec['values'] | undefined,
  sourceProps: PropDef[],
  tables: RemapTables
): Rec['values'] {
  const out: Rec['values'] = {}
  if (!values) return out
  for (const [oldPropId, raw] of Object.entries(values)) {
    const newPropId = tables.props.get(oldPropId)
    if (!newPropId) continue
    const prop = sourceProps.find(p => p.id === oldPropId)
    if (!prop || prop.type === 'created' || prop.type === 'updated') continue
    if (prop.type === 'select' && typeof raw === 'string') {
      const mappedOpt = tables.options.get(oldPropId)?.get(raw)
      if (mappedOpt) out[newPropId] = mappedOpt
    } else if (raw !== undefined) {
      out[newPropId] = raw
    }
  }
  return out
}

export function clonePageSchema(source: Page): {
  props: PropDef[]
  propOrder: (Id | BuiltinProp)[] | undefined
  quantityPropId: Id | null
  departmentPropId: Id | null
  views: ViewDef[]
  stocks: StockConfig[]
  templates: RecTemplate[]
  tables: RemapTables
} {
  const tables: RemapTables = {
    props: new Map(),
    options: new Map(),
    views: new Map()
  }

  // First pass: assign fresh IDs for all properties and options
  const props: PropDef[] = source.props.map((p) => {
    const id = uid('f')
    tables.props.set(p.id, id)
    const optMap = new Map<Id, Id>()
    tables.options.set(p.id, optMap)
    const options = p.options?.map((o) => {
      const oid = uid('o')
      optMap.set(o.id, oid)
      return { ...o, id: oid }
    })
    const stash = p.stash?.map((o) => {
      const oid = optMap.get(o.id) ?? uid('o')
      optMap.set(o.id, oid)
      return { ...o, id: oid }
    })
    return {
      ...p,
      id,
      ...(options ? { options } : {}),
      ...(stash ? { stash } : {})
    }
  })

  // Second pass: remap `normProp` cross-references between stock properties
  for (let i = 0; i < props.length; i++) {
    const norm = source.props[i]?.normProp
    if (norm) props[i] = { ...props[i]!, normProp: tables.props.get(norm) }
  }

  const mapField = (id: Id): Id => tables.props.get(id) ?? id

  const views: ViewDef[] = source.views.map((v) => {
    const id = uid('v')
    tables.views.set(v.id, id)
    const filter = v.filter.map((rule) => {
      const nextField = mapField(rule.field)
      const mappedValue = typeof rule.value === 'string'
        ? tables.options.get(rule.field)?.get(rule.value) ?? rule.value
        : rule.value
      return { ...rule, field: nextField, ...(rule.value !== undefined ? { value: mappedValue } : {}) }
    })
    let selectFilters: Record<Id, Id[]> | undefined
    if (v.selectFilters) {
      const entries = Object.entries(v.selectFilters)
        .map(([propId, ids]) => {
          const nextProp = tables.props.get(propId)
          const optMap = tables.options.get(propId)
          if (!nextProp || !optMap) return null
          const nextIds = ids.map(oid => optMap.get(oid)).filter((x): x is Id => !!x)
          return nextIds.length ? [nextProp, nextIds] as const : null
        })
        .filter((x): x is readonly [Id, Id[]] => !!x)
      if (entries.length) selectFilters = Object.fromEntries(entries)
    }
    return {
      ...v,
      id,
      filter,
      groupBy: v.groupBy && v.groupBy !== 'due' ? mapField(v.groupBy) : v.groupBy,
      ...(v.sortProp ? { sortProp: mapField(v.sortProp) } : {}),
      ...(v.summary ? { summary: { ...v.summary, propId: mapField(v.summary.propId) } } : {}),
      shown: v.shown.map(k => (k === 'due' || k === 'note') ? k : mapField(k)),
      ...(selectFilters ? { selectFilters } : { selectFilters: undefined }),
      ...(v.emptyCounters?.length ? { emptyCounters: v.emptyCounters.map(mapField) } : { emptyCounters: undefined }),
      ...(v.hiddenCols ? { hiddenCols: v.hiddenCols.map(mapField) } : {}),
      ...(v.folded ? { folded: [...v.folded] } : {}),
      ...(v.dues ? { dues: [...v.dues] } : {}),
      ...(v.pages ? { pages: [...v.pages] } : {}),
      ...(v.stock
        ? {
            stock: {
              ...v.stock,
              amountProp: mapField(v.stock.amountProp),
              normProp: mapField(v.stock.normProp)
            }
          }
        : {})
    }
  })

  const stocks: StockConfig[] = (source.stocks ?? [])
    .map((s): StockConfig | null => {
      const amountProp = tables.props.get(s.amountProp)
      const normProp = tables.props.get(s.normProp)
      if (!amountProp || !normProp) return null
      return {
        amountProp,
        normProp,
        ...(s.buyViewId && tables.views.has(s.buyViewId) ? { buyViewId: tables.views.get(s.buyViewId) } : {}),
        ...(s.stockViewId && tables.views.has(s.stockViewId) ? { stockViewId: tables.views.get(s.stockViewId) } : {})
      }
    })
    .filter((s): s is StockConfig => !!s)

  const propOrder = source.propOrder?.map(k => (k === 'due' || k === 'note') ? k : mapField(k))
  const quantityPropId = source.quantityPropId ? tables.props.get(source.quantityPropId) ?? null : null
  const departmentPropId = source.departmentPropId ? tables.props.get(source.departmentPropId) ?? null : null

  const templates: RecTemplate[] = (source.templates ?? []).map(t => ({
    id: uid('t'),
    name: t.name,
    body: copyDoc(t.body),
    subs: [...t.subs],
    ...(t.values ? { values: remapValues(t.values, source.props, tables) } : {})
  }))

  return { props, propOrder, quantityPropId, departmentPropId, views, stocks, templates, tables }
}

export function remapStockMap<T>(
  map: Record<Id, T> | undefined,
  tables: RemapTables
): Record<Id, T> | undefined {
  if (!map) return undefined
  const entries = Object.entries(map)
    .flatMap(([oldPropId, value]) => {
      const next = tables.props.get(oldPropId)
      return next ? [[next, value] as const] : []
    })
  return entries.length ? Object.fromEntries(entries) : undefined
}
