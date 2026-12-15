import { computed, ref, watch, type Ref, type TemplateRef } from 'vue'
import type { CapturedChip } from '~/domain/capture'
import type { Id } from '~/domain/types'

export type CapturePreview = (text: string, skippedProps: ReadonlySet<Id>) => CapturedChip[]

/** Each inline input owns its dismissals until this line is cleared or the destination changes. */
export function useInlineCapture(preview: () => CapturePreview | undefined, text: Ref<string>, input: TemplateRef<HTMLInputElement>) {
  const skippedProps = ref(new Set<Id>())
  const chips = computed(() => preview()?.(text.value, skippedProps.value) ?? [])
  watch([preview, () => !!text.value.trim()], ([to, filled], [from]) => {
    if ((!filled || to !== from) && skippedProps.value.size) skippedProps.value = new Set()
  })

  function drop(propId: Id) {
    input.value?.focus()
    skippedProps.value.add(propId)
  }

  function staysInside(event: FocusEvent) {
    return !!preview() && (event.currentTarget as HTMLElement).contains(event.relatedTarget as Node | null)
  }

  return { chips, skippedProps, drop, staysInside }
}
