<script setup lang="ts">
// «Синхронизация» (sync delta, items 5–12, 14 + context sharing via QR / #sync= link / obfuscated token):
// Off: connect form with quick paste / QR scan, 3-token fallback, or full cerulean-sync: / #sync= import.
// On: status, bucket/key summary, «Перенести на другое устройство» (QR + copyable string + optional AES-256-GCM
// passphrase), manual sync, rekey, and disconnect. ?sync in the URL so back closes it and Главная's sign opens it.
import { computed, defineAsyncComponent, onBeforeUnmount, ref, watch } from 'vue'
import { useRoute, useRouter } from '#imports'
import { useCloudStore, type ConnectFail } from '~/stores/cloud'
import { useNotify } from '~/composables/useNotify'
import { useNow } from '~/composables/useNow'
import { useScreen } from '~/composables/useScreen'
import { useBackLayer } from '~/composables/useBackLayer'
import { usePendingSyncShare } from '~/composables/usePendingSyncShare'
import { YANDEX, type S3Config } from '~/domain/s3'
import {
  decryptSyncToken,
  encodeSyncPayload,
  formatSyncLink,
  formatSyncString,
  generateSharePassphrase,
  isCustomS3Endpoint,
  parseSyncInput,
  SyncShareError
} from '~/domain/syncShare'
import AdaptiveOverlay from '../overlay/AdaptiveOverlay.vue'

const QrScanner = defineAsyncComponent(() => import('./QrScanner.vue'))

type PanelMode = 'form' | 'status' | 'share' | 'scan' | 'decrypt'

const cloud = useCloudStore()
const notify = useNotify()
const route = useRoute()
const router = useRouter()
const now = useNow()
const { isDesktop } = useScreen()
const pendingShare = usePendingSyncShare()

/** Yandex Object Storage's page on CORS: where the bucket's rule is set */
const CORS_HELP = 'https://yandex.cloud/ru/docs/storage/operations/buckets/cors'

function backMatchesWithout(param: string): boolean {
  const back = window.history.state?.back
  if (typeof back !== 'string') return false
  try {
    const prev = new URL(back, window.location.origin)
    return prev.pathname === route.path && !prev.searchParams.has(param)
  } catch {
    return false
  }
}

const open = computed({
  get: () => route.query.sync !== undefined,
  set: (v) => {
    if (v) {
      void router.push({ query: { ...route.query, sync: null } })
      return
    }
    if (route.query.sync === undefined) return
    mode.value = cloud.on ? 'status' : 'form'
    if (backMatchesWithout('sync')) router.back()
    else {
      const { sync: _, ...query } = route.query
      void router.replace({ query })
    }
  }
})

const mode = ref<PanelMode>('form')
// The first connection switches cloud.on before its PUT finishes. Only an existing status has a Back step.
const fromStatus = ref(false)
const bucket = ref('')
const keyId = ref('')
const secret = ref('')
const shown = ref(false)
const other = ref(false)
const endpoint = ref<string>(YANDEX.endpoint)
const region = ref<string>(YANDEX.region)
const checking = ref(false)
const answer = ref<ConnectFail | null>(null)
/** The form was opened by «Ввести ключ заново»: the caret goes to the secret, not to «Бакет» */
const keyAgain = ref(false)
/** Incoming config came from a link/QR/token while another bucket was already connected */
const replacingCurrent = ref(false)
/** Fallback inline paste input when Clipboard API is denied or unavailable */
const pasteOpen = ref(false)
const pasteDraft = ref('')

// ---------- decrypting incoming v1e. token ----------

const lockedToken = ref<string | null>(null)
const decryptPass = ref('')
const decryptShown = ref(false)
const decrypting = ref(false)
const decryptError = ref<string | null>(null)
let decryptSeq = 0

// ---------- sharing connected config ----------

const shareProtected = ref(false)
const sharePass = ref('')
const sharePassShown = ref(true)
const shareBusy = ref(false)
const shareToken = ref('')
const shareQr = ref<{ viewBox: string, d: string } | null>(null)
const shareError = ref<string | null>(null)
let shareDebounce: ReturnType<typeof setTimeout> | undefined
let shareJobId = 0

function resetShare() {
  clearTimeout(shareDebounce)
  shareJobId++
  shareProtected.value = false
  sharePass.value = ''
  sharePassShown.value = true
  shareBusy.value = false
  shareToken.value = ''
  shareQr.value = null
  shareError.value = null
}

function resetDecrypt() {
  decryptSeq++
  lockedToken.value = null
  decryptPass.value = ''
  decryptShown.value = false
  decrypting.value = false
  decryptError.value = null
}

