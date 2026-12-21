// The active stage column of a page's Board view. On a phone, a new record written in FlowField
// inherits the active column's select option (or due date on due-grouped boards) automatically.
import { ref } from 'vue'
import type { Id } from '~/domain/types'

export interface BoardStageAim {
  pageId: Id
  label?: string
  propId?: Id
  optionId?: Id | null
  dueDate?: string | null
}

const stage = ref<BoardStageAim | null>(null)

export function useBoardStage() {
  return stage
}
