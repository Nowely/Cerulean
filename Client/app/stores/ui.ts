// Overlays any screen can ask for: choosing a page, confirming a deletion
import { defineStore } from 'pinia'
import { ref, shallowRef } from 'vue'
import type { UpdateDraft } from '~/composables/useAppUpdate'
import type { Id } from '~/domain/types'

export type PageChoice = { pageId: Id } | { newPage: string }

/**
 * The one page picker («Ещё…», «Переместить», «Не туда», the composer chip). Its title says what happens
 * («Куда положить», «Куда записать», «Переместить») with the record under it.
 */
export interface Picker {
  title: string
  /** The record text under the title */
  subtitle?: string
  /** The page the records are on now: marked with a check once in its section; tapping it closes the picker */
  current?: Id
  /** Desktop: the button it opens at, as a popover (without one, a dialog). By default the one that was just pressed */
  anchor?: HTMLElement | null
  run: (choice: PageChoice) => Promise<void>
}

/** The one notice: an inverted line with at most one action (useNotify) */
export interface Notice {
  id: number
  title: string
  action?: { label: string, run: () => void }
  /** How long it stays while nothing holds it: 8 s with «Отменить» (deletions and moves), else 5 s */
  duration: number
}

/** Where the last press landed, so a picker opens at the button that asked for it */
let pressed: Element | null = null
if (typeof document !== 'undefined') {
  document.addEventListener('pointerdown', (e) => {
    pressed = e.target instanceof Element ? e.target : null
  }, true)
}

/**
 * The button a picker was asked from: the one just pressed while it is still on screen, else the focused one
 * (a menu item is gone by then, and focus is back on the menu's own button)
 */
function anchorNow(): HTMLElement | null {
  if (typeof document === 'undefined') return null
  const hit = pressed?.isConnected ? pressed.closest<HTMLElement>('button, a, [role="button"]') : null
  if (hit) return hit
  const focused = document.activeElement
  return focused instanceof HTMLElement && focused !== document.body ? focused : null
}

export interface Confirm {
  title: string
  text: string
  action: string
  run: () => void
}

export const useUiStore = defineStore('ui', () => {
  const picker = ref<Picker | null>(null)
  const confirming = ref<Confirm | null>(null)
  /** A page created with «+»: its title takes focus as soon as it is on screen */
  const focusTitle = ref<Id | null>(null)
  /** «Значок и цвет» from a menu: the page opens its icon picker */
  const openGlyph = ref<Id | null>(null)
  /** «Заметка к странице» from a menu: the page draws its note with the caret at the end (v23) */
  const focusNote = ref<Id | null>(null)
  /** «Сделать записью» on a page note (v24): the page shows its first view, where the new record is */
  const firstView = ref<Id | null>(null)
  /** A section whose name becomes a field («Новая секция», «Переименовать»), wherever its caption is on screen */
  const renameSection = ref<Id | null>(null)
  /** «Записать «гараж»» in Поиск: Главная's composer sends it as typed */
  const outbox = ref<string | null>(null)
  /** The notice on screen; a new one replaces it (useNotify) */
  const notice = shallowRef<Notice | null>(null)
  /**
   * Главная's cards that just got a record from the field (main flow, item 9): the moment, so the card's fresh tint
   * (4 s, then a 1 s fade) starts again on every send
   */
  const freshPages = ref<Record<Id, number>>({})
  /**
   * The place picked by hand in Главная's field (Josh 28 Oct, 3): it stays after a send and when Главная is opened again,
   * until the person picks another one. Null: Входящие, or Авто with a model. A reload starts it over (Josh, 12:45Z)
   */
  const homePlace = ref<Id | null>(null)
  const homeDraft = shallowRef<UpdateDraft | null>(null)

  return {
    picker,
    confirming,
    focusTitle,
    openGlyph,
    focusNote,
    firstView,
    renameSection,
    outbox,
    notice,
    freshPages,
    homePlace,
    homeDraft,
    pick: (p: Picker) => {
      picker.value = { ...p, anchor: p.anchor === undefined ? anchorNow() : p.anchor }
    },
    confirm: (c: Confirm) => { confirming.value = c }
  }
})
