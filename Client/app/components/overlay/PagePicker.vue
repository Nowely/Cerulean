<script setup lang="ts">
// Page picker for moving records: a sheet on a phone; on desktop a popover anchored to the triggering button
// (or a dialog without an anchor). Lists recent pages, sections, and «Системные», ending with «Новая страница…».
import { computed, ref, useTemplateRef, watch } from 'vue'
import type { Page } from '~/domain/types'
import { useDataStore } from '~/stores/data'
import { useUiStore } from '~/stores/ui'
import { useScreen } from '~/composables/useScreen'
import { capitalize, fold } from '~/domain/text'
import { choosable as pickable, pickerGroups, type PickGroup } from '~/domain/picker'
import { pageColor } from '~/domain/look'
import PageTile from '../common/PageTile.vue'
import { UDrawer, UModal, UPopover } from '#components'
import { useBackLayer } from '~/composables/useBackLayer'

const data = useDataStore()
const ui = useUiStore()
const { isDesktop } = useScreen()
const q = ref('')
const field = useTemplateRef<{ inputRef?: HTMLInputElement | null }>('field')

const open = computed({
  get: () => !!ui.picker,
  set: (v) => {
    if (!v) ui.picker = null
  }
})
useBackLayer(() => !isDesktop.value && open.value, () => {
  open.value = false
})
watch(open, (v) => {
  if (v) q.value = ''
})

/** Desktop: a popover at its button; the rest of the screen stays as it is (no scrim) */
const anchor = computed(() => isDesktop.value && ui.picker?.anchor?.isConnected ? ui.picker.anchor : null)
/** The button's box; when a re-render swaps the button (a row's lazy tooltips) the popover stays where it was */
const reference = computed(() => {
  const el = anchor.value
  if (!el) return null
  let last = el.getBoundingClientRect()
  return { getBoundingClientRect: () => el.isConnected ? (last = el.getBoundingClientRect()) : last }
})
/** Under the button from its left edge when that fits in the column, else its right edge lines up with the button's */
function alignAt(el: HTMLElement) {
  const box = (el.closest('main') ?? document.body).getBoundingClientRect()
  return el.getBoundingClientRect().left + 380 <= box.right - 16 ? 'start' as const : 'end' as const
}
const container = computed(() => {
  if (anchor.value && reference.value) {
    return {
      is: UPopover,
      props: {
        reference: reference.value,
        content: {
          'side': 'bottom' as const,
          'align': alignAt(anchor.value),
          'sideOffset': 6,
          'collisionPadding': 16,
          'aria-label': [ui.picker?.title, ui.picker?.subtitle].filter(Boolean).join(': '),
          'onOpenAutoFocus': (e: Event) => {
            e.preventDefault()
            field.value?.inputRef?.focus()
          }
        },
        ui: { content: 'w-95' }
      }
    }
  }
  if (isDesktop.value) return { is: UModal, props: { title: ui.picker?.title ?? 'Выбрать страницу', ui: { content: 'max-w-95' } } }
  return { is: UDrawer, props: { title: ui.picker?.title ?? 'Выбрать страницу' } }
})

const choosable = computed(() => pickable(data.livePages))
const sectionName = (p: Page) => p.kind === 'inbox' ? '' : p.sectionId ? data.sections[p.sectionId]?.name ?? '' : 'Мои страницы'

const groups = computed<PickGroup[]>(() => pickerGroups({
  pages: data.livePages,
  sections: data.sectionList,
  query: q.value,
  current: ui.picker?.current
}))

const nothing = computed(() => !!q.value.trim() && !groups.value.length)
const newName = computed(() => q.value.trim() ? capitalize(q.value) : '')
const exists = computed(() => !!newName.value && choosable.value.some(p => fold(p.title.trim()) === fold(newName.value)))

