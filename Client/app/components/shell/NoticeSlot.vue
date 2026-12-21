<script setup lang="ts">
// Where this screen or sheet shows the notice (useNotify): only the top slot on screen shows it. A screen's slot is
// right above its composer or docked card, in the flow, so it never covers the list; a sheet's is the sheet's foot,
// under its content. The notice is the width of the column, 48 high with or without its action, and wraps to two lines.
// A computer shows it only above Главная's field in the left column, the field's width, as on the phone, and it rises
// over a dialog's scrim (computer delta, items 11, 23).
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { useUiStore } from '~/stores/ui'
import { useDataStore } from '~/stores/data'
import { useCopy } from '~/composables/useCopy'
import { useNoticeSlot, useNotify } from '~/composables/useNotify'
import { useNoticeSwipe } from '~/composables/useNoticeSwipe'
import { clip } from '~/domain/text'
import { bodyMarkdown, bodyOf } from '~/domain/body'

const props = withDefaults(defineProps<{
  /** dock: above the composer; bare: the foot of a screen without one; sheet: the foot of an open sheet */
  place?: 'dock' | 'bare' | 'sheet'
  active?: boolean
}>(), { place: 'dock', active: true })

const ui = useUiStore()
const data = useDataStore()
const { saveCopy, saveEdit } = useCopy()
const notify = useNotify()
const slot = useNoticeSlot(props.place === 'sheet' ? 1 : 0, () => props.active)
const recovery = computed(() => data.unsaved ? null : data.recovery)

async function restore() {
  if (await data.restoreRecovery() === false) notify('Не удалось восстановить правку. Попробуйте ещё раз.')
}

function discard() {
  const copy = recovery.value
  if (copy) {
    ui.confirm({
      title: 'Сбросить правку?',
      text: 'Локальная правка пропадёт. Сохранённые данные останутся без изменений.',
      action: 'Сбросить правку',
      run: () => data.discardRecovery(copy)
    })
    return
  }
  if (!data.editConflict) return
  ui.confirm({
    title: 'Сбросить правку?',
    text: 'Несохранённая правка пропадёт, и откроется актуальная версия.',
    action: 'Сбросить правку',
    run: () => void data.discardConflictedEdits()
  })
}

// An undo or a refused send gets its usual time. A refused edit is still here afterwards.
const notice = computed(() => {
  if (!slot.shows.value) return null
  if (ui.notice) return ui.notice
  const copy = recovery.value
  const edit = data.unsavedEdit ?? copy
  if (!edit) return null
  const { kind, more } = edit
  const title = 'title' in edit ? edit.title : ('text' in edit.value ? edit.value.text : edit.value.title).trim() || 'Без названия'
  const conflict = copy?.conflict ?? data.editConflict
  return {
    id: 0,
    title: conflict ? 'Версии расходятся' : copy ? 'Есть несохранённая правка' : 'Изменения не сохранены',
    subject: `${kind === 'pages' ? 'Страница' : 'Запись'} «${copy ? title : clip(title)}»`,
    note: copy && bodyMarkdown(bodyOf(copy.value)),
    more,
    conflict,
    action: undefined
  }
})
const noticeBox = ref<HTMLElement>()
const swipe = useNoticeSwipe(noticeBox, () => notice.value?.id, (id) => {
  if (ui.notice?.id === id) ui.notice = null
})
// The notice left this slot or was replaced: what held it here lets go
watch(() => notice.value?.id, (now, before) => {
  if (before !== undefined) slot.release()
})
onBeforeUnmount(() => {
  if (notice.value) slot.release()
})

/** «Яйца → Молочное»: a long record name is cut, never where it went */
const moved = computed(() => {
  const at = notice.value?.title.lastIndexOf(' → ') ?? -1
  return notice.value && at > 0 ? { what: notice.value.title.slice(0, at), where: notice.value.title.slice(at + 3) } : null
})

// Over a desktop dialog the notice goes to the body, fixed where the slot is: the dialog's layer covers and hides
// everything inside the app, whatever its z-index
const box = ref<HTMLElement>()
const over = computed(() => !!notice.value && slot.lifted.value && props.place !== 'sheet')
const at = ref<Record<string, string>>({})
function measure() {
  const r = box.value?.getBoundingClientRect()
  if (r) at.value = { left: `${r.left}px`, width: `${r.width}px`, bottom: `${window.innerHeight - r.bottom}px` }
}
// Measured before the notice leaves: the slot's bottom is the composer's top either way
watch(over, (on, _prev, onCleanup) => {
  if (!on) return
  measure()
  window.addEventListener('resize', measure, { passive: true })
  const ro = new ResizeObserver(measure)
  if (box.value) ro.observe(box.value)
  onCleanup(() => {
    window.removeEventListener('resize', measure)
    ro.disconnect()
  })
}, { immediate: true, flush: 'post' })

const pad = {
  dock: 'pb-2',
  bare: 'pt-1.5 pb-[max(env(safe-area-inset-bottom),1.25rem)] max-lg:[[data-keyboard]_&]:pb-2',
  // A sheet's notice sits on its 22pt bottom, never over a row (v24 fixes, 17)
  sheet: 'px-3 pt-2 pb-[max(env(safe-area-inset-bottom),1.375rem)]'
}
function disableLeaving(el: Element) {
  if (el instanceof HTMLElement) el.inert = true
  el.querySelector('[data-notice]')?.removeAttribute('data-notice')
}
function enableEntering(el: Element) {
  if (el instanceof HTMLElement) el.inert = false
  el.querySelector('[data-body-keep]')?.setAttribute('data-notice', '')
}
/** The sheet fades its scroll area above the notice while it shows */
defineExpose({ showing: computed(() => !!notice.value) })
</script>

