<script setup lang="ts">
// Top of Главная. Phone: the title in the page-title role and two glyphs, Найти and «⋯» (main flow, items 1, 19, 20).
// Desktop: the 72px title header with «⋯» only (Найти is in the sidebar).
// «⋯» of Главная: the view first («Вид»: «Со сводкой», «Компактный», a tick on the chosen one), then Журнал, Настройки,
// «Новая секция» and Корзина. A new page is the «+» at «Мои страницы» (item 16). On the phone it is a popover under the
// header, as in Notes and Reminders, not a sheet.
// On a computer Главная is the left column (computer delta, item 1): the phone's header there, 60 high, with the same
// popover, and every glyph names itself on hover (item 20).
// Sync's one sign outside Настройки sits before Найти, only when something is wrong for long (sync delta, item 13): a
// grey cloud-off after 10 minutes offline with changes unsent, a warn cloud with «!» when sync stopped. A tap opens
// Настройки with the sync sheet.
import { computed, nextTick, onBeforeUnmount, ref, useTemplateRef, watch } from 'vue'
import { useRoute, useRouter } from '#imports'
import { LazyUTooltip } from '#components'
import { useDataStore } from '~/stores/data'
import { useCloudStore } from '~/stores/cloud'
import { useFind } from '~/composables/useFind'
import { useNow } from '~/composables/useNow'
import { useSide } from '~/composables/useSide'
import { useLater } from '~/composables/useLater'
import { useCreatePage } from '~/composables/useCreatePage'
import { useTemplateGallery } from '~/composables/useTemplateGallery'
import { useBackLayer } from '~/composables/useBackLayer'
import { usePinHeader, useScreenHeader } from '~/composables/useScreenHeader'
import { updateWaiting } from '~/composables/useAppUpdate'
import { pendingWords } from '~/domain/bucket'
import { Bare } from '../record/useRecordRowModel'

const emit = defineEmits<{ newSection: [], top: [] }>()
const data = useDataStore()
const route = useRoute()
const router = useRouter()
const find = useFind()
const cloud = useCloudStore()
const now = useNow()
const side = useSide()
const later = useLater()
const header = useScreenHeader()
const { create } = useCreatePage()
const gallery = useTemplateGallery()

const onSettings = computed(() => side && route.path.startsWith('/settings'))
const sign = computed(() => {
  if (!cloud.on) return null
  if (cloud.stopped) return 'warn' as const
  if (cloud.online) return null
  return cloud.sign(now.value)
})
const signLabel = computed(() => sign.value === 'warn' ? 'Синхронизация остановлена' : `Синхронизация ждёт сети: ${pendingWords(cloud.pending.count)}`)
/** Настройки first, the sheet over them: closing it stays in Настройки */
async function openSync() {
  await router.push('/settings')
  await router.push({ query: { sync: null } })
}

const VIEWS = [
  { value: 'summary', label: 'Со сводкой', icon: 'i-lucide-rows-2' },
  { value: 'compact', label: 'Компактный', icon: 'i-lucide-rows-3' }
] as const
const view = computed(() => data.settings.homeRows === 'compact' ? 'compact' : 'summary')
const setView = (v: 'summary' | 'compact') => data.setSettings({ homeRows: v })

// Журнал (top shortcut) and Настройки (header button) are already 1-tap visible, so «⋯» stays calm and deduplicated
const go = [
  { label: 'Новая страница', icon: 'i-lucide-file-plus-2', run: () => create() },
  { label: 'Шаблоны', icon: 'i-lucide-layout-template', run: () => gallery.open() },
  { label: 'Новая секция', icon: 'i-lucide-list-plus', run: () => emit('newSection') },
  { label: 'Корзина', icon: 'i-lucide-trash-2', run: () => void router.push('/settings/trash') }
]

// ---------- the header's popover (teleported to body so AppScreen overflow-hidden never clips it) ----------

const open = ref(false)
usePinHeader('home-menu', () => open.value)
useBackLayer(() => !side && open.value, () => close(false))
const button = useTemplateRef<HTMLButtonElement>('button')
const menu = useTemplateRef<HTMLElement>('menu')
const menuPos = ref({ top: 52, right: 10 })

function placeMenu() {
  const btn = button.value
  if (!btn || typeof window === 'undefined') return
  const r = btn.getBoundingClientRect()
  menuPos.value = {
    top: Math.round(r.bottom + 4),
    right: Math.max(8, Math.round(window.innerWidth - r.right))
  }
}
function toggle() {
  if (!open.value) placeMenu()
  open.value = !open.value
}
function close(focus = true) {
  open.value = false
  if (focus) button.value?.focus()
}
function pick(run: () => void) {
  close(false)
  run()
}
function key(e: KeyboardEvent) {
  if (e.key === 'Escape') {
    e.stopPropagation()
    close()
  }
}
watch(open, async (v) => {
  if (v) {
    placeMenu()
    document.addEventListener('keydown', key, true)
    window.addEventListener('resize', placeMenu, { passive: true })
    await nextTick()
    placeMenu()
    menu.value?.querySelector<HTMLElement>('[role^="menuitem"]')?.focus()
  } else {
    document.removeEventListener('keydown', key, true)
    window.removeEventListener('resize', placeMenu)
  }
})
onBeforeUnmount(() => {
  document.removeEventListener('keydown', key, true)
  window.removeEventListener('resize', placeMenu)
})
</script>

