import { computed, ref, watch, type Ref } from 'vue'
import { repeatMatches, type RepeatSource } from '~/domain/repeat'
import type { Id } from '~/domain/types'

/** Both inputs offer an explicit return alongside their usual create action. */
export function useRepeatSuggestions(source: () => RepeatSource | undefined, text: Ref<string>, focus: () => void) {
  const composing = ref(false)
  const dismissed = ref(false)
  watch(text, () => {
    dismissed.value = false
  })

  const suggestions = computed(() => {
    const from = source()
    if (!from || dismissed.value || composing.value || /[\r\n]|https?:\/\//i.test(text.value)) return
    const matches = repeatMatches(from, text.value)
    if (matches.length) return { source: from, matches, query: text.value }
  })

  function dismiss(event?: KeyboardEvent) {
    if (!suggestions.value || event?.isComposing) return
    event?.stopPropagation()
    event?.preventDefault()
    dismissed.value = true
    focus()
  }

  function repeat(id: Id) {
    const offer = suggestions.value
    if (!offer) return
    const { source: from, query } = offer
    const restored = from.restore([id], () => {
      const current = source()
      if (text.value || composing.value || current?.page.id !== from.page.id || current.view.id !== from.view.id) return
      text.value = query
      focus()
    })
    if (!restored) return
    text.value = ''
    focus()
  }

  return { suggestions, repeat, dismiss, composing }
}
