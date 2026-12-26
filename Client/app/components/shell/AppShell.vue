<script setup lang="ts">
// The frame: on a phone one screen at a time. On a computer («Как Telegram», computer delta, item 1) Главная itself is the
// left column, with its field at its foot, and the open page, record or settings is on the right; nothing lists the pages
// a second time. Overlays shared by every screen live here.
import { defineAsyncComponent, h, nextTick, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter, useHead, useColorMode, defineShortcuts } from '#imports'
import { useEventListener } from '@vueuse/core'
import { useScreen } from '~/composables/useScreen'
import { useHomeField } from '~/composables/useSide'
import { pathOf, usePeek } from '~/composables/usePeek'
import { useFind } from '~/composables/useFind'
import { usePropSheets } from '~/composables/usePropSheets'
import { useTemplateGallery } from '~/composables/useTemplateGallery'
import { useViewport } from '~/composables/useViewport'
import { useOpenedTracking } from '~/composables/useOpened'
import { FOCUS_PROXY_ID } from '~/composables/useCreatePage'
import { useLater } from '~/composables/useLater'
import { useBackHistory } from '~/composables/useBackLayer'
import { keepDraft, useUpdateHold } from '~/composables/useAppUpdate'
import { useNotify } from '~/composables/useNotify'
import { useUiStore } from '~/stores/ui'
import { useDataStore } from '~/stores/data'
import { retainedText } from '~/domain/importUndo'

// Desktop-only sidebar stays out of mobile initial boot; global overlays mount on first open so idle boot
// never fetches or instantiates unused search, picker, confirm, property, or template chunks.
const SideColumn = defineAsyncComponent({
  loader: () => import('./SideColumn.vue'),
  delay: 0,
  loadingComponent: () => h('aside', {
    'class': 'relative flex w-80 shrink-0 flex-col border-r border-line bg-side xl:w-97.5',
    'aria-hidden': 'true'
  })
})
const FindOverlay = defineAsyncComponent(() => import('../overlay/FindOverlay.vue'))
const PagePicker = defineAsyncComponent(() => import('../overlay/PagePicker.vue'))
const ConfirmDialog = defineAsyncComponent(() => import('../overlay/ConfirmDialog.vue'))
const PropSheets = defineAsyncComponent(() => import('../page/PropSheets.vue'))
const TemplatesGallery = defineAsyncComponent(() => import('../overlay/TemplatesGallery.vue'))

const { isDesktop } = useScreen()
const peek = usePeek()
const find = useFind()
const propSheets = usePropSheets()
const gallery = useTemplateGallery()
const route = useRoute()
const router = useRouter()
useBackHistory()
const colorMode = useColorMode()
const ui = useUiStore()
const data = useDataStore()
const notify = useNotify()
// A phone can leave Home with a draft while its field is unmounted.
useUpdateHold(() => !!ui.homeDraft, probe => !ui.homeDraft || keepDraft(ui.homeDraft, probe))
watch(() => data.pages, () => {
  if (ui.homeDraft && ui.homeDraft.dataset !== (data.getDatasetId() ?? null)) ui.homeDraft = null
  if (ui.homePlace && !data.pages[ui.homePlace]) ui.homePlace = null
})

// A last line of defence only. Mobile browsers can close without dispatching this event.
watch(() => data.unsaved, (unsaved, _, onCleanup) => {
  if (!unsaved) return
  const warn = (event: BeforeUnloadEvent) => {
    event.preventDefault()
    event.returnValue = true
  }
  window.addEventListener('beforeunload', warn)
  onCleanup(() => window.removeEventListener('beforeunload', warn))
}, { immediate: true })
watch(() => data.restoredImport, (kept) => {
  if (kept) notify(retainedText(kept))
})
useViewport()
// «Открыто недавно» in Поиск follows what is opened, from anywhere (v24, item 16)
useOpenedTracking()

const later = useLater()
onMounted(later.loadWhenIdle)

const findUsed = ref(false)
const pickerUsed = ref(false)
const confirmUsed = ref(false)
const propSheetsUsed = ref(false)
const galleryUsed = ref(false)
watch(() => find.isOpen.value, (on) => {
  if (on) findUsed.value = true
}, { immediate: true })
watch(() => Boolean(ui.picker), (on) => {
  if (on) pickerUsed.value = true
}, { immediate: true })
watch(() => Boolean(ui.confirming), (on) => {
  if (on) confirmUsed.value = true
}, { immediate: true })
watch(() => Boolean(propSheets.sheet.value), (on) => {
  if (on) {
    propSheetsUsed.value = true
    void later.load()
  }
}, { immediate: true })
watch(() => gallery.isOpen.value, (on) => {
  if (on) galleryUsed.value = true
}, { immediate: true })

defineShortcuts({
  meta_k: () => (find.isOpen.value ? find.close() : find.open())
})

// A computer's Esc closes what is on top, one thing at a time (computer delta, item 20): a field's own Esc first (the text,
// the add row, a title: they handle it there), then a list, a menu or a window (their own layers), then Главная's open
// field, and last a record goes back to its page
const homeField = useHomeField()
function escape(e: KeyboardEvent) {
  if (e.key !== 'Escape' || e.defaultPrevented || e.isComposing || !isDesktop.value) return
  if ((e.target as Element | null)?.closest?.('input, textarea, [contenteditable="true"]')) return
  const layers = [...document.querySelectorAll('[data-dismissable-layer], [data-places], [data-home-menu], [data-composer-add-menu], [data-home-hold], [data-record-hold]')]
  if (layers.some(el => !el.querySelector('[role="tooltip"]'))) return
  const bulkCancel = document.querySelector<HTMLElement>('[data-bulk-cancel]')
  if (bulkCancel) return bulkCancel.click()
  const field = homeField.value
  if (field?.isOpen()) return field.close()
  if (route.path.startsWith('/r/') || route.path.startsWith('/t/')) document.querySelector<HTMLElement>('[data-record-back]')?.click()
}
useEventListener(window, 'keydown', escape)

// The browser chrome takes the canvas colour of the current theme, read from the tokens once it applies
const themeColor = ref<string>()
watch(() => colorMode.value, () => nextTick(() => {
  themeColor.value = getComputedStyle(document.documentElement).getPropertyValue('--bg').trim()
}), { immediate: true, flush: 'post' })
useHead({ meta: [{ name: 'theme-color', content: themeColor }] })

// Legacy ?peek= links redirect directly to the target page or record on both phone and desktop
watch(() => peek.target.value, (t) => {
  if (!t) return
  if (t.kind === 'page' ? data.pages[t.id] : data.records[t.id]) {
    void router.replace(pathOf(t))
  } else {
    peek.close()
    notify(t.kind === 'page' ? 'Такой страницы нет' : 'Такой записи нет', undefined, 3000)
  }
}, { immediate: true })
</script>

<template>
  <div class="flex h-(--vvh,100dvh) w-full overflow-hidden bg-canvas">
    <SideColumn v-if="isDesktop" />
    <main class="flex min-w-0 flex-1 flex-col">
      <slot />
    </main>
  </div>
  <FindOverlay v-if="findUsed" />
  <PagePicker v-if="pickerUsed" />
  <ConfirmDialog v-if="confirmUsed" />
  <PropSheets v-if="propSheetsUsed" />
  <TemplatesGallery v-if="galleryUsed" />
  <input
    :id="FOCUS_PROXY_ID"
    class="pointer-events-none fixed top-0 left-0 size-px text-base opacity-0"
    aria-hidden="true"
    tabindex="-1"
  >
</template>
