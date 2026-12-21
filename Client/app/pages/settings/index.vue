<script setup lang="ts">
// Настройки: Авто, Данные, Оформление (v23, B6: a copy is what one comes back for, the theme is set once).
// Everything here acts at once, nothing to save.
import { computed, onMounted, ref, shallowRef, useTemplateRef } from 'vue'
import { useColorMode, useHead, useRoute, useRouter, useRuntimeConfig } from '#imports'
import type { ModelChoice } from '~/domain/types'
import { useDataStore } from '~/stores/data'
import { useCloudStore } from '~/stores/cloud'
import { useUiStore } from '~/stores/ui'
import { useScreen } from '~/composables/useScreen'
import { useNotify } from '~/composables/useNotify'
import { useNow } from '~/composables/useNow'
import {
  applyUpdate,
  checkForUpdate,
  resetAppCache,
  updateCheckedAt,
  updateChecking,
  updateResult,
  updateWaiting
} from '~/composables/useAppUpdate'
import { checkConnection, ModelError, PROVIDERS } from '~/domain/model'
import { copyDue } from '~/domain/keep'
import { finishOpenRouter } from '~/domain/openrouter'
import { measure, parseSnapshot, sizeText, type Snapshot } from '~/domain/export'
import { clock, dayKey, formatDate, formatMoment } from '~/domain/dates'
import AppScreen from '~/components/shell/AppScreen.vue'
import BackHeader from '~/components/shell/BackHeader.vue'
import TitleHeader from '~/components/shell/TitleHeader.vue'
import SegmentedControl from '~/components/common/SegmentedControl.vue'
import CopyMenu from '~/components/settings/CopyMenu.vue'
import SettingRow from '~/components/settings/SettingRow.vue'
import ConnectionEditor from '~/components/settings/ConnectionEditor.vue'
import SyncEditor from '~/components/settings/SyncEditor.vue'
import DescriptionList from '~/components/settings/DescriptionList.vue'
import ImportSheet from '~/components/settings/ImportSheet.vue'
import StoreWarning from '~/components/home/StoreWarning.vue'
import { onlyCollects } from '~/domain/collect'

useHead({ title: 'Настройки · Cerulean' })

const data = useDataStore()
const cloud = useCloudStore()
const ui = useUiStore()
const router = useRouter()
const route = useRoute()
const notify = useNotify()
const colorMode = useColorMode()
const { isDesktop } = useScreen()
const keyEditor = useTemplateRef<InstanceType<typeof ConnectionEditor>>('keyEditor')
const syncEditor = useTemplateRef<InstanceType<typeof SyncEditor>>('syncEditor')
const importSheet = useTemplateRef<InstanceType<typeof ImportSheet>>('importSheet')

// Авто

const key = computed(() => data.settings.apiKey)
const service = computed(() => PROVIDERS[data.settings.provider].name)
const keyStatus = computed(() => {
  if (!key.value) return { text: 'ИИ не подключён', tone: undefined, dot: undefined }
  if (data.settings.keyState === 'bad') return { text: 'Не работает: проверьте ключ и модель', tone: 'warn' as const, dot: 'warn' as const }
  // v23 (M11, F16): «OpenAI · подключено»; the key and the model live in the connection's own screen
  if (data.settings.keyState === 'ok') return { text: `${service.value} · подключено`, tone: undefined, dot: 'ok' as const }
  return { text: 'Ещё не проверено · не попадает в экспорт', tone: undefined, dot: 'faint' as const }
})

async function check() {
  if (!key.value || data.settings.keyState !== 'unknown' || !navigator.onLine) return
  const snap = {
    provider: data.settings.provider,
    apiKey: data.settings.apiKey,
    baseUrl: data.settings.baseUrl,
    modelId: data.settings.modelId,
    model: data.settings.model
  }
  try {
    const result = await checkConnection(snap)
    const cur = data.settings
    if (
      cur.keyState !== 'unknown'
      || cur.provider !== snap.provider
      || cur.apiKey !== snap.apiKey
      || cur.baseUrl !== snap.baseUrl
      || cur.modelId !== snap.modelId
      || cur.model !== snap.model
    ) return
    data.setSettings({ keyState: result === 'ok' ? 'ok' : 'bad' })
  } catch (e) {
    if (!(e instanceof ModelError && e.reason === 'offline')) throw e
  }
}

