<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted } from 'vue'
import { useRouter } from '#imports'
import { useBackLayer } from '~/composables/useBackLayer'
import type { Page } from '~/domain/types'
import { collected, onlyCollects } from '~/domain/collect'
import { dueToday } from '~/domain/summary'
import { useDataStore } from '~/stores/data'
import { useShareStore } from '~/stores/share'
import { useUiStore } from '~/stores/ui'
import { useNotify } from '~/composables/useNotify'

const props = defineProps<{ page: Page, rect: DOMRect, to: string, compact?: boolean, twoLine?: boolean, canTarget?: boolean, offset?: { x: number, y: number } | null }>()
const emit = defineEmits<{ close: [], move: [], target: [], share: [] }>()
useBackLayer(() => true, () => emit('close'))
const router = useRouter()
const data = useDataStore()
const share = useShareStore()
const ui = useUiStore()
const notify = useNotify()
const itemClass = 'flex min-h-11 w-full cursor-pointer items-center gap-3 rounded-item px-2.5 py-1.5 text-left text-sm outline-none hover:bg-hover focus-visible:bg-hover active:bg-pressed disabled:cursor-not-allowed'
const own = computed(() => props.page.kind === 'page')
const shareReadonly = computed(() => share.isReadonly(props.page.id))
const canShare = computed(() => own.value && !onlyCollects(props.page))
const above = computed(() => props.rect.top + props.rect.height / 2 > window.innerHeight / 2)
const cardStyle = computed(() => ({ left: `${props.rect.left}px`, top: `${props.rect.top}px`, width: `${props.rect.width}px`, transform: props.offset ? `translate(${props.offset.x}px, ${props.offset.y}px) scale(1.04)` : undefined }))
const menuStyle = computed(() => ({
  left: `${Math.max(8, Math.min(props.rect.left, window.innerWidth - 264))}px`,
  top: `${above.value ? props.rect.top - 8 : props.rect.bottom + 8}px`,
  maxHeight: above.value
    ? `calc(${Math.max(0, props.rect.top - 16)}px - env(safe-area-inset-top, 0px))`
    : `calc(${Math.max(0, window.innerHeight - props.rect.bottom - 16)}px - env(safe-area-inset-bottom, 0px))`,
  transform: above.value ? 'translateY(-100%)' : undefined
}))

function edit(what: 'title' | 'glyph') {
  if (what === 'title') ui.focusTitle = props.page.id
  else ui.openGlyph = props.page.id
  emit('close')
  void router.push(props.to)
}
function favorite() {
  data.toggleFavorite({ kind: 'page', id: props.page.id })
  emit('close')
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
  emit('close')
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
  emit('close')
  notify('Страница в корзине', { label: 'Отменить', run: () => data.restorePage(id) })
}
function openPage() {
  emit('close')
  void router.push(props.to)
}
function preventScroll(event: TouchEvent) {
  // A menu may itself need to scroll on a short screen.
  if (!(event.target as Element | null)?.closest('[data-home-hold-menu]')) event.preventDefault()
}
function keydown(event: KeyboardEvent) {
  if (event.key === 'Escape') {
    event.preventDefault()
    event.stopPropagation()
    emit('close')
  } else suppressReleaseClick = false
}
let suppressReleaseClick = true
function nextPress() {
  suppressReleaseClick = false
}
function releaseClick(event: MouseEvent) {
  if (!suppressReleaseClick) return
  suppressReleaseClick = false
  event.preventDefault()
  event.stopImmediatePropagation()
}
onMounted(() => {
  document.addEventListener('touchmove', preventScroll, { passive: false })
  document.addEventListener('keydown', keydown)
  document.addEventListener('pointerdown', nextPress, true)
  document.addEventListener('click', releaseClick, true)
})
onBeforeUnmount(() => {
  document.removeEventListener('touchmove', preventScroll)
  document.removeEventListener('keydown', keydown)
  document.removeEventListener('pointerdown', nextPress, true)
  document.removeEventListener('click', releaseClick, true)
})
</script>

