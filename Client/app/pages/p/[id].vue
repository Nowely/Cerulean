<script setup lang="ts">
// A page opened from navigation: full, with its field (main flow, item 12). A page with no records and no kind has
// «Начать с» in the field's place while nothing is written (item 16); the editing bar takes the slot while its text has
// the caret, and the «+ Новая запись» line takes it while that line is open.
// On a computer the page is on the right beside Главная (computer delta, items 4, 5, 17, 18): no way back, only «⋯» at
// the window's top-right; no field of its own (Главная's is the one), the bar only for a selection, «@» or an address,
// and «Начать с» sits under the title
import { computed, nextTick, ref, useTemplateRef } from 'vue'
import { useHead, useRoute } from '#imports'
import { useDataStore } from '~/stores/data'
import { useScreen } from '~/composables/useScreen'
import { useTitleCollapse } from '~/composables/useTitleCollapse'
import AppScreen from '~/components/shell/AppScreen.vue'
import ScreenHeader from '~/components/shell/ScreenHeader.vue'
import PageView from '~/components/page/PageView.vue'
import PageMenu from '~/components/page/PageMenu.vue'
import PageTile from '~/components/common/PageTile.vue'
import FlowField from '~/components/composer/FlowField.vue'
import PageStarters from '~/components/page/PageStarters.vue'
import BulkActionBar from '~/components/page/BulkActionBar.vue'
import EditingBar from '~/components/body/EditingBar.vue'
import { useBodyEditing } from '~/composables/useBodyEditing'

const route = useRoute()
const data = useDataStore()
const { isDesktop } = useScreen()
const page = computed(() => data.pages[route.params.id as string])
const live = computed(() => page.value && !page.value.deletedAt)
/** The title of a page with no kind, or the «+ Новая запись» line, has the caret: the field steps aside */
const editing = ref(false)
/** The page note has focus: the editing bar takes the composer's slot (v23) */
const body = useBodyEditing()
const noting = computed(() => body.on('main'))
/** On a computer the bar comes only for a selection, «@» and a link's address (computer delta, item 17) */
const barUp = computed(() => noting.value && (!isDesktop.value || body.face.value !== 'caret'))
const view = useTemplateRef<InstanceType<typeof PageView>>('view')
const screen = useTemplateRef<InstanceType<typeof AppScreen>>('screen')
const flowField = useTemplateRef<InstanceType<typeof FlowField>>('flowField')
const selecting = computed(() => Boolean(view.value?.selecting))
// Past the title block the header names the page and its tab (v23, B2)
const { collapsed } = useTitleCollapse(computed(() => screen.value?.scroller), '[data-rows]', 'top', () => route.params.id)

/** On mobile a starter switches from «Начать с» to the docked FlowField and focuses it so the keyboard stays up */
async function onStarterPicked() {
  await nextTick()
  flowField.value?.focus()
}

useHead({ title: computed(() => `${page.value?.title || 'Без названия'} · Cerulean`) })
</script>

<template>
  <div class="flex min-h-0 flex-1">
    <AppScreen
      v-if="live && page"
      ref="screen"
    >
      <template #header>
        <ScreenHeader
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
            <PageMenu
              :page="page"
              :can-select="view?.canSelect"
              @settings="view?.openSettings()"
              @select="view?.startSelect()"
            />
          </template>
        </ScreenHeader>
      </template>

      <div
        class="mx-auto w-full lg:px-8"
        :class="view?.wide ? 'lg:max-w-none' : 'lg:max-w-204'"
      >
        <PageView
          ref="view"
          :key="page.id"
          :page="page"
          @editing="v => editing = v"
        />
      </div>

      <template
        v-if="!isDesktop || barUp || selecting"
        #dock
      >
        <BulkActionBar
          v-if="selecting && view"
          :count="view.bulk.count"
          :total="view.bulk.total"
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
        <template v-if="!isDesktop">
          <PageStarters
            v-if="view?.undecided && !noting && !selecting"
            :page="page"
            @picked="onStarterPicked"
          />
          <FlowField
            v-else
            v-show="!editing && !noting && !selecting"
            ref="flowField"
            :key="page.id"
            :mode="page.kind === 'today' ? 'today' : 'page'"
            :page-id="page.kind === 'today' ? undefined : page.id"
          />
        </template>
        <EditingBar v-if="barUp && !selecting" />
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
  </div>
</template>
