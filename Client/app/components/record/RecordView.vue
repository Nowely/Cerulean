<script setup lang="ts">
// Every record is a page: its properties, its body edited in place (v23), «Связано», Подпункты, and no bottom field
// (main flow, items 13–15): the text is written in place and subitems are added with «+ Подпункт». On the full page
// «Связать» is in the record's «⋯».
// Same component full (from navigation) and as a preview (from a link). A preview reads and ticks, and keeps
// the record's properties, «+ Свойство» and «Связать» (spec, Preview); the phone's sheet and the desktop panel (edit)
// also take the body. The title stays for «Открыть». A glance (the preview in Поиск) only reads: values as plain
// words, no «+ Свойство · Связать».
import { computed, nextTick, ref, useId, useTemplateRef, watch } from 'vue'
import { useRouter } from '#imports'
import type { Rec } from '~/domain/types'
import { useDataStore } from '~/stores/data'
import { useShareStore } from '~/stores/share'
import { useUiStore } from '~/stores/ui'
import { usePeek } from '~/composables/usePeek'
import { useScreen } from '~/composables/useScreen'
import { useToggleDone } from '~/composables/useToggleDone'
import { nb } from '~/domain/text'
import { bodyOf } from '~/domain/body'
import RecordMark from '../common/RecordMark.vue'
import TitleField from '../common/TitleField.vue'
import PageTile from '../common/PageTile.vue'
import RecordProperties from './RecordProperties.vue'
import RecordLinks from './RecordLinks.vue'
import LinkPicker from './LinkPicker.vue'
import BodyField from '../body/BodyField.vue'

const props = withDefaults(defineProps<{
  rec: Rec
  container?: 'full' | 'glance'
  readonly?: boolean
}>(), { container: 'full', readonly: false })
const data = useDataStore()
const share = useShareStore()
const ui = useUiStore()
const router = useRouter()
const peek = usePeek()
const toggleRec = useToggleDone()
const { isDesktop } = useScreen()

const full = computed(() => props.container === 'full')
const glance = computed(() => props.container === 'glance')
const isReadonly = computed(() => Boolean(props.readonly) || share.isReadonly(props.rec.pageId))
const editable = computed(() => full.value && !isReadonly.value)
const page = computed(() => data.pages[props.rec.pageId])
const parent = computed(() => props.rec.parentId ? data.records[props.rec.parentId] : undefined)
const links = computed(() => data.linksOf(props.rec.id))
const linksTitle = useId()

const titleField = useTemplateRef<InstanceType<typeof TitleField>>('titleField')
// «Переименовать» in «⋯»
watch([() => ui.focusTitle, titleField], async ([id, field]) => {
  if (!editable.value || id !== props.rec.id || !field) return
  ui.focusTitle = null
  await nextTick()
  field.focus()
}, { immediate: true })

const linkingOpen = ref(false)
const linkingMounted = ref(false)
watch(linkingOpen, (v) => {
  if (v) linkingMounted.value = true
})
watch(() => props.rec.id, () => {
  linkingOpen.value = false
  linkingMounted.value = false
})

const bodyField = useTemplateRef<InstanceType<typeof BodyField>>('bodyField')
function onCanvasClick(e: MouseEvent) {
  if (!editable.value) return
  if (window.getSelection()?.toString()) return
  if ((e.target as Element | null)?.closest('.ProseMirror, button, a, input, [contenteditable]')) return
  bodyField.value?.focus('end')
}

function openSub(r: Rec) {
  if (full.value) void router.push(`/r/${r.id}`)
  else peek.peek({ kind: 'record', id: r.id })
}
function openPlace() {
  if (parent.value) return full.value ? router.push(`/r/${parent.value.id}`) : peek.peek({ kind: 'record', id: parent.value.id })
  if (page.value) return full.value ? router.push(`/p/${page.value.id}`) : peek.peek({ kind: 'page', id: page.value.id })
}
</script>

