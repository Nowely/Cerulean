// Поиск: a sheet on mobile, a ⌘K palette on desktop; ?find in the URL so back closes it
import { computed } from 'vue'
import { useRoute, useRouter } from '#imports'

export function useFind() {
  const route = useRoute()
  const router = useRouter()
  const isOpen = computed(() => route.query.find !== undefined)

  function withoutFind() {
    const { find: _f, in: _i, findStatus: _s, ...query } = route.query
    return query
  }

  function open() {
    if (!isOpen.value) void router.push({ query: { ...withoutFind(), find: null } })
  }

  function close() {
    if (!isOpen.value) return
    if (window.history.state?.back) router.back()
    else void router.replace({ query: withoutFind() })
  }

  return { isOpen, open, close }
}
