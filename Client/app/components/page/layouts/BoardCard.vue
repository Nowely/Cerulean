<script setup lang="ts">
// Single Kanban card inside BoardLayout. Keeps <article> as the single root without declaring
// pointerdown/keydown emits so parent drag/keyboard listeners fall through directly to <article>.
import { computed, ref } from 'vue'
import type { Id, Page, Rec, ViewDef } from '~/domain/types'
import { useShareStore } from '~/stores/share'
import { nb } from '~/domain/text'
import RecordMark from '../../common/RecordMark.vue'
import CheckBox from '../../common/CheckBox.vue'
import ActionMenu, { type MenuItem } from '../../overlay/ActionMenu.vue'
import DueButton from '../../record/DueButton.vue'
import InlinePropChip from '../../record/InlinePropChip.vue'
import QuantityChip from '../../record/QuantityChip.vue'
import StockStepper from '../../record/StockStepper.vue'
import type { BoardColumn, ShownBoardProp } from './boardModel'

const props = defineProps<{
  rec: Rec
  page: Page
  view: ViewDef
  colId: string
  shownProps: ShownBoardProp[]
  nextCol?: BoardColumn
  menuFor: (rec: Rec, colId: string) => MenuItem[][]
  subsText: string | null
  inventory: boolean
  hasCardProps: boolean
  leaving: boolean
  lifted: boolean
  dragDisabled: boolean
  readonly?: boolean
  selecting?: boolean
  selected?: boolean
  isDesktop: boolean
}>()

const emit = defineEmits<{
  'open': []
  'toggle': []
  'toggle-select': [shiftKey: boolean]
  'move-next': []
  'stock-open': [id: Id, open: boolean]
}>()

const share = useShareStore()
const cardReadonly = computed(() => Boolean(props.readonly) || share.isReadonly(props.rec.pageId))
const cardSelecting = computed(() => Boolean(props.selecting) && !cardReadonly.value)
const cardDragDisabled = computed(() => props.dragDisabled || cardReadonly.value)
const EMPTY_MENU: MenuItem[][] = []
const menuOpen = ref(false)
// Evaluate card menu lazily on open; keep last snapshot during close animation without staying subscribed while idle.
const menuItems = computed<MenuItem[][]>(prev => menuOpen.value ? props.menuFor(props.rec, props.colId) : (prev ?? EMPTY_MENU))
</script>

<template>
  <article
    :data-board-card="rec.id"
    class="raised group/row flex min-h-13.5 flex-wrap items-start rounded-card border py-0.5 pr-1 shadow-card transition-[opacity,border-color,background-color] lg:min-h-0 lg:p-0"
    :class="[
      cardSelecting && selected ? 'border-accent bg-sel ring-1 ring-inset ring-accent' : 'border-line bg-elev dark:border-line2',
      lifted ? 'opacity-35' : '',
      leaving ? 'animate-leave' : '',
      !cardDragDisabled ? 'select-none [-webkit-touch-callout:none] max-lg:touch-pan-y lg:cursor-grab lg:active:cursor-grabbing' : ''
    ]"
  >
    <span
      v-if="cardSelecting"
      data-board-no-drag
      class="mt-0.5 shrink-0"
    >
      <CheckBox
        :checked="Boolean(selected)"
        :label="`Выбрать «${rec.text}»`"
        hit="tight"
        @toggle="e => emit('toggle-select', e.shiftKey)"
      />
    </span>
    <span
      v-else-if="!inventory"
      data-board-no-drag
      class="mt-0.5 shrink-0"
    >
      <RecordMark
        :rec="rec"
        :page="page"
        :readonly="cardReadonly"
        area="tight"
        @toggle="emit('toggle')"
      />
    </span>
    <span
      v-else
      class="w-2.5 shrink-0 lg:w-2"
    />
    <div class="flex min-w-0 flex-1 flex-col py-1.25 pr-1 lg:py-1.5">
      <button
        type="button"
        data-board-open
        class="flex min-h-7.5 w-full min-w-0 cursor-pointer flex-col justify-center gap-0.5 py-0.5 text-left wrap-anywhere lg:min-h-8"
        :aria-label="cardSelecting ? `Выбрать «${rec.text}»` : `Открыть «${rec.text}»`"
        @click="cardSelecting ? emit('toggle-select', $event.shiftKey) : emit('open')"
      >
        <span
          class="text-record"
          :class="rec.done && !inventory ? 'text-dimmed line-through' : 'text-highlighted'"
        >{{ nb(rec.text) }}</span>
        <span
          v-if="subsText"
          class="text-meta text-toned"
        >{{ subsText }}</span>
      </button>
      <div
        v-if="rec.due || hasCardProps"
        data-board-no-drag
        class="flex min-h-7.5 min-w-0 flex-wrap items-center gap-x-2 gap-y-4.5 pt-1 pb-0.5 text-meta text-toned lg:gap-y-1 lg:pt-1 lg:pb-0"
        :class="{ 'pointer-events-none': cardSelecting }"
      >
        <DueButton
          v-if="rec.due"
          :rec="rec"
          variant="line"
          :readonly="cardReadonly || cardSelecting"
          @open-change="open => emit('stock-open', rec.id, open)"
        />
        <template
          v-for="{ field, stock, qty } in shownProps"
          :key="field.id"
        >
          <StockStepper
            v-if="stock"
            :page="page"
            :rec="rec"
            :stock="stock"
            :readonly="cardReadonly || cardSelecting || (view.stock?.mode === 'buy' && leaving)"
            :hide-empty="!isDesktop"
            flush
            @open-change="(id, open) => emit('stock-open', id, open)"
          />
          <QuantityChip
            v-else-if="qty"
            :page="page"
            :rec="rec"
            :prop="field"
            :readonly="cardReadonly || cardSelecting"
            :hide-empty="!isDesktop"
            flush
            @open-change="(id, open) => emit('stock-open', id, open)"
          />
          <InlinePropChip
            v-else
            :page="page"
            :rec="rec"
            :prop="field"
            :readonly="cardReadonly || cardSelecting"
            :hide-empty="!isDesktop"
            @open-change="(id, open) => emit('stock-open', id, open)"
          />
        </template>
      </div>
    </div>
    <span
      v-if="!cardReadonly && !cardSelecting"
      data-board-no-drag
      class="order-1 pt-0.5 lg:pt-1 lg:pr-1 lg:opacity-0 lg:transition-opacity lg:group-hover/row:opacity-100 lg:group-focus-within/row:opacity-100 lg:has-[[aria-expanded=true]]:opacity-100"
    >
      <ActionMenu
        v-model:open="menuOpen"
        :items="menuItems"
        :title="rec.text"
        :label="`Действия: ${rec.text}`"
      />
    </span>
    <!-- Quick 1-tap next-column action on phone (where only one column is visible); desktop uses direct drag-and-drop & «⋯» -->
    <div
      v-if="!cardReadonly && !cardSelecting && nextCol"
      class="order-2 basis-full pb-1 lg:hidden"
      :class="inventory ? 'pl-2.5' : 'pl-9.5'"
    >
      <button
        type="button"
        data-board-no-drag
        class="hit-y-44 relative mt-1.5 inline-flex min-h-8.5 cursor-pointer items-center gap-1.5 text-meta font-medium text-accent-ink"
        @click="emit('move-next')"
      >
        В «{{ nextCol.name }}»<UIcon
          name="i-lucide-arrow-right"
          class="size-3.75"
        />
      </button>
    </div>
  </article>
</template>
