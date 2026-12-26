<script setup lang="ts">
import { onBeforeUnmount, onMounted } from 'vue'
import { useColorMode, useRoute, useRouter } from '#imports'
import { useDataStore } from '~/stores/data'
import { useCloudStore } from '~/stores/cloud'
import { useShareStore } from '~/stores/share'
import { captureInviteHash, takeInviteHash } from '~/utils/inviteHash'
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

function captureIncoming(): 'page' | 'sync' | undefined {
  captureInviteHash()
  const item = takeInviteHash()
  if (!item) return
  const { hash, pathname } = item
  if (hash.startsWith('#sync=')) {
    if (captureSyncHash(hash)) return 'sync'
  } else if (capturePageShareHash(hash, pathname)) {
    return 'page'
  }
}

function openInvite(kind: ReturnType<typeof captureIncoming>) {
  if (kind === 'sync') void router.replace({ path: '/settings', query: { sync: null } })
  if (kind === 'page' && route.path !== '/share') void router.replace({ path: '/share' })
}

let incoming = captureIncoming()
function onHashChange() {
  incoming = captureIncoming()
  if (data.ready) openInvite(incoming)
}

onMounted(async () => {
  window.addEventListener('popstate', captureInviteHash, true)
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
  openInvite(incoming)
})

onBeforeUnmount(() => {
  window.removeEventListener('popstate', captureInviteHash, true)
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
