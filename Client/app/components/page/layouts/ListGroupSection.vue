<script setup lang="ts">
// One group section of ListLayout (ordinary or inventory stock group): sticky folding caption,
// inline SectionAdd, animated row list, tree drop-line, and screen-reader reorder buttons.
import type { Due, Id, Page, PageColor, Rec, ViewDef } from '~/domain/types'
import type { CapturePreview } from '~/composables/useInlineCapture'
import { LIFTED } from '~/composables/useDragSort'
import { useDataStore } from '~/stores/data'
import SectionAdd from '../SectionAdd.vue'
import RecordRow from '../../record/RecordRow.vue'
import OptionPill from '../../common/OptionPill.vue'
import type { TreeMatches, VisibleListGroup } from './listTree'
import type { ListDragController } from './useListDrag'

type AddSeed = { values?: Rec['values'], due?: Due, stockUnits?: Rec['stockUnits'] }

const props = defineProps<{
  group: VisibleListGroup
  page: Page
  view: ViewDef
  groupSize?: number
  pill?: { name: string, color: PageColor } | null
  folded: boolean
  hasSubitems: boolean
  matches?: TreeMatches
  preview?: CapturePreview
  readonly?: boolean
  since?: number
  seen?: number
  selecting?: boolean
  selectedIds?: Set<Id>
  isDesktop: boolean
  controller: ListDragController
}>()

const emit = defineEmits<{
  'toggle-fold': [key: string]
  'add': [group: VisibleListGroup, text: string, skippedProps?: ReadonlySet<Id>, seed?: AddSeed]
  'editing': [open: boolean]
  'open': [rec: Rec]
  'start-select': [id: Id]
  'toggle-select': [id: Id, shiftKey: boolean]
  'inline-open': [id: Id, open: boolean]
}>()

const data = useDataStore()

function shiftRow(rec: Rec, by: -1 | 1) {
  props.controller.shiftRow(rec, by)
}

function disableLeaving(el: Element) {
  if (el instanceof HTMLElement) el.inert = true
}
function enableEntering(el: Element) {
  if (el instanceof HTMLElement) el.inert = false
}
</script>

