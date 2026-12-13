<script setup lang="ts">
// «Связано» (@Hub): records and pages linked to a record, whichever side made the link.
// Shows open/total progress when linked records include tasks, and lets you capture a new linked
// record directly in place via AddRow so any record acts as an effortless lightweight project hub.
import { computed } from 'vue'
import type { Page, Rec } from '~/domain/types'
import { useDataStore, type Related } from '~/stores/data'
import { useNow } from '~/composables/useNow'
import { usePeek } from '~/composables/usePeek'
import { pageSubline } from '~/domain/summary'
import { onlyCollects } from '~/domain/collect'
import PageTile from '../common/PageTile.vue'
import AddRow from '../common/AddRow.vue'
import RecordLine from './RecordLine.vue'

const props = withDefaults(defineProps<{ rec: Rec, readonly?: boolean }>(), { readonly: false })
const data = useDataStore()
const now = useNow()
const peek = usePeek()

const links = computed(() => data.relatedOf(props.rec.id))
const linkedRecs = computed(() => links.value.flatMap(l => l.hit.kind === 'record' ? [l.hit.rec] : []))
const linkedDone = computed(() => linkedRecs.value.filter(r => r.done).length)

const subline = (page: Page) => pageSubline(page, data.recordsOf(page.id), now.value, data.liveRecords)
const reason = (l: Related) => l.why === 'text' ? 'в тексте' : l.why === 'quote' && l.quote ? `«${l.quote}»` : ''
/** A page's line 2: its section and the reason, or its summary for a hand link */
function pageLine(l: Related, page: Page) {
  const why = reason(l)
  if (!why) return subline(page)
  const section = page.sectionId ? data.sections[page.sectionId]?.name : ''
  return section ? `${section} · ${why}` : why
}

function addLinked(text: string) {
  const own = data.pages[props.rec.pageId]
  const target = own && own.kind !== 'today' && !onlyCollects(own) ? own : data.inbox
  data.addRecord({
    pageId: target.id,
    text,
    links: [props.rec.id]
  })
}
</script>

<template>
  <div>
    <p
      v-if="linkedRecs.length"
      class="px-2.5 pb-1 text-xs text-dimmed tabular-nums"
      data-hub-progress
    >
      Выполнено {{ linkedDone }} из {{ linkedRecs.length }}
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
            :color="l.hit.page.color"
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
    <AddRow
      v-if="!readonly"
      label="Связанная запись"
      class="-mx-1 pt-0.5 lg:mx-0"
      data-hub-add
      @add="addLinked"
    />
  </div>
</template>
