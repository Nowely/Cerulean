// Debounced body persistence, external doc reconciliation (diff-based ProseMirror patch),
// and visibilitychange/pagehide flush hooks for BodyEditor. Kept inside components/body/ so
// Tiptap/ProseMirror stays confined to the async BodyEditor chunk.
import { watch } from 'vue'
import type { Editor } from '@tiptap/core'
import type { Node as PMNode } from '@tiptap/pm/model'
import type { BodyDoc } from '~/domain/types'
import { isEmptyDoc, type BodyOwner } from '~/domain/body'
import { useDataStore } from '~/stores/data'

export interface BodyPersistenceContext {
  owner: () => BodyOwner
  doc: () => BodyDoc | null
  getEditor: () => Editor | undefined
}

export function useBodyPersistence(ctx: BodyPersistenceContext) {
  const data = useDataStore()

  /** What the store holds as far as this editor knows: a change from elsewhere (undo, another tab) is anything else */
  let stored = JSON.stringify(ctx.doc() ?? null)
  let pending = false
  let latestDirty: BodyDoc | null | undefined
  let timer: ReturnType<typeof setTimeout> | undefined

  function scheduleSave(ed?: Editor) {
    pending = true
    if (ed && !ed.isDestroyed) {
      const json = ed.getJSON() as BodyDoc
      latestDirty = isEmptyDoc(json) ? null : json
    }
    clearTimeout(timer)
    timer = setTimeout(flush, 400)
  }

  function flush() {
    clearTimeout(timer)
    timer = undefined
    if (!pending) return
    pending = false
    const ed = ctx.getEditor()
    let next: BodyDoc | null
    if (ed && !ed.isDestroyed) {
      const json = ed.getJSON() as BodyDoc
      next = isEmptyDoc(json) ? null : json
    } else if (latestDirty !== undefined) {
      next = latestDirty
    } else {
      return
    }
    latestDirty = undefined
    const text = JSON.stringify(next)
    if (text === stored) return
    stored = text
    data.setBody(ctx.owner(), next)
  }

  function markDirtyAndFlush() {
    pending = true
    flush()
  }

  /** Normalize baseline from Tiptap's schema defaults so read-only blurs never trigger spurious saves */
  function syncBaseline(ed: Editor) {
    if (!pending) {
      const json = ed.getJSON() as BodyDoc
      stored = JSON.stringify(isEmptyDoc(json) ? null : json)
    }
  }

  /**
   * A change from elsewhere («В заметку», another tab) replaces only what differs, so ↶ takes back just that and the caret
   * maps across it. `history: false` keeps it out of the editor's undo (the words a cut's «Отменить» puts back)
   */
  function takeIn(ed: Editor, doc: BodyDoc | null, history = true) {
    const { state } = ed
    let next: PMNode
    try {
      next = doc ? state.schema.nodeFromJSON(doc) : state.schema.topNodeType.createAndFill()!
    } catch {
      ed.chain().setMeta('addToHistory', history).setContent(doc ?? '', { emitUpdate: false }).run()
      return
    }
    const start = state.doc.content.findDiffStart(next.content)
    if (start === null) return
    let { a, b } = state.doc.content.findDiffEnd(next.content)!
    const overlap = start - Math.min(a, b)
    if (overlap > 0) {
      a += overlap
      b += overlap
    }
    ed.view.dispatch(state.tr.replace(start, a, next.slice(start, b)).setMeta('addToHistory', history).setMeta('preventUpdate', true))
  }

  function restoreWithoutHistory(ed: Editor | undefined, owner: BodyOwner, doc: BodyDoc) {
    if (ed && !ed.isDestroyed) {
      takeIn(ed, doc, false)
      stored = JSON.stringify(doc)
    }
    data.setBody(owner, doc)
  }

  watch(ctx.doc, (doc) => {
    const text = JSON.stringify(doc ?? null)
    if (text === stored || pending) return
    const ed = ctx.getEditor()
    if (!ed || ed.isDestroyed || ed.view.composing) return
    stored = text
    takeIn(ed, doc ?? null)
  })

  function onHide() {
    if (document.visibilityState === 'hidden') flush()
  }
  function onPageHide() {
    flush()
  }

  function attach() {
    document.addEventListener('visibilitychange', onHide)
    window.addEventListener('pagehide', onPageHide)
  }

  function detach() {
    document.removeEventListener('visibilitychange', onHide)
    window.removeEventListener('pagehide', onPageHide)
  }

  return {
    isPending: () => pending,
    scheduleSave,
    flush,
    markDirtyAndFlush,
    syncBaseline,
    restoreWithoutHistory,
    attach,
    detach
  }
}
