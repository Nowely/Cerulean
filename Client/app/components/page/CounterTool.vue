<script setup lang="ts">
import { computed, ref, useTemplateRef } from 'vue'
import type { Id, PropDef } from '~/domain/types'
import { useLater } from '~/composables/useLater'
import AdaptiveOverlay from '../overlay/AdaptiveOverlay.vue'

const props = defineProps<{ fields: PropDef[], compact: boolean }>()
const selected = defineModel<Id | null>({ required: true })
const active = computed(() => props.fields.find(p => p.id === selected.value))
const multiple = computed(() => props.fields.length > 1)
const choosing = ref(false)
const trigger = useTemplateRef<HTMLButtonElement>('trigger')
const later = useLater()

async function choose() {
  if (!multiple.value) {
    selected.value = props.fields[0]!.id
    return
  }
  await later.load()
  choosing.value = true
}
</script>

<template>
  <div
    class="flex items-center gap-1 text-13"
    :class="active ? 'min-w-0 max-w-[65%] text-accent-ink' : 'shrink-0 text-toned'"
  >
    <button
      ref="trigger"
      type="button"
      class="hit-44 flex min-w-0 items-center justify-center gap-1.5 rounded-item enabled:cursor-pointer enabled:hover:bg-hover enabled:active:bg-pressed"
      :class="compact && !active ? 'size-11 lg:size-8' : 'h-8 px-2'"
      :aria-label="active ? (multiple ? 'Выбрать счётчик' : active.name) : 'Счётчики'"
      :title="active?.name ?? 'Счётчики'"
      :aria-expanded="multiple ? choosing : undefined"
      :disabled="!!active && !multiple"
      @click="choose"
    >
      <UIcon
        name="i-lucide-list-ordered"
        class="size-4.5 shrink-0"
      />
      <span
        v-if="active || !compact"
        class="truncate"
      >{{ active?.name ?? 'Счётчики' }}</span>
      <UIcon
        v-if="active && multiple"
        name="i-lucide-chevron-down"
        class="size-3.5 shrink-0"
      />
    </button>
    <button
      v-if="active"
      type="button"
      data-bulk-cancel
      class="hit-44 relative h-8 shrink-0 cursor-pointer rounded-item px-2 font-medium hover:bg-hover active:bg-pressed"
      @click="selected = null"
    >
      Готово
    </button>
    <AdaptiveOverlay
      v-if="multiple"
      v-model:open="choosing"
      title="Счётчики"
      width="w-72"
      :anchor="trigger"
    >
      <button
        v-for="field in fields"
        :key="field.id"
        type="button"
        class="flex min-h-11 w-full cursor-pointer items-center gap-2 rounded-item px-2 text-left text-sm text-highlighted hover:bg-hover active:bg-pressed"
        :aria-pressed="field.id === selected"
        @click="selected = field.id; choosing = false"
      >
        <UIcon
          :name="field.normProp ? 'i-lucide-package' : 'i-lucide-hash'"
          class="size-4 shrink-0 text-toned"
        />
        <span class="min-w-0 flex-1 wrap-anywhere">{{ field.name }}</span>
        <UIcon
          v-if="field.id === selected"
          name="i-lucide-check"
          class="size-4 shrink-0 text-accent-ink"
        />
      </button>
    </AdaptiveOverlay>
  </div>
</template>
