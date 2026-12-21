<script setup lang="ts">
import { computed, onBeforeUnmount, ref, shallowRef, watch, type Component } from 'vue'
import type { Rec } from '~/domain/types'
import { bodyOf, previewText } from '~/domain/body'
import { useDataStore } from '~/stores/data'
import { useNotify } from '~/composables/useNotify'
import { FOCUS_PROXY_ID } from '~/composables/useCreatePage'
import { loadEditor } from '../../body/load'

const props = defineProps<{ rec: Rec, readonly?: boolean }>()
const emit = defineEmits<{ 'open': [], 'open-change': [open: boolean] }>()
const data = useDataStore()
const preview = computed(() => previewText(props.rec, data.nameOf, 200))
const editor = shallowRef<Component>()
const editing = ref(false)
const notify = useNotify()
let intentToken = 0
let clearOutside: (() => void) | null = null

watch(editing, on => emit('open-change', on))
watch(() => props.readonly, (ro) => {
  if (!ro) return
  intentToken++
  clearOutside?.()
  editing.value = false
})

function cancelIntent() {
  intentToken++
  clearOutside?.()
}

async function edit(event: MouseEvent) {
  if (props.readonly) return emit('open')
  const button = event.currentTarget as HTMLButtonElement
  // Synchronously capture focus on the hidden input proxy so iOS keeps the software keyboard across the async import.
  document.getElementById(FOCUS_PROXY_ID)?.focus({ preventScroll: true })
  const token = ++intentToken
  clearOutside?.()
  const onPointerDown = (e: PointerEvent) => {
    if (!button.contains(e.target as Node | null)) cancelIntent()
  }
  document.addEventListener('pointerdown', onPointerDown, true)
  clearOutside = () => {
    document.removeEventListener('pointerdown', onPointerDown, true)
    clearOutside = null
  }
  let loaded: Component
  try {
    loaded = await loadEditor()
  } catch {
    if (token === intentToken) clearOutside?.()
    notify('Не удалось открыть заметку. Попробуйте ещё раз')
    return
  }
  clearOutside?.()
  if (token !== intentToken || props.readonly || !button.isConnected) return
  editor.value = loaded
  editing.value = true
}

function onFocus(focused: boolean) {
  if (!focused) editing.value = false
}

onBeforeUnmount(() => {
  cancelIntent()
  if (editing.value) emit('open-change', false)
})
</script>

<template>
  <component
    :is="editor"
    v-if="editing && editor && !readonly"
    :owner="{ kind: 'record', id: rec.id }"
    :doc="bodyOf(rec)"
    :context="rec.text"
    :label="`Заметка — ${rec.text}`"
    placeholder="Заметка"
    autofocus="end"
    class="py-2"
    @focus="onFocus"
  />
  <button
    v-else
    type="button"
    class="block h-[43px] w-full truncate text-left lg:h-[39px]"
    :aria-label="readonly ? `Заметка: открыть «${rec.text}»` : `Заметка: изменить «${rec.text}»`"
    @click="edit"
  >
    {{ preview }}
  </button>
</template>