function fill(kept: Partial<S3Config> = {}) {
  bucket.value = kept.bucket ?? ''
  keyId.value = kept.keyId ?? ''
  secret.value = kept.secret ?? ''
  shown.value = false
  endpoint.value = kept.endpoint ?? cloud.meta?.endpoint ?? YANDEX.endpoint
  region.value = kept.region ?? cloud.meta?.region ?? YANDEX.region
  other.value = isCustomS3Endpoint({ endpoint: endpoint.value, region: region.value })
  answer.value = null
  pasteOpen.value = false
  pasteDraft.value = ''
}

function applyImportedConfig(cfg: S3Config, note = 'Данные подключения подставлены') {
  replacingCurrent.value = Boolean(cloud.on && cloud.meta?.bucket !== cfg.bucket)
  fill(cfg)
  keyAgain.value = false
  mode.value = 'form'
  notify(note, undefined, 2500)
}

function handleIncomingRaw(raw: string, source: 'link' | 'paste' | 'scan'): boolean {
  const parsed = parseSyncInput(raw)
  if (!parsed) return false
  if (parsed.kind === 'plain') {
    applyImportedConfig(
      parsed.config,
      source === 'scan' ? 'QR-код считан — проверьте и нажмите «Подключить»' : 'Данные подключения подставлены'
    )
    return true
  }
  resetDecrypt()
  lockedToken.value = parsed.token
  mode.value = 'decrypt'
  return true
}

function consumeIncomingIfAny(): boolean {
  const incoming = pendingShare.consume()
  if (!incoming) return false
  return handleIncomingRaw(incoming, 'link')
}

watch(open, (isOpen) => {
  if (!isOpen) {
    resetShare()
    resetDecrypt()
    replacingCurrent.value = false
    return
  }
  fromStatus.value = cloud.on
  if (consumeIncomingIfAny()) return
  resetShare()
  resetDecrypt()
  replacingCurrent.value = false
  keyAgain.value = false
  mode.value = cloud.on ? 'status' : 'form'
  if (mode.value === 'form') fill()
}, { immediate: true })

watch(() => cloud.on, (on) => {
  if (!open.value || on) return
  if (mode.value === 'status' || mode.value === 'share') {
    resetShare()
    fromStatus.value = false
    mode.value = 'form'
    fill()
  }
})

watch(() => pendingShare.pendingToken.value, (token) => {
  if (token && open.value) consumeIncomingIfAny()
})

/** Accepts cerulean-sync: / #sync= links, or «бакет ID секрет» pasted whole into any field */
function onField(field: 'bucket' | 'keyId' | 'secret', v: string) {
  if (handleIncomingRaw(v, 'paste')) return
  const parts = v.trim().split(/\s+/)
  if (parts.length === 3) [bucket.value, keyId.value, secret.value] = parts as [string, string, string]
  else ({ bucket, keyId, secret })[field].value = v
  answer.value = null
}
watch([endpoint, region], () => {
  answer.value = null
})

async function pasteFromClipboard() {
  if (typeof navigator !== 'undefined' && navigator.clipboard?.readText) {
    try {
      const text = (await navigator.clipboard.readText()).trim()
      if (text) {
        if (handleIncomingRaw(text, 'paste')) return
        const parts = text.split(/\s+/)
        if (parts.length === 3) {
          onField('bucket', text)
          notify('Данные подключения подставлены', undefined, 2500)
          return
        }
        notify('В буфере обмена нет строки подключения Cerulean', undefined, 3000)
        return
      }
    } catch {
      // Fall back to inline input when browser blocks clipboard read
    }
  }
  pasteOpen.value = true
}

function applyPasteDraft() {
  const raw = pasteDraft.value.trim()
  if (!raw) return
  if (handleIncomingRaw(raw, 'paste')) return
  const parts = raw.split(/\s+/)
  if (parts.length === 3) {
    onField('bucket', raw)
    pasteOpen.value = false
    pasteDraft.value = ''
    notify('Данные подключения подставлены', undefined, 2500)
    return
  }
  notify('Не удалось распознать строку подключения', undefined, 3000)
}

