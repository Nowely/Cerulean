<script setup lang="ts">
// Поиск. A full screen on a phone; on desktop a Ctrl K dialog with the found item previewed on the right.
// Both share FindHitRow and useFindRows (one result look, one filter set, one empty-state copy).
// Opening a result keeps the search query, section and status one step back in history (v22, G11).
// Nothing found offers «Искать везде» with a section chosen, and «Записать «…»», a send from Главная (v22, N19).
import { computed, nextTick, onBeforeUnmount, ref, useTemplateRef, watch } from 'vue'
import { useRoute, useRouter } from '#imports'
import type { Id } from '~/domain/types'
import { useDataStore } from '~/stores/data'
import { useUiStore } from '~/stores/ui'
import { useScreen } from '~/composables/useScreen'
import { useFind } from '~/composables/useFind'
import { pathOf, type Target } from '~/composables/usePeek'
import { FIND_STATUSES, findEmptyMessage, findHitKey } from '~/composables/useFindRows'
import { useToday } from '~/composables/useNow'
import { search, type Hit, type SearchStatus } from '~/domain/search'
import { asListed } from '~/domain/views'
import { openedHits } from '~/domain/opened'
import { useOpened } from '~/composables/useOpened'
import PageView from '../page/PageView.vue'
import RecordView from '../record/RecordView.vue'
import FindHitRow from './FindHitRow.vue'
import FindScreen from './FindScreen.vue'

const FIND_STEP = 50

const data = useDataStore()
const ui = useUiStore()
const today = useToday()
const { isDesktop } = useScreen()
const find = useFind()
const opened = useOpened()
const route = useRoute()
const router = useRouter()

const q = ref('')
const debouncedQ = ref('')
let qTimer: ReturnType<typeof setTimeout> | undefined
watch(q, (v) => {
  clearTimeout(qTimer)
  if (v === debouncedQ.value) return
  if (!v.trim()) {
    debouncedQ.value = ''
    return
  }
  qTimer = setTimeout(() => {
    debouncedQ.value = v
  }, 80)
})
onBeforeUnmount(() => clearTimeout(qTimer))

/** One section, or every section */
const sectionId = ref<Id | null>(null)
const status = ref<SearchStatus>('all')
/** Back from a result: Поиск shows what it showed, and the phone keeps the keyboard down */
const restored = ref(false)
const active = ref(0)
const activeKey = ref<string | null>(null)
const groupLimits = ref<Record<string, number>>({})
const input = useTemplateRef<HTMLInputElement>('input')
const listEl = useTemplateRef<HTMLUListElement>('listEl')

const open = computed({
  get: () => find.isOpen.value,
  set: (v) => {
    if (!v) find.close()
  }
})
watch([open, debouncedQ, sectionId, status], () => {
  groupLimits.value = {}
})
watch(open, async (v) => {
  if (!v) return
  clearTimeout(qTimer)
  const kept = route.query.find
  const inSection = route.query.in
  // ?find opens a fresh search. ?find= restores the recent list without raising the phone keyboard.
  restored.value = typeof kept === 'string'
  const nextQ = typeof kept === 'string' ? kept : ''
  q.value = nextQ
  debouncedQ.value = nextQ
  sectionId.value = typeof inSection === 'string' && data.sections[inSection] ? inSection : null
  status.value = FIND_STATUSES.find(s => s.value === route.query.findStatus)?.value ?? 'all'
  active.value = 0
  activeKey.value = null
  groupLimits.value = {}
  await nextTick()
  input.value?.focus()
}, { immediate: true })

const sections = computed(() => [
  { label: 'Все секции', value: 'all' },
  ...data.sectionList.map(s => ({ label: s.name, value: s.id }))
])
/** The desktop select says 'all' for «Все секции» */
const sectionValue = computed({
  get: () => sectionId.value ?? 'all',
  set: (v: string) => {
    sectionId.value = v === 'all' ? null : v
  }
})
const section = computed(() => sectionId.value ? data.sections[sectionId.value] : undefined)

