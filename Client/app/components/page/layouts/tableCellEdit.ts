import { useNotify } from '~/composables/useNotify'
import { hasValue, readNumberInput, type Value } from '~/domain/props'
import type { PropDef, Rec } from '~/domain/types'
import { useDataStore } from '~/stores/data'
import { useUiStore } from '~/stores/ui'

export function setTableValue(rec: Rec, prop: PropDef, value: Value) {
  const data = useDataStore()
  const { [prop.id]: before, ...rest } = rec.values
  data.updateRecord(rec.id, { values: hasValue(value) ? { ...rest, [prop.id]: value } : rest })
  if (prop.type === 'select') data.teachDepartment(rec.id, prop.id, before, value)
}

/** The live record may be updated in place while the input has focus. */
export function startCellEdit(rec: Rec, prop: PropDef) {
  const data = useDataStore()
  const ui = useUiStore()
  const notify = useNotify()
  const { id, pageId } = rec
  const { id: field, type } = prop
  const initial = rec.values[field] ?? null
  const text = initial === null ? '' : type === 'number' ? String(initial).replace('.', ',') : String(initial)

  function save(draft: string, expected: Value = initial) {
    if (draft === text) return
    const next = type === 'number' ? readNumberInput(draft) : draft.trim() || null
    if (next === undefined || next === initial) return
    const current = data.records[id]
    const page = data.pages[pageId]
    const column = page?.props.find(p => p.id === field)
    if (!current || current.deletedAt || current.pageId !== pageId || page?.deletedAt || column?.type !== type || column.normProp) {
      notify('Не удалось сохранить значение. Запись или свойство изменились.')
      return
    }
    const saved = current.values[field] ?? null
    if (saved === next) return
    if (saved !== expected) {
      const currentValue = saved === null ? 'пусто' : `«${saved}»`
      const question = next === null ? 'Очистить значение?' : `Заменить на «${draft}»?`
      ui.confirm({
        title: `Свойство «${column.name}» изменилось`,
        text: `Сейчас в записи «${current.text}» — ${currentValue}. ${question}`,
        action: next === null ? 'Очистить' : 'Заменить',
        run: () => save(draft, saved)
      })
      return
    }
    setTableValue(current, column, next)
  }
  return { draft: text, save }
}
