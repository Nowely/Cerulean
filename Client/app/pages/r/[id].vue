<script setup lang="ts">
// A record opened from navigation: full, with nothing docked at the bottom (main flow, item 13): its text is written in
// place and subitems are added with «+ Подпункт». While the text has focus the editing bar is docked (v23).
// On a computer it opens on the right in place of the page it was opened from (computer delta, items 4, 16, 17):
// «‹ <page>» at the column's top-left and «⋯» at the window's top-right; no third panel, and the bar only for a selection,
// «@» or an address; Esc ends editing and the next Esc goes back
import { computed, onBeforeUnmount, useTemplateRef, watch } from 'vue'
import { useHead, useRoute } from '#imports'
import { useDataStore } from '~/stores/data'
import { useShareStore } from '~/stores/share'
import { useUiStore } from '~/stores/ui'
import { useScreen } from '~/composables/useScreen'
import { useRecordFrom } from '~/composables/useRightPage'
import { useTitleCollapse } from '~/composables/useTitleCollapse'
import { nb } from '~/domain/text'
import AppScreen from '~/components/shell/AppScreen.vue'
import ScreenHeader from '~/components/shell/ScreenHeader.vue'
import RecordView from '~/components/record/RecordView.vue'
import RecordMenu from '~/components/record/RecordMenu.vue'
import EditingBar from '~/components/body/EditingBar.vue'
import { useBodyEditing } from '~/composables/useBodyEditing'

const route = useRoute()
const data = useDataStore()
const share = useShareStore()
const ui = useUiStore()
const { isDesktop } = useScreen()
const recordFrom = useRecordFrom()
const rec = computed(() => data.records[route.params.id as string])
const page = computed(() => rec.value ? data.pages[rec.value.pageId] : undefined)
const shareReadonly = computed(() => Boolean(rec.value && share.isReadonly(rec.value.pageId)))
const parent = computed(() => rec.value?.parentId ? data.records[rec.value.parentId] : undefined)
const live = computed(() => rec.value && !rec.value.deletedAt && page.value && !page.value.deletedAt)
/** Goes back to the page the record was opened from (Сегодня, a page that collects), else to its own */
const from = computed(() => recordFrom(rec.value))
const back = computed(() => parent.value ? { to: `/r/${parent.value.id}`, label: parent.value.text } : { to: `/p/${from.value?.id}`, label: from.value?.title || 'Без названия' })
const body = useBodyEditing()
const editing = computed(() => body.active.value)
/**
 * The editing bar: on a phone while the text has focus; on a computer only for what the keys alone cannot do, a selection
 * (the ring), «@» and a link's address, never the caret's tools or «Готово» (computer delta, item 17)
 */
const barUp = computed(() => !shareReadonly.value && editing.value && (!isDesktop.value || body.face.value !== 'caret'))
const screen = useTemplateRef<InstanceType<typeof AppScreen>>('screen')
// Once the title is under the header the header names the record, as pages do (v23, B2, M6)
const { collapsed } = useTitleCollapse(computed(() => screen.value?.scroller), '[data-title-block]', 'bottom', () => route.params.id)

useHead({ title: computed(() => `${rec.value?.text ?? 'Запись'} · Cerulean`) })

// Keep shared-page fast polling alive while reading or editing a record on a shared page
const activeOwner = Symbol('record-route')
let activeSharedPageId: string | null = null
watch(() => page.value?.id ?? null, (id) => {
  if (activeSharedPageId && activeSharedPageId !== id) share.releaseActivePage(activeSharedPageId, activeOwner)
  activeSharedPageId = id
  if (id) share.setActivePage(id, activeOwner)
}, { immediate: true })

// Another tab changed this record: editable pages hold the on-screen version until «Обновить»,
// while read-only shared records stay live so remote collaborator updates appear immediately.
let held: string | null = null
watch([() => rec.value?.id, shareReadonly], ([id, ro]) => {
  if (held) data.release(held)
  held = id && !ro ? id : null
  if (held) data.hold(held)
}, { immediate: true })
onBeforeUnmount(() => {
  if (held) data.release(held)
  if (activeSharedPageId) share.releaseActivePage(activeSharedPageId, activeOwner)
})
const changedElsewhere = computed(() => !!rec.value && rec.value.id in data.waiting)

function refreshRecord() {
  const current = rec.value
  if (!current) return
  const { id } = current
  if (!data.hasUnsavedRecords([id])) return data.takeWaiting(id)
  const incoming = data.waiting[id]
  ui.confirm({
    title: 'Сбросить свои правки?',
    text: incoming && !incoming.deletedAt
      ? 'Откроется версия из другой вкладки. Несохранённые правки этой записи пропадут.'
      : 'В другой вкладке запись удалили. Несохранённые правки этой записи пропадут.',
    action: 'Сбросить правки',
    run: () => {
      if (rec.value === current && data.waiting[id] === incoming) data.takeWaiting(id)
    }
  })
}
</script>

<template>
  <div class="flex min-h-0 flex-1">
    <AppScreen
      v-if="live && rec"
      ref="screen"
    >
      <template #header>
        <ScreenHeader
          :back-to="back.to"
          :back-label="back.label"
          :collapsed="collapsed"
          :collapsed-title="nb(rec.text)"
          desktop-back
          cap-back
        >
          <template #actions>
            <RecordMenu
              v-if="!shareReadonly"
              :rec="rec"
            />
          </template>
        </ScreenHeader>
      </template>

      <div class="mx-auto w-full lg:max-w-204 lg:px-8">
        <RecordView
          :key="rec.id"
          :rec="rec"
          :readonly="shareReadonly"
        >
          <template #status>
            <div
              v-if="changedElsewhere"
              role="status"
              class="mt-1 mb-2 flex items-center gap-2 rounded-chip bg-card pr-1 pl-3 text-sm text-default lg:mt-3 lg:mb-0"
            >
              <span class="min-w-0 flex-1">Запись изменили в другой вкладке</span>
              <UButton
                color="primary"
                variant="ghost"
                size="lg"
                class="px-2.5 font-normal"
                @click="refreshRecord"
              >
                Обновить
              </UButton>
            </div>
          </template>
        </RecordView>
      </div>

      <template
        v-if="barUp"
        #dock
      >
        <EditingBar />
      </template>
    </AppScreen>
    <div
      v-else
      class="sunk flex flex-1 flex-col items-center justify-center gap-3 p-8 text-center"
    >
      <p class="text-base text-highlighted">
        Запись удалена или её нет
      </p>
      <UButton to="/">
        На главную
      </UButton>
    </div>
  </div>
</template>
