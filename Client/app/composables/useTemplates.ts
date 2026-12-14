// Record templates across screens: create, save from record, instantiate in 1 tap, and delete with undo.
import { ref } from 'vue'
import { useRouter } from '#imports'
import type { Id, Rec } from '~/domain/types'
import { useDataStore } from '~/stores/data'
import { useUiStore } from '~/stores/ui'
import { useNotify } from './useNotify'

/** Optional composer template pick (when chosen directly inside FlowField's places popover) */
const aim = ref<{ pageId: Id, id: Id } | null>(null)

export function useTemplates() {
  const data = useDataStore()
  const ui = useUiStore()
  const notify = useNotify()
  const router = useRouter()

  /** «Сделать шаблоном»: saves or updates a template on the record's page with 8 s undo */
  function make(rec: Rec) {
    const made = data.makeTemplate(rec.id)
    if (!made) return
    notify(`Шаблон «${made.tpl.name}» ${made.updated ? 'обновлён' : 'сохранён'} в ${made.page.title || 'Без названия'}`, { label: 'Отменить', run: made.undo })
  }

  /** «+ Новый шаблон»: creates a blank template directly on the page and opens it with title focused */
  function create(pageId: Id) {
    const tpl = data.createTemplate(pageId)
    if (!tpl) return
    ui.focusTitle = tpl.id
    void router.push(`/t/${tpl.id}`)
  }

  /** 1-tap instantiation: creates a record from the template immediately and opens it with title ready */
  function instantiate(pageId: Id, id: Id) {
    const rec = data.createFromRecordTemplate(pageId, id)
    if (!rec) return
    ui.focusTitle = rec.id
    void router.push(`/r/${rec.id}`)
  }

  /** «Удалить шаблон»: removes immediately, returns to the host page, and offers undo */
  function remove(id: Id) {
    const gone = data.removeTemplate(id)
    if (!gone) return
    void router.replace(`/p/${gone.page.id}`)
    notify(`Шаблон «${gone.tpl.name}» удалён`, { label: 'Отменить', run: gone.undo })
  }

  return {
    aim,
    make,
    create,
    instantiate,
    remove,
    use: instantiate
  }
}
