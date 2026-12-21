import { setImmediate as nextTask } from 'node:timers/promises'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { effectScope, ref } from 'vue'
import { createRouter, type Router, type RouterHistory, type HistoryState } from 'vue-router'
import { useBackHistory, useBackLayer, useScreenScroll } from '../app/composables/useBackLayer'
import { useRecordFrom } from '../app/composables/useRightPage'
import { newRecord } from '../app/domain/factory'
import { withBackLayers } from '../app/utils/backHistory'

const current = vi.hoisted(() => ({ router: null as Router | null }))
vi.mock('#imports', () => ({ useRouter: () => current.router, useRoute: () => current.router!.currentRoute.value }))
vi.mock('~/stores/data', () => ({
  useDataStore: () => ({
    pages: { tasks: { id: 'tasks' } },
    routePage: (id: string) => id === 'old-today' ? { id: 'today' } : undefined
  })
}))

const scopes: ReturnType<typeof effectScope>[] = []
afterEach(() => {
  scopes.reverse().forEach(scope => scope.stop())
  scopes.length = 0
  vi.unstubAllGlobals()
})

async function setup() {
  type Listener = Parameters<RouterHistory['listen']>[0]
  const listeners = new Set<Listener>()
  const entries: { path: string, state: HistoryState }[] = [{ path: '/', state: { position: 0 } }]
  let position = 0
  let pendingPops = 0
  async function tick() {
    // Let router microtasks settle, including any follow-up traversal queued by a pop.
    do {
      await nextTask()
    } while (pendingPops)
  }
  const history = withBackLayers({
    base: '',
    createHref: path => path,
    listen(callback) {
      listeners.add(callback)
      return () => listeners.delete(callback)
    },
    destroy() {
      listeners.clear()
    },
    get location() { return entries[position]!.path },
    get state() { return entries[position]!.state },
    push(path: string, state?: HistoryState) {
      entries.splice(position + 1)
      entries.push({ path, state: { ...state, position: ++position } })
    },
    replace(path: string, state?: HistoryState) {
      entries[position] = { path, state: { ...state, position } }
      // Native replaceState preserves Forward. Vue Router's SSR memory history
      // truncates it, so it cannot model this browser-history regression.
    },
    go(delta: number, trigger = true) {
      // Native traversals deliver separate tasks, with microtasks between pops.
      pendingPops++
      setImmediate(() => {
        pendingPops--
        const next = Math.max(0, Math.min(entries.length - 1, position + delta))
        if (next === position) return
        const actual = next - position
        const from = entries[position]!.path
        position = next
        if (trigger) {
          const info = { type: 'pop', delta: actual, direction: actual < 0 ? 'back' : 'forward' } as Parameters<Listener>[2]
          for (const listener of listeners) listener(entries[position]!.path, from, info)
        }
      })
    }
  })
  const router = createRouter({ history, routes: ['/', '/page', '/record'].map(path => ({ path, component: {} })) })
  current.router = router
  await router.push('/')
  let scope = effectScope()
  scopes.push(scope)
  scope.run(useBackHistory)
  await router.push('/page')
  function layer(order = 1, keep = false) {
    const active = ref(false)
    const close = vi.fn(() => {
      active.value = false
    })
    scope.run(() => useBackLayer(() => active.value, close, order, () => keep))
    return { active, close }
  }
  function reload() {
    scope.stop()
    scope = effectScope()
    scopes.push(scope)
    scope.run(useBackHistory)
  }
  return { router, history, layer, reload, tick }
}

