// Shared-page binding & merge persistence helpers for useDataStore.
// Zero db/* imports: all storage & broadcast coordination flows through callbacks supplied by stores/data.ts.
import type { ComputedRef, Ref } from 'vue'
import type { Id, Page, Rec } from '~/domain/types'
import { noneGone, stampOf, type Gone, type SyncKind } from '~/domain/bucket'
import { mentionIds, remapMentions } from '~/domain/body'
import { uid } from '~/domain/ids'
import { YANDEX, type S3Config } from '~/domain/s3'
import { emptyShareRuntime, type ShareBinding, type ShareBindingEntry, type ShareRuntimeState, type ShareS3DefaultEntry } from '~/domain/sharedCrypto'
import { materializeSharedPage, toRoomRecId, type SharedMergeResult, type SharedPageDoc } from '~/domain/sharedPage'
import { clonePlain, type BatchWriter, type RunBatch, type Staged, type SyncEntity } from './helpers'

export interface ShareDataActionsContext {
  pages: Ref<Record<Id, Page>>
  records: Ref<Record<Id, Rec>>
  livePages: ComputedRef<Page[]>
  gone: Ref<Gone>
  shares: Ref<Record<Id, ShareBindingEntry>>
  shareState: Ref<Record<Id, ShareRuntimeState>>
  shareS3: Ref<ShareS3DefaultEntry | null>
  hasStorage: () => boolean
  getDatasetId: () => string | undefined
  isReplacing: () => boolean
  getSeq: () => number
  getTouched: (key: string) => number
  beginTouchScope: (start?: number) => () => void
  runBatch: RunBatch
  savePageWithRecords: (page: Page, created: Rec[], pageMode: 'create' | 'edit') => void
  saveMeta: (key: string, value: unknown, remote?: boolean, writer?: BatchWriter | null) => void
  take: (kind: SyncKind, id: Id, value: SyncEntity | undefined) => void
  tell: (kind: SyncKind | 'meta', ids: Id[], remote?: boolean) => void
  stamp: () => number
  see: (at: number | undefined) => void
  changed: () => void
}

/**
 * Clones any existing local records whose IDs collide with an incoming live shared-room join
 * (for example, after detaching a shared page to keep a personal copy and later rejoining the same room),
 * and remaps parent/link/mention references on remaining records and pages so the personal copy stays intact.
 */
function rehomeCollidingForeignRecords(
  incomingIds: ReadonlySet<Id>,
  allPages: Page[],
  allRecords: Rec[],
  nextStamp: () => number
): { clonedRecords: Rec[], updatedRecords: Rec[], updatedPages: Page[] } {
  const idMap = new Map<Id, Id>()
  for (const r of allRecords) {
    if (incomingIds.has(r.id)) idMap.set(r.id, uid('r'))
  }
  if (!idMap.size) return { clonedRecords: [], updatedRecords: [], updatedPages: [] }

  const to = (id: Id) => idMap.get(id) ?? id
  const hits = (id: Id | null | undefined) => Boolean(id && idMap.has(id))
  const clonedRecords: Rec[] = []
  const updatedRecords: Rec[] = []
  const updatedPages: Page[] = []

  for (const r of allRecords) {
    const newId = idMap.get(r.id)
    const bodyHasHit = Boolean(r.body && mentionIds(r.body).some(hits))
    const refsHit = hits(r.parentId) || Boolean(r.links?.some(hits)) || Boolean(r.mentions?.some(hits)) || bodyHasHit
    if (!newId && !refsHit) continue
    const copy = clonePlain(r)
    if (newId) copy.id = newId
    if (copy.parentId) copy.parentId = to(copy.parentId)
    if (copy.links?.length) copy.links = copy.links.map(to)
    if (copy.body) {
      copy.body = remapMentions(copy.body, to)
      const nextMentions = mentionIds(copy.body)
      if (nextMentions.length) copy.mentions = nextMentions
      else delete copy.mentions
    } else if (copy.mentions?.length) {
      copy.mentions = copy.mentions.map(to)
    }
    copy.updatedAt = nextStamp()
    if (newId) clonedRecords.push(copy)
    else updatedRecords.push(copy)
  }

  for (const p of allPages) {
    const bodyHit = Boolean(p.body && mentionIds(p.body).some(hits))
    const mentionsHit = Boolean(p.mentions?.some(hits))
    const templatesHit = Boolean(p.templates?.some(t => t.body && mentionIds(t.body).some(hits)))
    if (!bodyHit && !mentionsHit && !templatesHit) continue
    const copy = clonePlain(p)
    if (copy.body) {
      copy.body = remapMentions(copy.body, to)
      const nextMentions = mentionIds(copy.body)
      if (nextMentions.length) copy.mentions = nextMentions
      else delete copy.mentions
    } else if (copy.mentions?.length) {
      copy.mentions = copy.mentions.map(to)
    }
    if (copy.templates?.length) {
      copy.templates = copy.templates.map(t => ({
        ...t,
        body: t.body ? remapMentions(t.body, to) : t.body
      }))
    }
    copy.updatedAt = nextStamp()
    updatedPages.push(copy)
  }

  return { clonedRecords, updatedRecords, updatedPages }
}

