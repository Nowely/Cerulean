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
import { useDataStore } from '~/stores/data'
import { useCloudStore } from '~/stores/cloud'
import { useFind } from '~/composables/useFind'
import { useNow } from '~/composables/useNow'
import { useSide } from '~/composables/useSide'
import { pendingWords } from '~/domain/bucket'
import ActionMenu, { type MenuItem } from '../overlay/ActionMenu.vue'
import DotsButton from '../common/DotsButton.vue'
import TitleHeader from '../shell/TitleHeader.vue'

const emit = defineEmits<{ newSection: [], top: [] }>()
const data = useDataStore()
const route = useRoute()
const router = useRouter()
const find = useFind()
const cloud = useCloudStore()
const now = useNow()
const side = useSide()

const onSettings = computed(() => side && route.path.startsWith('/settings'))
const sign = computed(() => cloud.sign(now.value))
const signLabel = computed(() => sign.value === 'warn' ? 'Синхронизация остановлена' : `Синхронизация ждёт сети: ${pendingWords(cloud.pending.count)}`)
/** Настройки first, the sheet over them: closing it stays in Настройки */
async function openSync() {
  await router.push('/settings')
  await router.push({ query: { sync: null } })
}

const VIEWS = [
  { value: 'summary', label: 'Со сводкой' },
  { value: 'compact', label: 'Компактный' }
] as const
const view = computed(() => data.settings.homeRows === 'compact' ? 'compact' : 'summary')
const setView = (v: 'summary' | 'compact') => data.setSettings({ homeRows: v })

const go = [
  { label: 'Журнал', icon: 'cer:journal', run: () => void router.push('/journal') },
  { label: 'Настройки', icon: 'i-lucide-settings', run: () => void router.push('/settings') },
  { label: 'Новая секция', icon: 'i-lucide-list-plus', run: () => emit('newSection') },
  { label: 'Корзина', icon: 'i-lucide-trash-2', run: () => void router.push('/settings/trash') }
]

/** Desktop keeps its dropdown: the same rows, the view as two checked rows */
const items = computed<MenuItem[][]>(() => [
  VIEWS.map(v => ({ label: v.label, icon: v.value === 'compact' ? 'i-lucide-rows-3' : 'i-lucide-rows-2', checked: view.value === v.value, onSelect: () => setView(v.value) })),
  go.map(g => ({ label: g.label, icon: g.icon, onSelect: g.run }))
])

// ---------- the header's popover ----------

const open = ref(false)
const button = useTemplateRef<HTMLButtonElement>('button')
const menu = useTemplateRef<HTMLElement>('menu')
function toggle() {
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
    document.addEventListener('keydown', key, true)
    await nextTick()
    menu.value?.querySelector<HTMLElement>('[role^="menuitem"]')?.focus()
  } else {
    document.removeEventListener('keydown', key, true)
  }
})
onBeforeUnmount(() => document.removeEventListener('keydown', key, true))
</script>

