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
import type { Id, PropDef, PropDisplay, Rec } from '~/domain/types'
import { useDataStore } from '~/stores/data'
import { useUiStore } from '~/stores/ui'
import { useNotify } from '~/composables/useNotify'
import { usePeek } from '~/composables/usePeek'
import { useScreen } from '~/composables/useScreen'
import { usePropSheets } from '~/composables/usePropSheets'
import { useRecordActions } from '~/composables/useRecordActions'
import { useToggleDone } from '~/composables/useToggleDone'
import { useFreshTail } from '~/composables/useTemplates'
import { nb, plural, RECORD_FORMS } from '~/domain/text'
import { hasValue, isNorm, isStockProperty, isSystemPropType, pageHasSubitems, propDisplayOf, propList, subitemsDisplayOf, TYPE_ICONS, type ListedProp } from '~/domain/props'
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
const notify = useNotify()
const router = useRouter()
const peek = usePeek()
const actions = useRecordActions()
const toggleRec = useToggleDone()
const { isDesktop } = useScreen()

const full = computed(() => props.container === 'full')
const glance = computed(() => props.container === 'glance')
const editable = computed(() => full.value || props.edit)
const page = computed(() => data.pages[props.rec.pageId])
const parent = computed(() => props.rec.parentId ? data.records[props.rec.parentId] : undefined)
const subs = computed(() => data.subitemsOf(props.rec.id))
const subsOpen = ref(true)
const addingSub = ref(false)
const subAdder = useTemplateRef<InstanceType<typeof AddRow>>('subAdder')
watch(() => props.rec.id, () => {
  subsOpen.value = true
  addingSub.value = false
})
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

const PROP_FORMS: [string, string, string] = ['свойство', 'свойства', 'свойств']
const DISPLAY_OPTIONS: { mode: PropDisplay, label: string }[] = [
  { mode: 'always', label: 'Всегда' },
  { mode: 'nonEmpty', label: 'Если заполнено' },
  { mode: 'never', label: 'Скрывать' }
]
const SUBITEMS_KEY = '__subitems__'

// A just-created empty property stays visible until its editor closes.
const added = ref<Id[]>([])
const showHidden = ref(false)
const labelMenuKey = ref<Id | null>(null)
watch(() => props.rec.id, () => {
  added.value = []
  showHidden.value = false
  labelMenuKey.value = null
})
const listed = computed(() => page.value ? propList(page.value) : [])
const cardProps = computed(() => listed.value.filter(p => p.key !== 'note' && !(p.prop && isNorm(page.value!, p.prop))))
function isRowVisible(p: ListedProp): boolean {
  if (added.value.includes(p.key)) return true
  if (p.key === 'due') return !!props.rec.due
  if (!p.prop) return false
  const mode = propDisplayOf(p.prop)
  if (mode === 'always') return true
  if (mode === 'never') return false
  return hasValue(props.rec.values[p.key])
}
const visibleRows = computed(() => cardProps.value.filter(isRowVisible))
const hiddenRows = computed(() => cardProps.value.filter(p => !isRowVisible(p)))
const renderedRows = computed(() => (!glance.value && showHidden.value) ? [...visibleRows.value, ...hiddenRows.value] : visibleRows.value)

// Opt-in Notion-style Sub-items property (Вариант В)
const subitemsEnabled = computed(() => pageHasSubitems(page.value, data.liveRecords))
const hasSubitemsProp = computed(() => subitemsEnabled.value || subs.value.length > 0)
const subitemsDisplay = computed(() => subitemsDisplayOf(page.value))
const subitemsRowVisible = computed(() => {
  if (!hasSubitemsProp.value) return false
  if (addingSub.value) return true
  if (subs.value.length > 0 && subitemsDisplay.value !== 'never') return true
  return subitemsDisplay.value === 'always'
})
const subitemsHidden = computed(() => hasSubitemsProp.value && !subitemsRowVisible.value)
const hiddenCount = computed(() => hiddenRows.value.length + (subitemsHidden.value ? 1 : 0))
const showSubitemsRow = computed(() => hasSubitemsProp.value && (subitemsRowVisible.value || (!glance.value && showHidden.value)))

