<script setup lang="ts">
// Calm inline starters for a genuinely blank page: switch directly to a working layout (Table/Board/Calendar)
// or open the unified «Шаблоны» gallery with live preview to apply any built-in or personal template to this page.
import type { Page } from '~/domain/types'
import { useDataStore } from '~/stores/data'
import { useTemplateGallery } from '~/composables/useTemplateGallery'
import { uid } from '~/domain/ids'

const props = defineProps<{ page: Page }>()
const emit = defineEmits<{ picked: [focusAdd: boolean] }>()
const data = useDataStore()
const gallery = useTemplateGallery()

type Starter = {
  name: string
  icon: string
  layout?: 'table' | 'board' | 'calendar'
  gallery?: boolean
}

const STARTERS: Starter[] = [
  { name: 'Таблица', icon: 'i-lucide-table-2', layout: 'table' },
  { name: 'Доска', icon: 'i-lucide-kanban', layout: 'board' },
  { name: 'Календарь', icon: 'i-lucide-calendar', layout: 'calendar' },
  { name: 'Шаблоны', icon: 'i-lucide-layout-template', gallery: true }
]

function pick(s: Starter) {
  // Commit any typed title on TitleField before mutating the page so blur never races or overwrites starter defaults
  if (document.activeElement instanceof HTMLElement) document.activeElement.blur()
  const p = data.pages[props.page.id] ?? props.page
  if (s.gallery) {
    gallery.open({ targetPageId: p.id })
    return
  }
  if (s.layout) {
    const first = p.views[0]
    if (!first) return
    if (s.layout === 'board') {
      const statusProp = p.props.find(pr => pr.type === 'select') ?? data.addProp(p.id, {
        name: 'Статус',
        type: 'select',
        options: [
          { id: uid('o'), name: 'К выполнению', color: 'gray' },
          { id: uid('o'), name: 'В работе', color: 'blue' },
          { id: uid('o'), name: 'На проверке', color: 'yellow' }
        ]
      })
      data.updateView(p.id, first.id, {
        layout: 'board',
        name: first.named ? first.name : 'Доска',
        ...(statusProp ? { groupBy: statusProp.id } : {})
      })
    } else if (s.layout === 'table') {
      data.updateView(p.id, first.id, { layout: 'table', name: first.named ? first.name : 'Таблица' })
    } else {
      data.updateView(p.id, first.id, { layout: 'calendar', name: first.named ? first.name : 'Календарь' })
    }
    emit('picked', false)
  }
}
</script>

<template>
  <div
    class="flex flex-wrap items-center gap-1.5 px-4 lg:px-0"
    role="group"
    aria-label="Начать с"
    data-starters
  >
    <span
      class="mr-0.5 text-caption text-dimmed"
      aria-hidden="true"
    >Начать с:</span>
    <button
      v-for="s in STARTERS"
      :key="s.name"
      type="button"
      class="relative inline-flex h-8 shrink-0 cursor-pointer items-center gap-1.5 rounded-chip bg-card pr-2.5 pl-2 text-13 whitespace-nowrap text-default transition-colors hover:bg-pressed active:bg-pressed"
      @pointerdown.prevent
      @mousedown.prevent
      @click="pick(s)"
    >
      <UIcon
        :name="s.icon"
        class="size-3.5 text-toned"
      />{{ s.name }}
    </button>
  </div>
</template>
