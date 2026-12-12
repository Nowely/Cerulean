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
import type { Id, Rec } from '~/domain/types'
import { useDataStore } from '~/stores/data'
import { useUiStore } from '~/stores/ui'
import { useNow } from '~/composables/useNow'
import { usePeek } from '~/composables/usePeek'
import { useScreen } from '~/composables/useScreen'
import { usePropSheets } from '~/composables/usePropSheets'
import { useRecordActions } from '~/composables/useRecordActions'
import { useFreshTail } from '~/composables/useTemplates'
import { formatAdded } from '~/domain/dates'
import { nb } from '~/domain/text'
import { hasValue, isNorm, propList, TYPE_ICONS, TYPE_NAMES } from '~/domain/props'
import RecordMark from '../common/RecordMark.vue'
import TitleField from '../common/TitleField.vue'
import PageTile from '../common/PageTile.vue'
import AdaptiveOverlay from '../overlay/AdaptiveOverlay.vue'
import RecordRow from './RecordRow.vue'
import PropValue from './PropValue.vue'
import RecordLinks from './RecordLinks.vue'
import LinkPicker from './LinkPicker.vue'
import BodyField from '../body/BodyField.vue'
import AddRow from '../common/AddRow.vue'
import { bodyOf } from '~/domain/body'

const props = withDefaults(defineProps<{
  rec: Rec
  container?: 'full' | 'preview' | 'glance'
  /** The phone's sheet and the desktop panel: the body can be changed there too */
  edit?: boolean
  /** The screen shows «Связано» in a column of its own on wide screens */
  aside?: boolean
}>(), { container: 'full', edit: false, aside: false })
const data = useDataStore()
const now = useNow()
const router = useRouter()
const peek = usePeek()
const actions = useRecordActions()
const { isDesktop } = useScreen()

const full = computed(() => props.container === 'full')
const glance = computed(() => props.container === 'glance')
const editable = computed(() => full.value || props.edit)
const page = computed(() => data.pages[props.rec.pageId])
const parent = computed(() => props.rec.parentId ? data.records[props.rec.parentId] : undefined)
const subs = computed(() => data.subitemsOf(props.rec.id))
const subsOpen = ref(true)
watch(() => props.rec.id, () => subsOpen.value = true)
const done = computed(() => subs.value.filter(s => s.done).length)
const links = computed(() => data.linksOf(props.rec.id))
const linksTitle = useId()

const ui = useUiStore()
const titleField = useTemplateRef<InstanceType<typeof TitleField>>('titleField')
// «Переименовать» in «⋯»
watch([() => ui.focusTitle, titleField], async ([id, field]) => {
  if (!full.value || id !== props.rec.id || !field) return
  ui.focusTitle = null
  await nextTick()
  field.focus()
}, { immediate: true })
const bodyBox = useTemplateRef<HTMLElement>('bodyBox')
const tail = useFreshTail(() => full.value ? props.rec.id : undefined, bodyBox)

// A just-picked empty value stays until its editor closes.
const added = ref<Id[]>([])
watch(() => props.rec.id, () => {
  added.value = []
})
const listed = computed(() => page.value ? propList(page.value) : [])
const rows = computed(() => listed.value.filter((p) => {
  if (p.key === 'note') return false
  if (p.key === 'due') return !!props.rec.due || added.value.includes('due')
  return hasValue(props.rec.values[p.key]) || added.value.includes(p.key)
}))
/** «+ Свойство» lists what the record does not show yet; Заметка has its own row, «Норма» goes with its number */
const addable = computed(() => listed.value.filter(p => p.key !== 'note' && !rows.value.includes(p) && !(p.prop && isNorm(page.value!, p.prop))))
/** System «Добавлено» row appears inside the property table only when the user explicitly enables it in view properties */
const showAdded = computed(() => !!page.value?.views.some(v => v.shown.includes('added')))

const values: Record<string, InstanceType<typeof PropValue> | null> = {}
const keepValue = (key: string, el: unknown) => {
  values[key] = el as InstanceType<typeof PropValue> | null
}
const picking = ref(false)
const propSheets = usePropSheets()
let afterPick: (() => void) | null = null

