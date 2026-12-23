<script setup lang="ts">
// «Поделиться» sheet/dialog for a user page:
// 1. Live E2E-encrypted collaborative/view-only link (Nitro relay backed by Yandex S3)
// 2. Instant serverless `#snapshot=` copy link
// 3. Dedicated shared S3 bucket (progressive disclosure sub-view)
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import type { Page } from '~/domain/types'
import { YANDEX, type S3Config } from '~/domain/s3'
import {
  encodeS3ShareInvite, formatRelayShareLink, formatS3ShareLink,
  type ShareErrorKind
} from '~/domain/sharedCrypto'
import { generateSharePassphrase, isCustomS3Endpoint } from '~/domain/syncShare'
import { shareErrorText, ShareTransportError, type ShareTransportErrorReason } from '~/domain/shareTransport'
import { useShareStore } from '~/stores/share'
import { useCloudStore } from '~/stores/cloud'
import { useUiStore } from '~/stores/ui'
import { useNotify } from '~/composables/useNotify'
import { useScreen } from '~/composables/useScreen'
import { useBackLayer } from '~/composables/useBackLayer'
import AdaptiveOverlay from '../overlay/AdaptiveOverlay.vue'

const CORS_HELP = 'https://yandex.cloud/ru/docs/storage/operations/buckets/cors'

const props = defineProps<{
  page: Page
  anchor?: HTMLElement | null
}>()
const open = defineModel<boolean>('open', { default: false })

const share = useShareStore()
const cloud = useCloudStore()
const ui = useUiStore()
const notify = useNotify()
const { isDesktop } = useScreen()

const binding = computed(() => share.bindingOf(props.page.id))
const state = computed(() => share.stateOf(props.page.id))
const syncing = computed(() => share.isSyncing(props.page.id))
const defaultS3 = computed(() => share.defaultS3)
const relayUnavailable = computed(() => share.relayStatus === 'unconfigured')
const bucketShown = (name: string) => name.trim().replace(/-/g, '\u2011')
const now = ref(Date.now())
let clockTimer: ReturnType<typeof setInterval> | undefined

watch(open, (on) => {
  clearInterval(clockTimer)
  if (on) {
    now.value = Date.now()
    if (!binding.value) void share.probeRelayStatus()
    clockTimer = setInterval(() => {
      now.value = Date.now()
    }, 15_000)
  } else {
    subview.value = 'main'
    actionError.value = null
    actionErrorKind.value = null
    actionErrorSource.value = null
    revokeFailed.value = false
  }
}, { immediate: true })

const statusLine = computed(() => share.statusOf(props.page.id, now.value))
const isRevoked = computed(() => state.value?.error === 'revoked')
const canWrite = computed(() => {
  const b = binding.value
  if (!b) return false
  if (b.role === 'viewer') return false
  return b.kind === 'relay' ? Boolean(b.writeToken) : true
})

// Sub-view navigation inside AdaptiveOverlay ('main' vs 's3-form')
const subview = ref<'main' | 's3-form'>('main')
function closeS3Form() {
  if (creatingS3.value) return
  subview.value = 'main'
  actionError.value = null
  actionErrorKind.value = null
  actionErrorSource.value = null
}
const overlayBack = computed<(() => void) | undefined>(() => subview.value === 's3-form' ? closeS3Form : undefined)
useBackLayer(() => !isDesktop.value && open.value && subview.value === 's3-form', closeS3Form, 2)
const title = computed(() => subview.value === 's3-form' ? 'Общий S3-бакет' : 'Поделиться')
const subtitle = computed(() => props.page.title || 'Без названия')

// Relay creation & active link mode ('edit' | 'view')
const linkMode = ref<'edit' | 'view'>('edit')
const creatingRelay = ref(false)
const creatingS3 = ref(false)
const revoking = ref(false)
const revokeFailed = ref(false)
const snapshotBusy = ref(false)
const actionError = ref<string | null>(null)
const actionErrorKind = ref<ShareTransportErrorReason | null>(null)
const actionErrorSource = ref<'relay' | 's3' | 'snapshot' | null>(null)
const canDetachLocally = computed(() => {
  if (binding.value?.role !== 'owner') return false
  if (revokeFailed.value) return true
  const err = state.value?.error
  return err === 'auth' || err === 'unconfigured' || err === 'reach' || err === 'offline'
})

// Shared S3 creation form
const s3Bucket = ref('')
const s3KeyId = ref('')
const s3Secret = ref('')
const s3SecretShown = ref(false)
const s3Other = ref(false)
const s3Endpoint = ref<string>(YANDEX.endpoint)
const s3Region = ref<string>(YANDEX.region)
const s3Remember = ref(true)
watch([s3Endpoint, s3Region], () => {
  if (actionErrorSource.value === 's3') {
    actionError.value = null
    actionErrorKind.value = null
    actionErrorSource.value = null
  }
})
const s3SameAsPersonal = computed(() => {
  const personal = cloud.meta?.bucket.trim().toLowerCase()
  const next = s3Bucket.value.trim().toLowerCase()
  return Boolean(personal && next && personal === next)
})

// Active S3 invite passphrase (optional, matching SyncSharePanel)
const s3Protected = ref(false)
const s3Pass = ref('')
const s3PassShown = ref(true)
let ignoreNextPassWatch = false

