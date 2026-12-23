<script setup lang="ts">
// «⋯» of a page: Переименовать, Значок и цвет, Избранное, «Что сюда класть», section, view settings, «Свойства», copy, delete.
// From Главная «Переименовать» and «Значок и цвет» open the page with its title or icon picker ready.
import { computed, defineAsyncComponent, ref, shallowRef } from 'vue'
import { useRouter } from '#imports'
import type { Page } from '~/domain/types'
import { useDataStore } from '~/stores/data'
import { useJournalStore } from '~/stores/journal'
import { useShareStore } from '~/stores/share'
import { useUiStore } from '~/stores/ui'
import { useNotify } from '~/composables/useNotify'
import { usePropSheets } from '~/composables/usePropSheets'
import { bodyOf, docText, firstWords } from '~/domain/body'
import { FOCUS_PROXY_ID } from '~/composables/useCreatePage'
import { propList } from '~/domain/props'
import { pageColor } from '~/domain/look'
import { collected, onlyCollects } from '~/domain/collect'
import { dueToday } from '~/domain/summary'
import { canDistill } from '~/domain/distill'
import ActionMenu, { type MenuItem } from '../overlay/ActionMenu.vue'
import PageTile from '../common/PageTile.vue'

const DescriptionDialog = defineAsyncComponent(() => import('./DescriptionDialog.vue'))
const SectionSheet = defineAsyncComponent(() => import('./SectionSheet.vue'))
const TemplatesSheet = defineAsyncComponent(() => import('./TemplatesSheet.vue'))
const SaveTemplateSheet = defineAsyncComponent(() => import('./SaveTemplateSheet.vue'))
const DistillSheet = defineAsyncComponent(() => import('../body/DistillSheet.vue'))
const PageShareSheet = defineAsyncComponent(() => import('./PageShareSheet.vue'))

const props = defineProps<{
  page: Page
  /** On Главная: no view settings; the row's «⋯» on desktop, a long press on the phone */
  home?: boolean
  /** Offers «Выбрать записи» on open pages with selectable rows */
  canSelect?: boolean
}>()
const emit = defineEmits<{ settings: [], select: [] }>()
const open = defineModel<boolean>('open', { default: false })
const data = useDataStore()
const journal = useJournalStore()
const share = useShareStore()
const ui = useUiStore()
const router = useRouter()
const notify = useNotify()
const propSheets = usePropSheets()

const section = computed(() => props.page.sectionId ? data.sections[props.page.sectionId] : undefined)
const system = computed(() => props.page.kind !== 'page')
const shareReadonly = computed(() => share.isReadonly(props.page.id))
const describing = ref(false)
const descUsed = ref(false)
const moving = ref(false)
const sectionUsed = ref(false)
const distilling = ref(false)
const distillMounted = ref(false)
const savingTemplate = ref(false)
const saveTemplateUsed = ref(false)
const sharing = ref(false)
const shareUsed = ref(false)
function openDescribe() {
  descUsed.value = true
  describing.value = true
}
function openMove() {
  sectionUsed.value = true
  moving.value = true
}
function openSaveTemplate() {
  saveTemplateUsed.value = true
  savingTemplate.value = true
}
function openDistill() {
  distillMounted.value = true
  distilling.value = true
}
function openShare() {
  shareUsed.value = true
  sharing.value = true
}

