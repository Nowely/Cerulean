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
import { retainedText } from '~/domain/importUndo'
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
const busy = ref(false)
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

function reportFailure(file: NonNullable<typeof props.file>, message: string) {
  if (open.value && props.file === file) conflict.value = message
  else notify(message)
}

async function add() {
  if (!props.file || busy.value) return
  const file = props.file
  busy.value = true
  conflict.value = ''
  let added: Awaited<ReturnType<typeof data.addSnapshot>>
  try {
    added = await data.addSnapshot(file.snap)
  } catch (error) {
    reportFailure(file, error instanceof StockImportConflict ? error.message : 'Не удалось добавить копию. Попробуйте ещё раз')
    return
  } finally {
    busy.value = false
  }
  if (props.file === file) open.value = false
  const n = { pages: added.pages.length, records: added.records.length }
  if (!added.changed) {
    notify('Всё из файла уже есть здесь', undefined, 4000)
    return
  }
  const text = n.pages || n.records ? addedText(n) : 'Изменения из копии применены'
  const undo = async () => {
    try {
      const message = retainedText(await data.takeBack(added))
      if (message) notify(message)
    } catch {
      notify('Не удалось отменить добавление', { label: 'Повторить', run: undo })
    }
  }
  notify(text, { label: 'Отменить', run: undo }, 8000)
}

async function replace() {
  if (!props.file || busy.value) return
  const file = props.file
  if (data.storageError) {
    reportFailure(file, 'Хранилище недоступно — заменить данные сейчас нельзя')
    return
  }
  const size = there.value
  busy.value = true
  conflict.value = ''
  try {
    await saveCopy('json', { record: false })
    await data.importSnapshot(file.snap)
  } catch {
    reportFailure(file, 'Не удалось заменить данные. Попробуйте ещё раз')
    return
  } finally {
    busy.value = false
  }
  if (props.file === file && open.value) {
    open.value = false
    void router.push('/')
  }
  notify(`Загружено ${size}`, undefined, 4000)
}

defineExpose({ busy })
</script>

<template>
  <AdaptiveOverlay
    v-model:open="open"
    :title="step === 'confirm' ? 'Заменить всё?' : 'Загрузить копию'"
    :keep-open="busy"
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
            :disabled="busy"
            @click="step = 'confirm'"
          >
            Заменить всё
          </UButton>
          <span class="flex-1" />
          <UButton
            class="h-9 text-sm"
            :disabled="busy"
            @click="open = false"
          >
            Отмена
          </UButton>
          <UButton
            v-if="step === 'choose'"
            color="primary"
            variant="solid"
            class="h-9 text-sm"
            :disabled="busy"
            @click="add"
          >
            Добавить к текущим
          </UButton>
          <UButton
            v-else
            color="error"
            variant="solid"
            class="h-9 text-sm"
            :disabled="busy"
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
            :disabled="busy"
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
            :disabled="busy"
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
          :disabled="busy"
          @click="replace"
        >
          Заменить
        </UButton>
        <UButton
          size="xl"
          block
          :disabled="busy"
          @click="open = false"
        >
          Отмена
        </UButton>
      </template>
    </div>
  </AdaptiveOverlay>
</template>
