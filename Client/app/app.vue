<script setup lang="ts">
import { onBeforeUnmount, onMounted } from 'vue'
import { useColorMode, useRoute, useRouter } from '#imports'
import { useDataStore } from '~/stores/data'
import { useCloudStore } from '~/stores/cloud'
import { useShareStore } from '~/stores/share'
import { captureSyncHash } from '~/composables/usePendingSyncShare'
import { capturePageShareHash } from '~/composables/usePendingPageShare'
import AppShell from '~/components/shell/AppShell.vue'
// The same skeleton index.html shows before the app starts: no blank screen while the data is read (v22, G18)
import skeleton from '~/spa-loading-template.html?raw'

const data = useDataStore()
const cloud = useCloudStore()
const share = useShareStore()
const route = useRoute()
const router = useRouter()
const colorMode = useColorMode()

// Immediately capture and scrub any incoming #sync=, #s3=, or #snapshot= hash from the address bar before data loads
let incomingSync = captureSyncHash()
let incomingPageShare = capturePageShareHash()

function openCapturedSync() {
  void router.replace({ path: '/settings', query: { sync: null } })
}

function openCapturedPageShare() {
  if (route.path !== '/share') void router.replace({ path: '/share' })
}

function onHashChange() {
  if (captureSyncHash()) openCapturedSync()
  else if (capturePageShareHash()) openCapturedPageShare()
}

onMounted(async () => {
  window.addEventListener('hashchange', onHashChange)
  await data.init({ demo: route.query.demo !== undefined })
  // Sync (when connected) starts once the data is read; the theme follows the person too, through color-mode
  cloud.start({
    get: () => colorMode.preference,
    set: (v) => {
      colorMode.preference = v
    }
  })
  share.start()
  if (incomingSync) {
    incomingSync = null
    openCapturedSync()
  } else if (incomingPageShare) {
    incomingPageShare = null
    openCapturedPageShare()
  }
})

onBeforeUnmount(() => {
  window.removeEventListener('hashchange', onHashChange)
})
</script>

<template>
  <NuxtPwaManifest />
  <UApp
    :toaster="null"
    :tooltip="{ delayDuration: 400 }"
  >
    <AppShell v-if="data.ready">
      <NuxtPage />
    </AppShell>
    <!-- eslint-disable vue/no-v-html -- our own static markup -->
    <div
      v-else
      class="contents"
      v-html="skeleton"
    />
    <!-- eslint-enable vue/no-v-html -->
  </UApp>
</template>
