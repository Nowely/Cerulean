<script setup lang="ts">
// Settings sheet/dialog for configuring the user's default dedicated Shared S3 bucket.
// Probes read/write/CORS access before saving, warns if matching the personal sync bucket,
// and syncs across the user's own devices via personal S3 (never exported in manual JSON backups).
import { computed, ref, watch } from 'vue'
import { YANDEX, type S3Config } from '~/domain/s3'
import { isCustomS3Endpoint } from '~/domain/syncShare'
import { ShareTransportError, type ShareTransportErrorReason } from '~/domain/shareTransport'
import { useShareStore } from '~/stores/share'
import { useCloudStore } from '~/stores/cloud'
import { useNotify } from '~/composables/useNotify'
import { useScreen } from '~/composables/useScreen'
import { useBackLayer } from '~/composables/useBackLayer'
import AdaptiveOverlay from '../overlay/AdaptiveOverlay.vue'

const CORS_HELP = 'https://yandex.cloud/ru/docs/storage/operations/buckets/cors'

const share = useShareStore()
const cloud = useCloudStore()
const notify = useNotify()
const { isDesktop } = useScreen()

const open = ref(false)
const mode = ref<'status' | 'form'>('form')
const fromStatus = ref(false)

const bucket = ref('')
const keyId = ref('')
const secret = ref('')
const shown = ref(false)
const other = ref(false)
const endpoint = ref<string>(YANDEX.endpoint)
const region = ref<string>(YANDEX.region)
const checking = ref(false)
const failReason = ref<ShareTransportErrorReason | null>(null)
let checkSeq = 0

const saved = computed(() => share.defaultS3)
const masked = computed(() => `••••••••${saved.value?.secret.slice(-4) ?? ''}`)
const bucketShown = (name: string) => name.trim().replace(/-/g, '\u2011')
const complete = computed(() => Boolean(bucket.value.trim() && keyId.value.trim() && secret.value.trim()))
const sameAsPersonal = computed(() => {
  const personal = cloud.meta?.bucket.trim().toLowerCase()
  const next = bucket.value.trim().toLowerCase()
  return Boolean(personal && next && personal === next)
})

function fill(cfg?: S3Config | null) {
  bucket.value = cfg?.bucket ?? ''
  keyId.value = cfg?.keyId ?? ''
  secret.value = cfg?.secret ?? ''
  shown.value = false
  endpoint.value = cfg?.endpoint || YANDEX.endpoint
  region.value = cfg?.region || YANDEX.region
  other.value = isCustomS3Endpoint({ endpoint: endpoint.value, region: region.value })
  failReason.value = null
}

function show() {
  checkSeq++
  checking.value = false
  fromStatus.value = Boolean(saved.value)
  mode.value = saved.value ? 'status' : 'form'
  fill(saved.value)
  open.value = true
}

watch(open, (on) => {
  if (!on) {
    checkSeq++
    checking.value = false
    failReason.value = null
  }
})

watch(saved, (cfg) => {
  if (!open.value || cfg || mode.value !== 'status') return
  fromStatus.value = false
  mode.value = 'form'
  fill(null)
})

/** Supports pasting «бакет ID секрет» whole into any field, matching SyncConnectForm */
function onField(field: 'bucket' | 'keyId' | 'secret', v: string) {
  const parts = v.trim().split(/\s+/)
  if (parts.length === 3) [bucket.value, keyId.value, secret.value] = parts as [string, string, string]
  else ({ bucket, keyId, secret })[field].value = v
  failReason.value = null
}

watch([endpoint, region], () => {
  failReason.value = null
})

function editCurrent() {
  fill(saved.value)
  fromStatus.value = true
  mode.value = 'form'
}

