// Shared lightweight controller for the unified «Шаблоны» gallery (0 KB in the initial bundle;
// the modal/drawer component itself is lazy-loaded in AppShell.vue).
import { readonly, ref } from 'vue'
import type { Id } from '~/domain/types'

export interface TemplateGalleryOptions {
  /** Apply the picked template onto an existing blank page instead of creating a new page. */
  targetPageId?: Id
  /** Optional target section when creating a new page. */
  sectionId?: Id | null
  /** Optional key (`builtin:<key>` or `user:<id>`) to select immediately on open. */
  initialKey?: string
}

const isOpen = ref(false)
const targetPageId = ref<Id | undefined>(undefined)
const sectionId = ref<Id | null>(null)
const initialKey = ref<string | undefined>(undefined)

export function useTemplateGallery() {
  function open(opts: TemplateGalleryOptions = {}) {
    targetPageId.value = opts.targetPageId
    sectionId.value = opts.sectionId ?? null
    initialKey.value = opts.initialKey
    isOpen.value = true
  }

  function close() {
    isOpen.value = false
    targetPageId.value = undefined
    sectionId.value = null
    initialKey.value = undefined
  }

  return {
    isOpen: readonly(isOpen),
    targetPageId: readonly(targetPageId),
    sectionId: readonly(sectionId),
    initialKey: readonly(initialKey),
    open,
    close
  }
}
