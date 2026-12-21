<script setup lang="ts">
// Floating link-action toolbar and desktop «/» slash command menu teleported to body for BodyEditor.
import { computed, nextTick, useTemplateRef, watch } from 'vue'
import { shortUrl } from '~/domain/props'
import type { SlashItem, SlashMenu } from '~/composables/useBodyEditing'

export interface LinkPop {
  href: string
  pos: number
  left: number
  top: number
}

const props = defineProps<{
  linkPop: LinkPop | null
  slash: SlashMenu | null
  active: boolean
}>()

const emit = defineEmits<{
  closeLink: [refocus: boolean]
  editLink: []
  removeLink: []
  pickSlash: [item: SlashItem]
  closeSlash: []
}>()

const slashList = useTemplateRef<HTMLElement>('slashList')

const slashStyle = computed(() => {
  const s = props.slash
  if (!s) return undefined
  const width = 272
  const estHeight = Math.min(288, s.items.length * 34 + 14)
  const vw = typeof window !== 'undefined' ? window.innerWidth : 1024
  const vh = typeof window !== 'undefined' ? window.innerHeight : 768
  const left = Math.max(8, Math.min(s.rect.left - 8, vw - width - 8))
  const fitsBelow = s.rect.bottom + 6 + estHeight <= vh - 8
  const top = fitsBelow
    ? s.rect.bottom + 6
    : Math.max(8, s.rect.top - 6 - estHeight)
  return { left: `${left}px`, top: `${top}px` }
})

watch(() => props.slash?.hi, (hi) => {
  if (hi === undefined || !props.active) return
  void nextTick(() => {
    const opt = slashList.value?.querySelectorAll<HTMLElement>('[role="option"]')[hi]
    opt?.scrollIntoView({ block: 'nearest' })
  })
})

watch(() => Boolean(props.slash && props.active), (on, _, onCleanup) => {
  if (!on) return
  const onSlashScroll = () => emit('closeSlash')
  document.addEventListener('scroll', onSlashScroll, true)
  onCleanup(() => document.removeEventListener('scroll', onSlashScroll, true))
}, { immediate: true })

watch(() => Boolean(props.linkPop), (on, _, onCleanup) => {
  if (!on) return
  const onLinkPopKey = (e: KeyboardEvent) => {
    if (e.key !== 'Escape') return
    e.preventDefault()
    e.stopPropagation()
    emit('closeLink', true)
  }
  const onLinkPopOutside = (e: PointerEvent) => {
    const target = e.target as Element | null
    if (target?.closest('[data-body-keep]')) return
    emit('closeLink', false)
  }
  const onLinkPopScroll = () => emit('closeLink', false)
  document.addEventListener('keydown', onLinkPopKey, true)
  document.addEventListener('pointerdown', onLinkPopOutside, true)
  document.addEventListener('scroll', onLinkPopScroll, true)
  onCleanup(() => {
    document.removeEventListener('keydown', onLinkPopKey, true)
    document.removeEventListener('pointerdown', onLinkPopOutside, true)
    document.removeEventListener('scroll', onLinkPopScroll, true)
  })
}, { immediate: true })
</script>

<template>
  <!-- Link popover when tapping/clicking a link inside editable text -->
  <Teleport
    v-if="linkPop"
    to="body"
  >
    <div
      class="raised fixed z-50 flex max-w-68 items-center gap-1 rounded-card border border-line bg-elev p-1 shadow-float dark:border-line2"
      :style="{ left: `${linkPop.left}px`, top: `${linkPop.top}px` }"
      role="toolbar"
      aria-label="Действия со ссылкой"
      data-body-keep
      @mousedown.prevent
      @pointerdown.prevent
    >
      <a
        :href="linkPop.href"
        target="_blank"
        rel="noopener noreferrer nofollow"
        class="hit-y-44 relative inline-flex h-8 min-w-0 flex-1 items-center gap-1.5 rounded-item px-2 text-13 font-medium text-accent-ink transition-colors hover:bg-hover"
        @click="emit('closeLink', false)"
      >
        <UIcon
          name="i-lucide-external-link"
          class="size-3.5 shrink-0"
        />
        <span class="truncate">{{ shortUrl(linkPop.href) }}</span>
      </a>
      <button
        type="button"
        class="hit-y-44 relative flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-item text-toned transition-colors hover:bg-hover hover:text-highlighted"
        aria-label="Изменить ссылку"
        @click="emit('editLink')"
      >
        <UIcon
          name="i-lucide-pencil"
          class="size-3.5"
        />
      </button>
      <button
        type="button"
        class="hit-y-44 relative flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-item text-toned transition-colors hover:bg-hover hover:text-highlighted"
        aria-label="Убрать ссылку"
        @click="emit('removeLink')"
      >
        <UIcon
          name="i-lucide-unlink"
          class="size-3.5"
        />
      </button>
    </div>
  </Teleport>

  <!-- «/» on desktop: the caret face's tools at the caret, each with its Markdown shortcut -->
  <Teleport
    v-if="slash && active"
    to="body"
  >
    <div
      ref="slashList"
      class="raised fixed z-50 max-h-72 w-68 overflow-y-auto rounded-card border border-line bg-default p-1.5 shadow-float dark:border-line2"
      :style="slashStyle"
      role="listbox"
      aria-label="Вставить"
      data-body-keep
      @mousedown.prevent
      @pointerdown.prevent
    >
      <button
        v-for="(item, i) in slash.items"
        :key="item.kind"
        type="button"
        role="option"
        :aria-selected="i === slash.hi"
        class="flex h-8.5 w-full cursor-pointer items-center gap-2.5 rounded-item px-2 text-left text-sm"
        :class="i === slash.hi ? 'bg-muted text-highlighted' : 'text-default hover:bg-hover'"
        @click="emit('pickSlash', item)"
      >
        <UIcon
          :name="item.icon"
          class="size-4 shrink-0 text-toned"
        />
        <span class="min-w-0 flex-1 truncate">{{ item.label }}</span>
        <UKbd :value="item.keys" />
      </button>
    </div>
  </Teleport>
</template>
