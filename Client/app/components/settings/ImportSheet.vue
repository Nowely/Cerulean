<script setup lang="ts">
// «Загрузить копию»: both counts up front. Adding to what is here is the default and can be taken back;
// replacing everything asks once more, with both numbers, and saves a copy of what is here first.
import { computed, ref, watch } from 'vue'
import { useRouter } from '#imports'
import { useDataStore } from '~/stores/data'
import { useScreen } from '~/composables/useScreen'
import { useNotify } from '~/composables/useNotify'
import { useCopy } from '~/composables/useCopy'
import { addedText, measure, sizeText, StockImportConflict, type Snapshot } from '~/domain/export'
import AdaptiveOverlay from '../overlay/AdaptiveOverlay.vue'

const props = defineProps<{ file: { name: string, snap: Snapshot } | null }>()
const open = defineModel<boolean>('open', { default: false })
const data = useDataStore()
const router = useRouter()
const notify = useNotify()
const { saveCopy } = useCopy()
const { isDesktop } = useScreen()

const step = ref<'choose' | 'confirm'>('choose')
const conflict = ref('')
watch(step, () => {
  conflict.value = ''
})
watch(open, (v) => {
  if (v) {
    step.value = 'choose'
    conflict.value = ''
  }
})

const here = computed(() => sizeText(measure({ pages: Object.values(data.pages), records: Object.values(data.records) })))
const there = computed(() => props.file ? sizeText(measure(props.file.snap)) : '')
const MERGE = 'Страницы с тем же названием объединятся, одинаковые записи не задвоятся'

function add() {
  if (!props.file) return
  let added: ReturnType<typeof data.addSnapshot>
  try {
    added = data.addSnapshot(props.file.snap)
  } catch (error) {
    if (!(error instanceof StockImportConflict)) throw error
    conflict.value = error.message
    return
  }
  conflict.value = ''
  open.value = false
  const n = { pages: added.pages.length, records: added.records.length }
  if (!added.changed) {
    notify('Всё из файла уже есть здесь', undefined, 4000)
    return
  }
  const text = n.pages || n.records ? addedText(n) : 'Изменения из копии применены'
  notify(text, { label: 'Отменить', run: () => data.takeBack(added) }, 8000)
}

async function replace() {
  if (!props.file) return
  saveCopy('json')
  try {
    await data.importSnapshot(props.file.snap)
  } catch {
    conflict.value = 'Не удалось заменить данные. Попробуйте ещё раз'
    return
  }
  open.value = false
  void router.push('/')
  notify(`Загружено ${there.value}`, undefined, 4000)
}
</script>

<template>
  <AdaptiveOverlay
    v-model:open="open"
    :title="step === 'confirm' ? 'Заменить всё?' : 'Загрузить копию'"
    dialog
    alert
  >
    <div class="flex flex-col gap-2 px-3 pt-1 lg:gap-0 lg:px-2">
      <p class="pb-2 text-body leading-normal text-toned lg:pb-0 lg:text-default">
        <template v-if="step === 'choose'">
          В файле {{ file?.name }} {{ there }}. Здесь сейчас {{ here }}.
        </template>
        <template v-else>
          Здесь удалятся {{ here }}, вместо них будут данные из файла. Перед этим сохранится копия того, что есть сейчас.
        </template>
      </p>
      <p
        v-if="conflict"
        role="alert"
        class="pb-2 text-body text-warn-ink"
      >
        {{ conflict }}
      </p>
      <!-- Desktop: one row, the weighty way on the left in words (Settings «Загрузить копию») -->
      <template v-if="isDesktop">
        <p
          v-if="step === 'choose'"
          class="pt-2 text-13 text-toned"
        >
          {{ MERGE }}
        </p>
        <div class="flex items-center gap-2 pt-4">
          <UButton
            v-if="step === 'choose'"
            color="error"
            variant="ghost"
            class="-ml-3 h-9 text-sm"
            @click="step = 'confirm'"
          >
            Заменить всё
          </UButton>
          <span class="flex-1" />
          <UButton
            class="h-9 text-sm"
            @click="open = false"
          >
            Отмена
          </UButton>
          <UButton
            v-if="step === 'choose'"
            color="primary"
            variant="solid"
            class="h-9 text-sm"
            @click="add"
          >
            Добавить к текущим
          </UButton>
          <UButton
            v-else
            color="error"
            variant="solid"
            class="h-9 text-sm"
            @click="replace"
          >
            Заменить
          </UButton>
        </div>
      </template>
      <template v-else>
        <template v-if="step === 'choose'">
          <UButton
            color="primary"
            variant="solid"
            size="xl"
            block
            @click="add"
          >
            Добавить к текущим
          </UButton>
          <p class="mx-1 -mt-0.5 mb-2 text-center text-13 text-toned">
            {{ MERGE }}
          </p>
          <!-- The phone's «Заменить всё» is warn text (spec, Import); `warn-ink` is the desktop dialog's -->
          <UButton
            color="error"
            variant="outline"
            size="xl"
            block
            class="text-warn"
            @click="step = 'confirm'"
          >
            Заменить всё
          </UButton>
        </template>
        <UButton
          v-else
          color="error"
          variant="solid"
          size="xl"
          block
          @click="replace"
        >
          Заменить
        </UButton>
        <UButton
          size="xl"
          block
          @click="open = false"
        >
          Отмена
        </UButton>
      </template>
    </div>
  </AdaptiveOverlay>
</template>