<template>
  <header
    class="relative flex shrink-0 items-center gap-0.5 pr-2 pl-5 transition-colors"
    :class="side ? 'h-12 bg-side' : ['h-11 bg-canvas lg:hidden', header?.scrolled.value ? 'border-b border-line' : '']"
  >
    <h1 class="min-w-0 flex-1">
      <button
        type="button"
        class="hit-y-44 relative inline-flex max-w-full cursor-pointer items-center truncate rounded-item text-left text-title text-highlighted"
        @click="emit('top')"
      >
        <span class="truncate">Главная</span>
      </button>
    </h1>
    <component
      :is="side && later.ready.value ? LazyUTooltip : Bare"
      v-if="sign"
      :text="signLabel"
      :disabled="!side"
    >
      <button
        type="button"
        class="hit-y-44 relative flex size-9.5 cursor-pointer items-center justify-center rounded-item transition-colors active:bg-pressed lg:size-8.5"
        :class="[sign === 'warn' ? 'text-warn-ink' : 'text-toned', side ? 'hover:bg-side-hover' : 'hover:bg-hover']"
        :aria-label="signLabel"
        data-sync-sign
        @click="openSync"
      >
        <UIcon
          :name="sign === 'warn' ? 'i-lucide-cloud-alert' : 'i-lucide-cloud-off'"
          class="size-4.5"
        />
      </button>
    </component>
    <component
      :is="side && later.ready.value ? LazyUTooltip : Bare"
      text="Найти"
      :kbds="['meta', 'K']"
      :disabled="!side"
    >
      <button
        type="button"
        class="hit-y-44 relative flex size-9.5 cursor-pointer items-center justify-center rounded-item text-toned transition-colors active:bg-pressed lg:size-8.5"
        :class="side ? 'hover:bg-side-hover hover:text-highlighted' : 'hover:bg-hover hover:text-highlighted'"
        aria-label="Найти"
        @click="find.open()"
      >
        <UIcon
          name="i-lucide-search"
          class="size-4.5"
        />
      </button>
    </component>
    <component
      :is="side && later.ready.value ? LazyUTooltip : Bare"
      :text="updateWaiting ? 'Настройки · есть обновление' : 'Настройки'"
      :disabled="!side"
    >
      <NuxtLink
        to="/settings"
        class="hit-y-44 relative flex size-9.5 cursor-pointer items-center justify-center rounded-item transition-colors active:bg-pressed lg:size-8.5"
        :class="onSettings ? 'bg-side-sel text-highlighted' : side ? 'text-toned hover:bg-side-hover hover:text-highlighted' : 'text-toned hover:bg-hover hover:text-highlighted'"
        :aria-label="updateWaiting ? 'Настройки — есть обновление' : 'Настройки'"
        :aria-current="onSettings ? 'page' : undefined"
        data-header-settings
      >
        <UIcon
          name="i-lucide-settings"
          class="size-4.5"
        />
        <span
          v-if="updateWaiting"
          class="pointer-events-none absolute top-1.5 right-1.5 size-1.75 rounded-full bg-accent"
          data-header-update-dot
          aria-hidden="true"
        />
      </NuxtLink>
    </component>
    <component
      :is="side && later.ready.value ? LazyUTooltip : Bare"
      text="Меню Главной"
      :disabled="!side || open"
    >
      <button
        ref="button"
        type="button"
        class="hit-y-44 relative flex size-9.5 cursor-pointer items-center justify-center rounded-item text-toned transition-colors active:bg-pressed lg:size-8.5"
        :class="side ? 'hover:bg-side-hover hover:text-highlighted' : 'hover:bg-hover hover:text-highlighted'"
        aria-label="Меню Главной"
        aria-haspopup="menu"
        :aria-expanded="open"
        @click="toggle"
      >
        <UIcon
          name="i-lucide-ellipsis"
          class="size-4.5"
        />
      </button>
    </component>

    <Teleport to="body">
      <template v-if="open">
        <button
          type="button"
          class="fixed inset-0 z-40 cursor-default"
          aria-label="Закрыть меню"
          tabindex="-1"
          @click="close()"
        />
        <div
          ref="menu"
          class="fixed z-41 w-54 rounded-card border border-line bg-elev p-1.5 shadow-float dark:border-line2"
          :style="{ top: `${menuPos.top}px`, right: `${menuPos.right}px` }"
          role="menu"
          aria-label="Меню Главной"
          data-home-menu
        >
          <div
            class="px-2.5 pt-0.5 pb-0.5 text-cap leading-5 text-toned"
            aria-hidden="true"
          >
            Вид
          </div>
          <button
            v-for="v in VIEWS"
            :key="v.value"
            type="button"
            class="flex min-h-11 w-full cursor-pointer items-center gap-2.5 rounded-item px-2.5 text-left text-sm text-highlighted outline-none transition-colors focus-visible:bg-hover active:bg-pressed lg:min-h-9.5 lg:hover:bg-hover"
            role="menuitemradio"
            :aria-checked="view === v.value"
            @click="pick(() => setView(v.value))"
          >
            <UIcon
              :name="v.icon"
              class="size-4 shrink-0 text-toned"
            />
            <span class="min-w-0 flex-1 truncate">{{ v.label }}</span>
            <UIcon
              v-if="view === v.value"
              name="i-lucide-check"
              class="size-4 shrink-0 text-accent-ink"
            />
          </button>
          <div
            class="mx-1 my-1 h-px bg-line"
            role="separator"
          />
          <button
            v-for="g in go"
            :key="g.label"
            type="button"
            class="flex min-h-11 w-full cursor-pointer items-center gap-2.5 rounded-item px-2.5 text-left text-sm text-highlighted outline-none transition-colors focus-visible:bg-hover active:bg-pressed lg:min-h-9.5 lg:hover:bg-hover"
            role="menuitem"
            @click="pick(g.run)"
          >
            <UIcon
              :name="g.icon"
              class="size-4 shrink-0 text-toned"
            />
            <span>{{ g.label }}</span>
          </button>
        </div>
      </template>
    </Teleport>
  </header>
</template>
