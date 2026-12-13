// The active stage column of a page's Board view. On a phone (and desktop side composer), a new record
// written while viewing a board column inherits that column's select value automatically.
import { ref } from 'vue'
import type { Id } from '~/domain/types'

const stage = ref<{ pageId: Id, propId: Id, optionId: Id | null } | null>(null)

export function useBoardStage() {
  return stage
}
