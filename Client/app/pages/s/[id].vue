<script setup lang="ts">
// Live E2E Relay invite route (`/s/[id]#k=<encKey>[&w=<writeToken>]`).
// Decrypts the room client-side, redirects straight to the local page if already joined
// (upgrading viewer -> editor when `w` is present), or previews the page with 1-tap Join / Save Copy.
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import { useHead, useRoute, useRouter } from '#imports'
import { decryptRoomPayload, isValidRoomId, parseRelayHash, type ShareErrorKind } from '~/domain/sharedCrypto'
import { parseSharedPageText, type SharedPageDoc } from '~/domain/sharedPage'
import { fetchRelayRoom, shareErrorText, ShareTransportError } from '~/domain/shareTransport'
import { useDataStore } from '~/stores/data'
import { useShareStore } from '~/stores/share'
import { useNotify } from '~/composables/useNotify'
import AppScreen from '~/components/shell/AppScreen.vue'
import ScreenHeader from '~/components/shell/ScreenHeader.vue'
import PageTile from '~/components/common/PageTile.vue'
import SharedPagePreview from '~/components/page/SharedPagePreview.vue'

const route = useRoute()
const router = useRouter()
const data = useDataStore()
const share = useShareStore()
const notify = useNotify()

const roomId = computed(() => String(route.params.id ?? '').trim())
const status = ref<'loading' | 'ready' | 'error'>('loading')
const errorText = ref('')
const canRetry = ref(false)
const joining = ref(false)
const savingCopy = ref(false)

const cachedRoomId = ref('')
const encKey = ref('')
const writeToken = ref<string | undefined>(undefined)
const doc = shallowRef<SharedPageDoc | null>(null)
const etag = ref<string | null>(null)
const newerFormat = ref(false)

let loadSeq = 0
let unmounted = false

const canEdit = computed(() => Boolean(writeToken.value))

async function loadRoom() {
  const seq = ++loadSeq
  const id = roomId.value
  status.value = 'loading'
  errorText.value = ''
  canRetry.value = false
  doc.value = null

  if (!isValidRoomId(id)) {
    status.value = 'error'
    errorText.value = 'Неверная ссылка на общую страницу'
    return
  }

  let activeKey = cachedRoomId.value === id ? encKey.value : ''
  let activeWrite = cachedRoomId.value === id ? writeToken.value : undefined

  const rawHash = typeof window !== 'undefined' ? window.location.hash : route.hash
  const parsed = parseRelayHash(rawHash)
  if (parsed) {
    activeKey = parsed.encKey
    activeWrite = parsed.writeToken
    cachedRoomId.value = id
    encKey.value = activeKey
    writeToken.value = activeWrite
    // Scrub encryption key and write token from browser history/URL bar immediately
    if (typeof window !== 'undefined' && window.location.hash) {
      window.history.replaceState(window.history.state, '', window.location.pathname + window.location.search)
    }
  } else if (!activeKey) {
    // Already joined without fragment (e.g. from bookmark) -> open existing local page
    const existing = data.pageByRoom(id)
    if (existing) {
      await router.replace(`/p/${existing.id}`)
      return
    }
    status.value = 'error'
    errorText.value = 'В ссылке нет ключа расшифровки. Попросите полную ссылку с частью после #.'
    return
  }

  // Already joined on this device -> open immediately (or pull, read-only reconcile, and upgrade viewer -> editor first)
  const existing = data.pageByRoom(id)
  if (existing) {
    const current = data.shareOf(existing.id)
    if (current?.kind === 'relay' && current.role === 'viewer' && activeWrite) {
      try {
        const upgraded = await share.upgradeShare(existing.id, { ...current, writeToken: activeWrite, role: 'editor' })
        if (seq !== loadSeq || unmounted) return
        if (upgraded) notify('Доступ обновлён: теперь можно редактировать', undefined, 3000)
        await router.replace(`/p/${existing.id}`)
        return
      } catch (err) {
        if (seq !== loadSeq || unmounted) return
        status.value = 'error'
        if (err instanceof ShareTransportError) {
          errorText.value = err.reason === 'revoked'
            ? 'Страница недоступна: владелец закрыл доступ или ссылка устарела.'
            : shareErrorText(err.reason as ShareErrorKind)
          canRetry.value = err.reason === 'offline' || err.reason === 'reach'
        } else if (err instanceof Error && err.message) {
          errorText.value = err.message
        } else {
          errorText.value = 'Не удалось обновить доступ к странице'
          canRetry.value = true
        }
        return
      }
    }
    await router.replace(`/p/${existing.id}`)
    return
  }

  try {
    const pulled = await fetchRelayRoom(id)
    if (seq !== loadSeq || unmounted) return
    if (pulled.status !== 200) {
      status.value = 'error'
      errorText.value = 'Не удалось загрузить общую страницу'
      canRetry.value = true
      return
    }
    const plaintext = await decryptRoomPayload(pulled.ct, activeKey, id)
    if (seq !== loadSeq || unmounted) return
    const decoded = parseSharedPageText(plaintext)
    doc.value = decoded.doc
    etag.value = pulled.etag
    newerFormat.value = decoded.newer
    status.value = 'ready'
  } catch (err) {
    if (seq !== loadSeq || unmounted) return
    status.value = 'error'
    if (err instanceof ShareTransportError) {
      if (err.reason === 'revoked') {
        errorText.value = 'Страница недоступна: владелец закрыл доступ или ссылка устарела.'
      } else {
        errorText.value = shareErrorText(err.reason as ShareErrorKind)
        canRetry.value = err.reason === 'offline' || err.reason === 'reach'
      }
    } else if (err instanceof Error && err.message) {
      errorText.value = err.message
    } else {
      errorText.value = 'Не удалось открыть общую страницу'
      canRetry.value = true
    }
  }
}

