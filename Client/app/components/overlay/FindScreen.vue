<script setup lang="ts">
// Поиск on a phone: a full screen opened focused with the keyboard up.
// Shares FindHitRow and useFindRows with FindOverlay so mobile and desktop results never drift.
import { computed, nextTick, onMounted, ref, useTemplateRef, watch } from 'vue'
import type { Id } from '~/domain/types'
import { useDataStore } from '~/stores/data'
import { FIND_STATUSES, findEmptyMessage, findHitKey } from '~/composables/useFindRows'
import type { Hit, SearchStatus } from '~/domain/search'
import { count } from '~/domain/text'
import AdaptiveOverlay from './AdaptiveOverlay.vue'
import FindHitRow from './FindHitRow.vue'

const FIND_STEP = 50

const props = defineProps<{
  groups: { label: string, hits: Hit[] }[]
  /** Debounced query matching `groups` so highlights and empty states never flash ahead of search results */
  query?: string
  /** Back from a result: the results are on screen as they were, so the keyboard stays down */
  restored?: boolean
}>()
const emit = defineEmits<{ close: [], flush: [], pick: [hit: Hit], write: [] }>()
const q = defineModel<string>('q', { required: true })
const sectionId = defineModel<Id | null>('section', { required: true })
const status = defineModel<SearchStatus>('status', { default: 'all' })

const data = useDataStore()
const where = ref(false)
const groupLimits = ref<Record<string, number>>({})
const root = useTemplateRef<HTMLElement>('root')
const input = useTemplateRef<HTMLInputElement>('input')

onMounted(async () => {
  await nextTick()
  if (props.restored) root.value?.focus({ preventScroll: true })
  else input.value?.focus()
})

const query = computed(() => (props.query ?? q.value).trim())
const total = computed(() => props.groups.reduce((n, g) => n + g.hits.length, 0))
watch([query, sectionId, status], () => {
  groupLimits.value = {}
})
function groupLimit(label: string) {
  return groupLimits.value[label] ?? FIND_STEP
}
function showMoreGroup(label: string) {
  groupLimits.value = { ...groupLimits.value, [label]: groupLimit(label) + FIND_STEP * 2 }
}
const shownGroups = computed(() => props.groups.map((g) => {
  const cap = groupLimit(g.label)
  const hits = g.hits.length <= cap ? g.hits : g.hits.slice(0, cap)
  return { label: g.label, hits, hidden: g.hits.length - hits.length }
}))
const section = computed(() => sectionId.value ? data.sections[sectionId.value] : undefined)
const emptyCopy = computed(() => findEmptyMessage({
  hasQuery: !!query.value,
  sectionName: section.value?.name,
  status: status.value
}))

function choose(id: Id | null) {
  sectionId.value = id
  where.value = false
}

function submitSearch() {
  emit('flush')
  input.value?.blur()
}
</script>