function pick(pageId: string) {
  const run = ui.picker?.run
  const here = pageId === ui.picker?.current
  ui.picker = null
  if (!here) run?.({ pageId })
}
function create() {
  const run = ui.picker?.run
  ui.picker = null
  run?.({ newPage: newName.value })
}

const row = 'flex min-h-11 w-full cursor-pointer items-center gap-2.5 rounded-chip px-3 text-left text-sm hover:bg-muted active:bg-pressed lg:min-h-10 lg:px-2'
</script>

<template>
  <component
    :is="container.is"
    v-bind="container.props"
    v-model:open="open"
  >
    <template #content>
      <div
        class="flex flex-col"
        :class="anchor ? 'max-h-[min(30rem,var(--reka-popover-content-available-height))] px-2 pt-3 pb-2' : 'max-h-[85dvh] max-lg:h-[85dvh] lg:max-h-[70dvh]'"
      >
        <div
          class="flex shrink-0 items-start gap-2"
          :class="anchor ? 'pr-2 pb-2.5 pl-2' : 'min-h-11 pr-6 pl-6 lg:pt-3 lg:pr-5 lg:pl-5'"
        >
          <div
            class="min-w-0 flex-1"
            :class="anchor ? '' : 'lg:py-1.5'"
          >
            <h2 class="text-sheet leading-snug text-highlighted">
              {{ ui.picker?.title }}
            </h2>
            <p
              v-if="ui.picker?.subtitle"
              class="truncate text-sm text-toned"
            >
              {{ ui.picker.subtitle }}
            </p>
          </div>
        </div>
        <div
          class="shrink-0"
          :class="anchor ? 'px-1 pb-1' : 'px-3 pt-2 pb-1 lg:pt-1'"
        >
          <UInput
            ref="field"
            v-model="q"
            icon="i-lucide-search"
            variant="soft"
            size="lg"
            placeholder="Найти страницу"
            class="w-full"
            aria-label="Найти страницу"
          />
        </div>
        <div
          class="min-h-0 flex-1 overflow-y-auto overscroll-contain"
          :class="anchor ? 'pb-1' : 'px-1 pb-[max(env(safe-area-inset-bottom),0.75rem)] lg:px-2'"
          data-vaul-no-drag
        >
          <section
            v-for="g in groups"
            :key="g.label"
            :aria-label="g.label"
          >
            <h3
              class="pb-1 text-cap text-toned"
              :class="anchor ? 'px-2 pt-2.5' : 'px-3 pt-4.5 lg:pt-3'"
            >
              {{ g.label }}
            </h3>
            <ul>
              <li
                v-for="p in g.pages"
                :key="p.id"
              >
                <button
                  type="button"
                  class="text-highlighted"
                  :class="row"
                  :aria-current="p.id === ui.picker?.current || undefined"
                  @click="pick(p.id)"
                >
                  <PageTile
                    :glyph="p.glyph"
                    :color="pageColor(p)"
                    tint
                  />
                  <span class="min-w-0 flex-1 truncate">{{ p.title || 'Без названия' }}</span>
                  <UIcon
                    v-if="p.id === ui.picker?.current"
                    name="i-lucide-check"
                    class="size-4.5 text-accent"
                  />
                  <span
                    v-else-if="g.where && sectionName(p)"
                    class="max-w-32 shrink-0 truncate text-meta text-toned"
                  >{{ sectionName(p) }}</span>
                </button>
              </li>
            </ul>
          </section>
          <p
            v-if="nothing"
            class="pt-4 pb-2 text-meta text-toned"
            :class="anchor ? 'px-2' : 'px-3'"
          >
            Ничего не нашлось
          </p>
          <button
            v-if="!exists"
            type="button"
            class="mt-1 text-accent-ink"
            :class="row"
            @click="create"
          >
            <UIcon
              name="i-lucide-plus"
              class="size-4.5 shrink-0"
            />
            {{ newName ? `Новая страница «${newName}»` : 'Новая страница…' }}
          </button>
        </div>
      </div>
    </template>
  </component>
</template>
