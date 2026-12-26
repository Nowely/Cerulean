<script setup lang="ts">
// «Сохранить копию» under the sections of Главная while the browser may clear the data (see `copyDue`).
// An action row like the key row: a tap opens the one format choice (v23, M11), a pick downloads the copy and the
// row goes; × is «Не сейчас» for a month.
import { computed } from 'vue'
import { useDataStore } from '~/stores/data'
import { useCloudStore } from '~/stores/cloud'
import { useNow, useToday } from '~/composables/useNow'
import { useSide } from '~/composables/useSide'
import { copyDue } from '~/domain/keep'
import { formatDate } from '~/domain/dates'
import CopyMenu from '../settings/CopyMenu.vue'

defineProps<{ compact?: boolean }>()
const data = useDataStore()
const cloud = useCloudStore()
const now = useNow()
const today = useToday()
const side = useSide()

const due = computed(() => {
  if (data.storageError || data.persisted || cloud.working) return false
  const recs = data.settings.copiedAt ? [] : Object.values(data.records)
  return copyDue(data.settings, recs, now.value, data.persisted, cloud.working)
})
const last = computed(() => data.settings.copiedAt ? `Последняя копия ${formatDate(data.settings.copiedAt, today.value)}` : 'Копию ещё не сохраняли')
</script>

<template>
  <div
    v-if="due"
    class="mt-3 flex items-center rounded-card transition-colors"
    :class="side ? 'hover:bg-side-hover' : 'hover:bg-hover'"
  >
    <CopyMenu align="start">
      <button
        type="button"
        class="flex min-w-0 flex-1 cursor-pointer items-center gap-2.5 rounded-card px-2.5 text-left active:bg-pressed"
        :class="compact ? 'min-h-9 py-1' : 'min-h-12 py-1.5'"
      >
        <UIcon
          name="i-lucide-download"
          class="size-4.5 shrink-0 text-toned"
        />
        <span class="flex min-w-0 flex-1 flex-col gap-px">
          <span
            class="truncate text-row"
            :class="compact ? 'text-toned' : 'text-default'"
          >Сохранить копию</span>
          <span
            v-if="!compact"
            class="truncate text-meta text-toned"
          >{{ last }}</span>
        </span>
      </button>
    </CopyMenu>
    <button
      type="button"
      class="hit-44 relative mr-1.5 flex size-9 shrink-0 cursor-pointer items-center justify-center rounded-item text-dimmed hover:text-highlighted"
      aria-label="Не сейчас"
      @click="data.setSettings({ copyHiddenAt: Date.now() })"
    >
      <UIcon
        name="i-lucide-x"
        class="size-4.5"
      />
    </button>
  </div>
</template>