<template>
  <div
    ref="box"
    role="status"
    :data-notice-slot="place"
  >
    <Teleport
      to="body"
      :disabled="!over"
    >
      <Transition
        name="mf3-notice"
        @before-enter="enableEntering"
        @before-leave="disableLeaving"
      >
        <div
          v-if="notice"
          class="flex"
          :class="[pad[place], { 'fixed z-10': over }]"
          :style="over ? at : undefined"
        >
          <!-- A press on it keeps the caret and the text's session: the editing bar stays, so the notice does not move
             from under the finger and the keys stay up (a record has no composer to hold the dock's height) -->
          <div
            ref="noticeBox"
            data-notice
            data-body-keep
            data-vaul-no-drag
            class="pointer-events-auto relative flex min-h-12 min-w-0 flex-1 touch-pan-y items-center gap-1 overflow-hidden rounded-card bg-inverted py-0.5 text-sm text-canvas shadow-float"
            :class="[notice.action ? 'pr-1 pl-3.5' : 'px-3.5', { 'motion-safe:transition-[transform,opacity] motion-safe:duration-150': !swipe.dragging.value }]"
            :style="swipe.style.value"
            @pointerdown="notice.id && swipe.down($event)"
            @pointermove="swipe.move"
            @pointerup="swipe.up"
            @pointercancel="swipe.cancel"
            @click.capture="swipe.click"
            @touchmove.passive="swipe.touchMove"
            @pointerenter="e => e.pointerType === 'mouse' && slot.hold('hover', true)"
            @pointerleave="e => e.pointerType === 'mouse' && slot.hold('hover', false)"
            @focusin="slot.hold('focus', true)"
            @focusout="slot.hold('focus', false)"
            @touchstart.passive="slot.hold('touch', true); swipe.touchStart($event)"
            @touchend.passive="slot.hold('touch', false); swipe.touchEnd()"
            @touchcancel.passive="slot.hold('touch', false); swipe.touchEnd()"
          >
            <!-- The padding sits outside the clamp, or the clipped third line peeks through it -->
            <div
              v-if="'subject' in notice"
              class="min-w-0 flex-1 pt-1.5 leading-snug"
            >
              <div class="font-medium">
                {{ notice.title }}
              </div>
              <div
                v-if="data.noBackup"
              >
                При закрытии вкладки правки могут пропасть.
              </div>
              <div class="flex gap-1">
                <span :class="recovery ? 'max-h-24 min-w-0 overflow-y-auto whitespace-pre-wrap wrap-anywhere' : 'truncate'">
                  {{ notice.subject }}<span
                    v-if="notice.note"
                    class="block"
                  >{{ notice.note }}</span>
                </span>
                <span
                  v-if="notice.more"
                  class="shrink-0"
                >и ещё {{ notice.more }}</span>
              </div>
              <div class="-mx-2 flex flex-wrap items-center gap-x-1 text-13 font-medium">
                <button
                  v-if="!notice.conflict"
                  type="button"
                  class="h-11 cursor-pointer rounded-item px-2 active:bg-canvas/15 lg:hover:bg-canvas/10"
                  @mousedown.prevent
                  @click="recovery ? restore() : data.retryEdits()"
                >
                  {{ recovery ? 'Восстановить' : 'Повторить' }}
                </button>
                <button
                  type="button"
                  class="h-11 cursor-pointer rounded-item px-2 active:bg-canvas/15 lg:hover:bg-canvas/10"
                  @mousedown.prevent
                  @click="recovery ? saveEdit(recovery.value) : saveCopy('json')"
                >
                  {{ recovery ? 'Скачать правку' : 'Скачать копию' }}
                </button>
                <button
                  v-if="recovery || notice.conflict"
                  type="button"
                  aria-label="Сбросить правку"
                  class="ml-auto flex size-11 cursor-pointer items-center justify-center rounded-item active:bg-canvas/15 lg:hover:bg-canvas/10"
                  @mousedown.prevent
                  @click="discard"
                >
                  <UIcon name="i-lucide-trash-2" />
                </button>
              </div>
            </div>
            <span
              v-else
              class="min-w-0 flex-1 py-1.5 leading-snug"
            >
              <span
                v-if="moved"
                class="flex min-w-0 items-baseline gap-1"
              >
                <!-- The space keeps «Яйца → Овощи» one phrase for screen readers and search; the gap draws it -->
                <span class="truncate">{{ moved.what }}</span>{{ ' ' }}<span class="shrink-0 whitespace-nowrap">→ {{ moved.where }}</span>
              </span>
              <span
                v-else
                class="line-clamp-2"
              >{{ notice.title }}</span>
            </span>
            <button
              v-if="notice.action"
              type="button"
              class="h-11 shrink-0 cursor-pointer whitespace-nowrap rounded-item px-2.5 font-medium lg:hover:bg-canvas/10"
              @mousedown.prevent
              @click="notice.action.run()"
            >
              {{ notice.action.label }}
            </button>
          </div>
        </div>
      </Transition>
    </Teleport>
  </div>
</template>
