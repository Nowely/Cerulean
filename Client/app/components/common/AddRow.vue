<script setup lang="ts">
// «+ Новая запись», «+ Подпункт», «+ Связанная запись», «+ Свойство»: the add row of a list.
// Uses a native `<form>` + `beforeinput` fallback + inline submit button so Android Gboard IME
// (where Enter often fires `key: 'Unidentified'` / `isComposing: true`) and iOS Safari always
// submit reliably without dropping keystrokes.
import { nextTick, ref, useTemplateRef, watch } from 'vue'
import { useInlineCapture, type CapturePreview } from '~/composables/useInlineCapture'
import { useRepeatSuggestions } from '~/composables/useRepeatSuggestions'
import type { RepeatSource } from '~/domain/repeat'
import { capitalize } from '~/domain/text'
import type { Id } from '~/domain/types'
import CaptureChips from './CaptureChips.vue'
import RepeatSuggestions from './RepeatSuggestions.vue'

const props = withDefaults(defineProps<{
  label: string
  preview?: CapturePreview
  repeatSource?: RepeatSource
  /** Commit typed text when focus leaves the row (disable in sheets where outside tap means cancel) */
  submitOnBlur?: boolean
}>(), { submitOnBlur: true })
const emit = defineEmits<{ add: [text: string, skippedProps?: ReadonlySet<Id>], open: [boolean] }>()

const open = ref(false)
const text = ref('')
const input = useTemplateRef<HTMLInputElement>('input')
const { chips, skippedProps, drop, staysInside } = useInlineCapture(() => props.preview, text, input)
const { suggestions, repeat, dismiss, composing } = useRepeatSuggestions(
  () => props.repeatSource && open.value && !chips.value.length && !skippedProps.value.size ? props.repeatSource : undefined,
  text, () => input.value?.focus()
)
watch(suggestions, (offer) => {
  if (offer) input.value?.form?.scrollIntoView({ block: 'nearest' })
}, { flush: 'post' })

/** Guards against firing submit twice when both keydown/beforeinput and form submit trigger on the same Enter */
let submitting = false

function start() {
  open.value = true
  emit('open', true)
  input.value?.focus()
  void nextTick(() => input.value?.focus())
}

/** Adds what is typed; false when there was nothing */
function add(): boolean {
  const t = text.value.replace(/\s+/g, ' ').trim()
  text.value = ''
  if (!t) return false
  if (props.preview) emit('add', t, skippedProps.value)
  else emit('add', capitalize(t))
  return true
}

function close() {
  if (!open.value) return
  open.value = false
  text.value = ''
  emit('open', false)
}

function submit() {
  if (!open.value || submitting) return
  submitting = true
  try {
    if (add()) {
      void nextTick(() => input.value?.focus())
      return
    }
    close()
    input.value?.blur()
  } finally {
    queueMicrotask(() => {
      submitting = false
    })
  }
}

function beforeInput(e: InputEvent) {
  if (e.inputType === 'insertLineBreak' || e.inputType === 'insertParagraph') {
    e.preventDefault()
    submit()
  }
}

function key(e: KeyboardEvent) {
  if (e.key === 'Escape' && !e.isComposing) {
    e.stopPropagation()
    close()
    input.value?.blur()
    return
  }
  if ((e.key === 'Enter' || e.keyCode === 13) && !e.isComposing) {
    e.preventDefault()
    submit()
  }
}

function blur(event: FocusEvent) {
  if (!open.value || staysInside(event)) return
  if (props.submitOnBlur) add()
  close()
}

defineExpose({ start, isOpen: open })
</script>

<template>
  <div class="relative">
    <button
      v-if="!open"
      type="button"
      class="mx-1 flex min-h-10.5 w-[calc(100%-8px)] cursor-pointer items-center rounded-chip pr-2.5 text-left text-record text-toned active:bg-pressed lg:mx-0 lg:min-h-10 lg:w-full lg:hover:bg-hover"
      data-add-row
      @click="start"
    >
      <span
        class="flex size-9.5 shrink-0 items-center justify-center text-dimmed lg:size-9"
        aria-hidden="true"
      >
        <UIcon
          name="i-lucide-plus"
          class="size-4.5"
        />
      </span><span class="pl-0.5">{{ label }}</span>
    </button>
    <form
      class="mx-1 flex min-h-10.5 flex-wrap items-center rounded-chip pr-1.5 lg:mx-0 lg:min-h-10"
      :class="open ? '' : 'pointer-events-none absolute inset-x-0 top-0 opacity-0'"
      :aria-hidden="open ? undefined : 'true'"
      data-add-line
      @submit.prevent="submit"
      @focusout="blur"
      @keydown.esc.capture="dismiss"
    >
      <span
        class="flex size-9.5 shrink-0 items-center justify-center lg:size-9"
        aria-hidden="true"
      >
        <span class="size-4.5 rounded-full border-[1.5px] border-ring" />
      </span>
      <input
        ref="input"
        v-model="text"
        type="text"
        class="h-10.5 min-w-0 flex-1 bg-transparent px-0.5 text-input text-highlighted caret-accent outline-none placeholder:text-dimmed lg:h-10"
        :placeholder="label"
        :aria-label="label"
        :tabindex="open ? undefined : -1"
        enterkeyhint="enter"
        autocomplete="off"
        autocapitalize="sentences"
        @focus="!open && start()"
        @beforeinput="beforeInput"
        @keydown="key"
        @compositionstart="composing = true"
        @compositionend="composing = false"
      >
      <RepeatSuggestions
        v-if="suggestions"
        v-bind="suggestions"
        class="order-first mb-1 w-full rounded-card border border-line bg-elev shadow-card"
        @repeat="repeat"
        @dismiss="dismiss"
      />
      <CaptureChips
        :chips="chips"
        class="order-last w-full pb-2 pl-9.5"
        @drop="drop"
      />
      <button
        v-if="open && text.trim()"
        type="submit"
        class="hit-44 relative flex h-8 shrink-0 cursor-pointer items-center justify-center rounded-item text-accent-ink transition-colors hover:bg-hover active:bg-pressed"
        :class="suggestions ? 'gap-1.5 px-2 text-13 font-medium' : 'w-8'"
        :aria-label="suggestions ? 'Создать' : 'Добавить'"
        @pointerdown.prevent
        @mousedown.prevent
      >
        <span v-if="suggestions">Создать</span>
        <UIcon
          name="i-lucide-corner-down-left"
          class="size-4"
        />
      </button>
    </form>
  </div>
</template>
