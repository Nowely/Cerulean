<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { searchText } from '~/domain/body'
import { repeatDetail, type RepeatSource } from '~/domain/repeat'
import { splitMatch } from '~/domain/text'
import type { Id, Rec } from '~/domain/types'
import { useDataStore } from '~/stores/data'

const props = defineProps<{ source: RepeatSource, matches: Rec[], query: string }>()
const emit = defineEmits<{ repeat: [id: Id], dismiss: [] }>()
const data = useDataStore()
const all = ref(false)
watch(() => props.query, () => {
  all.value = false
})
const rows = computed(() => (all.value ? props.matches : props.matches.slice(0, 3)).map(rec => ({
  id: rec.id,
  title: splitMatch(rec.text, props.query),
  note: props.source.view.noteOff ? '' : searchText(rec, data.nameOf).trim(),
  detail: repeatDetail(props.source, rec)
})))
</script>

<template>
  <div
    class="flex max-h-[min(16rem,calc(var(--vvh,100dvh)*0.45))] flex-col overflow-x-hidden overflow-y-auto overscroll-contain px-1.5 pt-1 pb-1"
    data-repeat-suggestions
    role="group"
    aria-label="Добавить снова"
    @pointerdown.prevent
    @mousedown.prevent
  >
    <div class="flex h-10 shrink-0 items-center gap-1.5 pl-2 text-13 font-medium text-toned">
      <UIcon
        name="i-lucide-history"
        class="size-4 text-accent-ink"
      />
      Добавить снова
      <button
        type="button"
        class="hit-44 relative ml-auto flex size-9 cursor-pointer items-center justify-center rounded-item hover:bg-hover active:bg-pressed"
        aria-label="Скрыть подсказки"
        @click="emit('dismiss')"
      >
        <UIcon
          name="i-lucide-x"
          class="size-4"
        />
      </button>
    </div>
    <button
      v-for="row in rows"
      :key="row.id"
      type="button"
      :data-repeat-id="row.id"
      class="flex min-h-12 w-full shrink-0 cursor-pointer items-center gap-2 rounded-chip px-2 py-1 text-left hover:bg-hover active:bg-pressed"
      @click="emit('repeat', row.id)"
    >
      <span class="sr-only">Добавить снова</span>
      <span class="min-w-0 flex-1">
        <span class="block truncate text-record leading-5 text-highlighted">{{ row.title.pre }}<strong class="font-semibold text-accent-ink">{{ row.title.mid }}</strong>{{ row.title.post }}</span>
        <span
          v-if="row.note"
          class="block truncate text-meta leading-4 text-toned"
        >{{ row.note }}</span>
      </span>
      <span
        v-if="row.detail"
        class="max-w-[35%] truncate rounded-item bg-chip-elev px-2 py-1 text-13 tabular-nums text-toned"
      >{{ row.detail }}</span>
      <span class="flex size-7 shrink-0 items-center justify-center rounded-item bg-accent-soft text-accent-ink">
        <UIcon
          name="i-lucide-plus"
          class="size-4"
        />
      </span>
    </button>
    <button
      v-if="matches.length > 3"
      type="button"
      class="h-11 shrink-0 cursor-pointer rounded-chip px-2 text-left text-13 font-medium text-accent-ink hover:bg-hover active:bg-pressed"
      :aria-expanded="all"
      @click="all = !all"
    >
      {{ all ? 'Свернуть' : `Все совпадения · ${matches.length}` }}
    </button>
  </div>
</template>
