<script setup lang="ts">
// A template's own page: matches the record screen (/r/[id]) with unified headers, in-place body editing,
// and inline «+ Подпункт» instead of a legacy bottom composer.
import { computed, useTemplateRef } from 'vue'
import { useHead, useRoute } from '#imports'
import { useDataStore } from '~/stores/data'
import { useShareStore } from '~/stores/share'
import { useScreen } from '~/composables/useScreen'
import { useTitleCollapse } from '~/composables/useTitleCollapse'
import { useBodyEditing } from '~/composables/useBodyEditing'
import { nb } from '~/domain/text'
import AppScreen from '~/components/shell/AppScreen.vue'
import ScreenHeader from '~/components/shell/ScreenHeader.vue'
import TemplateView from '~/components/record/TemplateView.vue'
import TemplateMenu from '~/components/record/TemplateMenu.vue'
import EditingBar from '~/components/body/EditingBar.vue'

const route = useRoute()
const data = useDataStore()
const share = useShareStore()
const { isDesktop } = useScreen()
const found = computed(() => data.templateOf(route.params.id as string))
const shareReadonly = computed(() => Boolean(found.value && share.isReadonly(found.value.page.id)))
const back = computed(() => ({ to: `/p/${found.value?.page.id}`, label: found.value?.page.title || 'Без названия' }))
const body = useBodyEditing()
const editing = computed(() => body.active.value)
const barUp = computed(() => !shareReadonly.value && editing.value && (!isDesktop.value || body.face.value !== 'caret'))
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
        <ScreenHeader
          :back-to="back.to"
          :back-label="back.label"
          :collapsed="collapsed"
          :collapsed-title="nb(found.tpl.name)"
          desktop-back
          cap-back
        >
          <template #actions>
            <TemplateMenu
              v-if="!shareReadonly"
              :tpl="found.tpl"
              :page="found.page"
            />
          </template>
        </ScreenHeader>
      </template>

      <div class="mx-auto w-full lg:max-w-204 lg:px-8">
        <TemplateView
          :key="found.tpl.id"
          :tpl="found.tpl"
          :page="found.page"
          :readonly="shareReadonly"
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
