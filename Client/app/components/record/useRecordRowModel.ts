// Reactive row view-model for RecordRow: inline property resolution, stock/counter starter
// state machine, completion toggle, note preview, and context/sheet action menu items.
import { computed, ref, watch, type FunctionalComponent, type Ref } from 'vue'
import type { Id, Page, PropDef, Rec, ViewDef } from '~/domain/types'
import { useDataStore } from '~/stores/data'
import { useNow } from '~/composables/useNow'
import { useRecordActions } from '~/composables/useRecordActions'
import { useTemplates } from '~/composables/useTemplates'
import { useToggleDone } from '~/composables/useToggleDone'
import { isOverdue } from '~/domain/dates'
import { emptyListCounters, hasValue, isCounter, isListCounter, isNorm, isSystemPropType, optionOf, quantityProp } from '~/domain/props'
import { bodyOf, docText } from '~/domain/body'
import { isInventoryRecord } from '~/domain/stock'
import { asListed } from '~/domain/views'
import type { MenuItem } from '../overlay/ActionMenu.vue'

/** Pass-through wrapper used before lazy UTooltip/UContextMenu/UDropdownMenu components load */
export const Bare: FunctionalComponent = (_, { slots }) => slots.default?.()
Bare.inheritAttrs = false

export interface RecordRowModelInput {
  rec: Rec
  page: Page
  view?: ViewDef
  readonly?: boolean
  selectable?: boolean
  selecting?: boolean
  day?: boolean
  tint?: boolean
  treeActions?: boolean
  nestUnder?: Rec
  purchase?: boolean
  inStockSection?: boolean
  showDuePicker?: boolean
}

export interface RecordRowModelCallbacks {
  isDesktop: Ref<boolean>
  onOpen: () => void
  onSelect: () => void
  onNest: (parent: Rec) => void
  onOutdent: () => void
  onRemove: () => void
  onDueOpen: (id: Id, open: boolean) => void
  onStockOpen: (id: Id, open: boolean) => void
}