async function submitDecrypt() {
  if (!lockedToken.value || !decryptPass.value.trim() || decrypting.value) return
  const ticket = ++decryptSeq
  decrypting.value = true
  decryptError.value = null
  try {
    const cfg = await decryptSyncToken(lockedToken.value, decryptPass.value)
    if (ticket !== decryptSeq || !open.value) return
    resetDecrypt()
    applyImportedConfig(cfg, 'Расшифровано — нажмите «Подключить»')
  } catch (err) {
    if (ticket !== decryptSeq || !open.value) return
    decryptError.value = err instanceof SyncShareError ? err.message : 'Неверный пароль или повреждённая строка подключения'
  } finally {
    if (ticket === decryptSeq) decrypting.value = false
  }
}

const complete = computed(() => !!(bucket.value.trim() && keyId.value.trim() && secret.value.trim()))
/** The bucket's name keeps its hyphens unbroken in a sentence */
const bucketShown = (name: string) => name.trim().replace(/-/g, '‑')

async function connect() {
  if (!complete.value || checking.value) return
  checking.value = true
  try {
    const r = await cloud.connect({ bucket: bucket.value, keyId: keyId.value, secret: secret.value, endpoint: endpoint.value, region: region.value })
    if (!r.ok) {
      answer.value = r.reason
      return
    }
    replacingCurrent.value = false
    open.value = false
    notify(r.text)
  } finally {
    checking.value = false
  }
}

// ---------- connected & sharing ----------

const state = computed(() => cloud.state(now.value))
const masked = computed(() => `••••••••${cloud.meta?.secret.slice(-4) ?? ''}`)
const syncing = ref(false)
const shareOrigin = computed(() => typeof window !== 'undefined' ? window.location.origin : '')
const shareLink = computed(() => shareToken.value && shareOrigin.value ? formatSyncLink(shareToken.value, shareOrigin.value) : '')
const shareString = computed(() => shareToken.value ? formatSyncString(shareToken.value) : '')
const shareReady = computed(() => Boolean(shareToken.value && !shareBusy.value))

async function rebuildShare() {
  const m = cloud.meta
  if (!m || mode.value !== 'share') return
  const pass = shareProtected.value ? sharePass.value.trim() : ''
  if (shareProtected.value && !pass) {
    shareJobId++
    shareToken.value = ''
    shareQr.value = null
    shareError.value = null
    shareBusy.value = false
    return
  }
  const job = ++shareJobId
  shareBusy.value = true
  shareError.value = null
  try {
    const [{ token }, qrMod] = await Promise.all([
      encodeSyncPayload(
        { bucket: m.bucket, keyId: m.keyId, secret: m.secret, endpoint: m.endpoint, region: m.region },
        pass || undefined
      ),
      import('~/utils/qr')
    ])
    if (job !== shareJobId) return
    shareToken.value = token
    try {
      const link = formatSyncLink(token, shareOrigin.value || 'https://cerulean.local')
      const matrix = qrMod.encodeQrMatrix(link)
      shareQr.value = qrMod.qrSvgPath(matrix)
    } catch {
      shareQr.value = null
      shareError.value = 'QR-код не поместился — скопируйте строку или ссылку ниже'
    }
  } catch {
    if (job !== shareJobId) return
    shareToken.value = ''
    shareQr.value = null
    shareError.value = 'Не удалось подготовить данные для переноса'
  } finally {
    if (job === shareJobId) shareBusy.value = false
  }
}

function scheduleShareRebuild(immediate = false) {
  clearTimeout(shareDebounce)
  shareJobId++
  shareError.value = null
  if (immediate) {
    void rebuildShare()
    return
  }
  shareBusy.value = true
  shareDebounce = setTimeout(() => void rebuildShare(), 260)
}

function openShare() {
  resetShare()
  mode.value = 'share'
  scheduleShareRebuild(true)
}

let ignoreNextPassWatch = false

watch(shareProtected, (on) => {
  if (mode.value !== 'share') return
  if (on && !sharePass.value.trim()) {
    ignoreNextPassWatch = true
    sharePass.value = generateSharePassphrase()
  }
  scheduleShareRebuild(true)
})

watch(sharePass, () => {
  if (ignoreNextPassWatch) {
    ignoreNextPassWatch = false
    return
  }
  if (mode.value !== 'share' || !shareProtected.value) return
  scheduleShareRebuild(false)
})

