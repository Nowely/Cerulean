<script setup lang="ts">
// Trailing action controls for RecordRow: Inbox move button + PlacesPopover, desktop hover/focus
// action strip (move, delete, dropdown), and phone sr-only trigger + lazy ActionMenu sheet.
// Renders as a fragment directly inside .group/row so group-hover/row and DOM selectors stay intact.
import { computed, ref, watch } from 'vue'
import { LazyUDropdownMenu, LazyUTooltip } from '#components'
import type { Id, Rec } from '~/domain/types'
import { useJournalStore } from '~/stores/journal'
import { useRecordActions } from '~/composables/useRecordActions'
import { usePlaces } from '~/composables/usePlaces'
import ActionMenu, { type MenuItem } from '../overlay/ActionMenu.vue'
import PlacesPopover from '../composer/PlacesPopover.vue'
import { Bare, type RecordRowMenu } from './useRecordRowModel'

defineOptions({ inheritAttrs: false })

const props = defineProps<{
  rec: Rec
  moving: boolean
  readonly?: boolean
  selecting?: boolean
  lifted?: boolean
  isDesktop: boolean
  toolsReady: boolean
  menu: RecordRowMenu
  sheet: MenuItem[][]
  swipeDragging: boolean
  onCloseAutoFocus: (e: Event) => void
}>()

const menuOpen = defineModel<boolean | undefined>('menuOpen')
const moveOpen = defineModel<boolean>('moveOpen', { required: true })
const emit = defineEmits<{ 'open-menu': [] }>()

const journal = useJournalStore()
const actions = useRecordActions()
const allPlaces = usePlaces()

const movePop = ref<ReturnType<typeof actions.prepareInboxMove> | null>(null)
watch(movePop, (v) => {
  moveOpen.value = Boolean(v)
})
watch(() => props.selecting, (on) => {
  if (on) movePop.value = null
})
watch(() => props.swipeDragging, (dragging) => {
  if (dragging) movePop.value = null
})

function moveTo(choice: { pageId: Id } | { newList: string }) {
  const move = movePop.value
  movePop.value = null
  void move?.(choice)
}

/** Every page but Входящие (and never Сегодня), then «Новая страница» */
const movePlaces = computed(() => allPlaces.value.filter(p => p.kind !== 'inbox'))
/** With a model its place is the list's first row, tinted like the field's chip (Apple Mail's suggested mailbox) */
const suggested = computed(() => movePop.value && journal.hasModel() ? journal.guessesFor(props.rec, false)[0] ?? null : null)
</script>

<template>
  <!-- Входящие: the move button ends every open row; the places list opens right at it. A computer shows it on hover,
       on keyboard focus and while its list is open (computer delta, item 19) -->
  <span
    v-if="moving"
    class="relative -mr-1.5 ml-0.5 flex shrink-0 lg:mt-0.5 lg:mr-0"
  >
    <component
      :is="isDesktop && toolsReady && !movePop ? LazyUTooltip : Bare"
      text="Переместить"
    >
      <button
        type="button"
        class="hit-44 relative mt-0.25 flex size-10 cursor-pointer items-center justify-center rounded-chip text-toned active:bg-pressed lg:mt-0 lg:size-9 lg:hover:bg-hover"
        :class="{ 'lg:opacity-0 lg:group-hover/row:opacity-100 lg:group-focus-within/row:opacity-100 lg:focus-visible:opacity-100': !movePop }"
        :aria-label="`Переместить «${rec.text}»`"
        aria-haspopup="dialog"
        :aria-expanded="!!movePop"
        data-places-chip
        data-move
        @click="movePop = movePop ? null : actions.prepareInboxMove(rec.id)"
      >
        <UIcon
          name="i-lucide-folder-input"
          class="size-4.5"
        />
      </button>
    </component>
    <PlacesPopover
      v-if="movePop"
      :pages="movePlaces"
      :suggested="suggested"
      below
      label="Куда переместить"
      @pick="id => moveTo({ pageId: id })"
      @create="name => moveTo({ newList: name })"
      @close="movePop = null"
    />
  </span>

  <!-- Desktop: hover actions sit in a dedicated trailing flex slot so they never overlap steppers, +1, or move buttons -->
  <span
    v-if="!readonly && !selecting && isDesktop && !lifted"
    class="ml-1 flex shrink-0 items-center gap-0.5 self-start pt-1 transition-opacity duration-120"
    :class="menuOpen ? 'pointer-events-auto opacity-100' : 'pointer-events-none opacity-0 group-hover/row:pointer-events-auto group-hover/row:opacity-100 group-focus-within/row:pointer-events-auto group-focus-within/row:opacity-100'"
  >
    <!-- In Входящие the move button is the row's own; subitems cannot move independently -->
    <component
      :is="toolsReady ? LazyUTooltip : Bare"
      v-if="!moving && !rec.parentId"
      text="Переместить"
    >
      <UButton
        icon="i-lucide-arrow-right"
        variant="ghost"
        square
        size="sm"
        tabindex="-1"
        :aria-label="`Переместить «${rec.text}»`"
        @click="actions.move([rec.id])"
      />
    </component>
    <component
      :is="toolsReady ? LazyUTooltip : Bare"
      text="Удалить"
    >
      <UButton
        icon="i-lucide-trash-2"
        variant="ghost"
        square
        size="sm"
        tabindex="-1"
        :aria-label="`Удалить «${rec.text}»`"
        @click="actions.remove([rec.id])"
      />
    </component>
    <component
      :is="toolsReady ? LazyUDropdownMenu : Bare"
      v-model:open="menuOpen"
      :items="menu"
      :content="{ align: 'end', onCloseAutoFocus }"
    >
      <component
        :is="toolsReady ? LazyUTooltip : Bare"
        text="Все действия"
      >
        <UButton
          icon="i-lucide-ellipsis"
          variant="ghost"
          square
          size="sm"
          tabindex="-1"
          :aria-label="`Действия: ${rec.text}`"
          @click="!toolsReady && emit('open-menu')"
        />
      </component>
    </component>
  </span>
  <!-- Phone: «⋯» is a sheet, opened by a long press that lets go without moving, and by screen readers -->
  <template v-else-if="!readonly && !selecting && !isDesktop">
    <button
      type="button"
      class="sr-only"
      tabindex="-1"
      :aria-label="`Действия: ${rec.text}`"
      @click="emit('open-menu')"
    />
    <ActionMenu
      v-if="menuOpen !== undefined"
      v-model:open="menuOpen"
      :items="sheet"
      :title="rec.text"
      :label="`Действия: ${rec.text}`"
      bare
    />
  </template>
</template>
