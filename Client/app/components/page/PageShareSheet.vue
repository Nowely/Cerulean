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
import { generateSharePassphrase } from '~/domain/syncShare'
import { shareErrorText, ShareTransportError } from '~/domain/shareTransport'
import { useShareStore } from '~/stores/share'
import { useUiStore } from '~/stores/ui'
import { useNotify } from '~/composables/useNotify'
import { useScreen } from '~/composables/useScreen'
import { useBackLayer } from '~/composables/useBackLayer'
import AdaptiveOverlay from '../overlay/AdaptiveOverlay.vue'

const props = defineProps<{
  page: Page
  anchor?: HTMLElement | null
}>()
const open = defineModel<boolean>('open', { default: false })

const share = useShareStore()
const ui = useUiStore()
const notify = useNotify()
const { isDesktop } = useScreen()

const binding = computed(() => share.bindingOf(props.page.id))
const state = computed(() => share.stateOf(props.page.id))
const syncing = computed(() => share.isSyncing(props.page.id))
const now = ref(Date.now())
let clockTimer: ReturnType<typeof setInterval> | undefined

watch(open, (on) => {
  clearInterval(clockTimer)
  if (on) {
    now.value = Date.now()
    clockTimer = setInterval(() => {
      now.value = Date.now()
    }, 15_000)
  } else {
    subview.value = 'main'
    actionError.value = null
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
useBackLayer(() => !isDesktop.value && open.value && subview.value === 's3-form', () => {
  if (creatingS3.value) return
  subview.value = 'main'
  actionError.value = null
}, 2)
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
  if (creatingRelay.value) return
  creatingRelay.value = true
  actionError.value = null
  try {
    const res = await share.createRelayShare(props.page.id)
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
    actionError.value = mapCreateError(err)
  } finally {
    creatingRelay.value = false
  }
}

async function copySnapshot() {
  if (snapshotBusy.value) return
  snapshotBusy.value = true
  actionError.value = null
  try {
    const { link } = await share.makeSnapshotLink(props.page.id)
    await copyText(link, 'Снимок скопирован как ссылка')
  } catch {
    actionError.value = 'Не удалось подготовить снимок страницы'
  } finally {
    snapshotBusy.value = false
  }
}

function openS3Form() {
  actionError.value = null
  s3Bucket.value = ''
  s3KeyId.value = ''
  s3Secret.value = ''
  s3SecretShown.value = false
  s3Other.value = false
  s3Endpoint.value = YANDEX.endpoint
  s3Region.value = YANDEX.region
  subview.value = 's3-form'
}

const s3FormReady = computed(() => Boolean(s3Bucket.value.trim() && s3KeyId.value.trim() && s3Secret.value.trim()))

async function createS3() {
  if (creatingS3.value || !s3FormReady.value) return
  creatingS3.value = true
  actionError.value = null
  try {
    const cfg: S3Config = {
      bucket: s3Bucket.value.trim(),
      keyId: s3KeyId.value.trim(),
      secret: s3Secret.value.trim(),
      endpoint: s3Other.value ? (s3Endpoint.value.trim() || YANDEX.endpoint) : YANDEX.endpoint,
      region: s3Other.value ? (s3Region.value.trim() || YANDEX.region) : YANDEX.region
    }
    await share.createS3Share(props.page.id, cfg)
    subview.value = 'main'
    notify('Общая страница подключена к S3-бакету', undefined, 3000)
  } catch (err) {
    actionError.value = mapCreateError(err)
  } finally {
    creatingS3.value = false
  }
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
    :back="subview === 's3-form' && !creatingS3 ? () => { subview = 'main'; actionError = null } : undefined"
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
      <p class="rounded-item bg-warn-soft px-3 py-2 text-xs leading-snug text-warn-ink">
        Используйте отдельный бакет и ключ для совместных страниц — не указывайте ключ от вашей личной синхронизации.
      </p>
      <div class="flex flex-col gap-2">
        <UInput
          v-model="s3Bucket"
          placeholder="Имя бакета"
          aria-label="Бакет"
          autocomplete="off"
          autocapitalize="off"
          spellcheck="false"
          size="md"
          data-share-s3-bucket
        />
        <UInput
          v-model="s3KeyId"
          placeholder="ID статического ключа"
          aria-label="ID ключа"
          autocomplete="off"
          autocapitalize="off"
          spellcheck="false"
          size="md"
          data-share-s3-key
        />
        <UInput
          v-model="s3Secret"
          :type="s3SecretShown ? 'text' : 'password'"
          placeholder="Секретный ключ"
          aria-label="Секретный ключ"
          autocomplete="off"
          autocapitalize="off"
          spellcheck="false"
          size="md"
          data-share-s3-secret
        >
          <template #trailing>
            <UButton
              :icon="s3SecretShown ? 'i-lucide-eye-off' : 'i-lucide-eye'"
              variant="ghost"
              square
              size="xs"
              class="hit-44 relative"
              :aria-label="s3SecretShown ? 'Скрыть ключ' : 'Показать ключ'"
              @click="s3SecretShown = !s3SecretShown"
            />
          </template>
        </UInput>
      </div>
      <button
        type="button"
        class="hit-y-44 relative self-start py-1 text-xs text-toned transition-colors hover:text-highlighted"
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
          size="sm"
        />
        <UInput
          v-model="s3Region"
          placeholder="ru-central1"
          aria-label="Регион S3"
          autocomplete="off"
          size="sm"
        />
      </div>
      <p
        v-if="actionError"
        class="text-xs leading-snug text-warn-ink"
        role="alert"
      >
        {{ actionError }}
      </p>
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
      <!-- 1. Primary: Live E2E Collaborative Relay -->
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
          v-if="actionError"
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
          :disabled="creatingRelay"
          data-share-create-relay
          @click="createRelay"
        >
          Создать общую ссылку
        </UButton>
      </div>

      <!-- 2. Instant Serverless Snapshot -->
      <div class="flex items-center justify-between gap-3 rounded-card bg-card px-3 py-2.5">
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

      <!-- 3. Advanced: Shared S3 Bucket -->
      <button
        type="button"
        class="flex min-h-11 w-full cursor-pointer items-center gap-2.5 rounded-card bg-card px-3 py-2 text-left transition-colors hover:bg-hover active:bg-pressed"
        data-share-s3-open
        @click="openS3Form"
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
