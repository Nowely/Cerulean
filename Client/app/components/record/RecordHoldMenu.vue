<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted } from 'vue'
import { useBackLayer } from '~/composables/useBackLayer'
import type { MenuItem } from '../overlay/ActionMenu.vue'

const props = defineProps<{ title: string, rect: DOMRect, down: boolean, offset: { x: number, y: number } | null, items: MenuItem[][] }>()
const emit = defineEmits<{ close: [], open: [] }>()
useBackLayer(() => !props.down && !props.offset, () => emit('close'))
const above = computed(() => props.rect.top + props.rect.height / 2 > window.innerHeight / 2)
const rowStyle = computed(() => ({ left: `${props.rect.left}px`, top: `${props.rect.top}px`, width: `${props.rect.width}px`, transform: props.offset ? `translate(${props.offset.x}px, ${props.offset.y}px) scale(1.04)` : 'scale(1.02)' }))
const menuStyle = computed(() => ({
  left: `${Math.max(8, Math.min(props.rect.left + 44, window.innerWidth - 264))}px`,
  top: `${above.value ? props.rect.top - 8 : props.rect.bottom + 8}px`,
  maxHeight: above.value
    ? `calc(${Math.max(0, props.rect.top - 16)}px - env(safe-area-inset-top, 0px))`
    : `calc(${Math.max(0, window.innerHeight - props.rect.bottom - 16)}px - env(safe-area-inset-bottom, 0px))`,
  transform: above.value ? 'translateY(-100%)' : undefined
}))
function select(item: MenuItem) {
  emit('close')
  item.onSelect()
}
function preventScroll(event: TouchEvent) {
  if (!(event.target as Element | null)?.closest('[data-record-hold-menu]')) event.preventDefault()
}
function key(e: KeyboardEvent) {
  if (e.key === 'Escape') {
    e.preventDefault()
    e.stopPropagation()
    emit('close')
  }
}
onMounted(() => {
  document.addEventListener('touchmove', preventScroll, { passive: false })
  document.addEventListener('keydown', key)
})
onBeforeUnmount(() => {
  document.removeEventListener('touchmove', preventScroll)
  document.removeEventListener('keydown', key)
})
</script>

<template>
  <Teleport to="body">
    <div
      class="fixed inset-0 z-50"
      :class="{ 'pointer-events-none': down }"
      data-record-hold
    >
      <button
        type="button"
        aria-label="Закрыть меню записи"
        tabindex="-1"
        class="absolute inset-0 cursor-default bg-[var(--home-hold-veil)] backdrop-blur-[6px]"
        data-record-hold-veil
        :class="{ 'opacity-0': offset }"
        @click="emit('close')"
      />
      <div
        role="button"
        tabindex="0"
        :aria-label="`Открыть «${title}»`"
        class="raised record-held absolute select-none rounded-card bg-elev shadow-float inset-ring inset-ring-line [-webkit-touch-callout:none]"
        :style="rowStyle"
        data-record-held-row
        @click="emit('open')"
        @keydown.enter.prevent="emit('open')"
        @contextmenu.prevent
      >
        <div
          class="pointer-events-none"
          aria-hidden="true"
        >
          <slot />
        </div>
      </div>
      <div
        v-if="!offset"
        role="menu"
        :aria-label="`Действия: ${title}`"
        class="absolute w-64 overflow-y-auto rounded-card border border-line bg-elev p-1.5 shadow-float dark:border-line2"
        :style="menuStyle"
        data-record-hold-menu
      >
        <template
          v-for="(group, index) in items"
          :key="index"
        >
          <div
            v-if="index"
            class="mx-1 my-1.5 h-px bg-line"
            role="separator"
          />
          <button
            v-for="item in group"
            :key="item.label"
            type="button"
            role="menuitem"
            class="flex min-h-11 w-full cursor-pointer items-center gap-3 rounded-item px-2.5 py-1.5 text-left text-sm outline-none hover:bg-hover focus-visible:bg-hover active:bg-pressed"
            :class="item.danger ? 'text-warn-ink' : 'text-highlighted'"
            @click="select(item)"
          >
            <UIcon
              :name="item.icon"
              class="size-4.5 shrink-0"
              :class="item.danger ? '' : 'text-toned'"
            />{{ item.label }}
          </button>
        </template>
      </div>
    </div>
  </Teleport>
</template>

<style scoped>
@media (prefers-reduced-motion: no-preference) {
  .record-held { animation: record-lift 150ms ease-out; }
}
@keyframes record-lift {
  from { transform: scale(1); }
}
</style>
