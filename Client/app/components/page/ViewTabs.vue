<script setup lang="ts">
// Clean Notion-style view tabs shown only when a page has 2+ active views.
// A tap on the active tab opens its settings; right-click or long-press opens its quick menu.
import { computed, nextTick, onBeforeUnmount, onMounted, ref, useTemplateRef, watch } from 'vue'
import type { Id, ViewDef } from '~/domain/types'
import { LAYOUT_NAMES } from '~/domain/templates'
import { swallowNextClick } from '~/utils/swallowClick'
import ActionMenu, { type MenuItem } from '../overlay/ActionMenu.vue'

const props = defineProps<{ views: ViewDef[], current: ViewDef, readonly?: boolean }>()
const emit = defineEmits<{ select: [id: Id | null], settings: [], add: [anchor?: HTMLElement], remove: [view: ViewDef] }>()

const menuOpen = ref(false)
const items = computed<MenuItem[][]>(() => [
  [
    { label: 'Настроить вид', icon: 'i-lucide-sliders-horizontal', opens: true, onSelect: () => emit('settings') },
    { label: 'Новый вид', icon: 'i-lucide-list-plus', opens: true, onSelect: () => emit('add') }
  ],
  [
    props.views.length > 1
      ? { label: 'Удалить вид', icon: 'i-lucide-trash-2', danger: true, hint: 'Записи останутся на странице', onSelect: () => emit('remove', props.current) }
      : { label: 'Удалить вид', icon: 'i-lucide-trash-2', disabled: true, hint: 'Это единственный вид страницы', onSelect: () => {} }
  ]
])

const currentTab = () => strip.value?.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]') ?? null
defineExpose({ currentTab })

// ---------- opening the menu ----------

function tap(v: ViewDef) {
  if (v.id === props.current.id && !props.readonly) emit('settings')
  else emit('select', v.id)
}

async function menuFor(v: ViewDef) {
  if (props.readonly) return
  emit('select', v.id)
  await nextTick()
  menuOpen.value = true
}

// A long press on a phone: the menu of that tab; swallowNextClick prevents the release click from toggling it again
let timer: ReturnType<typeof setTimeout> | undefined
let start: { x: number, y: number } | null = null
function down(e: PointerEvent, v: ViewDef) {
  if (e.pointerType === 'mouse' || props.readonly) return
  clearTimeout(timer)
  start = { x: e.clientX, y: e.clientY }
  timer = setTimeout(() => {
    swallowNextClick(400)
    navigator.vibrate?.(10)
    void menuFor(v)
  }, 450)
}
function move(e: PointerEvent) {
  if (start && Math.hypot(e.clientX - start.x, e.clientY - start.y) > 8) {
    clearTimeout(timer)
    start = null
  }
}
function up() {
  clearTimeout(timer)
  start = null
}
function key(e: KeyboardEvent, v: ViewDef) {
  if (e.key === 'ContextMenu' || (e.key === 'F10' && e.shiftKey)) {
    e.preventDefault()
    void menuFor(v)
  }
}

// ---------- the fade at the end of a strip that scrolls ----------

const strip = useTemplateRef<HTMLElement>('strip')
const more = ref(false)
function measure() {
  const el = strip.value
  more.value = !!el && el.scrollLeft + el.clientWidth < el.scrollWidth - 1
}
/** Scroll only the strip. Leave room for the 32px fade, keeping the start of an oversized label visible. */
function revealCurrent() {
  const el = strip.value
  const tab = currentTab()
  if (!el || !tab) return
  const box = el.getBoundingClientRect()
  const label = tab.getBoundingClientRect()
  const left = label.left - box.left
  if (left < 0) el.scrollLeft += left
  else if (label.right > box.right - 32) el.scrollLeft += Math.min(left, label.right - box.right + 32)
  measure()
}
let ro: ResizeObserver | null = null
onMounted(() => {
  revealCurrent()
  if (strip.value && typeof ResizeObserver !== 'undefined') {
    ro = new ResizeObserver(revealCurrent)
    ro.observe(strip.value)
  }
})
onBeforeUnmount(() => {
  clearTimeout(timer)
  ro?.disconnect()
  ro = null
})
watch([() => props.current.id, () => props.views.map(v => v.name).join()], revealCurrent, { flush: 'post' })
</script>

<template>
  <div class="flex min-w-0 flex-1 items-center">
    <div
      ref="strip"
      class="no-scrollbar flex min-w-0 gap-4.5 overflow-x-auto overflow-y-hidden overscroll-x-contain max-[22rem]:gap-2 lg:gap-5"
      :class="{ 'fade-end': more }"
      role="tablist"
      aria-label="Виды"
      @scroll.passive="measure"
    >
      <template
        v-for="v in views"
        :key="v.id"
      >
        <div
          v-if="v.id === current.id && !readonly"
          class="relative shrink-0"
        >
          <ActionMenu
            v-model:open="menuOpen"
            :items="items"
            :title="v.name"
            :caption="LAYOUT_NAMES[v.layout].toLowerCase()"
            label="Меню вида"
            bare
            labelled
            align="start"
          >
            <button
              type="button"
              tabindex="-1"
              aria-hidden="true"
              class="pointer-events-none absolute inset-0"
            />
          </ActionMenu>
          <button
            type="button"
            role="tab"
            aria-selected="true"
            aria-haspopup="dialog"
            class="-mb-px flex h-10.5 shrink-0 cursor-pointer select-none items-center whitespace-nowrap border-b-2 border-accent px-0 text-sm font-medium text-highlighted transition-colors [-webkit-touch-callout:none]"
            @click="tap(v)"
            @pointerdown="down($event, v)"
            @pointermove="move"
            @pointerup="up"
            @pointercancel="up"
            @contextmenu.prevent="menuFor(v)"
            @keydown="key($event, v)"
          >
            {{ v.name }}
          </button>
        </div>
        <button
          v-else
          type="button"
          role="tab"
          :aria-selected="v.id === current.id"
          class="-mb-px flex h-10.5 shrink-0 cursor-pointer select-none items-center whitespace-nowrap border-b-2 px-0 text-sm transition-colors [-webkit-touch-callout:none]"
          :class="v.id === current.id ? 'border-accent font-medium text-highlighted' : 'border-transparent text-toned hover:text-highlighted'"
          @click="tap(v)"
          @pointerdown="down($event, v)"
          @pointermove="move"
          @pointerup="up"
          @pointercancel="up"
          @contextmenu.prevent="menuFor(v)"
          @keydown="key($event, v)"
        >
          {{ v.name }}
        </button>
      </template>
    </div>
    <button
      v-if="!readonly"
      type="button"
      class="ml-1 flex size-11 shrink-0 cursor-pointer items-center justify-center rounded-item text-toned transition-colors hover:bg-hover hover:text-highlighted active:bg-pressed lg:size-8"
      aria-label="Новый вид"
      aria-haspopup="dialog"
      @click="emit('add', $event.currentTarget as HTMLElement)"
    >
      <UIcon
        name="i-lucide-plus"
        class="size-4.5"
      />
    </button>
  </div>
</template>
