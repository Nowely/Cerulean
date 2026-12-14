<script setup lang="ts">
// «Секция»: where a page lives. From the property line of a new page and from «Переместить в секцию» in its
// «⋯». A move says where the page went and can be taken back. With `menu` and a trigger in the default slot (a new
// page's «Секция» line) it opens on desktop as a menu at that line (v24 fixes desktop, 4), a sheet on a phone.
import { computed } from 'vue'
import type { Id, Page } from '~/domain/types'
import { useDataStore } from '~/stores/data'
import { useNotify } from '~/composables/useNotify'
import { useScreen } from '~/composables/useScreen'
import { useLater } from '~/composables/useLater'
import { useBackLayer } from '~/composables/useBackLayer'
import AdaptiveOverlay from '../overlay/AdaptiveOverlay.vue'
import AddRow from '../common/AddRow.vue'

const props = defineProps<{ page: Page, menu?: boolean }>()
const open = defineModel<boolean>('open', { default: false })
const data = useDataStore()
const notify = useNotify()
const { isDesktop } = useScreen()
const later = useLater()

function move(to: Id | null) {
  open.value = false
  const from = props.page.sectionId
  if (to === from) return
  const id = props.page.id
  data.updatePage(id, { sectionId: to })
  const label = to ? `Страница в секции «${data.sections[to]?.name ?? ''}»` : 'Страница перенесена в «Мои страницы»'
  notify(label, {
    label: 'Отменить',
    run: () => data.updatePage(id, { sectionId: from && data.sections[from] ? from : null })
  })
}

function createAndMove(name: string) {
  const sec = data.createSection(name)
  move(sec.id)
}

const asMenu = computed(() => props.menu && isDesktop.value)
useBackLayer(() => !!asMenu.value && open.value, () => {
  open.value = false
})
const items = computed(() => [null, ...data.sectionList].map(s => ({
  label: s?.name ?? 'Мои страницы',
  type: 'checkbox' as const,
  checked: (s?.id ?? null) === props.page.sectionId,
  onSelect: () => move(s?.id ?? null)
})))

function openNow() {
  open.value = true
  void later.load()
}
</script>

<template>
  <LazyUDropdownMenu
    v-if="asMenu && later.ready.value"
    v-model:open="open"
    :items="items"
    :content="{ align: 'start' }"
    :ui="{ content: 'w-60' }"
  >
    <slot />
  </LazyUDropdownMenu>
  <span
    v-else-if="$slots.default"
    class="contents"
    @click="openNow"
  >
    <slot />
  </span>
  <AdaptiveOverlay
    v-if="!asMenu"
    v-model:open="open"
    title="Секция"
    dialog
  >
    <div class="flex flex-col pb-2">
      <button
        v-for="s in [null, ...data.sectionList]"
        :key="s?.id ?? 'none'"
        type="button"
        class="flex min-h-11 w-full cursor-pointer items-center gap-2.5 rounded-chip px-3 text-left text-sm text-highlighted hover:bg-muted active:bg-pressed lg:min-h-10"
        @click="move(s?.id ?? null)"
      >
        <span class="min-w-0 flex-1 truncate">{{ s?.name ?? 'Мои страницы' }}</span>
        <UIcon
          v-if="(s?.id ?? null) === page.sectionId"
          name="i-lucide-check"
          class="size-4.5 text-accent"
        />
      </button>
      <div class="mt-1 border-t border-default pt-1">
        <AddRow
          label="Новая секция"
          @add="createAndMove"
        />
      </div>
    </div>
  </AdaptiveOverlay>
</template>