const groups = computed<{ label: string, hits: Hit[] }[]>(() => {
  if (!open.value) return []
  const inSection = sectionId.value
  const term = debouncedQ.value.trim()
  if (!term) {
    // The six things opened last, pages and records, newest first (v24, item 16)
    const hits = openedHits(opened.list.value, data.pages, data.records, inSection)
      .filter((h) => {
        if (status.value === 'all') return true
        if (h.kind !== 'record') return false
        const listed = asListed(h.rec, data.leaving)
        return status.value === 'open' ? !listed.done : (!listed.done && !!listed.due)
      })
    return hits.length ? [{ label: 'Открыто недавно', hits }] : []
  }
  const hits = search(term, data.livePages.filter(p => p.kind !== 'today'), data.liveRecords, {
    titlesOnly: false,
    sectionId: inSection,
    status: status.value,
    now: today.value,
    nameOf: data.nameOf,
    leaving: data.leaving
  })
  return [
    { label: 'Страницы', hits: hits.filter(h => h.kind === 'page') },
    { label: 'Записи', hits: hits.filter(h => h.kind === 'record') }
  ].filter(g => g.hits.length)
})

function groupLimit(label: string) {
  return groupLimits.value[label] ?? FIND_STEP
}
function showMoreGroup(label: string) {
  groupLimits.value = { ...groupLimits.value, [label]: groupLimit(label) + FIND_STEP * 2 }
}

const optionId = (key: string) => 'find-' + encodeURIComponent(key)
const indexedGroups = computed(() => {
  let idx = 0
  return groups.value.map((g) => {
    const cap = groupLimit(g.label)
    const shown = g.hits.length <= cap ? g.hits : g.hits.slice(0, cap)
    return {
      label: g.label,
      hidden: g.hits.length - shown.length,
      items: shown.map(hit => ({ hit, key: findHitKey(hit), idx: idx++ }))
    }
  })
})
const flat = computed(() => indexedGroups.value.flatMap(g => g.items.map(i => i.hit)))
watch(flat, (list) => {
  if (activeKey.value) {
    const keep = list.findIndex(h => findHitKey(h) === activeKey.value)
    if (keep >= 0) {
      active.value = keep
      return
    }
  }
  active.value = 0
  activeKey.value = list[0] ? findHitKey(list[0]) : null
})
function selectIdx(idx: number) {
  active.value = idx
  const hit = flat.value[idx]
  activeKey.value = hit ? findHitKey(hit) : null
}
watch(active, (idx) => {
  void nextTick(() => {
    listEl.value?.querySelector<HTMLElement>(`[data-find-idx="${idx}"]`)?.scrollIntoView({ block: 'nearest' })
  })
})
const current = computed(() => flat.value[active.value])
const none = computed(() => !!debouncedQ.value.trim() && !flat.value.length)
const emptyCopy = computed(() => findEmptyMessage({
  hasQuery: !!debouncedQ.value.trim(),
  sectionName: section.value?.name,
  status: status.value
}))

const targetOf = (h: Hit): Target => h.kind === 'page' ? { kind: 'page', id: h.page.id } : { kind: 'record', id: h.rec.id }

async function go(h: Hit) {
  const t = targetOf(h)
  await router.replace({
    query: {
      ...route.query,
      peek: undefined,
      find: q.value.trim(),
      in: sectionId.value ?? undefined,
      findStatus: status.value === 'all' ? undefined : status.value
    }
  })
  await router.push(pathOf(t))
}

function pick(h: Hit) {
  void go(h)
}

function closeScreen() {
  open.value = false
}

function flushQuery() {
  clearTimeout(qTimer)
  debouncedQ.value = q.value
}

/** «Записать «гараж»»: closes Поиск and sends through Главная's composer without hijacking an open desktop page */
function write() {
  const t = q.value.trim()
  if (!t) return
  ui.outbox = t
  if (isDesktop.value) find.close()
  else void router.replace('/')
}

function clearOrClose() {
  if (q.value) {
    q.value = ''
    debouncedQ.value = ''
    input.value?.focus()
  } else {
    open.value = false
  }
}