async function save() {
  if (!complete.value || checking.value) return
  const ticket = ++checkSeq
  checking.value = true
  failReason.value = null
  try {
    const cfg: S3Config = {
      bucket: bucket.value.trim(),
      keyId: keyId.value.trim(),
      secret: secret.value.trim(),
      endpoint: other.value ? (endpoint.value.trim() || YANDEX.endpoint) : YANDEX.endpoint,
      region: other.value ? (region.value.trim() || YANDEX.region) : YANDEX.region
    }
    const stored = await share.saveDefaultS3(cfg)
    if (ticket !== checkSeq || !open.value) return
    open.value = false
    notify(`Общий бакет «${bucketShown(stored.bucket)}» сохранён`, undefined, 3000)
  } catch (err) {
    if (ticket !== checkSeq || !open.value) return
    failReason.value = err instanceof ShareTransportError ? err.reason : 'reach'
  } finally {
    if (ticket === checkSeq) checking.value = false
  }
}

function remove() {
  const undo = share.clearDefaultS3()
  open.value = false
  notify('Общий S3-бакет убран', { label: 'Отменить', run: undo })
}

function backToStatus() {
  if (checking.value) return
  mode.value = 'status'
  failReason.value = null
}

const canGoBackToStatus = computed(() => mode.value === 'form' && fromStatus.value && Boolean(saved.value))
const overlayBack = computed<(() => void) | undefined>(() => canGoBackToStatus.value ? backToStatus : undefined)

useBackLayer(() => !isDesktop.value && open.value && canGoBackToStatus.value, backToStatus, 2)

defineExpose({ open: show })
</script>

