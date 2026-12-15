// Actions on records with the one-tap fix: deleting shows a toast with «Отменить»
import type { Id, Rec } from '~/domain/types'
import { useDataStore } from '~/stores/data'
import { useUiStore } from '~/stores/ui'
import { useJournalStore } from '~/stores/journal'
import { count, RECORD_FORMS } from '~/domain/text'
import { bodyMarkdown, bodyOf } from '~/domain/body'
import { useNotify } from './useNotify'

export function useRecordActions() {
  const data = useDataStore()
  const ui = useUiStore()
  const journal = useJournalStore()
  const notify = useNotify()

  function undoNotice(title: string, undo: () => Promise<boolean>) {
    const run = async () => {
      try {
        if (!await undo() && !ui.notice) notify('Не всё удалось отменить. Есть новые правки')
      } catch {
        if (!ui.notice) notify('Не удалось отменить', { label: 'Повторить', run })
      }
    }
    notify(title, { label: 'Отменить', run })
  }

  function remove(ids: Id[]) {
    const list = [...new Set(ids)].filter(id => data.records[id] && !data.records[id]?.deletedAt)
    if (!list.length) return
    const { total, trashed } = data.recordScope(list)
    const removed = total - trashed
    const undo = data.removeRecords(list)
    undoNotice(removed === 1 ? 'Запись в корзине' : `${count(removed, RECORD_FORMS)} в корзине`, undo)
  }

  /** «Переместить»: only the chosen records and their subitems move. */
  function move(ids: Id[], opts?: { onMoved?: () => void }) {
    const list = [...new Set(ids)].filter(id => data.records[id] && !data.records[id]?.deletedAt)
    const first = list.length ? data.records[list[0]!] : undefined
    if (!first) return
    const allSamePage = list.every(id => data.records[id]?.pageId === first.pageId)
    // Skip descendants already covered by a selected ancestor so moves never detach subitems
    const picked = new Set(list)
    const roots = list.filter((id) => {
      let p = data.records[id]?.parentId ?? null
      const seen = new Set<Id>([id])
      while (p && !seen.has(p)) {
        seen.add(p)
        if (picked.has(p)) return false
        p = data.records[p]?.parentId ?? null
      }
      return true
    })
    const { total, trashed } = data.recordScope(roots)
    const summary = total === 1 ? first.text : count(total, RECORD_FORMS)
    ui.pick({
      title: 'Переместить',
      subtitle: trashed ? `${summary}, из них ${trashed} в корзине` : summary,
      current: allSamePage ? first.pageId : undefined,
      run: (choice) => {
        const plan = journal.planMove(roots, choice)
        if (!plan.ok) {
          journal.moveRefused()
          return
        }
        const target = journal.commitTarget(plan.target)
        const toMove = roots.filter(id => data.records[id]?.pageId !== target.id)
        if (!toMove.length) return
        const moved = data.recordScope(toMove).total
        const undo = data.moveSelected(toMove, target, plan.target.create)
        if (!undo) return journal.moveRefused()
        opts?.onMoved?.()
        // «Молоко → Задачи», «3 записи → Задачи»: the bare place name, no «в» (v22, N12)
        const what = moved === 1 && list.length === 1 ? first.text : count(moved, RECORD_FORMS)
        undoNotice(`${what} → ${target.title || 'Без названия'}`, undo)
      }
    })
  }

  async function copyText(text: string, success: string) {
    try {
      await navigator.clipboard.writeText(text)
      notify(success, undefined, 3000)
    } catch {
      notify('Не удалось скопировать', undefined, 3000)
    }
  }

  function copy(rec: Rec) {
    return copyText(rec.text, 'Название скопировано')
  }

  /** Only the record's own note and its direct children's checklist belong in the text. */
  function copyAsText(rec: Rec) {
    const subs = data.subitemsOf(rec.id).map(s => `- [${s.done ? 'x' : ' '}] ${s.text}`).join('\n')
    const text = [rec.text, bodyMarkdown(bodyOf(rec), data.nameOf), subs].filter(Boolean).join('\n\n')
    return copyText(text, 'Текст записи скопирован')
  }

  function favorite(rec: Rec) {
    data.toggleFavorite({ kind: 'record', id: rec.id })
    notify(rec.favorite === null ? 'Убрано из избранного' : 'Добавлено в избранное', undefined, 3000)
  }

  return { remove, move, copy, copyAsText, favorite, undoNotice }
}
