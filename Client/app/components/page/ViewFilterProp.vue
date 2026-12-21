<script setup lang="ts">
// Property filter sub-screen for non-select custom/system properties (checkbox, created/updated,
// presence checks, number >/< comparisons, text/URL contains) plus deleted-property fallback.
import { computed, ref, watch } from 'vue'
import type { FilterRule, Id, PropDef, ViewDef } from '~/domain/types'
import { readNumberInput } from '~/domain/props'
import { presenceFilterOptions, propChoices } from './viewFilterModel'

const props = defineProps<{
  view: ViewDef
  fieldId: Id
  activeProp?: PropDef
  activeRule?: FilterRule
}>()

const emit = defineEmits<{
  'set-rule': [id: Id, rule: FilterRule | null]
}>()

const presenceOptions = computed(() => presenceFilterOptions(props.view, props.fieldId, props.activeRule))

const textDraft = ref('')
const numDraft = ref('')
const numOp = ref<'gt' | 'lt'>('gt')
const numError = ref(false)

watch([() => props.activeProp, () => props.activeRule], ([p, r]) => {
  numError.value = false
  if (p && (p.type === 'text' || p.type === 'url')) {
    textDraft.value = r?.op === 'contains' && typeof r.value === 'string' ? r.value : ''
  } else if (p && p.type === 'number') {
    numOp.value = r?.op === 'lt' ? 'lt' : 'gt'
    numDraft.value = (r?.op === 'gt' || r?.op === 'lt') && typeof r.value === 'number' ? String(r.value).replace('.', ',') : ''
  }
}, { immediate: true })

function applyTextContains() {
  if (!props.activeProp) return
  const t = textDraft.value.trim()
  emit('set-rule', props.activeProp.id, t ? { field: props.activeProp.id, op: 'contains', value: t } : null)
}

function applyNumCompare(fromToggle = false) {
  if (!props.activeProp) return
  if (fromToggle && !numDraft.value.trim()) {
    numError.value = false
    return
  }
  const n = readNumberInput(numDraft.value)
  if (n === undefined) {
    numError.value = true
    return
  }
  numError.value = false
  emit('set-rule', props.activeProp.id, n !== null ? { field: props.activeProp.id, op: numOp.value, value: n } : null)
}

function pickNumOp(op: 'gt' | 'lt') {
  numOp.value = op
  applyNumCompare(true)
}
</script>

