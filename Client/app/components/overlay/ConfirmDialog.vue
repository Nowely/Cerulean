<script setup lang="ts">
// A question before something nobody can undo: a sheet on a phone with the warn action on top, a dialog on desktop
import { computed, ref, watch } from 'vue'
import { useUiStore } from '~/stores/ui'
import { useScreen } from '~/composables/useScreen'
import { useBackLayer } from '~/composables/useBackLayer'

const ui = useUiStore()
const { isDesktop } = useScreen()
const session = ref(ui.confirming)
watch(() => ui.confirming, (next) => {
  if (next) session.value = next
}, { immediate: true })
const open = computed({
  get: () => !!ui.confirming,
  set: (v) => {
    if (!v) ui.confirming = null
  }
})
function clearSession() {
  if (!open.value) session.value = null
}
/** A question that waits for a choice: an `alertdialog` (Reka passes the role through to its content) */
const alert = { role: 'alertdialog', onCloseAutoFocus: clearSession } as object
useBackLayer(() => !isDesktop.value && open.value, () => {
  open.value = false
})
function run() {
  const c = ui.confirming
  ui.confirming = null
  c?.run()
}
</script>

<template>
  <UModal
    v-if="isDesktop"
    v-model:open="open"
    :title="session?.title"
    :description="session?.text"
    :ui="{ content: 'max-w-sm' }"
    :content="alert"
  >
    <template #footer>
      <UButton
        class="h-9"
        @click="open = false"
      >
        Отмена
      </UButton>
      <UButton
        color="error"
        variant="solid"
        class="h-9"
        @click="run"
      >
        {{ session?.action }}
      </UButton>
    </template>
  </UModal>
  <UDrawer
    v-else
    v-model:open="open"
    :title="session?.title"
    :description="session?.text"
    :content="alert"
  >
    <template #content>
      <div class="flex flex-col gap-2 px-5 pt-2 pb-[max(env(safe-area-inset-bottom),1.25rem)]">
        <h2 class="text-sheet text-highlighted">
          {{ session?.title }}
        </h2>
        <p class="pb-3 text-body text-toned">
          {{ session?.text }}
        </p>
        <UButton
          color="error"
          variant="solid"
          size="xl"
          class="w-full"
          @click="run"
        >
          {{ session?.action }}
        </UButton>
        <UButton
          size="xl"
          class="w-full"
          @click="open = false"
        >
          Отмена
        </UButton>
      </div>
    </template>
  </UDrawer>
</template>