function regeneratePass() {
  ignoreNextPassWatch = true
  sharePass.value = generateSharePassphrase()
  if (shareProtected.value) scheduleShareRebuild(true)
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

async function syncNow() {
  syncing.value = true
  try {
    await cloud.now()
  } finally {
    syncing.value = false
  }
  now.value = Date.now()
}

/** A key that stopped working: the bucket and the key ID stay, only the secret is asked again (item 12) */
function rekey() {
  fill({ bucket: cloud.meta?.bucket, keyId: cloud.meta?.keyId })
  keyAgain.value = true
  mode.value = 'form'
}

/** A medium action (item 10): at once, and the notice takes it back */
function disconnect() {
  const undo = cloud.disconnect()
  open.value = false
  notify('Синхронизация выключена', { label: 'Отменить', run: undo })
}

const overlayTitle = computed(() => {
  if (mode.value === 'share') return 'Перенести на устройство'
  if (mode.value === 'scan') return 'Сканировать QR-код'
  if (mode.value === 'decrypt') return 'Пароль от подключения'
  return 'Синхронизация'
})

const overlayBack = computed<(() => void) | undefined>(() => {
  if (mode.value === 'share') {
    return () => {
      resetShare()
      mode.value = 'status'
    }
  }
  if (mode.value === 'scan') {
    return () => {
      mode.value = 'form'
    }
  }
  if (mode.value === 'decrypt') {
    return () => {
      resetDecrypt()
      mode.value = cloud.on ? 'status' : 'form'
    }
  }
  if (mode.value === 'form' && fromStatus.value && cloud.on) {
    return () => {
      replacingCurrent.value = false
      mode.value = 'status'
    }
  }
  return undefined
})

useBackLayer(() => !isDesktop.value && open.value && Boolean(overlayBack.value), () => {
  overlayBack.value?.()
}, 2)
useBackLayer(() => !isDesktop.value && open.value && fromStatus.value && cloud.on && (mode.value === 'scan' || mode.value === 'decrypt'), () => {
  overlayBack.value?.()
}, 3)

onBeforeUnmount(() => clearTimeout(shareDebounce))

defineExpose({ open: () => open.value = true })
</script>

<template>
  <AdaptiveOverlay
    v-model:open="open"
    :title="overlayTitle"
    :back="overlayBack"
    dialog
    windowed
    no-back-layer
  >
    <!-- Connect / Import form -->
    <form
      v-if="mode === 'form'"
      class="flex flex-col gap-2.5 px-2 pt-1 pb-2"
      novalidate
      data-sync-form
      @submit.prevent="connect"
    >
      <!-- Calm confirmation banner if an incoming share link targets a different bucket while connected -->
      <div
        v-if="replacingCurrent && cloud.meta"
        class="rounded-chip bg-warn-soft px-3 py-2 text-13 leading-snug text-default"
        role="status"
      >
        Сейчас подключён бакет «{{ bucketShown(cloud.meta.bucket) }}». Подключение заменит настройки синхронизации в этом браузере.
      </div>

      <!-- Quick transfer import: 1-tap paste or camera QR scan -->
      <div
        v-if="!keyAgain"
        class="grid grid-cols-2 gap-1.5 pb-0.5"
      >
        <button
          type="button"
          class="flex h-11 cursor-pointer items-center justify-center gap-1.5 rounded-chip bg-btn px-2.5 text-13 font-medium text-highlighted transition-colors hover:bg-btn-pressed active:bg-pressed lg:h-9.5"
          data-sync-paste-btn
          @click="pasteFromClipboard"
        >
          <UIcon
            name="i-lucide-clipboard-paste"
            class="size-4 shrink-0 text-toned"
          />
          <span class="truncate">Вставить строку</span>
        </button>
        <button
          type="button"
          class="flex h-11 cursor-pointer items-center justify-center gap-1.5 rounded-chip bg-btn px-2.5 text-13 font-medium text-highlighted transition-colors hover:bg-btn-pressed active:bg-pressed lg:h-9.5"
          data-sync-scan-btn
          @click="mode = 'scan'"
        >
          <UIcon
            name="i-lucide-scan-line"
            class="size-4 shrink-0 text-toned"
          />
          <span class="truncate">Сканировать QR</span>
        </button>
      </div>

      <!-- Fallback manual paste box if browser denied direct clipboard read -->
      <div
        v-if="pasteOpen"
        class="flex items-center gap-1.5 rounded-chip bg-card p-1.5"
      >
        <UInput
          v-model="pasteDraft"
          placeholder="cerulean-sync:v1… или ссылка"
          autocomplete="off"
          autocapitalize="off"
          spellcheck="false"
          autofocus
          size="md"
          class="min-w-0 flex-1"
          :ui="{ base: 'font-mono text-13 md:text-input' }"
          @keydown.enter.prevent="applyPasteDraft"
        />
        <UButton
          type="button"
          size="md"
          color="primary"
          variant="solid"
          class="h-11 lg:h-9 lg:text-xs"
          :disabled="!pasteDraft.trim()"
          @click="applyPasteDraft"
        >
          Вставить
        </UButton>
      </div>

      <div>
        <label class="block">
          <span class="block pb-1 text-caption text-toned">Бакет</span>
          <UInput
            :model-value="bucket"
            placeholder="cerulean"
            autocomplete="off"
            autocapitalize="off"
            spellcheck="false"
            :autofocus="!keyAgain && !pasteOpen"
            size="lg"
            class="w-full"
            :aria-invalid="answer === 'access'"
            :aria-describedby="answer === 'access' ? 'sync-bucket-err' : undefined"
            :ui="{ base: answer === 'access' ? 'ring-warn md:text-input' : 'md:text-input' }"
            data-sync-bucket
            @update:model-value="onField('bucket', String($event))"
          />
        </label>
        <span
          v-if="answer === 'access'"
          id="sync-bucket-err"
          class="mt-1 block text-13 text-warn-ink"
          role="alert"
        >У этого ключа нет доступа к бакету: нужна роль storage.editor</span>
      </div>
      <label class="block">
        <span class="block pb-1 text-caption text-toned">ID ключа</span>
        <UInput
          :model-value="keyId"
          placeholder="YCAJE…"
          autocomplete="off"
          autocapitalize="off"
          spellcheck="false"
          class="w-full"
          :aria-invalid="answer === 'key'"
          size="lg"
          :ui="{ base: answer === 'key' ? 'font-mono ring-warn md:text-input' : 'font-mono md:text-input' }"
          data-sync-key-id
          @update:model-value="onField('keyId', String($event))"
        />
      </label>
      <div>
        <label class="block">
          <span class="block pb-1 text-caption text-toned">Секретный ключ</span>
          <UInput
            :model-value="secret"
            :type="shown ? 'text' : 'password'"
            placeholder="YCP…"
            autocomplete="off"
            autocapitalize="off"
            spellcheck="false"
            enterkeyhint="done"
            :autofocus="keyAgain"
            size="lg"
            class="w-full"
            :aria-invalid="answer === 'key'"
            :aria-describedby="answer === 'key' ? 'sync-key-err' : undefined"
            :ui="{ base: answer === 'key' ? 'font-mono tracking-wide ring-warn md:text-input' : 'font-mono tracking-wide md:text-input' }"
            data-sync-secret
            @update:model-value="onField('secret', String($event))"
          >
            <template #trailing>
              <UButton
                :icon="shown ? 'i-lucide-eye-off' : 'i-lucide-eye'"
                variant="ghost"
                square
                size="sm"
                class="hit-44 relative"
                :aria-label="shown ? 'Скрыть ключ' : 'Показать ключ'"
                :title="isDesktop ? (shown ? 'Скрыть ключ' : 'Показать ключ') : undefined"
                :aria-pressed="shown"
                @click="shown = !shown"
              />
            </template>
          </UInput>
        </label>
        <span
          v-if="answer === 'key'"
          id="sync-key-err"
          class="mt-1 block text-13 text-warn-ink"
          role="alert"
        >Неверный ключ: ID или секрет не подходят</span>
      </div>
      <button
        v-if="!other"
        type="button"
        class="-mx-1 flex h-11 cursor-pointer items-center self-start rounded-item px-1.5 text-sm text-toned transition-colors hover:bg-hover hover:text-highlighted active:bg-pressed lg:h-9"
        :aria-expanded="false"
        @click="other = true"
      >
        Другой адрес
      </button>
      <template v-else>
        <label class="block">
          <span class="block pb-1 text-caption text-toned">Адрес</span>
          <UInput
            v-model="endpoint"
            inputmode="url"
            autocomplete="off"
            autocapitalize="off"
            spellcheck="false"
            size="lg"
            class="w-full"
            :ui="{ base: 'md:text-input' }"
          />
        </label>
        <label class="block">
          <span class="block pb-1 text-caption text-toned">Регион</span>
          <UInput
            v-model="region"
            autocomplete="off"
            autocapitalize="off"
            spellcheck="false"
            size="lg"
            class="w-full"
            :ui="{ base: 'md:text-input' }"
          />
        </label>
      </template>
      <!-- A browser cannot tell a missing bucket from a missing CORS rule: one note for both, in place of the hint -->
      <div
        v-if="answer === 'reach'"
        class="rounded-chip bg-warn-soft px-3 py-2.5 text-sm leading-normal text-default"
        role="alert"
        data-sync-reach
      >
        <b class="font-semibold text-warn-ink">Браузер не достучался до бакета «{{ bucketShown(bucket) }}».</b>
        Проверьте название и правило CORS в бакете: источники *, методы GET, PUT и HEAD, заголовки *, а среди открытых
        заголовков (Expose headers) ETag.
        <a
          :href="CORS_HELP"
          target="_blank"
          rel="noopener"
          class="text-accent-ink underline underline-offset-2"
        >Как настроить</a>
      </div>
      <p
        v-else-if="answer === 'offline'"
        class="text-13 leading-snug text-warn-ink"
        role="alert"
      >
        Нет сети: подключить получится, когда она появится.
      </p>
      <p
        v-else-if="answer === 'storage'"
        class="text-13 leading-snug text-warn-ink"
        role="alert"
      >
        Не удалось сохранить подключение на устройстве. Попробуйте ещё раз.
      </p>
      <p
        v-else
        class="text-13 leading-snug text-toned"
      >
        Бакету нужен доступ из браузера (CORS): <a
          :href="CORS_HELP"
          target="_blank"
          rel="noopener"
          class="text-accent-ink underline underline-offset-2"
        >как настроить</a>
      </p>
      <div class="flex items-center justify-end gap-2 pt-1">
        <UButton
          size="lg"
          @click="open = false"
        >
          Отмена
        </UButton>
        <UButton
          type="submit"
          color="primary"
          variant="solid"
          size="lg"
          :class="checking ? 'disabled:opacity-100' : 'disabled:bg-btn disabled:text-toned disabled:opacity-100'"
          :loading="checking"
          :disabled="!complete"
        >
          {{ checking ? 'Проверка…' : 'Подключить' }}
        </UButton>
      </div>
    </form>

    <!-- Camera QR scanner -->
    <QrScanner
      v-else-if="mode === 'scan'"
      @detected="raw => handleIncomingRaw(raw, 'scan')"
      @cancel="mode = 'form'"
    />

    <!-- Decrypt passphrase prompt for v1e. encrypted links/tokens -->
    <form
      v-else-if="mode === 'decrypt'"
      class="flex flex-col gap-3 px-2 pt-1 pb-2"
      data-sync-decrypt-form
      @submit.prevent="submitDecrypt"
    >
      <p class="text-sm leading-snug text-toned">
        Строка подключения защищена паролем (AES-256). Введите пароль, чтобы подставить настройки бакета.
      </p>
      <div>
        <label class="block">
          <span class="block pb-1 text-caption text-toned">Пароль</span>
          <UInput
            v-model="decryptPass"
            :type="decryptShown ? 'text' : 'password'"
            placeholder="xxxx-xxxx-xxxx"
            autocomplete="off"
            autocapitalize="off"
            spellcheck="false"
            autofocus
            size="lg"
            class="w-full"
            :aria-invalid="Boolean(decryptError)"
            :ui="{ base: decryptError ? 'font-mono ring-warn md:text-input' : 'font-mono md:text-input' }"
            data-sync-decrypt-input
          >
            <template #trailing>
              <UButton
                :icon="decryptShown ? 'i-lucide-eye-off' : 'i-lucide-eye'"
                variant="ghost"
                square
                size="sm"
                class="hit-44 relative"
                :aria-label="decryptShown ? 'Скрыть пароль' : 'Показать пароль'"
                :title="isDesktop ? (decryptShown ? 'Скрыть пароль' : 'Показать пароль') : undefined"
                @click="decryptShown = !decryptShown"
              />
            </template>
          </UInput>
        </label>
        <span
          v-if="decryptError"
          class="mt-1 block text-13 text-warn-ink"
          role="alert"
        >{{ decryptError }}</span>
      </div>
      <div class="flex items-center justify-end gap-2 pt-1">
        <UButton
          size="lg"
          @click="overlayBack?.()"
        >
          Назад
        </UButton>
        <UButton
          type="submit"
          color="primary"
          variant="solid"
          size="lg"
          :loading="decrypting"
          :disabled="!decryptPass.trim() || decrypting"
          data-sync-decrypt-submit
        >
          {{ decrypting ? 'Расшифровка…' : 'Расшифровать' }}
        </UButton>
      </div>
    </form>

    <!-- Share current S3 connection via QR code or connection string -->
    <div
      v-else-if="mode === 'share'"
      class="flex flex-col gap-3 px-2 pt-1 pb-2"
      data-sync-share-view
    >
      <div class="flex flex-col items-center gap-2">
        <div
          class="flex size-52 items-center justify-center rounded-card border border-line p-2.5 shadow-card dark:border-line2"
          :class="shareQr && !shareBusy ? 'bg-qr-bg' : 'bg-card'"
          data-sync-qr
        >
          <svg
            v-if="shareQr && !shareBusy"
            :viewBox="shareQr.viewBox"
            class="size-full"
            shape-rendering="crispEdges"
            role="img"
            aria-label="QR-код подключения к синхронизации"
          >
            <path
              :d="shareQr.d"
              class="fill-qr-fg"
            />
          </svg>
          <span
            v-else
            class="px-3 text-center text-xs leading-snug"
            :class="shareError ? 'text-warn-ink' : 'text-toned'"
            :role="shareError ? 'alert' : undefined"
          >
            {{ shareError || (shareProtected && !sharePass.trim() ? 'Введите пароль ниже' : 'Подготовка QR…') }}
          </span>
        </div>
        <span
          class="inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-xs font-medium"
          :class="shareProtected ? 'bg-accent-soft text-accent-ink' : 'bg-card text-toned'"
        >
          <UIcon
            :name="shareProtected ? 'i-lucide-lock' : 'i-lucide-smartphone'"
            class="size-3.5"
          />
          {{ shareProtected ? 'Зашифровано AES-256' : 'Без пароля · экран-в-экран' }}
        </span>
      </div>

      <!-- Optional passphrase encryption for sharing through messengers/chat -->
      <div class="flex flex-col gap-2 rounded-card bg-card px-3 py-2.5">
        <div class="flex items-center justify-between gap-3">
          <div class="min-w-0 flex-1">
            <span class="block text-sm font-medium text-highlighted">Защитить паролем</span>
            <span class="block text-xs text-toned">Если пересылаете строку через мессенджер</span>
          </div>
          <USwitch
            v-model="shareProtected"
            aria-label="Защитить паролем"
            data-sync-share-protect
          />
        </div>
        <div
          v-if="shareProtected"
          class="flex flex-col gap-1.5 pt-1"
        >
          <div class="flex items-center gap-1.5">
            <UInput
              v-model="sharePass"
              :type="sharePassShown ? 'text' : 'password'"
              placeholder="Свой пароль или код"
              autocomplete="off"
              autocapitalize="off"
              spellcheck="false"
              size="md"
              class="min-w-0 flex-1"
              :ui="{ base: 'font-mono md:text-input' }"
              data-sync-share-pass
            >
              <template #trailing>
                <UButton
                  :icon="sharePassShown ? 'i-lucide-eye-off' : 'i-lucide-eye'"
                  variant="ghost"
                  square
                  size="xs"
                  class="hit-44 relative"
                  :aria-label="sharePassShown ? 'Скрыть пароль' : 'Показать пароль'"
                  :title="isDesktop ? (sharePassShown ? 'Скрыть пароль' : 'Показать пароль') : undefined"
                  @click="sharePassShown = !sharePassShown"
                />
              </template>
            </UInput>
            <UButton
              icon="i-lucide-dices"
              variant="outline"
              square
              size="md"
              class="hit-y-44 relative"
              aria-label="Сгенерировать новый пароль"
              title="Сгенерировать новый пароль"
              @click="regeneratePass"
            />
            <UButton
              icon="i-lucide-copy"
              variant="outline"
              square
              size="md"
              class="hit-y-44 relative"
              :disabled="!sharePass.trim()"
              aria-label="Скопировать пароль"
              title="Скопировать пароль"
              @click="copyText(sharePass.trim(), 'Пароль скопирован')"
            />
          </div>
          <p class="text-xs leading-snug text-toned">
            Передайте пароль отдельно от строки подключения.
          </p>
        </div>
      </div>

      <!-- 1-tap copy actions -->
      <div class="grid grid-cols-2 gap-1.5">
        <button
          type="button"
          class="flex h-11 cursor-pointer items-center justify-center gap-1.5 rounded-chip bg-btn px-3 text-sm font-medium text-highlighted transition-colors hover:bg-btn-pressed active:bg-pressed disabled:cursor-default disabled:opacity-45 lg:h-10"
          :disabled="!shareReady"
          data-sync-copy-token
          @click="copyText(shareString, 'Строка подключения скопирована')"
        >
          <UIcon
            name="i-lucide-copy"
            class="size-4 shrink-0 text-toned"
          />
          <span class="truncate">Строка</span>
        </button>
        <button
          type="button"
          class="flex h-11 cursor-pointer items-center justify-center gap-1.5 rounded-chip bg-btn px-3 text-sm font-medium text-highlighted transition-colors hover:bg-btn-pressed active:bg-pressed disabled:cursor-default disabled:opacity-45 lg:h-10"
          :disabled="!shareReady"
          data-sync-copy-link
          @click="copyText(shareLink, 'Ссылка подключения скопирована')"
        >
          <UIcon
            name="i-lucide-link"
            class="size-4 shrink-0 text-toned"
          />
          <span class="truncate">Ссылка</span>
        </button>
      </div>

      <p class="text-xs leading-snug text-toned">
        {{ shareProtected
          ? 'На новом устройстве наведите камеру на QR-код или вставьте строку в «Синхронизация» — потребуется ввести этот пароль.'
          : 'QR-код и строка содержат ключ доступа к бакету. Используйте без пароля только напрямую с экрана на экран.' }}
      </p>
    </div>

    <!-- Connected status view -->
    <div
      v-else
      class="flex flex-col px-2 pt-1 pb-2"
      data-sync-on
    >
      <div
        v-if="cloud.meta?.newer"
        class="rounded-chip bg-warn-soft px-3 py-2.5 text-sm leading-normal text-default"
        role="status"
      >
        <b class="font-semibold text-warn-ink">Бакет записан новой версией Cerulean.</b>
        Эта версия только читает его, правки остаются на устройстве. Обновите приложение.
      </div>
      <p
        v-else
        class="flex items-start gap-2 text-sm leading-5"
        :class="state.warn ? 'text-warn-ink' : 'text-default'"
        role="status"
        data-sync-state
      >
        <span
          v-if="state.warn"
          class="mt-1.5 size-2 shrink-0 rounded-full bg-warn"
          aria-hidden="true"
        />{{ state.text }}
      </p>
      <dl class="mt-3 border-t border-line text-sm">
        <div class="flex justify-between gap-3 border-b border-line py-2.5">
          <dt class="shrink-0 text-toned">
            Бакет
          </dt>
          <dd class="min-w-0 truncate text-highlighted">
            {{ cloud.meta?.bucket }}
          </dd>
        </div>
        <div class="flex justify-between gap-3 border-b border-line py-2.5">
          <dt class="shrink-0 text-toned">
            ID ключа
          </dt>
          <dd class="min-w-0 truncate font-mono text-13 text-highlighted">
            {{ cloud.meta?.keyId }}
          </dd>
        </div>
        <div class="flex justify-between gap-3 border-b border-line py-2.5">
          <dt class="shrink-0 text-toned">
            Секретный ключ
          </dt>
          <dd
            class="min-w-0 truncate font-mono text-13 text-highlighted"
            data-sync-masked
          >
            {{ masked }}
          </dd>
        </div>
      </dl>
      <div class="mt-1.5 flex flex-col">
        <button
          type="button"
          class="flex h-11 w-full cursor-pointer items-center gap-2.5 rounded-item px-1 text-left text-sm font-medium text-highlighted transition-colors hover:bg-hover active:bg-pressed"
          data-sync-share-btn
          @click="openShare"
        >
          <UIcon
            name="i-lucide-qr-code"
            class="size-4.5 shrink-0 text-toned"
          />
          <span class="min-w-0 flex-1 truncate">Перенести на другое устройство</span>
          <UIcon
            name="i-lucide-chevron-right"
            class="size-4 shrink-0 text-dimmed"
          />
        </button>
        <button
          v-if="cloud.meta?.error"
          type="button"
          class="flex h-11 w-full cursor-pointer items-center rounded-item px-1 text-left text-sm text-accent-ink transition-colors hover:bg-hover active:bg-pressed"
          @click="rekey"
        >
          Ввести ключ заново
        </button>
        <button
          v-else-if="!cloud.meta?.newer"
          type="button"
          class="flex h-11 w-full cursor-pointer items-center gap-2 rounded-item px-1 text-left text-sm text-accent-ink transition-colors hover:bg-hover active:bg-pressed disabled:cursor-default disabled:opacity-60"
          :disabled="syncing || !cloud.online"
          @click="syncNow"
        >
          Синхронизировать сейчас
        </button>
        <button
          type="button"
          class="flex h-11 w-full cursor-pointer items-center rounded-item px-1 text-left text-sm text-warn-ink transition-colors hover:bg-hover active:bg-pressed"
          @click="disconnect"
        >
          Отключить
        </button>
      </div>
      <div class="flex justify-end pt-3">
        <UButton
          color="primary"
          variant="solid"
          size="lg"
          @click="open = false"
        >
          Готово
        </UButton>
      </div>
    </div>
  </AdaptiveOverlay>
</template>