export function useRecordRowModel(read: () => RecordRowModelInput, cb: RecordRowModelCallbacks) {
  const data = useDataStore()
  const now = useNow()
  const actions = useRecordActions()
  const templates = useTemplates()
  const toggleRec = useToggleDone()

  const subs = computed(() => data.subitemsOf(read().rec.id))
  const subsDone = computed(() => subs.value.filter(s => s.done).length)
  const subsFolded = computed(() => data.settings.folded.includes(`record:${read().rec.id}`))
  // The rows of the latest send carry the fresh tint, which fades by itself (fresh-tint); nothing says «только что».
  // «Быстрый старт» was made by the first run, not written, so it never lights up
  const fresh = computed(() => {
    const p = read()
    return (p.tint || (!p.rec.seed && Date.now() - p.rec.addedAt < 5000)) && !p.rec.done
  })
  const late = computed(() => {
    const p = read()
    return !p.rec.done && isOverdue(p.rec.due, now.value)
  })
  const inbox = computed(() => read().page.kind === 'inbox')
  const moving = computed(() => {
    const p = read()
    return inbox.value && !p.rec.done && !p.readonly && !p.selecting
  })
  const inboxDue = computed(() => {
    const p = read()
    return moving.value && p.view?.layout === 'list' && p.view.shown.includes('due')
  })
  const addDue = computed(() => {
    const p = read()
    return inboxDue.value || (p.showDuePicker && !p.readonly && !p.selecting && (p.view?.shown ?? ['due']).includes('due'))
  })

  const qtyProp = computed(() => {
    const p = read()
    const prop = quantityProp(p.page)
    return prop && p.view?.shown.includes(prop.id) && isCounter(p.page, prop) ? prop : undefined
  })

  const canStart = computed(() => {
    const p = read()
    return !p.readonly && !p.selecting && !p.rec.done && !p.rec.parentId
  })
  const starting = ref<Id>()
  const startingKeyboard = ref(false)
  const emptyFields = computed(() => {
    const p = read()
    return canStart.value && p.view?.emptyCounters?.length
      ? emptyListCounters(p.page, p.view, p.rec)
      : []
  })

  function startCounter(id: Id, keyboard = false) {
    // A menu choice may arrive after a sync changed the available fields.
    if (emptyFields.value.some(p => p.id === id)) {
      starting.value = id
      startingKeyboard.value = keyboard
    }
  }
  function showEmpty(id: Id) {
    return starting.value === id && emptyFields.value.some(p => p.id === id)
  }
  function counterOpen(propId: Id | undefined, id: Id, open: boolean, source: 'inline' | 'stock') {
    if (!open && (!propId || starting.value === propId)) {
      starting.value = undefined
      startingKeyboard.value = false
    }
    if (source === 'inline') cb.onDueOpen(id, open)
    else cb.onStockOpen(id, open)
  }

  watch([() => read().rec.id, () => read().view?.id, canStart], () => {
    starting.value = undefined
    startingKeyboard.value = false
  })
  watch([() => read().page.props, () => read().view?.shown, () => read().page.stocks], () => {
    if (!starting.value) return
    const p = read()
    const prop = p.page.props.find(x => x.id === starting.value)
    if (!prop || !p.view?.shown.includes(prop.id) || !isListCounter(p.page, prop)) {
      starting.value = undefined
      startingKeyboard.value = false
    }
  })

  const hasQtyValue = computed(() => {
    if (!qtyProp.value) return false
    const value = read().rec.values[qtyProp.value.id]
    return typeof value === 'string' ? value.trim().length > 0 : hasValue(value)
  })
  const showQuantity = computed(() => !!qtyProp.value && (hasQtyValue.value || showEmpty(qtyProp.value.id)))
  const starters = computed(() => {
    const p = read()
    return canStart.value && p.view?.layout !== 'list' && (p.view?.layout !== 'calendar' || cb.isDesktop.value)
  })
  const primaryStock = computed(() => {
    const p = read()
    return p.page.stocks?.find(s => p.view?.shown.includes(s.amountProp)) ?? p.page.stocks?.[0]
  })
  const primaryStockShown = computed(() => primaryStock.value && (read().view?.shown ?? []).includes(primaryStock.value.amountProp))

  const stock = computed(() => {
    const p = read()
    const prop = p.page.props.find(x => x.type === 'number' && x.normProp && (p.view?.shown ?? []).includes(x.id)
      && !p.page.stocks?.some(s => s.amountProp === x.id))
    if (!prop) return null
    const value = p.rec.values[prop.id]
    if (typeof value !== 'number') return null
    const norm = p.rec.values[prop.normProp!]
    return { prop, value, norm: typeof norm === 'number' ? norm : null }
  })
  const configuredStocks = computed(() => {
    const p = read()
    return (p.page.stocks ?? []).filter((s) => {
      const prop = p.page.props.find(x => x.id === s.amountProp)
      return (p.view?.shown ?? []).includes(s.amountProp) && prop?.type === 'number' && prop.normProp === s.normProp
        && ((typeof p.rec.values[s.amountProp] === 'number' && Number.isFinite(p.rec.values[s.amountProp]))
          || showEmpty(s.amountProp))
    })
  })
  const hasStock = computed(() => !!stock.value || configuredStocks.value.length > 0)
  const inventory = computed(() => {
    const p = read()
    return isInventoryRecord(p.page, p.view, asListed(p.rec, data.leaving))
  })
  const showMark = computed(() => {
    if (inventory.value) return false
    const p = read()
    // A preview can tick ordinary rows, but without a purchase context it would not refill stock.
    if (p.inStockSection && !p.rec.parentId) return p.purchase && !p.readonly
    return !stock.value || (p.purchase && p.view?.stock?.mode === 'buy')
  })
  const showQtyChip = computed(() => !hasStock.value && (
    showQuantity.value
    || (starters.value && (!!qtyProp.value || !!primaryStockShown.value))
  ))

  /** Interactive properties shown on the right of the row */
  const right = computed(() => {
    const p = read()
    const shown = p.view?.shown ?? ['due']
    const out: { key: string, due?: boolean, prop?: PropDef }[] = []
    for (const key of shown) {
      if (key === 'due') {
        const due = p.rec.due
        if (!due || addDue.value) continue
        if (late.value || !p.day || due.time || due.repeat) out.push({ key, due: true })
        continue
      }
      if (key === 'note') continue
      // List quantities keep their own stepper even when an inventory field shares the row.
      if (key === qtyProp.value?.id && (p.view?.layout === 'list' || !hasStock.value || !hasValue(p.rec.values[key]))) continue
      const prop = p.page.props.find(x => x.id === key)
      if (!prop) continue
      if (prop.type === 'number' && (prop.normProp || isNorm(p.page, prop))) continue // shown via StockStepper
      if (isSystemPropType(prop.type)) {
        out.push({ key, prop })
        continue
      }
      const value = p.rec.values[key]
      if (prop.type === 'checkbox') {
        if (!p.readonly || value === true) out.push({ key, prop })
        continue
      }
      if (!hasValue(value)) {
        if (prop.type === 'number' && isCounter(p.page, prop)
          && (starters.value || showEmpty(key))) out.push({ key, prop })
        continue
      }
      if (prop.type === 'select') {
        if (key === p.view?.groupBy && !p.inStockSection) continue
        if (optionOf(prop, value)) out.push({ key, prop })
      } else {
        out.push({ key, prop })
      }
    }
    return out
  })

  /**
   * The record's text shows under the name, up to two lines and then «…» (main flow, item 12; Josh 28 Oct, 13, as in iOS
   * Mail and Telegram), its lines joined by a space: it replaces the note glyph of «Справа в строке», and the view can
   * still switch it off (v24 fixes, 14)
   */
  const noteLine = computed(() => {
    const p = read()
    return p.view?.noteOff ? '' : docText(bodyOf(p.rec), data.nameOf).split('\n').map(l => l.trim()).filter(Boolean).join(' ')
  })

  function step(by: number) {
    if (!stock.value) return
    const p = read()
    data.updateRecord(p.rec.id, { values: { ...p.rec.values, [stock.value.prop.id]: Math.max(0, stock.value.value + by) } })
  }

  function toggle() {
    if (!showMark.value) return
    const p = read()
    toggleRec(p.rec, { page: p.page, view: p.view, readonly: p.readonly, purchase: p.purchase })
  }

  const menu = computed(() => {
    const p = read()
    const tree = [
      ...(p.treeActions && p.nestUnder && data.canPlaceSubtree(p.rec.id, p.nestUnder.id) ? [{ label: `Вложить в «${p.nestUnder.text}»`, icon: 'i-lucide-indent-increase', onSelect: () => cb.onNest(p.nestUnder!) }] : []),
      ...(p.treeActions && p.rec.parentId ? [{ label: 'Вынести из подпунктов', icon: 'i-lucide-indent-decrease', onSelect: cb.onOutdent }] : [])
    ]
    const org = [
      { label: 'Открыть', icon: 'i-lucide-arrow-up-right', onSelect: cb.onOpen },
      ...(p.selectable && !p.readonly ? [{ label: 'Выбрать', icon: 'i-lucide-check-square', onSelect: cb.onSelect }] : []),
      actions.favoriteItem(() => read().rec),
      ...(p.rec.parentId ? [] : [{ label: 'Переместить на другую страницу', icon: 'i-lucide-folder-input', onSelect: () => actions.move([read().rec.id]) }])
    ]
    const tools = [
      ...(p.rec.parentId ? [] : [{ label: 'Сделать шаблоном', icon: 'cer:stamp', onSelect: () => templates.make(read().rec) }]),
      { label: 'Скопировать название', icon: 'i-lucide-copy', onSelect: () => actions.copy(read().rec) }
    ]
    return [
      ...(tree.length ? [tree] : []),
      org,
      tools,
      [{ label: 'Удалить', icon: 'i-lucide-trash-2', color: 'error' as const, onSelect: cb.onRemove }]
    ]
  })

  /** The same actions as the phone's «⋯» sheet, opened by a long press that lets go without moving */
  const sheet = computed<MenuItem[][]>(() => menu.value.map(g => g.map(i => ({ label: i.label, icon: i.icon, danger: 'color' in i, onSelect: i.onSelect }))))

  return {
    subs,
    subsDone,
    subsFolded,
    fresh,
    moving,
    addDue,
    qtyProp,
    starting,
    startingKeyboard,
    emptyFields,
    startCounter,
    counterOpen,
    showQuantity,
    primaryStock,
    right,
    stock,
    configuredStocks,
    hasStock,
    inventory,
    showMark,
    showQtyChip,
    noteLine,
    step,
    toggle,
    menu,
    sheet
  }
}

export type RecordRowMenu = ReturnType<typeof useRecordRowModel>['menu']['value']
