// Shared record completion toggle with consistent stock-norm, conflict, and recurring-reschedule notifications.
import type { Page, Rec, ViewDef } from '~/domain/types'
import { useDataStore } from '~/stores/data'
import { formatDue } from '~/domain/dates'
import { useNotify } from './useNotify'

export function useToggleDone() {
  const data = useDataStore()
  const notify = useNotify()

  return function toggleRecordDone(rec: Rec, opts: { page?: Page, view?: ViewDef, readonly?: boolean, purchase?: boolean } = {}) {
    const context = opts.purchase && !opts.readonly && !rec.parentId && opts.page && opts.view && (!opts.view.from || opts.view.from === 'self')
      ? { pageId: opts.page.id, viewId: opts.view.id }
      : undefined
    const result = data.toggleDone(rec.id, context)
    if (result === 'invalid-norm') notify('Укажите неотрицательную норму запаса перед покупкой')
    else if (result === 'conflict') notify('Запись изменилась. Обновите её и попробуйте снова')
    else if (result && typeof result === 'object' && result.kind === 'repeated') {
      const id = rec.id
      const before = result.before
      notify(`Перенесено на ${formatDue(result.next, Date.now())}`, {
        label: 'Отменить',
        run: () => {
          if (data.records[id]) data.updateRecord(id, { due: before })
        }
      }, 8000)
    }
    return result
  }
}
