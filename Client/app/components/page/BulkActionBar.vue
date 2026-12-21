<script setup lang="ts">
// Calm docked bulk-action bar shown inside AppScreen #dock while multi-select mode is active on a page.
import { computed, ref } from 'vue'
import type { Due } from '~/domain/types'
import { count as formatCount } from '~/domain/text'
import { useScreen } from '~/composables/useScreen'
import AdaptiveOverlay from '../overlay/AdaptiveOverlay.vue'
import DatePicker from '../record/DatePicker.vue'

const props = withDefaults(defineProps<{
  count: number
  total: number
  extraSubitems: number
  columnOnly: boolean
  canDone?: boolean
  allDone?: boolean
  shop?: boolean
}>(), { canDone: false, allDone: false, shop: false })

const emit = defineEmits<{
  toggleAll: []
  done: []
  due: [due: Due | null]
  move: []
  remove: []
  cancel: []
}>()

const { isDesktop } = useScreen()
const dueOpen = ref(false)
let pendingDue: Due | null | undefined

const allPicked = computed(() => props.total > 0 && props.count >= props.total)
const doneLabel = computed(() => props.allDone
  ? (props.shop ? 'Снова' : 'Вернуть')
  : (props.shop ? 'Куплено' : 'Сделано'))

function onPickDue(due: Due | null) {
  pendingDue = due
  dueOpen.value = false
}

function flushDue() {
  if (pendingDue === undefined) return
  const next = pendingDue
  pendingDue = undefined
  emit('due', next)
}
</script>

<template>
  <div
    class="rounded-2xl border border-line bg-elev px-2.5 py-2 shadow-card dark:border-line2"
    role="region"
    aria-label="Массовые действия"
    data-bulk-bar
  >
    <div class="flex flex-wrap items-center gap-x-1 gap-y-2 pb-1.5">
      <span class="pl-1 text-sm font-medium text-highlighted tabular-nums">
        Выбрано: {{ count }}
      </span>
      <button
        v-if="total > 0"
        type="button"
        class="hit-y-44 relative min-h-9 shrink-0 cursor-pointer rounded-item px-2 py-1 text-13 font-medium text-accent-ink transition-colors hover:bg-hover active:bg-pressed"
        data-bulk-toggle-all
        @click="emit('toggleAll')"
      >
        {{ allPicked ? 'Снять все' : columnOnly ? 'Все в колонке' : 'Все видимые' }}
      </button>
      <button
        type="button"
        class="hit-y-44 relative ml-auto inline-flex min-h-9 shrink-0 cursor-pointer items-center gap-1 rounded-item px-2 text-13 font-medium text-toned transition-colors hover:bg-hover hover:text-highlighted active:bg-pressed"
        data-bulk-cancel
        @click="emit('cancel')"
      >
        <span>Готово</span>
      </button>
    </div>

    <p
      v-if="extraSubitems"
      class="px-1 pb-2 text-xs text-balance text-toned"
    >
      Удаление и перенос затронут ещё {{ formatCount(extraSubitems, ['подпункт', 'подпункта', 'подпунктов']) }}
    </p>
    <div class="grid auto-cols-[1fr] grid-flow-col gap-1 border-t border-line pt-1.5 lg:flex lg:items-center">
      <button
        v-if="canDone"
        type="button"
        class="flex min-h-11 min-w-0 cursor-pointer flex-col items-center justify-center gap-0.5 rounded-xl px-1 text-11 font-medium text-highlighted transition-colors hover:bg-hover active:bg-pressed disabled:cursor-default disabled:opacity-40 lg:min-h-9.5 lg:flex-row lg:gap-1.5 lg:rounded-chip lg:px-2.5 lg:text-13"
        :disabled="!count"
        data-bulk-done
        @click="emit('done')"
      >
        <UIcon
          :name="allDone ? 'i-lucide-rotate-ccw' : 'i-lucide-circle-check'"
          class="size-4 shrink-0 text-toned"
        />
        <span class="max-w-full truncate">{{ doneLabel }}</span>
      </button>

      <AdaptiveOverlay
        v-model:open="dueOpen"
        title="Срок для выбранных"
        width="w-84"
        :side="isDesktop ? 'top' : 'bottom'"
        align="start"
        @closed="flushDue"
      >
        <template #trigger>
          <button
            type="button"
            class="flex min-h-11 w-full min-w-0 cursor-pointer flex-col items-center justify-center gap-0.5 rounded-xl px-1 text-11 font-medium text-highlighted transition-colors hover:bg-hover active:bg-pressed disabled:cursor-default disabled:opacity-40 lg:min-h-9.5 lg:w-auto lg:flex-row lg:gap-1.5 lg:rounded-chip lg:px-2.5 lg:text-13"
            :disabled="!count"
            aria-haspopup="dialog"
            :aria-expanded="dueOpen"
            data-bulk-due
          >
            <UIcon
              name="i-lucide-calendar"
              class="size-4 shrink-0 text-toned"
            />
            <span class="max-w-full truncate">Срок</span>
          </button>
        </template>
        <DatePicker
          :date="null"
          :show-time="false"
          :show-repeat="false"
          allow-clear
          @change="onPickDue"
          @close="dueOpen = false"
        />
      </AdaptiveOverlay>

      <button
        type="button"
        class="flex min-h-11 min-w-0 cursor-pointer flex-col items-center justify-center gap-0.5 rounded-xl px-1 text-11 font-medium text-highlighted transition-colors hover:bg-hover active:bg-pressed disabled:cursor-default disabled:opacity-40 lg:min-h-9.5 lg:flex-row lg:gap-1.5 lg:rounded-chip lg:px-2.5 lg:text-13"
        :disabled="!count"
        data-bulk-move
        @click="emit('move')"
      >
        <UIcon
          name="i-lucide-folder-input"
          class="size-4 shrink-0 text-toned"
        />
        <span class="max-w-full truncate">Переместить</span>
      </button>

      <button
        type="button"
        class="flex min-h-11 min-w-0 cursor-pointer flex-col items-center justify-center gap-0.5 rounded-xl px-1 text-11 font-medium text-warn-ink transition-colors hover:bg-hover active:bg-pressed disabled:cursor-default disabled:opacity-40 lg:ml-auto lg:min-h-9.5 lg:flex-row lg:gap-1.5 lg:rounded-chip lg:px-2.5 lg:text-13"
        :disabled="!count"
        data-bulk-delete
        @click="emit('remove')"
      >
        <UIcon
          name="i-lucide-trash-2"
          class="size-4 shrink-0"
        />
        <span class="max-w-full truncate">Удалить</span>
      </button>
    </div>
  </div>
</template>
