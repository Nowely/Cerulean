<script setup lang="ts">
// A line that looks like a question goes to search first; «Записать» turns it into a record
import { computed } from 'vue'
import type { Entry, Rec } from '~/domain/types'
import { useDataStore } from '~/stores/data'
import { useJournalStore } from '~/stores/journal'
import { usePeek } from '~/composables/usePeek'
import { useFindRows } from '~/composables/useFindRows'
import PageTile from '../common/PageTile.vue'

const props = defineProps<{ entry: Entry, float?: boolean }>()
const data = useDataStore()
const journal = useJournalStore()
const { peek, target } = usePeek()
const { recLine } = useFindRows()
const hits = computed(() => (props.entry.hits ?? []).map(id => data.records[id]).filter((r): r is Rec => !!r && !r.deletedAt))
</script>

<template>
  <div
    class="overflow-hidden rounded-card"
    :class="float ? 'raised bg-default shadow-float dark:ring dark:ring-inset dark:ring-line2' : 'bg-card'"
  >
    <!-- Docked, the card has a × at its top right (ComposerDock): the line stops short of it -->
    <p
      class="flex items-start gap-2 pt-2.75 pb-2.25 pl-3 text-meta leading-snug text-toned"
      :class="float ? 'pr-10' : 'pr-3'"
    >
      <UIcon
        name="i-lucide-search"
        class="mt-0.5 size-4 shrink-0"
      />
      <span>Это поиск, поэтому ничего не записано.{{ hits.length ? ' Вот что нашлось:' : '' }}</span>
    </p>
    <p
      v-if="!hits.length"
      class="px-3 pb-2.25 pl-9 text-meta text-dimmed"
    >
      Ничего похожего в записях нет.
    </p>
    <ul>
      <li
        v-for="r in hits"
        :key="r.id"
        class="border-t border-canvas"
      >
        <button
          type="button"
          class="flex min-h-11 w-full cursor-pointer items-start gap-3 px-3 py-2 text-left transition-colors hover:bg-hover active:bg-pressed"
          :class="target?.kind === 'record' && target.id === r.id ? 'bg-elevated' : ''"
          @click="peek({ kind: 'record', id: r.id })"
        >
          <span
            class="mt-1 flex w-4.5 shrink-0 justify-center"
            aria-hidden="true"
          >
            <PageTile
              :glyph="data.pages[r.pageId]?.glyph"
              :size="14"
            />
          </span>
          <span class="flex min-w-0 flex-1 flex-col gap-0.5">
            <span
              class="line-clamp-2 break-words text-15 leading-snug text-highlighted"
              :class="{ 'text-dimmed line-through': r.done }"
            >{{ r.text }}</span>
            <span class="truncate text-13 text-toned">{{ recLine(r) }}</span>
          </span>
        </button>
      </li>
    </ul>
    <div class="flex items-center gap-2 border-t border-canvas py-1 pr-1 pl-3">
      <span class="min-w-0 flex-1 text-caption font-normal text-toned">Если это дело, запиши его</span>
      <UButton
        variant="ghost"
        color="primary"
        size="lg"
        class="px-3"
        @click="journal.record(entry.id)"
      >
        Записать
      </UButton>
    </div>
  </div>
</template>