/** A pick adds just that row with its control open: a field, the options, the «Срок» sheet */
async function reveal(key: Id) {
  if (!added.value.includes(key)) added.value = [...added.value, key]
  await nextTick()
  values[key]?.open()
}
function pick(key: Id) {
  afterPick = () => void reveal(key)
  picking.value = false
}
/** «Новое свойство…»: the editor; what it makes is added to this record with its value open */
function newProp() {
  const pageId = props.rec.pageId
  afterPick = () => propSheets.create(pageId, { from: 'record', onBack: p => p && void reveal(p.id) })
  picking.value = false
}
/** Nothing of the page's to add: the tap opens «Новое свойство» at once, with no sheet that says so (acceptance 1) */
function openPicker(open: boolean) {
  if (open && !addable.value.length) {
    propSheets.create(props.rec.pageId, { from: 'record', onBack: p => p && void reveal(p.id) })
    return
  }
  picking.value = open
}
function picked() {
  const run = afterPick
  afterPick = null
  run?.()
}
function valueClosed(key: Id) {
  added.value = added.value.filter(id => id !== key)
}

/** «+ Подпункт»: the subitem goes to the end of the list and expands the group if it was folded */
function addSub(text: string) {
  subsOpen.value = true
  data.addRecord({ pageId: props.rec.pageId, parentId: props.rec.id, text })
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
          size="lg"
          area="tight"
          :class="rec.glyph ? (full ? '-mt-0.5 lg:mt-1' : '-mt-0.5 lg:mt-0') : (full ? '-mt-1.75 -ml-2 lg:mt-0 lg:-ml-1.5' : '-mt-1.75 -ml-2 lg:-mt-1.25 lg:-ml-1.5')"
          @toggle="data.toggleDone(rec.id)"
        />
        <TitleField
          v-if="full"
          ref="titleField"
          :value="rec.text"
          label="Текст записи"
          required
          :struck="rec.done"
          @save="t => data.updateRecord(rec.id, { text: t })"
        />
        <h1
          v-else
          class="min-w-0 flex-1 text-title text-highlighted"
          :class="[{ 'text-dimmed line-through': rec.done }, !full ? 'lg:text-xl' : '']"
        >
          {{ nb(rec.text) }}
        </h1>
        <span
          v-if="full && $slots.menu"
          class="hidden shrink-0 lg:block"
        >
          <slot name="menu" />
        </span>
      </div>
      <!-- PreviewPane already shows parent breadcrumb in its own header; glance keeps it here -->
      <button
        v-if="glance"
        type="button"
        class="mt-1 flex cursor-pointer items-center gap-1.5 text-meta text-toned hover:text-highlighted"
        @click="openPlace"
      >
        <PageTile
          v-if="!parent"
          :glyph="page?.glyph"
          :color="page?.color"
          :size="16"
        />
        <span class="text-default">{{ parent?.text ?? page?.title }}</span>
      </button>
      <slot
        v-if="isDesktop"
        name="status"
      />
    </div>

    <!-- Structured Notion 2-column properties table flush on the document left axis -->
    <div
      class="mt-3 px-4 text-15 lg:mt-3.5 lg:px-0"
      :class="!full ? 'lg:px-4' : ''"
      data-record-values
    >
      <div
        v-if="rows.length || rec.tags.includes('clarify')"
        class="flex flex-col gap-0.5"
      >
        <div
          v-for="p in rows"
          :key="p.key"
          class="flex min-h-9 items-center gap-3"
        >
          <span class="flex w-28 shrink-0 items-center gap-2 text-13 text-toned sm:w-34">
            <UIcon
              :name="p.prop?.normProp ? 'i-lucide-package' : TYPE_ICONS[p.type]"
              class="size-3.75 shrink-0 text-dimmed"
            />
            <span class="truncate">{{ p.name }}</span>
          </span>
          <div class="flex min-w-0 flex-1 items-center">
            <PropValue
              :ref="el => keepValue(p.key, el)"
              :rec="rec"
              :prop="p.prop"
              :due="p.key === 'due'"
              :readonly="glance"
              table
              @closed="valueClosed(p.key)"
            />
          </div>
        </div>

        <div
          v-if="rec.tags.includes('clarify')"
          class="flex min-h-9 items-center gap-3"
        >
          <span class="flex w-28 shrink-0 items-center gap-2 text-13 text-toned sm:w-34">
            <UIcon
              name="i-lucide-folder-input"
              class="size-3.75 shrink-0 text-dimmed"
            />
            <span class="truncate">Страница</span>
          </span>
          <div class="flex min-w-0 flex-1 items-center">
            <button
              v-if="!glance"
              type="button"
              class="inline-flex h-6.5 cursor-pointer items-center gap-1 rounded-opt bg-accent-soft px-2 text-13 font-medium text-accent-ink transition-colors hover:bg-accent/15 active:bg-pressed"
              aria-label="Уточнить страницу записи"
              @click="actions.move([rec.id])"
            >
              <span>уточнить</span>
            </button>
            <span
              v-else
              class="inline-flex h-6.5 items-center rounded-opt bg-card px-2 text-13 text-toned"
            >уточнить</span>
          </div>
        </div>
        <div
          v-if="showAdded"
          class="flex min-h-8.5 items-center gap-3 py-0.5"
          data-record-added
        >
          <span class="flex w-28 shrink-0 items-center gap-2 text-13 text-toned sm:w-34">
            <UIcon
              name="i-lucide-clock-3"
              class="size-3.75 shrink-0 text-dimmed"
            />
            <span class="truncate">Добавлено</span>
          </span>
          <span class="min-w-0 flex-1 truncate text-15 text-toned">{{ formatAdded(rec.addedAt, now) }}</span>
        </div>
      </div>

      <div
        v-if="!glance && (addable.length || page?.kind === 'page')"
        :class="rows.length || rec.tags.includes('clarify') || showAdded ? 'mt-0.5' : ''"
      >
        <!-- Only values absent from the card, and «Новое свойство…» -->
        <AdaptiveOverlay
          :open="picking"
          title="Добавить свойство"
          :subtitle="rec.text"
          width="w-72"
          align="start"
          @update:open="openPicker"
          @closed="picked"
        >
          <template #trigger>
            <button
              type="button"
              class="hit-44 relative z-10 -mx-2 inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-item px-2 text-13 text-toned transition-colors hover:bg-hover hover:text-highlighted active:bg-pressed"
              aria-label="Добавить свойство"
              :aria-expanded="picking"
            >
              <UIcon
                name="i-lucide-plus"
                class="size-3.75 shrink-0"
              />
              <span>Добавить свойство</span>
            </button>
          </template>
          <div class="flex flex-col pb-1">
            <button
              v-for="p in addable"
              :key="p.key"
              type="button"
              class="flex min-h-11.5 w-full cursor-pointer items-center gap-3 rounded-chip px-3 text-left text-base hover:bg-hover active:bg-pressed lg:min-h-10 lg:text-15"
              @click="pick(p.key)"
            >
              <UIcon
                :name="p.prop?.normProp ? 'i-lucide-package' : TYPE_ICONS[p.type]"
                class="size-4.5 shrink-0 text-toned"
              />
              <span class="min-w-0 flex-1 truncate text-highlighted">{{ p.name }}</span>
              <span class="shrink-0 text-xs text-dimmed">{{ TYPE_NAMES[p.type] }}</span>
            </button>
            <template v-if="page?.kind === 'page'">
              <div
                v-if="addable.length"
                class="mx-3 my-1.5 border-t border-default"
              />
              <button
                type="button"
                class="flex min-h-11.5 w-full cursor-pointer items-center gap-3 rounded-chip px-3 text-left text-base text-highlighted hover:bg-hover active:bg-pressed lg:min-h-10 lg:text-15"
                aria-haspopup="dialog"
                @click="newProp"
              >
                <UIcon
                  name="i-lucide-plus"
                  class="size-4.5 shrink-0 text-toned"
                />Новое свойство…
              </button>
            </template>
          </div>
        </AdaptiveOverlay>
      </div>
    </div>

    <!-- Document canvas: separated cleanly from properties by a subtle hairline -->
    <div
      ref="bodyBox"
      class="relative isolate mt-2.5 border-t border-line pt-3 pb-1 lg:mt-3.5 lg:pt-3.5"
      :class="[!full ? 'px-4 lg:mx-4 lg:px-0' : 'mx-4 lg:mx-0', { 'body-target min-h-12': editable }]"
    >
      <!-- The paragraph just sent «В заметку» (v24, И3) -->
      <span
        v-if="tail"
        :key="tail.key"
        class="fresh-tint pointer-events-none absolute -inset-x-1.5 -z-1 rounded-item"
        :style="tail.style"
        aria-hidden="true"
      />
      <BodyField
        :key="rec.id"
        :owner="{ kind: 'record', id: rec.id }"
        :doc="bodyOf(rec)"
        placeholder="Нажмите, чтобы написать заметку…"
        label="Заметка"
        :context="rec.text"
        :editable="editable"
      />
    </div>

    <!-- Связано: both ways; in preview mode «Связать» lives right in this section -->
    <section
      v-if="links.length || (!full && !glance)"
      class="mt-2"
      :class="aside ? 'xl:hidden' : ''"
      :aria-labelledby="links.length ? linksTitle : undefined"
      :aria-label="links.length ? undefined : 'Связано'"
    >
      <div
        v-if="links.length"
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
          v-if="!full && !glance"
          :rec="rec"
        >
          <button
            type="button"
            class="hit-44 relative inline-flex h-7 cursor-pointer items-center gap-1 rounded-item px-1.5 text-13 text-toned transition-colors hover:bg-hover hover:text-highlighted active:bg-pressed"
          >
            <UIcon
              name="i-lucide-link"
              class="size-3.5"
            />Связать
          </button>
        </LinkPicker>
      </div>
      <RecordLinks
        v-if="links.length"
        :rec="rec"
        class="px-2 lg:px-0"
        :class="!full ? 'lg:px-2' : '-ml-1 lg:-ml-2.5'"
      />
      <div
        v-else-if="!full && !glance"
        class="px-4 pt-2"
      >
        <LinkPicker :rec="rec">
          <button
            type="button"
            class="-mx-1.5 inline-flex h-9 cursor-pointer items-center gap-1.5 rounded-item px-1.5 text-sm text-toned transition-colors hover:bg-hover hover:text-highlighted active:bg-pressed"
          >
            <UIcon
              name="i-lucide-link"
              class="size-4"
            />Связать
          </button>
        </LinkPicker>
      </div>
    </section>

    <!-- Подпункты: checklist block aligned cleanly on the document axis -->
    <section
      v-if="subs.length || full"
      class="mt-2"
      :aria-labelledby="subs.length ? 'subs-title' : undefined"
      :aria-label="subs.length ? undefined : 'Подпункты'"
    >
      <h2
        v-if="subs.length"
        id="subs-title"
        class="px-4 pt-3 pb-0.5 text-cap leading-6 text-toned lg:px-0 lg:pb-1 lg:leading-5"
        :class="!full ? 'lg:px-4' : ''"
      >
        <button
          type="button"
          class="flex cursor-pointer items-center gap-1.5 hover:text-highlighted"
          :aria-expanded="subsOpen"
          @click="subsOpen = !subsOpen"
        >
          <UIcon
            name="i-lucide-chevron-down"
            class="size-3.5 text-dimmed transition-transform duration-150"
            :class="{ '-rotate-90': !subsOpen }"
          />
          <span>Подпункты</span>
          <span class="font-normal text-dimmed tabular-nums">{{ done }}/{{ subs.length }}</span>
        </button>
      </h2>
      <ul v-if="subs.length && page && subsOpen">
        <li
          v-for="s in subs"
          :key="s.id"
        >
          <RecordRow
            :rec="s"
            :page="page"
            :view="undefined"
            :readonly="!full"
            wrap
            reveal
            @open="openSub(s)"
          />
        </li>
      </ul>
      <AddRow
        v-if="full"
        label="Подпункт"
        :class="subs.length ? 'pt-0.5' : 'pt-1'"
        @add="addSub"
      />
    </section>
  </div>
</template>
