<script setup lang="ts">
// Shared Notion-style Select option picker: search, create a new option inline (with Enter or 1 tap),
// edit an option's name/color, or delete it directly inside the picker without leaving the list/table/record.
import { computed, nextTick, ref, useTemplateRef } from 'vue'
import type { Id, Page, PageColor, PropDef, PropOption } from '~/domain/types'
import { useDataStore } from '~/stores/data'
import { useRecordActions } from '~/composables/useRecordActions'
import { nextColor, optionColor } from '~/domain/props'
import { ofProp, plural, RECORD_FORMS } from '~/domain/text'
import OptionPill from '../common/OptionPill.vue'
import ColorSwatches from '../common/ColorSwatches.vue'

const props = defineProps<{
  page: Page
  prop: PropDef
  value: Id | null
}>()
const emit = defineEmits<{ pick: [optionId: Id | null] }>()

const data = useDataStore()
const { undoNotice, applyPropertyChange } = useRecordActions()
const query = ref('')
const editingId = ref<Id | null>(null)
const editName = ref<string>()
// The editor is inside v-for, with just the active option rendering an input.
const editInput = useTemplateRef<HTMLInputElement[]>('editInput')

const liveProp = computed(() => data.pages[props.page.id]?.props.find(p => p.id === props.prop.id) ?? props.prop)
const options = computed(() => liveProp.value.options ?? [])
const trimmed = computed(() => query.value.trim())

const filtered = computed(() => {
  const q = trimmed.value.toLowerCase()
  if (!q) return options.value
  return options.value.filter(o => o.name.toLowerCase().includes(q))
})

const exactMatch = computed(() => {
  const q = trimmed.value.toLowerCase()
  return q ? options.value.find(o => o.name.trim().toLowerCase() === q) : undefined
})

const previewColor = computed(() => nextColor(options.value))

function createAndPick() {
  if (!trimmed.value) return
  if (exactMatch.value) {
    emit('pick', exactMatch.value.id)
    query.value = ''
    return
  }
  const created = data.addPropOption(props.page.id, liveProp.value.id, trimmed.value, previewColor.value)
  if (!created) return
  query.value = ''
  emit('pick', created.id)
}

function onSearchEnter() {
  if (!trimmed.value) return
  if (exactMatch.value) {
    emit('pick', exactMatch.value.id)
    query.value = ''
    return
  }
  if (filtered.value.length === 1 && filtered.value[0]!.name.toLowerCase() === trimmed.value.toLowerCase()) {
    emit('pick', filtered.value[0]!.id)
    query.value = ''
    return
  }
  createAndPick()
}

function onSearchEsc(e: KeyboardEvent) {
  if (query.value) {
    e.preventDefault()
    e.stopPropagation()
    query.value = ''
  }
}

async function openEdit(option: PropOption) {
  if (editingId.value === option.id) {
    editingId.value = null
    return
  }
  editingId.value = option.id
  editName.value = undefined
  await nextTick()
  editInput.value?.[0]?.focus()
}

function cancelEdit() {
  editName.value = undefined
  editingId.value = null
}

function saveEdit(option: PropOption) {
  const clean = editName.value?.trim()
  editName.value = undefined
  if (clean && clean !== option.name) {
    data.updateProp(props.page.id, liveProp.value.id, {
      options: options.value.map(o => o.id === option.id ? { ...o, name: clean } : o)
    })
  }
}

function setOptionColor(option: PropOption, color: PageColor) {
  data.updateProp(props.page.id, liveProp.value.id, {
    options: options.value.map(o => o.id === option.id ? { ...o, color } : o)
  })
}

async function deleteOption(option: PropOption) {
  editingId.value = null
  const done = await applyPropertyChange(data.removeOption(props.page.id, liveProp.value.id, option.id))
  if (!done) return
  const what = done.count ? `, ${done.count} ${plural(done.count, RECORD_FORMS)} без ${ofProp(liveProp.value.name)}` : ''
  undoNotice(`Вариант «${option.name}» удалён${what}`, done.undo)
}
</script>

