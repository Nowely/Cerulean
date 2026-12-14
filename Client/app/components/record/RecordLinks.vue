<script setup lang="ts">
// «Связано»: records and pages linked to a record (or backlinks to a page), whichever side made the link.
// Shows «Выполнено X из Y» only when linked records actually belong to task pages (`hasDone: true`).
import { computed } from 'vue'
import type { Id, Page, Rec } from '~/domain/types'
import { useDataStore, type Related } from '~/stores/data'
import { useNow } from '~/composables/useNow'
import { usePeek } from '~/composables/usePeek'
import { pageSubline } from '~/domain/summary'
import { pageColor } from '~/domain/look'
import PageTile from '../common/PageTile.vue'
import RecordLine from './RecordLine.vue'

const props = withDefaults(defineProps<{ rec?: Rec, targetId?: Id, readonly?: boolean }>(), { readonly: false })
const data = useDataStore()
const now = useNow()
const peek = usePeek()

const id = computed(() => props.rec?.id ?? props.targetId ?? '')
const links = computed(() => id.value ? data.relatedOf(id.value) : [])
const taskLinkedRecs = computed(() =>
  links.value.flatMap(l => l.hit.kind === 'record' && data.pages[l.hit.rec.pageId]?.hasDone ? [l.hit.rec] : [])
)
const linkedDone = computed(() => taskLinkedRecs.value.filter(r => r.done).length)

const subline = (page: Page) => pageSubline(page, data.recordsOf(page.id), now.value, data.liveRecords)
const reason = (l: Related) => l.why === 'text' ? 'в тексте' : l.why === 'quote' && l.quote ? `«${l.quote}»` : ''
/** A page's line 2: its section and the reason, or its summary for a hand link */
function pageLine(l: Related, page: Page) {
  const why = reason(l)
  if (!why) return subline(page)
  const section = page.sectionId ? data.sections[page.sectionId]?.name : ''
  return section ? `${section} · ${why}` : why
}
</script>

<template>
  <div>
    <p
      v-if="taskLinkedRecs.length"
      class="px-2.5 pb-1 text-xs text-dimmed tabular-nums"
      data-hub-progress
    >
      Выполнено {{ linkedDone }} из {{ taskLinkedRecs.length }}
    </p>
    <ul>
      <li
        v-for="l in links"
        :key="l.hit.kind === 'page' ? l.hit.page.id : l.hit.rec.id"
      >
        <button
          v-if="l.hit.kind === 'page'"
          type="button"
          class="flex min-h-11 w-full cursor-pointer items-center gap-2.5 rounded-item px-2.5 text-left hover:bg-muted"
          @click="peek.peek({ kind: 'page', id: l.hit.page.id })"
        >
          <PageTile
            :glyph="l.hit.page.glyph"
            :color="pageColor(l.hit.page)"
          />
          <span class="flex min-w-0 flex-1 flex-col py-1">
            <span class="truncate text-record text-highlighted">{{ l.hit.page.title || 'Без названия' }}</span>
            <span
              v-if="pageLine(l, l.hit.page)"
              class="truncate text-caption text-toned"
            >{{ pageLine(l, l.hit.page) }}</span>
          </span>
        </button>
        <RecordLine
          v-else
          :rec="l.hit.rec"
          density="list"
          :reason="reason(l)"
          @open="peek.peek({ kind: 'record', id: l.hit.rec.id })"
        />
      </li>
    </ul>
  </div>
</template>
