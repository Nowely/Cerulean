<script setup lang="ts">
import { computed, ref, useTemplateRef } from 'vue'
import type { Id, PropDef } from '~/domain/types'
import ActionMenu from '../overlay/ActionMenu.vue'

const props = defineProps<{ fields: PropDef[], title: string }>()
const emit = defineEmits<{ choose: [id: Id, keyboard: boolean] }>()
const menuOpen = ref(false)
const trigger = useTemplateRef<HTMLButtonElement>('trigger')
const single = computed(() => props.fields.length === 1 ? props.fields[0] : undefined)
const label = computed(() => {
  const field = single.value
  if (!field) return `Выбрать свойство: ${props.title}`
  return field.normProp ? `Добавить запас: ${props.title}` : `Задать «${field.name}»: ${props.title}`
})
const items = computed(() => [props.fields.map(field => ({
  label: field.name,
  icon: field.normProp ? 'i-lucide-package' : 'i-lucide-hash',
  onSelect: () => emit('choose', field.id, false)
}))])

defineExpose({
  focus: () => trigger.value?.focus({ preventScroll: true })
})
</script>

<template>
  <span
    class="inline-flex shrink-0"
    @pointerdown.stop
    @click.stop
    @keydown.stop
  >
    <button
      v-if="single && !menuOpen"
      ref="trigger"
      type="button"
      class="hit-y-44 relative inline-flex size-7 cursor-pointer items-center justify-center rounded-item text-dimmed hover:bg-hover hover:text-toned active:bg-pressed"
      :aria-label="label"
      data-row-count-start
      @click="event => emit('choose', single!.id, event.detail === 0)"
    >
      <UIcon
        name="i-lucide-plus"
        class="size-3.5"
      />
    </button>
    <ActionMenu
      v-else
      v-model:open="menuOpen"
      :items="items"
      :label="label"
      :title="title"
    >
      <template #default="{ open }">
        <button
          ref="trigger"
          type="button"
          class="hit-y-44 relative inline-flex size-7 cursor-pointer items-center justify-center rounded-item text-dimmed hover:bg-hover hover:text-toned active:bg-pressed"
          :aria-label="label"
          aria-haspopup="menu"
          :aria-expanded="open"
          data-row-count-start
        >
          <UIcon
            name="i-lucide-plus"
            class="size-3.5"
          />
        </button>
      </template>
    </ActionMenu>
  </span>
</template>
