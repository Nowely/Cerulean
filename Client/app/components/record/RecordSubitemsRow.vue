<script setup lang="ts">
// Opt-in Notion-style Sub-items property row inside RecordProperties: card visibility menu,
// progress counter/collapse toggle, inline + Подпункт AddRow, and expandable subitems list.
import { computed, nextTick, ref, useTemplateRef, watch } from 'vue'
import type { Page, PropDisplay, Rec } from '~/domain/types'
import { useDataStore } from '~/stores/data'
import { DISPLAY_MODES, RECORD_DISPLAY_LABEL } from '~/domain/props'
import AdaptiveOverlay from '../overlay/AdaptiveOverlay.vue'
import AddRow from '../common/AddRow.vue'
import RecordRow from './RecordRow.vue'

const props = defineProps<{
  rec: Rec
  page?: Page
  subs: Rec[]
  subitemsDisplay: PropDisplay
  full: boolean
  glance: boolean
  readonly?: boolean
  canAddSub: boolean
  labelMenuOpen: boolean
}>()

const adding = defineModel<boolean>('adding', { default: false })
const emit = defineEmits<{
  'label-open': [open: boolean]
  'label-closed': []
  'set-display': [mode: PropDisplay]
  'disable': []
  'open-sub': [rec: Rec]
}>()

const data = useDataStore()
const subsOpen = ref(true)
const subAdder = useTemplateRef<InstanceType<typeof AddRow>>('subAdder')

watch(() => props.rec.id, () => {
  subsOpen.value = true
  adding.value = false
})

const done = computed(() => props.subs.filter(s => s.done).length)

async function startAddSub() {
  if (!props.canAddSub) return
  subsOpen.value = true
  adding.value = true
  await nextTick()
  subAdder.value?.start()
}

/** «+ Подпункт»: the subitem goes to the end of the list and expands the group if it was folded */
function addSub(text: string) {
  if (!props.canAddSub || data.isReadonlyPage(props.rec.pageId)) return
  subsOpen.value = true
  data.addRecord({ pageId: props.rec.pageId, parentId: props.rec.id, text }, 'inline')
}

function onAdderOpen(open: boolean) {
  if (!open) adding.value = false
}
</script>

