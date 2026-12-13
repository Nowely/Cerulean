<script setup lang="ts">
// «Что класть на страницы»: every page's «Что сюда класть» at once (a phone screen; desktop shows the same list inline in Настройки)
import { computed } from 'vue'
import { useHead } from '#imports'
import { useDataStore } from '~/stores/data'
import AppScreen from '~/components/shell/AppScreen.vue'
import BackHeader from '~/components/shell/BackHeader.vue'
import DeskHeader from '~/components/shell/DeskHeader.vue'
import DescriptionList from '~/components/settings/DescriptionList.vue'
import { useScreen } from '~/composables/useScreen'
import { onlyCollects } from '~/domain/collect'

useHead({ title: 'Что класть на страницы · Cerulean' })
const data = useDataStore()
const { isDesktop } = useScreen()
const empty = computed(() => !data.livePages.some(p => p.kind === 'page' && !onlyCollects(p)))
</script>

<template>
  <AppScreen>
    <template #header>
      <BackHeader
        to="/settings"
        label="Настройки"
      />
      <DeskHeader>
        <nav
          aria-label="Путь"
          class="flex min-w-0 items-center gap-1.5"
        >
          <NuxtLink
            to="/settings"
            class="hover:text-highlighted"
          >Настройки</NuxtLink>
          <span class="text-dimmed">/</span>
          <b class="truncate font-medium text-highlighted">Что класть на страницы</b>
        </nav>
      </DeskHeader>
    </template>

    <div class="mx-auto w-full pb-8 lg:max-w-196 lg:px-8 lg:pt-7">
      <h1 class="px-4 pt-2 text-title text-highlighted lg:px-0 lg:pt-0">
        Что класть на страницы
      </h1>
      <p class="px-4 pt-1.5 pb-3 text-15 leading-snug text-toned lg:px-0 lg:pt-2 lg:pb-5 lg:text-sm">
        По этим словам решается, куда положить запись. Пиши, что класть на страницу, можно с примерами.
      </p>
      <p
        v-if="empty"
        class="px-4 py-4 text-meta text-toned lg:px-0"
      >
        Страниц пока нет. Строка появится вместе с первой страницей.
      </p>
      <DescriptionList
        v-else
        :variant="isDesktop ? 'table' : 'list'"
      />
    </div>
  </AppScreen>
</template>
