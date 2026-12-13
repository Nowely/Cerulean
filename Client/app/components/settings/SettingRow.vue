<script setup lang="ts">
// One line of Настройки. On a phone: icon, name with a hint, the value on the right; a line that opens
// something (a sheet, a screen, a file picker) is one big button with a chevron, and choices go under the name.
// On desktop: name and hint on the left, the control on the right, hairlines between lines.
import { useScreen } from '~/composables/useScreen'
import { nb } from '~/domain/text'

withDefaults(defineProps<{
  label: string
  icon: string
  hint?: string
  /** Desktop hint when it differs from the phone one */
  deskHint?: string
  hintTone?: 'warn'
  /** Desktop: a state dot before the hint («● Работает · gpt-6-luna»); faint while not yet checked */
  dot?: 'ok' | 'warn' | 'faint'
  /** Phone: a warn dot before the hint too, when the hint says something stopped («Синхронизация») */
  warnDot?: boolean
  /** Phone: the value at the right end of the line */
  value?: string
  /** Phone: an accent value is what a tap does («Включить», «Сейчас») */
  valueTone?: 'accent'
  /** Phone: a value that doesn't fit beside a one-line hint goes whole under it, never cut («OpenRouter · sk-…9f2c») */
  valueWraps?: boolean
  /** Phone: the whole line is a button */
  opens?: boolean
  /** Phone: a line that acts at once has no chevron */
  acts?: boolean
  /** Phone: the control goes under the name at full width (segmented choices) */
  below?: boolean
  /** Phone: the line is the dangerous action, in warn ink */
  tone?: 'warn'
  /** Row is unavailable right now (e.g. needs a model key) */
  dimmed?: boolean
}>(), { hint: undefined, deskHint: undefined, hintTone: undefined, dot: undefined, value: undefined, valueTone: undefined, tone: undefined })
defineEmits<{ open: [] }>()
const { isDesktop } = useScreen()
</script>

<template>
  <div
    v-if="isDesktop"
    class="flex flex-wrap items-center gap-x-5 gap-y-2 border-t border-line py-2.5 first-of-type:border-t-0"
  >
    <div class="min-w-0 flex-[1_1_16rem]">
      <!-- The name stays ink; on desktop the warning is the button's («Удалить всё») -->
      <div
        class="text-sm font-medium"
        :class="dimmed ? 'text-dimmed' : 'text-highlighted'"
      >
        {{ label }}
      </div>
      <p
        v-if="deskHint ?? hint"
        class="mt-0.5 text-13 leading-snug"
        :class="[hintTone === 'warn' && !deskHint ? 'text-warn-ink' : 'text-toned', dot ? 'flex items-center gap-2' : '']"
      >
        <span
          v-if="dot"
          class="size-2 shrink-0 rounded-full"
          :class="{ ok: 'bg-ok', warn: 'bg-warn', faint: 'bg-faint' }[dot]"
          aria-hidden="true"
        />{{ nb(deskHint ?? hint ?? '') }}
      </p>
    </div>
    <slot />
    <slot name="after" />
  </div>

  <template v-else>
    <component
      :is="opens ? 'button' : 'div'"
      :type="opens ? 'button' : undefined"
      class="flex min-h-11 w-full items-start gap-2.5 border-t border-line px-4 py-2 text-left transition-colors first:border-t-0"
      :class="[opens ? 'cursor-pointer hover:bg-hover active:bg-pressed' : '', tone === 'warn' ? 'text-warn-ink' : dimmed ? 'text-dimmed' : 'text-highlighted']"
      @click="opens && $emit('open')"
    >
      <UIcon
        :name="icon"
        class="mt-0.5 size-4 shrink-0"
        :class="tone === 'warn' ? '' : dimmed ? 'text-dimmed' : 'text-toned'"
      />
      <span
        class="min-w-0 flex-1"
        :class="valueWraps ? 'flex flex-wrap items-center gap-x-3 gap-y-0.5' : ''"
      >
        <span :class="valueWraps ? 'min-w-0 flex-auto' : 'block'">
          <span class="block text-sm font-medium">{{ label }}</span>
          <span
            v-if="hint"
            class="mt-0.5 block text-xs leading-snug"
            :class="[hintTone === 'warn' ? 'text-warn-ink' : 'text-toned', valueWraps ? 'truncate' : '']"
          ><span
            v-if="warnDot"
            class="mr-1.5 inline-block size-2 rounded-full bg-warn align-[1px]"
            aria-hidden="true"
          />{{ nb(hint) }}</span>
        </span>
        <span
          v-if="value && valueWraps"
          class="text-13 whitespace-nowrap text-toned"
        >{{ value }}</span>
      </span>
      <span
        v-if="value && !valueWraps"
        class="max-w-[45%] shrink-0 self-center truncate text-13"
        :class="valueTone === 'accent' ? 'font-medium text-accent-ink' : 'text-toned'"
      >{{ value }}</span>
      <span
        v-if="!opens && !below && $slots.default"
        class="self-center"
      >
        <slot />
      </span>
      <UIcon
        v-if="opens && !acts && tone !== 'warn'"
        name="i-lucide-chevron-right"
        class="size-4 shrink-0 self-center text-dimmed"
      />
    </component>
    <div
      v-if="below && !opens"
      class="px-4 pb-2.5"
    >
      <slot />
    </div>
    <slot name="after" />
  </template>
</template>