// Active share link & QR preview
const activeLink = ref('')
const activeQr = ref<{ viewBox: string, d: string } | null>(null)
const qrBusy = ref(false)
const qrNote = ref<string | null>(null)
let qrJob = 0
let passTimer: ReturnType<typeof setTimeout> | undefined

const origin = computed(() => typeof window !== 'undefined' ? window.location.origin : '')
const canNativeShare = computed(() => typeof navigator !== 'undefined' && typeof navigator.share === 'function')

watch([binding, canWrite], ([b, w]) => {
  revokeFailed.value = false
  if (b && !w) linkMode.value = 'view'
}, { immediate: true })

function mapCreateError(err: unknown): string {
  if (err instanceof ShareTransportError) {
    if (err.reason === 'conflict') return 'Комната уже существует, попробуйте ещё раз'
    if (err.reason === 'unsupported') return 'Бакет не поддерживает нужный режим записи'
    return shareErrorText(err.reason as ShareErrorKind)
  }
  return 'Не удалось создать общую ссылку'
}

async function buildActiveLinkAndQr() {
  const b = binding.value
  if (!open.value || !b || isRevoked.value) {
    qrJob++
    activeLink.value = ''
    activeQr.value = null
    qrNote.value = null
    qrBusy.value = false
    return
  }
  const job = ++qrJob
  qrBusy.value = true
  qrNote.value = null
  try {
    let link = ''
    const base = b.kind === 'relay' ? (b.origin || origin.value || 'https://cerulean.local') : (origin.value || 'https://cerulean.local')
    if (b.kind === 'relay') {
      const write = linkMode.value === 'edit' && b.writeToken ? b.writeToken : undefined
      link = formatRelayShareLink(b.roomId, b.encKey, base, write)
    } else {
      const pass = s3Protected.value ? s3Pass.value.trim() : ''
      if (s3Protected.value && !pass) {
        activeLink.value = ''
        activeQr.value = null
        qrNote.value = 'Введите пароль ниже'
        qrBusy.value = false
        return
      }
      // Shared S3 keys are write-capable at the bucket level; never imply cryptographic view-only access.
      const { token } = await encodeS3ShareInvite({
        roomId: b.roomId,
        encKey: b.encKey,
        s3: b.s3,
        readonly: b.role === 'viewer'
      }, pass || undefined)
      if (job !== qrJob) return
      link = formatS3ShareLink(token, base)
    }
    activeLink.value = link
    try {
      const qrMod = await import('~/utils/qr')
      if (job !== qrJob) return
      const matrix = qrMod.encodeQrMatrix(link)
      activeQr.value = qrMod.qrSvgPath(matrix)
    } catch {
      if (job !== qrJob) return
      activeQr.value = null
      qrNote.value = 'QR-код не поместился — скопируйте ссылку ниже'
    }
  } catch {
    if (job !== qrJob) return
    activeLink.value = ''
    activeQr.value = null
    qrNote.value = 'Не удалось подготовить ссылку'
  } finally {
    if (job === qrJob) qrBusy.value = false
  }
}

watch([open, binding, linkMode, isRevoked], () => {
  void buildActiveLinkAndQr()
}, { immediate: true })

watch(s3Protected, (on) => {
  if (on && !s3Pass.value.trim()) {
    ignoreNextPassWatch = true
    s3Pass.value = generateSharePassphrase()
  }
  void buildActiveLinkAndQr()
})

watch(s3Pass, () => {
  if (ignoreNextPassWatch) {
    ignoreNextPassWatch = false
    return
  }
  if (!s3Protected.value) return
  clearTimeout(passTimer)
  qrBusy.value = true
  passTimer = setTimeout(() => void buildActiveLinkAndQr(), 240)
})

function regeneratePass() {
  ignoreNextPassWatch = true
  s3Pass.value = generateSharePassphrase()
  if (s3Protected.value) void buildActiveLinkAndQr()
}

async function copyText(text: string, doneMessage: string) {
  if (!text) return
  try {
    await navigator.clipboard.writeText(text)
    notify(doneMessage, undefined, 2500)
  } catch {
    notify('Не удалось скопировать в буфер обмена', undefined, 3000)
  }
}

async function nativeShare() {
  if (!activeLink.value || !canNativeShare.value) return
  try {
    await navigator.share({
      title: props.page.title || 'Страница Cerulean',
      url: activeLink.value
    })
  } catch {
    // User cancelled OS share sheet
  }
}

async function createRelay() {
  if (creatingRelay.value || creatingS3.value) return
  creatingRelay.value = true
  actionError.value = null
  actionErrorKind.value = null
  actionErrorSource.value = null
  try {
    const res = await share.createRelayShare(props.page.id)
    subview.value = 'main'
    const link = linkMode.value === 'edit' ? res.editLink : res.viewLink
    let copied = false
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      try {
        await navigator.clipboard.writeText(link)
        copied = true
      } catch {
        copied = false
      }
    }
    notify(copied ? 'Общая ссылка создана и скопирована' : 'Общая ссылка создана', undefined, 3000)
  } catch (err) {
    if (err instanceof ShareTransportError && err.reason === 'unconfigured') return
    actionErrorSource.value = 'relay'
    actionError.value = mapCreateError(err)
  } finally {
    creatingRelay.value = false
  }
}