onMounted(async () => {
  // Back from «Войти через OpenRouter» with a code: it becomes the key
  const code = route.query.code
  if (typeof code === 'string') {
    const { code: _, ...query } = route.query
    void router.replace({ query })
    try {
      const apiKey = await finishOpenRouter(code)
      if (apiKey) {
        data.setSettings({ provider: 'openrouter', apiKey, baseUrl: '', modelId: '', keyState: 'unknown' })
        notify('Вход через OpenRouter выполнен', undefined, 3000)
      }
    } catch {
      notify('Не получилось войти через OpenRouter. Попробуйте ещё раз', undefined, 5000)
    }
  }
  // A connection saved offline is checked as soon as Настройки is opened with a network
  await check()
})

const model = computed({
  get: () => data.settings.model,
  set: (v: ModelChoice) => data.setSettings({ model: v })
})
type AiFeature = 'aiRoute' | 'aiSplit' | 'aiDepartment' | 'aiIcon'
const aiFeatures: { id: AiFeature, label: string, icon: string, hint: string }[] = [
  { id: 'aiRoute', label: 'Раскладывать по страницам', icon: 'i-lucide-git-branch', hint: 'Куда положить запись, решает модель' },
  { id: 'aiSplit', label: 'Делить строку на записи', icon: 'i-lucide-list', hint: '«Хлеб и позвонить маме» станет двумя' },
  { id: 'aiDepartment', label: 'Отдел для покупок', icon: 'i-lucide-shopping-basket', hint: 'Отдел выбирает модель' },
  { id: 'aiIcon', label: 'Значок для новых страниц', icon: 'i-lucide-sparkles', hint: 'Значок по названию выбирает модель' }
]
const aiOptionsOpen = ref(false)
const enabledAiCount = computed(() =>
  aiFeatures.filter(f => data.settings[f.id] !== false).length
)
// A page that only collects files nothing by words, so it has no «Что сюда класть» (v24 fixes, 16)
const userPages = computed(() => data.livePages.filter(p => p.kind === 'page' && !onlyCollects(p)))
const described = computed(() => userPages.value.filter(p => p.description).length)
const descOpen = ref(false)

// Оформление

type Theme = 'light' | 'dark' | 'system'
const theme = computed({
  get: () => colorMode.preference as Theme,
  set: (v: Theme) => { colorMode.preference = v }
})
const compactRows = computed({
  get: () => data.settings.homeRows === 'compact',
  set: (v: boolean) => data.setSettings({ homeRows: v ? 'compact' : 'summary' })
})

// Данные

// The browser may clear site data when the disk runs short, unless asked to keep it (null: it cannot say)
async function persist() {
  if (data.persisted) return
  if (!await data.persist()) notify('Браузер не разрешил. Сохраняйте копию время от времени', undefined, 4000)
}

const now = useNow()
const copiedAt = computed(() => data.settings.copiedAt)
const copyHint = computed(() => `JSON или Markdown${copiedAt.value ? ` · последняя ${formatDate(copiedAt.value, now.value)}` : ''}`)
/** The status line carries the copy's state (v23, B6, M11): «копии нет» or «копия 12 сентября» */
const copyState = computed(() => copiedAt.value ? `копия ${formatDate(copiedAt.value, now.value)}` : 'копии нет')
/** «Сохранить» in the status line while a copy is due: none yet, or the monthly reminder of Главная is due */
const copyNeeded = computed(() => !copiedAt.value || copyDue(data.settings, Object.values(data.records), now.value, data.persisted, cloud.working))
const copying = ref(false)

// Синхронизация (sync delta, items 1, 2, 11)

const syncState = computed(() => cloud.state(now.value))
/** The status line while sync is on: the copy is in the bucket (its name with unbroken hyphens), or sync stopped */
const syncLine = computed(() => cloud.meta ? `Работает офлайн, копия в бакете «${cloud.meta.bucket.replace(/-/g, '\u2011')}»${cloud.stopped ? ' · синхронизация остановлена' : ''}` : '')

const fileInput = useTemplateRef<HTMLInputElement>('fileInput')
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

const trashCount = computed(() => data.trash.length)

