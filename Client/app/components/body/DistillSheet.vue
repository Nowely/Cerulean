<script setup lang="ts">
// Explicit Note Distillation sheet: previews actionable candidates extracted offline from a record or page note
// (with optional 1-tap BYOK AI refinement for free-form prose) and creates checked subitems/records with 8s undo.
import { computed, ref, watch } from 'vue'
import { useOnline } from '@vueuse/core'
import type { BodyDoc, Due, Id } from '~/domain/types'
import { useDataStore } from '~/stores/data'
import { useJournalStore } from '~/stores/journal'
import { useNow } from '~/composables/useNow'
import { useNotify } from '~/composables/useNotify'
import { docText } from '~/domain/body'
import { distillOffline } from '~/domain/distill'
import { askDistill } from '~/domain/model'
import { formatDue } from '~/domain/dates'
import { count, RECORD_FORMS } from '~/domain/text'
import AdaptiveOverlay from '../overlay/AdaptiveOverlay.vue'

interface ItemRow {
  key: string
  text: string
  due: Due | null
  checked: boolean
}

const props = defineProps<{
  target: { kind: 'record', recId: Id, pageId: Id } | { kind: 'page', pageId: Id }
  doc: BodyDoc | null
}>()
const open = defineModel<boolean>('open', { default: false })

const data = useDataStore()
const journal = useJournalStore()
const now = useNow()
const notify = useNotify()
const online = useOnline()

const rows = ref<ItemRow[]>([])
const loading = ref(false)
const usedAi = ref(false)
let controller: AbortController | null = null

const isRecord = computed(() => props.target.kind === 'record')
const title = computed(() => isRecord.value ? 'Разложить на подпункты' : 'Разложить на записи')
const canAi = computed(() => journal.hasModel() && online.value)

function loadOffline() {
  usedAi.value = false
  rows.value = distillOffline(props.doc, data.nameOf, now.value).map((c, i) => ({
    key: `off-${i}`,
    text: c.text,
    due: c.due,
    checked: true
  }))
}

watch(open, (v) => {
  if (v) loadOffline()
  else {
    controller?.abort()
    loading.value = false
  }
}, { immediate: true })

async function refineWithAi() {
  if (!canAi.value || loading.value) return
  const raw = docText(props.doc, data.nameOf).trim()
  if (!raw) return
  controller?.abort()
  const mine = new AbortController()
  controller = mine
  loading.value = true
  try {
    const items = await askDistill(data.settings, raw, Date.now(), mine.signal)
    if (mine.signal.aborted) return
    if (items.length) {
      rows.value = items.map((it, i) => {
        const date = it.date && /^\d{4}-\d{2}-\d{2}$/.test(it.date) ? it.date : null
        const time = it.time && /^\d{1,2}:\d{2}$/.test(it.time) ? it.time.replace(/^0(\d)/, '$1') : undefined
        return {
          key: `ai-${i}`,
          text: it.text,
          due: date ? (time ? { date, time } : { date }) : null,
          checked: true
        }
      })
      usedAi.value = true
    } else {
      notify('ИИ не нашёл отдельных задач в заметке', undefined, 3000)
    }
  } catch {
    notify('Не удалось уточнить с ИИ, оставили разбор по строкам', undefined, 3000)
  } finally {
    if (controller === mine) {
      controller = null
      loading.value = false
    }
  }
}

const picked = computed(() => rows.value.filter(r => r.checked && r.text.trim()))

function apply() {
  const list = picked.value
  if (!list.length) {
    open.value = false
    return
  }
  const created: Id[] = []
  if (props.target.kind === 'record') {
    let order = data.subitemsOf(props.target.recId).reduce((m, r) => Math.max(m, r.order), -1) + 1
    for (const item of list) {
      const made = data.addRecord({
        pageId: props.target.pageId,
        parentId: props.target.recId,
        text: item.text.trim(),
        due: item.due,
        order: order++
      })
      created.push(made.id)
    }
  } else {
    let order = data.recordsOf(props.target.pageId).reduce((m, r) => Math.max(m, r.order), -1) + 1
    for (const item of list) {
      const made = data.addRecord({
        pageId: props.target.pageId,
        text: item.text.trim(),
        due: item.due,
        order: order++
      })
      created.push(made.id)
    }
  }
  open.value = false
  const label = isRecord.value
    ? `Добавлено подпунктов: ${created.length}`
    : `Добавлено: ${count(created.length, RECORD_FORMS)}`
  notify(label, { label: 'Отменить', run: () => data.purgeRecords(created) }, 8000)
}
</script>

<template>
  <AdaptiveOverlay
    v-model:open="open"
    :title="title"
    width="w-105"
    dialog
  >
    <div
      class="flex flex-col gap-3 px-2 pb-2"
      data-distill-sheet
    >
      <div class="flex items-center justify-between gap-2 px-1 text-13 text-toned">
        <span>{{ usedAi ? 'Извлечено ИИ' : 'По строкам заметки' }}</span>
        <button
          v-if="canAi"
          type="button"
          class="inline-flex cursor-pointer items-center gap-1 rounded-item px-2 py-0.5 text-xs font-medium text-accent-ink transition-colors hover:bg-hover disabled:opacity-50"
          :disabled="loading"
          @click="refineWithAi"
        >
          <UIcon
            :name="loading ? 'i-lucide-loader-circle' : 'i-lucide-sparkles'"
            class="size-3.5"
            :class="loading ? 'animate-spin' : ''"
          />
          <span>{{ loading ? 'Думаем…' : 'Уточнить с ИИ' }}</span>
        </button>
      </div>

      <p
        v-if="!rows.length"
        class="px-1 py-3 text-sm text-toned"
      >
        В заметке не нашлось отдельных пунктов.
      </p>

      <div
        v-else
        data-vaul-no-drag
        class="flex max-h-72 flex-col gap-1.5 overflow-y-auto pr-0.5"
      >
        <div
          v-for="row in rows"
          :key="row.key"
          class="flex items-center gap-2 rounded-card border border-line bg-card/55 px-2.5 py-2"
        >
          <button
            type="button"
            role="checkbox"
            :aria-checked="row.checked"
            :aria-label="`Выбрать «${row.text}»`"
            class="hit-44 relative flex size-5 shrink-0 cursor-pointer items-center justify-center rounded-[5px] border transition-colors"
            :class="row.checked ? 'border-accent bg-accent text-on-accent' : 'border-line2 bg-default'"
            @click="row.checked = !row.checked"
          >
            <UIcon
              v-if="row.checked"
              name="i-lucide-check"
              class="size-3.25 stroke-[2.5]"
            />
          </button>
          <input
            v-model="row.text"
            type="text"
            aria-label="Текст пункта"
            class="min-w-0 flex-1 bg-transparent text-15 text-highlighted outline-none"
          >
          <span
            v-if="row.due"
            class="shrink-0 rounded-opt bg-accent-soft px-1.5 py-0.5 text-xs text-accent-ink"
          >{{ formatDue(row.due, now) }}</span>
        </div>
      </div>

      <div class="flex items-center justify-end gap-2 border-t border-line pt-2.5">
        <UButton
          variant="ghost"
          @click="open = false"
        >
          Отмена
        </UButton>
        <UButton
          color="primary"
          variant="solid"
          :disabled="!picked.length || loading"
          data-distill-apply
          @click="apply"
        >
          Добавить ({{ picked.length }})
        </UButton>
      </div>
    </div>
  </AdaptiveOverlay>
</template>