const values: Record<string, InstanceType<typeof PropValue> | null> = {}
const keepValue = (key: string, el: unknown) => {
  values[key] = el as InstanceType<typeof PropValue> | null
}
const propSheets = usePropSheets()

/** Reveal a newly created property right on this record; open its control unless it's read-only or 1-tap checkbox. */
async function reveal(prop: PropDef) {
  if (!added.value.includes(prop.id)) added.value = [...added.value, prop.id]
  await nextTick()
  if (!isSystemPropType(prop.type) && prop.type !== 'checkbox') values[prop.id]?.open()
}

/** «+ Добавить свойство»: opens the 1-tap property type catalog directly. */
function newProp() {
  if (!page.value || page.value.kind !== 'page') return
  propSheets.create(page.value.id, { from: 'record', onBack: p => p && void reveal(p) })
}

function editProperty(prop: PropDef) {
  if (!page.value) return
  labelMenuKey.value = null
  propSheets.edit(page.value.id, prop.id, { from: 'record' })
}

function setDisplay(prop: PropDef, mode: PropDisplay) {
  if (!page.value) return
  labelMenuKey.value = null
  data.updateProp(page.value.id, prop.id, { display: mode })
}

function setSubitemsDisplay(mode: PropDisplay) {
  if (!page.value) return
  labelMenuKey.value = null
  data.updatePage(page.value.id, { subitemsDisplay: mode })
}

function disableSubitems() {
  if (!page.value || subs.value.length) return
  labelMenuKey.value = null
  data.updatePage(page.value.id, { hasSubitems: false })
}

function deleteProperty(prop: PropDef) {
  if (!page.value) return
  labelMenuKey.value = null
  const done = data.removeProp(page.value.id, prop.id)
  if (!done) return
  const what = done.count ? ` (было в ${done.count} ${plural(done.count, RECORD_FORMS)})` : ''
  notify(`Свойство «${prop.name}» удалено${what}`, { label: 'Отменить', run: done.undo }, 8000)
}

function valueClosed(key: Id) {
  added.value = added.value.filter(id => id !== key)
}

