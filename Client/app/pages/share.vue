<script setup lang="ts">
// Inbound share route for serverless `#snapshot=` links and dedicated Shared S3 `#s3=` links.
// Immediately scrubs `#s3=` / `#snapshot=` from the URL bar via usePendingPageShare.
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import { useHead, useRouter } from '#imports'
import { decodeSnapshotToken, parseSharedPageText, type SharedPageDoc } from '~/domain/sharedPage'
import {
  decryptRoomPayload, decryptS3ShareToken, parseS3ShareInput,
  type S3ShareInvite, type ShareErrorKind
} from '~/domain/sharedCrypto'
import { fetchS3ShareRoom, shareErrorText, ShareTransportError } from '~/domain/shareTransport'
import { capturePageShareHash, usePendingPageShare } from '~/composables/usePendingPageShare'
import { useDataStore } from '~/stores/data'
import { useShareStore } from '~/stores/share'
import { useNotify } from '~/composables/useNotify'
import AppScreen from '~/components/shell/AppScreen.vue'
import ScreenHeader from '~/components/shell/ScreenHeader.vue'
import PageTile from '~/components/common/PageTile.vue'
import SharedPagePreview from '~/components/page/SharedPagePreview.vue'

const router = useRouter()
const data = useDataStore()
const share = useShareStore()
const notify = useNotify()
const pendingShare = usePendingPageShare()

const phase = ref<'loading' | 'locked' | 'ready' | 'error'>('loading')
const mode = ref<'snapshot' | 's3' | null>(null)
const errorText = ref('')
const canRetry = ref(false)

// Encrypted S3 invite passphrase state
const lockedToken = ref('')
const passphrase = ref('')
const passError = ref('')
const decrypting = ref(false)

// Loaded preview state
const doc = shallowRef<SharedPageDoc | null>(null)
const s3Invite = shallowRef<S3ShareInvite | null>(null)
const s3Etag = ref<string | null>(null)
const newerFormat = ref(false)
const joining = ref(false)
const savingCopy = ref(false)

let loadSeq = 0
let unmounted = false

