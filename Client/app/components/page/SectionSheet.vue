<script setup lang="ts">
// «Секция»: where a page lives, opened from «Переместить в секцию» in its «⋯».
// A move says where the page went and can be taken back.
import { ref } from 'vue'
import type { Id, Page } from '~/domain/types'
import { useDataStore } from '~/stores/data'
import { useNotify } from '~/composables/useNotify'
import AdaptiveOverlay from '../overlay/AdaptiveOverlay.vue'
import AddRow from '../common/AddRow.vue'

const props = defineProps<{ page: Page }>()
const open = defineModel<boolean>('open', { default: false })
const data = useDataStore()
const notify = useNotify()

const saving = ref(false)

function moved(id: Id, from: Id | null, to: Id | null) {
  open.value = false
  const label = to ? `Страница в секции «${data.sections[to]?.name ?? ''}»` : 'Страница перенесена в «Мои страницы»'
  notify(label, {
    label: 'Отменить',
    run: () => {
      if (data.pages[id]?.sectionId !== to) return
      data.updatePage(id, { sectionId: from && data.sections[from] ? from : null })
    }
  })
}

function move(to: Id | null) {
  if (saving.value) return
  const { id, sectionId } = props.page
  if (to === sectionId) {
    open.value = false
    return
  }
  data.updatePage(id, { sectionId: to })
  moved(id, sectionId, to)
}

async function createAndMove(name: string) {
  if (saving.value) return
  const { id, sectionId } = props.page
  saving.value = true
  try {
    const to = await data.createSectionForPage(id, name)
    if (to) moved(id, sectionId, to)
    else notify('Страница уже перемещена или удалена')
  } catch {
    notify('Не удалось создать секцию', { label: 'Повторить', run: () => createAndMove(name) })
  } finally {
    saving.value = false
  }
}
</script>

<template>
  <AdaptiveOverlay
    v-model:open="open"
    title="Секция"
    dialog
  >
    <div
      class="flex flex-col pb-2"
      :inert="saving"
    >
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
