<script setup lang="ts">
// «Секция»: where a page lives, opened from «Переместить в секцию» in its «⋯».
// A move says where the page went and can be taken back.
import { ref } from 'vue'
import type { Id, Page } from '~/domain/types'
import { useDataStore } from '~/stores/data'
import { useNotify } from '~/composables/useNotify'
import { useRecordActions } from '~/composables/useRecordActions'
import AdaptiveOverlay from '../overlay/AdaptiveOverlay.vue'
import AddRow from '../common/AddRow.vue'

const props = defineProps<{ page: Page }>()
const open = defineModel<boolean>('open', { default: false })
const data = useDataStore()
const notify = useNotify()

const { undoNotice } = useRecordActions()
const saving = ref(false)

function move(to: Id | null | { name: string }) {
  if (to === props.page.sectionId) {
    open.value = false
    return
  }
  const commit = data.prepareSectionMove(props.page.id, to)
  async function attempt() {
    if (saving.value) return
    saving.value = true
    try {
      const moved = await commit()
      if (!moved) {
        notify('Страница или секция изменилась. Выберите секцию заново')
        return
      }
      open.value = false
      undoNotice(moved.section ? `Страница в секции «${moved.section.name}»` : 'Страница перенесена в «Мои страницы»', moved.undo)
    } catch {
      notify('Не удалось переместить страницу', { label: 'Повторить', run: attempt })
    } finally {
      saving.value = false
    }
  }
  void attempt()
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
          @add="name => move({ name })"
        />
      </div>
    </div>
  </AdaptiveOverlay>
</template>
