<script setup lang="ts">
// Compact sheet/dialog for «Сохранить как шаблон» on any user page.
// Saves the page structure (and optionally open root records) into the unified Templates Gallery.
import { computed, nextTick, ref, useTemplateRef, watch } from 'vue'
import type { Page } from '~/domain/types'
import { count, RECORD_FORMS } from '~/domain/text'
import { useDataStore } from '~/stores/data'
import { useNotify } from '~/composables/useNotify'
import { useScreen } from '~/composables/useScreen'
import { useTemplateGallery } from '~/composables/useTemplateGallery'
import AdaptiveOverlay from '../overlay/AdaptiveOverlay.vue'
import CheckBox from '../common/CheckBox.vue'

const props = defineProps<{ page: Page }>()
const open = defineModel<boolean>('open', { default: false })
const data = useDataStore()
const notify = useNotify()
const { isDesktop } = useScreen()
const gallery = useTemplateGallery()

const title = ref('')
const hint = ref('')
const includeRecords = ref(false)
const titleInput = useTemplateRef<{ inputRef?: HTMLInputElement }>('titleInput')

const openCount = computed(() => data.recordsOf(props.page.id).filter(r => !r.done).length)

watch(open, async (v) => {
  if (!v) return
  title.value = props.page.title.trim() || 'Новый шаблон'
  hint.value = ''
  includeRecords.value = false
  if (isDesktop.value) {
    await nextTick()
    titleInput.value?.inputRef?.focus()
  }
}, { immediate: true })

function save() {
  const name = title.value.trim()
  if (!name) return
  const tpl = data.savePageAsTemplate(props.page.id, {
    title: name,
    hint: hint.value.trim() || undefined,
    includeRecords: openCount.value > 0 && includeRecords.value
  })
  open.value = false
  if (tpl) {
    notify(`Шаблон «${tpl.title}» сохранён`, {
      label: 'Открыть',
      run: () => gallery.open({ initialKey: `user:${tpl.id}` })
    })
  }
}
</script>

<template>
  <AdaptiveOverlay
    v-model:open="open"
    title="Сохранить как шаблон"
    :subtitle="page.title || 'Без названия'"
    dialog
  >
    <form
      class="flex flex-col gap-3 px-2 pt-1 pb-2"
      data-save-template-form
      @submit.prevent="save"
    >
      <div class="flex flex-col gap-1">
        <label
          for="save-tpl-title"
          class="text-cap text-toned"
        >Название шаблона</label>
        <UInput
          id="save-tpl-title"
          ref="titleInput"
          v-model="title"
          placeholder="Например: Еженедельный обзор"
          data-save-template-title
        />
      </div>

      <div class="flex flex-col gap-1">
        <label
          for="save-tpl-hint"
          class="text-cap text-toned"
        >Короткое описание (необязательно)</label>
        <UInput
          id="save-tpl-hint"
          v-model="hint"
          placeholder="Для чего подходит этот шаблон"
          data-save-template-hint
        />
      </div>

      <button
        v-if="openCount > 0"
        type="button"
        role="checkbox"
        :aria-checked="includeRecords"
        class="flex min-h-11 w-full cursor-pointer items-center gap-2.5 rounded-item bg-btn px-3 py-2 text-left transition-colors hover:bg-btn-pressed active:bg-pressed"
        data-save-template-include-records
        @click="includeRecords = !includeRecords"
      >
        <CheckBox
          :checked="includeRecords"
          static
        />
        <span class="min-w-0 flex-1">
          <span class="block text-sm text-highlighted">
            Включить записи ({{ openCount }})
          </span>
          <span class="block text-caption text-toned">
            Скопировать {{ count(openCount, RECORD_FORMS) }} с подпунктами в стартовый набор
          </span>
        </span>
      </button>

      <p class="text-caption leading-snug text-toned">
        Шаблон появится в разделе «Мои шаблоны» галереи и будет синхронизироваться вместе со страницами.
      </p>

      <div class="flex justify-end gap-2 pt-1">
        <UButton
          variant="ghost"
          size="lg"
          class="lg:h-9 lg:text-sm"
          @click="open = false"
        >
          Отмена
        </UButton>
        <UButton
          type="submit"
          color="primary"
          variant="solid"
          size="lg"
          class="lg:h-9 lg:text-sm"
          :disabled="!title.trim()"
          data-save-template-submit
        >
          Сохранить
        </UButton>
      </div>
    </form>
  </AdaptiveOverlay>
</template>