<template>
  <Teleport to="body">
    <div
      class="fixed inset-0 z-50"
      :class="{ 'pointer-events-none': offset }"
      data-home-hold
    >
      <button
        type="button"
        aria-label="Закрыть меню"
        tabindex="-1"
        class="absolute inset-0 cursor-default bg-[var(--home-hold-veil)] backdrop-blur-[6px]"
        data-home-hold-veil
        :class="{ 'opacity-0': offset }"
        @click="emit('close')"
      />
      <a
        :href="to"
        class="held-card absolute flex select-none items-center gap-2.5 rounded-card bg-elev px-2.5 text-left shadow-float inset-ring inset-ring-line [-webkit-touch-callout:none]"
        :class="compact ? 'min-h-9 py-1' : twoLine ? 'min-h-12 py-1.5' : 'min-h-9.5 py-1.5'"
        :style="cardStyle"
        data-home-hold-card
        @click.prevent="openPage"
        @contextmenu.prevent
      ><slot /></a>
      <div
        v-if="!offset"
        role="menu"
        :aria-label="`Действия: ${page.title || 'Без названия'}`"
        class="absolute w-64 overflow-y-auto rounded-card border border-line bg-elev p-1.5 shadow-float dark:border-line2"
        :style="menuStyle"
        data-home-hold-menu
      >
        <button
          v-if="canTarget"
          type="button"
          role="menuitem"
          class="text-highlighted"
          :class="itemClass"
          @click="emit('target')"
        >
          <UIcon
            name="i-lucide-pen-line"
            class="size-4.5 shrink-0 text-toned"
          />Записать сюда
        </button>
        <button
          v-if="own && !shareReadonly"
          type="button"
          role="menuitem"
          class="text-highlighted"
          :class="itemClass"
          @click="edit('title')"
        >
          <UIcon
            name="i-lucide-pencil"
            class="size-4.5 shrink-0 text-toned"
          />Переименовать
        </button>
        <button
          v-if="own && !shareReadonly"
          type="button"
          role="menuitem"
          class="text-highlighted"
          :class="itemClass"
          @click="edit('glyph')"
        >
          <UIcon
            name="i-lucide-palette"
            class="size-4.5 shrink-0 text-toned"
          />Значок и цвет
        </button>
        <button
          v-if="own"
          type="button"
          role="menuitem"
          class="text-highlighted"
          :class="itemClass"
          @click="favorite"
        >
          <UIcon
            name="i-lucide-star"
            class="size-4.5 shrink-0 text-toned"
          />{{ page.favorite === null ? 'Добавить в избранное' : 'Убрать из избранного' }}
        </button>
        <div
          v-if="canTarget || own"
          class="mx-1 my-1.5 h-px bg-line"
          role="separator"
        />
        <button
          v-if="own"
          type="button"
          role="menuitem"
          class="text-highlighted"
          :class="itemClass"
          @click="emit('move')"
        >
          <UIcon
            name="i-lucide-folder-input"
            class="size-4.5 shrink-0 text-toned"
          />Переместить в секцию
        </button>
        <button
          v-if="canShare"
          type="button"
          role="menuitem"
          class="text-highlighted"
          :class="itemClass"
          @click="emit('share')"
        >
          <UIcon
            name="i-lucide-share-2"
            class="size-4.5 shrink-0 text-toned"
          />Поделиться
        </button>
        <button
          type="button"
          role="menuitem"
          class="text-highlighted"
          :class="itemClass"
          @click="copy"
        >
          <UIcon
            name="i-lucide-copy"
            class="size-4.5 shrink-0 text-toned"
          />Скопировать как текст
        </button>
        <template v-if="own">
          <div
            class="mx-1 my-1.5 h-px bg-line"
            role="separator"
          />
          <button
            type="button"
            role="menuitem"
            class="text-warn-ink"
            :class="itemClass"
            @click="remove"
          >
            <UIcon
              name="i-lucide-trash-2"
              class="size-4.5 shrink-0"
            />Удалить
          </button>
        </template>
      </div>
    </div>
  </Teleport>
</template>

<style scoped>
.held-card { transform: scale(1.02); }
@media (prefers-reduced-motion: no-preference) {
  .held-card { animation: home-lift 150ms ease-out; }
}
@keyframes home-lift {
  from { transform: scale(1); }
}
</style>
