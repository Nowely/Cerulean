<script setup lang="ts">
// Unified «Шаблоны» gallery: built-in templates + user-saved page templates with live interactive preview.
// Phone (< lg): 2-step full-height UDrawer (list -> preview + sticky apply CTA) with Back navigation.
// Desktop (lg+): 2-column UModal (left catalog rail + right live preview pane), matching FindOverlay chrome.
import { computed, nextTick, ref, useTemplateRef, watch } from 'vue'
import { useRouter } from '#imports'
import type { Id, Page } from '~/domain/types'
import {
  BUILTIN_TEMPLATES,
  buildBuiltinPreview,
  buildUserTemplatePreview,
  templateSummary,
  type BuiltinTemplateKey,
  type TemplatePreviewData
} from '~/domain/templateCatalog'
import { pageColor } from '~/domain/look'
import { useDataStore } from '~/stores/data'
import { useScreen } from '~/composables/useScreen'
import { useTemplateGallery } from '~/composables/useTemplateGallery'
import { useBackLayer } from '~/composables/useBackLayer'
import { useNotify } from '~/composables/useNotify'
import PageTile from '../common/PageTile.vue'
import TemplatePreview from './TemplatePreview.vue'
import NoticeSlot from '../shell/NoticeSlot.vue'

const data = useDataStore()
const router = useRouter()
const notify = useNotify()
const { isDesktop } = useScreen()
const gallery = useTemplateGallery()

const open = computed({
  get: () => gallery.isOpen.value,
  set: (v) => {
    if (!v) gallery.close()
  }
})

/** Selected item key: `user:<id>` or `builtin:<key>`. */
const selectedKey = ref<string>('builtin:quick-start')
/** Mobile 2-step navigation: 'list' (catalog) -> 'preview' (selected template). */
const phoneStep = ref<'list' | 'preview'>('list')

// Inline rename state for user-saved templates
const renamingId = ref<Id | null>(null)
const renameDraft = ref('')
const renameInput = useTemplateRef<HTMLInputElement>('renameInput')

const userTemplates = computed<Page[]>(() => data.pageTemplates)

const selectedUserTemplate = computed<Page | undefined>(() => {
  if (!selectedKey.value.startsWith('user:')) return undefined
  const id = selectedKey.value.slice('user:'.length)
  return userTemplates.value.find(t => t.id === id)
})

const selectedBuiltinKey = computed<BuiltinTemplateKey | undefined>(() => {
  if (!selectedKey.value.startsWith('builtin:')) return undefined
  const key = selectedKey.value.slice('builtin:'.length) as BuiltinTemplateKey
  return BUILTIN_TEMPLATES.some(b => b.key === key) ? key : undefined
})

const activePreview = computed<TemplatePreviewData>(() => {
  if (selectedUserTemplate.value) return buildUserTemplatePreview(selectedUserTemplate.value)
  const key = selectedBuiltinKey.value ?? 'quick-start'
  return buildBuiltinPreview(key, Date.now(), isDesktop.value)
})

const isTargetApply = computed(() => Boolean(gallery.targetPageId.value))
const applyLabel = computed(() => isTargetApply.value ? 'Применить' : 'Использовать шаблон')
const phoneApplyLabel = computed(() => isTargetApply.value ? 'Применить к странице' : 'Использовать шаблон')

function pickKey(key: string, openPreviewOnPhone = true) {
  cancelRename()
  selectedKey.value = key
  if (!isDesktop.value && openPreviewOnPhone) phoneStep.value = 'preview'
}

function defaultKey(): string {
  return userTemplates.value[0] ? `user:${userTemplates.value[0].id}` : 'builtin:quick-start'
}

watch(open, (on) => {
  if (!on) {
    cancelRename()
    return
  }
  const requested = gallery.initialKey.value
  if (requested && (requested.startsWith('builtin:') || userTemplates.value.some(t => `user:${t.id}` === requested))) {
    selectedKey.value = requested
    phoneStep.value = isDesktop.value ? 'list' : 'preview'
  } else {
    selectedKey.value = defaultKey()
    phoneStep.value = 'list'
  }
}, { immediate: true })

// If the currently selected user template disappears (deleted/synced away), fall back cleanly
watch(userTemplates, () => {
  if (selectedKey.value.startsWith('user:') && !selectedUserTemplate.value) {
    cancelRename()
    selectedKey.value = defaultKey()
    if (!isDesktop.value) phoneStep.value = 'list'
  }
})

