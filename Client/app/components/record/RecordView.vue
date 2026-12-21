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
import { useRecordActions } from '~/composables/useRecordActions'
import { usePeek } from '~/composables/usePeek'
import { useScreen } from '~/composables/useScreen'
import { usePropSheets } from '~/composables/usePropSheets'
import { useToggleDone } from '~/composables/useToggleDone'
import { nb, plural, RECORD_FORMS } from '~/domain/text'
import { DISPLAY_MODES, hasValue, isStockProperty, isSystemPropType, pageHasSubitems, propList, subitemsDisplayOf, TYPE_ICONS, type ListedProp } from '~/domain/props'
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
  container?: 'full' | 'glance'
}>(), { container: 'full' })
const data = useDataStore()
const { undoNotice, applyPropertyChange } = useRecordActions()
const router = useRouter()
const peek = usePeek()
const toggleRec = useToggleDone()
const { isDesktop } = useScreen()

const full = computed(() => props.container === 'full')
const glance = computed(() => props.container === 'glance')
const page = computed(() => data.pages[props.rec.pageId])
const parent = computed(() => props.rec.parentId ? data.records[props.rec.parentId] : undefined)
const depth = computed(() => {
  let d = 0
  const seen = new Set<Id>([props.rec.id])
  let p = props.rec.parentId
  while (p && !seen.has(p)) {
    seen.add(p)
    d++
    p = data.records[p]?.parentId ?? null
  }
  return d
})
const canAddSub = computed(() => full.value && depth.value < 2)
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

const PROP_FORMS: [string, string, string] = ['свойство', 'свойства', 'свойств']
const SUBITEMS_KEY = '__subitems__'

// A just-created empty property stays visible until its editor closes.
const added = ref<Id[]>([])
const activePropKeys = ref<Id[]>([])
const showHidden = ref(false)
const labelMenuKey = ref<Id | null>(null)
const labelMenuMountedKey = ref<Id | null>(null)
const linkingOpen = ref(false)
const linkingMounted = ref(false)
watch(linkingOpen, (v) => {
  if (v) linkingMounted.value = true
})
watch(() => props.rec.id, () => {
  added.value = []
  activePropKeys.value = []
  showHidden.value = false
  labelMenuKey.value = null
  labelMenuMountedKey.value = null
  linkingOpen.value = false
  linkingMounted.value = false
})
const cardProps = computed(() => page.value ? propList(page.value).filter(p => p.display) : [])
function isRowVisible(p: ListedProp): boolean {
  if (
    added.value.includes(p.key)
    || activePropKeys.value.includes(p.key)
    || labelMenuKey.value === p.key
    || labelMenuMountedKey.value === p.key
    || p.display === 'always'
  ) return true
  if (p.display === 'never') return false
  return p.key === 'due' ? !!props.rec.due : hasValue(props.rec.values[p.key])
}
const visibleRows = computed(() => cardProps.value.filter(isRowVisible))
const hiddenRows = computed(() => cardProps.value.filter(p => !isRowVisible(p)))
const renderedRows = computed(() => (!glance.value && showHidden.value) ? [...visibleRows.value, ...hiddenRows.value] : visibleRows.value)

// Opt-in Notion-style Sub-items property (Вариант В); lists support at most 3 levels (depth 0, 1, 2)
const subitemsEnabled = computed(() => pageHasSubitems(page.value, data.liveRecords))
const hasSubitemsProp = computed(() => (depth.value < 2 && subitemsEnabled.value) || subs.value.length > 0)
const subitemsDisplay = computed(() => subitemsDisplayOf(page.value))
const subitemsRowVisible = computed(() => {
  if (!hasSubitemsProp.value) return false
  if (addingSub.value) return true
  if (subs.value.length > 0 && subitemsDisplay.value !== 'never') return true
  return subitemsDisplay.value === 'always'
})
const subitemsHidden = computed(() => hasSubitemsProp.value && !subitemsRowVisible.value)
const hiddenCount = computed(() => hiddenRows.value.length + (subitemsHidden.value ? 1 : 0))
const showSubitemsRow = computed(() =>
  (hasSubitemsProp.value && (subitemsRowVisible.value || (!glance.value && showHidden.value)))
  || labelMenuKey.value === SUBITEMS_KEY
  || labelMenuMountedKey.value === SUBITEMS_KEY
)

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

