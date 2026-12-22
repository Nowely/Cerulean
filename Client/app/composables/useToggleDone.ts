// Shared record completion toggle with consistent stock-norm, conflict, and recurring-reschedule notifications.
import type { Page, Rec, ViewDef } from '~/domain/types'
import { useDataStore } from '~/stores/data'
import { useShareStore } from '~/stores/share'
import { useUiStore } from '~/stores/ui'
import { formatDue } from '~/domain/dates'
import { useNotify } from './useNotify'
import { useRecordActions } from './useRecordActions'

// A second tap can come from another view of the same record.
const repeatNotices = new WeakMap<() => Promise<boolean>, number>()

export function useToggleDone() {
  const data = useDataStore()
  const share = useShareStore()
  const ui = useUiStore()
  const notify = useNotify()
  const { undoNotice, runUndo } = useRecordActions()

  return function toggleRecordDone(rec: Rec, opts: { page?: Page, view?: ViewDef, readonly?: boolean, purchase?: boolean } = {}) {
    if (share.isReadonly(rec.pageId)) return
    const context = opts.purchase && !opts.readonly && !rec.parentId && opts.page && opts.view && (!opts.view.from || opts.view.from === 'self')
      ? { pageId: opts.page.id, viewId: opts.view.id }
      : undefined
    const result = data.toggleDone(rec.id, context)
    if (result === 'invalid-norm') notify('Укажите неотрицательную норму запаса перед покупкой')
    else if (result === 'conflict') notify('Запись изменилась. Обновите её и попробуйте снова')
    else if (result?.kind === 'repeated') {
      const id = undoNotice(`Перенесено на ${formatDue(result.next, Date.now())}`, result.undo)
      repeatNotices.set(result.undo, id)
    } else if (result?.kind === 'undoRepeat') {
      if (ui.notice && ui.notice.id === repeatNotices.get(result.undo)) ui.notice = null
      void runUndo(result.undo, result.result)
    }
    return result
  }
}
