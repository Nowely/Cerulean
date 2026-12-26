// Actions on records with the one-tap fix: deleting shows a toast with «Отменить»
import type { Id, Rec } from '~/domain/types'
import { useDataStore, type MovePlan } from '~/stores/data'
import { useShareStore } from '~/stores/share'
import { useUiStore } from '~/stores/ui'
import { useJournalStore, type Choice } from '~/stores/journal'
import { clip, count, into, RECORD_FORMS } from '~/domain/text'
import { bodyMarkdown, bodyOf } from '~/domain/body'
import { useNotify } from './useNotify'

export function useRecordActions() {
  const data = useDataStore()
  const share = useShareStore()
  const ui = useUiStore()
  const journal = useJournalStore()
  const notify = useNotify()

  function isWritableRecord(id: Id): boolean {
    const rec = data.records[id]
    return Boolean(rec && !rec.deletedAt && !share.isReadonly(rec.pageId))
  }

  async function runUndo(undo: () => Promise<boolean>, attempted?: Promise<boolean>) {
    try {
      if (!await (attempted ?? undo()) && !ui.notice) notify('Не всё удалось отменить. Есть новые правки')
    } catch {
      if (!ui.notice) notify('Не удалось отменить', { label: 'Повторить', run: () => runUndo(undo) })
    }
  }

  function undoNotice(title: string, undo: () => Promise<boolean>) {
    return notify(title, { label: 'Отменить', run: () => runUndo(undo) })
  }

  async function applyPropertyChange<T>(write: Promise<T | null>) {
    try {
      const done = await write
      if (done) return done
      if (data.unsaved) return // NoticeSlot already offers retry or export for the draft.
      notify(Object.keys(data.waiting).length
        ? 'Обновите запись или перезагрузите страницу и повторите действие'
        : 'Данные изменились. Обновите страницу и повторите действие')
    } catch {
      notify('Не удалось изменить свойство. Попробуйте ещё раз')
    }
  }

  function remove(ids: Id[]) {
    const list = [...new Set(ids)].filter(isWritableRecord)
    if (!list.length) return
    const { total, trashed } = data.recordScope(list)
    const removed = total - trashed
    const undo = data.removeRecords(list)
    undoNotice(removed === 1 ? 'Запись в корзине' : `${count(removed, RECORD_FORMS)} в корзине`, undo)
  }

  async function applyMove(move: ReturnType<typeof data.prepareMove>, plan: MovePlan | undefined) {
    let result
    try {
      result = await move.run(plan)
    } catch {
      notify('Не удалось переместить. Попробуйте ещё раз')
      return 'error' as const
    }
    if (typeof result !== 'string') return result
    if (result === 'missing') notify('Не удалось переместить: страница не найдена.')
    if (result === 'schema') notify('Страница изменилась. Выберите её заново')
    if (result === 'replaced') notify('Данные изменились. Обновите страницу')
    if (result === 'stale') notify(move.total === 1 ? 'Запись изменилась. Проверьте выбор' : 'Записи изменились. Проверьте выбор')
    return result
  }

  function moveNotice(title: string, result: { conflicts: Set<string>, undo: () => Promise<boolean> }) {
    const [field] = result.conflicts
    if (field) {
      const subject = result.conflicts.size === 1 ? `«${clip(field, 16)}»` : 'Спорные поля'
      title = `${subject} — значения новой страницы. Исходные сохранены`
    }
    undoNotice(title, result.undo)
  }

  function prepareInboxMove(id: Id) {
    const move = data.prepareMove({ inbox: id })
    return async (choice: Choice) => {
      const result = await applyMove(move, journal.planTarget(choice))
      if (!result || typeof result === 'string') return undefined
      moveNotice(`Перемещено ${into(data.pageLabel(result.page))}`, result)
      return result
    }
  }

  function prepareTriage(ids: Id[]) {
    const move = data.prepareMove(ids.filter(isWritableRecord))
    return async (choices: Map<Id, Id>): Promise<'moved' | 'stale' | 'retry'> => {
      const result = await applyMove(move, choices)
      if (result && typeof result !== 'string') {
        moveNotice(`Разобрано: ${count(result.roots, RECORD_FORMS)}`, result)
        return 'moved'
      }
      return result === 'stale' || result === 'replaced' ? 'stale' : 'retry'
    }
  }

  /** «Переместить»: only the chosen records and their subitems move. */
  function move(ids: Id[], opts?: { onMoved?: () => void }) {
    const list = [...new Set(ids)].filter(isWritableRecord)
    const first = list.length ? data.records[list[0]!] : undefined
    if (!first) return
    const allSamePage = list.every(id => data.records[id]?.pageId === first.pageId)
    const prepared = data.prepareMove(list)
    const { total, trashed } = prepared
    if (!total) return
    const summary = total === 1 ? first.text : count(total, RECORD_FORMS)
    ui.pick({
      title: 'Переместить',
      subtitle: trashed ? `${summary}, из них ${trashed} в корзине` : summary,
      current: allSamePage ? first.pageId : undefined,
      run: async (choice) => {
        const result = await applyMove(prepared, journal.planTarget(choice))
        if (!result || typeof result === 'string') return
        const { moved, page } = result
        opts?.onMoved?.()
        // «Молоко → Задачи», «3 записи → Задачи»: the bare place name, no «в» (v22, N12)
        const what = moved === 1 && list.length === 1 ? summary : count(moved, RECORD_FORMS)
        moveNotice(`${what} → ${data.pageLabel(page)}`, result)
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

  function favoriteItem(getRecord: () => Rec) {
    return {
      label: getRecord().favorite === null ? 'Добавить в избранное' : 'Убрать из избранного',
      icon: 'i-lucide-star',
      onSelect() {
        const rec = getRecord()
        data.toggleFavorite({ kind: 'record', id: rec.id })
        notify(rec.favorite === null ? 'Убрано из избранного' : 'Добавлено в избранное', undefined, 3000)
      }
    }
  }

  return { remove, move, prepareInboxMove, prepareTriage, copy, copyAsText, favoriteItem, undoNotice, runUndo, applyPropertyChange }
}
