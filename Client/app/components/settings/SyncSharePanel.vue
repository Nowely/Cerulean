<script setup lang="ts">
// Share current S3 sync connection via screen-to-screen QR code, copyable string, or AES-256-GCM encrypted link.
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { useNotify } from '~/composables/useNotify'
import { useScreen } from '~/composables/useScreen'
import type { S3Config } from '~/domain/s3'
import { encodeSyncPayload, formatSyncLink, formatSyncString, generateSharePassphrase } from '~/domain/syncShare'

const props = defineProps<{
  meta: S3Config
}>()

const notify = useNotify()
const { isDesktop } = useScreen()

const shareProtected = ref(false)
const sharePass = ref('')
const sharePassShown = ref(true)
const shareBusy = ref(false)
const shareToken = ref('')
const shareQr = ref<{ viewBox: string, d: string } | null>(null)
const shareError = ref<string | null>(null)
let shareDebounce: ReturnType<typeof setTimeout> | undefined
let shareJobId = 0

const shareOrigin = computed(() => typeof window !== 'undefined' ? window.location.origin : '')
const shareLink = computed(() => shareToken.value && shareOrigin.value ? formatSyncLink(shareToken.value, shareOrigin.value) : '')
const shareString = computed(() => shareToken.value ? formatSyncString(shareToken.value) : '')
const shareReady = computed(() => Boolean(shareToken.value && !shareBusy.value))

async function rebuildShare() {
  const m = props.meta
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

watch(
  [
    () => props.meta.bucket,
    () => props.meta.keyId,
    () => props.meta.secret,
    () => props.meta.endpoint,
    () => props.meta.region
  ],
  () => scheduleShareRebuild(true),
  { immediate: true }
)

let ignoreNextPassWatch = false

watch(shareProtected, (on) => {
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
  if (!shareProtected.value) return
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

onBeforeUnmount(() => {
  clearTimeout(shareDebounce)
  shareJobId++
})
</script>

<template>
  <div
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
</template>