// Phone Back navigation: cancel rename -> step back to list -> close gallery
useBackLayer(() => !isDesktop.value && open.value, () => {
  if (renamingId.value) {
    cancelRename()
    return
  }
  if (phoneStep.value === 'preview') {
    phoneStep.value = 'list'
    return
  }
  gallery.close()
})

async function startRename(tpl: Page) {
  selectedKey.value = `user:${tpl.id}`
  renamingId.value = tpl.id
  renameDraft.value = tpl.title
  await nextTick()
  renameInput.value?.focus()
  renameInput.value?.select()
}

function cancelRename() {
  renamingId.value = null
  renameDraft.value = ''
}

function commitRename() {
  if (!renamingId.value) return
  const trimmed = renameDraft.value.trim()
  if (trimmed) data.updatePageTemplate(renamingId.value, { title: trimmed })
  cancelRename()
}

function removeUserTemplate(tpl: Page) {
  cancelRename()
  const title = tpl.title || 'Без названия'
  const res = data.removePageTemplate(tpl.id)
  if (!res) return
  if (selectedKey.value === `user:${tpl.id}`) {
    selectedKey.value = defaultKey()
    if (!isDesktop.value) phoneStep.value = 'list'
  }
  notify(`Шаблон «${title}» удалён`, { label: 'Отменить', run: res.undo })
}

function applySelected() {
  const targetPageId = gallery.targetPageId.value
  const sectionId = gallery.sectionId.value
  let created: Page | null = null
  if (selectedUserTemplate.value) {
    created = data.createFromPageTemplate({ templateId: selectedUserTemplate.value.id }, { targetPageId, sectionId })
  } else {
    const key = selectedBuiltinKey.value ?? 'quick-start'
    created = data.createFromPageTemplate({ builtin: key }, { targetPageId, sectionId })
  }
  gallery.close()
  if (created && !targetPageId) {
    void router.push(`/p/${created.id}`)
  }
}

function onModalEscape(e: KeyboardEvent) {
  if (renamingId.value) {
    e.preventDefault()
    cancelRename()
  }
}
</script>

