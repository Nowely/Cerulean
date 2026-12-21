<script setup lang="ts">
// «Шаблоны записей» of a page: 1-tap record creation from any template, compact preview of prefilled
// properties/note/subitems, direct edit on tap, and «+ Новый шаблон» right here.
import { computed, onBeforeUnmount } from 'vue'
import { useRouter } from '#imports'
import type { Id, Page, PageColor, RecTemplate } from '~/domain/types'
import { useDataStore } from '~/stores/data'
import { useScreen } from '~/composables/useScreen'
import { useTemplates } from '~/composables/useTemplates'
import { useBackLayer } from '~/composables/useBackLayer'
import { docText, isEmptyDoc } from '~/domain/body'
import { formatValue, optionColor, shortUrl } from '~/domain/props'
import { templateBrings } from '~/domain/recordTemplates'
import OptionPill from '../common/OptionPill.vue'
import { UDrawer, UModal, UPopover, UTooltip } from '#components'

const props = defineProps<{
  page: Page
  /** Desktop: the page «⋯» the menu gave the focus back to */
  anchor: HTMLElement | null
}>()
const open = defineModel<boolean>('open', { default: false })
const data = useDataStore()
const { isDesktop } = useScreen()
const router = useRouter()
const templates = useTemplates()
useBackLayer(() => !isDesktop.value && open.value, () => {
  open.value = false
})

interface PropPreviewChip {
  key: string
  kind: 'select' | 'plain'
  label: string
  color?: PageColor
}

function previewChips(t: RecTemplate): PropPreviewChip[] {
  const out: PropPreviewChip[] = []
  const values = t.values ?? {}
  const now = Date.now()
  for (const prop of props.page.props) {
    const raw = values[prop.id]
    if (raw === null || raw === undefined || raw === '' || raw === false) continue
    if (prop.type === 'select' && typeof raw === 'string' && prop.options?.length) {
      const opt = prop.options.find(o => o.id === raw)
      if (opt) out.push({ key: prop.id, kind: 'select', label: opt.name, color: optionColor(prop.options, opt) })
    } else if (prop.type === 'checkbox') {
      out.push({ key: prop.id, kind: 'plain', label: `✓ ${prop.name}` })
    } else if (prop.type === 'url' && typeof raw === 'string') {
      out.push({ key: prop.id, kind: 'plain', label: shortUrl(raw) })
    } else {
      const formatted = formatValue(prop, raw, now)
      if (formatted) out.push({ key: prop.id, kind: 'plain', label: formatted })
    }
    if (out.length >= 3) break
  }
  return out
}

const name = computed(() => props.page.title || 'Без названия')
const rows = computed(() => (props.page.templates ?? []).map((t) => {
  const chips = previewChips(t)
  const noteLine = isEmptyDoc(t.body) ? '' : docText(t.body, data.nameOf).replace(/\s+/g, ' ').trim()
  return {
    id: t.id,
    name: t.name,
    chips,
    noteLine,
    subsCount: t.subs.length,
    brings: templateBrings(t)
  }
}))
const reference = computed(() => isDesktop.value && props.anchor?.isConnected ? props.anchor : undefined)

let pending: (() => void) | null = null
let fallback: ReturnType<typeof setTimeout> | undefined
function after(run: () => void) {
  pending = run
  open.value = false
  clearTimeout(fallback)
  fallback = setTimeout(closed, 800)
}
function closed() {
  clearTimeout(fallback)
  const run = pending
  pending = null
  run?.()
}
onBeforeUnmount(() => {
  clearTimeout(fallback)
  pending = null
})

const openTemplate = (id: Id) => after(() => void router.push(`/t/${id}`))
const createFrom = (id: Id) => after(() => templates.instantiate(props.page.id, id))
const newTemplate = () => after(() => templates.create(props.page.id))

const row = 'flex min-h-11 min-w-0 flex-1 cursor-pointer items-start gap-2.5 rounded-chip px-2 py-1.5 text-left transition-colors hover:bg-hover active:bg-pressed'
</script>

