<script setup lang="ts">
// The composer's field (v24, item 12). Tiptap is not in the first download: until the editor is in (right after the first
// paint) this is the plain field it always was, and what was typed there carries over with the caret and the focus. The
// plain field stays until the editor has the focus, so no key typed during the change is lost. The field grows with the
// text up to five lines; the placeholder never wraps it (16px, so iOS does not zoom on focus).
import { computed, markRaw, onBeforeUnmount, ref, shallowRef, useTemplateRef, watch, type Component } from 'vue'
import type { Id } from '~/domain/types'
import type { MentionTarget } from '~/domain/body'
import type { FieldMention } from '~/domain/mention'

const props = defineProps<{
  label: string
  placeholder: string
  /** The field's own padding */
  fieldClass: string
  /** Size and leading of the words */
  textClass?: string
  /** Runs of the words to tint, as [start, end) in the text: the date read there (main flow, item 7) */
  marks?: [number, number][]
}>()
const text = defineModel<string>({ required: true })
const links = defineModel<Id[]>('links', { required: true })
const emit = defineEmits<{ enter: [], focus: [boolean] }>()

interface EditorApi {
  hasDateMark: boolean
  mention: FieldMention | null
  pick: (t: { id: Id, name: string }) => void
  exitMention: () => void
  focus: () => void
  blur: () => void
  el: () => HTMLElement | undefined
}

let loading: Promise<Component> | null = null
const loadEditor = () => (loading ??= import('./ComposerEditor.vue').then(m => markRaw(m.default as Component), (e) => {
  loading = null
  throw e
}))

const Editor = shallowRef<Component | null>(null)
const inner = useTemplateRef<EditorApi>('inner')
const area = useTemplateRef<HTMLTextAreaElement>('area')
/** The editor is in and has taken over from the plain field */
const ready = ref(false)
let alive = true
let requested = false
let takeOverFrame = 0
let areaComposing = false

function ensureEditor() {
  if (requested || !alive) return
  requested = true
  void loadEditor().then((c) => {
    if (alive) Editor.value = c
  }).catch(() => {
    requested = false
  })
}
watch(() => Boolean(props.marks?.length) || links.value.length > 0 || text.value.includes('@'), (need) => {
  if (need) ensureEditor()
}, { immediate: true })

// The editor mounts unseen under the plain field and takes the focus (caret at the end) before the plain field goes
let tries = 0
function takeOver() {
  if (!alive) return
  const ed = inner.value
  if (!ed || ready.value) return
  // Defer swapping out the plain textarea while an IME composition is active so in-flight characters are never lost
  if (areaComposing && document.activeElement === area.value) return
  // Tiptap makes its view once mounted and puts it in the page a tick later; a view not in the page cannot take the focus.
  // Until it can, the plain field keeps the keys
  const el = ed.el()
  if (!el?.isConnected) {
    takeOverFrame = requestAnimationFrame(takeOver)
    return
  }
  if (document.activeElement === area.value) {
    ed.focus()
    if (document.activeElement !== el && ++tries < 30) {
      takeOverFrame = requestAnimationFrame(takeOver)
      return
    }
  }
  ready.value = true
}
watch(inner, takeOver, { flush: 'post' })
onBeforeUnmount(() => {
  alive = false
  cancelAnimationFrame(takeOverFrame)
})

function onAreaFocus() {
  emit('focus', true)
  ensureEditor()
}
function onAreaCompositionEnd() {
  areaComposing = false
  takeOver()
}

function onKey(e: KeyboardEvent) {
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
    e.preventDefault()
    emit('enter')
  }
}

const empty = computed(() => !text.value)

const editor = () => ready.value ? inner.value : null
defineExpose({
  hasDateMark: computed(() => editor()?.hasDateMark ?? false),
  mention: computed(() => editor()?.mention ?? null),
  pick: (t: MentionTarget | { id: Id, name: string }) => editor()?.pick(t),
  exitMention: () => editor()?.exitMention(),
  focus: () => {
    ensureEditor()
    if (editor()) editor()!.focus()
    else area.value?.focus()
  },
  blur: () => editor() ? editor()!.blur() : area.value?.blur(),
  el: () => editor()?.el() ?? area.value ?? undefined
})
</script>

<template>
  <div class="relative grid min-w-0 flex-1">
    <template v-if="Editor">
      <component
        :is="Editor"
        ref="inner"
        v-model="text"
        v-model:links="links"
        :label="label"
        :placeholder="placeholder"
        :field-class="fieldClass"
        :text-class="textClass ?? 'text-input leading-5.5'"
        :marks="marks ?? []"
        class="col-start-1 row-start-1"
        :class="{ 'opacity-0': !ready }"
        :aria-hidden="ready ? undefined : 'true'"
        @enter="emit('enter')"
        @focus="(v: boolean) => emit('focus', v)"
      />
      <span
        v-if="empty && ready"
        class="pointer-events-none col-start-1 row-start-1 truncate text-dimmed"
        :class="[fieldClass, textClass ?? 'text-input leading-5.5']"
        aria-hidden="true"
      >{{ placeholder }}</span>
    </template>
    <template v-if="!ready">
      <span
        class="invisible col-start-1 row-start-1 max-h-32 overflow-hidden whitespace-pre-wrap break-words"
        :class="[fieldClass, textClass ?? 'text-input leading-5.5']"
        aria-hidden="true"
      >{{ text }}&#8203;</span>
      <textarea
        ref="area"
        v-model="text"
        rows="1"
        enterkeyhint="send"
        autocomplete="off"
        autocapitalize="sentences"
        :placeholder="placeholder"
        :aria-placeholder="placeholder"
        :aria-label="label"
        class="no-scrollbar col-start-1 row-start-1 max-h-32 min-w-0 resize-none overflow-y-auto bg-transparent text-highlighted outline-none placeholder:truncate placeholder:text-dimmed"
        :class="[fieldClass, textClass ?? 'text-input leading-5.5']"
        @keydown="onKey"
        @pointerdown="ensureEditor"
        @focus="onAreaFocus"
        @blur="emit('focus', false)"
        @compositionstart="areaComposing = true"
        @compositionend="onAreaCompositionEnd"
      />
    </template>
  </div>
</template>