<template>
  <div
    class="flex flex-col"
    data-subitems-prop
  >
    <div class="flex min-h-11 items-center gap-2.5 lg:min-h-9 lg:gap-3">
      <AdaptiveOverlay
        v-if="!glance && !readonly && page"
        :open="labelMenuOpen"
        title="Подпункты"
        width="w-60"
        align="start"
        @update:open="v => emit('label-open', v)"
        @closed="emit('label-closed')"
      >
        <template #trigger>
          <button
            type="button"
            class="hit-y-44 relative -ml-1.5 flex w-28 shrink-0 cursor-pointer items-center gap-1.5 rounded-item px-1.5 py-1 text-left text-meta text-toned transition-colors hover:bg-hover hover:text-highlighted active:bg-pressed sm:w-34 lg:gap-2"
            aria-label="Свойство «Подпункты»"
            :aria-expanded="labelMenuOpen"
            data-subitems-label
          >
            <UIcon
              name="i-lucide-list-tree"
              class="size-3.5 shrink-0 text-dimmed"
            />
            <span class="truncate">Подпункты</span>
          </button>
        </template>
        <div class="flex flex-col pb-1">
          <div class="px-3 pt-1.5 pb-1 text-xs font-medium text-dimmed">
            {{ RECORD_DISPLAY_LABEL }}
          </div>
          <button
            v-for="opt in DISPLAY_MODES"
            :key="opt.value"
            type="button"
            class="flex min-h-11 w-full cursor-pointer items-center gap-2.5 rounded-chip px-3 text-left text-sm text-highlighted transition-colors hover:bg-hover active:bg-pressed lg:min-h-9"
            :aria-pressed="subitemsDisplay === opt.value"
            @click="emit('set-display', opt.value)"
          >
            <span class="min-w-0 flex-1 truncate">{{ opt.label }}</span>
            <UIcon
              v-if="subitemsDisplay === opt.value"
              name="i-lucide-check"
              class="size-4 shrink-0 text-accent"
            />
          </button>
          <template v-if="page.kind === 'page' && !subs.length">
            <div class="mx-3 my-1 border-t border-line" />
            <button
              type="button"
              class="flex min-h-11 w-full cursor-pointer items-center gap-2.5 rounded-chip px-3 text-left text-sm text-warn-ink transition-colors hover:bg-hover active:bg-pressed lg:min-h-9.5"
              @click="emit('disable')"
            >
              <UIcon
                name="i-lucide-eye-off"
                class="size-4 shrink-0"
              />
              <span>Выключить на странице</span>
            </button>
          </template>
        </div>
      </AdaptiveOverlay>
      <span
        v-else
        class="flex w-26.5 shrink-0 items-center gap-1.5 text-meta text-toned sm:w-32.5 lg:gap-2"
      >
        <UIcon
          name="i-lucide-list-tree"
          class="size-3.5 shrink-0 text-dimmed"
        />
        <span class="truncate">Подпункты</span>
      </span>
      <div class="flex min-w-0 flex-1 items-center gap-1">
        <button
          v-if="subs.length"
          type="button"
          class="hit-y-44 relative -ml-1.5 inline-flex h-7 cursor-pointer items-center gap-1 rounded-item px-1.5 text-record text-highlighted transition-colors hover:bg-hover active:bg-pressed lg:text-sm"
          :aria-expanded="subsOpen"
          data-subitems-toggle
          @click="subsOpen = !subsOpen"
        >
          <span class="tabular-nums">{{ done }} из {{ subs.length }}</span>
          <UIcon
            name="i-lucide-chevron-down"
            class="size-3.5 text-dimmed transition-transform duration-150"
            :class="{ '-rotate-90': !subsOpen }"
          />
        </button>
        <button
          v-if="canAddSub && subs.length"
          type="button"
          class="hit-y-44 relative flex size-9 cursor-pointer items-center justify-center rounded-item text-toned transition-colors hover:bg-hover hover:text-highlighted active:bg-pressed lg:size-7"
          aria-label="Добавить подпункт"
          data-subitems-add
          @click="startAddSub"
        >
          <UIcon
            name="i-lucide-plus"
            class="size-3.5"
          />
        </button>
        <button
          v-else-if="canAddSub"
          type="button"
          class="hit-y-44 relative -ml-1.5 inline-flex h-7 cursor-pointer items-center gap-1 rounded-item px-1.5 text-record text-dimmed transition-colors hover:bg-hover hover:text-highlighted active:bg-pressed lg:text-sm"
          data-subitems-add
          @click="startAddSub"
        >
          <UIcon
            name="i-lucide-plus"
            class="size-3.5"
          />
          <span>Добавить</span>
        </button>
        <span
          v-else-if="!subs.length"
          class="text-meta text-dimmed"
        >Пусто</span>
      </div>
    </div>

    <!-- Full-width expandable subitems list directly under the Подпункты property row -->
    <div
      v-if="(subs.length && subsOpen && page) || adding"
      class="-mx-4 mt-0.5 mb-1 lg:mx-0"
      data-subitems-list
    >
      <ul v-if="subs.length && subsOpen && page">
        <li
          v-for="s in subs"
          :key="s.id"
        >
          <RecordRow
            :rec="s"
            :page="page"
            :view="undefined"
            :readonly="!full || readonly"
            reveal
            @open="emit('open-sub', s)"
          />
        </li>
      </ul>
      <AddRow
        v-if="canAddSub && (subs.length || adding)"
        ref="subAdder"
        label="Подпункт"
        class="pt-0.5"
        @add="addSub"
        @open="onAdderOpen"
      />
    </div>
  </div>
</template>
