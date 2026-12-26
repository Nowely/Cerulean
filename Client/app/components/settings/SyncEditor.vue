<script setup lang="ts">
// «Синхронизация» (sync delta, items 5–12, 14 + context sharing via QR / #sync= link / obfuscated token):
// Coordinates ?sync URL state, Back-layer stack, connected status view, and delegates connect form,
// QR share panel, camera scanner, and passphrase decryption to focused child components.
import { computed, defineAsyncComponent, ref, watch } from 'vue'
import { useRoute, useRouter } from '#imports'
import { useCloudStore } from '~/stores/cloud'
import { useNotify } from '~/composables/useNotify'
import { useNow } from '~/composables/useNow'
import { useScreen } from '~/composables/useScreen'
import { useBackLayer } from '~/composables/useBackLayer'
import { usePendingSyncShare } from '~/composables/usePendingSyncShare'
import type { S3Config } from '~/domain/s3'
import { parseSyncInput } from '~/domain/syncShare'
import AdaptiveOverlay from '../overlay/AdaptiveOverlay.vue'
import SyncConnectForm, { type SyncFormSeed } from './SyncConnectForm.vue'
import SyncDecryptForm from './SyncDecryptForm.vue'
import SyncSharePanel from './SyncSharePanel.vue'

const QrScanner = defineAsyncComponent(() => import('./QrScanner.vue'))

type PanelMode = 'form' | 'status' | 'share' | 'scan' | 'decrypt'

const cloud = useCloudStore()
const notify = useNotify()
const route = useRoute()
const router = useRouter()
const now = useNow()
const { isDesktop } = useScreen()
const pendingShare = usePendingSyncShare()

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
let seedSeq = 0
const formSeed = ref<SyncFormSeed>({ seq: 0, keyAgain: false, replacingCurrent: false })
const lockedToken = ref<string | null>(null)

function seedForm(opts: { config?: Partial<S3Config>, keyAgain?: boolean, replacingCurrent?: boolean } = {}) {
  formSeed.value = {
    seq: ++seedSeq,
    config: opts.config,
    keyAgain: Boolean(opts.keyAgain),
    replacingCurrent: Boolean(opts.replacingCurrent)
  }
}

function openDecrypt(token: string) {
  lockedToken.value = token
  mode.value = 'decrypt'
}

function applyImportedConfig(cfg: S3Config, note = 'Данные подключения подставлены') {
  lockedToken.value = null
  seedForm({
    config: cfg,
    keyAgain: false,
    replacingCurrent: Boolean(cloud.on && cloud.meta?.bucket !== cfg.bucket)
  })
  mode.value = 'form'
  notify(note, undefined, 2500)
}

function handleIncomingRaw(raw: string, source: 'link' | 'scan'): boolean {
  const parsed = parseSyncInput(raw)
  if (!parsed) return false
  if (parsed.kind === 'plain') {
    applyImportedConfig(
      parsed.config,
      source === 'scan' ? 'QR-код считан — проверьте и нажмите «Подключить»' : 'Данные подключения подставлены'
    )
    return true
  }
  openDecrypt(parsed.token)
  return true
}

function consumeIncomingIfAny(): boolean {
  const incoming = pendingShare.consume()
  if (!incoming) return false
  return handleIncomingRaw(incoming, 'link')
}

watch(open, (isOpen) => {
  if (!isOpen) {
    lockedToken.value = null
    return
  }
  fromStatus.value = cloud.on
  if (consumeIncomingIfAny()) return
  lockedToken.value = null
  mode.value = cloud.on ? 'status' : 'form'
  if (mode.value === 'form') seedForm()
}, { immediate: true })

watch(() => cloud.on, (on) => {
  if (!open.value || on) return
  if (mode.value === 'status' || mode.value === 'share') {
    fromStatus.value = false
    mode.value = 'form'
    seedForm()
  }
})

watch(() => pendingShare.pendingToken.value, (token) => {
  if (token && open.value) consumeIncomingIfAny()
})

function onConnected(text: string) {
  open.value = false
  notify(text)
}

// ---------- connected status ----------

const state = computed(() => cloud.state(now.value))
const masked = computed(() => `••••••••${cloud.meta?.secret.slice(-4) ?? ''}`)
const syncing = ref(false)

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
  seedForm({
    config: { bucket: cloud.meta?.bucket, keyId: cloud.meta?.keyId },
    keyAgain: true,
    replacingCurrent: false
  })
  mode.value = 'form'
}

const connectionChanged = () => notify('Подключение изменилось. Проверьте настройки')
async function disconnect() {
  const connection = cloud.meta
  try {
    const restore = await cloud.disconnect()
    if (!restore) return connectionChanged()
    open.value = false
    const undo = async () => {
      try {
        if (!await restore()) connectionChanged()
      } catch {
        notify('Не удалось вернуть подключение', { label: 'Повторить', run: undo })
      }
    }
    notify('Синхронизация выключена', { label: 'Отменить', run: undo })
  } catch {
    notify('Не удалось выключить синхронизацию', {
      label: 'Повторить',
      run: () => cloud.meta === connection ? disconnect() : connectionChanged()
    })
  }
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
      lockedToken.value = null
      mode.value = cloud.on ? 'status' : 'form'
    }
  }
  if (mode.value === 'form' && fromStatus.value && cloud.on) {
    return () => {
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
    <!-- Connect / Import form (kept mounted across scan/decrypt so typed fields survive Back/Cancel) -->
    <SyncConnectForm
      v-if="mode === 'form' || mode === 'scan' || mode === 'decrypt'"
      v-show="mode === 'form'"
      :seed="formSeed"
      @scan="mode = 'scan'"
      @locked="openDecrypt"
      @connected="onConnected"
      @cancel="open = false"
    />

    <!-- Camera QR scanner -->
    <QrScanner
      v-if="mode === 'scan'"
      @detected="raw => handleIncomingRaw(raw, 'scan')"
      @cancel="mode = 'form'"
    />

    <!-- Decrypt passphrase prompt for v1e. encrypted links/tokens -->
    <SyncDecryptForm
      v-if="mode === 'decrypt' && lockedToken"
      :key="lockedToken"
      :token="lockedToken"
      @decrypted="cfg => applyImportedConfig(cfg, 'Расшифровано — нажмите «Подключить»')"
      @back="overlayBack?.()"
    />

    <!-- Share current S3 connection via QR code or connection string -->
    <SyncSharePanel
      v-if="mode === 'share' && cloud.meta"
      :meta="cloud.meta"
    />

    <!-- Connected status view -->
    <div
      v-if="mode === 'status' && cloud.meta"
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
          @click="mode = 'share'"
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
          :disabled="syncing || !cloud.online || cloud.disconnecting"
          @click="syncNow"
        >
          Синхронизировать сейчас
        </button>
        <button
          type="button"
          class="flex h-11 w-full cursor-pointer items-center rounded-item px-1 text-left text-sm text-warn-ink transition-colors hover:bg-hover active:bg-pressed"
          :disabled="cloud.disconnecting"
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