<template>
  <div
    class="pb-4"
    :style="!full ? '--row-bg: var(--ui-bg)' : undefined"
  >
    <div
      class="px-4 pt-1 lg:px-0"
      :class="!full ? 'lg:px-4' : 'lg:pt-0.5'"
      data-title-block
    >
      <!-- «Запись изменили в другой вкладке»: above the title on a phone, under it on desktop (MobileTwoTabs, PageTwoTabs) -->
      <slot
        v-if="!isDesktop"
        name="status"
      />
      <div
        class="flex items-start lg:gap-2.5"
        :class="rec.glyph ? 'gap-2.5' : 'gap-2'"
      >
        <RecordMark
          :rec="rec"
          :page="page"
          :readonly="isReadonly"
          size="lg"
          area="tight"
          :class="rec.glyph ? (full ? '-mt-0.5 lg:mt-1' : '-mt-0.5 lg:mt-0') : (full ? '-mt-1.75 -ml-2 lg:mt-0 lg:-ml-1.5' : '-mt-1.75 -ml-2 lg:-mt-1.25 lg:-ml-1.5')"
          @toggle="toggleRec(rec)"
        />
        <TitleField
          v-if="editable"
          ref="titleField"
          :value="rec.text"
          label="Текст записи"
          required
          :struck="rec.done"
          @save="t => data.updateRecord(rec.id, { text: t })"
        />
        <h1
          v-else
          class="min-w-0 flex-1 break-words text-title text-highlighted"
          :class="[{ 'text-dimmed line-through': rec.done }, !full ? 'lg:text-xl' : '']"
        >
          {{ nb(rec.text) }}
        </h1>
      </div>
      <!-- Glance (search preview) renders parent breadcrumb directly under the title -->
      <button
        v-if="glance"
        type="button"
        class="mt-1 flex cursor-pointer items-center gap-1.5 text-meta text-toned hover:text-highlighted"
        @click="openPlace"
      >
        <PageTile
          v-if="!parent"
          :glyph="page?.glyph"
          :size="16"
        />
        <span class="text-default">{{ parent?.text ?? page?.title }}</span>
      </button>
      <slot
        v-if="isDesktop"
        name="status"
      />
    </div>

    <RecordProperties
      :rec="rec"
      :page="page"
      :parent="parent"
      :full="full"
      :glance="glance"
      :readonly="isReadonly"
      @open-place="openPlace"
      @open-sub="openSub"
    />

    <!-- Document canvas: separated cleanly from properties by a subtle hairline -->
    <div
      class="relative isolate mt-2 border-t border-line pt-2.5 pb-1 lg:mt-3.5 lg:pt-3.5"
      :class="[!full ? 'px-4 lg:mx-4 lg:px-0' : 'mx-4 lg:mx-0', { 'body-target min-h-24 pb-8': editable }]"
      :data-body-keep="editable ? '' : undefined"
      @click="onCanvasClick"
    >
      <BodyField
        :key="rec.id"
        ref="bodyField"
        :owner="{ kind: 'record', id: rec.id }"
        :doc="bodyOf(rec)"
        placeholder="Нажмите, чтобы написать заметку…"
        label="Заметка"
        :context="rec.text"
        :editable="editable"
      />
    </div>

    <!-- Связано: bidirectional links with quiet inline + Связать right on full record header -->
    <section
      v-if="links.length || linkingOpen || linkingMounted"
      class="mt-2"
      :aria-labelledby="linksTitle"
    >
      <div
        class="flex items-center justify-between px-4 pt-3 lg:px-0 lg:pb-1"
        :class="!full ? 'lg:px-4' : ''"
      >
        <h2
          :id="linksTitle"
          class="text-cap leading-6 text-toned lg:leading-5"
        >
          Связано
        </h2>
        <LinkPicker
          v-if="editable"
          v-model:open="linkingOpen"
          :rec="rec"
          @closed="linkingMounted = false"
        >
          <button
            type="button"
            class="hit-44 relative inline-flex h-7 cursor-pointer items-center gap-1 rounded-item px-1.5 text-13 text-toned transition-colors hover:bg-hover hover:text-highlighted active:bg-pressed"
            data-inline-link
          >
            <UIcon
              name="i-lucide-plus"
              class="size-3.5"
            />Связать
          </button>
        </LinkPicker>
      </div>
      <RecordLinks
        :rec="rec"
        class="px-2 lg:px-0"
        :class="!full ? 'lg:px-2' : '-ml-1 lg:-ml-2.5'"
      />
    </section>
  </div>
</template>