<template>
  <section
    :aria-label="group.label || undefined"
    v-bind="controller.drag.group(group.key)"
  >
    <h3
      v-if="group.label"
      class="sticky top-(--sticky-top,0px) z-1 flex items-center bg-[var(--row-bg,var(--bg))] transition-[top] duration-200 ease-out"
    >
      <span
        v-if="matches"
        class="flex min-h-8 items-center px-4 pt-2 pb-0.5 text-13 leading-5 font-medium tracking-normal lg:min-h-9 lg:px-0 lg:pt-3 lg:pb-1"
        :class="group.tone === 'warn' ? 'text-warn' : group.stock ? 'text-highlighted' : 'text-toned'"
      >{{ group.label }}</span>
      <button
        v-else
        type="button"
        class="flex min-w-0 cursor-pointer items-center gap-1 pl-4 text-left text-cap leading-5 lg:min-h-9 lg:pl-0"
        :class="[
          group.addable ? 'min-h-11 after:absolute after:inset-0' : 'hit-44 min-h-8 flex-1 pt-2 pr-4 pb-0.5 lg:pt-3 lg:pr-0 lg:pb-1',
          group.tone === 'warn' ? 'text-warn' : controller.drag.joining.value === group.key && !pill ? 'text-accent-ink' : 'text-toned hover:text-highlighted'
        ]"
        :aria-expanded="!folded"
        @click="emit('toggle-fold', group.key)"
      >
        <UIcon
          name="i-lucide-chevron-down"
          class="size-3.5 shrink-0 text-dimmed transition-transform duration-150"
          :class="folded ? '-rotate-90' : ''"
        />
        <!-- As a drop target the pill keeps its colours and takes the accent ring -->
        <OptionPill
          v-if="pill"
          :name="group.label"
          :color="pill.color"
          :ring="controller.drag.joining.value === group.key"
          class="mr-0.5"
        />
        <span
          v-else
          class="truncate text-13 tracking-normal"
          :class="{ 'text-highlighted': group.stock && controller.drag.joining.value !== group.key }"
        >{{ group.label }}</span>
        <span class="shrink-0 font-normal text-dimmed tabular-nums">{{ groupSize }}</span>
      </button>
      <SectionAdd
        v-if="group.addable"
        :page="page"
        :view="view"
        :group="group"
        :preview="preview"
        @add="(text, skipped, seed) => emit('add', group, text, skipped, seed)"
        @editing="v => emit('editing', v)"
      />
      <span
        v-if="group.stock && folded && group.replenishCount"
        class="pointer-events-none ml-auto shrink-0 pr-4 text-cap font-normal text-toned tabular-nums lg:pr-0"
      >Пополнить {{ group.replenishCount }}</span>
    </h3>
    <Transition
      name="mf3-fold"
      @before-enter="enableEntering"
      @before-leave="disableLeaving"
    >
      <ul v-if="!folded">
        <li
          v-for="row in group.rows"
          :key="row.rec.id"
          class="relative rounded-chip"
          :class="[LIFTED, { 'opacity-0': controller.tree.held.value?.id === row.rec.id && controller.tree.held.value.offset }]"
          :style="{ paddingLeft: `${row.depth * 32}px` }"
          :data-tree-row="row.rec.id"
          v-bind="readonly || selecting || matches || row.depth ? {} : controller.item(row.rec.id)"
          @pointerdown="controller.tree.down($event, row.rec.id)"
        >
          <span
            v-if="controller.tree.over.value?.target === row.rec.id && controller.treeLine.value"
            class="pointer-events-none absolute right-2 z-10 h-0.5 rounded-full bg-accent before:absolute before:top-1/2 before:-left-1 before:size-2 before:-translate-y-1/2 before:rounded-full before:bg-accent"
            :class="controller.tree.over.value.zone === 'before' ? 'top-0' : 'bottom-0'"
            :style="{ left: `${44 + controller.treeLine.value.depth * 32}px` }"
            data-tree-drop-line
          />
          <RecordRow
            :ref="el => controller.bindRow(group.key, row.rec.id, el)"
            :rec="row.rec"
            :page="page"
            :view="view"
            :in-stock-section="group.stock"
            :readonly="readonly"
            :selectable="!readonly"
            :selecting="selecting"
            :selected="Boolean(selecting && selectedIds?.has(row.rec.id))"
            :reveal="row.rec.addedAt >= (since ?? Number.POSITIVE_INFINITY)"
            :tint="seen !== undefined && row.rec.via === 'chat' && row.rec.addedAt > seen"
            :leaving="row.depth === 0 && row.rec.id in data.leaving"
            :lifted="controller.drag.lifted.value === row.rec.id || controller.tree.held.value?.id === row.rec.id"
            :drop-target="controller.treeHighlight.value === row.rec.id"
            :grip="isDesktop && !readonly && !selecting && !matches && !row.depth ? controller.drag.handle : undefined"
            :tree-fold="!matches && row.depth < 2"
            :nest-under="!matches && hasSubitems && (!group.stock || row.depth) ? row.previous : undefined"
            :tree-actions="!matches"
            :purchase="row.depth === 0 && !readonly && (!view.from || view.from === 'self')"
            @open="emit('open', row.rec)"
            @select="emit('start-select', row.rec.id)"
            @toggle-select="s => emit('toggle-select', row.rec.id, s)"
            @shift="by => shiftRow(row.rec, by)"
            @nest="parent => controller.nest(row.rec, parent)"
            @outdent="controller.outdent(row.rec)"
            @stock-open="(id, open) => emit('inline-open', id, open)"
            @due-open="(id, open) => emit('inline-open', id, open)"
          />
          <!-- The long press for screen readers (keyboards have Alt+↑/↓ on the row) -->
          <template v-if="!readonly && !selecting && !matches && !row.depth">
            <button
              type="button"
              class="sr-only"
              tabindex="-1"
              @click="shiftRow(row.rec, -1)"
            >
              Выше: {{ row.rec.text }}
            </button>
            <button
              type="button"
              class="sr-only"
              tabindex="-1"
              @click="shiftRow(row.rec, 1)"
            >
              Ниже: {{ row.rec.text }}
            </button>
          </template>
        </li>
      </ul>
    </Transition>
  </section>
</template>
