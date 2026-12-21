<script setup lang="ts">
// S3 bucket connection & quick-import form inside SyncEditor: supports manual entry, 3-token paste,
// cerulean-sync: / #sync= links, clipboard import with inline fallback, and camera QR launch.
import { computed, ref, watch } from 'vue'
import { useCloudStore, type ConnectFail } from '~/stores/cloud'
import { useNotify } from '~/composables/useNotify'
import { useScreen } from '~/composables/useScreen'
import { YANDEX, type S3Config } from '~/domain/s3'
import { isCustomS3Endpoint, parseSyncInput } from '~/domain/syncShare'

export interface SyncFormSeed {
  seq: number
  config?: Partial<S3Config>
  keyAgain: boolean
  replacingCurrent: boolean
}

const props = defineProps<{
  seed: SyncFormSeed
}>()

const emit = defineEmits<{
  scan: []
  locked: [token: string]
  connected: [text: string]
  cancel: []
}>()

const cloud = useCloudStore()
const notify = useNotify()
const { isDesktop } = useScreen()

/** Yandex Object Storage's page on CORS: where the bucket's rule is set */
const CORS_HELP = 'https://yandex.cloud/ru/docs/storage/operations/buckets/cors'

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

watch(() => props.seed.seq, () => {
  fill(props.seed.config)
  keyAgain.value = props.seed.keyAgain
  replacingCurrent.value = props.seed.replacingCurrent
}, { immediate: true })

watch([endpoint, region], () => {
  answer.value = null
})

function handlePasteRaw(raw: string): boolean {
  const parsed = parseSyncInput(raw)
  if (!parsed) return false
  if (parsed.kind === 'plain') {
    replacingCurrent.value = Boolean(cloud.on && cloud.meta?.bucket !== parsed.config.bucket)
    fill(parsed.config)
    keyAgain.value = false
    notify('Данные подключения подставлены', undefined, 2500)
    return true
  }
  emit('locked', parsed.token)
  return true
}

/** Accepts cerulean-sync: / #sync= links, or «бакет ID секрет» pasted whole into any field */
function onField(field: 'bucket' | 'keyId' | 'secret', v: string) {
  if (handlePasteRaw(v)) return
  const parts = v.trim().split(/\s+/)
  if (parts.length === 3) [bucket.value, keyId.value, secret.value] = parts as [string, string, string]
  else ({ bucket, keyId, secret })[field].value = v
  answer.value = null
}

async function pasteFromClipboard() {
  if (typeof navigator !== 'undefined' && navigator.clipboard?.readText) {
    try {
      const text = (await navigator.clipboard.readText()).trim()
      if (text) {
        if (handlePasteRaw(text)) return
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
  if (handlePasteRaw(raw)) return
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
    emit('connected', r.text)
  } finally {
    checking.value = false
  }
}
</script>

<template>
  <form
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
        @click="emit('scan')"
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
        @click="emit('cancel')"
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
</template>
