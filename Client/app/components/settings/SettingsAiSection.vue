<script setup lang="ts">
// ИИ section of Настройки: model provider connection, OpenRouter OAuth callback completion,
// offline connection verification, model speed tier, collapsible AI capabilities, and page descriptions.
import { computed, onMounted, ref, useTemplateRef } from 'vue'
import { useRoute, useRouter } from '#imports'
import type { ModelChoice } from '~/domain/types'
import { useDataStore } from '~/stores/data'
import { useNotify } from '~/composables/useNotify'
import { checkConnection, ModelError, PROVIDERS } from '~/domain/model'
import { finishOpenRouter } from '~/domain/openrouter'
import { onlyCollects } from '~/domain/collect'
import SegmentedControl from '../common/SegmentedControl.vue'
import SettingRow from './SettingRow.vue'
import ConnectionEditor from './ConnectionEditor.vue'
import DescriptionList from './DescriptionList.vue'

defineOptions({ inheritAttrs: false })

const data = useDataStore()
const router = useRouter()
const route = useRoute()
const notify = useNotify()

const keyEditor = useTemplateRef<InstanceType<typeof ConnectionEditor>>('keyEditor')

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
</script>

<template>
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

  <ConnectionEditor ref="keyEditor" />
</template>
