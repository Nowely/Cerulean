<script setup lang="ts">
// Журнал: the calm history of everything written, newest at the bottom. Retires the legacy AppComposer:
// on desktop the unified FlowField in SideColumn handles capture; on phone the same FlowField docks here.
import { computed, nextTick, onMounted, useTemplateRef, watch } from 'vue'
import { useHead } from '#imports'
import { useDataStore } from '~/stores/data'
import { useUiStore } from '~/stores/ui'
import { useNow } from '~/composables/useNow'
import { useFind } from '~/composables/useFind'
import { useScreen } from '~/composables/useScreen'
import { useTitleCollapse } from '~/composables/useTitleCollapse'
import { dayKey, formatDay } from '~/domain/dates'
import AppScreen from '~/components/shell/AppScreen.vue'
import BackHeader from '~/components/shell/BackHeader.vue'
import TitleHeader from '~/components/shell/TitleHeader.vue'
import JournalEntry from '~/components/chat/JournalEntry.vue'
import FlowField from '~/components/composer/FlowField.vue'
import ChipButton from '~/components/common/ChipButton.vue'

useHead({ title: 'Журнал · Cerulean' })

const data = useDataStore()
const ui = useUiStore()
const now = useNow()
const find = useFind()
const { isDesktop } = useScreen()
const screen = useTemplateRef<InstanceType<typeof AppScreen>>('screen')
const { collapsed } = useTitleCollapse(computed(() => screen.value?.scroller), '[data-journal-title]', 'bottom', () => 'journal')

const days = computed(() => {
  const out: { key: string, label: string, entries: typeof data.entries }[] = []
  for (const e of data.entries) {
    const key = dayKey(e.at)
    let day = out[out.length - 1]
    if (!day || day.key !== key) {
      day = { key, label: formatDay(e.at, now.value), entries: [] }
      out.push(day)
    }
    day.entries.push(e)
  }
  return out
})
/** Days before today: their receipts are one line (v23, B5) */
const today = computed(() => dayKey(now.value))

const EXAMPLES = ['Позвонить маме завтра в 10', 'Купить молоко 2 л', 'Поливать цветы каждую среду']

function useExample(text: string) {
  ui.outbox = text
}

async function toBottom() {
  await nextTick()
  const el = screen.value?.scroller
  if (el && days.value.length) el.scrollTop = el.scrollHeight
}
onMounted(toBottom)
watch(() => data.entries.length, toBottom)
</script>

<template>
  <AppScreen
    ref="screen"
    chat
  >
    <template #header>
      <BackHeader
        to="/"
        label="Главная"
        :title="collapsed ? 'Журнал' : undefined"
        :bordered="collapsed"
      >
        <button
          type="button"
          class="hit-44 relative flex size-9 shrink-0 cursor-pointer items-center justify-center rounded-item text-toned transition-colors hover:bg-hover hover:text-highlighted active:bg-pressed"
          aria-label="Найти"
          @click="find.open()"
        >
          <UIcon
            name="i-lucide-search"
            class="size-4.5"
          />
        </button>
      </BackHeader>
      <TitleHeader
        title="Журнал"
        width="chat"
      >
        <UTooltip text="Найти · Ctrl K">
          <UButton
            icon="i-lucide-search"
            variant="ghost"
            square
            aria-label="Найти"
            class="text-toned"
            @click="find.open()"
          />
        </UTooltip>
      </TitleHeader>
    </template>

    <div class="mx-auto flex min-h-full w-full flex-col px-4 pt-2 pb-3 lg:max-w-160 lg:px-0">
      <h1
        class="pb-1 text-title text-highlighted lg:hidden"
        data-journal-title
      >
        Журнал
      </h1>
      <span
        v-if="days.length"
        class="flex-1"
      />
      <section
        v-if="!days.length"
        class="flex flex-col gap-2.5 pt-3 pb-2"
        aria-labelledby="chat-empty"
      >
        <h2
          id="chat-empty"
          class="text-17 font-semibold text-highlighted"
        >
          Здесь журнал всего, что записано
        </h2>
        <p class="text-sm leading-normal text-toned">
          Записи, созданные через строку ввода, появляются здесь с историей и быстрой отменой.
        </p>
        <div class="sunk flex flex-wrap gap-1.5">
          <ChipButton
            v-for="x in EXAMPLES"
            :key="x"
            :label="x"
            @click="useExample(x)"
          />
        </div>
      </section>
      <section
        v-for="d in days"
        :key="d.key"
        :aria-label="d.label"
      >
        <!-- The day scrolls with its entries: stuck to the top it cut the card under it in half (canvas 62, `.day`) -->
        <h2 class="pt-4 pb-1 text-cap text-toned">
          {{ d.label }}
        </h2>
        <JournalEntry
          v-for="e in d.entries"
          :key="e.id"
          :entry="e"
          :past="d.key < today"
        />
      </section>
    </div>

    <template
      v-if="!isDesktop"
      #dock
    >
      <FlowField mode="home" />
    </template>
  </AppScreen>
</template>
