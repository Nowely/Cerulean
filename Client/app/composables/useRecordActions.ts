// Actions on records with the one-tap fix: deleting shows a toast with «Отменить»
import type { Id, Rec } from '~/domain/types'
import { useDataStore } from '~/stores/data'
import { useUiStore } from '~/stores/ui'
import { useJournalStore, type Choice } from '~/stores/journal'
import { count, RECORD_FORMS } from '~/domain/text'
import { bodyMarkdown, bodyOf } from '~/domain/body'
import { useNotify } from './useNotify'

export function useRecordActions() {
  const data = useDataStore()
  const ui = useUiStore()
  const journal = useJournalStore()
  const notify = useNotify()

  function remove(ids: Id[]) {
    const list = [...new Set(ids)].filter(id => data.records[id] && !data.records[id]?.deletedAt)
    if (!list.length) return
    data.removeRecords(list)
    notify(list.length === 1 ? 'Запись в корзине' : `${count(list.length, RECORD_FORMS)} в корзине`, { label: 'Отменить', run: () => data.restoreRecords(list) })
  }

  /** «Переместить»: pick a page; a record waiting in Входящие also settles its Уточнение in Журнал */
  function move(ids: Id[], opts?: { onMoved?: () => void }) {
    const list = [...new Set(ids)].filter(id => data.records[id] && !data.records[id]?.deletedAt)
    const first = list.length ? data.records[list[0]!] : undefined
    if (!first) return
    const allSamePage = list.every(id => data.records[id]?.pageId === first.pageId)
    // Skip descendants already covered by a selected ancestor so clarify loop never detaches subitems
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
    ui.pick({
      title: 'Переместить',
      subtitle: list.length === 1 ? first.text : count(list.length, RECORD_FORMS),
      current: allSamePage ? first.pageId : undefined,
      run: (choice) => {
        const plan = journal.planMove(roots, choice, true)
        if (!plan.ok) {
          journal.moveRefused(plan.reason)
          return
        }
        const { result, undo } = journal.undoable(journal.clarificationIds(roots, true), () => {
          const target = journal.commitTarget(plan.target)
          let movedCount = 0
          for (const id of roots) {
            if (data.records[id]?.tags.includes('clarify') && data.records[id]?.pageId !== target.id) {
              journal.chooseForRecord(id, { pageId: target.id })
              movedCount++
            }
          }
          const toMove = roots.filter(id => data.records[id]?.pageId !== target.id)
          if (toMove.length) {
            const moved = data.moveRecords(toMove, target.id)
            if (!moved.ok) {
              journal.moveRefused(moved.reason)
              return null
            }
            movedCount += toMove.length
          }
          return movedCount ? { target, movedCount } : null
        })
        if (result) {
          opts?.onMoved?.()
          // «Молоко → Задачи», «3 записи → Задачи»: the bare place name, no «в» (v22, N12)
          notify(`${list.length === 1 ? first.text : count(list.length, RECORD_FORMS)} → ${result.target.title || 'Без названия'}`, { label: 'Отменить', run: undo })
        }
      }
    })
  }

  /** A choice on a row of Входящие: the record moves and its Уточнение in Журнал settles; «Отменить» puts both back */
  function place(rec: Rec, choice: Choice) {
    const from = rec.pageId
    const { result: page, undo } = journal.undoable(journal.clarificationIds([rec.id]), () => journal.chooseForRecord(rec.id, choice))
    if (page && page.id !== from) notify(`${rec.text} → ${page.title || 'Без названия'}`, { label: 'Отменить', run: undo })
  }

  async function copy(rec: Rec) {
    try {
      await navigator.clipboard.writeText(rec.text)
      notify('Текст скопирован', undefined, 3000)
    } catch {
      notify('Не удалось скопировать', undefined, 3000)
    }
  }

  /** «Скопировать как текст» of a record page: its name, its body as Markdown and its subitems */
  async function copyAsText(rec: Rec) {
    const subs = data.subitemsOf(rec.id).map(s => `- [${s.done ? 'x' : ' '}] ${s.text}`).join('\n')
    const text = [rec.text, bodyMarkdown(bodyOf(rec), data.nameOf), subs].filter(Boolean).join('\n\n')
    try {
      await navigator.clipboard.writeText(text)
      notify('Запись скопирована как текст', undefined, 3000)
    } catch {
      notify('Не удалось скопировать', undefined, 3000)
    }
  }

  function favorite(rec: Rec) {
    data.toggleFavorite({ kind: 'record', id: rec.id })
    notify(rec.favorite === null ? 'Убрано из избранного' : 'Добавлено в избранное', undefined, 3000)
  }

  return { remove, move, place, copy, copyAsText, favorite }
}