<template>
  <div class="flex flex-col pb-1">
    <div class="px-2 pt-1 pb-2">
      <div class="flex h-9 items-center gap-2 rounded-item bg-card px-2.5 ring-1 ring-inset ring-line focus-within:ring-accent">
        <UIcon
          name="i-lucide-search"
          class="size-3.75 shrink-0 text-dimmed"
        />
        <input
          v-model="query"
          type="text"
          autocomplete="off"
          class="h-full min-w-0 flex-1 bg-transparent text-input text-highlighted outline-none placeholder:text-dimmed"
          placeholder="Найти или создать…"
          aria-label="Найти или создать вариант"
          @keydown.enter.prevent="onSearchEnter"
          @keydown.esc="onSearchEsc"
        >
      </div>
    </div>

    <button
      v-if="trimmed && !exactMatch"
      type="button"
      class="flex min-h-10 w-full cursor-pointer items-center gap-2 rounded-chip px-3 text-left text-sm text-highlighted transition-colors hover:bg-hover active:bg-pressed"
      @click="createAndPick"
    >
      <span class="shrink-0 text-13 text-toned">Создать</span>
      <OptionPill
        :name="trimmed"
        :color="previewColor"
      />
    </button>

    <div
      v-for="o in filtered"
      :key="o.id"
      class="flex flex-col"
    >
      <div class="group/opt flex min-h-10 items-center rounded-chip pr-1 transition-colors hover:bg-hover">
        <button
          type="button"
          class="flex min-h-10 min-w-0 flex-1 cursor-pointer items-center gap-2.5 px-3 text-left text-sm text-highlighted active:bg-pressed lg:min-h-9.5"
          :aria-pressed="o.id === value"
          @click="emit('pick', o.id)"
        >
          <span class="flex min-w-0 flex-1">
            <OptionPill
              :name="o.name"
              :color="optionColor(options, o)"
            />
          </span>
          <UIcon
            v-if="o.id === value"
            name="i-lucide-check"
            class="size-4.5 shrink-0 text-accent"
          />
        </button>
        <button
          type="button"
          class="hit-44 relative flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-item text-dimmed transition-colors hover:bg-pressed hover:text-highlighted"
          aria-label="Параметры варианта"
          :aria-expanded="editingId === o.id"
          @click.stop="openEdit(o)"
        >
          <UIcon
            name="i-lucide-ellipsis"
            class="size-4"
          />
        </button>
      </div>

      <div
        v-if="editingId === o.id"
        class="mx-2 mb-1.5 flex flex-col gap-2 rounded-item border border-line bg-card p-2"
      >
        <input
          ref="editInput"
          :value="editName ?? o.name"
          type="text"
          autocomplete="off"
          class="h-8.5 w-full rounded-opt bg-default px-2 text-input text-highlighted ring-1 ring-inset ring-line outline-none focus:ring-accent"
          aria-label="Название варианта"
          @input="e => editName = (e.target as HTMLInputElement).value"
          @blur="saveEdit(o)"
          @keydown.enter.prevent="saveEdit(o); editingId = null"
          @keydown.esc.prevent.stop="cancelEdit"
        >
        <div class="flex items-center justify-between gap-1">
          <ColorSwatches
            :model-value="optionColor(options, o)"
            surface="surface"
            size="sm"
            :label="`Цвет варианта «${o.name}»`"
            @update:model-value="c => c && setOptionColor(o, c)"
          />
          <div class="ml-2 border-l border-line pl-2">
            <button
              type="button"
              class="hit-44 relative flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-opt text-warn-ink transition-colors hover:bg-hover active:bg-pressed"
              :aria-label="`Удалить вариант «${o.name}»`"
              @click="deleteOption(o)"
            >
              <UIcon
                name="i-lucide-trash-2"
                class="size-4"
              />
            </button>
          </div>
        </div>
      </div>
    </div>

    <p
      v-if="!filtered.length && !trimmed"
      class="px-3 py-3 text-center text-13 text-dimmed"
    >
      Введите название выше, чтобы создать первый вариант
    </p>

    <button
      v-if="value"
      type="button"
      class="mt-0.5 flex min-h-10 w-full cursor-pointer items-center gap-2 rounded-chip border-t border-default px-3 text-left text-sm text-toned transition-colors hover:bg-hover active:bg-pressed"
      @click="emit('pick', null)"
    >
      Убрать
    </button>
  </div>
</template>