<template>
  <!-- DESKTOP: Notion-style 2-column modal -->
  <UModal
    v-if="isDesktop"
    v-model:open="open"
    title="Шаблоны"
    :content="{ onEscapeKeyDown: onModalEscape }"
    :ui="{ content: 'max-w-220 top-[10dvh] translate-y-0 overflow-hidden sm:max-w-220 dark:ring-line2', overlay: 'bg-scrim' }"
  >
    <template #content>
      <div
        class="flex h-[min(38rem,82dvh)] min-h-0"
        data-templates-gallery
      >
        <!-- Left navigation rail -->
        <aside
          class="flex w-64 shrink-0 flex-col border-r border-line bg-side"
          aria-label="Список шаблонов"
        >
          <div class="flex h-12 shrink-0 items-center justify-between border-b border-line px-4">
            <h2 class="text-sm font-semibold text-highlighted">
              Шаблоны
            </h2>
            <span class="text-caption text-dimmed">{{ userTemplates.length + BUILTIN_TEMPLATES.length }}</span>
          </div>
          <div class="min-h-0 flex-1 overflow-y-auto p-2">
            <template v-if="userTemplates.length">
              <div class="px-2 pt-1 pb-1 text-cap text-toned">
                Мои шаблоны
              </div>
              <ul
                class="mb-2 flex flex-col gap-0.5"
                data-user-templates
              >
                <li
                  v-for="tpl in userTemplates"
                  :key="tpl.id"
                  class="group relative flex items-center rounded-item transition-colors"
                  :class="selectedKey === `user:${tpl.id}` ? 'bg-side-sel' : 'hover:bg-side-hover'"
                >
                  <button
                    type="button"
                    class="flex min-h-10 min-w-0 flex-1 cursor-pointer items-center gap-2.5 rounded-item px-2 py-1.5 text-left"
                    :aria-current="selectedKey === `user:${tpl.id}` ? 'true' : undefined"
                    :data-template-item="`user:${tpl.id}`"
                    @click="pickKey(`user:${tpl.id}`)"
                  >
                    <PageTile
                      :glyph="tpl.glyph"
                      :color="pageColor(tpl)"
                      :size="18"
                      class="shrink-0"
                    />
                    <span class="min-w-0 flex-1">
                      <span class="block truncate text-13 font-medium text-highlighted">{{ tpl.title || 'Без названия' }}</span>
                      <span class="block truncate text-caption text-toned">{{ tpl.templateHint || templateSummary(tpl) }}</span>
                    </span>
                  </button>
                  <div class="mr-1 flex shrink-0 items-center gap-0.5 opacity-0 transition-opacity group-focus-within:opacity-100 group-hover:opacity-100">
                    <button
                      type="button"
                      class="flex size-7 cursor-pointer items-center justify-center rounded-item text-toned hover:bg-hover hover:text-highlighted"
                      :aria-label="`Переименовать «${tpl.title || 'Без названия'}»`"
                      @click.stop="startRename(tpl)"
                    >
                      <UIcon
                        name="i-lucide-pencil"
                        class="size-3.5"
                      />
                    </button>
                    <button
                      type="button"
                      class="flex size-7 cursor-pointer items-center justify-center rounded-item text-toned hover:bg-hover hover:text-warn-ink"
                      :aria-label="`Удалить «${tpl.title || 'Без названия'}»`"
                      @click.stop="removeUserTemplate(tpl)"
                    >
                      <UIcon
                        name="i-lucide-trash-2"
                        class="size-3.5"
                      />
                    </button>
                  </div>
                </li>
              </ul>
            </template>

            <div class="px-2 pt-1 pb-1 text-cap text-toned">
              Встроенные
            </div>
            <ul
              class="flex flex-col gap-0.5"
              data-builtin-templates
            >
              <li
                v-for="item in BUILTIN_TEMPLATES"
                :key="item.key"
              >
                <button
                  type="button"
                  class="flex min-h-10 w-full cursor-pointer items-center gap-2.5 rounded-item px-2 py-1.5 text-left transition-colors"
                  :class="selectedKey === `builtin:${item.key}` ? 'bg-side-sel' : 'hover:bg-side-hover'"
                  :aria-current="selectedKey === `builtin:${item.key}` ? 'true' : undefined"
                  :data-template-item="`builtin:${item.key}`"
                  @click="pickKey(`builtin:${item.key}`)"
                >
                  <PageTile
                    :glyph="item.glyph"
                    :color="null"
                    :size="18"
                    class="shrink-0"
                  />
                  <span class="min-w-0 flex-1">
                    <span class="block truncate text-13 font-medium text-highlighted">{{ item.name }}</span>
                    <span class="block truncate text-caption text-toned">{{ item.viewLabels.join(' · ') }}</span>
                  </span>
                </button>
              </li>
            </ul>
          </div>
        </aside>

        <!-- Right live preview pane -->
        <section class="flex min-w-0 flex-1 flex-col bg-canvas">
          <div class="flex shrink-0 items-center gap-3 border-b border-line px-5 py-3">
            <PageTile
              :glyph="activePreview.glyph"
              :color="activePreview.color"
              :size="22"
              tile
              class="shrink-0"
            />
            <div class="min-w-0 flex-1">
              <form
                v-if="selectedUserTemplate && renamingId === selectedUserTemplate.id"
                class="flex items-center gap-1.5"
                @submit.prevent="commitRename"
              >
                <input
                  ref="renameInput"
                  v-model="renameDraft"
                  class="h-8 min-w-0 flex-1 rounded-item border border-accent bg-card px-2 text-sm font-semibold text-highlighted outline-none"
                  aria-label="Название шаблона"
                  @keydown.escape.stop.prevent="cancelRename"
                  @blur="commitRename"
                >
              </form>
              <h3
                v-else
                class="truncate text-base font-semibold text-highlighted"
                data-template-preview-title
              >
                {{ activePreview.title }}
              </h3>
              <p class="truncate text-caption text-toned">
                {{ activePreview.summary || activePreview.hint }}
              </p>
            </div>
            <div class="flex shrink-0 items-center gap-1.5">
              <template v-if="selectedUserTemplate && renamingId !== selectedUserTemplate.id">
                <button
                  type="button"
                  class="flex size-8 cursor-pointer items-center justify-center rounded-item text-toned transition-colors hover:bg-hover hover:text-highlighted"
                  aria-label="Переименовать шаблон"
                  data-template-rename
                  @click="startRename(selectedUserTemplate)"
                >
                  <UIcon
                    name="i-lucide-pencil"
                    class="size-4"
                  />
                </button>
                <button
                  type="button"
                  class="flex size-8 cursor-pointer items-center justify-center rounded-item text-toned transition-colors hover:bg-hover hover:text-warn-ink"
                  aria-label="Удалить шаблон"
                  data-template-delete
                  @click="removeUserTemplate(selectedUserTemplate)"
                >
                  <UIcon
                    name="i-lucide-trash-2"
                    class="size-4"
                  />
                </button>
              </template>
              <UButton
                color="primary"
                variant="solid"
                size="sm"
                data-template-apply
                @click="applySelected"
              >
                {{ applyLabel }}
              </UButton>
              <button
                type="button"
                class="flex size-8 cursor-pointer items-center justify-center rounded-item text-toned transition-colors hover:bg-hover hover:text-highlighted"
                aria-label="Закрыть"
                @click="gallery.close()"
              >
                <UIcon
                  name="i-lucide-x"
                  class="size-4"
                />
              </button>
            </div>
          </div>

          <div class="min-h-0 flex-1 overflow-y-auto px-5 py-4">
            <p
              v-if="activePreview.hint && activePreview.hint !== activePreview.summary"
              class="mb-3 text-13 leading-snug text-toned"
            >
              {{ activePreview.hint }}
            </p>
            <TemplatePreview :preview="activePreview" />
          </div>
        </section>
      </div>
    </template>
  </UModal>

  <!-- PHONE: 2-step full-height bottom drawer -->
  <UDrawer
    v-else
    v-model:open="open"
    title="Шаблоны"
    :ui="{ overlay: 'bg-scrim' }"
  >
    <template #content>
      <div
        class="flex h-[88dvh] max-h-[88dvh] flex-col"
        data-templates-gallery
      >
        <!-- Step 1: Catalog list -->
        <template v-if="phoneStep === 'list'">
          <div class="flex h-11 shrink-0 items-center justify-between border-b border-line px-4">
            <h2 class="text-sheet text-highlighted">
              Шаблоны
            </h2>
            <button
              type="button"
              class="hit-44 relative flex size-8 cursor-pointer items-center justify-center rounded-item text-toned active:bg-pressed"
              aria-label="Закрыть"
              @click="gallery.close()"
            >
              <UIcon
                name="i-lucide-x"
                class="size-4.5"
              />
            </button>
          </div>
          <div
            data-vaul-no-drag
            class="min-h-0 flex-1 overflow-y-auto overscroll-contain px-3 py-2 pb-[max(env(safe-area-inset-bottom),1rem)]"
          >
            <template v-if="userTemplates.length">
              <div class="px-2 pt-1 pb-1 text-cap text-toned">
                Мои шаблоны
              </div>
              <ul
                class="mb-3 flex flex-col gap-0.5"
                data-user-templates
              >
                <li
                  v-for="tpl in userTemplates"
                  :key="tpl.id"
                >
                  <button
                    type="button"
                    class="flex min-h-12 w-full cursor-pointer items-center gap-3 rounded-chip px-2.5 py-2 text-left transition-colors active:bg-pressed"
                    :data-template-item="`user:${tpl.id}`"
                    @click="pickKey(`user:${tpl.id}`)"
                  >
                    <PageTile
                      :glyph="tpl.glyph"
                      :color="pageColor(tpl)"
                      :size="20"
                      tile
                      class="shrink-0"
                    />
                    <span class="min-w-0 flex-1">
                      <span class="block truncate text-row text-highlighted">{{ tpl.title || 'Без названия' }}</span>
                      <span class="block truncate text-caption text-toned">{{ tpl.templateHint || templateSummary(tpl) }}</span>
                    </span>
                    <UIcon
                      name="i-lucide-chevron-right"
                      class="size-4 shrink-0 text-dimmed"
                    />
                  </button>
                </li>
              </ul>
            </template>

            <div class="px-2 pt-1 pb-1 text-cap text-toned">
              Встроенные
            </div>
            <ul
              class="flex flex-col gap-0.5"
              data-builtin-templates
            >
              <li
                v-for="item in BUILTIN_TEMPLATES"
                :key="item.key"
              >
                <button
                  type="button"
                  class="flex min-h-12 w-full cursor-pointer items-center gap-3 rounded-chip px-2.5 py-2 text-left transition-colors active:bg-pressed"
                  :data-template-item="`builtin:${item.key}`"
                  @click="pickKey(`builtin:${item.key}`)"
                >
                  <PageTile
                    :glyph="item.glyph"
                    :color="null"
                    :size="20"
                    tile
                    class="shrink-0"
                  />
                  <span class="min-w-0 flex-1">
                    <span class="block truncate text-row text-highlighted">{{ item.name }}</span>
                    <span class="block truncate text-caption text-toned">{{ item.hint }}</span>
                  </span>
                  <UIcon
                    name="i-lucide-chevron-right"
                    class="size-4 shrink-0 text-dimmed"
                  />
                </button>
              </li>
            </ul>
          </div>
        </template>

        <!-- Step 2: Live interactive preview + sticky apply footer -->
        <template v-else>
          <div class="flex h-11 shrink-0 items-center gap-1 border-b border-line pr-2 pl-1.5">
            <button
              type="button"
              class="hit-44 relative inline-flex h-9 shrink-0 cursor-pointer items-center gap-0.5 rounded-item pr-2 pl-1 text-13 text-toned active:bg-pressed"
              data-template-back
              @click="phoneStep = 'list'"
            >
              <UIcon
                name="i-lucide-chevron-left"
                class="size-4.5"
              />
              <span>Шаблоны</span>
            </button>
            <div class="min-w-0 flex-1">
              <form
                v-if="selectedUserTemplate && renamingId === selectedUserTemplate.id"
                @submit.prevent="commitRename"
              >
                <input
                  ref="renameInput"
                  v-model="renameDraft"
                  class="h-8 w-full rounded-item border border-accent bg-card px-2 text-sm font-semibold text-highlighted outline-none"
                  aria-label="Название шаблона"
                  @keydown.escape.stop.prevent="cancelRename"
                  @blur="commitRename"
                >
              </form>
              <h2
                v-else
                class="truncate text-center text-sheet text-highlighted"
                data-template-preview-title
              >
                {{ activePreview.title }}
              </h2>
            </div>
            <div class="flex shrink-0 items-center gap-0.5">
              <template v-if="selectedUserTemplate && renamingId !== selectedUserTemplate.id">
                <button
                  type="button"
                  class="hit-44 relative flex size-8.5 cursor-pointer items-center justify-center rounded-item text-toned active:bg-pressed"
                  aria-label="Переименовать шаблон"
                  data-template-rename
                  @click="startRename(selectedUserTemplate)"
                >
                  <UIcon
                    name="i-lucide-pencil"
                    class="size-4"
                  />
                </button>
                <button
                  type="button"
                  class="hit-44 relative flex size-8.5 cursor-pointer items-center justify-center rounded-item text-toned active:bg-pressed"
                  aria-label="Удалить шаблон"
                  data-template-delete
                  @click="removeUserTemplate(selectedUserTemplate)"
                >
                  <UIcon
                    name="i-lucide-trash-2"
                    class="size-4"
                  />
                </button>
              </template>
              <span
                v-else
                class="w-16 shrink-0"
                aria-hidden="true"
              />
            </div>
          </div>

          <div
            data-vaul-no-drag
            class="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 py-3"
          >
            <div class="mb-3 flex items-center gap-2.5">
              <PageTile
                :glyph="activePreview.glyph"
                :color="activePreview.color"
                :size="22"
                tile
                class="shrink-0"
              />
              <div class="min-w-0 flex-1">
                <p class="text-13 leading-snug text-default">
                  {{ activePreview.hint }}
                </p>
                <p
                  v-if="activePreview.summary && activePreview.summary !== activePreview.hint"
                  class="mt-0.5 text-caption text-toned"
                >
                  {{ activePreview.summary }}
                </p>
              </div>
            </div>
            <TemplatePreview :preview="activePreview" />
          </div>

          <div class="shrink-0 border-t border-line bg-elev px-4 pt-2.5 pb-[max(env(safe-area-inset-bottom),0.875rem)]">
            <UButton
              color="primary"
              variant="solid"
              size="lg"
              block
              data-template-apply
              @click="applySelected"
            >
              {{ phoneApplyLabel }}
            </UButton>
          </div>
        </template>

        <NoticeSlot
          place="sheet"
          :active="open"
          class="shrink-0"
        />
      </div>
    </template>
  </UDrawer>
</template>
