<script setup lang="ts">
import { computed } from 'vue'
import type { Id, PropDef } from '~/domain/types'
import ActionMenu from '../overlay/ActionMenu.vue'

const props = defineProps<{ fields: PropDef[], title: string }>()
const emit = defineEmits<{ choose: [id: Id] }>()
const single = computed(() => props.fields.length === 1 ? props.fields[0] : undefined)
const label = computed(() => {
  const field = single.value
  if (!field) return `Выбрать свойство: ${props.title}`
  return field.normProp ? `Добавить запас: ${props.title}` : `Задать «${field.name}»: ${props.title}`
})
const items = computed(() => [props.fields.map(field => ({
  label: field.name,
  icon: field.normProp ? 'i-lucide-package' : 'i-lucide-hash',
  onSelect: () => emit('choose', field.id)
}))])
</script>

<template>
  <span
    class="inline-flex shrink-0"
    @pointerdown.stop
    @click.stop
    @keydown.stop
  >
    <component
      :is="single ? 'span' : ActionMenu"
      v-bind="single ? {} : { items, label, title }"
    >
      <button
        type="button"
        class="hit-44 inline-flex size-7 cursor-pointer items-center justify-center rounded-item text-dimmed hover:bg-hover hover:text-toned active:bg-pressed"
        :aria-label="label"
        data-row-count-start
        @click="single && emit('choose', single.id)"
      >
        <UIcon
          name="i-lucide-plus"
          class="size-3.5"
        />
      </button>
    </component>
  </span>
</template>