async function startAddSub() {
  if (!full.value) return
  subsOpen.value = true
  addingSub.value = true
  await nextTick()
  subAdder.value?.start()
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
          @toggle="toggleRec(rec)"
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
      class="mt-2.5 px-4 text-record lg:mt-3.5 lg:px-0 lg:text-15"
      :class="!full ? 'lg:px-4' : ''"
      data-record-values
    >
      <div
        v-if="parent || renderedRows.length || showSubitemsRow || rec.tags.includes('clarify')"
        class="flex flex-col gap-0"
      >
        <!-- Parent record property row (only on subitems) -->
        <div
          v-if="parent"
          class="flex min-h-8.5 items-center gap-2.5 lg:min-h-9 lg:gap-3"
          data-parent-prop
        >
          <span class="flex w-26.5 shrink-0 items-center gap-1.5 text-meta text-toned sm:w-32.5 lg:gap-2 lg:text-13">
            <UIcon
              name="i-lucide-corner-left-up"
              class="size-3.5 shrink-0 text-dimmed"
            />
            <span class="truncate">Родитель</span>
          </span>
          <div class="flex min-w-0 flex-1 items-center">
            <button
              type="button"
              class="-ml-1.5 inline-flex max-w-full cursor-pointer items-center gap-1.5 rounded-item px-1.5 py-0.5 text-left text-record text-highlighted transition-colors hover:bg-hover active:bg-pressed lg:text-sm"
              @click="openPlace"
            >
              <span class="truncate">{{ parent.text }}</span>
            </button>
          </div>
        </div>

        <div
          v-for="p in renderedRows"
          :key="p.key"
          class="flex min-h-8.5 items-center gap-2.5 lg:min-h-9 lg:gap-3"
        >
          <!-- Clickable property label for custom/system properties: edit, card visibility, delete -->
          <AdaptiveOverlay
            v-if="!glance && p.prop && page"
            :open="labelMenuKey === p.key"
            :title="p.name"
            width="w-60"
            align="start"
            @update:open="v => labelMenuKey = v ? p.key : null"
          >
            <template #trigger>
              <button
                type="button"
                class="-ml-1.5 flex w-28 shrink-0 cursor-pointer items-center gap-1.5 rounded-item px-1.5 py-1 text-left text-meta text-toned transition-colors hover:bg-hover hover:text-highlighted active:bg-pressed sm:w-34 lg:gap-2 lg:text-13"
                :aria-label="`Свойство «${p.name}»`"
                :aria-expanded="labelMenuKey === p.key"
                data-prop-label
              >
                <UIcon
                  :name="p.prop.normProp ? 'i-lucide-package' : TYPE_ICONS[p.type]"
                  class="size-3.5 shrink-0 text-dimmed"
                />
                <span class="truncate">{{ p.name }}</span>
              </button>
            </template>
            <div class="flex flex-col pb-1">
              <button
                type="button"
                class="flex min-h-9.5 w-full cursor-pointer items-center gap-2.5 rounded-chip px-3 text-left text-sm text-highlighted transition-colors hover:bg-hover active:bg-pressed"
                @click="editProperty(p.prop)"
              >
                <UIcon
                  name="i-lucide-sliders-horizontal"
                  class="size-4 shrink-0 text-toned"
                />
                <span>Изменить свойство</span>
              </button>
              <div class="mx-3 my-1 border-t border-default" />
              <div class="px-3 pt-1 pb-1 text-xs font-medium text-dimmed">
                На карточке записи
              </div>
              <button
                v-for="opt in DISPLAY_OPTIONS"
                :key="opt.mode"
                type="button"
                class="flex min-h-9 w-full cursor-pointer items-center gap-2.5 rounded-chip px-3 text-left text-sm text-highlighted transition-colors hover:bg-hover active:bg-pressed"
                :aria-pressed="propDisplayOf(p.prop) === opt.mode"
                @click="setDisplay(p.prop, opt.mode)"
              >
                <span class="min-w-0 flex-1 truncate">{{ opt.label }}</span>
                <UIcon
                  v-if="propDisplayOf(p.prop) === opt.mode"
                  name="i-lucide-check"
                  class="size-4 shrink-0 text-accent"
                />
              </button>
              <template v-if="!isStockProperty(page, p.prop.id)">
                <div class="mx-3 my-1 border-t border-default" />
                <button
                  type="button"
                  class="flex min-h-9.5 w-full cursor-pointer items-center gap-2.5 rounded-chip px-3 text-left text-sm text-warn-ink transition-colors hover:bg-hover active:bg-pressed"
                  @click="deleteProperty(p.prop)"
                >
                  <UIcon
                    name="i-lucide-trash-2"
                    class="size-4 shrink-0"
                  />
                  <span>Удалить со страницы</span>
                </button>
              </template>
            </div>
          </AdaptiveOverlay>
          <span
            v-else
            class="flex w-26.5 shrink-0 items-center gap-1.5 text-meta text-toned sm:w-32.5 lg:gap-2 lg:text-13"
          >
            <UIcon
              :name="p.prop?.normProp ? 'i-lucide-package' : TYPE_ICONS[p.type]"
              class="size-3.5 shrink-0 text-dimmed"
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

        <!-- Opt-in Notion Sub-items property row with standard card visibility controls -->
        <div
          v-if="showSubitemsRow"
          class="flex flex-col"
          data-subitems-prop
        >
          <div class="flex min-h-8.5 items-center gap-2.5 lg:min-h-9 lg:gap-3">
            <AdaptiveOverlay
              v-if="!glance && page"
              :open="labelMenuKey === SUBITEMS_KEY"
              title="Подпункты"
              width="w-60"
              align="start"
              @update:open="v => labelMenuKey = v ? SUBITEMS_KEY : null"
            >
              <template #trigger>
                <button
                  type="button"
                  class="-ml-1.5 flex w-28 shrink-0 cursor-pointer items-center gap-1.5 rounded-item px-1.5 py-1 text-left text-meta text-toned transition-colors hover:bg-hover hover:text-highlighted active:bg-pressed sm:w-34 lg:gap-2 lg:text-13"
                  aria-label="Свойство «Подпункты»"
                  :aria-expanded="labelMenuKey === SUBITEMS_KEY"
                  data-subitems-label
                >
                  <UIcon
                    name="i-lucide-list-tree"
                    class="size-3.5 shrink-0 text-dimmed"
                  />
                  <span class="truncate">Подпункты</span>
                </button>
              </template>
              <div class="flex flex-col pb-1">
                <div class="px-3 pt-1.5 pb-1 text-xs font-medium text-dimmed">
                  На карточке записи
                </div>
                <button
                  v-for="opt in DISPLAY_OPTIONS"
                  :key="opt.mode"
                  type="button"
                  class="flex min-h-9 w-full cursor-pointer items-center gap-2.5 rounded-chip px-3 text-left text-sm text-highlighted transition-colors hover:bg-hover active:bg-pressed"
                  :aria-pressed="subitemsDisplay === opt.mode"
                  @click="setSubitemsDisplay(opt.mode)"
                >
                  <span class="min-w-0 flex-1 truncate">{{ opt.label }}</span>
                  <UIcon
                    v-if="subitemsDisplay === opt.mode"
                    name="i-lucide-check"
                    class="size-4 shrink-0 text-accent"
                  />
                </button>
                <template v-if="page.kind === 'page' && !subs.length">
                  <div class="mx-3 my-1 border-t border-default" />
                  <button
                    type="button"
                    class="flex min-h-9.5 w-full cursor-pointer items-center gap-2.5 rounded-chip px-3 text-left text-sm text-warn-ink transition-colors hover:bg-hover active:bg-pressed"
                    @click="disableSubitems"
                  >
                    <UIcon
                      name="i-lucide-eye-off"
                      class="size-4 shrink-0"
                    />
                    <span>Выключить на странице</span>
                  </button>
                </template>
              </div>
            </AdaptiveOverlay>
            <span
              v-else
              class="flex w-26.5 shrink-0 items-center gap-1.5 text-meta text-toned sm:w-32.5 lg:gap-2 lg:text-13"
            >
              <UIcon
                name="i-lucide-list-tree"
                class="size-3.5 shrink-0 text-dimmed"
              />
              <span class="truncate">Подпункты</span>
            </span>
            <div class="flex min-w-0 flex-1 items-center gap-1">
              <button
                v-if="subs.length"
                type="button"
                class="-ml-1.5 inline-flex h-7 cursor-pointer items-center gap-1 rounded-item px-1.5 text-record text-highlighted transition-colors hover:bg-hover active:bg-pressed lg:text-sm"
                :aria-expanded="subsOpen"
                data-subitems-toggle
                @click="subsOpen = !subsOpen"
              >
                <span class="tabular-nums">{{ done }} из {{ subs.length }}</span>
                <UIcon
                  name="i-lucide-chevron-down"
                  class="size-3.5 text-dimmed transition-transform duration-150"
                  :class="{ '-rotate-90': !subsOpen }"
                />
              </button>
              <button
                v-if="full && subs.length"
                type="button"
                class="hit-44 relative flex size-7 cursor-pointer items-center justify-center rounded-item text-toned transition-colors hover:bg-hover hover:text-highlighted active:bg-pressed"
                aria-label="Добавить подпункт"
                data-subitems-add
                @click="startAddSub"
              >
                <UIcon
                  name="i-lucide-plus"
                  class="size-3.5"
                />
              </button>
              <button
                v-else-if="full"
                type="button"
                class="-ml-1.5 inline-flex h-7 cursor-pointer items-center gap-1 rounded-item px-1.5 text-record text-dimmed transition-colors hover:bg-hover hover:text-highlighted active:bg-pressed lg:text-sm"
                data-subitems-add
                @click="startAddSub"
              >
                <UIcon
                  name="i-lucide-plus"
                  class="size-3.5"
                />
                <span>Добавить</span>
              </button>
              <span
                v-else
                class="text-meta text-dimmed"
              >Пусто</span>
            </div>
          </div>

          <!-- Full-width expandable subitems list directly under the Подпункты property row -->
          <div
            v-if="(subs.length && subsOpen && page) || addingSub"
            class="-mx-4 mt-0.5 mb-1 lg:mx-0"
            data-subitems-list
          >
            <ul v-if="subs.length && subsOpen && page">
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
              v-if="full && (subs.length || addingSub)"
              ref="subAdder"
              label="Подпункт"
              class="pt-0.5"
              @add="addSub"
              @open="v => { if (!v) addingSub = false }"
            />
          </div>
        </div>

        <div
          v-if="rec.tags.includes('clarify')"
          class="flex min-h-8.5 items-center gap-2.5 lg:min-h-9 lg:gap-3"
        >
          <span class="flex w-26.5 shrink-0 items-center gap-1.5 text-meta text-toned sm:w-32.5 lg:gap-2 lg:text-13">
            <UIcon
              name="i-lucide-folder-input"
              class="size-3.5 shrink-0 text-dimmed"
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
      </div>

      <!-- Inline Notion footer: expand hidden/empty properties + direct 1-tap new property catalog -->
      <div
        v-if="!glance && (hiddenCount || page?.kind === 'page')"
        class="flex flex-wrap items-center gap-x-1 gap-y-0.5"
        :class="parent || renderedRows.length || showSubitemsRow || rec.tags.includes('clarify') ? 'mt-0.5' : ''"
      >
        <button
          v-if="hiddenCount"
          type="button"
          class="hit-44 relative -ml-2 inline-flex h-8 cursor-pointer items-center gap-1 rounded-item px-2 text-meta text-toned transition-colors hover:bg-hover hover:text-highlighted active:bg-pressed"
          :aria-expanded="showHidden"
          data-toggle-hidden-props
          @click="showHidden = !showHidden"
        >
          <UIcon
            :name="showHidden ? 'i-lucide-chevron-up' : 'i-lucide-chevron-down'"
            class="size-3.5 shrink-0"
          />
          <span>{{ showHidden ? 'Скрыть пустые' : `Ещё ${hiddenCount} ${plural(hiddenCount, PROP_FORMS)}` }}</span>
        </button>
        <button
          v-if="page?.kind === 'page'"
          type="button"
          class="hit-44 relative z-10 inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-item px-2 text-meta text-toned transition-colors hover:bg-hover hover:text-highlighted active:bg-pressed"
          :class="!hiddenCount ? '-ml-2' : ''"
          aria-label="Добавить свойство"
          aria-haspopup="dialog"
          data-add-prop
          @click="newProp"
        >
          <UIcon
            name="i-lucide-plus"
            class="size-3.5 shrink-0"
          />
          <span>Добавить свойство</span>
        </button>
      </div>
    </div>

    <!-- Document canvas: separated cleanly from properties by a subtle hairline -->
    <div
      ref="bodyBox"
      class="relative isolate mt-2 border-t border-line pt-2.5 pb-1 lg:mt-3.5 lg:pt-3.5"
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
        :readonly="!full"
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
  </div>
</template>