async function onKey(e: KeyboardEvent) {
  const inListNav = e.target === input.value || (e.target instanceof Node && !!listEl.value?.contains(e.target))
  if (e.key === 'ArrowDown' && inListNav) {
    e.preventDefault()
    selectIdx(Math.min(Math.max(0, flat.value.length - 1), active.value + 1))
  } else if (e.key === 'ArrowUp' && inListNav) {
    e.preventDefault()
    selectIdx(Math.max(0, active.value - 1))
  } else if (e.key === 'Enter' && e.target === input.value && !e.isComposing) {
    e.preventDefault()
    if (q.value !== debouncedQ.value) {
      flushQuery()
      // Let the results watcher restore the selected key or choose the new first hit.
      await nextTick()
    }
    if (current.value) void go(current.value)
  }
}
</script>

<template>
  <UModal
    v-if="isDesktop"
    v-model:open="open"
    title="Поиск"
    :ui="{ content: 'max-w-220 top-[10dvh] translate-y-0 sm:max-w-220 dark:ring-line2', overlay: 'bg-scrim' }"
  >
    <template #content>
      <div
        class="flex h-[min(38rem,80dvh)] flex-col"
        @keydown="onKey"
      >
        <div class="shrink-0 px-4 pt-3.5 pb-3">
          <label class="flex h-11 items-center gap-2.5 rounded-chip border border-line bg-card pl-3 text-toned transition-colors focus-within:border-accent dark:border-line2 dark:focus-within:border-accent">
            <UIcon
              name="i-lucide-search"
              class="size-4.5 shrink-0"
            />
            <input
              ref="input"
              v-model="q"
              class="h-11 min-w-0 flex-1 bg-transparent text-input text-highlighted outline-none placeholder:text-dimmed"
              :placeholder="section ? 'Найти' : 'Поиск по всем страницам'"
              aria-label="Найти"
              role="combobox"
              aria-expanded="true"
              aria-controls="find-list"
              :aria-activedescendant="current ? optionId(findHitKey(current)) : undefined"
            >
            <button
              type="button"
              class="flex size-11 shrink-0 cursor-pointer items-center justify-center hover:text-highlighted"
              :aria-label="q ? 'Стереть' : 'Закрыть'"
              @click="clearOrClose"
            >
              <UIcon
                name="i-lucide-x"
                class="size-4.5"
              />
            </button>
          </label>
        </div>
        <div class="flex shrink-0 flex-wrap items-center gap-1.5 border-b border-line px-4 pb-3">
          <USelect
            v-if="data.sectionList.length"
            v-model="sectionValue"
            :items="sections"
            :icon="section ? 'i-lucide-check' : undefined"
            :class="section ? 'bg-accent-soft text-accent-ink ring-accent' : 'bg-btn ring-0 hover:bg-btn-pressed'"
            :ui="{ leadingIcon: 'text-accent-ink', trailingIcon: section ? 'text-accent-ink' : '' }"
          >
            <template #default>
              {{ section ? `Секция «${section.name}»` : 'Все секции' }}
            </template>
          </USelect>
          <button
            v-for="st in FIND_STATUSES"
            :key="st.value"
            type="button"
            class="inline-flex h-8 cursor-pointer items-center rounded-chip px-2.5 text-13 transition-colors"
            :class="status === st.value ? 'bg-accent-soft font-medium text-accent-ink ring-1 ring-inset ring-accent/50' : 'bg-btn text-toned hover:bg-btn-pressed hover:text-highlighted'"
            :aria-pressed="status === st.value"
            @click="status = st.value"
          >
            {{ st.label }}
          </button>
        </div>
        <div class="flex min-h-0 flex-1">
          <ul
            id="find-list"
            ref="listEl"
            role="listbox"
            class="min-h-0 overflow-y-auto overscroll-contain p-2"
            :class="none ? 'flex-1' : 'w-3/5 shrink-0 border-r border-line'"
            aria-label="Найденное"
          >
            <template
              v-for="g in indexedGroups"
              :key="g.label"
            >
              <li
                class="px-2 pt-2.5 pb-1 text-cap text-toned"
                role="presentation"
              >
                {{ g.label }}
              </li>
              <li
                v-for="item in g.items"
                :id="optionId(item.key)"
                :key="item.key"
                role="option"
                :data-find-idx="item.idx"
                :aria-selected="item.idx === active"
                class="flex min-h-11 cursor-pointer items-start gap-3 rounded-chip px-2"
                :class="item.idx === active ? 'bg-elevated' : 'hover:bg-hover'"
                @mouseenter="selectIdx(item.idx)"
                @click="pick(item.hit)"
              >
                <FindHitRow
                  :hit="item.hit"
                  :query="debouncedQ"
                  layout="desktop"
                />
                <UKbd
                  v-if="item.idx === active"
                  value="enter"
                  class="self-center"
                />
              </li>
              <li
                v-if="g.hidden > 0"
                role="presentation"
                class="px-2 pt-1"
              >
                <button
                  type="button"
                  class="flex h-9 cursor-pointer items-center rounded-item px-2 text-sm text-accent-ink hover:bg-hover active:bg-pressed"
                  @click="showMoreGroup(g.label)"
                >
                  Показать ещё {{ g.hidden }}
                </button>
              </li>
            </template>
            <li
              v-if="none"
              class="px-2 pt-4"
              role="presentation"
            >
              <p class="text-record font-medium text-highlighted">
                Ничего не нашлось
              </p>
              <p class="mt-1 max-w-105 text-sm text-toned">
                {{ emptyCopy }}
              </p>
              <div class="-mx-2.5 mt-2 flex flex-wrap gap-1">
                <button
                  v-if="section"
                  type="button"
                  class="h-8 cursor-pointer whitespace-nowrap rounded-chip px-2.5 text-sm font-medium text-accent-ink hover:bg-hover"
                  @click="sectionId = null"
                >
                  Искать везде
                </button>
                <button
                  v-if="status !== 'all'"
                  type="button"
                  class="h-8 cursor-pointer whitespace-nowrap rounded-chip px-2.5 text-sm font-medium text-accent-ink hover:bg-hover"
                  @click="status = 'all'"
                >
                  Показать все
                </button>
                <button
                  type="button"
                  class="h-8 min-w-0 cursor-pointer truncate rounded-chip px-2.5 text-sm font-medium text-accent-ink hover:bg-hover"
                  @click="write"
                >
                  Записать «{{ debouncedQ.trim() }}»
                </button>
              </div>
            </li>
            <li
              v-else-if="!flat.length"
              class="px-2 py-6"
              role="presentation"
            >
              <p class="text-meta text-toned">
                {{ emptyCopy }}
              </p>
              <button
                v-if="status !== 'all' || section"
                type="button"
                class="-mx-2.5 mt-1.5 h-8 cursor-pointer rounded-chip px-2.5 text-sm font-medium text-accent-ink hover:bg-hover"
                @click="status = 'all'; sectionId = null"
              >
                Показать все
              </button>
            </li>
          </ul>
          <!-- Nothing found: no preview pane, the list takes the width -->
          <div
            v-if="!none"
            class="min-h-0 flex-1 overflow-y-auto overscroll-contain py-4"
          >
            <template v-if="current">
              <div class="flex items-center px-4 pb-2">
                <span class="flex-1 text-cap text-toned">{{ current.kind === 'page' ? 'Страница' : 'Запись' }}</span>
                <UButton
                  size="sm"
                  icon="i-lucide-square-arrow-out-up-right"
                  @click="go(current)"
                >
                  Открыть
                </UButton>
              </div>
              <PageView
                v-if="current.kind === 'page'"
                :key="current.page.id"
                :page="current.page"
                container="glance"
              />
              <RecordView
                v-else
                :key="current.rec.id"
                :rec="current.rec"
                container="glance"
              />
            </template>
          </div>
        </div>
        <footer class="flex shrink-0 items-center gap-4 border-t border-line px-4 py-2.5 text-13 text-toned">
          <span class="flex items-center gap-1.5"><UKbd value="↑" /><UKbd
            value="↓"
            class="-ml-1"
          />выбрать</span>
          <span class="flex items-center gap-1.5"><UKbd value="enter" />открыть</span>
          <span class="flex items-center gap-1.5"><UKbd value="Esc" />закрыть</span>
        </footer>
      </div>
    </template>
  </UModal>

  <FindScreen
    v-else-if="open"
    v-model:q="q"
    v-model:section="sectionId"
    v-model:status="status"
    :query="debouncedQ"
    :groups="groups"
    :restored="restored"
    @close="closeScreen"
    @flush="flushQuery"
    @pick="pick"
    @write="write"
  />
</template>
