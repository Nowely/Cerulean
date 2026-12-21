// Reactive row view-model for RecordRow: inline property resolution, stock/counter starter
// state machine, completion toggle, note preview, and context/sheet action menu items.
import { computed, ref, watch, type FunctionalComponent, type Ref } from 'vue'
import type { Id, Page, PropDef, Rec, ViewDef } from '~/domain/types'
import { useDataStore } from '~/stores/data'
import { useToday } from '~/composables/useNow'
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
  readonly rec: Rec
  readonly page: Page
  readonly view?: ViewDef
  readonly readonly?: boolean
  readonly selectable?: boolean
  readonly selecting?: boolean
  readonly day?: boolean
  readonly tint?: boolean
  readonly treeActions?: boolean
  readonly nestUnder?: Rec
  readonly purchase?: boolean
  readonly inStockSection?: boolean
  readonly showDuePicker?: boolean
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

export function useRecordRowModel(props: RecordRowModelInput, cb: RecordRowModelCallbacks) {
  const data = useDataStore()
  const today = useToday()
  const actions = useRecordActions()
  const templates = useTemplates()
  const toggleRec = useToggleDone()

  const subs = computed(() => data.subitemsOf(props.rec.id))
  const subsDone = computed(() => subs.value.filter(s => s.done).length)
  const subsFolded = computed(() => data.settings.folded.includes(`record:${props.rec.id}`))
  // The rows of the latest send carry the fresh tint, which fades by itself (fresh-tint); nothing says «только что».
  // «Быстрый старт» was made by the first run, not written, so it never lights up
  const fresh = computed(() => (props.tint || (!props.rec.seed && Date.now() - props.rec.addedAt < 5000)) && !props.rec.done)
  const late = computed(() => !props.rec.done && isOverdue(props.rec.due, today.value))
  const inbox = computed(() => props.page.kind === 'inbox')
  const moving = computed(() => inbox.value && !props.rec.done && !props.readonly && !props.selecting)
  const inboxDue = computed(() => moving.value && props.view?.layout === 'list' && props.view.shown.includes('due'))
  const addDue = computed(() => inboxDue.value || (props.showDuePicker && !props.readonly && !props.selecting && (props.view?.shown ?? ['due']).includes('due')))

  const qtyProp = computed(() => {
    const prop = quantityProp(props.page)
    return prop && props.view?.shown.includes(prop.id) && isCounter(props.page, prop) ? prop : undefined
  })

  const canStart = computed(() => !props.readonly && !props.selecting && !props.rec.done && !props.rec.parentId)
  const starting = ref<Id>()
  const startingKeyboard = ref(false)
  const emptyFields = computed(() => canStart.value && props.view?.emptyCounters?.length
    ? emptyListCounters(props.page, props.view, props.rec)
    : [])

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

  watch([() => props.rec.id, () => props.view?.id, canStart], () => {
    starting.value = undefined
    startingKeyboard.value = false
  })
  watch([() => props.page.props, () => props.view?.shown, () => props.page.stocks], () => {
    if (!starting.value) return
    const prop = props.page.props.find(x => x.id === starting.value)
    if (!prop || !props.view?.shown.includes(prop.id) || !isListCounter(props.page, prop)) {
      starting.value = undefined
      startingKeyboard.value = false
    }
  })

  const hasQtyValue = computed(() => {
    if (!qtyProp.value) return false
    const value = props.rec.values[qtyProp.value.id]
    return typeof value === 'string' ? value.trim().length > 0 : hasValue(value)
  })
  const showQuantity = computed(() => !!qtyProp.value && (hasQtyValue.value || showEmpty(qtyProp.value.id)))
  const starters = computed(() => canStart.value && props.view?.layout !== 'list' && (props.view?.layout !== 'calendar' || cb.isDesktop.value))
  const primaryStock = computed(() => props.page.stocks?.find(s => props.view?.shown.includes(s.amountProp)) ?? props.page.stocks?.[0])
  const primaryStockShown = computed(() => primaryStock.value && (props.view?.shown ?? []).includes(primaryStock.value.amountProp))

  const stock = computed(() => {
    const prop = props.page.props.find(x => x.type === 'number' && x.normProp && (props.view?.shown ?? []).includes(x.id)
      && !props.page.stocks?.some(s => s.amountProp === x.id))
    if (!prop) return null
    const value = props.rec.values[prop.id]
    if (typeof value !== 'number') return null
    const norm = props.rec.values[prop.normProp!]
    return { prop, value, norm: typeof norm === 'number' ? norm : null }
  })
  const configuredStocks = computed(() => (props.page.stocks ?? []).filter((s) => {
    const prop = props.page.props.find(x => x.id === s.amountProp)
    return (props.view?.shown ?? []).includes(s.amountProp) && prop?.type === 'number' && prop.normProp === s.normProp
      && ((typeof props.rec.values[s.amountProp] === 'number' && Number.isFinite(props.rec.values[s.amountProp]))
        || showEmpty(s.amountProp))
  }))
  const hasStock = computed(() => !!stock.value || configuredStocks.value.length > 0)
  const inventory = computed(() => isInventoryRecord(props.page, props.view, asListed(props.rec, data.leaving)))
  const showMark = computed(() => {
    if (inventory.value) return false
    // A preview can tick ordinary rows, but without a purchase context it would not refill stock.
    if (props.inStockSection && !props.rec.parentId) return props.purchase && !props.readonly
    return !stock.value || (props.purchase && props.view?.stock?.mode === 'buy')
  })
  const showQtyChip = computed(() => !hasStock.value && (
    showQuantity.value
    || (starters.value && (!!qtyProp.value || !!primaryStockShown.value))
  ))

  /** Interactive properties shown on the right of the row */
  const right = computed(() => {
    const shown = props.view?.shown ?? ['due']
    const out: { key: string, due?: boolean, prop?: PropDef }[] = []
    for (const key of shown) {
      if (key === 'due') {
        const due = props.rec.due
        if (!due || addDue.value) continue
        if (late.value || !props.day || due.time || due.repeat) out.push({ key, due: true })
        continue
      }
      if (key === 'note') continue
      // List quantities keep their own stepper even when an inventory field shares the row.
      if (key === qtyProp.value?.id && (props.view?.layout === 'list' || !hasStock.value || !hasValue(props.rec.values[key]))) continue
      const prop = props.page.props.find(x => x.id === key)
      if (!prop) continue
      if (prop.type === 'number' && (prop.normProp || isNorm(props.page, prop))) continue // shown via StockStepper
      if (isSystemPropType(prop.type)) {
        out.push({ key, prop })
        continue
      }
      const value = props.rec.values[key]
      if (prop.type === 'checkbox') {
        if (!props.readonly || value === true) out.push({ key, prop })
        continue
      }
      if (!hasValue(value)) {
        if (prop.type === 'number' && isCounter(props.page, prop)
          && (starters.value || showEmpty(key))) out.push({ key, prop })
        continue
      }
      if (prop.type === 'select') {
        if (key === props.view?.groupBy && !props.inStockSection) continue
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
  const noteLine = computed(() => props.view?.noteOff ? '' : docText(bodyOf(props.rec), data.nameOf).split('\n').map(l => l.trim()).filter(Boolean).join(' '))

  function step(by: number) {
    if (!stock.value) return
    data.updateRecord(props.rec.id, { values: { ...props.rec.values, [stock.value.prop.id]: Math.max(0, stock.value.value + by) } })
  }

  function toggle() {
    if (!showMark.value) return
    toggleRec(props.rec, { page: props.page, view: props.view, readonly: props.readonly, purchase: props.purchase })
  }

  const menu = computed(() => {
    const tree = [
      ...(props.treeActions && props.nestUnder && data.canPlaceSubtree(props.rec.id, props.nestUnder.id) ? [{ label: `Вложить в «${props.nestUnder.text}»`, icon: 'i-lucide-indent-increase', onSelect: () => cb.onNest(props.nestUnder!) }] : []),
      ...(props.treeActions && props.rec.parentId ? [{ label: 'Вынести из подпунктов', icon: 'i-lucide-indent-decrease', onSelect: cb.onOutdent }] : [])
    ]
    const org = [
      { label: 'Открыть', icon: 'i-lucide-arrow-up-right', onSelect: cb.onOpen },
      ...(props.selectable && !props.readonly ? [{ label: 'Выбрать', icon: 'i-lucide-check-square', onSelect: cb.onSelect }] : []),
      actions.favoriteItem(() => props.rec),
      ...(props.rec.parentId ? [] : [{ label: 'Переместить на другую страницу', icon: 'i-lucide-folder-input', onSelect: () => actions.move([props.rec.id]) }])
    ]
    const tools = [
      ...(props.rec.parentId ? [] : [{ label: 'Сделать шаблоном', icon: 'cer:stamp', onSelect: () => templates.make(props.rec) }]),
      { label: 'Скопировать название', icon: 'i-lucide-copy', onSelect: () => actions.copy(props.rec) }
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