<template>
  <template v-if="activeProp">
    <div
      v-if="activeProp.type === 'checkbox' || activeProp.type === 'created' || activeProp.type === 'updated'"
      role="radiogroup"
      :aria-label="activeProp.name"
      class="flex flex-col"
    >
      <button
        v-for="opt in propChoices(activeProp, activeRule)"
        :key="opt.label"
        type="button"
        role="radio"
        :aria-checked="opt.checked"
        class="flex min-h-11 w-full cursor-pointer items-center gap-2.5 rounded-item px-2.5 text-left text-highlighted transition-colors hover:bg-hover active:bg-pressed lg:min-h-9.5"
        @click="emit('set-rule', activeProp.id, opt.rule)"
      >
        <span class="flex-1">{{ opt.label }}</span>
        <UIcon
          v-if="opt.checked"
          name="i-lucide-check"
          class="size-4 shrink-0 text-accent-ink"
        />
      </button>
    </div>

    <div
      v-else
      class="flex flex-col gap-1"
    >
      <div
        role="radiogroup"
        :aria-label="activeProp.name"
        class="flex flex-col"
      >
        <button
          v-for="opt in presenceOptions"
          :key="opt.key"
          type="button"
          role="radio"
          :aria-checked="opt.rule ? activeRule?.op === opt.rule.op : !activeRule"
          class="flex min-h-11 w-full cursor-pointer items-center gap-2.5 rounded-item px-2.5 text-left text-highlighted transition-colors hover:bg-hover active:bg-pressed lg:min-h-9.5"
          @click="emit('set-rule', activeProp.id, opt.rule)"
        >
          <span class="flex-1">{{ opt.label }}</span>
          <UIcon
            v-if="opt.rule ? activeRule?.op === opt.rule.op : !activeRule"
            name="i-lucide-check"
            class="size-4 shrink-0 text-accent-ink"
          />
        </button>
      </div>

      <!-- Number comparison (> / <) -->
      <form
        v-if="activeProp.type === 'number'"
        class="mt-1 flex flex-col gap-2 border-t border-line px-1.5 pt-2.5"
        @submit.prevent="applyNumCompare()"
      >
        <div class="flex items-center gap-1.5">
          <button
            type="button"
            class="h-11 flex-1 cursor-pointer rounded-item px-2 text-xs font-medium transition-colors lg:h-8"
            :class="activeRule?.op === 'gt'
              ? 'bg-accent-soft text-accent-ink ring-1 ring-inset ring-accent'
              : numOp === 'gt'
                ? 'bg-card text-highlighted ring-1 ring-inset ring-line'
                : 'bg-btn text-toned hover:bg-btn-pressed'"
            @click="pickNumOp('gt')"
          >
            Больше (&gt;)
          </button>
          <button
            type="button"
            class="h-11 flex-1 cursor-pointer rounded-item px-2 text-xs font-medium transition-colors lg:h-8"
            :class="activeRule?.op === 'lt'
              ? 'bg-accent-soft text-accent-ink ring-1 ring-inset ring-accent'
              : numOp === 'lt'
                ? 'bg-card text-highlighted ring-1 ring-inset ring-line'
                : 'bg-btn text-toned hover:bg-btn-pressed'"
            @click="pickNumOp('lt')"
          >
            Меньше (&lt;)
          </button>
        </div>
        <div class="flex items-center gap-1.5">
          <input
            v-model="numDraft"
            type="text"
            inputmode="decimal"
            :placeholder="activeProp.unit ? `Число (${activeProp.unit})` : 'Число'"
            :aria-label="`Значение для «${activeProp.name}»`"
            :aria-invalid="numError || undefined"
            class="h-11 min-w-0 flex-1 rounded-item border bg-default px-2.5 text-input text-highlighted outline-none lg:h-9"
            :class="numError ? 'border-warn focus:border-warn' : 'border-line focus:border-accent'"
            @input="numError = false"
          >
          <UButton
            type="submit"
            size="lg"
            class="lg:h-9 lg:text-sm"
          >
            Ок
          </UButton>
        </div>
        <p
          v-if="numError"
          class="text-xs text-warn-ink"
          role="alert"
        >
          Введите число
        </p>
      </form>

      <!-- Text / URL contains -->
      <form
        v-else-if="activeProp.type === 'text' || activeProp.type === 'url'"
        class="mt-1 flex items-center gap-1.5 border-t border-line px-1.5 pt-2.5"
        @submit.prevent="applyTextContains"
      >
        <input
          v-model="textDraft"
          type="text"
          placeholder="Содержит текст…"
          :aria-label="`Содержит в «${activeProp.name}»`"
          class="h-11 min-w-0 flex-1 rounded-item border border-line bg-default px-2.5 text-input text-highlighted outline-none focus:border-accent lg:h-9"
        >
        <UButton
          type="submit"
          size="lg"
          class="lg:h-9 lg:text-sm"
        >
          Ок
        </UButton>
      </form>
    </div>
  </template>

  <div
    v-else
    class="flex flex-col gap-2 px-2.5 py-2"
  >
    <p class="text-sm text-toned">
      Свойство было удалено.
    </p>
    <button
      v-if="fieldId"
      type="button"
      class="flex min-h-11 w-full cursor-pointer items-center rounded-item px-2 text-left text-sm font-medium text-accent-ink transition-colors hover:bg-hover active:bg-pressed lg:min-h-9.5"
      @click="emit('set-rule', fieldId, null)"
    >
      Снять фильтр
    </button>
  </div>
</template>
