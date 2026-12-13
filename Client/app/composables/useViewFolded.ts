// Local-only view group folding state stored in localStorage so folding a group on one device
// never bumps Page.updatedAt or clobbers remote schema/view/note edits via whole-object S3 LWW sync.
import { ref } from 'vue'
import type { Id } from '~/domain/types'

const STORAGE_KEY = 'cerulean:view-folded'
const store = ref<Record<string, string[]>>({})
let loaded = false

function loadOnce() {
  if (loaded) return
  loaded = true
  if (typeof localStorage === 'undefined') return
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw) return
    const parsed = JSON.parse(raw) as unknown
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      store.value = parsed as Record<string, string[]>
    }
  } catch {
    // Ignore malformed local state
  }
}

function persist() {
  if (typeof localStorage === 'undefined') return
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(store.value))
  } catch {
    // Storage quota or private mode
  }
}

export function useViewFolded() {
  loadOnce()
  const keyOf = (pageId: Id, viewId: Id) => `${pageId}:${viewId}`

  function get(pageId: Id, viewId: Id, fallback?: string[]): Set<string> {
    const k = keyOf(pageId, viewId)
    return new Set(k in store.value ? store.value[k] : (fallback ?? []))
  }

  function toggle(pageId: Id, viewId: Id, groupKey: string, fallback?: string[]) {
    const k = keyOf(pageId, viewId)
    const cur = new Set(k in store.value ? store.value[k] : (fallback ?? []))
    if (cur.has(groupKey)) cur.delete(groupKey)
    else cur.add(groupKey)
    store.value = { ...store.value, [k]: [...cur] }
    persist()
  }

  return { get, toggle }
}
