<script setup lang="ts">
// A page opened from navigation: full, with its field (main flow, item 12). A page with no records and no kind has
// «Начать с» in the field's place while nothing is written (item 16); the editing bar takes the slot while its text has
// the caret, and the «+ Новая запись» line takes it while that line is open.
// On a computer the page is on the right beside Главная (computer delta, items 4, 5, 17, 18): no way back, only «⋯» at
// the window's top-right; no field of its own (Главная's is the one), the bar only for a selection, «@» or an address,
// and «Начать с» sits under the title
import { computed, defineAsyncComponent, onBeforeUnmount, ref, shallowRef, useTemplateRef, watch } from 'vue'
import { definePageMeta, useHead, useRoute, useRouter } from '#imports'
import type { Rec } from '~/domain/types'
import { count, RECORD_FORMS } from '~/domain/text'
import { useDataStore } from '~/stores/data'
import { useShareStore } from '~/stores/share'
import { useBackLayer } from '~/composables/useBackLayer'
import { useScreen } from '~/composables/useScreen'
import { useTitleCollapse } from '~/composables/useTitleCollapse'
import AppScreen from '~/components/shell/AppScreen.vue'
import ScreenHeader from '~/components/shell/ScreenHeader.vue'
import PageView from '~/components/page/PageView.vue'
import InboxTriage from '~/components/page/InboxTriage.vue'
import PageMenu from '~/components/page/PageMenu.vue'
import PageTile from '~/components/common/PageTile.vue'
import FlowField from '~/components/composer/FlowField.vue'
import BulkActionBar from '~/components/page/BulkActionBar.vue'
import EditingBar from '~/components/body/EditingBar.vue'
import { useBodyEditing } from '~/composables/useBodyEditing'

const PageShareSheet = defineAsyncComponent(() => import('~/components/page/PageShareSheet.vue'))

// A bucket can give an open system page a new ID. Keep its field mounted across the URL replacement.
definePageMeta({
  key: (route) => {
    const kind = useDataStore().routePage(route.params.id as string)?.kind
    return kind === 'inbox' || kind === 'today' ? `/p/system/${kind}` : route.path
  }
})

const route = useRoute()
const router = useRouter()
const data = useDataStore()
const share = useShareStore()
const { isDesktop } = useScreen()
const page = computed(() => data.routePage(route.params.id as string))
const switching = computed(() => !!page.value && page.value.id !== route.params.id)
watch(switching, (active) => {
  if (active) void router.replace({ path: `/p/${page.value!.id}`, query: route.query, hash: route.hash })
}, { immediate: true, flush: 'post' })
watch(() => page.value?.kind === 'template', (isTpl) => {
  if (isTpl) void router.replace('/')
}, { immediate: true })
const live = computed(() => page.value && !page.value.deletedAt && page.value.kind !== 'template')

// Shared-page live sync focus & state
const pageShared = computed(() => Boolean(page.value && share.isShared(page.value.id)))
const shareState = computed(() => page.value ? share.stateOf(page.value.id) : undefined)
const shareReadonly = computed(() => Boolean(page.value && share.isReadonly(page.value.id)))
const shareRevoked = computed(() => shareState.value?.error === 'revoked')
const shareWarn = computed(() => Boolean(shareState.value?.error && shareState.value.error !== 'offline'))
const shareSyncing = computed(() => Boolean(page.value && share.isSyncing(page.value.id)))
const shareOpen = ref(false)
const shareUsed = ref(false)
const shareBtnRef = useTemplateRef<HTMLElement>('shareBtn')
function openShareSheet() {
  shareUsed.value = true
  shareOpen.value = true
}
const activeOwner = Symbol('page-route')
let activeSharedId: string | null = null
watch(() => live.value ? page.value!.id : null, (id) => {
  if (activeSharedId && activeSharedId !== id) share.releaseActivePage(activeSharedId, activeOwner)
  activeSharedId = id
  if (id) share.setActivePage(id, activeOwner)
}, { immediate: true })

/** The «+ Новая запись» line has the caret: the field steps aside */
const editing = ref(false)
/** The page note has focus: the editing bar takes the composer's slot (v23) */
const body = useBodyEditing()
const noting = computed(() => body.active.value)
/** On a computer the bar comes only for a selection, «@» and a link's address (computer delta, item 17) */
const barUp = computed(() => noting.value && (!isDesktop.value || body.face.value !== 'caret'))
const view = useTemplateRef<InstanceType<typeof PageView>>('view')
const screen = useTemplateRef<InstanceType<typeof AppScreen>>('screen')
const selecting = computed(() => Boolean(view.value?.selecting))
// Past the title block the header names the page and its tab (v23, B2)
const { collapsed } = useTitleCollapse(computed(() => screen.value?.scroller), '[data-title-block]', 'bottom', () => route.params.id)

