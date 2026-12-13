<script setup lang="ts">
// «⋯» of a record page: it starts with «Переименовать», which puts the title in focus. «Связать» is here, not on the
// page (main flow, item 13): the links picker opens at this «⋯»
import { computed, defineAsyncComponent, ref } from 'vue'
import { useRouter } from '#imports'
import type { Rec } from '~/domain/types'
import { useDataStore } from '~/stores/data'
import { useUiStore } from '~/stores/ui'
import { useRecordActions } from '~/composables/useRecordActions'
import { useRecordFrom } from '~/composables/useRightPage'
import { useTemplates } from '~/composables/useTemplates'
import { bodyOf } from '~/domain/body'
import { canDistill } from '~/domain/distill'
import ActionMenu, { type MenuItem } from '../overlay/ActionMenu.vue'
import LinkPicker from './LinkPicker.vue'

const DistillSheet = defineAsyncComponent(() => import('../body/DistillSheet.vue'))

const props = defineProps<{ rec: Rec }>()
const data = useDataStore()
const ui = useUiStore()
const router = useRouter()
const actions = useRecordActions()
const recordFrom = useRecordFrom()
const templates = useTemplates()
const place = computed(() => data.placeOf(props.rec).title)

const linking = ref(false)
const distilling = ref(false)
const anchor = ref<HTMLElement | null>(null)
/** The menu has closed and given focus back to its «⋯»: the picker stands there */
function link() {
  const el = document.activeElement
  anchor.value = el instanceof HTMLElement && el !== document.body ? el : null
  linking.value = true
}

const items = computed<MenuItem[][]>(() => [
  [
    { label: 'Переименовать', icon: 'i-lucide-pencil', onSelect: () => ui.focusTitle = props.rec.id },
    { label: 'Связать', icon: 'i-lucide-link', value: data.linksOf(props.rec.id).length ? String(data.linksOf(props.rec.id).length) : undefined, onSelect: link },
    { label: props.rec.favorite === null ? 'Добавить в избранное' : 'Убрать из избранного', icon: 'i-lucide-star', onSelect: () => actions.favorite(props.rec) },
    // v24 fixes (20): «на другую страницу»; «Сделать шаблоном» right after it (v24, И9), on a record of a page
    ...(props.rec.parentId
      ? []
      : [
          { label: 'Переместить на другую страницу', icon: 'i-lucide-arrow-right', value: place.value, onSelect: () => actions.move([props.rec.id]) },
          { label: 'Сделать шаблоном', icon: 'cer:stamp', onSelect: () => templates.make(props.rec) }
        ]),
    ...(!props.rec.parentId && canDistill(bodyOf(props.rec))
      ? [{ label: 'Разложить заметку на подпункты', icon: 'i-lucide-list-checks', onSelect: () => { distilling.value = true } }]
      : []),
    { label: 'Скопировать как текст', icon: 'i-lucide-copy', onSelect: () => actions.copyAsText(props.rec) }
  ],
  [
    {
      label: 'Удалить',
      icon: 'i-lucide-trash-2',
      danger: true,
      onSelect: () => {
        const origin = recordFrom(props.rec)
        const back = props.rec.parentId ? `/r/${props.rec.parentId}` : `/p/${origin?.id ?? props.rec.pageId}`
        actions.remove([props.rec.id])
        void router.replace(back)
      }
    }
  ]
])
</script>

<template>
  <ActionMenu
    :items="items"
    :title="rec.text"
    :caption="place"
    label="Действия с записью"
    width="w-93"
  />
  <LinkPicker
    v-model:open="linking"
    :rec="rec"
    :anchor="anchor"
  />
  <DistillSheet
    v-if="distilling"
    v-model:open="distilling"
    :target="{ kind: 'record', recId: rec.id, pageId: rec.pageId }"
    :doc="bodyOf(rec)"
  />
</template>
