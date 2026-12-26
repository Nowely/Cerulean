<script setup lang="ts">
// Данные section of Настройки: S3 sync, persistent storage request, backup export/import,
// trash link, full wipe, and their hidden file input / modal sheets (rendered as siblings after </section>).
import { computed, onMounted, ref, shallowRef, useTemplateRef } from 'vue'
import { useRoute, useRouter } from '#imports'
import { useDataStore } from '~/stores/data'
import { useCloudStore } from '~/stores/cloud'
import { useShareStore } from '~/stores/share'
import { useUiStore } from '~/stores/ui'
import { useScreen } from '~/composables/useScreen'
import { useNotify } from '~/composables/useNotify'
import { useNow } from '~/composables/useNow'
import { measure, parseSnapshot, sizeText, type Snapshot } from '~/domain/export'
import { formatDate } from '~/domain/dates'
import CopyMenu from './CopyMenu.vue'
import SettingRow from './SettingRow.vue'
import SyncEditor from './SyncEditor.vue'
import ShareBucketEditor from './ShareBucketEditor.vue'
import ImportSheet from './ImportSheet.vue'

defineOptions({ inheritAttrs: false })

const data = useDataStore()
const cloud = useCloudStore()
const share = useShareStore()
const ui = useUiStore()
const router = useRouter()
const route = useRoute()
const notify = useNotify()
const now = useNow()
const { isDesktop } = useScreen()

const syncEditor = useTemplateRef<InstanceType<typeof SyncEditor>>('syncEditor')
const shareBucketEditor = useTemplateRef<InstanceType<typeof ShareBucketEditor>>('shareBucketEditor')
const importSheet = useTemplateRef<InstanceType<typeof ImportSheet>>('importSheet')
const fileInput = useTemplateRef<HTMLInputElement>('fileInput')
const dataSection = useTemplateRef<HTMLElement>('dataSection')

const key = computed(() => data.settings.apiKey)
const copiedAt = computed(() => data.settings.copiedAt)
const copyHint = computed(() => `JSON или Markdown${copiedAt.value ? ` · последняя ${formatDate(copiedAt.value, now.value)}` : ''}`)
const copying = ref(false)
const syncState = computed(() => cloud.state(now.value))
const shareS3Hint = computed(() => share.defaultS3
  ? `«${share.defaultS3.bucket.replace(/-/g, '\u2011')}» · для совместных страниц`
  : 'Свой бакет для совместных страниц')
const trashCount = computed(() => data.trash.length)
const removedLinks = computed(() => Object.entries(data.shares).flatMap(([pageId, entry]) =>
  entry.binding?.role === 'owner' && !data.pages[pageId]
    ? [{ pageId, title: entry.removedTitle || 'Без названия', roomId: entry.binding.roomId }]
    : []
))

function revokeRemoved(pageId: string, title: string, roomId: string) {
  ui.confirm({
    title: 'Закрыть общий доступ?',
    text: `Ссылка на удалённую страницу «${title}» перестанет работать. У участников останутся их копии.`,
    action: 'Закрыть доступ',
    run: async () => {
      if (share.bindingOf(pageId)?.roomId !== roomId) return
      try {
        await share.revokeShare(pageId)
        notify('Общий доступ закрыт', undefined, 2500)
      } catch {
        notify('Не удалось закрыть доступ. Проверьте подключение и попробуйте ещё раз', undefined, 5000)
      }
    }
  })
}

// The browser may clear site data when the disk runs short, unless asked to keep it (null: it cannot say)
async function persist() {
  if (data.persisted) return
  if (!await data.persist()) notify('Браузер не разрешил. Сохраняйте копию время от времени', undefined, 4000)
}

const loaded = shallowRef<{ name: string, snap: Snapshot } | null>(null)
const importing = ref(false)
async function onFile(e: Event) {
  const input = e.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  if (!file || data.storageError || importSheet.value?.busy) return
  try {
    loaded.value = { name: file.name, snap: parseSnapshot(await file.text()) }
    importing.value = true
  } catch (err) {
    notify(err instanceof Error ? err.message : 'Не удалось прочитать файл', undefined, 5000)
  }
}

function wipe() {
  if (data.storageError) return
  const size = sizeText(measure({ pages: Object.values(data.pages), records: Object.values(data.records) }))
  // While sync is on only this browser is cleared: sync turns off, its key goes, the bucket keeps its copy
  const bucket = cloud.meta?.bucket.replace(/-/g, '\u2011')
  const keyCount = (key.value ? 1 : 0) + (share.defaultS3 ? 1 : 0)
  ui.confirm({
    title: 'Удалить всё?',
    text: bucket
      ? `Удалятся ${size} и ключи этого браузера, синхронизация выключится. Копия в бакете «${bucket}» останется.`
      : `Удалятся ${size}${keyCount > 1 ? ' и ключи' : keyCount === 1 ? ' и ключ' : ''}, вернуть их будет нельзя. Сначала можно сохранить копию.`,
    action: 'Удалить всё',
    run: async () => {
      try {
        await data.wipe()
      } catch {
        notify('Не удалось удалить данные. Попробуйте ещё раз', undefined, 5000)
        return
      }
      void router.push('/')
      notify('Всё удалено', undefined, 3000)
    }
  })
}

// «Освободить место ›» after a failed save comes here: /settings#data
onMounted(() => {
  if (route.hash === '#data') dataSection.value?.scrollIntoView({ block: 'start' })
})
</script>