async function join() {
  if (!doc.value || joining.value) return
  joining.value = true
  try {
    const res = await share.joinRelayShare({
      roomId: roomId.value,
      encKey: encKey.value,
      writeToken: writeToken.value,
      doc: doc.value,
      etag: etag.value,
      newer: newerFormat.value
    })
    if (unmounted) return
    notify(
      res.upgraded
        ? 'Доступ обновлён: можно редактировать'
        : canEdit.value
          ? 'Общая страница добавлена'
          : 'Страница добавлена для просмотра',
      undefined,
      3000
    )
    await router.replace(`/p/${res.pageId}`)
  } catch {
    if (!unmounted) notify('Не удалось добавить страницу', undefined, 3000)
  } finally {
    joining.value = false
  }
}

async function saveCopy() {
  if (!doc.value || savingCopy.value) return
  savingCopy.value = true
  try {
    const { pageId } = await share.saveSnapshotCopy(doc.value)
    if (unmounted) return
    notify('Копия страницы сохранена', undefined, 3000)
    await router.replace(`/p/${pageId}`)
  } catch {
    if (!unmounted) notify('Не удалось сохранить копию', undefined, 3000)
  } finally {
    savingCopy.value = false
  }
}

onMounted(() => {
  void loadRoom()
})
watch(roomId, () => {
  void loadRoom()
})
onBeforeUnmount(() => {
  unmounted = true
  loadSeq++
})

useHead({ title: computed(() => `${doc.value?.page.title || 'Общая страница'} · Cerulean`) })
</script>

<template>
  <div class="flex min-h-0 flex-1">
    <AppScreen>
      <template #header>
        <ScreenHeader
          back-to="/"
          back-label="Главная"
          :collapsed="false"
          desktop-back
        />
      </template>

      <div class="mx-auto w-full max-w-204 pb-10 lg:px-8">
        <!-- Loading -->
        <div
          v-if="status === 'loading'"
          class="flex flex-col items-center justify-center gap-3 px-6 py-16 text-center"
          role="status"
        >
          <UIcon
            name="i-lucide-loader-circle"
            class="size-6 animate-spin text-toned"
          />
          <p class="text-sm text-toned">
            Расшифровываем общую страницу…
          </p>
        </div>

        <!-- Error -->
        <div
          v-else-if="status === 'error'"
          class="flex flex-col items-center justify-center gap-3 px-6 py-16 text-center"
          data-share-error
        >
          <PageTile
            glyph="doc"
            :size="36"
          />
          <p class="max-w-sm text-sm leading-snug text-highlighted">
            {{ errorText }}
          </p>
          <div class="flex items-center gap-2 pt-1">
            <UButton
              v-if="canRetry"
              color="primary"
              @click="loadRoom"
            >
              Повторить
            </UButton>
            <UButton
              to="/"
              :variant="canRetry ? 'soft' : 'solid'"
              :color="canRetry ? 'neutral' : 'primary'"
            >
              На главную
            </UButton>
          </div>
        </div>

        <!-- Ready preview + Join CTA -->
        <div
          v-else-if="doc"
          class="flex flex-col gap-4"
        >
          <div class="mx-4 mt-2 flex flex-col gap-2.5 rounded-card bg-card p-3.5 lg:mx-0">
            <div class="flex items-center justify-between gap-2">
              <div class="flex items-center gap-1.5">
                <UIcon
                  :name="canEdit ? 'i-lucide-users' : 'i-lucide-eye'"
                  class="size-4 shrink-0 text-accent-ink"
                />
                <span class="text-sm font-medium text-highlighted">
                  {{ canEdit ? 'Совместная страница' : 'Общая страница · просмотр' }}
                </span>
              </div>
              <span class="rounded-full bg-accent-soft px-2 py-0.5 text-11 font-medium text-accent-ink">
                E2E
              </span>
            </div>
            <p class="text-xs leading-snug text-toned">
              {{ canEdit
                ? 'Добавьте страницу себе, чтобы редактировать её вместе и получать изменения автоматически.'
                : 'Добавьте страницу себе, чтобы следить за обновлениями, или сохраните независимую копию.' }}
            </p>
            <div class="flex flex-wrap items-center gap-2">
              <UButton
                color="primary"
                size="md"
                icon="i-lucide-plus"
                :loading="joining"
                :disabled="joining || savingCopy"
                data-share-join
                @click="join"
              >
                Добавить к себе
              </UButton>
              <UButton
                color="neutral"
                variant="soft"
                size="md"
                :loading="savingCopy"
                :disabled="joining || savingCopy"
                data-share-save-copy
                @click="saveCopy"
              >
                Сохранить копию
              </UButton>
            </div>
          </div>

          <SharedPagePreview :doc="doc" />
        </div>
      </div>
    </AppScreen>
  </div>
</template>
