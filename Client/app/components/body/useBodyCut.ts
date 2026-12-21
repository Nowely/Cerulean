// Selection-to-subitem / selection-to-record cut flow and coordinated toast/Ctrl-Z undo for BodyEditor.
// Kept inside components/body/ so Tiptap/ProseMirror stays confined to the async BodyEditor chunk.
import { nextTick, watch } from 'vue'
import type { Editor } from '@tiptap/core'
import type { Node as PMNode } from '@tiptap/pm/model'
import { TextSelection } from '@tiptap/pm/state'
import type { BodyDoc } from '~/domain/types'
import { closeUp, subText, type BodyOwner } from '~/domain/body'
import { useDataStore } from '~/stores/data'
import { useUiStore } from '~/stores/ui'
import { useNotify } from '~/composables/useNotify'

export interface BodyCutContext {
  owner: () => BodyOwner
  getEditor: () => Editor | undefined
  isPending: () => boolean
  flush: () => void
  markDirtyAndFlush: () => void
  restoreWithoutHistory: (ed: Editor | undefined, owner: BodyOwner, doc: BodyDoc) => void
  settleSoon: () => void
  refresh: () => void
}

export function useBodyCut(ctx: BodyCutContext) {
  const data = useDataStore()
  const ui = useUiStore()
  const notify = useNotify()

  /**
   * The last cut: ↶ and Ctrl Z undo it whole, as the notice's «Отменить», only while that notice shows, the row is as the
   * cut made it and the text as the cut left it. After that the cut is final, and ↶ goes on to earlier edits of the text,
   * never deleting the row
   */
  let lastCut: { doc: PMNode, notice: number, rec: string, as: string, undo: () => void } | null = null

  function recordDepth(id: string): number {
    let d = 0
    const seen = new Set<string>([id])
    let p = data.records[id]?.parentId ?? null
    while (p && !seen.has(p)) {
      seen.add(p)
      d++
      p = data.records[p]?.parentId ?? null
    }
    return d
  }

  /**
   * The selected words leave their line (v23, A6, S1): the line closes up (a whole sentence takes its full stop, no space
   * before punctuation, a line left empty goes) and the caret stays where the words were. Returns the words as a row
   * names them and the body before the cut, for the undo; null when nothing is selected
   */
  function cutSelection(): { text: string, before: BodyDoc } | null {
    const ed = ctx.getEditor()
    if (!ed) return null
    const { state } = ed
    const sel = state.selection
    const $from = sel.$from
    if (sel.empty || !$from.parent.isTextblock) return null
    const start = $from.start()
    const end = $from.end()
    const from = sel.from
    const to = Math.min(sel.to, end)
    const words = state.doc.textBetween(from, to, ' ', n => n.type.name === 'mention' ? data.nameOf(String(n.attrs.id), n.attrs.label) : '')
    const text = subText(words)
    if (!text) return null
    const leaf = () => '￼'
    const c = closeUp(state.doc.textBetween(start, from, '', leaf), state.doc.textBetween(to, end, '', leaf))
    if (ctx.isPending()) ctx.flush()
    const before = ed.getJSON() as BodyDoc
    const tr = state.tr
    const a = from - c.cutBefore
    if (c.join) tr.insertText(c.join, a, to + c.cutAfter)
    else tr.delete(a, to + c.cutAfter)
    let caret = a + c.join.length
    if (c.capital) {
      const ch = tr.doc.textBetween(caret, caret + 1)
      if (ch && ch !== ch.toUpperCase()) tr.insertText(ch.toUpperCase(), caret, caret + 1)
    }
    // A line left empty goes, with the list item or quote that held only it (never a required toggle summary)
    const $a = tr.doc.resolve(Math.min(caret, tr.doc.content.size))
    if ($a.parent.isTextblock && !$a.parent.content.size && $a.parent.type.name !== 'detailsSummary') {
      let d = $a.depth
      while (d > 1 && $a.node(d - 1).childCount === 1) d--
      if (d > 1 || tr.doc.childCount > 1) {
        const at = $a.before(d)
        tr.delete(at, $a.after(d))
        caret = Math.max(0, at - 1)
      }
    }
    tr.setSelection(TextSelection.near(tr.doc.resolve(Math.min(caret, tr.doc.content.size))))
    // Not a step of the editor's undo: the words went to a row, and only the cut's own undo brings them back with it gone
    tr.setMeta('addToHistory', false)
    ed.view.dispatch(tr)
    ctx.markDirtyAndFlush()
    return { text, before }
  }

  /**
   * The ring of the selection face. On a record «Сделать подпунктом» (v23): the words become the record's last subitem.
   * On a page note «Сделать записью» (v24, И9): they become the newest record of the page, in its first view, with no
   * group and no date (reading dates is Авто's job). Both are medium: the toast puts the words back and takes the row away
   */
  function toSub() {
    const owner = { ...ctx.owner() }
    const rec = owner.kind === 'record' ? data.records[owner.id] : undefined
    const page = owner.kind === 'page' ? data.pages[owner.id] : undefined
    if ((!rec && !page) || (rec && recordDepth(rec.id) >= 2)) return
    const cut = cutSelection()
    if (!cut) return
    const made = data.addRecord({ pageId: rec?.pageId ?? owner.id, parentId: rec?.id ?? null, text: cut.text }, 'inline')
    if (rec) {
      const host = data.pages[rec.pageId]
      if (host && host.kind === 'page' && !host.hasSubitems) data.updatePage(host.id, { hasSubitems: true })
    }
    if (page) ui.firstView = page.id
    // The new row scrolls into view as it mounts; the edges settle after that
    void nextTick(ctx.settleSoon)
    const expectedDoc = ctx.getEditor()!.state.doc
    const expectedRec = JSON.stringify(data.records[made.id])
    const undo = () => {
      lastCut = null
      const ed = ctx.getEditor()
      const docIntact = !ed || ed.isDestroyed || ed.state.doc.eq(expectedDoc)
      const recIntact = JSON.stringify(data.records[made.id]) === expectedRec
      if (!docIntact || !recIntact) {
        notify('Нельзя отменить — текст уже изменился', undefined, 3000)
        return
      }
      data.purgeRecords([made.id])
      // The words come back outside the editor's undo, as they left: ↶ never cuts them again with no row to hold them
      ctx.restoreWithoutHistory(ed, owner, cut.before)
    }
    const id = notify(rec ? 'Строка стала подпунктом' : 'Строка стала записью', { label: 'Отменить', run: undo })
    // Keep immediate undo, but yield its slot to «Повторить» if either half of the cut was refused.
    void data.flush().then(() => {
      if (ui.notice?.id === id && data.unsaved && data.writeFailed?.ids.some(key => key === made.id || key === owner.id)) ui.notice = null
    })
    lastCut = {
      doc: expectedDoc,
      notice: id,
      rec: made.id,
      as: expectedRec,
      undo: () => {
        if (ui.notice?.id === id) ui.notice = null
        undo()
      }
    }
    ctx.refresh()
  }

  const cutLive = () => {
    const ed = ctx.getEditor()
    return !!lastCut && ui.notice?.id === lastCut.notice && JSON.stringify(data.records[lastCut.rec]) === lastCut.as
      && !!ed && ed.state.doc.eq(lastCut.doc)
  }

  // ↶ goes off with the notice
  watch(() => ui.notice?.id, () => {
    if (lastCut && !cutLive()) lastCut = null
    ctx.refresh()
  })

  function undoCut() {
    if (!cutLive()) return false
    lastCut!.undo()
    return true
  }

  return {
    recordDepth,
    toSub,
    cutLive,
    undoCut
  }
}