<template>
  <TitleHeader
    v-if="!side"
    title="Главная"
  >
    <button
      v-if="sign"
      type="button"
      class="flex size-9 cursor-pointer items-center justify-center rounded-item hover:bg-muted"
      :class="sign === 'warn' ? 'text-warn-ink' : 'text-toned'"
      :aria-label="signLabel"
      data-sync-sign
      @click="openSync"
    >
      <UIcon
        :name="sign === 'warn' ? 'i-lucide-cloud-alert' : 'i-lucide-cloud-off'"
        class="size-4.5"
      />
    </button>
    <ActionMenu
      :items="items"
      title="Главная"
      label="Меню Главной"
    >
      <DotsButton
        label="Меню Главной"
        tone="muted"
      />
    </ActionMenu>
  </TitleHeader>
  <header
    class="relative box-content flex h-13 shrink-0 items-center border-b border-line pr-1.5 pl-4"
    :class="side ? 'pl-3.5' : 'pt-[env(safe-area-inset-top)] lg:hidden'"
  >
    <h1 class="min-w-0 flex-1">
      <button
        type="button"
        class="inline-flex max-w-full cursor-pointer items-center gap-2 truncate text-left text-title font-semibold text-highlighted"
        @click="emit('top')"
      >
        <span
          class="flex size-5.5 shrink-0 items-center justify-center rounded-tile bg-accent-soft text-accent"
          aria-hidden="true"
        >
          <span class="size-2 rounded-full bg-accent" />
        </span>
        <span class="truncate">Главная</span>
      </button>
    </h1>
    <UTooltip
      v-if="sign"
      :text="signLabel"
      :disabled="!side"
    >
      <button
        type="button"
        class="flex size-10 cursor-pointer items-center justify-center rounded-chip transition-colors active:bg-pressed"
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
    </UTooltip>
    <UTooltip
      text="Найти"
      :kbds="['meta', 'K']"
      :disabled="!side"
    >
      <button
        type="button"
        class="hit-44 relative flex size-10 cursor-pointer items-center justify-center rounded-chip text-toned transition-colors active:bg-pressed"
        :class="side ? 'hover:bg-side-hover hover:text-highlighted' : 'hover:bg-hover hover:text-highlighted'"
        aria-label="Найти"
        @click="find.open()"
      >
        <UIcon
          name="i-lucide-search"
          class="size-4.75"
        />
      </button>
    </UTooltip>
    <UTooltip
      text="Настройки"
      :disabled="!side"
    >
      <NuxtLink
        to="/settings"
        class="hit-44 relative flex size-10 cursor-pointer items-center justify-center rounded-chip transition-colors active:bg-pressed"
        :class="onSettings ? 'bg-side-sel text-highlighted' : side ? 'text-toned hover:bg-side-hover hover:text-highlighted' : 'text-toned hover:bg-hover hover:text-highlighted'"
        aria-label="Настройки"
        :aria-current="onSettings ? 'page' : undefined"
        data-header-settings
      >
        <UIcon
          name="i-lucide-settings"
          class="size-4.75"
        />
      </NuxtLink>
    </UTooltip>
    <UTooltip
      text="Меню Главной"
      :disabled="!side || open"
    >
      <button
        ref="button"
        type="button"
        class="hit-44 relative flex size-10 cursor-pointer items-center justify-center rounded-chip text-toned transition-colors active:bg-pressed"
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
    </UTooltip>

    <template v-if="open">
      <button
        type="button"
        class="fixed inset-0 z-20 cursor-default"
        aria-label="Закрыть меню"
        tabindex="-1"
        @click="close()"
      />
      <div
        ref="menu"
        class="absolute right-3 z-21 w-58 rounded-2xl border border-line bg-elev p-1.5 shadow-float dark:border-line2"
        :class="side ? 'top-13.5' : 'top-[calc(env(safe-area-inset-top)+50px)]'"
        role="menu"
        aria-label="Меню Главной"
        data-home-menu
      >
        <div
          class="px-2.5 pt-1 pb-0.5 text-cap leading-5 text-toned"
          aria-hidden="true"
        >
          Вид
        </div>
        <button
          v-for="v in VIEWS"
          :key="v.value"
          type="button"
          class="flex h-10.5 w-full cursor-pointer items-center gap-3 rounded-chip px-2.5 text-left text-15 text-highlighted outline-none transition-colors focus-visible:bg-hover active:bg-pressed lg:hover:bg-hover"
          role="menuitemradio"
          :aria-checked="view === v.value"
          @click="pick(() => setView(v.value))"
        >
          <span class="min-w-0 flex-1 truncate">{{ v.label }}</span>
          <UIcon
            v-if="view === v.value"
            name="i-lucide-check"
            class="size-4.5 shrink-0 text-accent-ink"
          />
        </button>
        <div
          class="mx-1 my-1.5 h-px bg-line"
          role="separator"
        />
        <button
          v-for="g in go"
          :key="g.label"
          type="button"
          class="flex h-10.5 w-full cursor-pointer items-center gap-2.5 rounded-chip px-2.5 text-left text-15 text-highlighted outline-none transition-colors focus-visible:bg-hover active:bg-pressed lg:hover:bg-hover"
          role="menuitem"
          @click="pick(g.run)"
        >
          <UIcon
            :name="g.icon"
            class="size-4.25 shrink-0 text-toned"
          />
          <span>{{ g.label }}</span>
        </button>
      </div>
    </template>
  </header>
</template>
