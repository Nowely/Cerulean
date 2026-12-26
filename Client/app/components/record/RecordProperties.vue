<script setup lang="ts">
// Structured Notion 2-column properties table on RecordView: parent row, editable property rows
// with label visibility menus, opt-in Sub-items row, hidden-property toggle, and + Добавить свойство.
import { computed, nextTick, ref, watch } from 'vue'
import type { Id, Page, PropDef, PropDisplay, Rec } from '~/domain/types'
import { useDataStore } from '~/stores/data'
import { useRecordActions } from '~/composables/useRecordActions'
import { usePropSheets } from '~/composables/usePropSheets'
import { plural, RECORD_FORMS } from '~/domain/text'
import {
  DISPLAY_MODES, hasValue, isStockProperty, isSystemPropType,
  pageHasSubitems, propList, subitemsDisplayOf, TYPE_ICONS, type ListedProp
} from '~/domain/props'
import { MAX_RECORD_DEPTH, recordDepth } from '~/domain/tree'
import AdaptiveOverlay from '../overlay/AdaptiveOverlay.vue'
import PropValue from './PropValue.vue'
import RecordSubitemsRow from './RecordSubitemsRow.vue'

const props = defineProps<{
  rec: Rec
  page?: Page
  parent?: Rec
  full: boolean
  glance: boolean
  readonly?: boolean
}>()

const emit = defineEmits<{
  'open-place': []
  'open-sub': [rec: Rec]
}>()

const data = useDataStore()
const { undoNotice, applyPropertyChange } = useRecordActions()
const propSheets = usePropSheets()

const PROP_FORMS: [string, string, string] = ['свойство', 'свойства', 'свойств']
const SUBITEMS_KEY = '__subitems__'

const locked = computed(() => props.glance || Boolean(props.readonly))
const depth = computed(() => recordDepth(data.records, props.rec.id))
const canAddSub = computed(() => props.full && !locked.value && depth.value < MAX_RECORD_DEPTH)
const subs = computed(() => data.subitemsOf(props.rec.id))

// A just-created empty property stays visible until its editor closes.
const added = ref<Id[]>([])
const activePropKeys = ref<Id[]>([])
const showHidden = ref(false)
const addingSub = ref(false)
const labelMenuKey = ref<Id | null>(null)
const labelMenuMountedKey = ref<Id | null>(null)

watch(() => props.rec.id, () => {
  added.value = []
  activePropKeys.value = []
  showHidden.value = false
  addingSub.value = false
  labelMenuKey.value = null
  labelMenuMountedKey.value = null
})

const cardProps = computed(() => props.page ? propList(props.page).filter(p => p.display) : [])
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
const renderedRows = computed(() => (!locked.value && showHidden.value) ? [...visibleRows.value, ...hiddenRows.value] : visibleRows.value)

// Opt-in Notion-style Sub-items property (Вариант В); lists support at most 3 levels (depth 0, 1, 2)
const subitemsEnabled = computed(() => pageHasSubitems(props.page, data.liveRecords))
const hasSubitemsProp = computed(() => (depth.value < 2 && subitemsEnabled.value) || subs.value.length > 0)
const subitemsDisplay = computed(() => subitemsDisplayOf(props.page))
const subitemsRowVisible = computed(() => {
  if (!hasSubitemsProp.value) return false
  if (addingSub.value) return true
  if (subs.value.length > 0 && subitemsDisplay.value !== 'never') return true
  return subitemsDisplay.value === 'always'
})
const subitemsHidden = computed(() => hasSubitemsProp.value && !subitemsRowVisible.value)
const hiddenCount = computed(() => hiddenRows.value.length + (subitemsHidden.value ? 1 : 0))
const showSubitemsRow = computed(() =>
  (hasSubitemsProp.value && (subitemsRowVisible.value || (!locked.value && showHidden.value)))
  || labelMenuKey.value === SUBITEMS_KEY
  || labelMenuMountedKey.value === SUBITEMS_KEY
)

const values: Record<string, InstanceType<typeof PropValue> | null> = {}
const keepValue = (key: string, el: unknown) => {
  values[key] = el as InstanceType<typeof PropValue> | null
}

/** Reveal a newly created property right on this record; open its control unless it's read-only or 1-tap checkbox. */
async function reveal(prop: PropDef) {
  if (!added.value.includes(prop.id)) added.value = [...added.value, prop.id]
  await nextTick()
  if (!isSystemPropType(prop.type) && prop.type !== 'checkbox') values[prop.id]?.open()
}

/** «+ Добавить свойство»: opens the 1-tap property type catalog directly. */
function newProp() {
  if (!props.page || props.page.kind !== 'page') return
  propSheets.create(props.page.id, { from: 'record', onBack: p => p && void reveal(p) })
}

function editProperty(prop: PropDef) {
  if (!props.page) return
  labelMenuKey.value = null
  propSheets.edit(props.page.id, prop.id, { from: 'record' })
}

function setDisplay(key: Id, mode: PropDisplay) {
  if (!props.page) return
  labelMenuKey.value = null
  data.setPropDisplay(props.page.id, key, mode)
}

function setSubitemsDisplay(mode: PropDisplay) {
  if (!props.page) return
  labelMenuKey.value = null
  data.updatePage(props.page.id, { subitemsDisplay: mode })
}

function disableSubitems() {
  if (!props.page || subs.value.length) return
  labelMenuKey.value = null
  data.updatePage(props.page.id, { hasSubitems: false })
}

async function deleteProperty(prop: PropDef) {
  if (!props.page) return
  labelMenuKey.value = null
  labelMenuMountedKey.value = null
  const done = await applyPropertyChange(data.removeProp(props.page.id, prop.id))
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
</script>

<template>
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
            @click="emit('open-place')"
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
          v-if="!locked && page"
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
            :readonly="locked"
            table
            @open-change="on => propOpenChange(p.key, on)"
            @closed="valueClosed(p.key)"
          />
        </div>
      </div>

      <RecordSubitemsRow
        v-if="showSubitemsRow"
        v-model:adding="addingSub"
        :rec="rec"
        :page="page"
        :subs="subs"
        :subitems-display="subitemsDisplay"
        :full="full"
        :glance="glance"
        :readonly="readonly"
        :can-add-sub="canAddSub"
        :label-menu-open="labelMenuKey === SUBITEMS_KEY"
        @label-open="v => onLabelMenuOpen(SUBITEMS_KEY, v)"
        @label-closed="onLabelMenuClosed(SUBITEMS_KEY)"
        @set-display="setSubitemsDisplay"
        @disable="disableSubitems"
        @open-sub="emit('open-sub', $event)"
      />
    </div>

    <!-- Inline Notion footer: expand hidden/empty properties + direct 1-tap new property catalog -->
    <div
      v-if="!locked && (hiddenCount || page?.kind === 'page')"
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
</template>
