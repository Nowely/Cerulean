<script setup lang="ts">
// «Секция»: where a page lives, opened from «Переместить в секцию» in its «⋯».
// A move says where the page went and can be taken back.
import type { Id, Page } from '~/domain/types'
import { useDataStore } from '~/stores/data'
import { useNotify } from '~/composables/useNotify'
import AdaptiveOverlay from '../overlay/AdaptiveOverlay.vue'
import AddRow from '../common/AddRow.vue'

const props = defineProps<{ page: Page }>()
const open = defineModel<boolean>('open', { default: false })
const data = useDataStore()
const notify = useNotify()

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
</script>

<template>
  <AdaptiveOverlay
    v-model:open="open"
    title="Секция"
    dialog
  >
    <div class="flex flex-col pb-2">
      <button
        v-for="s in [null, ...data.sectionList]"
        :key="s?.id ?? 'none'"
        type="button"
        class="flex min-h-11 w-full cursor-pointer items-center gap-2.5 rounded-chip px-3 text-left text-sm text-highlighted hover:bg-hover active:bg-pressed lg:min-h-10"
        @click="move(s?.id ?? null)"
      >
        <span class="min-w-0 flex-1 truncate">{{ s?.name ?? 'Мои страницы' }}</span>
        <UIcon
          v-if="(s?.id ?? null) === page.sectionId"
          name="i-lucide-check"
          class="size-4.5 text-accent"
        />
      </button>
      <div class="mt-1 border-t border-line pt-1">
        <AddRow
          label="Новая секция"
          :submit-on-blur="false"
          @add="createAndMove"
        />
      </div>
    </div>
  </AdaptiveOverlay>
</template>