<template>
  <!-- Данные (highest return frequency: sync, backup, trash) -->
  <section
    ref="dataSection"
    aria-labelledby="s-data"
    class="scroll-mt-4"
  >
    <h2
      id="s-data"
      class="px-4 pt-5 pb-1.5 text-cap leading-5 text-toned lg:px-0 lg:pt-6"
    >
      Данные
    </h2>
    <div class="border-t border-line">
      <SettingRow
        v-if="!data.storageError"
        label="Синхронизация"
        icon="i-lucide-cloud"
        :hint="syncState.text"
        :hint-tone="syncState.warn ? 'warn' : undefined"
        :dot="syncState.warn ? 'warn' : undefined"
        :warn-dot="syncState.warn"
        :value="!cloud.on ? 'Подключить' : cloud.meta?.error ? 'Исправить' : undefined"
        :value-tone="cloud.meta?.error ? 'accent' : undefined"
        opens
        @open="syncEditor?.open()"
      >
        <UButton
          :class="{ 'text-accent-ink': cloud.meta?.error }"
          @click="syncEditor?.open()"
        >
          {{ !cloud.on ? 'Подключить' : cloud.meta?.error ? 'Исправить' : 'Открыть' }}
        </UButton>
      </SettingRow>
      <SettingRow
        v-if="!data.storageError"
        label="Общий S3-бакет"
        icon="i-lucide-users"
        :hint="shareS3Hint"
        :value="!share.defaultS3 ? 'Настроить' : undefined"
        opens
        @open="shareBucketEditor?.open()"
      >
        <UButton @click="shareBucketEditor?.open()">
          {{ share.defaultS3 ? 'Открыть' : 'Настроить' }}
        </UButton>
      </SettingRow>
      <SettingRow
        v-for="link in removedLinks"
        :key="link.pageId"
        :label="link.title"
        icon="i-lucide-link"
        hint="Страница удалена, ссылка может работать"
        hint-tone="warn"
        value="Закрыть доступ"
        opens
        acts
        @open="revokeRemoved(link.pageId, link.title, link.roomId)"
      >
        <UButton @click="revokeRemoved(link.pageId, link.title, link.roomId)">
          Закрыть доступ
        </UButton>
      </SettingRow>
      <SettingRow
        v-if="data.persisted === false && !data.storageError"
        label="Не удалять при нехватке места"
        icon="i-lucide-shield"
        hint="Без этого браузер может очистить данные сам"
        value="Включить"
        value-tone="accent"
        opens
        acts
        @open="persist"
      >
        <UButton
          v-if="isDesktop"
          class="text-accent-ink"
          @click="persist"
        >
          Включить
        </UButton>
      </SettingRow>
      <SettingRow
        label="Сохранить копию"
        icon="i-lucide-download"
        :hint="copyHint"
        :value="data.storageError ? 'Сейчас' : undefined"
        value-tone="accent"
        opens
        @open="copying = true"
      >
        <CopyMenu align="end">
          <UButton
            trailing-icon="i-lucide-chevron-down"
            aria-label="Сохранить копию"
            :class="data.storageError ? 'text-accent-ink' : ''"
          >
            {{ data.storageError ? 'Сейчас' : 'Сохранить' }}
          </UButton>
        </CopyMenu>
      </SettingRow>
      <SettingRow
        v-if="!data.storageError"
        label="Загрузить копию"
        icon="i-lucide-upload"
        hint="Добавить к текущим или заменить всё"
        opens
        @open="fileInput?.click()"
      >
        <UButton @click="fileInput?.click()">
          Выбрать файл
        </UButton>
      </SettingRow>
      <SettingRow
        label="Корзина"
        icon="i-lucide-trash-2"
        hint="Удалённое хранится 30 дней"
        :value="trashCount ? `${trashCount}` : undefined"
        opens
        @open="router.push('/settings/trash')"
      >
        <div class="flex items-center gap-2.5">
          <span
            v-if="trashCount"
            class="text-sm text-toned tabular-nums"
          >{{ trashCount }}</span>
          <UButton to="/settings/trash">
            Открыть
          </UButton>
        </div>
      </SettingRow>
      <SettingRow
        v-if="!data.storageError"
        label="Удалить всё"
        icon="i-lucide-triangle-alert"
        hint="Попросит подтверждения"
        desk-hint="Страницы, записи и ключ из этого браузера"
        tone="warn"
        opens
        @open="wipe"
      >
        <UButton
          color="error"
          variant="outline"
          @click="wipe"
        >
          Удалить всё
        </UButton>
      </SettingRow>
    </div>
    <p class="px-4 pt-2 text-xs leading-normal text-toned lg:px-0 lg:pt-2.5 lg:text-13">
      Личные ключи синхронизации и ИИ хранятся только в этом браузере: в копию и в бакет они не попадают.
    </p>
  </section>

  <input
    ref="fileInput"
    type="file"
    accept=".json,application/json"
    class="hidden"
    @change="onFile"
  >
  <SyncEditor ref="syncEditor" />
  <ShareBucketEditor ref="shareBucketEditor" />
  <CopyMenu
    v-if="!isDesktop"
    v-model:open="copying"
    bare
  />
  <ImportSheet
    ref="importSheet"
    v-model:open="importing"
    :file="loaded"
  />
</template>
