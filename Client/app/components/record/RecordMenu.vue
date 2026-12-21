<script setup lang="ts">
// «⋯» of a record page: it starts with «Переименовать», which puts the title in focus. «Связать» is here, not on the
// page (main flow, item 13): the links picker opens at this «⋯»
import { computed, defineAsyncComponent, ref, watch } from 'vue'
import { useRouter } from '#imports'
import type { Rec } from '~/domain/types'
import { useDataStore } from '~/stores/data'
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
const router = useRouter()
const actions = useRecordActions()
const recordFrom = useRecordFrom()
const templates = useTemplates()
const place = computed(() => data.placeOf(props.rec).title)

const linking = ref(false)
const distilling = ref(false)
const distillMounted = ref(false)
watch(distilling, (v) => {
  if (v) distillMounted.value = true
})
const anchor = ref<HTMLElement | null>(null)
/** The menu has closed and given focus back to its «⋯»: the picker stands there */
function link() {
  const el = document.activeElement
  anchor.value = el instanceof HTMLElement && el !== document.body ? el : null
  linking.value = true
}

const items = computed<MenuItem[][]>(() => {
  const body = bodyOf(props.rec)
  const parts = ['Название']
  if (body) parts.push('заметка в Markdown')
  if (data.subitemsOf(props.rec.id).length) parts.push('подпункты первого уровня (названия и отметки)')
  const titleOnly = parts.length === 1
  const org: MenuItem[] = [
    { label: 'Связать', icon: 'i-lucide-link', value: data.linksOf(props.rec.id).length ? String(data.linksOf(props.rec.id).length) : undefined, opens: true, onSelect: link },
    actions.favoriteItem(() => props.rec),
    ...(props.rec.parentId
      ? []
      : [{ label: 'Переместить на другую страницу', icon: 'i-lucide-folder-input', value: place.value, opens: true, onSelect: () => actions.move([props.rec.id]) }])
  ]
  const tools: MenuItem[] = [
    ...(props.rec.parentId ? [] : [{ label: 'Сделать шаблоном', icon: 'cer:stamp', onSelect: () => templates.make(props.rec) }]),
    ...(!props.rec.parentId && canDistill(body)
      ? [{ label: 'Разложить заметку на подпункты', icon: 'i-lucide-list-checks', opens: true, onSelect: () => { distilling.value = true } }]
      : []),
    {
      label: titleOnly ? 'Скопировать название' : 'Скопировать текст записи',
      hint: titleOnly ? undefined : parts.join(', '),
      icon: 'i-lucide-copy',
      onSelect: () => titleOnly ? actions.copy(props.rec) : actions.copyAsText(props.rec)
    }
  ]
  return [
    org,
    tools,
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
  ]
})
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
    v-if="distillMounted"
    v-model:open="distilling"
    :target="{ kind: 'record', recId: rec.id, pageId: rec.pageId }"
    :doc="bodyOf(rec)"
    @closed="distillMounted = false"
  />
</template>