export function createShareDataActions(ctx: ShareDataActionsContext) {
  const {
    pages, records, livePages, gone, shares, shareState, shareS3,
    hasStorage, getDatasetId, isReplacing, getSeq, getTouched, beginTouchScope, runBatch,
    savePageWithRecords, saveMeta, take, tell, stamp, see, changed
  } = ctx

  function shareOf(pageId: Id): ShareBinding | null {
    return shares.value[pageId]?.binding ?? null
  }

  function shareStateOf(pageId: Id): ShareRuntimeState | undefined {
    return shareState.value[pageId]
  }

  /** Sets or removes (`null` tombstone) the default dedicated shared S3 bucket; syncs across devices via personal S3 */
  function setShareS3Default(config: S3Config | null) {
    const normalized: S3Config | null = config
      ? {
          bucket: config.bucket.trim(),
          keyId: config.keyId.trim(),
          secret: config.secret.trim(),
          endpoint: config.endpoint.trim().replace(/^https?:\/\//i, '').replace(/\/+$/, '') || YANDEX.endpoint,
          region: config.region.trim() || YANDEX.region
        }
      : null
    const at = stamp()
    const entry: ShareS3DefaultEntry = { config: normalized ? clonePlain(normalized) : null, updatedAt: at }
    shareS3.value = entry

    if (hasStorage()) {
      const dataset = getDatasetId()
      const copy = clonePlain(entry)
      void runBatch(async (writer, getMeta) => {
        if (isReplacing() || await getMeta('datasetId') !== dataset) return
        writer.setMeta('shareS3', copy)
      }, undefined, { kinds: ['meta'], ids: ['shareS3'] }).catch(() => {})
    }
    tell('meta', ['shareS3'], false)
    changed()
  }

  /** Finds a live local page already bound to the given roomId (prevents duplicates on repeat link opens) */
  function pageByRoom(roomId: string): Page | undefined {
    for (const p of livePages.value) {
      if (p.kind !== 'page') continue
      const b = shares.value[p.id]?.binding
      if (b && b.roomId === roomId) return p
    }
    return undefined
  }

  /** Publish new owner access only after the room and page have been paired durably. */
  async function setPageShare(pageId: Id, binding: ShareBinding | null, runtime?: Partial<ShareRuntimeState>) {
    const creating = binding?.role === 'owner'
    const entry: ShareBindingEntry = { binding: binding ? clonePlain(binding) : null, updatedAt: stamp() }
    const nextRuntime = binding ? { ...(shareState.value[pageId] ?? emptyShareRuntime()), ...runtime } : null

    if (hasStorage()) {
      const dataset = getDatasetId()
      const runtimeCopy = clonePlain(nextRuntime)
      const commit = runBatch(async (writer, getMeta, getAll) => {
        if (isReplacing() || await getMeta('datasetId') !== dataset) return false
        const savedShares = (await getMeta('shares') as Record<Id, ShareBindingEntry> | undefined) ?? {}
        if (creating) {
          const [page] = await getAll('pages', pageId)
          if (savedShares[pageId]?.binding || !page || page.deletedAt) return false
        }
        const savedState = (await getMeta('shareState') as Record<Id, ShareRuntimeState> | undefined) ?? {}
        if (runtimeCopy) savedState[pageId] = runtimeCopy
        else delete savedState[pageId]
        writer.setMeta('shares', { ...savedShares, [pageId]: entry })
        writer.setMeta('shareState', savedState)
        return true
      }, undefined, { kinds: ['meta'], ids: ['shares', 'shareState'] })
      if (creating) {
        if (!await commit) throw new Error('Страница или общий доступ изменились')
      } else void commit.catch(() => {})
    } else if (creating) {
      throw new Error('Не удалось сохранить доступ на этом устройстве')
    }

    shares.value = { ...shares.value, [pageId]: entry }
    const nextState = { ...shareState.value }
    if (nextRuntime) nextState[pageId] = nextRuntime
    else delete nextState[pageId]
    shareState.value = nextState
    tell('meta', ['shares', 'shareState'], false)
    changed()
  }

  /** Updates strictly local runtime sync state (etag, lastSyncedAt, error) without waking personal cloud sync */
  function patchShareState(pageId: Id, patch: Partial<ShareRuntimeState>) {
    const binding = shares.value[pageId]?.binding
    if (!binding) return
    const prev = shareState.value[pageId] ?? emptyShareRuntime()
    const next: ShareRuntimeState = { ...prev, ...patch }
    shareState.value = { ...shareState.value, [pageId]: next }

    if (hasStorage()) {
      const dataset = getDatasetId()
      const changes = clonePlain(patch)
      void runBatch(async (writer, getMeta) => {
        if (isReplacing() || await getMeta('datasetId') !== dataset) return
        const savedShares = (await getMeta('shares') as Record<Id, ShareBindingEntry> | undefined) ?? {}
        if (savedShares[pageId]?.binding?.roomId !== binding.roomId || savedShares[pageId]?.removedTitle !== undefined) return
        const savedState = (await getMeta('shareState') as Record<Id, ShareRuntimeState> | undefined) ?? {}
        const entry = { ...(savedState[pageId] ?? emptyShareRuntime()), ...changes }
        writer.setMeta('shareState', { ...savedState, [pageId]: entry })
      }, undefined, { kinds: ['meta'], ids: ['shareState'] }).catch(() => {})
    }
    tell('meta', ['shareState'], true)
  }

  /**
   * A participant leaves on purge. Owners keep the ability to revoke live links from Settings.
   * When `batch` is provided (from `datasetBatch`), stages meta updates inside the same IDB transaction.
   */
  function clearPurgedShares(
    pageIds: Id[],
    writer?: BatchWriter | null,
    batch?: Pick<Staged, 'meta' | 'shares' | 'shareState'>
  ) {
    const baseShares = batch?.shares ?? shares.value
    const active = pageIds.filter(id => baseShares[id]?.binding)
    if (!active.length) return
    const at = stamp()
    const nextShares: Record<Id, ShareBindingEntry> = { ...baseShares }
    const nextState: Record<Id, ShareRuntimeState> = { ...(batch?.shareState ?? shareState.value) }
    for (const id of active) {
      const binding = baseShares[id]?.binding
      nextShares[id] = binding?.role === 'owner'
        ? { binding, removedTitle: pages.value[id]?.title ?? '', updatedAt: at }
        : { binding: null, updatedAt: at }
      delete nextState[id]
    }
    if (batch) {
      batch.meta.set('shares', nextShares)
      batch.meta.set('shareState', nextState)
      return
    }
    shares.value = nextShares
    shareState.value = nextState
    saveMeta('shares', nextShares, false, writer)
    saveMeta('shareState', nextState, true, writer)
  }

  /**
   * Imports a SharedPageDoc as a new local page (either as a standalone copy with fresh IDs,
   * or joined live with a ShareBinding preserving remote record IDs and timestamps for LWW convergence).
   */
  async function importSharedPage(
    doc: SharedPageDoc,
    opts: {
      binding?: ShareBinding | null
      runtime?: Partial<ShareRuntimeState>
      freshIds?: boolean
    } = {}
  ): Promise<Page> {
    const freshIds = opts.freshIds ?? !opts.binding
    const topLevel = livePages.value.filter(p => p.sectionId === null && p.kind === 'page')
    const order = topLevel.reduce((m, p) => Math.max(m, p.order), -1) + 1
    const positions = topLevel
      .filter(p => p.homeOrder?.sectionId === null && Number.isFinite(p.homeOrder.position))
      .map(p => p.homeOrder!.position)
    const homeOrder = positions.length
      ? { sectionId: null, position: positions.reduce((min, n) => Math.min(min, n), Infinity) - 1 }
      : undefined

    const now = Date.now()
    const { page, records: imported } = materializeSharedPage(doc, {
      freshIds,
      idPrefix: freshIds ? undefined : opts.binding?.idPrefix,
      now,
      order,
      sectionId: null,
      stamp: freshIds ? stamp() : undefined
    })
    if (homeOrder) page.homeOrder = homeOrder

    if (freshIds) {
      // Standalone copy: stamp everything as new local content via existing atomic write pipeline
      pages.value[page.id] = page
      for (const r of imported) records.value[r.id] = r
      savePageWithRecords(page, imported, 'create')
      return pages.value[page.id]!
    }

    // Live joined page: preserve remote updatedAt timestamps verbatim so LWW never ping-pongs
    see(doc.metaAt)
    for (const r of imported) see(r.updatedAt)
    for (const at of Object.values(doc.gone)) see(at)
    const shareStamp = stamp()
    const binding = opts.binding ? clonePlain(opts.binding) : null
    const incomingIds = new Set<Id>(imported.map(r => r.id))
    const runtimeEntry: ShareRuntimeState | null = binding
      ? { ...emptyShareRuntime(), ...opts.runtime }
      : null

    let rehomed: { clonedRecords: Rec[], updatedRecords: Rec[], updatedPages: Page[] }
    const nextSharesEntry: ShareBindingEntry | null = binding ? { binding, updatedAt: shareStamp } : null

    if (hasStorage()) {
      const dataset = getDatasetId()
      const pageCopy = clonePlain(page)
      const recCopies = clonePlain(imported)
      rehomed = await runBatch(async (writer, getMeta, getAll) => {
        if (await getMeta('datasetId') !== dataset) throw new Error('Data replaced during shared page join')
        const [allPages, allRecords, savedShares, savedState] = await Promise.all([
          getAll('pages'),
          getAll('records'),
          getMeta('shares'),
          getMeta('shareState')
        ])
        const moved = rehomeCollidingForeignRecords(incomingIds, allPages, allRecords, stamp)
        writer.putMany('pages', [pageCopy, ...moved.updatedPages])
        const recsToPut = [...moved.clonedRecords, ...moved.updatedRecords, ...recCopies]
        if (recsToPut.length) writer.putMany('records', recsToPut)
        if (binding && nextSharesEntry && runtimeEntry) {
          const prevShares = (savedShares as Record<Id, ShareBindingEntry> | undefined) ?? {}
          const prevState = (savedState as Record<Id, ShareRuntimeState> | undefined) ?? {}
          writer.setMeta('shares', { ...prevShares, [page.id]: nextSharesEntry })
          writer.setMeta('shareState', { ...prevState, [page.id]: runtimeEntry })
        }
        return moved
      }, undefined, { kinds: ['pages', 'records', 'meta'], ids: [page.id, ...imported.map(r => r.id)] })
    } else {
      rehomed = rehomeCollidingForeignRecords(
        incomingIds,
        Object.values(pages.value),
        Object.values(records.value),
        stamp
      )
    }

    for (const p of rehomed.updatedPages) pages.value[p.id] = p
    pages.value[page.id] = page
    for (const r of rehomed.clonedRecords) records.value[r.id] = r
    for (const r of rehomed.updatedRecords) records.value[r.id] = r
    for (const r of imported) records.value[r.id] = r
    if (binding && nextSharesEntry && runtimeEntry) {
      shares.value = { ...shares.value, [page.id]: nextSharesEntry }
      shareState.value = { ...shareState.value, [page.id]: runtimeEntry }
    }
    tell('pages', [page.id, ...rehomed.updatedPages.map(p => p.id)])
    const allRecIds = [
      ...rehomed.clonedRecords.map(r => r.id),
      ...rehomed.updatedRecords.map(r => r.id),
      ...imported.map(r => r.id)
    ]
    if (allRecIds.length) tell('records', allRecIds)
    if (binding) tell('meta', ['shares', 'shareState'])
    changed()
    return pages.value[page.id]!
  }

  /**
   * Atomically applies a remote shared-page merge locally, preserving the room's content timestamps
   * (preventing sync ping-pong), guarding against concurrent local edits via touch scopes, and merging only
   * `[pageId]` into `shareState` so sibling shared pages never clobber one another.
   */
  async function applySharedMerge(
    pageId: Id,
    result: SharedMergeResult,
    expectedEtag: string | null,
    runtimePatch: Partial<ShareRuntimeState>
  ): Promise<boolean> {
    const binding = shares.value[pageId]?.binding
    if (isReplacing() || !pages.value[pageId] || !binding || shareState.value[pageId]?.paused) return false
    see(result.top)

    const start = getSeq()
    const endScope = beginTouchScope(start)
    try {
      const hasEntityChanges = Boolean(result.pageUpdate || result.takeRecords.length || result.dropRecords.length)

      let actualPageUpdate: Page | null = result.pageUpdate ? clonePlain(result.pageUpdate) : null
      let actualTakes = result.takeRecords.map((record) => {
        const next = clonePlain(record)
        const current = records.value[record.id]
        // Keep personal S3 newer than the local favorite while mirroring the room's exact content clock.
        if (current && stampOf(current) >= stampOf(next)) {
          see(current.updatedAt)
          next.contentUpdatedAt = stampOf(next)
          next.updatedAt = stamp()
        }
        return next
      })
      let actualDrops: Id[] = [...result.dropRecords]
      let droppedGone: [Id, number][] = []
      let bumpedGone = false
      let committedEntry: ShareRuntimeState

      if (hasStorage()) {
        const dataset = getDatasetId()
        const committed = await runBatch(async (writer, getMeta, getAll) => {
          if (isReplacing() || await getMeta('datasetId') !== dataset) return null
          const [savedShares, savedState, savedGone, existingRecs] = await Promise.all([
            getMeta('shares'),
            getMeta('shareState'),
            actualDrops.length ? getMeta('gone') : Promise.resolve(undefined),
            actualDrops.length ? getAll('records') : Promise.resolve(undefined)
          ])
          const shareMap = (savedShares as Record<Id, ShareBindingEntry> | undefined) ?? {}
          const stateMap = (savedState as Record<Id, ShareRuntimeState> | undefined) ?? {}
          const saved = shareMap[pageId]
          const cursor = stateMap[pageId]
          if (saved?.binding?.roomId !== binding.roomId || saved.removedTitle !== undefined) return null
          if (cursor?.paused || (cursor?.etag ?? null) !== expectedEtag) return null

          const pageOut = actualPageUpdate && getTouched(`pages:${pageId}`) <= start ? actualPageUpdate : null
          const takesOut = actualTakes.filter(r => getTouched(`records:${r.id}`) <= start)
          const existingById = existingRecs ? new Map(existingRecs.map(r => [r.id, r])) : null
          const dropsOut = actualDrops.filter((id) => {
            if (getTouched(`records:${id}`) > start) return false
            const cur = existingById?.get(id)
            return Boolean(cur && cur.pageId === pageId)
          })

          const idPrefix = shareMap[pageId]?.binding?.idPrefix
          const batchDroppedGone: [Id, number][] = []
          let batchBumpedGone = false
          if (pageOut) writer.putMany('pages', [pageOut])
          if (takesOut.length) writer.putMany('records', takesOut)
          if (dropsOut.length) {
            writer.delete('records', dropsOut)
            const mergedGone: Gone = { ...noneGone(), ...(savedGone as Partial<Gone> | undefined) }
            for (const id of dropsOut) {
              const roomAt = result.mergedDoc.gone[toRoomRecId(id, idPrefix)] ?? result.top
              const cur = existingById?.get(id)
              const localStamp = cur ? stampOf(cur) : 0
              let at = roomAt
              if (localStamp >= roomAt) {
                see(localStamp)
                at = stamp()
                batchBumpedGone = true
              }
              batchDroppedGone.push([id, at])
              if ((mergedGone.records[id] ?? -1) < at) mergedGone.records[id] = at
            }
            writer.setMeta('gone', mergedGone)
          }

          const nextEntry: ShareRuntimeState = {
            ...(stateMap[pageId] ?? shareState.value[pageId] ?? emptyShareRuntime()),
            ...runtimePatch
          }
          writer.setMeta('shareState', { ...stateMap, [pageId]: nextEntry })
          return { pageOut, takesOut, dropsOut, batchDroppedGone, batchBumpedGone, nextEntry }
        }, undefined, {
          kinds: hasEntityChanges ? ['pages', 'records', 'meta'] : ['meta'],
          ids: [pageId, ...result.takeRecords.map(r => r.id), ...result.dropRecords]
        })
        if (!committed) return false
        actualPageUpdate = committed.pageOut
        actualTakes = committed.takesOut
        actualDrops = committed.dropsOut
        droppedGone = committed.batchDroppedGone
        bumpedGone = committed.batchBumpedGone
        committedEntry = committed.nextEntry
      } else {
        if (actualPageUpdate && getTouched(`pages:${pageId}`) > start) actualPageUpdate = null
        actualTakes = actualTakes.filter(r => getTouched(`records:${r.id}`) <= start)
        actualDrops = actualDrops.filter(id => getTouched(`records:${id}`) <= start && records.value[id]?.pageId === pageId)
        const idPrefix = shareOf(pageId)?.idPrefix
        for (const id of actualDrops) {
          const roomAt = result.mergedDoc.gone[toRoomRecId(id, idPrefix)] ?? result.top
          const cur = records.value[id]
          const localStamp = cur ? stampOf(cur) : 0
          let at = roomAt
          if (localStamp >= roomAt) {
            see(localStamp)
            at = stamp()
            bumpedGone = true
          }
          droppedGone.push([id, at])
        }
        committedEntry = {
          ...(shareState.value[pageId] ?? emptyShareRuntime()),
          ...runtimePatch
        }
      }

      if (actualPageUpdate && getTouched(`pages:${pageId}`) <= start) {
        take('pages', pageId, clonePlain(actualPageUpdate))
        tell('pages', [pageId], true)
      }
      const appliedTakeIds: Id[] = []
      for (const rec of actualTakes) {
        if (getTouched(`records:${rec.id}`) <= start) {
          take('records', rec.id, clonePlain(rec))
          appliedTakeIds.push(rec.id)
        }
      }
      if (appliedTakeIds.length) {
        const personalChange = actualTakes.some(r => r.contentUpdatedAt !== undefined)
        tell('records', appliedTakeIds, !personalChange)
        if (personalChange) changed()
      }

      const appliedDropIds: Id[] = []
      for (const id of actualDrops) {
        if (getTouched(`records:${id}`) <= start && records.value[id]?.pageId === pageId) {
          take('records', id, undefined)
          appliedDropIds.push(id)
        }
      }
      if (appliedDropIds.length) {
        tell('records', appliedDropIds, true)
        const appliedSet = new Set(appliedDropIds)
        const nextGone = clonePlain(gone.value)
        for (const [id, at] of droppedGone) {
          if (!appliedSet.has(id)) continue
          if ((nextGone.records[id] ?? -1) < at) nextGone.records[id] = at
        }
        gone.value = nextGone
      }

      if (shares.value[pageId]?.binding?.roomId === binding.roomId && !shareState.value[pageId]?.paused) {
        shareState.value = { ...shareState.value, [pageId]: committedEntry }
      }
      if (appliedDropIds.length && bumpedGone) {
        tell('meta', ['gone'], false)
        tell('meta', ['shareState'], true)
        changed()
      } else {
        tell('meta', appliedDropIds.length ? ['gone', 'shareState'] : ['shareState'], true)
      }
      return true
    } finally {
      endScope()
    }
  }

  return {
    shareOf,
    shareStateOf,
    setShareS3Default,
    pageByRoom,
    setPageShare,
    patchShareState,
    clearPurgedShares,
    importSharedPage,
    applySharedMerge
  }
}
