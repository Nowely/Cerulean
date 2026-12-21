<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import type { Id, Rec } from '~/domain/types'
import { repeatDetail, type RepeatSource } from '~/domain/repeat'
import { searchText } from '~/domain/body'
import { nb } from '~/domain/text'
import { useBackLayer } from '~/composables/useBackLayer'
import { useScreen } from '~/composables/useScreen'
import { useDataStore } from '~/stores/data'
import CheckBox from '../../common/CheckBox.vue'

const props = defineProps<{ source: RepeatSource, records: Rec[] }>()
const emit = defineEmits<{ open: [rec: Rec], more: [] }>()
const picking = defineModel<boolean>('picking', { required: true })
const { isDesktop } = useScreen()
useBackLayer(() => !isDesktop.value && picking.value, () => {
  picking.value = false
}, 0)
const data = useDataStore()
const rows = computed(() => props.records.map(rec => ({
  rec,
  note: props.source.view.noteOff ? '' : searchText(rec, data.nameOf).trim(),
  detail: repeatDetail(props.source, rec)
})))
const remaining = computed(() => props.source.records.length - props.records.length)

// Scope selection to the rows on screen, even if a sync or a new completion changes the first ten.
const picked = ref(new Set<Id>())
const all = computed(() => picked.value.size === props.records.length)
watch([picking, () => props.records], ([active, records]) => {
  picked.value = new Set(active ? records.filter(r => picked.value.has(r.id)).map(r => r.id) : [])
})
function activate(rec: Rec) {
  if (!picking.value) emit('open', rec)
  else if (!picked.value.delete(rec.id)) picked.value.add(rec.id)
}
function restore() {
  if (props.source.restore([...picked.value])) picking.value = false
}
</script>

<template>
  <div class="px-2 lg:px-0">
    <ul>
      <li
        v-for="{ rec, note, detail } in rows"
        :key="rec.id"
        class="flex items-center rounded-item"
        :class="picked.has(rec.id) ? 'bg-accent-soft text-highlighted' : 'text-toned'"
      >
        <button
          type="button"
          class="flex min-h-11 min-w-0 flex-1 cursor-pointer items-center gap-2 self-stretch rounded-item py-1.25 pl-2 text-left hover:bg-hover active:bg-pressed lg:pl-0"
          :class="{ 'pr-2': picking }"
          :role="picking ? 'checkbox' : undefined"
          :aria-checked="picking ? picked.has(rec.id) : undefined"
          :data-repeat-pick="picking ? rec.id : undefined"
          @click="activate(rec)"
        >
          <CheckBox
            v-if="picking"
            static
            :checked="picked.has(rec.id)"
          />
          <span class="min-w-0 flex-1">
            <span class="line-clamp-3 text-record wrap-anywhere">{{ nb(rec.text) }}</span>
            <span
              v-if="note"
              class="block truncate text-meta text-toned"
            >{{ note }}</span>
          </span>
          <span
            v-if="detail"
            class="max-w-[40%] truncate text-13 tabular-nums"
          >{{ detail }}</span>
        </button>
        <button
          v-if="!picking"
          type="button"
          class="flex size-11 shrink-0 cursor-pointer items-center justify-center rounded-item text-accent-ink hover:bg-accent-soft active:bg-pressed"
          :aria-label="`Добавить снова · ${rec.text}${detail ? ` · ${detail}` : ''}`"
          :data-repeat-id="rec.id"
          @click="source.restore([rec.id])"
        >
          <UIcon
            name="i-lucide-plus"
            class="size-4.5"
          />
        </button>
      </li>
    </ul>
    <button
      v-if="remaining"
      type="button"
      class="h-11 w-full cursor-pointer rounded-item text-sm text-accent-ink hover:bg-hover active:bg-pressed"
      data-repeat-more
      @click="emit('more')"
    >
      Показать ещё {{ remaining }}
    </button>
    <div
      v-if="picking"
      class="sticky bottom-0 flex flex-wrap items-center gap-2 border-t border-line bg-canvas px-2 pt-1.5 pb-5 text-13 font-medium lg:justify-end lg:px-0"
    >
      <button
        type="button"
        class="h-11 cursor-pointer text-accent-ink hover:underline"
        @click="picked = new Set(all ? [] : records.map(r => r.id))"
      >
        {{ all ? 'Снять выбор' : `Выбрать ${records.length}` }}
      </button>
      <button
        type="button"
        class="min-h-11 flex-1 cursor-pointer rounded-item bg-accent px-2 text-on-accent disabled:cursor-default disabled:opacity-50 lg:flex-none lg:px-4"
        :disabled="!picked.size"
        data-repeat-confirm
        @click="restore"
      >
        Вернуть в список{{ picked.size ? ` · ${picked.size}` : '' }}
      </button>
    </div>
  </div>
</template>