function wipe() {
  if (data.storageError) return
  const size = sizeText(measure({ pages: Object.values(data.pages), records: Object.values(data.records) }))
  // While sync is on only this browser is cleared: sync turns off, its key goes, the bucket keeps its copy
  const bucket = cloud.meta?.bucket.replace(/-/g, '\u2011')
  ui.confirm({
    title: 'Удалить всё?',
    text: bucket
      ? `Удалятся ${size} и ключи этого браузера, синхронизация выключится. Копия в бакете «${bucket}» останется.`
      : `Удалятся ${size}${key.value ? ' и ключ' : ''}, вернуть их будет нельзя. Сначала можно сохранить копию.`,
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
const dataSection = useTemplateRef<HTMLElement>('dataSection')
onMounted(() => {
  if (route.hash === '#data') dataSection.value?.scrollIntoView({ block: 'start' })
})

// Приложение: версия сборки, ручная проверка обновлений и безопасный сброс кеша без потери данных
const runtime = useRuntimeConfig()
const buildLabel = computed(() => {
  const id = String(runtime.public.buildId || 'dev')
  const ts = Date.parse(String(runtime.public.buildTime || ''))
  return Number.isFinite(ts) ? `Версия ${formatDate(ts, now.value)} · ${id}` : `Версия ${id}`
})
const updateHint = computed(() => {
  if (updateWaiting.value) return `Есть новая версия · ${buildLabel.value}`
  if (updateChecking.value) return 'Проверяем обновления…'
  const at = updateCheckedAt.value
  const checked = at && (dayKey(at) === dayKey(now.value) ? `в ${clock(at)}` : formatMoment(at, now.value))
  const last = checked ? `Проверено ${checked} · ${buildLabel.value}` : buildLabel.value
  if (updateResult.value === 'offline') return `Нет сети · ${last}`
  if (updateResult.value === 'timeout') return `Время ожидания истекло · ${last}`
  if (updateResult.value === 'error') return `Не удалось проверить · ${last}`
  return last
})
const resettingCache = ref(false)

async function runUpdateAction() {
  if (updateWaiting.value) {
    await applyUpdate()
    return
  }
  if (updateChecking.value) return
  const res = await checkForUpdate()
  if (res === 'available') notify('Есть новая версия — нажмите «Обновить»', undefined, 4000)
  else if (res === 'current') notify('Установлена последняя версия', undefined, 3000)
  else if (res === 'offline') notify('Нет сети для проверки обновлений', undefined, 3000)
  else if (res === 'unsupported') notify('Обновления применяются при перезагрузке страницы', undefined, 3500)
  else if (res === 'timeout') notify('Проверка заняла слишком много времени. Попробуйте ещё раз', undefined, 4000)
  else if (res === 'error') notify('Не удалось проверить обновления', undefined, 3500)
}

function runCacheReset() {
  if (resettingCache.value) return
  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    notify('Нет сети — без интернета кеш лучше не сбрасывать', undefined, 4000)
    return
  }
  ui.confirm({
    title: 'Сбросить кеш приложения?',
    text: 'Приложение перезагрузится из сети. Все ваши страницы, записи и настройки сохранятся.',
    action: 'Сбросить',
    run: async () => {
      resettingCache.value = true
      try {
        const ok = await resetAppCache()
        if (!ok) {
          resettingCache.value = false
          if (!navigator.onLine && !data.unsaved) notify('Нет сети — без интернета кеш лучше не сбрасывать', undefined, 4000)
        }
      } catch {
        resettingCache.value = false
        notify('Не удалось сбросить кеш', undefined, 3500)
      }
    }
  })
}
</script>

<template>
  <AppScreen>
    <template #header>
      <BackHeader
        to="/"
        label="Главная"
      />
      <TitleHeader title="Настройки" />
    </template>

    <!-- Calm Notion-style borderless settings sections aligned to one left axis -->
    <div class="mx-auto w-full pb-8 lg:max-w-196 lg:px-8 lg:pt-6 lg:pb-16 lg:raised">
      <h1 class="px-4 pt-2 text-title text-highlighted lg:hidden">
        Настройки
      </h1>
      <StoreWarning
        v-if="data.storageError"
        place="settings"
        class="mx-4 mt-2.5 lg:mx-0 lg:mt-0"
      />
      <!-- The data state and its one action; no copy yet is a faint dot, never the ok green -->
      <div
        v-else
        class="mx-4 mt-2.5 flex items-start gap-2.5 rounded-card bg-card px-3.5 py-2.5 text-sm leading-5 text-toned lg:mx-0 lg:mt-0"
        role="status"
      >
        <span
          class="mt-1.5 size-2 shrink-0 rounded-full"
          :class="cloud.on ? (cloud.stopped ? 'bg-warn' : 'bg-ok') : copiedAt ? 'bg-ok' : 'bg-faint'"
          aria-hidden="true"
        />
        <!-- While sync is on the data is no longer at risk of the browser clearing it: no «копии нет · Сохранить» -->
        <span v-if="cloud.on">{{ syncLine }}</span>
        <span v-else>Работает офлайн, всё в этом браузере · <span class="whitespace-nowrap">{{ copyState }}<template v-if="copyNeeded"> · <CopyMenu align="start">
          <button
            type="button"
            class="hit-44 cursor-pointer font-medium text-accent-ink hover:underline"
            aria-label="Сохранить копию"
          >Сохранить</button>
        </CopyMenu></template></span></span>
      </div>

      <!-- Accessible 1-tap update bar right beside the top status banner whenever a new PWA version is ready -->
      <div
        v-if="updateWaiting"
        class="mx-4 mt-2 flex items-center gap-2.5 rounded-card bg-accent-soft py-1.5 pr-1.5 pl-3.5 text-sm text-highlighted lg:mx-0"
        role="status"
        data-settings-update-banner
      >
        <UIcon
          name="i-lucide-refresh-cw"
          class="size-4 shrink-0 text-accent-ink"
        />
        <span class="min-w-0 flex-1 leading-snug">Есть новая версия</span>
        <button
          type="button"
          class="hit-44 relative shrink-0 cursor-pointer rounded-item px-2.5 py-1.5 text-sm font-medium text-accent-ink transition-colors hover:bg-accent/10 active:bg-accent/15"
          @click="applyUpdate"
        >
          Обновить
        </button>
      </div>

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
          Ключи хранятся только в этом браузере: в копию и в бакет они не попадают.
        </p>
      </section>

      <!-- ИИ (compact by default; fine-grained switches expand on demand) -->
      <section aria-labelledby="s-auto">
        <h2
          id="s-auto"
          class="px-4 pt-5 pb-1.5 text-cap leading-5 text-toned lg:px-0 lg:pt-6"
        >
          ИИ
        </h2>
        <div class="border-t border-line">
          <SettingRow
            label="Подключение"
            icon="i-lucide-key-round"
            :hint="keyStatus.text"
            :hint-tone="keyStatus.tone"
            :dot="key ? keyStatus.dot : undefined"
            :value="key ? undefined : 'Добавить'"
            opens
            @open="keyEditor?.open()"
          >
            <div class="flex items-center gap-3">
              <UButton
                :class="{ 'text-accent-ink': !key }"
                @click="keyEditor?.open()"
              >
                {{ key ? 'Изменить' : 'Добавить ключ' }}
              </UButton>
            </div>
          </SettingRow>
          <SettingRow
            v-if="key && !data.settings.modelId && data.settings.provider !== 'custom'"
            label="Модель"
            icon="i-lucide-gauge"
            hint="Точная медленнее, зато лучше с непонятными записями"
            below
          >
            <SegmentedControl
              v-model="model"
              label="Модель"
              :options="[{ value: 'fast', label: 'Быстрая' }, { value: 'exact', label: 'Точная' }]"
              class="lg:w-57"
            />
          </SettingRow>
          <div class="border-t border-line">
            <button
              type="button"
              class="flex min-h-11 w-full cursor-pointer items-center gap-2.5 px-4 py-2 text-left transition-colors hover:bg-hover active:bg-pressed lg:-mx-2 lg:w-[calc(100%+16px)] lg:rounded-item lg:px-2 lg:py-2.5"
              :aria-expanded="aiOptionsOpen"
              aria-controls="ai-options-panel"
              @click="aiOptionsOpen = !aiOptionsOpen"
            >
              <UIcon
                name="i-lucide-sliders-horizontal"
                class="size-4 shrink-0 text-toned lg:hidden"
              />
              <span class="min-w-0 flex-1">
                <span class="block text-sm font-medium text-highlighted">Возможности ИИ</span>
                <span class="mt-0.5 block text-xs leading-snug text-toned lg:text-13">
                  {{ key ? 'Раскладка, разделение строк, отделы и подсказки страниц' : 'Откроются после добавления ключа модели' }}
                </span>
              </span>
              <span class="shrink-0 text-13 text-toned tabular-nums">
                {{ key ? `${enabledAiCount} из ${aiFeatures.length}` : 'Нужен ключ' }}
              </span>
              <UIcon
                name="i-lucide-chevron-down"
                class="size-4 shrink-0 text-dimmed transition-transform duration-150"
                :class="{ 'rotate-180': aiOptionsOpen }"
              />
            </button>
          </div>
          <div
            v-if="aiOptionsOpen"
            id="ai-options-panel"
            class="border-t border-line bg-card/40 lg:bg-transparent"
          >
            <SettingRow
              v-if="key"
              label="Что класть на страницы"
              icon="i-lucide-lightbulb"
              hint="Подсказки для ИИ-раскладки и разбора Входящих"
              :value="`${described} из ${userPages.length}`"
              opens
              @open="router.push('/settings/descriptions')"
            >
              <UButton
                variant="ghost"
                trailing-icon="i-lucide-chevron-right"
                :aria-expanded="descOpen"
                aria-controls="desc-table"
                :ui="{ trailingIcon: `size-4 text-dimmed transition-transform ${descOpen ? 'rotate-90' : ''}` }"
                class="text-sm"
                @click="descOpen = !descOpen"
              >
                {{ described }} из {{ userPages.length }}
              </UButton>
              <template
                v-if="descOpen"
                #after
              >
                <div
                  id="desc-table"
                  class="w-full"
                >
                  <DescriptionList variant="table" />
                </div>
              </template>
            </SettingRow>
            <div
              v-for="feature in aiFeatures"
              :key="feature.id"
              class="flex min-h-11 items-start gap-2.5 border-t border-line px-4 py-2 first:border-t-0 lg:flex-wrap lg:items-center lg:gap-x-5 lg:gap-y-2 lg:px-0 lg:py-2.5"
            >
              <UIcon
                :name="feature.icon"
                class="mt-0.5 size-4 shrink-0 lg:hidden"
                :class="key ? 'text-toned' : 'text-dimmed'"
              />
              <span class="min-w-0 flex-1 lg:flex-[1_1_16rem]">
                <span
                  class="block text-sm font-medium"
                  :class="key ? 'text-highlighted' : 'text-dimmed'"
                >{{ feature.label }}</span>
                <span class="mt-0.5 block text-xs leading-snug text-toned lg:text-13">{{ key ? feature.hint : 'Нужен ключ модели' }}</span>
              </span>
              <USwitch
                class="self-center"
                :model-value="!!key && data.settings[feature.id] !== false"
                :disabled="!key"
                :aria-label="feature.label"
                @update:model-value="v => data.setSettings({ [feature.id]: v })"
              />
            </div>
          </div>
        </div>
      </section>

      <!-- Оформление -->
      <section aria-labelledby="s-look">
        <h2
          id="s-look"
          class="px-4 pt-5 pb-1.5 text-cap leading-5 text-toned lg:px-0 lg:pt-6"
        >
          Оформление
        </h2>
        <div class="border-t border-line">
          <SettingRow
            label="Тема"
            icon="i-lucide-moon"
            below
          >
            <SegmentedControl
              v-model="theme"
              label="Тема"
              :options="[{ value: 'light', label: 'Светлая' }, { value: 'dark', label: 'Тёмная' }, { value: 'system', label: 'Как в системе' }]"
              class="lg:w-90"
            />
          </SettingRow>
          <SettingRow
            label="Компактные строки"
            icon="i-lucide-rows-3"
            hint="На Главной только названия страниц"
          >
            <USwitch
              v-model="compactRows"
              aria-label="Компактные строки"
            />
          </SettingRow>
        </div>
      </section>

      <!-- Приложение -->
      <section aria-labelledby="s-app">
        <h2
          id="s-app"
          class="px-4 pt-5 pb-1.5 text-cap leading-5 text-toned lg:px-0 lg:pt-6"
        >
          Приложение
        </h2>
        <div class="border-t border-line">
          <SettingRow
            label="Обновление приложения"
            icon="i-lucide-refresh-cw"
            :hint="updateHint"
            :dot="updateWaiting ? 'ok' : undefined"
            :value="updateWaiting ? 'Обновить' : updateChecking ? 'Проверка…' : 'Проверить'"
            :value-tone="updateWaiting ? 'accent' : undefined"
            opens
            acts
            @open="runUpdateAction"
          >
            <UButton
              :loading="updateChecking && !updateWaiting"
              :class="{ 'text-accent-ink': updateWaiting }"
              @click="runUpdateAction"
            >
              {{ updateWaiting ? 'Обновить' : 'Проверить' }}
            </UButton>
          </SettingRow>
          <SettingRow
            label="Сбросить кеш приложения"
            icon="i-lucide-rotate-ccw"
            hint="Перезагрузит приложение из сети · данные не удаляются"
            :value="resettingCache ? 'Сброс…' : 'Сбросить'"
            opens
            acts
            @open="runCacheReset"
          >
            <UButton
              :loading="resettingCache"
              @click="runCacheReset"
            >
              Сбросить
            </UButton>
          </SettingRow>
        </div>
      </section>
    </div>

    <input
      ref="fileInput"
      type="file"
      accept=".json,application/json"
      class="hidden"
      @change="onFile"
    >
    <ConnectionEditor ref="keyEditor" />
    <SyncEditor ref="syncEditor" />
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
  </AppScreen>
</template>
