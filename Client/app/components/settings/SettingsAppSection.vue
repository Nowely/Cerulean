<script setup lang="ts">
// Приложение section of Настройки: build version metadata, manual PWA update check/apply,
// and safe offline-guarded cache reset without losing user data.
import { computed, ref } from 'vue'
import { useRuntimeConfig } from '#imports'
import { useDataStore } from '~/stores/data'
import { useUiStore } from '~/stores/ui'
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
import { clock, dayKey, formatDate, formatMoment } from '~/domain/dates'
import SettingRow from './SettingRow.vue'

const data = useDataStore()
const ui = useUiStore()
const notify = useNotify()
const now = useNow()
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
</template>
