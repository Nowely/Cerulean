<script setup lang="ts">
import { nextTick, onMounted, ref, useTemplateRef } from 'vue'
import type { Id, Page } from '~/domain/types'
import { uid } from '~/domain/ids'
import { enableStock } from '~/domain/stock'
import { useDataStore } from '~/stores/data'

const props = defineProps<{ pageId: Id, viewId: Id }>()
const emit = defineEmits<{ close: [] }>()
const data = useDataStore()
const root = useTemplateRef<HTMLElement>('root')

const ids = { amount: uid(), norm: uid(), buy: uid() }
function proposal(page: Page) {
  const next = enableStock(page, ids, page.views.find(v => v.id === props.viewId))
  const buy = next.views.find(v => v.stock?.amountProp === ids.amount)!
  const amount = next.props.find(p => p.id === ids.amount)!.name
  const norm = next.props.find(p => p.id === ids.norm)!.name
  return { next, names: { amount, norm, buy: buy.name, viewId: buy.id } }
}

const initial = data.pages[props.pageId]
const proposed = ref(initial ? proposal(initial).names : null)
const changed = ref(false)

onMounted(async () => {
  await nextTick()
  root.value?.focus()
})

function confirm() {
  const page = data.pages[props.pageId]
  if (!page || page.deletedAt || page.stocks?.length) {
    emit('close')
    return
  }
  const { next, names: current } = proposal(page)
  if (JSON.stringify(current) !== JSON.stringify(proposed.value)) {
    proposed.value = current
    changed.value = true
    return
  }
  data.updatePage(page.id, { props: next.props, views: next.views, stocks: next.stocks })
  emit('close')
}
</script>

<template>
  <div
    v-if="proposed"
    ref="root"
    tabindex="-1"
    class="flex flex-col gap-2.5 px-2 pt-1 pb-2 outline-none"
    @keydown.esc.stop="emit('close')"
  >
    <p class="text-sm leading-relaxed text-default">
      <template v-if="proposed.viewId === ids.buy">
        Появится новый вид «{{ proposed.buy }}» с разделом «Запасы». Текущий вид сохранится.
      </template>
      <template v-else>
        В виде «{{ proposed.buy }}» появится раздел «Запасы».
      </template>
      Вверху раздела будут записи с остатком ниже нормы.
    </p>
    <p class="text-13 leading-relaxed text-toned">
      Добавятся свойства «{{ proposed.amount }}» и «{{ proposed.norm }}». Если выключить запасы, числа сохранятся.
    </p>
    <p
      v-if="changed"
      role="status"
      class="text-13 text-warn-ink"
    >
      Имена изменились. Проверьте их и подтвердите включение ещё раз.
    </p>
    <div class="mt-1 flex justify-end gap-2">
      <UButton
        variant="ghost"
        size="lg"
        class="lg:h-9 lg:text-sm"
        @click="emit('close')"
      >
        Отмена
      </UButton>
      <UButton
        color="primary"
        variant="solid"
        size="lg"
        class="lg:h-9 lg:text-sm"
        @click="confirm"
      >
        Включить
      </UButton>
    </div>
  </div>
</template>