const field = useTemplateRef<InstanceType<typeof FlowField>>('field')
const triage = useTemplateRef<InstanceType<typeof InboxTriage>>('triage')
const inbox = shallowRef<Rec[]>()
let beforeTriage = 0
let triageRestoreFrame = 0
function startTriage(roots: Rec[]) {
  beforeTriage = screen.value?.scroller?.scrollTop ?? 0
  field.value?.close()
  inbox.value = roots
}
function closeTriage() {
  inbox.value = undefined
}
watch(() => page.value?.id, closeTriage)
watch(inbox, (active) => {
  cancelAnimationFrame(triageRestoreFrame)
  triageRestoreFrame = 0
  const box = screen.value?.scroller
  if (!box) return
  screen.value?.freezeHeader('inbox-triage-restore', true)
  box.scrollTop = active ? 0 : beforeTriage
  triageRestoreFrame = requestAnimationFrame(() => {
    triageRestoreFrame = 0
    screen.value?.freezeHeader('inbox-triage-restore', false)
    screen.value?.revealHeader()
  })
}, { flush: 'post' })
onBeforeUnmount(() => {
  if (activeSharedId) share.releaseActivePage(activeSharedId, activeOwner)
  cancelAnimationFrame(triageRestoreFrame)
  screen.value?.freezeHeader('inbox-triage-restore', false)
})
useBackLayer(() => !isDesktop.value && !!inbox.value, closeTriage, 0)

useHead({ title: computed(() => `${page.value?.title || 'Без названия'} · Cerulean`) })
</script>