<template>
  <component
    :is="reference ? UPopover : isDesktop ? UModal : UDrawer"
    v-model:open="open"
    v-bind="reference
      ? {
        reference,
        content: { 'side': 'bottom', 'align': 'end', 'sideOffset': 6, 'collisionPadding': 12, 'aria-label': `Шаблоны записей: ${name}`, 'onCloseAutoFocus': closed }
      }
      : isDesktop
        ? { title: 'Шаблоны записей', ui: { content: 'max-w-sm' }, content: { 'aria-label': `Шаблоны записей: ${name}`, 'onCloseAutoFocus': closed } }
        : { title: 'Шаблоны записей', content: { 'aria-label': `Шаблоны записей: ${name}`, 'onCloseAutoFocus': closed } }"
  >
    <template #content>
      <div
        class="flex max-h-[82dvh] flex-col"
        :class="isDesktop ? (reference ? 'w-85 px-1.5 pt-3 pb-1.5' : 'px-1.5 pt-3 pb-1.5') : 'pb-[max(env(safe-area-inset-bottom),1.375rem)]'"
      >
        <div
          class="shrink-0"
          :class="isDesktop ? 'px-2.5 pb-2' : 'flex min-h-11 flex-col justify-center px-5 pt-0.5'"
        >
          <h2
            class="truncate text-highlighted"
            :class="isDesktop ? 'text-sm font-semibold' : 'text-sheet'"
          >
            Шаблоны записей
          </h2>
          <p class="truncate text-sm text-toned">
            {{ name }}
          </p>
        </div>
        <ul
          v-if="rows.length"
          data-vaul-no-drag
          class="min-h-0 flex-1 overflow-y-auto overscroll-contain"
          :class="isDesktop ? '' : 'px-3 pt-1'"
        >
          <li
            v-for="t in rows"
            :key="t.id"
            class="flex items-center gap-1"
          >
            <button
              type="button"
              :class="row"
              :aria-label="`Открыть шаблон «${t.name}»`"
              @click="openTemplate(t.id)"
            >
              <UIcon
                name="cer:stamp"
                class="mt-0.5 size-4.5 shrink-0 text-toned"
              />
              <span class="flex min-w-0 flex-1 flex-col gap-1">
                <span class="truncate text-sm text-highlighted">{{ t.name }}</span>
                <span
                  v-if="t.chips.length || t.subsCount"
                  class="flex flex-wrap items-center gap-1"
                >
                  <template
                    v-for="chip in t.chips"
                    :key="chip.key"
                  >
                    <OptionPill
                      v-if="chip.kind === 'select' && chip.color"
                      :name="chip.label"
                      :color="chip.color"
                    />
                    <span
                      v-else
                      class="rounded-opt bg-btn px-1.5 py-0.5 text-caption text-toned"
                    >{{ chip.label }}</span>
                  </template>
                  <span
                    v-if="t.subsCount"
                    class="inline-flex items-center gap-0.5 rounded-opt bg-btn px-1.5 py-0.5 text-caption text-toned"
                  >
                    <UIcon
                      name="i-lucide-corner-down-right"
                      class="size-3"
                    />{{ t.subsCount }}
                  </span>
                </span>
                <span
                  v-if="t.noteLine"
                  class="truncate text-caption text-toned"
                >{{ t.noteLine }}</span>
                <span
                  v-else-if="!t.chips.length && !t.subsCount"
                  class="truncate text-13 text-toned"
                >{{ t.brings }}</span>
              </span>
            </button>
            <component
              :is="isDesktop ? UTooltip : 'span'"
              v-bind="isDesktop ? { text: 'Создать запись по шаблону' } : { class: 'contents' }"
            >
              <button
                type="button"
                class="hit-44 relative inline-flex h-8 shrink-0 cursor-pointer items-center gap-1 rounded-item bg-btn px-2.5 text-13 font-medium text-accent-ink transition-colors hover:bg-btn-pressed active:bg-pressed"
                :aria-label="`Запись по шаблону «${t.name}»`"
                @click="createFrom(t.id)"
              >
                <UIcon
                  name="i-lucide-plus"
                  class="size-3.75"
                />Создать
              </button>
            </component>
          </li>
        </ul>
        <p
          v-else
          class="px-5 py-2 text-sm text-toned lg:px-2.5"
        >
          Создайте шаблон, чтобы в один тап добавлять записи с готовыми свойствами и заметкой.
        </p>
        <div
          class="mt-1 border-t border-line pt-1"
          :class="isDesktop ? '' : 'px-3'"
        >
          <button
            type="button"
            class="flex min-h-11 w-full cursor-pointer items-center gap-2.5 rounded-chip px-2 text-left text-sm font-medium text-accent-ink transition-colors hover:bg-hover active:bg-pressed lg:min-h-9.5"
            data-new-template
            @click="newTemplate"
          >
            <UIcon
              name="i-lucide-plus"
              class="size-4 shrink-0"
            />
            <span>Новый шаблон</span>
          </button>
        </div>
      </div>
    </template>
  </component>
</template>
