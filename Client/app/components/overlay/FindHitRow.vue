<script setup lang="ts">
// Single search result row body shared between FindOverlay (desktop) and FindScreen (phone).
// Renders the leading icon/RecordMark, query-highlighted title, metadata subtitle, and matched body snippet.
import { computed } from 'vue'
import type { Hit } from '~/domain/search'
import { splitMatch } from '~/domain/text'
import { useDataStore } from '~/stores/data'
import { useShareStore } from '~/stores/share'
import { useFindRows } from '~/composables/useFindRows'
import { useToggleDone } from '~/composables/useToggleDone'
import PageTile from '../common/PageTile.vue'
import RecordMark from '../common/RecordMark.vue'

const props = withDefaults(defineProps<{
  hit: Hit
  query: string
  /** Desktop listbox row uses slightly tighter icon/text layout than touch buttons */
  layout?: 'desktop' | 'mobile'
}>(), { layout: 'mobile' })

const emit = defineEmits<{ pick: [] }>()

const data = useDataStore()
const share = useShareStore()
const toggleRec = useToggleDone()
const { pageLine, recLine } = useFindRows()

const trimmed = computed(() => props.query.trim())
const titleText = computed(() => props.hit.kind === 'page' ? (props.hit.page.title || 'Без названия') : props.hit.rec.text)
const titleParts = computed(() => trimmed.value ? splitMatch(titleText.value, trimmed.value) : null)
/** In «Открыто недавно» a record with its own glyph reads like a page */
const asPage = computed(() => props.hit.kind === 'record' && !trimmed.value && !!props.hit.rec.glyph)
const subtitle = computed(() => {
  if (props.hit.kind === 'page') return pageLine(props.hit.page)
  return recLine(props.hit.rec)
})
</script>

<template>
  <template v-if="layout === 'desktop'">
    <template v-if="hit.kind === 'page'">
      <span class="mt-2.25 flex size-4.5 shrink-0 items-center justify-center">
        <PageTile :glyph="hit.page.glyph" />
      </span>
      <span class="flex min-w-0 flex-1 flex-col py-2">
        <span class="truncate text-sm font-medium text-highlighted">
          <template v-if="titleParts?.mid">{{ titleParts.pre }}<mark class="rounded-xs bg-text-sel font-semibold text-highlighted dark:bg-accent/30">{{ titleParts.mid }}</mark>{{ titleParts.post }}</template>
          <template v-else>{{ titleText }}</template>
        </span>
        <span
          v-if="subtitle"
          class="truncate text-13 text-toned"
        >{{ subtitle }}</span>
        <span
          v-if="hit.snippet"
          class="truncate text-13 text-toned"
        >{{ hit.snippet.pre }}<mark class="rounded-xs bg-text-sel font-semibold text-highlighted dark:bg-accent/30">{{ hit.snippet.mid }}</mark>{{ hit.snippet.post }}</span>
      </span>
    </template>
    <template v-else>
      <RecordMark
        :rec="hit.rec"
        :page="data.pages[hit.rec.pageId]"
        :readonly="share.isReadonly(hit.rec.pageId)"
        size="sm"
        area="tight"
        class="-mx-2.75 lg:-mx-2.25"
        @toggle="toggleRec(hit.rec)"
      />
      <span class="flex min-w-0 flex-1 flex-col py-2">
        <span
          class="truncate text-sm"
          :class="hit.rec.done ? 'text-dimmed line-through' : 'text-highlighted'"
        >
          <template v-if="titleParts?.mid">{{ titleParts.pre }}<mark class="rounded-xs bg-text-sel font-semibold text-highlighted dark:bg-accent/30">{{ titleParts.mid }}</mark>{{ titleParts.post }}</template>
          <template v-else>{{ titleText }}</template>
        </span>
        <span
          v-if="subtitle"
          class="truncate text-13 text-toned"
        >{{ subtitle }}</span>
        <span
          v-if="hit.snippet"
          class="truncate text-13 text-toned"
        >{{ hit.snippet.pre }}<mark class="rounded-xs bg-text-sel font-semibold text-highlighted dark:bg-accent/30">{{ hit.snippet.mid }}</mark>{{ hit.snippet.post }}</span>
      </span>
    </template>
  </template>
  <template v-else>
    <button
      v-if="hit.kind === 'page'"
      type="button"
      class="flex min-h-11 min-w-0 flex-1 cursor-pointer items-start gap-2.5 px-2 py-1.5 text-left"
      @click="emit('pick')"
    >
      <span class="mt-0.5 flex size-4.5 shrink-0 items-center justify-center">
        <PageTile :glyph="hit.page.glyph" />
      </span>
      <span class="flex min-w-0 flex-1 flex-col">
        <span class="truncate text-record font-medium text-highlighted">
          <template v-if="titleParts?.mid">{{ titleParts.pre }}<mark class="rounded-xs bg-text-sel font-semibold text-highlighted dark:bg-accent/30">{{ titleParts.mid }}</mark>{{ titleParts.post }}</template>
          <template v-else>{{ titleText }}</template>
        </span>
        <span
          v-if="subtitle"
          class="truncate text-meta text-toned"
        >{{ subtitle }}</span>
        <span
          v-if="hit.snippet"
          class="truncate text-meta text-toned"
        >{{ hit.snippet.pre }}<mark class="rounded-xs bg-text-sel font-semibold text-highlighted dark:bg-accent/30">{{ hit.snippet.mid }}</mark>{{ hit.snippet.post }}</span>
      </span>
    </button>
    <template v-else>
      <RecordMark
        :rec="hit.rec"
        :page="data.pages[hit.rec.pageId]"
        :readonly="share.isReadonly(hit.rec.pageId)"
        size="sm"
        area="tight"
        class="-ml-1"
        @toggle="toggleRec(hit.rec)"
      />
      <button
        type="button"
        class="flex min-h-11 min-w-0 flex-1 cursor-pointer flex-col justify-center py-1.5 pr-2 text-left"
        @click="emit('pick')"
      >
        <span
          class="truncate text-record"
          :class="[hit.rec.done ? 'text-dimmed line-through' : 'text-highlighted', asPage ? 'font-medium' : '']"
        >
          <template v-if="titleParts?.mid">{{ titleParts.pre }}<mark class="rounded-xs bg-text-sel font-semibold text-highlighted dark:bg-accent/30">{{ titleParts.mid }}</mark>{{ titleParts.post }}</template>
          <template v-else>{{ titleText }}</template>
        </span>
        <span
          v-if="subtitle"
          class="truncate text-meta text-toned"
        >{{ subtitle }}</span>
        <span
          v-if="hit.snippet"
          class="truncate text-meta text-toned"
        >{{ hit.snippet.pre }}<mark class="rounded-xs bg-text-sel font-semibold text-highlighted dark:bg-accent/30">{{ hit.snippet.mid }}</mark>{{ hit.snippet.post }}</span>
      </button>
    </template>
  </template>
</template>
