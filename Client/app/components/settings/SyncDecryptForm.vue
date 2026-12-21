<script setup lang="ts">
// Passphrase prompt for decrypting incoming v1e. encrypted Cerulean sync links and tokens.
import { onBeforeUnmount, ref } from 'vue'
import { useScreen } from '~/composables/useScreen'
import type { S3Config } from '~/domain/s3'
import { decryptSyncToken, SyncShareError } from '~/domain/syncShare'

const props = defineProps<{
  token: string
}>()

const emit = defineEmits<{
  decrypted: [config: S3Config]
  back: []
}>()

const { isDesktop } = useScreen()

const decryptPass = ref('')
const decryptShown = ref(false)
const decrypting = ref(false)
const decryptError = ref<string | null>(null)
let decryptSeq = 0

async function submitDecrypt() {
  if (!props.token || !decryptPass.value.trim() || decrypting.value) return
  const ticket = ++decryptSeq
  decrypting.value = true
  decryptError.value = null
  try {
    const cfg = await decryptSyncToken(props.token, decryptPass.value)
    if (ticket !== decryptSeq) return
    emit('decrypted', cfg)
  } catch (err) {
    if (ticket !== decryptSeq) return
    decryptError.value = err instanceof SyncShareError ? err.message : 'Неверный пароль или повреждённая строка подключения'
  } finally {
    if (ticket === decryptSeq) decrypting.value = false
  }
}

onBeforeUnmount(() => {
  decryptSeq++
})
</script>

<template>
  <form
    class="flex flex-col gap-3 px-2 pt-1 pb-2"
    data-sync-decrypt-form
    @submit.prevent="submitDecrypt"
  >
    <p class="text-sm leading-snug text-toned">
      Строка подключения защищена паролем (AES-256). Введите пароль, чтобы подставить настройки бакета.
    </p>
    <div>
      <label class="block">
        <span class="block pb-1 text-caption text-toned">Пароль</span>
        <UInput
          v-model="decryptPass"
          :type="decryptShown ? 'text' : 'password'"
          placeholder="xxxx-xxxx-xxxx"
          autocomplete="off"
          autocapitalize="off"
          spellcheck="false"
          autofocus
          size="lg"
          class="w-full"
          :aria-invalid="Boolean(decryptError)"
          :ui="{ base: decryptError ? 'font-mono ring-warn md:text-input' : 'font-mono md:text-input' }"
          data-sync-decrypt-input
        >
          <template #trailing>
            <UButton
              :icon="decryptShown ? 'i-lucide-eye-off' : 'i-lucide-eye'"
              variant="ghost"
              square
              size="sm"
              class="hit-44 relative"
              :aria-label="decryptShown ? 'Скрыть пароль' : 'Показать пароль'"
              :title="isDesktop ? (decryptShown ? 'Скрыть пароль' : 'Показать пароль') : undefined"
              @click="decryptShown = !decryptShown"
            />
          </template>
        </UInput>
      </label>
      <span
        v-if="decryptError"
        class="mt-1 block text-13 text-warn-ink"
        role="alert"
      >{{ decryptError }}</span>
    </div>
    <div class="flex items-center justify-end gap-2 pt-1">
      <UButton
        size="lg"
        @click="emit('back')"
      >
        Назад
      </UButton>
      <UButton
        type="submit"
        color="primary"
        variant="solid"
        size="lg"
        :loading="decrypting"
        :disabled="!decryptPass.trim() || decrypting"
        data-sync-decrypt-submit
      >
        {{ decrypting ? 'Расшифровка…' : 'Расшифровать' }}
      </UButton>
    </div>
  </form>
</template>
