<script setup lang="ts">
// Поиск. A full screen on a phone; on desktop a Ctrl K dialog with the found item previewed on the right.
// Both share FindHitRow and useFindRows (one result look, one filter set, one empty-state copy).
// A result opens as a preview (it is a link, not navigation); «Открыть» or ↵ opens it full. Поиск stays in
// history with its query and section (?find=…&in=…), so back from a result returns to the same results (v22, G11).
// Nothing found offers «Искать везде» with a section chosen, and «Записать «…»», a send from Главная (v22, N19).
import { computed, nextTick, onBeforeUnmount, ref, useTemplateRef, watch } from 'vue'
import { useRoute, useRouter } from '#imports'
import type { Id } from '~/domain/types'
import { useDataStore } from '~/stores/data'
import { useUiStore } from '~/stores/ui'
import { useScreen } from '~/composables/useScreen'
import { useFind } from '~/composables/useFind'
import { encodeTarget, pathOf, type Target } from '~/composables/usePeek'
import { FIND_STATUSES, findEmptyMessage, findHitKey } from '~/composables/useFindRows'
import { useNow } from '~/composables/useNow'
import { search, type Hit, type SearchStatus } from '~/domain/search'
import { openedHits } from '~/domain/opened'
import { useOpened } from '~/composables/useOpened'
import PageView from '../page/PageView.vue'
import RecordView from '../record/RecordView.vue'
import FindHitRow from './FindHitRow.vue'
import FindScreen from './FindScreen.vue'

const data = useDataStore()
const ui = useUiStore()
const now = useNow()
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
const input = useTemplateRef<HTMLInputElement>('input')
const listEl = useTemplateRef<HTMLUListElement>('listEl')

const open = computed({
  get: () => find.isOpen.value,
  set: (v) => {
    if (!v) find.close()
  }
})
watch(open, async (v) => {
  if (!v) return
  clearTimeout(qTimer)
  const kept = route.query.find
  const inSection = route.query.in
  restored.value = typeof kept === 'string' && !!kept
  const nextQ = typeof kept === 'string' && kept ? kept : ui.findQuery
  q.value = nextQ
  debouncedQ.value = nextQ
  sectionId.value = typeof inSection === 'string' && data.sections[inSection] ? inSection : null
  status.value = 'all'
  ui.findQuery = ''
  active.value = 0
  activeKey.value = null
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
      .filter(h => status.value === 'all' ? true : h.kind === 'record' && (status.value === 'open' ? !h.rec.done : (!h.rec.done && !!h.rec.due)))
    return hits.length ? [{ label: 'Открыто недавно', hits }] : []
  }
  const hits = search(term, data.livePages.filter(p => p.kind !== 'today'), data.liveRecords, {
    titlesOnly: false,
    sectionId: inSection,
    status: status.value,
    now: now.value,
    nameOf: data.nameOf
  })
  return [
    { label: 'Страницы', hits: hits.filter(h => h.kind === 'page') },
    { label: 'Записи', hits: hits.filter(h => h.kind === 'record') }
  ].filter(g => g.hits.length)
})

const indexedGroups = computed(() => {
  let idx = 0
  return groups.value.map(g => ({
    label: g.label,
    items: g.hits.map(hit => ({ hit, key: findHitKey(hit), idx: idx++ }))
  }))
})
const flat = computed(() => groups.value.flatMap(g => g.hits))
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

/**
 * Opens a result and keeps Поиск one step back with its query and section: a page or record pushes its screen
 * (which says «‹ Поиск»); on a phone a preview opens over Поиск and closes onto it; on desktop the panel takes
 * the dialog's place, and closing the panel brings the dialog back
 */
async function go(h: Hit, how: 'peek' | 'full') {
  const t = targetOf(h)
  const { find: _f, in: _i, peek: _p, ...rest } = route.query
  const kept = { ...rest, find: q.value.trim() || null, ...(sectionId.value ? { in: sectionId.value } : {}) }
  await router.replace({ query: kept })
  if (how === 'full') await router.push(pathOf(t))
  else await router.push({ query: { ...(isDesktop.value ? rest : kept), peek: encodeTarget(t) } })
}

/** A page opens full (Поиск closes), a record opens the preview on a phone */
function pick(h: Hit) {
  void go(h, isDesktop.value || h.kind === 'page' ? 'full' : 'peek')
}

/** Esc on the phone screen closes Поиск, unless a record's sheet is over it: then the sheet closes alone */
function closeScreen() {
  if (!route.query.peek) open.value = false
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

function onKey(e: KeyboardEvent) {
  if (e.key === 'ArrowDown') {
    e.preventDefault()
    selectIdx(Math.min(Math.max(0, flat.value.length - 1), active.value + 1))
  } else if (e.key === 'ArrowUp') {
    e.preventDefault()
    selectIdx(Math.max(0, active.value - 1))
  } else if (e.key === 'Enter' && current.value && e.target === input.value) {
    e.preventDefault()
    void go(current.value, 'full')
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
              placeholder="Найти"
              aria-label="Найти"
              role="combobox"
              aria-expanded="true"
              aria-controls="find-list"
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
        <div class="flex shrink-0 flex-wrap items-center gap-1.5 border-b border-default px-4 pb-3">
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
            :class="none ? 'flex-1' : 'w-3/5 shrink-0 border-r border-default'"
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
                :key="item.key"
                role="option"
                :data-find-idx="item.idx"
                :aria-selected="item.idx === active"
                class="flex min-h-11 cursor-pointer items-start gap-3 rounded-chip px-2"
                :class="item.idx === active ? 'bg-elevated' : 'hover:bg-muted'"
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
                  class="h-8 cursor-pointer whitespace-nowrap rounded-chip px-2.5 text-sm font-medium text-accent-ink hover:bg-muted"
                  @click="sectionId = null"
                >
                  Искать везде
                </button>
                <button
                  v-if="status !== 'all'"
                  type="button"
                  class="h-8 cursor-pointer whitespace-nowrap rounded-chip px-2.5 text-sm font-medium text-accent-ink hover:bg-muted"
                  @click="status = 'all'"
                >
                  Показать все
                </button>
                <button
                  type="button"
                  class="h-8 min-w-0 cursor-pointer truncate rounded-chip px-2.5 text-sm font-medium text-accent-ink hover:bg-muted"
                  @click="write"
                >
                  Записать «{{ q.trim() }}»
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
                class="-mx-2.5 mt-1.5 h-8 cursor-pointer rounded-chip px-2.5 text-sm font-medium text-accent-ink hover:bg-muted"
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
                  @click="go(current, 'full')"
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
        <footer class="flex shrink-0 items-center gap-4 border-t border-default px-4 py-2.5 text-13 text-toned">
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
    :groups="groups"
    :restored="restored"
    @close="closeScreen"
    @pick="pick"
    @write="write"
  />
</template>