function setDisplay(key: Id, mode: PropDisplay) {
  if (!page.value) return
  labelMenuKey.value = null
  data.setPropDisplay(page.value.id, key, mode)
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

async function deleteProperty(prop: PropDef) {
  if (!page.value) return
  labelMenuKey.value = null
  labelMenuMountedKey.value = null
  const done = await applyPropertyChange(data.removeProp(page.value.id, prop.id))
  if (!done) return
  const what = done.count ? ` (было в ${done.count} ${plural(done.count, RECORD_FORMS)})` : ''
  undoNotice(`Свойство «${prop.name}» удалено${what}`, done.undo)
}

function propOpenChange(key: Id, open: boolean) {
  if (open && !activePropKeys.value.includes(key)) {
    activePropKeys.value = [...activePropKeys.value, key]
  }
}

function valueClosed(key: Id) {
  added.value = added.value.filter(id => id !== key)
  activePropKeys.value = activePropKeys.value.filter(id => id !== key)
}

function onLabelMenuOpen(key: Id, open: boolean) {
  if (open) labelMenuMountedKey.value = key
  labelMenuKey.value = open ? key : null
}

function onLabelMenuClosed(key: Id) {
  if (labelMenuKey.value !== key && labelMenuMountedKey.value === key) {
    labelMenuMountedKey.value = null
  }
}

async function startAddSub() {
  if (!canAddSub.value) return
  subsOpen.value = true
  addingSub.value = true
  await nextTick()
  subAdder.value?.start()
}

/** «+ Подпункт»: the subitem goes to the end of the list and expands the group if it was folded */
function addSub(text: string) {
  if (!canAddSub.value) return
  subsOpen.value = true
  data.addRecord({ pageId: props.rec.pageId, parentId: props.rec.id, text }, 'inline')
}

const bodyField = useTemplateRef<InstanceType<typeof BodyField>>('bodyField')
function onCanvasClick(e: MouseEvent) {
  if (!full.value) return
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

    <!-- Structured Notion 2-column properties table flush on the document left axis -->
    <div
      class="mt-2.5 px-4 text-record lg:mt-3.5 lg:px-0"
      :class="!full ? 'lg:px-4' : ''"
      data-record-values
    >
      <div
        v-if="parent || renderedRows.length || showSubitemsRow"
        class="flex flex-col gap-0"
      >
        <!-- Parent record property row (only on subitems) -->
        <div
          v-if="parent"
          class="flex min-h-11 items-center gap-2.5 lg:min-h-9 lg:gap-3"
          data-parent-prop
        >
          <span class="flex w-26.5 shrink-0 items-center gap-1.5 text-meta text-toned sm:w-32.5 lg:gap-2">
            <UIcon
              name="i-lucide-corner-left-up"
              class="size-3.5 shrink-0 text-dimmed"
            />
            <span class="truncate">Родитель</span>
          </span>
          <div class="flex min-w-0 flex-1 items-center">
            <button
              type="button"
              class="hit-y-44 relative -ml-1.5 inline-flex max-w-full cursor-pointer items-center gap-1.5 rounded-item px-1.5 py-0.5 text-left text-record text-highlighted transition-colors hover:bg-hover active:bg-pressed lg:text-sm"
              @click="openPlace"
            >
              <span class="truncate">{{ parent.text }}</span>
            </button>
          </div>
        </div>

        <div
          v-for="p in renderedRows"
          :key="p.key"
          class="flex min-h-11 items-center gap-2.5 lg:min-h-9 lg:gap-3"
        >
          <!-- All card labels control visibility. Only page-defined properties can be edited or deleted. -->
          <AdaptiveOverlay
            v-if="!glance && page"
            :open="labelMenuKey === p.key"
            :title="p.name"
            width="w-60"
            align="start"
            @update:open="v => onLabelMenuOpen(p.key, v)"
            @closed="onLabelMenuClosed(p.key)"
          >
            <template #trigger>
              <button
                type="button"
                class="hit-y-44 relative -ml-1.5 flex w-28 shrink-0 cursor-pointer items-center gap-1.5 rounded-item px-1.5 py-1 text-left text-meta text-toned transition-colors hover:bg-hover hover:text-highlighted active:bg-pressed sm:w-34 lg:gap-2"
                :aria-label="`Свойство «${p.name}»`"
                :aria-expanded="labelMenuKey === p.key"
                data-prop-label
              >
                <UIcon
                  :name="p.prop?.normProp ? 'i-lucide-package' : TYPE_ICONS[p.type]"
                  class="size-3.5 shrink-0 text-dimmed"
                />
                <span class="truncate">{{ p.name }}</span>
              </button>
            </template>
            <div class="flex flex-col pb-1">
              <button
                v-if="p.prop"
                type="button"
                class="flex min-h-11 w-full cursor-pointer items-center gap-2.5 rounded-chip px-3 text-left text-sm text-highlighted transition-colors hover:bg-hover active:bg-pressed lg:min-h-9.5"
                @click="editProperty(p.prop)"
              >
                <UIcon
                  name="i-lucide-sliders-horizontal"
                  class="size-4 shrink-0 text-toned"
                />
                <span>Изменить свойство</span>
              </button>
              <div
                v-if="p.prop"
                class="mx-3 my-1 border-t border-line"
              />
              <div class="px-3 pt-1 pb-1 text-xs font-medium text-dimmed">
                На карточке записи
              </div>
              <button
                v-for="opt in DISPLAY_MODES"
                :key="opt.value"
                type="button"
                class="flex min-h-11 w-full cursor-pointer items-center gap-2.5 rounded-chip px-3 text-left text-sm text-highlighted transition-colors hover:bg-hover active:bg-pressed lg:min-h-9"
                :aria-pressed="p.display === opt.value"
                @click="setDisplay(p.key, opt.value)"
              >
                <span class="min-w-0 flex-1 truncate">{{ opt.label }}</span>
                <UIcon
                  v-if="p.display === opt.value"
                  name="i-lucide-check"
                  class="size-4 shrink-0 text-accent"
                />
              </button>
              <template v-if="p.prop && !isStockProperty(page, p.prop.id)">
                <div class="mx-3 my-1 border-t border-line" />
                <button
                  type="button"
                  class="flex min-h-11 w-full cursor-pointer items-center gap-2.5 rounded-chip px-3 text-left text-sm text-warn-ink transition-colors hover:bg-hover active:bg-pressed lg:min-h-9.5"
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
            class="flex w-26.5 shrink-0 items-center gap-1.5 text-meta text-toned sm:w-32.5 lg:gap-2"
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
              @open-change="on => propOpenChange(p.key, on)"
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
          <div class="flex min-h-11 items-center gap-2.5 lg:min-h-9 lg:gap-3">
            <AdaptiveOverlay
              v-if="!glance && page"
              :open="labelMenuKey === SUBITEMS_KEY"
              title="Подпункты"
              width="w-60"
              align="start"
              @update:open="v => onLabelMenuOpen(SUBITEMS_KEY, v)"
              @closed="onLabelMenuClosed(SUBITEMS_KEY)"
            >
              <template #trigger>
                <button
                  type="button"
                  class="hit-y-44 relative -ml-1.5 flex w-28 shrink-0 cursor-pointer items-center gap-1.5 rounded-item px-1.5 py-1 text-left text-meta text-toned transition-colors hover:bg-hover hover:text-highlighted active:bg-pressed sm:w-34 lg:gap-2"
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
                  v-for="opt in DISPLAY_MODES"
                  :key="opt.value"
                  type="button"
                  class="flex min-h-11 w-full cursor-pointer items-center gap-2.5 rounded-chip px-3 text-left text-sm text-highlighted transition-colors hover:bg-hover active:bg-pressed lg:min-h-9"
                  :aria-pressed="subitemsDisplay === opt.value"
                  @click="setSubitemsDisplay(opt.value)"
                >
                  <span class="min-w-0 flex-1 truncate">{{ opt.label }}</span>
                  <UIcon
                    v-if="subitemsDisplay === opt.value"
                    name="i-lucide-check"
                    class="size-4 shrink-0 text-accent"
                  />
                </button>
                <template v-if="page.kind === 'page' && !subs.length">
                  <div class="mx-3 my-1 border-t border-line" />
                  <button
                    type="button"
                    class="flex min-h-11 w-full cursor-pointer items-center gap-2.5 rounded-chip px-3 text-left text-sm text-warn-ink transition-colors hover:bg-hover active:bg-pressed lg:min-h-9.5"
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
              class="flex w-26.5 shrink-0 items-center gap-1.5 text-meta text-toned sm:w-32.5 lg:gap-2"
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
                class="hit-y-44 relative -ml-1.5 inline-flex h-7 cursor-pointer items-center gap-1 rounded-item px-1.5 text-record text-highlighted transition-colors hover:bg-hover active:bg-pressed lg:text-sm"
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
                v-if="canAddSub && subs.length"
                type="button"
                class="hit-y-44 relative flex size-9 cursor-pointer items-center justify-center rounded-item text-toned transition-colors hover:bg-hover hover:text-highlighted active:bg-pressed lg:size-7"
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
                v-else-if="canAddSub"
                type="button"
                class="hit-y-44 relative -ml-1.5 inline-flex h-7 cursor-pointer items-center gap-1 rounded-item px-1.5 text-record text-dimmed transition-colors hover:bg-hover hover:text-highlighted active:bg-pressed lg:text-sm"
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
                v-else-if="!subs.length"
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
                  reveal
                  @open="openSub(s)"
                />
              </li>
            </ul>
            <AddRow
              v-if="canAddSub && (subs.length || addingSub)"
              ref="subAdder"
              label="Подпункт"
              class="pt-0.5"
              @add="addSub"
              @open="v => { if (!v) addingSub = false }"
            />
          </div>
        </div>
      </div>

      <!-- Inline Notion footer: expand hidden/empty properties + direct 1-tap new property catalog -->
      <div
        v-if="!glance && (hiddenCount || page?.kind === 'page')"
        class="flex flex-wrap items-center gap-x-1 gap-y-2.5 lg:gap-y-0.5"
        :class="parent || renderedRows.length || showSubitemsRow ? 'mt-1.5 lg:mt-0.5' : ''"
      >
        <button
          v-if="hiddenCount"
          type="button"
          class="hit-y-44 relative -ml-2 inline-flex h-8 cursor-pointer items-center gap-1 rounded-item px-2 text-meta text-toned transition-colors hover:bg-hover hover:text-highlighted active:bg-pressed"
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
          class="hit-y-44 relative z-10 inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-item px-2 text-meta text-toned transition-colors hover:bg-hover hover:text-highlighted active:bg-pressed"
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
      class="relative isolate mt-2 border-t border-line pt-2.5 pb-1 lg:mt-3.5 lg:pt-3.5"
      :class="[!full ? 'px-4 lg:mx-4 lg:px-0' : 'mx-4 lg:mx-0', { 'body-target min-h-24 pb-8': full }]"
      :data-body-keep="full ? '' : undefined"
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
        :editable="full"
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
          v-if="full"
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