async function copy() {
  const { toMarkdown } = await import('~/domain/export')
  const now = Date.now()
  const list = props.page.kind === 'today'
    ? dueToday(data.liveRecords, now)
    : onlyCollects(props.page) && props.page.views[0]
      ? collected(props.page.views[0], data.liveRecords, now, props.page)
      : data.liveRecords.filter(r => r.pageId === props.page.id)
  const text = toMarkdown([props.page], list, [], now, data.nameOf)
  try {
    await navigator.clipboard.writeText(text.replace(/^# Cerulean\n\n/, ''))
    notify('Страница скопирована как текст', undefined, 3000)
  } catch {
    notify('Не удалось скопировать', undefined, 3000)
  }
}

function remove() {
  const id = props.page.id
  data.removePage(id)
  // On a computer the card's «⋯» can delete the page open on the right: `/` opens the next one (computer delta, item 2)
  if (!props.home || router.currentRoute.value.path === `/p/${id}`) void router.replace('/')
  notify('Страница в корзине', { label: 'Отменить', run: () => data.restorePage(id) })
}

/** «Заметка к странице» (v23): the page draws its note with the caret at the end; the keyboard comes up in this tap */
function note() {
  document.getElementById(FOCUS_PROXY_ID)?.focus()
  ui.focusNote = props.page.id
  if (props.home) void router.push(`/p/${props.page.id}`)
}
/** The first words of the note, in muted on the right of its row */
const noteWords = computed(() => {
  const text = docText(bodyOf(props.page), data.nameOf).replace(/\s+/g, ' ').trim()
  const words = firstWords(text)
  return words.length < text.length ? `${words}…` : words
})

/** «Шаблоны записей» (v24): a sheet on a phone; on desktop a popover at the «⋯» the menu gave the focus back to */
const templating = ref(false)
/** Mounted on first use and kept, so it can close with its animation and hand the focus on */
const templatesUsed = ref(false)
const templatesAt = shallowRef<HTMLElement | null>(null)
function openTemplates() {
  const el = document.activeElement
  templatesAt.value = el instanceof HTMLElement && el !== document.body ? el : null
  templatesUsed.value = true
  templating.value = true
}

/** The page takes it from here: its title in focus, or its icon picker open */
function edit(what: 'title' | 'glyph') {
  if (what === 'title') ui.focusTitle = props.page.id
  else ui.openGlyph = props.page.id
  if (props.home) void router.push(`/p/${props.page.id}`)
}

const items = computed<MenuItem[][]>(() => {
  const own = props.page.kind === 'page'
  const ro = shareReadonly.value
  const groups: MenuItem[][] = []

  // 1. Daily actions & content
  const primary: MenuItem[] = []
  if (own && props.home && !ro) {
    primary.push({ label: 'Переименовать', icon: 'i-lucide-pencil', onSelect: () => edit('title') })
    primary.push({ label: 'Значок и цвет', icon: 'i-lucide-palette', opens: true, onSelect: () => edit('glyph') })
  }
  if (!props.home && props.canSelect && !ro) {
    primary.push({ label: 'Выбрать записи', icon: 'i-lucide-check-square', onSelect: () => emit('select') })
  }
  if (own) {
    primary.push({
      label: props.page.favorite === null ? 'Добавить в избранное' : 'Убрать из избранного',
      icon: 'i-lucide-star',
      onSelect: () => data.toggleFavorite({ kind: 'page', id: props.page.id })
    })
    if (!ro) {
      primary.push({ label: 'Заметка к странице', icon: 'i-cer-note', value: noteWords.value || undefined, onSelect: note })
      if (!props.home && !onlyCollects(props.page) && canDistill(bodyOf(props.page))) {
        primary.push({ label: 'Разложить заметку на записи', icon: 'i-lucide-list-checks', opens: true, onSelect: openDistill })
      }
      if (!props.home && !onlyCollects(props.page)) {
        primary.push({ label: 'Шаблоны записей', icon: 'cer:stamp', value: props.page.templates?.length ? String(props.page.templates.length) : undefined, opens: true, onSelect: openTemplates })
      }
    }
  }
  if (primary.length) groups.push(primary)

  // 2. Page configuration, organization, sharing & export
  const config: MenuItem[] = []
  if (props.page.kind !== 'today' && !props.home && !ro) {
    config.push({ label: 'Настройки страницы', icon: 'i-lucide-sliders-horizontal', opens: true, onSelect: () => emit('settings') })
  }
  if (own && props.home && !ro) {
    config.push({ label: 'Свойства', icon: 'i-lucide-list', value: String(propList(props.page).length), opens: true, onSelect: () => propSheets.list(props.page.id) })
  }
  if (own) {
    config.push({ label: 'Переместить в секцию', icon: 'i-lucide-folder-input', value: section.value?.name ?? 'Мои страницы', opens: true, onSelect: openMove })
    config.push({ label: 'Сохранить как шаблон', icon: 'i-lucide-bookmark-plus', opens: true, onSelect: openSaveTemplate })
    // AI routing hint: shown only when an AI model key is configured and the page accepts writes
    if (!ro && journal.hasModel() && !onlyCollects(props.page)) {
      config.push({ label: 'Что сюда класть', icon: 'i-lucide-lightbulb', value: props.page.description || 'не задано', opens: true, onSelect: openDescribe })
    }
    if (!onlyCollects(props.page)) {
      config.push({
        label: 'Поделиться',
        icon: 'i-lucide-share-2',
        value: share.isShared(props.page.id) ? 'общая' : undefined,
        opens: true,
        onSelect: openShare
      })
    }
  }
  config.push({ label: 'Скопировать как текст', icon: 'i-lucide-copy', onSelect: copy })
  groups.push(config)

  // 3. Destructive action (user pages only)
  if (!system.value) groups.push([{ label: 'Удалить', icon: 'i-lucide-trash-2', danger: true, onSelect: remove }])
  return groups
})
</script>

<template>
  <ActionMenu
    v-model:open="open"
    :items="items"
    :title="page.title || 'Без названия'"
    label="Действия со страницей"
  >
    <template
      v-if="$slots.default"
      #default
    >
      <slot />
    </template>
    <template #head>
      <PageTile
        :glyph="page.glyph"
        :color="pageColor(page)"
        :size="20"
        tile
      />
      <span class="min-w-0 flex-1 truncate text-sm font-medium text-highlighted">{{ page.title || 'Без названия' }}</span>
    </template>
  </ActionMenu>

  <DescriptionDialog
    v-if="descUsed"
    v-model:open="describing"
    :page="page"
  />

  <SectionSheet
    v-if="sectionUsed"
    v-model:open="moving"
    :page="page"
  />

  <SaveTemplateSheet
    v-if="saveTemplateUsed"
    v-model:open="savingTemplate"
    :page="page"
  />

  <TemplatesSheet
    v-if="templatesUsed"
    v-model:open="templating"
    :page="page"
    :anchor="templatesAt"
  />

  <DistillSheet
    v-if="distillMounted"
    v-model:open="distilling"
    :target="{ kind: 'page', pageId: page.id }"
    :doc="bodyOf(page)"
    @closed="distillMounted = false"
  />

  <PageShareSheet
    v-if="shareUsed"
    v-model:open="sharing"
    :page="page"
  />
</template>