<template>
  <AdaptiveOverlay
    v-model:open="open"
    title="Общий S3-бакет"
    :back="overlayBack"
    :keep-open="checking"
    dialog
    windowed
  >
    <!-- Connected status view -->
    <div
      v-if="mode === 'status' && saved"
      class="flex flex-col px-2 pt-1 pb-2"
      data-share-bucket-status
    >
      <p class="text-sm leading-5 text-default">
        Используется по умолчанию для совместных страниц через свой S3.
        {{ cloud.on ? 'Подхватится и на других ваших устройствах через личную синхронизацию.' : 'В ручную JSON-копию ключ не попадает.' }}
      </p>
      <dl class="mt-3 border-t border-line text-sm">
        <div class="flex justify-between gap-3 border-b border-line py-2.5">
          <dt class="shrink-0 text-toned">
            Бакет
          </dt>
          <dd class="min-w-0 truncate text-highlighted">
            {{ saved.bucket }}
          </dd>
        </div>
        <div class="flex justify-between gap-3 border-b border-line py-2.5">
          <dt class="shrink-0 text-toned">
            ID ключа
          </dt>
          <dd class="min-w-0 truncate font-mono text-13 text-highlighted">
            {{ saved.keyId }}
          </dd>
        </div>
        <div class="flex justify-between gap-3 border-b border-line py-2.5">
          <dt class="shrink-0 text-toned">
            Секретный ключ
          </dt>
          <dd
            class="min-w-0 truncate font-mono text-13 text-highlighted"
            data-share-bucket-masked
          >
            {{ masked }}
          </dd>
        </div>
        <div
          v-if="isCustomS3Endpoint(saved)"
          class="flex justify-between gap-3 border-b border-line py-2.5"
        >
          <dt class="shrink-0 text-toned">
            Адрес
          </dt>
          <dd class="min-w-0 truncate text-13 text-highlighted">
            {{ saved.endpoint }} · {{ saved.region }}
          </dd>
        </div>
      </dl>
      <div class="mt-1.5 flex flex-col">
        <button
          type="button"
          class="flex h-11 w-full cursor-pointer items-center rounded-item px-1 text-left text-sm text-accent-ink transition-colors hover:bg-hover active:bg-pressed"
          data-share-bucket-edit
          @click="editCurrent"
        >
          Изменить бакет или ключ
        </button>
        <button
          type="button"
          class="flex h-11 w-full cursor-pointer items-center rounded-item px-1 text-left text-sm text-warn-ink transition-colors hover:bg-hover active:bg-pressed"
          data-share-bucket-remove
          @click="remove"
        >
          Убрать общий бакет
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

    <!-- Setup / Edit form -->
    <form
      v-else
      class="flex flex-col gap-2.5 px-2 pt-1 pb-2"
      novalidate
      data-share-bucket-form
      @submit.prevent="save"
    >
      <div
        class="rounded-chip bg-warn-soft px-3 py-2 text-13 leading-snug text-default"
        :role="sameAsPersonal ? 'alert' : 'note'"
      >
        <template v-if="sameAsPersonal">
          <b class="font-semibold text-warn-ink">Это ваш личный бакет синхронизации.</b>
          Ключ от общего бакета передаётся участникам по ссылке — лучше завести отдельный бакет.
        </template>
        <template v-else>
          Используйте отдельный бакет и ключ для совместных страниц — не указывайте ключ от вашей личной синхронизации.
        </template>
      </div>

      <label class="block">
        <span class="block pb-1 text-caption text-toned">Бакет</span>
        <UInput
          :model-value="bucket"
          placeholder="cerulean-shared"
          autocomplete="off"
          autocapitalize="off"
          spellcheck="false"
          autofocus
          size="lg"
          class="w-full"
          :ui="{ base: failReason === 'auth' ? 'ring-warn md:text-input' : 'md:text-input' }"
          data-share-bucket-name
          @update:model-value="onField('bucket', String($event))"
        />
      </label>

      <label class="block">
        <span class="block pb-1 text-caption text-toned">ID ключа</span>
        <UInput
          :model-value="keyId"
          placeholder="YCAJE…"
          autocomplete="off"
          autocapitalize="off"
          spellcheck="false"
          size="lg"
          class="w-full"
          :ui="{ base: failReason === 'auth' ? 'font-mono ring-warn md:text-input' : 'font-mono md:text-input' }"
          data-share-bucket-key
          @update:model-value="onField('keyId', String($event))"
        />
      </label>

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
          size="lg"
          class="w-full"
          :ui="{ base: failReason === 'auth' ? 'font-mono tracking-wide ring-warn md:text-input' : 'font-mono tracking-wide md:text-input' }"
          data-share-bucket-secret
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

      <button
        v-if="!other"
        type="button"
        class="-mx-1 flex h-11 cursor-pointer items-center self-start rounded-item px-1.5 text-sm text-toned transition-colors hover:bg-hover hover:text-highlighted active:bg-pressed lg:h-9"
        :aria-expanded="false"
        @click="other = true"
      >
        Другой адрес (по умолчанию Яндекс)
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

      <div
        v-if="failReason === 'reach'"
        class="rounded-chip bg-warn-soft px-3 py-2.5 text-sm leading-normal text-default"
        role="alert"
      >
        <b class="font-semibold text-warn-ink">Браузер не достучался до бакета «{{ bucketShown(bucket) }}».</b>
        Проверьте название и правило CORS: источники *, методы GET, PUT и HEAD, заголовки *, Expose headers: ETag.
        <a
          :href="CORS_HELP"
          target="_blank"
          rel="noopener"
          class="text-accent-ink underline underline-offset-2"
        >Как настроить</a>
      </div>
      <p
        v-else-if="failReason === 'auth'"
        class="text-13 leading-snug text-warn-ink"
        role="alert"
      >
        Неверный ключ или нет доступа к бакету: нужна роль storage.editor.
      </p>
      <p
        v-else-if="failReason === 'offline'"
        class="text-13 leading-snug text-warn-ink"
        role="alert"
      >
        Нет сети: проверить и сохранить бакет получится, когда она появится.
      </p>
      <p
        v-else-if="failReason"
        class="text-13 leading-snug text-warn-ink"
        role="alert"
      >
        Не удалось подключиться к бакету. Проверьте параметры и попробуйте ещё раз.
      </p>

      <p class="text-xs leading-snug text-toned">
        Можно вставить «бакет ID секрет» одной строкой в любое поле.
        {{ cloud.on ? 'Настройка подхватится и на других ваших устройствах.' : '' }}
      </p>

      <UButton
        type="submit"
        color="primary"
        variant="solid"
        size="lg"
        block
        :disabled="!complete || checking"
        :loading="checking"
        data-share-bucket-save
      >
        Проверить и сохранить
      </UButton>
    </form>
  </AdaptiveOverlay>
</template>