async function copySnapshot() {
  if (snapshotBusy.value) return
  snapshotBusy.value = true
  actionError.value = null
  actionErrorKind.value = null
  actionErrorSource.value = null
  try {
    const { link } = await share.makeSnapshotLink(props.page.id)
    await copyText(link, 'Снимок скопирован как ссылка')
  } catch {
    actionErrorSource.value = 'snapshot'
    actionError.value = 'Не удалось подготовить снимок страницы'
  } finally {
    snapshotBusy.value = false
  }
}

function onS3Field(field: 'bucket' | 'keyId' | 'secret', v: string) {
  const parts = v.trim().split(/\s+/)
  if (parts.length === 3) [s3Bucket.value, s3KeyId.value, s3Secret.value] = parts as [string, string, string]
  else if (field === 'bucket') s3Bucket.value = v
  else if (field === 'keyId') s3KeyId.value = v
  else s3Secret.value = v
  actionError.value = null
  actionErrorKind.value = null
  actionErrorSource.value = null
}

function openS3Form(prefill?: S3Config | null) {
  if (creatingRelay.value || creatingS3.value) return
  actionError.value = null
  actionErrorKind.value = null
  actionErrorSource.value = null
  s3Bucket.value = prefill?.bucket ?? ''
  s3KeyId.value = prefill?.keyId ?? ''
  s3Secret.value = prefill?.secret ?? ''
  s3SecretShown.value = false
  s3Endpoint.value = prefill?.endpoint || YANDEX.endpoint
  s3Region.value = prefill?.region || YANDEX.region
  s3Other.value = prefill ? isCustomS3Endpoint(prefill) : false
  s3Remember.value = prefill ? true : !defaultS3.value
  subview.value = 's3-form'
}

const s3FormReady = computed(() => Boolean(s3Bucket.value.trim() && s3KeyId.value.trim() && s3Secret.value.trim()))

async function createS3WithConfig(cfg: S3Config, remember: boolean) {
  if (creatingS3.value || creatingRelay.value) return
  creatingS3.value = true
  actionError.value = null
  actionErrorKind.value = null
  actionErrorSource.value = null
  try {
    const res = await share.createS3Share(props.page.id, cfg, { remember })
    subview.value = 'main'
    let copied = false
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      try {
        const { token } = await encodeS3ShareInvite({
          roomId: res.binding.roomId,
          encKey: res.binding.encKey,
          s3: res.binding.s3,
          readonly: false
        })
        const link = formatS3ShareLink(token, origin.value || 'https://cerulean.local')
        await navigator.clipboard.writeText(link)
        copied = true
      } catch {
        copied = false
      }
    }
    notify(copied ? 'Ссылка на общую страницу создана и скопирована' : 'Общая страница подключена к S3-бакету', undefined, 3000)
  } catch (err) {
    actionErrorSource.value = 's3'
    actionErrorKind.value = err instanceof ShareTransportError ? err.reason : null
    actionError.value = mapCreateError(err)
  } finally {
    creatingS3.value = false
  }
}

async function createS3() {
  if (!s3FormReady.value) return
  const cfg: S3Config = {
    bucket: s3Bucket.value.trim(),
    keyId: s3KeyId.value.trim(),
    secret: s3Secret.value.trim(),
    endpoint: s3Other.value ? (s3Endpoint.value.trim() || YANDEX.endpoint) : YANDEX.endpoint,
    region: s3Other.value ? (s3Region.value.trim() || YANDEX.region) : YANDEX.region
  }
  await createS3WithConfig(cfg, s3Remember.value)
}

async function createS3WithDefault() {
  if (!defaultS3.value) return
  await createS3WithConfig(defaultS3.value, false)
}

async function syncNow() {
  await share.syncPage(props.page.id, { manual: true })
  now.value = Date.now()
}

function revokeOrDetach() {
  const b = binding.value
  if (!b || revoking.value) return
  if (isRevoked.value) {
    share.detachShare(props.page.id)
    notify('Страница осталась как обычная', undefined, 2500)
    return
  }
  const owner = b.role === 'owner'
  const pageId = props.page.id
  ui.confirm({
    title: owner ? 'Закрыть общий доступ?' : 'Отключить синхронизацию?',
    text: owner
      ? 'Ссылка перестанет работать для всех. Ваша копия страницы и записи останутся на месте.'
      : 'Локальная копия страницы останется у вас, но перестанет обновляться.',
    action: owner ? 'Закрыть доступ' : 'Отключить',
    run: () => {
      if (!owner) {
        share.detachShare(pageId)
        notify('Синхронизация страницы отключена', undefined, 2500)
        return
      }
      revoking.value = true
      actionError.value = null
      actionErrorKind.value = null
      void share.revokeShare(pageId)
        .then(() => {
          revokeFailed.value = false
          notify('Общий доступ закрыт', undefined, 2500)
        })
        .catch((err) => {
          const msg = mapCreateError(err)
          revokeFailed.value = true
          actionError.value = msg
          notify(msg, undefined, 3500)
        })
        .finally(() => {
          revoking.value = false
        })
    }
  })
}

function detachLocally() {
  const pageId = props.page.id
  ui.confirm({
    title: 'Отключить только на этом устройстве?',
    text: 'Удалить комнату на сервере не удалось, поэтому существующие ссылки могут ещё работать. Локальная копия останется у вас как обычная страница.',
    action: 'Отключить здесь',
    run: () => {
      revokeFailed.value = false
      actionError.value = null
      actionErrorKind.value = null
      share.detachShare(pageId)
      notify('Синхронизация на этом устройстве отключена', undefined, 2500)
    }
  })
}

