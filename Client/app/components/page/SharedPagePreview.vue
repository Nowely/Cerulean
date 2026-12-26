<script setup lang="ts">
// Standalone read-only preview of a SharedPageDoc (used on `/s/[id]` and `/share` before joining or saving).
// Renders the page title, glyph, note, view tabs, records, subitems, and visible properties without touching useDataStore.
import { computed, ref, watch } from 'vue'
import type { Id, Rec } from '~/domain/types'
import { materializeSharedPage, type SharedPageDoc } from '~/domain/sharedPage'
import { visiblePageViews } from '~/domain/migrate'
import { filterRecords, sortRecords } from '~/domain/views'
import { formatDue } from '~/domain/dates'
import { formatRecordProp } from '~/domain/props'
import { pageColor } from '~/domain/look'
import { count } from '~/domain/text'
import { bodyOf, isEmptyDoc } from '~/domain/body'
import { useToday } from '~/composables/useNow'
import PageTile from '../common/PageTile.vue'
import CheckBox from '../common/CheckBox.vue'
import BodyView from '../body/BodyView'

const props = defineProps<{
  doc: SharedPageDoc
}>()

const today = useToday()

const materialized = computed(() => materializeSharedPage(props.doc, { localPageId: 'preview', freshIds: false }))
const page = computed(() => materialized.value.page)
const allRecords = computed(() => materialized.value.records.filter(r => !r.deletedAt))

const views = computed(() => visiblePageViews(page.value, page.value.views))
const viewId = ref<Id | null>(null)
watch(() => props.doc, () => {
  viewId.value = null
})
const currentView = computed(() => views.value.find(v => v.id === viewId.value) ?? views.value[0]!)

const topRecords = computed(() => allRecords.value.filter(r => !r.parentId))
const subitemsByParent = computed(() => {
  const map = new Map<Id, Rec[]>()
  for (const r of allRecords.value) {
    if (!r.parentId) continue
    const list = map.get(r.parentId)
    if (list) list.push(r)
    else map.set(r.parentId, [r])
  }
  for (const list of map.values()) list.sort((a, b) => a.order - b.order)
  return map
})

const shownRecords = computed(() => {
  if (!currentView.value) return [...topRecords.value].sort((a, b) => a.order - b.order)
  const filtered = filterRecords(topRecords.value, currentView.value, undefined, today.value, page.value)
  return sortRecords(filtered, currentView.value.sort, {
    page: page.value,
    propId: currentView.value.sortProp,
    dir: currentView.value.sortDir
  })
})

const openCount = computed(() => topRecords.value.filter(r => !r.done).length)
const pageBody = computed(() => bodyOf(page.value))
const hasBody = computed(() => !isEmptyDoc(pageBody.value))

function propChips(rec: Rec): string[] {
  const shownIds = currentView.value?.shown ?? []
  const out: string[] = []
  for (const field of shownIds) {
    if (field === 'due' || field === 'note') continue
    const def = page.value.props.find(p => p.id === field)
    if (!def) continue
    const text = formatRecordProp(def, rec, today.value)
    if (text) out.push(text)
  }
  return out
}
</script>

<template>
  <div
    class="flex flex-col gap-3"
    data-shared-preview
  >
    <!-- Title block -->
    <div class="flex items-start gap-2.5 px-4 pt-1 lg:px-0">
      <span class="mt-0.5 flex size-7.5 shrink-0 items-center justify-center">
        <PageTile
          :glyph="page.glyph"
          :color="pageColor(page)"
          :size="22"
          tint
        />
      </span>
      <div class="min-w-0 flex-1">
        <h1
          class="text-title text-highlighted"
          data-shared-preview-title
        >
          {{ page.title || 'Без названия' }}
        </h1>
        <p class="mt-0.5 text-meta text-toned">
          {{ count(openCount, page.noun) }}
        </p>
      </div>
    </div>

    <!-- Page note -->
    <div
      v-if="hasBody"
      class="px-4 lg:px-0"
    >
      <BodyView
        :doc="pageBody"
        class="text-body text-default"
      />
    </div>

    <!-- View tabs -->
    <div
      v-if="views.length > 1"
      class="flex items-center gap-1 overflow-x-auto overflow-y-hidden overscroll-x-contain border-b border-line px-4 lg:px-0"
    >
      <button
        v-for="v in views"
        :key="v.id"
        type="button"
        class="relative flex h-10.5 shrink-0 cursor-pointer items-center px-2.5 text-13 font-medium transition-colors"
        :class="currentView?.id === v.id ? 'text-highlighted' : 'text-toned hover:text-highlighted'"
        @click="viewId = v.id"
      >
        {{ v.name }}
        <span
          v-if="currentView?.id === v.id"
          class="absolute right-1.5 bottom-0 left-1.5 h-0.5 rounded-full bg-accent"
        />
      </button>
    </div>

    <!-- Records list -->
    <div
      v-if="shownRecords.length"
      class="flex flex-col divide-y divide-line/60 px-2 lg:px-0"
      data-shared-preview-list
    >
      <div
        v-for="rec in shownRecords"
        :key="rec.id"
        class="flex flex-col py-1.5"
      >
        <div class="flex items-start gap-2.5 px-2 py-1">
          <span
            class="mt-1 flex size-4.5 shrink-0 items-center justify-center"
            aria-hidden="true"
          >
            <CheckBox
              v-if="page.hasDone"
              :checked="rec.done"
              size="sm"
              static
            />
            <span
              v-else
              class="size-1.5 rounded-full bg-ring"
            />
          </span>
          <div class="min-w-0 flex-1">
            <span
              class="text-row"
              :class="rec.done ? 'text-dimmed line-through' : 'text-highlighted'"
            >{{ rec.text }}</span>
            <div
              v-if="rec.due || propChips(rec).length"
              class="mt-0.5 flex flex-wrap items-center gap-1.5"
            >
              <span
                v-if="rec.due"
                class="text-xs text-toned"
              >
                {{ formatDue(rec.due, today) }}
              </span>
              <span
                v-for="(chip, idx) in propChips(rec)"
                :key="idx"
                class="rounded-opt bg-card px-1.5 py-0.5 text-11 text-toned"
              >
                {{ chip }}
              </span>
            </div>
          </div>
        </div>

        <!-- Subitems -->
        <div
          v-if="subitemsByParent.get(rec.id)?.length"
          class="mt-0.5 flex flex-col gap-0.5 pl-9"
        >
          <div
            v-for="sub in subitemsByParent.get(rec.id)"
            :key="sub.id"
            class="flex items-start gap-2 px-2 py-0.5"
          >
            <span class="mt-0.5 flex shrink-0 items-center justify-center">
              <CheckBox
                :checked="sub.done"
                size="sm"
                static
              />
            </span>
            <span
              class="text-13"
              :class="sub.done ? 'text-dimmed line-through' : 'text-default'"
            >{{ sub.text }}</span>
          </div>
        </div>
      </div>
    </div>

    <p
      v-else
      class="px-4 py-6 text-meta text-toned lg:px-0"
    >
      В этом виде пока нет записей.
    </p>
  </div>
</template>
