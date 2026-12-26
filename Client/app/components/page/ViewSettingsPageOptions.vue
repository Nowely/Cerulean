<script setup lang="ts">
// Sub-sheet for ViewSettings: page-level capabilities (completion checkboxes, subitems, and stock inventory).
import { computed } from 'vue'
import type { Id, Page } from '~/domain/types'
import { useDataStore } from '~/stores/data'
import { useNotify } from '~/composables/useNotify'
import { uid } from '~/domain/ids'
import { disableStock, restoreStockView, stockView as findStockView, undoDisableStock, type StockMode } from '~/domain/stock'

const props = defineProps<{
  page: Page
}>()

const emit = defineEmits<{
  stockSetup: []
}>()

const data = useDataStore()
const notify = useNotify()

function togglePageHasDone(on: boolean) {
  data.setPageHasDone(props.page.id, on)
}

const subitemsEnabled = computed(() => data.pageHasSubitems(props.page))
function togglePageSubitems(on: boolean) {
  data.updatePage(props.page.id, { hasSubitems: on })
}

const missingStockViews = computed(() => (props.page.stocks ?? []).flatMap(s => (['buy', 'stock'] as const)
  .filter(mode => !findStockView(props.page, s, mode))
  .map((mode) => {
    const action = mode === 'buy' ? 'Вернуть вид «Купить»' : 'Добавить вид «Запасы»'
    const field = (props.page.stocks?.length ?? 0) > 1 ? props.page.props.find(p => p.id === s.amountProp)?.name : undefined
    return { config: s, mode, label: field ? `${action} · ${field}` : action }
  })))

function restore(amountProp: Id, normProp: Id, mode: StockMode) {
  const page = data.pages[props.page.id]
  const config = page?.stocks?.find(s => s.amountProp === amountProp && s.normProp === normProp)
  const next = page && config && restoreStockView(page, config, mode, uid('v'))
  if (!page || !next) return
  data.updatePage(page.id, { views: next.views, stocks: next.stocks })
  notify(`Вид «${next.views.at(-1)!.name}» добавлен`)
}

function turnOffStocks() {
  const page = data.pages[props.page.id]
  if (!page || !page.stocks?.length) return
  const before = { views: page.views, stocks: page.stocks }
  const next = disableStock(page)
  data.updatePage(page.id, { props: next.props, views: next.views, stocks: next.stocks })
  notify('Запасы выключены · числа сохранены в свойствах', {
    label: 'Отменить',
    run: () => {
      const current = data.pages[page.id]
      const restored = current && undoDisableStock(current, before, next.views)
      if (restored) data.updatePage(page.id, restored)
      else notify('Не удалось вернуть запасы. Свойства или виды изменились.')
    }
  }, 8000)
}
</script>

<template>
  <div class="flex flex-col px-1 pb-1 text-sm">
    <div class="flex min-h-12 items-center gap-2.5 px-2.5 py-1.5">
      <UIcon
        name="i-lucide-circle-check"
        class="size-4 shrink-0 text-toned"
      />
      <span class="flex min-w-0 flex-1 flex-col">
        <span class="text-highlighted">Флажки выполнения</span>
        <span class="text-xs text-toned">Отмечать записи сделанными</span>
      </span>
      <USwitch
        :model-value="page.hasDone"
        aria-label="Флажки выполнения"
        @update:model-value="togglePageHasDone"
      />
    </div>

    <div class="flex min-h-12 items-center gap-2.5 px-2.5 py-1.5">
      <UIcon
        name="i-lucide-list-tree"
        class="size-4 shrink-0 text-toned"
      />
      <span class="flex min-w-0 flex-1 flex-col">
        <span class="text-highlighted">Подпункты</span>
        <span class="text-xs text-toned">Вложенные записи и свойство на карточке</span>
      </span>
      <USwitch
        :model-value="subitemsEnabled"
        aria-label="Подпункты"
        @update:model-value="togglePageSubitems"
      />
    </div>

    <div
      class="mx-2 my-1 border-t border-line"
      role="separator"
    />

    <button
      v-if="!page.stocks?.length"
      type="button"
      class="flex min-h-12 w-full cursor-pointer items-center gap-2.5 rounded-item px-2.5 py-1.5 text-left transition-colors hover:bg-hover active:bg-pressed"
      aria-label="Включить запасы"
      @click="emit('stockSetup')"
    >
      <UIcon
        name="i-lucide-package"
        class="size-4 shrink-0 text-toned"
      />
      <span class="flex min-w-0 flex-1 flex-col">
        <span class="text-highlighted">Включить запасы</span>
        <span class="text-xs text-toned">Раздел с остатками и нормами</span>
      </span>
      <UIcon
        name="i-lucide-chevron-right"
        class="size-4 shrink-0 text-dimmed"
      />
    </button>
    <template v-else>
      <div class="flex min-h-12 items-center gap-2.5 px-2.5 py-1.5">
        <UIcon
          name="i-lucide-package"
          class="size-4 shrink-0 text-accent-ink"
        />
        <span class="flex min-w-0 flex-1 flex-col">
          <span class="text-highlighted">Запасы включены</span>
          <span class="text-xs text-toned">Учёт остатков и норм на странице</span>
        </span>
        <button
          type="button"
          class="hit-44 relative shrink-0 cursor-pointer rounded-item px-2.5 py-1 text-13 font-medium text-warn-ink transition-colors hover:bg-hover active:bg-pressed"
          @click="turnOffStocks"
        >
          Выключить
        </button>
      </div>
      <button
        v-for="item in missingStockViews"
        :key="`${item.config.amountProp}:${item.config.normProp}:${item.mode}`"
        type="button"
        class="flex min-h-11 w-full cursor-pointer items-center gap-2.5 rounded-item px-2.5 text-left text-highlighted transition-colors hover:bg-hover active:bg-pressed lg:min-h-9.5"
        @click="restore(item.config.amountProp, item.config.normProp, item.mode)"
      >
        <UIcon
          :name="item.mode === 'stock' ? 'i-lucide-plus' : 'i-lucide-rotate-ccw'"
          class="size-4 shrink-0 text-toned"
        />
        <span class="min-w-0 flex-1 truncate">{{ item.label }}</span>
      </button>
    </template>
  </div>
</template>
