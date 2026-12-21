<script setup lang="ts">
// Section header «⋯» menu: rename, inline move up/down (retiring the separate SectionOrder modal), add new section, delete.
import { computed, nextTick, ref } from 'vue'
import { LazyUPopover } from '#components'
import { useBackLayer } from '~/composables/useBackLayer'
import { useSide } from '~/composables/useSide'
import { useLater } from '~/composables/useLater'
import type { Section } from '~/domain/types'
import { useDataStore } from '~/stores/data'
import { useUiStore } from '~/stores/ui'
import { useNotify } from '~/composables/useNotify'
import { clip, count, PAGE_FORMS } from '~/domain/text'

const props = defineProps<{ section?: Section, name: string }>()
const emit = defineEmits<{ rename: [] }>()
const data = useDataStore()
const ui = useUiStore()
const notify = useNotify()
const side = useSide()
const later = useLater()
const open = ref(false)
const used = ref(false)
useBackLayer(() => !side && open.value, () => {
  open.value = false
})

async function openNow() {
  used.value = true
  if (!later.ready.value) await later.load()
  await nextTick()
  open.value = true
}

const index = computed(() => props.section ? data.sectionList.findIndex(s => s.id === props.section!.id) : -1)
const canMoveUp = computed(() => index.value > 0)
const canMoveDown = computed(() => index.value >= 0 && index.value < data.sectionList.length - 1)

const items = computed(() => {
  const section = props.section
  return [
    ...(section
      ? [
          { label: 'Переименовать', icon: 'i-lucide-pencil', run: () => emit('rename') },
          ...(canMoveUp.value ? [{ label: 'Поднять выше', icon: 'i-lucide-arrow-up', run: () => data.moveSection(section.id, -1) }] : []),
          ...(canMoveDown.value ? [{ label: 'Опустить ниже', icon: 'i-lucide-arrow-down', run: () => data.moveSection(section.id, 1) }] : [])
        ]
      : []),
    { label: 'Новая секция', icon: 'i-lucide-list-plus', run: () => ui.renameSection = data.createSection('Новая секция', section?.id ?? null).id }
  ]
})

function remove() {
  if (!props.section) return
  const name = clip(props.section.name)
  const { pages, undo } = data.removeSection(props.section.id)
  const where = pages.length ? `, ${count(pages.length, PAGE_FORMS)} в Моих страницах` : ''
  notify(`Секция ${name} удалена${where}`, { label: 'Отменить', run: undo }, 8000)
}

let pending: (() => void) | undefined
function select(run: () => void) {
  pending = run
  open.value = false
}
function closed(event: Event) {
  if (!pending) return
  event.preventDefault()
  const run = pending
  pending = undefined
  setTimeout(run)
}
</script>

<template>
  <LazyUPopover
    v-if="used && later.ready.value"
    v-model:open="open"
    :content="{ side: 'bottom', align: 'end', alignOffset: 36, sideOffset: 2, collisionPadding: 8, onCloseAutoFocus: closed }"
    :ui="{ content: 'w-60 rounded-card border border-line bg-elev shadow-float dark:border-line2' }"
  >
    <button
      type="button"
      class="hit-y-44 relative flex h-8 w-9 shrink-0 cursor-pointer items-center justify-center rounded-item text-dimmed transition-colors hover:text-highlighted active:bg-pressed lg:w-8"
      :class="side ? 'hover:bg-side-hover' : 'hover:bg-hover'"
      :aria-label="`Действия с секцией «${name}»`"
      :title="`Действия с секцией «${name}»`"
    >
      <UIcon
        name="i-lucide-ellipsis"
        class="size-4.25"
      />
    </button>
    <template #content>
      <div class="p-1.5">
        <button
          v-for="item in items"
          :key="item.label"
          type="button"
          class="flex min-h-11 w-full cursor-pointer items-center gap-2.5 rounded-chip px-2.5 text-left text-sm text-highlighted transition-colors hover:bg-hover active:bg-pressed lg:min-h-10"
          @click="select(item.run)"
        >
          <UIcon
            :name="item.icon"
            class="size-4 shrink-0 text-toned"
          />
          {{ item.label }}
        </button>
        <template v-if="section">
          <div
            class="mx-1.5 my-1.5 h-px bg-line"
            role="separator"
          />
          <button
            type="button"
            class="flex w-full cursor-pointer items-start gap-2.5 rounded-chip px-2.5 py-2 text-left text-warn-ink transition-colors hover:bg-hover active:bg-pressed"
            @click="select(remove)"
          >
            <UIcon
              name="i-lucide-trash-2"
              class="mt-0.5 size-4 shrink-0"
            />
            <span class="flex min-w-0 flex-1 flex-col">
              <span class="text-sm leading-snug">Удалить секцию</span>
              <span class="text-xs leading-snug text-toned">Страницы перейдут в Мои страницы</span>
            </span>
          </button>
        </template>
      </div>
    </template>
  </LazyUPopover>
  <button
    v-else
    type="button"
    class="hit-y-44 relative flex h-8 w-9 shrink-0 cursor-pointer items-center justify-center rounded-item text-dimmed transition-colors hover:text-highlighted active:bg-pressed lg:w-8"
    :class="side ? 'hover:bg-side-hover' : 'hover:bg-hover'"
    :aria-label="`Действия с секцией «${name}»`"
    :title="`Действия с секцией «${name}»`"
    :aria-expanded="open"
    @click="openNow"
  >
    <UIcon
      name="i-lucide-ellipsis"
      class="size-4.25"
    />
  </button>
</template>
