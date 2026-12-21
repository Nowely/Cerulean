<script setup lang="ts">
// Lazy-loaded in-app QR camera scanner using the browser's native BarcodeDetector API where available.
// On browsers without BarcodeDetector (e.g. Safari), directs the user cleanly to the phone's regular Camera app
// (which opens Cerulean directly via the #sync= magic link) or connection-string paste.
import { onBeforeUnmount, onMounted, ref, useTemplateRef } from 'vue'
import { parseSyncInput } from '~/domain/syncShare'

const emit = defineEmits<{ detected: [raw: string], cancel: [] }>()

interface BarcodeDetectorLike {
  detect: (source: ImageBitmapSource) => Promise<{ rawValue?: string }[]>
}
interface BarcodeDetectorCtor {
  new (opts?: { formats?: string[] }): BarcodeDetectorLike
  getSupportedFormats?: () => Promise<string[]>
}

const videoEl = useTemplateRef<HTMLVideoElement>('videoEl')
const status = ref<'starting' | 'scanning' | 'unsupported' | 'denied' | 'error'>('starting')
const wrongCode = ref(false)

let stream: MediaStream | null = null
let timer: ReturnType<typeof setTimeout> | undefined
let stopped = false

function stopCamera() {
  stopped = true
  clearTimeout(timer)
  timer = undefined
  if (stream) {
    for (const track of stream.getTracks()) track.stop()
    stream = null
  }
  if (videoEl.value) videoEl.value.srcObject = null
}

onMounted(async () => {
  const Ctor = (window as unknown as { BarcodeDetector?: BarcodeDetectorCtor }).BarcodeDetector
  if (!Ctor || !navigator.mediaDevices?.getUserMedia) {
    status.value = 'unsupported'
    return
  }
  if (Ctor.getSupportedFormats) {
    const formats = await Ctor.getSupportedFormats().catch((): string[] => [])
    if (stopped) return
    if (!formats.includes('qr_code')) {
      status.value = 'unsupported'
      return
    }
  }
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: { ideal: 'environment' } },
      audio: false
    })
    if (stopped) {
      stopCamera()
      return
    }
    const video = videoEl.value
    if (!video) {
      stopCamera()
      return
    }
    video.srcObject = stream
    await video.play()
    if (stopped) {
      stopCamera()
      return
    }
    status.value = 'scanning'
    const detector = new Ctor({ formats: ['qr_code'] })
    let missTicks = 0
    const tick = async () => {
      if (stopped || !videoEl.value) return
      try {
        if (videoEl.value.readyState >= 2) {
          const hits = await detector.detect(videoEl.value)
          if (stopped) return
          let sawWrong = false
          for (const h of hits) {
            const raw = h.rawValue?.trim()
            if (!raw) continue
            if (parseSyncInput(raw)) {
              wrongCode.value = false
              navigator.vibrate?.(15)
              stopCamera()
              emit('detected', raw)
              return
            }
            sawWrong = true
          }
          if (sawWrong) {
            wrongCode.value = true
            missTicks = 0
          } else if (wrongCode.value && ++missTicks >= 6) {
            wrongCode.value = false
            missTicks = 0
          }
        }
      } catch {
        // Ignore single-frame detection glitches
      }
      if (!stopped) timer = setTimeout(() => void tick(), 160)
    }
    timer = setTimeout(() => void tick(), 160)
  } catch (err) {
    stopCamera()
    const name = (err as { name?: string } | null)?.name ?? ''
    status.value = name === 'NotAllowedError' || name === 'PermissionDeniedError' ? 'denied' : 'error'
  }
})

onBeforeUnmount(stopCamera)
</script>

<template>
  <div class="flex flex-col gap-3 px-2 pt-1 pb-2">
    <div
      v-if="status === 'starting' || status === 'scanning'"
      class="relative overflow-hidden rounded-card bg-card"
    >
      <video
        ref="videoEl"
        playsinline
        muted
        class="aspect-square w-full object-cover"
      />
      <div
        class="pointer-events-none absolute inset-0 flex items-center justify-center"
        aria-hidden="true"
      >
        <div class="size-48 rounded-2xl border-2 border-accent/80 shadow-float" />
      </div>
      <p
        v-if="status === 'starting'"
        class="absolute inset-x-0 bottom-3 text-center text-xs font-medium text-highlighted"
      >
        Включаем камеру…
      </p>
    </div>

    <div
      v-else
      class="flex flex-col items-center gap-2 rounded-card bg-card px-4 py-6 text-center"
    >
      <UIcon
        name="i-lucide-camera-off"
        class="size-7 text-dimmed"
      />
      <p class="text-sm font-medium text-highlighted">
        {{ status === 'denied' ? 'Нет доступа к камере' : status === 'unsupported' ? 'Камера в браузере не поддерживается' : 'Не удалось открыть камеру' }}
      </p>
      <p class="text-13 leading-snug text-toned">
        Наведите на QR-код обычную камеру телефона — она откроет Cerulean сразу с настройками. Или вставьте скопированную строку подключения.
      </p>
    </div>

    <p
      v-if="wrongCode && status === 'scanning'"
      class="text-center text-13 text-warn-ink"
      role="status"
    >
      Это не QR-код синхронизации Cerulean
    </p>
    <p
      v-else-if="status === 'scanning'"
      class="text-center text-13 text-toned"
    >
      Наведите камеру на QR-код на другом устройстве
    </p>

    <div class="flex justify-end">
      <UButton
        size="lg"
        class="lg:h-9 lg:text-sm"
        @click="emit('cancel')"
      >
        Назад
      </UButton>
    </div>
  </div>
</template>