<template>
  <div class="flex min-h-0 flex-1">
    <AppScreen
      v-if="live && page"
      ref="screen"
      :wide-dock="!!inbox"
    >
      <template #header>
        <header
          v-if="inbox"
          class="w-full border-b border-line"
        >
          <div class="mx-auto flex h-10 w-full max-w-204 items-center justify-between px-4 text-13 text-toned lg:h-12 lg:px-8">
            <button
              type="button"
              class="hit-44 relative inline-flex h-10 cursor-pointer items-center gap-1 text-sm hover:text-highlighted lg:h-11"
              data-bulk-cancel
              data-triage-cancel
              @click="closeTriage"
            >
              <UIcon
                name="i-lucide-x"
                class="size-4"
              />
              Закрыть
            </button>
            Разбор
          </div>
        </header>
        <ScreenHeader
          v-else
          back-to="/"
          back-label="Главная"
          :collapsed="collapsed"
          :collapsed-title="view?.heading"
        >
          <template #actions>
            <button
              v-if="page.kind === 'today'"
              type="button"
              class="hit-44 relative flex size-9 shrink-0 cursor-pointer items-center justify-center rounded-item text-toned transition-colors hover:bg-hover hover:text-highlighted active:bg-pressed"
              aria-label="Найти на странице"
              @click="view?.toggleSearch()"
            >
              <UIcon
                name="i-lucide-search"
                class="size-4.5"
              />
            </button>
            <button
              v-if="pageShared"
              ref="shareBtn"
              type="button"
              class="hit-44 relative flex size-9 shrink-0 cursor-pointer items-center justify-center rounded-item transition-colors hover:bg-hover active:bg-pressed"
              :class="shareWarn ? 'text-warn hover:text-warn' : shareSyncing ? 'text-accent-ink' : 'text-toned hover:text-highlighted'"
              aria-label="Общий доступ"
              data-page-share-btn
              @click="openShareSheet"
            >
              <UIcon
                name="i-lucide-users"
                class="size-4.5"
              />
            </button>
            <PageMenu
              :page="page"
              :can-select="view?.canSelect"
              @settings="view?.openSettings()"
              @select="view?.startSelect()"
            />
          </template>
        </ScreenHeader>
      </template>

      <InboxTriage
        v-if="inbox"
        ref="triage"
        :page="page"
        :records="inbox"
        @close="closeTriage"
      />
      <div
        v-show="!inbox"
        class="mx-auto w-full lg:px-8"
        :class="view?.wide ? 'lg:max-w-none' : 'lg:max-w-204'"
      >
        <div
          v-if="shareRevoked || shareReadonly"
          class="mx-4 mt-1 mb-2 flex items-center justify-between gap-2 rounded-item px-3 py-1.5 text-xs lg:mx-0"
          :class="shareRevoked ? 'bg-warn-soft text-warn-ink' : 'bg-card text-toned'"
          data-page-share-banner
        >
          <span class="min-w-0 truncate">
            {{ shareRevoked
              ? 'Владелец закрыл доступ · локальная копия сохранена'
              : shareState?.paused
                ? 'Обмен на этом устройстве приостановлен'
                : shareState?.newer
                  ? 'Только чтение: нужна новая версия приложения'
                  : 'Только просмотр · обновляется автоматически' }}
          </span>
          <button
            type="button"
            class="hit-y-44 relative shrink-0 cursor-pointer font-medium hover:underline"
            :class="shareRevoked ? 'text-warn-ink' : 'text-accent-ink'"
            @click="shareRevoked ? share.detachShare(page.id) : openShareSheet()"
          >
            {{ shareRevoked ? 'Оставить себе' : 'Доступ' }}
          </button>
        </div>
        <PageView
          ref="view"
          :key="page.id"
          :page="page"
          :readonly="shareReadonly"
          @editing="v => editing = v"
          @triage="startTriage"
        />
      </div>

      <template
        v-if="(!isDesktop && !shareReadonly) || barUp || selecting || (inbox && !!triage?.hasTargets)"
        #dock
      >
        <div
          v-if="inbox && triage?.hasTargets"
          class="flex flex-col gap-2 border-t border-line pt-2.5"
        >
          <UButton
            v-if="triage.count > 1 && triage.missing < triage.count"
            color="neutral"
            variant="soft"
            size="lg"
            icon="i-lucide-folder-input"
            data-triage-common
            @click="triage.pick($event, 'common')"
          >
            Выбрать общую страницу
          </UButton>
          <UButton
            v-if="triage.missing"
            color="primary"
            variant="solid"
            size="lg"
            trailing-icon="i-lucide-chevron-down"
            data-triage-missing
            :data-triage-common="triage.allMissing ? '' : undefined"
            :label="triage.allMissing ? 'Выбрать общую страницу' : `Выбрать страницу · ${triage.missing}`"
            @click="triage.pick($event, triage.allMissing ? 'common' : 'missing')"
          />
          <UButton
            v-else
            color="primary"
            variant="solid"
            size="lg"
            :disabled="!triage.count || triage.applying"
            :loading="triage.applying"
            :label="triage.count ? `Переместить ${count(triage.count, RECORD_FORMS)}` : 'Переместить'"
            trailing-icon="i-lucide-arrow-right"
            data-triage-apply
            @click="triage.confirm()"
          />
        </div>
        <BulkActionBar
          v-if="selecting && view"
          :count="view.bulk.count"
          :total="view.bulk.total"
          :extra-subitems="view.bulk.extraSubitems"
          :column-only="view.bulk.columnOnly"
          :can-done="view.bulk.canDone"
          :all-done="view.bulk.allDone"
          :shop="page.template === 'shop'"
          @toggle-all="view.toggleSelectAll()"
          @done="view.bulkToggleDone()"
          @due="d => view?.bulkSetDue(d)"
          @move="view.bulkMove()"
          @remove="view.bulkRemove()"
          @cancel="view.exitSelection()"
        />
        <FlowField
          v-if="!isDesktop && !shareReadonly"
          v-show="!editing && !noting && !selecting && !inbox"
          ref="field"
          :show-starters="view?.showStarters"
          :switching-page="switching"
          :repeat-source="inbox || switching ? undefined : view?.repeatSource"
          :mode="page.kind === 'today' ? 'today' : 'page'"
          :page-id="page.kind === 'today' ? undefined : page.id"
        />
        <EditingBar v-if="barUp && !selecting && !inbox && !shareReadonly" />
      </template>
    </AppScreen>
    <div
      v-else
      class="sunk flex flex-1 flex-col items-center justify-center gap-3 p-8 text-center"
    >
      <PageTile
        glyph="doc"
        :size="36"
      />
      <p class="text-base text-highlighted">
        Страница удалена или её нет
      </p>
      <UButton to="/">
        На главную
      </UButton>
    </div>
    <PageShareSheet
      v-if="live && page && shareUsed"
      v-model:open="shareOpen"
      :page="page"
      :anchor="shareBtnRef"
    />
  </div>
</template>