<template>
  <div
    ref="root"
    tabindex="-1"
    class="fixed inset-x-0 top-0 z-50 flex h-(--vvh,100dvh) flex-col bg-canvas pt-[env(safe-area-inset-top)] outline-none"
    role="dialog"
    aria-modal="true"
    aria-label="Поиск"
    @keydown.esc="e => { if (!e.defaultPrevented && !where) emit('close') }"
  >
    <div class="flex h-12 shrink-0 items-center gap-1 pr-1 pl-4">
      <label class="flex h-11 min-w-0 flex-1 items-center gap-2 rounded-chip border border-line bg-card pl-3 text-toned transition-colors focus-within:border-accent dark:border-line2 dark:focus-within:border-accent">
        <UIcon
          name="i-lucide-search"
          class="size-4 shrink-0"
        />
        <input
          ref="input"
          v-model="q"
          type="search"
          enterkeyhint="search"
          class="h-11 min-w-0 flex-1 bg-transparent text-input text-highlighted outline-none placeholder:text-dimmed"
          :placeholder="section ? 'Найти' : 'Поиск по всем страницам'"
          aria-label="Найти"
          @keydown.enter.prevent="submitSearch"
        >
        <button
          v-if="q"
          type="button"
          class="flex size-11 shrink-0 cursor-pointer items-center justify-center text-toned"
          aria-label="Очистить"
          @click="q = ''; input?.focus()"
        >
          <UIcon
            name="i-lucide-x"
            class="size-4"
          />
        </button>
      </label>
      <button
        type="button"
        class="hit-44 relative h-11 shrink-0 cursor-pointer rounded-item px-2.5 text-sm font-medium text-toned transition-colors hover:text-highlighted active:bg-pressed"
        @click="emit('close')"
      >
        Отмена
      </button>
    </div>
    <div class="flex shrink-0 flex-wrap gap-2 px-4 pt-1 pb-2">
      <AdaptiveOverlay
        v-if="data.sectionList.length"
        v-model:open="where"
        title="Где искать"
      >
        <template #trigger>
          <button
            type="button"
            class="hit-y-44 relative inline-flex h-9 max-w-full min-w-0 cursor-pointer items-center gap-1.5 rounded-chip pr-2.5 pl-3 text-sm ring-1 ring-inset transition-colors"
            :class="section ? 'bg-accent-soft text-accent-ink ring-accent/40' : 'bg-card text-toned ring-line active:bg-pressed dark:ring-line2'"
            aria-haspopup="dialog"
            :aria-expanded="where"
          >
            <span class="truncate">{{ section ? `Секция «${section.name}»` : 'Все секции' }}</span>
            <UIcon
              name="i-lucide-chevron-down"
              class="size-3.5 shrink-0"
              :class="section ? '' : 'text-dimmed'"
            />
          </button>
        </template>
        <ul class="pb-2">
          <li
            v-for="s in [null, ...data.sectionList]"
            :key="s?.id ?? 'all'"
          >
            <button
              type="button"
              class="flex min-h-11 w-full cursor-pointer items-center gap-3 rounded-chip px-3 text-left text-sm text-highlighted active:bg-pressed"
              @click="choose(s?.id ?? null)"
            >
              <span class="min-w-0 flex-1 truncate">{{ s?.name ?? 'Все секции' }}</span>
              <UIcon
                v-if="(s?.id ?? null) === sectionId"
                name="i-lucide-check"
                class="size-4 text-accent"
              />
            </button>
          </li>
        </ul>
      </AdaptiveOverlay>
      <button
        v-for="st in FIND_STATUSES"
        :key="st.value"
        type="button"
        class="hit-y-44 relative inline-flex h-9 cursor-pointer items-center rounded-chip px-3 text-sm ring-1 ring-inset transition-colors"
        :class="status === st.value ? 'bg-accent-soft font-medium text-accent-ink ring-accent/40' : 'bg-card text-toned ring-line active:bg-pressed dark:ring-line2'"
        :aria-pressed="status === st.value"
        @click="status = st.value"
      >
        {{ st.label }}
      </button>
    </div>
    <p
      class="sr-only"
      aria-live="polite"
    >
      {{ query ? (total ? `Найдено: ${count(total, ['результат', 'результата', 'результатов'])}` : 'Ничего не нашлось') : '' }}
    </p>
    <div
      class="min-h-0 flex-1 overflow-y-auto overscroll-contain pr-2 pb-[max(env(safe-area-inset-bottom),1rem)] pl-2"
    >
      <section
        v-for="g in shownGroups"
        :key="g.label"
        :aria-label="g.label"
      >
        <h2 class="px-2 pt-2.5 pb-1 text-cap text-toned">
          {{ g.label }}
        </h2>
        <ul>
          <li
            v-for="h in g.hits"
            :key="findHitKey(h)"
            class="flex items-start rounded-card active:bg-pressed"
          >
            <FindHitRow
              :hit="h"
              :query="query"
              layout="mobile"
              @pick="emit('pick', h)"
            />
          </li>
        </ul>
        <button
          v-if="g.hidden > 0"
          type="button"
          class="hit-44 relative mt-1 flex h-10 cursor-pointer items-center rounded-item px-2 text-sm text-accent-ink hover:bg-hover active:bg-pressed"
          @click="showMoreGroup(g.label)"
        >
          Показать ещё {{ g.hidden }}
        </button>
      </section>
      <div
        v-if="query && !total"
        class="px-2 pt-4"
      >
        <p class="text-record font-medium text-highlighted">
          Ничего не нашлось
        </p>
        <p class="mt-1 text-meta text-toned">
          {{ emptyCopy }}
        </p>
        <div class="-mx-2.5 mt-1.5 flex flex-wrap gap-x-1">
          <button
            v-if="section"
            type="button"
            class="min-h-11 cursor-pointer whitespace-nowrap rounded-chip px-2.5 text-sm font-medium text-accent-ink active:bg-pressed"
            @click="sectionId = null"
          >
            Искать везде
          </button>
          <button
            v-if="status !== 'all'"
            type="button"
            class="min-h-11 cursor-pointer whitespace-nowrap rounded-chip px-2.5 text-sm font-medium text-accent-ink active:bg-pressed"
            @click="status = 'all'"
          >
            Показать все
          </button>
          <button
            type="button"
            class="min-h-11 min-w-0 cursor-pointer truncate rounded-chip px-2.5 text-sm font-medium text-accent-ink active:bg-pressed"
            @click="emit('write')"
          >
            Записать «{{ query }}»
          </button>
        </div>
      </div>
      <div
        v-else-if="!query && !total"
        class="px-2 pt-6"
      >
        <p class="text-meta text-toned">
          {{ emptyCopy }}
        </p>
        <button
          v-if="status !== 'all' || section"
          type="button"
          class="-mx-2.5 mt-1.5 min-h-11 cursor-pointer rounded-chip px-2.5 text-sm font-medium text-accent-ink active:bg-pressed"
          @click="status = 'all'; sectionId = null"
        >
          Показать все
        </button>
      </div>
    </div>
  </div>
</template>
