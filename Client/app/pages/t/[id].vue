<script setup lang="ts">
// A template's own page: matches the record screen (/r/[id]) with unified headers, in-place body editing,
// and inline «+ Подпункт» instead of a legacy bottom composer.
import { computed, useTemplateRef } from 'vue'
import { useHead, useRoute } from '#imports'
import { useDataStore } from '~/stores/data'
import { useScreen } from '~/composables/useScreen'
import { useTitleCollapse } from '~/composables/useTitleCollapse'
import { useBodyEditing } from '~/composables/useBodyEditing'
import { nb } from '~/domain/text'
import AppScreen from '~/components/shell/AppScreen.vue'
import BackLink from '~/components/shell/BackLink.vue'
import TemplateView from '~/components/record/TemplateView.vue'
import TemplateMenu from '~/components/record/TemplateMenu.vue'
import EditingBar from '~/components/body/EditingBar.vue'

const route = useRoute()
const data = useDataStore()
const { isDesktop } = useScreen()
const found = computed(() => data.templateOf(route.params.id as string))
const back = computed(() => ({ to: `/p/${found.value?.page.id}`, label: found.value?.page.title || 'Без названия' }))
const body = useBodyEditing()
const editing = computed(() => body.on('main'))
const barUp = computed(() => editing.value && (!isDesktop.value || body.face.value !== 'caret'))
const screen = useTemplateRef<InstanceType<typeof AppScreen>>('screen')
const { collapsed } = useTitleCollapse(computed(() => screen.value?.scroller), '[data-title-block]', 'bottom', () => route.params.id)

useHead({ title: computed(() => `${found.value?.tpl.name ?? 'Шаблон'} · Cerulean`) })
</script>

<template>
  <div class="flex min-h-0 flex-1">
    <AppScreen
      v-if="found"
      ref="screen"
    >
      <template #header>
        <header
          class="relative box-content flex h-12 shrink-0 items-center pt-[env(safe-area-inset-top)] pr-1.5 pl-1 transition-colors lg:hidden"
          :class="collapsed ? 'border-b border-line' : ''"
        >
          <BackLink
            v-slot="{ label }"
            :to="back.to"
            :label="back.label"
            class="flex h-11 min-w-0 items-center gap-0.5 rounded-card pr-2.5 pl-1 text-15 font-medium text-accent-ink transition-colors active:bg-pressed"
            :class="collapsed ? 'max-w-[118px]' : 'max-w-60'"
          >
            <UIcon
              name="i-lucide-chevron-left"
              class="size-5.5 shrink-0"
            /><span class="truncate">{{ label }}</span>
          </BackLink>
          <span class="flex-1" />
          <span
            class="pointer-events-none absolute left-1/2 max-w-44 -translate-x-1/2 truncate text-15 font-semibold text-highlighted"
            :class="{ invisible: !collapsed }"
            aria-hidden="true"
          >{{ nb(found.tpl.name) }}</span>
          <TemplateMenu
            :tpl="found.tpl"
            :page="found.page"
          />
        </header>
        <header
          class="relative hidden h-15 shrink-0 transition-colors lg:block lg:px-8"
          :class="collapsed ? 'border-b border-line' : ''"
          :data-slim="collapsed || undefined"
        >
          <div class="mx-auto flex h-full w-full max-w-188 items-center">
            <BackLink
              v-slot="{ label }"
              :to="back.to"
              :label="back.label"
              data-record-back
              class="flex h-10 min-w-0 max-w-60 items-center gap-0.5 rounded-card pr-2.5 pl-1 text-15 font-medium text-accent-ink transition-colors hover:bg-hover active:bg-pressed"
            >
              <UIcon
                name="i-lucide-chevron-left"
                class="size-5 shrink-0"
              /><span class="truncate">{{ label }}</span>
            </BackLink>
          </div>
          <span
            v-if="collapsed"
            class="pointer-events-none absolute top-2 left-1/2 flex h-11 max-w-90 -translate-x-1/2 items-center text-15 font-semibold text-highlighted"
            aria-hidden="true"
          ><span class="truncate">{{ nb(found.tpl.name) }}</span></span>
          <span
            class="absolute top-2.5 right-3 flex size-11 items-center justify-center"
            data-page-dots
          >
            <TemplateMenu
              :tpl="found.tpl"
              :page="found.page"
            />
          </span>
        </header>
      </template>

      <div class="mx-auto w-full lg:max-w-204 lg:px-8">
        <TemplateView
          :tpl="found.tpl"
          :page="found.page"
        />
      </div>

      <template
        v-if="barUp"
        #dock
      >
        <EditingBar />
      </template>
    </AppScreen>
    <div
      v-else
      class="sunk flex flex-1 flex-col items-center justify-center gap-3 p-8 text-center"
    >
      <p class="text-base text-highlighted">
        Шаблон удалён или его нет
      </p>
      <UButton to="/">
        На главную
      </UButton>
    </div>
  </div>
</template>
