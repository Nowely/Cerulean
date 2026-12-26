import type { RouterConfig } from '@nuxt/schema'
import { createMemoryHistory, createWebHistory } from 'vue-router'
import { captureInviteHash } from './utils/inviteHash'
import { withBackLayers } from './utils/backHistory'

export default {
  history: (base) => {
    if (import.meta.client) captureInviteHash()
    return withBackLayers(import.meta.client ? createWebHistory(base) : createMemoryHistory(base))
  }
} satisfies RouterConfig
