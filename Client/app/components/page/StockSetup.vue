<script setup lang="ts">
import { nextTick, onMounted, ref, useTemplateRef } from 'vue'
import type { Id, Page } from '~/domain/types'
import { uid } from '~/domain/ids'
import { enableStock, uniqueStockName } from '~/domain/stock'
import { useDataStore } from '~/stores/data'

const props = defineProps<{ pageId: Id, viewId: Id }>()
const emit = defineEmits<{ close: [] }>()
const data = useDataStore()
const root = useTemplateRef<HTMLElement>('root')

function names(page: Page) {
  const amount = uniqueStockName('Осталось', page.props.map(p => p.name))
  const norm = uniqueStockName('Норма', [...page.props.map(p => p.name), amount])
  const buy = uniqueStockName('Купить с запасами', page.views.map(v => v.name))
  const stock = uniqueStockName('Запасы', [...page.views.map(v => v.name), buy])
  return { amount, norm, buy, stock }
}

const initial = data.pages[props.pageId]
const proposed = ref(initial ? names(initial) : null)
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
  const current = names(page)
  if (JSON.stringify(current) !== JSON.stringify(proposed.value)) {
    proposed.value = current
    changed.value = true
    return
  }
  const ids = { amount: uid(), norm: uid(), buy: uid(), stock: uid() }
  const next = enableStock(page, ids, page.views.find(v => v.id === props.viewId))
  data.updatePage(page.id, { props: next.props, views: next.views, stocks: next.stocks })
  emit('close')
}
</script>

<template>
  <div
    v-if="proposed"
    ref="root"
    tabindex="-1"
    class="flex flex-col gap-3 px-2 pt-2 pb-3 outline-none"
    @keydown.esc.stop="emit('close')"
  >
    <h3 class="text-base font-semibold text-highlighted">
      Включить запасы?
    </h3>
    <p class="text-15 text-default">
      На строках появится счётчик остатка («{{ proposed.amount }}» и «{{ proposed.norm }}»), а также виды «{{ proposed.buy }}» и «{{ proposed.stock }}».
    </p>
    <p class="text-sm text-toned">
      Когда остаток упадёт до 1 или ниже (при норме больше 1), запись сама появится в списке покупок. Текущие записи и поля останутся как есть.
    </p>
    <p
      v-if="changed"
      role="status"
      class="text-sm text-warn-ink"
    >
      Имена изменились. Проверьте их и подтвердите включение ещё раз.
    </p>
    <div class="mt-1 flex justify-end gap-2">
      <UButton
        variant="ghost"
        @click="emit('close')"
      >
        Отмена
      </UButton>
      <UButton
        color="primary"
        variant="solid"
        @click="confirm"
      >
        Включить
      </UButton>
    </div>
  </div>
</template>