async function loadS3Invite(invite: S3ShareInvite, seq = ++loadSeq) {
  mode.value = 's3'
  s3Invite.value = invite
  const existing = data.pageByRoom(invite.roomId)
  if (existing) {
    const current = data.shareOf(existing.id)
    if (current?.kind === 's3' && current.role === 'viewer' && !invite.readonly) {
      phase.value = 'loading'
      errorText.value = ''
      canRetry.value = false
      try {
        const upgraded = await share.upgradeShare(existing.id, { ...current, s3: invite.s3, role: 'editor' })
        if (seq !== loadSeq || unmounted) return
        if (upgraded) notify('Доступ обновлён: теперь можно редактировать', undefined, 3000)
        await router.replace(`/p/${existing.id}`)
        return
      } catch (err) {
        if (seq !== loadSeq || unmounted) return
        phase.value = 'error'
        if (err instanceof ShareTransportError) {
          errorText.value = err.reason === 'revoked'
            ? 'Страница недоступна: владелец закрыл доступ.'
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

  phase.value = 'loading'
  errorText.value = ''
  canRetry.value = false
  try {
    const pulled = await fetchS3ShareRoom(invite.s3, invite.roomId)
    if (seq !== loadSeq || unmounted) return
    if (pulled.status !== 200) {
      phase.value = 'error'
      errorText.value = 'Не удалось загрузить страницу из S3-бакета'
      canRetry.value = true
      return
    }
    const plaintext = await decryptRoomPayload(pulled.ct, invite.encKey, invite.roomId)
    if (seq !== loadSeq || unmounted) return
    const decoded = parseSharedPageText(plaintext)
    doc.value = decoded.doc
    s3Etag.value = pulled.etag
    newerFormat.value = decoded.newer
    phase.value = 'ready'
  } catch (err) {
    if (seq !== loadSeq || unmounted) return
    phase.value = 'error'
    if (err instanceof ShareTransportError) {
      errorText.value = err.reason === 'revoked'
        ? 'Страница недоступна: владелец закрыл доступ.'
        : shareErrorText(err.reason as ShareErrorKind)
      canRetry.value = err.reason === 'offline' || err.reason === 'reach'
    } else if (err instanceof Error && err.message) {
      errorText.value = err.message
    } else {
      errorText.value = 'Не удалось открыть общую страницу'
      canRetry.value = true
    }
  }
}

async function initFromPending() {
  const seq = ++loadSeq
  phase.value = 'loading'
  errorText.value = ''
  canRetry.value = false
  doc.value = null
  let item = pendingShare.consume()
  if (!item) {
    capturePageShareHash()
    item = pendingShare.consume()
  }
  if (!item) {
    phase.value = 'error'
    errorText.value = 'В ссылке нет данных страницы Cerulean.'
    return
  }

  if (item.kind === 'snapshot') {
    mode.value = 'snapshot'
    try {
      const decoded = await decodeSnapshotToken(item.token)
      if (seq !== loadSeq || unmounted) return
      doc.value = decoded.doc
      newerFormat.value = decoded.newer
      phase.value = 'ready'
    } catch (err) {
      if (seq !== loadSeq || unmounted) return
      phase.value = 'error'
      errorText.value = err instanceof Error ? err.message : 'Не удалось прочитать снимок страницы'
    }
    return
  }

  mode.value = 's3'
  const parsed = parseS3ShareInput(item.token)
  if (!parsed) {
    phase.value = 'error'
    errorText.value = 'Неверный формат ссылки на общую S3-страницу'
    return
  }
  if (parsed.kind === 'encrypted') {
    lockedToken.value = parsed.token
    passphrase.value = ''
    passError.value = ''
    phase.value = 'locked'
    return
  }
  await loadS3Invite(parsed.invite, seq)
}

async function unlockS3() {
  if (decrypting.value || !passphrase.value.trim()) return
  const seq = ++loadSeq
  decrypting.value = true
  passError.value = ''
  try {
    const invite = await decryptS3ShareToken(lockedToken.value, passphrase.value)
    if (seq !== loadSeq || unmounted) return
    await loadS3Invite(invite, seq)
  } catch (err) {
    if (seq !== loadSeq || unmounted) return
    passError.value = err instanceof Error ? err.message : 'Неверный пароль'
  } finally {
    decrypting.value = false
  }
}

async function joinS3() {
  if (!doc.value || !s3Invite.value || joining.value) return
  joining.value = true
  try {
    const res = await share.joinS3Share({
      invite: s3Invite.value,
      doc: doc.value,
      etag: s3Etag.value,
      newer: newerFormat.value
    })
    if (unmounted) return
    notify(s3Invite.value.readonly ? 'Страница добавлена для просмотра' : 'Общая страница добавлена', undefined, 3000)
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

function retry() {
  if (mode.value === 's3' && s3Invite.value) void loadS3Invite(s3Invite.value)
  else void initFromPending()
}

onMounted(() => {
  void initFromPending()
})
watch(pendingShare.pending, (val) => {
  if (val) void initFromPending()
})
onBeforeUnmount(() => {
  unmounted = true
  loadSeq++
})

useHead({ title: computed(() => `${doc.value?.page.title || 'Открыть страницу'} · Cerulean`) })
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
          v-if="phase === 'loading'"
          class="flex flex-col items-center justify-center gap-3 px-6 py-16 text-center"
          role="status"
        >
          <UIcon
            name="i-lucide-loader-circle"
            class="size-6 animate-spin text-toned"
          />
          <p class="text-sm text-toned">
            Открываем страницу…
          </p>
        </div>

        <!-- Passphrase unlock for encrypted S3 share link -->
        <form
          v-else-if="phase === 'locked'"
          class="mx-auto mt-8 flex max-w-sm flex-col gap-3 rounded-card bg-card p-4"
          data-share-s3-unlock
          @submit.prevent="unlockS3"
        >
          <div class="flex items-center gap-2">
            <UIcon
              name="i-lucide-lock"
              class="size-4.5 text-accent-ink"
            />
            <h1 class="text-base font-semibold text-highlighted">
              Ссылка защищена паролем
            </h1>
          </div>
          <p class="text-xs leading-snug text-toned">
            Введите пароль, который вам передали вместе со ссылкой на общую страницу.
          </p>
          <UInput
            v-model="passphrase"
            type="password"
            placeholder="Пароль"
            aria-label="Пароль"
            autocomplete="off"
            size="md"
            data-share-s3-pass
          />
          <p
            v-if="passError"
            class="text-xs text-warn-ink"
            role="alert"
          >
            {{ passError }}
          </p>
          <UButton
            type="submit"
            color="primary"
            size="lg"
            block
            :loading="decrypting"
            :disabled="!passphrase.trim() || decrypting"
          >
            Расшифровать
          </UButton>
        </form>

        <!-- Error -->
        <div
          v-else-if="phase === 'error'"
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
              @click="retry"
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

        <!-- Ready preview -->
        <div
          v-else-if="doc"
          class="flex flex-col gap-4"
        >
          <div class="mx-4 mt-2 flex flex-col gap-2.5 rounded-card bg-card p-3.5 lg:mx-0">
            <div class="flex items-center justify-between gap-2">
              <div class="flex items-center gap-1.5">
                <UIcon
                  :name="mode === 'snapshot' ? 'i-lucide-camera' : 'i-lucide-hard-drive'"
                  class="size-4 shrink-0 text-accent-ink"
                />
                <span class="text-sm font-medium text-highlighted">
                  {{ mode === 'snapshot'
                    ? 'Снимок страницы'
                    : s3Invite?.readonly
                      ? 'Общая страница (S3 · просмотр)'
                      : 'Совместная страница (S3)' }}
                </span>
              </div>
              <span
                v-if="mode === 's3'"
                class="rounded-full bg-accent-soft px-2 py-0.5 text-11 font-medium text-accent-ink"
              >
                E2E
              </span>
            </div>
            <p class="text-xs leading-snug text-toned">
              {{ mode === 'snapshot'
                ? 'Это разовая копия страницы. Сохраните её себе, чтобы работать со списком в Cerulean.'
                : 'Добавьте страницу себе, чтобы она синхронизировалась через общий S3-бакет, или сохраните отдельную копию.' }}
            </p>
            <div class="flex flex-wrap items-center gap-2">
              <UButton
                v-if="mode === 's3'"
                color="primary"
                size="md"
                icon="i-lucide-plus"
                :loading="joining"
                :disabled="joining || savingCopy"
                data-share-join
                @click="joinS3"
              >
                Добавить к себе
              </UButton>
              <UButton
                :color="mode === 'snapshot' ? 'primary' : 'neutral'"
                :variant="mode === 'snapshot' ? 'solid' : 'soft'"
                size="md"
                :icon="mode === 'snapshot' ? 'i-lucide-download' : undefined"
                :loading="savingCopy"
                :disabled="joining || savingCopy"
                data-share-save-copy
                @click="saveCopy"
              >
                {{ mode === 'snapshot' ? 'Сохранить копию себе' : 'Сохранить копию' }}
              </UButton>
            </div>
          </div>

          <SharedPagePreview :doc="doc" />
        </div>
      </div>
    </AppScreen>
  </div>
</template>
