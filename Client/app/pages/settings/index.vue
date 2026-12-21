<script setup lang="ts">
// Настройки: Данные, ИИ, Оформление, Приложение (v23, B6: a copy is what one comes back for, the theme is set once).
// Everything here acts at once, nothing to save.
import { computed } from 'vue'
import { useColorMode, useHead } from '#imports'
import { useDataStore } from '~/stores/data'
import { useCloudStore } from '~/stores/cloud'
import { useToday } from '~/composables/useNow'
import { applyUpdate, updateWaiting } from '~/composables/useAppUpdate'
import { copyDue } from '~/domain/keep'
import { formatDate } from '~/domain/dates'
import AppScreen from '~/components/shell/AppScreen.vue'
import BackHeader from '~/components/shell/BackHeader.vue'
import TitleHeader from '~/components/shell/TitleHeader.vue'
import SegmentedControl from '~/components/common/SegmentedControl.vue'
import CopyMenu from '~/components/settings/CopyMenu.vue'
import SettingRow from '~/components/settings/SettingRow.vue'
import SettingsDataSection from '~/components/settings/SettingsDataSection.vue'
import SettingsAiSection from '~/components/settings/SettingsAiSection.vue'
import SettingsAppSection from '~/components/settings/SettingsAppSection.vue'
import StoreWarning from '~/components/home/StoreWarning.vue'

useHead({ title: 'Настройки · Cerulean' })

const data = useDataStore()
const cloud = useCloudStore()
const colorMode = useColorMode()
const today = useToday()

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

// Top status banner

const copiedAt = computed(() => data.settings.copiedAt)
/** The status line carries the copy's state (v23, B6, M11): «копии нет» or «копия 12 сентября» */
const copyState = computed(() => copiedAt.value ? `копия ${formatDate(copiedAt.value, today.value)}` : 'копии нет')
/** «Сохранить» in the status line while a copy is due: none yet, or the monthly reminder of Главная is due */
const copyNeeded = computed(() => !copiedAt.value || (!data.persisted && !cloud.working && copyDue(data.settings, [], today.value, data.persisted, cloud.working)))
/** The status line while sync is on: the copy is in the bucket (its name with unbroken hyphens), or sync stopped */
const syncLine = computed(() => cloud.meta ? `Работает офлайн, копия в бакете «${cloud.meta.bucket.replace(/-/g, '\u2011')}»${cloud.stopped ? ' · синхронизация остановлена' : ''}` : '')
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

      <SettingsDataSection />
      <SettingsAiSection />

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

      <SettingsAppSection />
    </div>
  </AppScreen>
</template>