describe('system Back layers', () => {
  it('resolves a record’s previous page after Today changes its ID', async () => {
    const { router } = await setup()
    await router.push('/record')
    const state = { back: '/p/old-today' }
    vi.stubGlobal('window', { history: { state } })
    const from = useRecordFrom()
    const record = newRecord({ pageId: 'tasks', text: 'Task' })
    expect(from(record)?.id).toBe('today')
    state.back = '/p/missing'
    expect(from(record)?.id).toBe('tasks')
  })

  it('keeps the mounted list entry only when replacing the same system page', async () => {
    const { router, history, tick } = await setup()
    router.addRoute({
      path: '/p/:id',
      component: {},
      meta: { key: route => route.path.endsWith('-inbox') ? '/p/system/inbox' : route.path }
    })
    await router.push('/p/old-inbox')
    const currentScroll = useScreenScroll()
    const list = currentScroll()
    await router.replace('/p/new-inbox')
    expect(currentScroll()).toBe(list)
    list.viewId = 'later'
    list.listLimit = 200
    currentScroll().top = 500
    await router.push('/record')
    history.go(-1)
    await tick()
    expect(currentScroll()).toEqual({ viewId: 'later', listLimit: 200, top: 500 })
    await router.push('/p/old-inbox')
    expect(currentScroll()).toEqual({ top: 0 })
    currentScroll().top = 80
    await router.replace('/p/other')
    expect(currentScroll()).toEqual({ top: 0 })
  })

  it('restores each visit on Back and Forward, but starts a fresh push at the top', async () => {
    const { router, history, tick } = await setup()
    const currentScroll = useScreenScroll()
    currentScroll().top = 500
    currentScroll().viewId = 'later'
    currentScroll().listLimit = 300
    await router.push('/record')
    currentScroll().top = 80
    await router.push('/page')
    expect(currentScroll().top).toBe(0)
    expect(currentScroll().viewId).toBeUndefined()
    expect(currentScroll().listLimit).toBeUndefined()
    currentScroll().top = 300
    for (const [step, top] of [[-1, 80], [-1, 500], [1, 80], [1, 300], [-1, 80]] as const) {
      history.go(step)
      await tick()
      expect(currentScroll().top).toBe(top)
      expect(currentScroll().viewId).toBe(top === 500 ? 'later' : undefined)
      expect(currentScroll().listLimit).toBe(top === 500 ? 300 : undefined)
    }
    // Same URL and position as the discarded Forward entry.
    await router.push('/page')
    expect(currentScroll().top).toBe(0)
  })

  it('keeps the underlying scroll position through menus and query overlays', async () => {
    const { router, history, layer, tick } = await setup()
    const currentScroll = useScreenScroll()
    const page = currentScroll()
    page.top = 500
    layer().active.value = true
    await tick()
    history.go(-1)
    await tick()
    expect(currentScroll()).toBe(page)
    await router.push('/page?find')
    expect(currentScroll()).toBe(page)
    await router.push('/record')
    history.go(-1)
    await tick()
    expect(currentScroll().top).toBe(500)
    history.go(-1)
    await tick()
    expect(currentScroll().top).toBe(500)
  })

  it('closes places before the field, then returns to the previous route', async () => {
    const { router, history, layer, tick } = await setup()
    const navigate = vi.fn(() => undefined)
    router.beforeEach(navigate)
    const places = layer()
    const field = layer(0)
    places.active.value = true
    field.active.value = true
    await tick()
    history.go(-1)
    await tick()
    expect(places.active.value).toBe(false)
    expect(field.active.value).toBe(true)
    expect(router.currentRoute.value.path).toBe('/page')
    expect(navigate).not.toHaveBeenCalled()
    history.go(-1)
    await tick()
    expect(field.close).toHaveBeenCalledOnce()
    expect(router.currentRoute.value.path).toBe('/page')
    expect(navigate).not.toHaveBeenCalled()
    history.go(-1)
    await tick()
    expect(router.currentRoute.value.path).toBe('/')
    expect(navigate).toHaveBeenCalledOnce()
  })

  it('removes the layer entry on outside close', async () => {
    const { router, history, layer, tick } = await setup()
    const menu = layer()
    menu.active.value = true
    await tick()
    menu.active.value = false
    await tick()
    history.go(-1)
    await tick()
    expect(router.currentRoute.value.path).toBe('/')
  })

  it('serializes close followed immediately by navigation', async () => {
    const { router, history, layer, tick } = await setup()
    const menu = layer()
    menu.active.value = true
    await tick()
    menu.active.value = false
    await router.push('/record')
    expect(router.currentRoute.value.path).toBe('/record')
    history.go(-1)
    await tick()
    expect(router.currentRoute.value.path).toBe('/page')
    history.go(-1)
    await tick()
    expect(router.currentRoute.value.path).toBe('/')
  })

  it('replaces a closed picker with its editor without a dead picker entry', async () => {
    const { router, history, layer, tick } = await setup()
    const picker = layer()
    const editor = layer()
    picker.active.value = true
    await tick()
    picker.active.value = false
    editor.active.value = true
    await tick()
    history.go(-1)
    await tick()
    expect(editor.active.value).toBe(false)
    expect(router.currentRoute.value.path).toBe('/page')
    history.go(-1)
    await tick()
    expect(router.currentRoute.value.path).toBe('/')
  })

  it('does not replay a closed action on Forward', async () => {
    const { history, layer, tick } = await setup()
    const menu = layer()
    menu.active.value = true
    await tick()
    history.go(-1)
    await tick()
    const base = history.state.position
    history.go(1)
    await tick()
    expect(history.state.position).toBe(base)
    expect(menu.active.value).toBe(false)
    expect(menu.close).toHaveBeenCalledOnce()
  })

  it('handles two consecutive Back events without undoing the route traversal', async () => {
    const { router, history, layer, tick } = await setup()
    const menu = layer()
    menu.active.value = true
    await tick()
    history.go(-1)
    history.go(-1)
    await tick()
    expect(menu.active.value).toBe(false)
    expect(router.currentRoute.value.path).toBe('/')
    expect(router.listening).toBe(true)
  })

  it('cleans up all nested levels when their parent closes', async () => {
    const { router, history, layer, tick } = await setup()
    const parent = layer()
    const child = layer(2)
    const grandchild = layer(3)
    parent.active.value = true
    child.active.value = true
    grandchild.active.value = true
    await tick()
    parent.active.value = false
    await tick()
    expect(child.active.value).toBe(false)
    expect(grandchild.active.value).toBe(false)
    history.go(-1)
    await tick()
    expect(router.currentRoute.value.path).toBe('/')
  })

  it('cleans up an open layer before route replace', async () => {
    const { router, history, layer, tick } = await setup()
    const menu = layer()
    menu.active.value = true
    await tick()
    await router.replace('/record')
    expect(menu.active.value).toBe(false)
    history.go(-1)
    await tick()
    expect(router.currentRoute.value.path).toBe('/')
  })

  it('keeps a reopen requested while explicit close is traversing history', async () => {
    const { router, history, layer, tick } = await setup()
    const menu = layer()
    menu.active.value = true
    await tick()
    menu.active.value = false
    await Promise.resolve()
    menu.active.value = true
    await tick()
    expect(menu.active.value).toBe(true)
    history.go(-1)
    await tick()
    expect(menu.active.value).toBe(false)
    expect(router.currentRoute.value.path).toBe('/page')
    history.go(-1)
    await tick()
    expect(router.currentRoute.value.path).toBe('/')
  })

  it.each([1, 3])('unwinds %i stale layers on reload without navigating or losing the route below', async (depth) => {
    const { router, history, layer, reload, tick } = await setup()
    const base = history.state.position
    const navigate = vi.fn(() => undefined)
    router.beforeEach(navigate)
    for (let n = 0; n < depth; n++) layer(n).active.value = true
    await tick()
    reload()
    await tick()
    expect(history.state.position).toBe(base)
    expect(router.currentRoute.value.path).toBe('/page')
    expect(navigate).not.toHaveBeenCalled()
    history.go(-1)
    await tick()
    expect(router.currentRoute.value.path).toBe('/')
    history.go(1)
    await tick()
    expect(router.currentRoute.value.path).toBe('/page')
    expect(history.state.position).toBe(base)
  })

  it('unwinds stale generations stacked by older versions and ignores them on Forward', async () => {
    const { router, history, reload, tick } = await setup()
    const base = history.state.position
    history.push('/page', { ceruleanLayers: { owner: 'old', ids: [1] } })
    history.push('/page', { ceruleanLayers: { owner: 'old', ids: [1, 2] } })
    history.push('/page', { ceruleanLayers: { owner: 'later', ids: [1] } })
    reload()
    await tick()
    expect(history.state.position).toBe(base)
    history.go(3)
    await tick()
    expect(history.state.position).toBe(base)
    expect(router.currentRoute.value.path).toBe('/page')
    await router.push('/record')
    history.go(-1)
    await tick()
    expect(router.currentRoute.value.path).toBe('/page')
    history.go(-1)
    await tick()
    expect(router.currentRoute.value.path).toBe('/')
  })

  it('keeps the desktop field across route push, then closes it before route Back', async () => {
    const { router, history, layer, tick } = await setup()
    const field = layer(0, true)
    field.active.value = true
    await tick()
    await router.push('/record')
    await tick()
    expect(field.active.value).toBe(true)
    expect(field.close).not.toHaveBeenCalled()
    history.go(-1)
    await tick()
    expect(field.active.value).toBe(false)
    expect(router.currentRoute.value.path).toBe('/record')
    history.go(-1)
    await tick()
    expect(router.currentRoute.value.path).toBe('/page')
    history.go(1)
    await tick()
    expect(router.currentRoute.value.path).toBe('/record')
  })

  it('keeps the desktop field if a route guard cancels the navigation', async () => {
    const { router, history, layer, tick } = await setup()
    const field = layer(0, true)
    field.active.value = true
    await tick()
    router.beforeEach(() => false)
    await router.push('/record')
    await tick()
    expect(field.active.value).toBe(true)
    expect(field.close).not.toHaveBeenCalled()
    expect(router.currentRoute.value.path).toBe('/page')
    history.go(-1)
    await tick()
    expect(field.active.value).toBe(false)
    expect(router.currentRoute.value.path).toBe('/page')
  })

  it('does not call close() on a layer deactivated programmatically while still closing active children', async () => {
    const { router, history, layer, tick } = await setup()
    const parent = layer(1)
    const child = layer(2)
    parent.active.value = true
    child.active.value = true
    await tick()
    parent.active.value = false
    await tick()
    expect(parent.close).not.toHaveBeenCalled()
    expect(child.close).toHaveBeenCalledOnce()
    expect(child.active.value).toBe(false)
    history.go(-1)
    await tick()
    expect(router.currentRoute.value.path).toBe('/')
  })

  it('re-arms the Back guard when a layer refuses to close (keepOpen)', async () => {
    const { router, history, tick } = await setup()
    const active = ref(true)
    const locked = ref(true)
    const close = vi.fn(() => {
      if (!locked.value) active.value = false
    })
    const scope = effectScope()
    scopes.push(scope)
    scope.run(() => useBackLayer(() => active.value, close))
    await tick()

    // First Back: blocked by locked layer, stays on /page and re-arms guard
    history.go(-1)
    await tick()
    expect(close).toHaveBeenCalledTimes(1)
    expect(active.value).toBe(true)
    expect(router.currentRoute.value.path).toBe('/page')

    // Second Back while still locked: must STILL stay on /page
    history.go(-1)
    await tick()
    expect(close).toHaveBeenCalledTimes(2)
    expect(active.value).toBe(true)
    expect(router.currentRoute.value.path).toBe('/page')

    // Unlock and press Back: closes the layer, then next Back leaves /page
    locked.value = false
    history.go(-1)
    await tick()
    expect(active.value).toBe(false)
    expect(router.currentRoute.value.path).toBe('/page')
    history.go(-1)
    await tick()
    expect(router.currentRoute.value.path).toBe('/')
  })
})
