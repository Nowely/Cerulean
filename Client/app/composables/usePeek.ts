// Unified direct navigation for pages and records on both phone and desktop.
// Retires the mobile ?peek= preview drawer while keeping decodeTarget/pathOf so legacy ?peek= links redirect cleanly.
import { computed } from 'vue'
import { useRoute, useRouter } from '#imports'
import type { Id } from '~/domain/types'

export type Target = { kind: 'page', id: Id } | { kind: 'record', id: Id }

export function encodeTarget(t: Target): string {
  return `${t.kind === 'page' ? 'p' : 'r'}:${t.id}`
}

export function decodeTarget(v: unknown): Target | null {
  if (typeof v !== 'string') return null
  const [k, id] = v.split(':')
  if (!id) return null
  return k === 'p' ? { kind: 'page', id } : k === 'r' ? { kind: 'record', id } : null
}

export function pathOf(t: Target): string {
  return t.kind === 'page' ? `/p/${t.id}` : `/r/${t.id}`
}

export function usePeek() {
  const route = useRoute()
  const router = useRouter()
  const target = computed(() => decodeTarget(route.query.peek))

  function peek(t: Target) {
    void router.push(pathOf(t))
  }

  function close() {
    if (!route.query.peek) return
    const { peek: _, ...query } = route.query
    void router.replace({ query })
  }

  function open(t: Target) {
    void router.replace(pathOf(t))
  }

  return { target, peek, close, open }
}