onBeforeUnmount(() => {
  clearInterval(clockTimer)
  clearTimeout(passTimer)
  qrJob++
})
</script>

<template>
  <AdaptiveOverlay
    v-model:open="open"
    :title="title"
    :subtitle="subtitle"
    :anchor="anchor"
    :back="overlayBack"
    :keep-open="creatingRelay || creatingS3 || revoking"
    nestable
    width="w-96"
    stacked
  >
    <!-- Sub-view: Dedicated Shared S3 Bucket setup -->
    <form
      v-if="subview === 's3-form'"
      class="flex flex-col gap-2.5 px-1 pt-1 pb-2"
      data-share-s3-form
      @submit.prevent="createS3"
    >
      <p
        class="rounded-item bg-warn-soft px-3 py-2 text-xs leading-snug text-default"
        :role="s3SameAsPersonal ? 'alert' : 'note'"
      >
        <template v-if="s3SameAsPersonal">
          <b class="font-semibold text-warn-ink">Это ваш личный бакет синхронизации.</b>
          Ключ от общего бакета передаётся участникам по ссылке — лучше использовать отдельный бакет.
        </template>
        <template v-else>
          Используйте отдельный бакет и ключ для совместных страниц — не указывайте ключ от вашей личной синхронизации.
        </template>
      </p>
      <div class="flex flex-col gap-2">
        <UInput
          :model-value="s3Bucket"
          placeholder="Имя бакета"
          aria-label="Бакет"
          autocomplete="off"
          autocapitalize="off"
          spellcheck="false"
          size="md"
          data-share-s3-bucket
          @update:model-value="onS3Field('bucket', String($event))"
        />
        <UInput
          :model-value="s3KeyId"
          placeholder="ID статического ключа"
          aria-label="ID ключа"
          autocomplete="off"
          autocapitalize="off"
          spellcheck="false"
          size="md"
          data-share-s3-key
          @update:model-value="onS3Field('keyId', String($event))"
        />
        <UInput
          :model-value="s3Secret"
          :type="s3SecretShown ? 'text' : 'password'"
          placeholder="Секретный ключ"
          aria-label="Секретный ключ"
          autocomplete="off"
          autocapitalize="off"
          spellcheck="false"
          size="md"
          data-share-s3-secret
          @update:model-value="onS3Field('secret', String($event))"
        >
          <template #trailing>
            <UButton
              :icon="s3SecretShown ? 'i-lucide-eye-off' : 'i-lucide-eye'"
              variant="ghost"
              square
              size="xs"
              class="hit-44 relative"
              :aria-label="s3SecretShown ? 'Скрыть ключ' : 'Показать ключ'"
              :aria-pressed="s3SecretShown"
              @click="s3SecretShown = !s3SecretShown"
            />
          </template>
        </UInput>
      </div>
      <div class="flex items-center justify-between gap-2 rounded-item bg-card px-3 py-2">
        <div class="min-w-0 flex-1">
          <span class="block text-xs font-medium text-highlighted">Запомнить для следующих страниц</span>
          <span class="block text-11 text-toned">Сохранится как общий S3-бакет по умолчанию</span>
        </div>
        <USwitch
          v-model="s3Remember"
          aria-label="Запомнить общий S3-бакет"
          data-share-s3-remember
        />
      </div>
      <button
        type="button"
        class="hit-y-44 relative self-start cursor-pointer py-1 text-xs text-toned transition-colors hover:text-highlighted"
        :aria-expanded="s3Other"
        @click="s3Other = !s3Other"
      >
        {{ s3Other ? 'Скрыть адрес и регион' : 'Другой S3-адрес (по умолчанию Яндекс)' }}
      </button>
      <div
        v-if="s3Other"
        class="grid grid-cols-2 gap-2"
      >
        <UInput
          v-model="s3Endpoint"
          placeholder="storage.yandexcloud.net"
          aria-label="Адрес S3"
          autocomplete="off"
          autocapitalize="off"
          spellcheck="false"
          size="md"
        />
        <UInput
          v-model="s3Region"
          placeholder="ru-central1"
          aria-label="Регион S3"
          autocomplete="off"
          autocapitalize="off"
          spellcheck="false"
          size="md"
        />
      </div>
      <div
        v-if="actionError"
        class="text-xs leading-snug text-warn-ink"
        role="alert"
      >
        {{ actionError }}
        <a
          v-if="actionErrorKind === 'reach'"
          :href="CORS_HELP"
          target="_blank"
          rel="noopener"
          class="ml-1 text-accent-ink underline underline-offset-2"
        >Как настроить CORS</a>
      </div>
      <UButton
        type="submit"
        color="primary"
        size="lg"
        block
        :disabled="!s3FormReady || creatingS3"
        :loading="creatingS3"
        data-share-create-s3
      >
        Подключить и создать ссылку
      </UButton>
    </form>

    <!-- Main view: Page NOT shared yet -->
    <div
      v-else-if="!binding"
      class="flex flex-col gap-2.5 px-1 pt-1 pb-2"
      data-share-setup
    >
      <!-- Case A: Server relay is unconfigured -> Saved Shared S3 becomes the 1-tap primary action -->
      <div
        v-if="relayUnavailable && defaultS3"
        class="flex flex-col gap-2.5 rounded-card bg-card p-3"
        data-share-s3-primary
      >
        <div class="flex items-start justify-between gap-2">
          <div class="min-w-0 flex-1">
            <div class="flex items-center gap-1.5">
              <UIcon
                name="i-lucide-users"
                class="size-4 shrink-0 text-accent-ink"
              />
              <span class="text-sm font-medium text-highlighted">Совместная страница</span>
            </div>
            <p class="mt-0.5 text-xs leading-snug text-toned">
              Бакет «{{ bucketShown(defaultS3.bucket) }}»: изменения видны всем участникам, работает офлайн.
            </p>
          </div>
          <span class="shrink-0 rounded-full bg-accent-soft px-2 py-0.5 text-11 font-medium text-accent-ink">
            S3 · E2E
          </span>
        </div>

        <div
          v-if="actionError && actionErrorSource !== 'snapshot'"
          class="text-xs leading-snug text-warn-ink"
          role="alert"
        >
          {{ actionError }}
          <a
            v-if="actionErrorKind === 'reach'"
            :href="CORS_HELP"
            target="_blank"
            rel="noopener"
            class="ml-1 text-accent-ink underline underline-offset-2"
          >Как настроить CORS</a>
        </div>

        <UButton
          color="primary"
          size="lg"
          block
          icon="i-lucide-link"
          :loading="creatingS3"
          :disabled="creatingS3"
          data-share-create-s3-default
          @click="createS3WithDefault"
        >
          Создать общую ссылку
        </UButton>

        <button
          type="button"
          class="hit-y-44 relative self-center cursor-pointer py-2 text-xs text-toned transition-colors hover:text-highlighted disabled:cursor-default disabled:opacity-45"
          :disabled="creatingS3 || creatingRelay"
          data-share-s3-open
          @click="openS3Form(defaultS3)"
        >
          Изменить или выбрать другой бакет
        </button>
      </div>

      <!-- Case B: Server relay is unconfigured and no Shared S3 saved yet -> prompt 1-time S3 setup -->
      <div
        v-else-if="relayUnavailable"
        class="flex flex-col gap-2.5 rounded-card bg-card p-3"
        data-share-s3-setup-primary
      >
        <div class="flex items-start justify-between gap-2">
          <div class="min-w-0 flex-1">
            <div class="flex items-center gap-1.5">
              <UIcon
                name="i-lucide-hard-drive"
                class="size-4 shrink-0 text-accent-ink"
              />
              <span class="text-sm font-medium text-highlighted">Совместная страница через свой S3</span>
            </div>
            <p class="mt-0.5 text-xs leading-snug text-toned">
              На сервере реле не настроено — укажите свой общий S3-бакет один раз, и ссылки будут создаваться в одно нажатие.
            </p>
          </div>
          <span class="shrink-0 rounded-full bg-accent-soft px-2 py-0.5 text-11 font-medium text-accent-ink">
            E2E
          </span>
        </div>

        <UButton
          color="primary"
          size="lg"
          block
          icon="i-lucide-hard-drive"
          :disabled="creatingS3 || creatingRelay"
          data-share-s3-open
          @click="openS3Form()"
        >
          Настроить общий S3-бакет
        </UButton>
      </div>

      <!-- Case C: Server relay is ready (or unknown) -> Relay primary, plus 1-tap saved Shared S3 below when configured -->
      <template v-else>
        <div class="flex flex-col gap-2.5 rounded-card bg-card p-3">
          <div class="flex items-start justify-between gap-2">
            <div class="min-w-0 flex-1">
              <div class="flex items-center gap-1.5">
                <UIcon
                  name="i-lucide-users"
                  class="size-4 shrink-0 text-accent-ink"
                />
                <span class="text-sm font-medium text-highlighted">Совместная страница</span>
              </div>
              <p class="mt-0.5 text-xs leading-snug text-toned">
                Общая ссылка с шифрованием: изменения видны всем участникам, работает офлайн.
              </p>
            </div>
            <span class="shrink-0 rounded-full bg-accent-soft px-2 py-0.5 text-11 font-medium text-accent-ink">
              E2E
            </span>
          </div>

          <div
            class="grid grid-cols-2 gap-1 rounded-item bg-canvas p-0.5"
            role="radiogroup"
            aria-label="Доступ по ссылке"
          >
            <button
              type="button"
              role="radio"
              :aria-checked="linkMode === 'edit'"
              class="hit-y-44 relative h-8 cursor-pointer rounded-opt text-xs font-medium transition-colors"
              :class="linkMode === 'edit' ? 'bg-seg-on text-highlighted shadow-seg' : 'text-toned hover:text-highlighted'"
              @click="linkMode = 'edit'"
            >
              Редактирование
            </button>
            <button
              type="button"
              role="radio"
              :aria-checked="linkMode === 'view'"
              class="hit-y-44 relative h-8 cursor-pointer rounded-opt text-xs font-medium transition-colors"
              :class="linkMode === 'view' ? 'bg-seg-on text-highlighted shadow-seg' : 'text-toned hover:text-highlighted'"
              @click="linkMode = 'view'"
            >
              Только просмотр
            </button>
          </div>

          <p
            v-if="actionError && actionErrorSource === 'relay'"
            class="text-xs leading-snug text-warn-ink"
            role="alert"
          >
            {{ actionError }}
          </p>

          <UButton
            color="primary"
            size="lg"
            block
            icon="i-lucide-link"
            :loading="creatingRelay"
            :disabled="creatingRelay || creatingS3"
            data-share-create-relay
            @click="createRelay"
          >
            Создать общую ссылку
          </UButton>
        </div>

        <!-- 1-tap Saved Shared S3 card right beside Relay when default S3 is configured -->
        <div
          v-if="defaultS3"
          class="flex flex-col gap-2 rounded-card bg-card px-3 py-2.5"
          data-share-s3-quick
        >
          <div class="flex items-center justify-between gap-2">
            <div class="min-w-0 flex-1">
              <div class="flex items-center gap-1.5">
                <UIcon
                  name="i-lucide-hard-drive"
                  class="size-4 shrink-0 text-toned"
                />
                <span class="truncate text-sm font-medium text-highlighted">Свой S3 · {{ bucketShown(defaultS3.bucket) }}</span>
              </div>
              <p class="mt-0.5 text-xs leading-snug text-toned">
                В одно нажатие, редактирование для всех со ссылкой.
              </p>
            </div>
            <div class="flex shrink-0 items-center gap-1">
              <button
                type="button"
                class="hit-y-44 relative cursor-pointer rounded-chip bg-btn px-3 py-1.5 text-xs font-medium text-highlighted transition-colors hover:bg-btn-pressed active:bg-pressed disabled:opacity-45"
                :disabled="creatingS3 || creatingRelay"
                data-share-create-s3-default
                @click="createS3WithDefault"
              >
                {{ creatingS3 ? 'Создаём…' : 'Создать' }}
              </button>
              <button
                type="button"
                class="flex size-11 cursor-pointer items-center justify-center rounded-item text-toned transition-colors hover:bg-hover hover:text-highlighted active:bg-pressed disabled:cursor-default disabled:opacity-45 lg:size-8.5"
                :disabled="creatingS3 || creatingRelay"
                aria-label="Изменить общий S3-бакет"
                data-share-s3-open
                @click="openS3Form(defaultS3)"
              >
                <UIcon
                  name="i-lucide-settings-2"
                  class="size-4 lg:size-3.5"
                />
              </button>
            </div>
          </div>
          <div
            v-if="actionError && actionErrorSource === 's3'"
            class="text-xs leading-snug text-warn-ink"
            role="alert"
          >
            {{ actionError }}
            <a
              v-if="actionErrorKind === 'reach'"
              :href="CORS_HELP"
              target="_blank"
              rel="noopener"
              class="ml-1 text-accent-ink underline underline-offset-2"
            >Как настроить CORS</a>
          </div>
        </div>
      </template>

      <!-- Instant Serverless Snapshot -->
      <div class="flex flex-col gap-1.5 rounded-card bg-card px-3 py-2.5">
        <div class="flex items-center justify-between gap-3">
          <div class="min-w-0 flex-1">
            <div class="flex items-center gap-1.5">
              <UIcon
                name="i-lucide-camera"
                class="size-4 shrink-0 text-toned"
              />
              <span class="text-sm font-medium text-highlighted">Снимок ссылкой</span>
            </div>
            <p class="mt-0.5 text-xs leading-snug text-toned">
              Копия на сейчас, без сервера и синхронизации.
            </p>
          </div>
          <button
            type="button"
            class="hit-y-44 relative shrink-0 cursor-pointer rounded-chip bg-btn px-3 py-1.5 text-xs font-medium text-highlighted transition-colors hover:bg-btn-pressed active:bg-pressed disabled:opacity-45"
            :disabled="snapshotBusy"
            data-share-snapshot-copy
            @click="copySnapshot"
          >
            {{ snapshotBusy ? 'Готовим…' : 'Скопировать' }}
          </button>
        </div>
        <p
          v-if="actionError && actionErrorSource === 'snapshot'"
          class="text-xs leading-snug text-warn-ink"
          role="alert"
        >
          {{ actionError }}
        </p>
      </div>

      <!-- Progressive disclosure: Shared S3 Bucket setup (when relay is ready and no default S3 saved yet) -->
      <button
        v-if="!relayUnavailable && !defaultS3"
        type="button"
        class="flex min-h-11 w-full cursor-pointer items-center gap-2.5 rounded-card bg-card px-3 py-2 text-left transition-colors hover:bg-hover active:bg-pressed disabled:cursor-default disabled:opacity-45"
        :disabled="creatingRelay || creatingS3"
        data-share-s3-open
        @click="openS3Form()"
      >
        <UIcon
          name="i-lucide-hard-drive"
          class="size-4 shrink-0 text-toned"
        />
        <span class="min-w-0 flex-1">
          <span class="block text-sm font-medium text-highlighted">Через свой S3-бакет</span>
          <span class="block text-xs text-toned">Хранить общую страницу в своём бакете</span>
        </span>
        <UIcon
          name="i-lucide-chevron-right"
          class="size-4 shrink-0 text-dimmed"
        />
      </button>
    </div>

    <!-- Main view: Page IS actively shared -->
    <div
      v-else
      class="flex flex-col gap-3 px-1 pt-1 pb-2"
      data-share-active
    >
      <!-- Status strip -->
      <div class="flex items-center justify-between gap-2 rounded-card bg-card px-3 py-2">
        <div class="flex min-w-0 flex-1 items-center gap-2">
          <UIcon
            :name="isRevoked ? 'i-lucide-shield-off' : statusLine?.warn ? 'i-lucide-alert-circle' : 'i-lucide-users'"
            class="size-4 shrink-0"
            :class="statusLine?.warn ? 'text-warn-ink' : 'text-accent-ink'"
          />
          <span
            class="min-w-0 truncate text-xs font-medium"
            :class="statusLine?.warn ? 'text-warn-ink' : 'text-highlighted'"
            data-share-status
          >
            {{ statusLine?.text || 'Общая страница' }}
          </span>
        </div>
        <button
          v-if="!isRevoked"
          type="button"
          class="hit-44 relative flex size-7.5 shrink-0 cursor-pointer items-center justify-center rounded-item text-toned transition-colors hover:bg-hover hover:text-highlighted active:bg-pressed disabled:opacity-45"
          :disabled="syncing"
          aria-label="Синхронизировать сейчас"
          data-share-sync-now
          @click="syncNow"
        >
          <UIcon
            name="i-lucide-refresh-cw"
            class="size-3.5"
            :class="{ 'animate-spin': syncing }"
          />
        </button>
      </div>

      <!-- Revoked room escape hatch -->
      <div
        v-if="isRevoked"
        class="flex flex-col gap-2.5 rounded-card bg-warn-soft p-3"
      >
        <p class="text-xs leading-snug text-warn-ink">
          Владелец закрыл общий доступ. Ваша локальная копия и все записи сохранены.
        </p>
        <UButton
          color="neutral"
          variant="soft"
          size="md"
          block
          data-share-detach
          @click="revokeOrDetach"
        >
          Оставить как обычную страницу
        </UButton>
      </div>

      <!-- Active invite links + QR -->
      <template v-else>
        <div
          v-if="canWrite && binding.kind === 'relay'"
          class="grid grid-cols-2 gap-1 rounded-item bg-card p-0.5"
          role="radiogroup"
          aria-label="Тип ссылки"
        >
          <button
            type="button"
            role="radio"
            :aria-checked="linkMode === 'edit'"
            class="hit-y-44 relative h-8 cursor-pointer rounded-opt text-xs font-medium transition-colors"
            :class="linkMode === 'edit' ? 'bg-seg-on text-highlighted shadow-seg' : 'text-toned hover:text-highlighted'"
            data-share-mode-edit
            @click="linkMode = 'edit'"
          >
            Редактирование
          </button>
          <button
            type="button"
            role="radio"
            :aria-checked="linkMode === 'view'"
            class="hit-y-44 relative h-8 cursor-pointer rounded-opt text-xs font-medium transition-colors"
            :class="linkMode === 'view' ? 'bg-seg-on text-highlighted shadow-seg' : 'text-toned hover:text-highlighted'"
            data-share-mode-view
            @click="linkMode = 'view'"
          >
            Только просмотр
          </button>
        </div>

        <p
          v-else-if="binding.kind === 's3' && canWrite"
          class="rounded-item bg-card px-3 py-2 text-11 leading-snug text-toned"
        >
          Все участники со ссылкой на S3-бакет могут редактировать страницу.
        </p>

        <!-- QR code -->
        <div class="flex flex-col items-center gap-1.5">
          <div
            class="flex size-44 items-center justify-center rounded-card border border-line p-2 shadow-card dark:border-line2"
            :class="activeQr && !qrBusy ? 'bg-qr-bg' : 'bg-card'"
            data-share-qr
          >
            <svg
              v-if="activeQr && !qrBusy"
              :viewBox="activeQr.viewBox"
              class="size-full"
              shape-rendering="crispEdges"
              role="img"
              aria-label="QR-код общей страницы"
            >
              <path
                :d="activeQr.d"
                class="fill-qr-fg"
              />
            </svg>
            <span
              v-else
              class="px-3 text-center text-xs leading-snug text-toned"
            >
              {{ qrNote || 'Подготовка QR…' }}
            </span>
          </div>
          <span class="inline-flex items-center gap-1 text-11 text-toned">
            <UIcon
              name="i-lucide-lock"
              class="size-3"
            />
            {{ binding.kind === 's3'
              ? `Общий S3 · ${binding.s3.bucket}`
              : linkMode === 'edit' && canWrite
                ? 'Сквозное шифрование · можно редактировать'
                : 'Сквозное шифрование · только просмотр' }}
          </span>
        </div>

        <!-- Optional passphrase protection for Shared S3 invites -->
        <div
          v-if="binding.kind === 's3'"
          class="flex flex-col gap-2 rounded-card bg-card px-3 py-2"
        >
          <div class="flex items-center justify-between gap-2">
            <div class="min-w-0 flex-1">
              <span class="block text-xs font-medium text-highlighted">Защитить ссылку паролем</span>
              <span class="block text-11 text-toned">Рекомендуется для отправки в мессенджер</span>
            </div>
            <USwitch
              v-model="s3Protected"
              aria-label="Защитить ссылку паролем"
            />
          </div>
          <div
            v-if="s3Protected"
            class="flex items-center gap-1.5 pt-0.5"
          >
            <UInput
              v-model="s3Pass"
              :type="s3PassShown ? 'text' : 'password'"
              placeholder="Пароль"
              autocomplete="off"
              autocapitalize="off"
              spellcheck="false"
              size="md"
              class="min-w-0 flex-1"
              :ui="{ base: 'font-mono md:text-input' }"
            >
              <template #trailing>
                <UButton
                  :icon="s3PassShown ? 'i-lucide-eye-off' : 'i-lucide-eye'"
                  variant="ghost"
                  square
                  size="xs"
                  class="hit-y-44 relative"
                  :aria-label="s3PassShown ? 'Скрыть пароль' : 'Показать пароль'"
                  :title="isDesktop ? (s3PassShown ? 'Скрыть пароль' : 'Показать пароль') : undefined"
                  @click="s3PassShown = !s3PassShown"
                />
              </template>
            </UInput>
            <UButton
              icon="i-lucide-dices"
              variant="outline"
              square
              size="md"
              class="hit-y-44 relative"
              aria-label="Сгенерировать пароль"
              @click="regeneratePass"
            />
            <UButton
              icon="i-lucide-copy"
              variant="outline"
              square
              size="md"
              class="hit-y-44 relative"
              :disabled="!s3Pass.trim()"
              aria-label="Скопировать пароль"
              @click="copyText(s3Pass.trim(), 'Пароль скопирован')"
            />
          </div>
        </div>

        <!-- Copy / Share actions -->
        <div
          class="grid gap-1.5"
          :class="canNativeShare ? 'grid-cols-2' : 'grid-cols-1'"
        >
          <button
            type="button"
            class="flex h-11 cursor-pointer items-center justify-center gap-1.5 rounded-chip bg-accent px-3 text-sm font-medium text-on-accent transition-opacity hover:opacity-90 active:opacity-80 disabled:cursor-default disabled:opacity-45 lg:h-10"
            :disabled="!activeLink || qrBusy"
            data-share-copy-link
            @click="copyText(
              activeLink,
              binding.kind === 's3'
                ? 'Ссылка на общую страницу скопирована'
                : linkMode === 'edit' && canWrite
                  ? 'Ссылка для редактирования скопирована'
                  : 'Ссылка для просмотра скопирована'
            )"
          >
            <UIcon
              name="i-lucide-copy"
              class="size-4 shrink-0"
            />
            <span class="truncate">Скопировать ссылку</span>
          </button>
          <button
            v-if="canNativeShare"
            type="button"
            class="flex h-11 cursor-pointer items-center justify-center gap-1.5 rounded-chip bg-btn px-3 text-sm font-medium text-highlighted transition-colors hover:bg-btn-pressed active:bg-pressed disabled:cursor-default disabled:opacity-45 lg:h-10"
            :disabled="!activeLink || qrBusy"
            @click="nativeShare"
          >
            <UIcon
              name="i-lucide-share-2"
              class="size-4 shrink-0 text-toned"
            />
            <span class="truncate">Отправить…</span>
          </button>
        </div>

        <button
          type="button"
          class="hit-y-44 relative flex h-9 w-full cursor-pointer items-center justify-center gap-1.5 rounded-chip bg-card text-xs font-medium text-toned transition-colors hover:bg-hover hover:text-highlighted active:bg-pressed disabled:opacity-45"
          :disabled="snapshotBusy"
          data-share-snapshot-copy
          @click="copySnapshot"
        >
          <UIcon
            name="i-lucide-camera"
            class="size-3.5 shrink-0"
          />
          <span>{{ snapshotBusy ? 'Готовим снимок…' : 'Скопировать разовый снимок ссылкой' }}</span>
        </button>

        <p
          v-if="actionError"
          class="text-xs leading-snug text-warn-ink"
          role="alert"
        >
          {{ actionError }}
        </p>

        <p class="text-11 leading-snug text-toned">
          Ключ шифрования хранится только в ссылке и не отправляется на сервер.
          {{ binding.role === 'owner' ? 'При включённой личной синхронизации эта страница автоматически подхватится и на других ваших устройствах.' : '' }}
        </p>

        <button
          type="button"
          class="hit-y-44 relative flex min-h-11 w-full cursor-pointer items-center justify-center gap-1.5 rounded-chip text-xs font-medium text-warn-ink transition-colors hover:bg-warn-soft active:bg-warn-soft disabled:opacity-45 lg:min-h-10"
          :disabled="revoking"
          data-share-revoke
          @click="revokeOrDetach"
        >
          <UIcon
            :name="binding.role === 'owner' ? 'i-lucide-shield-off' : 'i-lucide-unlink'"
            class="size-3.5 shrink-0"
          />
          <span>{{ binding.role === 'owner' ? 'Закрыть общий доступ' : 'Отключить синхронизацию' }}</span>
        </button>

        <button
          v-if="canDetachLocally"
          type="button"
          class="hit-y-44 relative flex min-h-9 w-full cursor-pointer items-center justify-center gap-1.5 rounded-chip bg-card text-xs font-medium text-toned transition-colors hover:bg-hover hover:text-highlighted active:bg-pressed"
          data-share-detach-local
          @click="detachLocally"
        >
          <UIcon
            name="i-lucide-unlink"
            class="size-3.5 shrink-0"
          />
          <span>Отключить только на этом устройстве</span>
        </button>
      </template>
    </div>
  </AdaptiveOverlay>
</template>
