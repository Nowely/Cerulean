// Transactional record mutations, undo closures, multi-branch moving, and Inbox routing/learning for useDataStore.
// Zero db/* imports: all persistence flows through structural callbacks from stores/data.ts.
import type { ComputedRef, Ref } from 'vue'
import type { Entry, Id, Page, Rec } from '~/domain/types'
import type { Learned } from '~/domain/rules'
import { learnWord } from '~/domain/rules'
import { mentionIds } from '~/domain/body'
import { noneGone, type Gone, type SyncKind } from '~/domain/bucket'
import { choosable } from '~/domain/picker'
import { planMove } from '~/domain/move'
import { allChildren } from '~/domain/tree'
import {
  clonePlain, refill, same,
  type BatchWriter, type Publication, type RunBatch, type Save, type Staged, type Stamps, type SyncEntity
} from './helpers'

/** A picker destination, or the checked Inbox roots and their individual pages. */
export type MovePlan = { page: Page, create: boolean, byTitle?: boolean } | Map<Id, Id>

// Read the latest state and write the safe changes under the same lock,
// even when a peer's tab message has not reached us yet. Structural actions also need relatives.
export type RecordChange = (rows: Record<Id, Rec>, hosts: Record<Id, Page>) => { updates: Rec[], dropId?: Id, page?: Page, complete?: boolean }

export type UndoField = (r: Rec) => Partial<Rec> | undefined

interface Routing {
  before: Entry
  after: Entry
}

export interface MoveActionsContext {
  pages: Ref<Record<Id, Page>>
  records: Ref<Record<Id, Rec>>
  entries: Ref<Entry[]>
  learned: Ref<Learned>
  holding: Ref<Id | null>
  waiting: Ref<Record<Id, Rec | null>>
  livePages: ComputedRef<Page[]>
  unsaved: ComputedRef<boolean>
  hasEdit: (key: string) => boolean
  hasCreating: () => boolean
  hasStorage: () => boolean
  getDatasetId: () => string | undefined
  isReplacing: () => boolean
  getSeq: () => number
  getTouched: (key: string) => number
  beginTouchScope: (start?: number) => () => void
  flush: () => Promise<void>
  runBatch: RunBatch
  descendants: (ids: Id[], source?: Record<Id, Rec>, children?: Map<Id, Rec[]>) => Rec[]
  makePage: (init: Partial<Page>, live: Page[]) => Page
  updatePage: (id: Id, patch: Partial<Page>) => void
  updateRecord: (id: Id, patch: Partial<Rec>) => void
  updateEntry: (id: Id, patch: Partial<Entry>) => void
  save: (kind: SyncKind, value: SyncEntity, mode?: Save) => void
  saveMany: (kind: SyncKind, values: SyncEntity[], mode?: Save | Publication) => void
  drop: (kind: SyncKind, ids: Id[], writer?: BatchWriter | null, batch?: Pick<Staged, 'gone' | 'meta' | 'publish'>) => void
  purgePages: (ids: Id[]) => void
  take: (kind: SyncKind, id: Id, value: SyncEntity | undefined) => void
  readMeta: (meta: Map<string, unknown>, all?: boolean) => void
  tell: (kind: SyncKind | 'meta', ids: Id[], remote?: boolean) => void
  see: (at: number | undefined) => void
  stamp: () => number
  changed: () => void
  saveLearned: () => void
  isReadonlyPage: (id: Id) => boolean
  isShared: (id: Id) => boolean
}

export function createMoveActions(ctx: MoveActionsContext) {
  const {
    pages, records, entries, learned, holding, waiting, livePages, unsaved,
    hasEdit, hasCreating, hasStorage, getDatasetId, isReplacing, getSeq, getTouched,
    beginTouchScope, flush, runBatch, descendants, makePage, updatePage, updateRecord,
    updateEntry, save, saveMany, drop, purgePages, take, readMeta, tell, see, stamp,
    changed, saveLearned, isReadonlyPage
  } = ctx

  function dropMovePage(id: Id, batch: Publication, deleted?: Gone) {
    const saved = { ...noneGone(), ...deleted }
    see(saved.pages[id])
    const meta = new Map<string, unknown>()
    drop('pages', [id], batch.writer, { publish: batch.publish, gone: saved, meta })
    batch.writer.setMeta('gone', saved)
    batch.publish.push(() => {
      readMeta(meta)
      tell('meta', ['gone'])
    })
  }

  function prepareRecordChange(ids: Id[], change: RecordChange, scope: 'fields' | 'delete' | 'move' | { pageId: Id, action: 'edit' | 'undo' }, route?: Routing) {
    const dataset = getDatasetId()
    const propPage = typeof scope === 'object' ? scope.pageId : undefined
    const editingProps = typeof scope === 'object' && scope.action === 'edit'
    function restoreRoute(updates: Rec[], current?: Entry, batch?: Publication) {
      if (updates.length !== ids.length) return false
      if (!route) return true
      if (!current || !same(current, route.after)) {
        if (batch) batch.publish.push(() => take('entries', route.after.id, current))
        return false
      }
      if (batch) saveMany('entries', [clonePlain(route.before)], batch)
      else {
        refill(current, route.before)
        save('entries', current)
      }
      return true
    }
    return async () => {
      if (propPage && isReadonlyPage(propPage)) return false
      if (!hasStorage()) {
        const { updates, dropId, page, complete } = change(records.value, pages.value)
        if (page) updatePage(page.id, page)
        for (const r of updates) refill(records.value[r.id]!, r)
        saveMany('records', updates.map(r => records.value[r.id]!))
        if (dropId) {
          delete pages.value[dropId]
          drop('pages', [dropId])
        }
        return complete ?? restoreRoute(updates, route && entries.value.find(e => e.id === route.after.id))
      }
      const start = getSeq()
      const endScope = beginTouchScope(start)
      try {
        const current = () => getSeq() === start && getDatasetId() === dataset && !isReplacing()
        const publish: (() => void)[] = []
        const skipped = new Map<Id, Rec | undefined>()
        const complete = await runBatch(async (writer, getMeta, getAll) => {
          if (await getMeta('datasetId') !== dataset || getDatasetId() !== dataset) return false
          const rows = scope === 'move' || propPage ? await getAll('records') : (await Promise.all(ids.map(id => getAll('records', id)))).flat()
          const byId = Object.fromEntries(rows.map(r => [r.id, r]))
          if (scope === 'delete') {
            const parents = new Set(rows.flatMap(r => r.parentId && !byId[r.parentId] ? [r.parentId] : []))
            for (const [r] of await Promise.all([...parents].map(id => getAll('records', id)))) if (r) byId[r.id] = r
          }
          // A moved record needs its destination page when the person refreshes the open card.
          const moved = editingProps && ids.some(id => byId[id] && byId[id]!.pageId !== propPage)
          const hosts = scope === 'fields'
            ? (await Promise.all([...new Set(rows.map(r => r.pageId))].map(id => getAll('pages', id)))).flat()
            : await getAll('pages', moved ? undefined : propPage)
          const deleted = scope === 'move' ? await getMeta('gone') as Gone | undefined : undefined
          const entry = route && (await getAll('entries', route.after.id))[0]
          // A stale edit asks for a fresh choice. Keep the retry action for an interrupted undo.
          if (propPage && isReadonlyPage(propPage)) return false
          if (editingProps && (!current() || unsaved.value)) return false
          if (!current()) throw new Error('Data changed during undo')
          if (propPage && unsaved.value) throw new Error('Unsaved property changes')
          const batch = { writer, publish, start }
          const pagesById = Object.fromEntries(hosts.map(p => [p.id, p]))
          const { updates, dropId, page, complete } = change(byId, pagesById)
          if (editingProps && !page) return false
          if (page) {
            see(page.updatedAt)
            saveMany('pages', [page], { ...batch, localPage: true })
          } else if (propPage && !same(pages.value[propPage], pagesById[propPage])) {
            publish.push(() => {
              if (getTouched(`pages:${propPage}`) <= start) take('pages', propPage, pagesById[propPage])
            })
          }
          for (const id of ids) {
            if (!propPage || !same(records.value[id], byId[id])) skipped.set(id, byId[id])
          }
          // A peer may have added a row that was not in the original selection.
          if (propPage && !page) for (const row of rows) {
            if (row.pageId === propPage && !same(records.value[row.id], row)) skipped.set(row.id, row)
          }
          for (const row of updates) {
            skipped.delete(row.id)
            see(row.updatedAt)
          }
          saveMany('records', updates, {
            writer, publish, start,
            // Show a local change on the open card before its old page disappears.
            // A real peer edit still waits for «Обновить».
            publishHeld(row) {
              if (editable(byId[row.id])) refill(records.value[row.id]!, row)
            }
          })
          if (dropId) dropMovePage(dropId, batch, deleted)
          return complete ?? restoreRoute(updates, entry, batch)
        }, current, { kinds: ['records'], ids })
        if (getDatasetId() !== dataset) return false
        // Bring a conflicting peer edit onto the screen even if its tab message is delayed.
        for (const [id, row] of skipped) {
          const key = `records:${id}`
          if (!(id in waiting.value) && !hasEdit(key) && getTouched(key) <= start) take('records', id, row)
        }
        for (const update of publish) update()
        if (publish.length) changed()
        return complete
      } finally {
        endScope()
      }
    }
  }

  /** Refresh a rejected selection under the same lock, before any newer peer write.
   * A moved row can belong to a page and ancestors this tab has never seen. */
  function refreshSelection(affected: Set<Id>, hostIds: Set<Id>, rows: Record<Id, Rec>, hosts: Record<Id, Page>) {
    // Iterating the set also visits added ancestors, once each.
    for (const id of affected) {
      const row = rows[id]
      if (row) hostIds.add(row.pageId)
      if (row?.parentId) affected.add(row.parentId)
    }
    for (const id of hostIds) {
      if (!same(pages.value[id], hosts[id])) take('pages', id, hosts[id])
    }
    for (const id of affected) {
      const known = id in waiting.value ? waiting.value[id] ?? undefined : records.value[id]
      if (!same(known, rows[id])) take('records', id, rows[id])
    }
  }

  function editable(r: Rec | undefined): r is Rec {
    return !!r && !isReadonlyPage(r.pageId) && !(r.id in waiting.value) && !hasEdit(`records:${r.id}`)
      && (holding.value !== r.id || same(records.value[r.id], r, true))
  }

  function undoFields(changes: Map<Id, UndoField>) {
    return prepareRecordChange([...changes.keys()], (rows, hosts) => {
      const updates: Rec[] = []
      for (const [id, patch] of changes) {
        const r = rows[id]
        if (!editable(r) || r.deletedAt || !hosts[r.pageId] || hosts[r.pageId]?.deletedAt) continue
        const fields = patch(r)
        if (fields) updates.push({ ...r, ...fields })
      }
      return { updates }
    }, 'fields')
  }

  function moveBranches(ids: Id[]) {
    const branches = [...new Set(ids)].map(id => descendants([id]))
    const covered = new Set(branches.flatMap(branch => branch.slice(1).map(r => r.id)))
    return branches.filter(branch => branch.length && !covered.has(branch[0]!.id))
  }

  const moveSchema = (page?: Page) => page ? { props: page.props, stocks: page.stocks } : null

  /** Only a quick Inbox choice resolves a legacy ask/offline group. */
  function clarification(lines: Entry[], id: Id) {
    return lines.findLast(e => (e.kind === 'ask' || e.kind === 'offline') && e.recordIds?.includes(id))
  }

  /** Freeze the offered branches, including hidden and trashed children, before any choice or AI call. */
  function prepareMove(selection: Id[] | { inbox: Id }) {
    const dataset = getDatasetId()
    const quick = Array.isArray(selection) ? undefined : selection.inbox
    const entry = quick ? clonePlain(clarification(entries.value, quick) ?? null) : null
    const ids = Array.isArray(selection) ? selection : entry?.recordIds ?? [selection.inbox]
    const branches = clonePlain(moveBranches(ids))
    const recordsAtOpen = branches.flat()
    const pageIds = new Set(recordsAtOpen.map(r => r.pageId))
    const sources = new Map([...pageIds].map(id => [id, clonePlain(moveSchema(pages.value[id]))]))
    // Never discard the source that undo will need, even if an old entry marks it as temporary.
    const made = entry?.made && entry.pageId && !pageIds.has(entry.pageId) ? clonePlain(pages.value[entry.pageId] ?? null) : null

    async function run(plan: MovePlan | undefined) {
      if (!plan) return 'missing' as const
      const choices = plan instanceof Map ? new Map(plan) : null
      const single = plan instanceof Map ? null : clonePlain(plan)
      const selected = choices ? branches.filter(branch => choices.has(branch[0]!.id)) : branches
      if (choices && selected.length !== choices.size) return 'stale' as const
      const roots = selected.map(branch => branch[0]!.id)
      const expected = new Map(selected.flat().map(r => [r.id, r]))
      const from = new Set([...expected.values()].map(r => r.pageId))
      const byTitle = (allPages: Page[]) => single?.byTitle
        ? allPages.find(p => (p.kind === 'page' || p.kind === 'inbox') && choosable([p]).length > 0 && !ctx.isShared(p.id) && p.title.trim().toLowerCase() === single.page.title.toLowerCase())
        : undefined
      const existing = byTitle(livePages.value)
      const draft = single?.create && !existing ? single.page : undefined
      const dest = existing ?? single?.page
      const targets = new Map<Id, Page>()
      if (dest && !draft) targets.set(dest.id, clonePlain(dest))
      if (choices) {
        for (const id of new Set(choices.values())) {
          const page = pages.value[id]
          if (!page || page.kind !== 'page' || isReadonlyPage(page.id)) return 'missing' as const
          targets.set(id, clonePlain(page))
        }
      }

      function matches(rows: Record<Id, Rec>, hosts: Record<Id, Page>, lines: Entry[]) {
        const tree = descendants(roots, rows)
        return tree.length === expected.size && tree.every(r => editable(r) && same(r, expected.get(r.id)))
          && ![...from].some(isReadonlyPage)
          && [...from].every(id => hosts[id] && !hosts[id].deletedAt && same(moveSchema(hosts[id]), sources.get(id)))
          && (!quick || (expected.has(quick) && same(clarification(lines, quick) ?? null, entry)
            && !entry?.recordIds?.some(id => !!rows[id] !== expected.has(id))))
      }

      function checkTargets(hosts: Record<Id, Page>) {
        for (const [id, before] of targets) {
          const p = hosts[id]
          if (!p || !choosable([p]).length || isReadonlyPage(p.id)) return 'missing' as const
          if (p.kind !== before.kind || p.title !== before.title || !same(moveSchema(p), moveSchema(before))) return 'schema' as const
        }
      }

      function changes(rows: Record<Id, Rec>, hosts: Record<Id, Page>, words: Learned) {
        let target = dest && hosts[dest.id]
        let create = false
        if (draft) {
          const live = Object.values(hosts).filter(p => !p.deletedAt)
          target = byTitle(live)
          if (target && (!choosable([target]).length || isReadonlyPage(target.id))) return 'missing' as const
          if (!target) {
            const { order: _order, ...init } = draft
            target = makePage(init, live)
            create = true
          }
        }
        if (quick && target?.kind === 'inbox') return 'noop' as const
        const move = planMove(selected, choices ?? target!, rows, hosts, words)
        if (!move) return 'noop' as const
        const { page, updates } = move
        const route: Routing | undefined = entry
          ? { before: entry, after: { ...entry, kind: 'routed', pageId: page.id, moved: entry.kind !== 'ask', made: false, note: undefined } }
          : undefined
        const dropId = made && made.id !== page.id && unusedPage(made, rows, hosts, updates) ? made.id : undefined
        return { ...move, create, route, dropId }
      }

      function completed(change: Exclude<ReturnType<typeof changes>, string>) {
        const { page, create, moving, updates, route } = change
        return { moved: updates.length, roots: moving.length, page, conflicts: change.conflicts, undo: moveUndo(moving, updates, create ? page : undefined, sources, route) }
      }

      if (hasStorage() && hasCreating()) await flush()
      const start = getSeq()
      const current = () => getDatasetId() === dataset && !isReplacing() && getSeq() === start
      const live = () => current() && matches(records.value, pages.value, entries.value)
      if (!hasStorage()) {
        if (!live()) return 'stale' as const
        const issue = checkTargets(pages.value)
        if (issue) return issue
        const change = changes(records.value, pages.value, learned.value)
        if (typeof change === 'string') return change
        const { page, create, updates, route, dropId } = change
        if (create) {
          pages.value[page.id] = page
          save('pages', page, 'create')
        }
        for (const row of updates) updateRecord(row.id, row)
        if (route) {
          updateEntry(route.after.id, route.after)
          route.after = clonePlain(entries.value.find(e => e.id === route.after.id)!)
        }
        if (dropId) purgePages([dropId])
        if (change.words !== learned.value) {
          learned.value = change.words
          saveLearned()
        }
        return completed(change)
      }

      const endScope = beginTouchScope(start)
      try {
        const publish: (() => void)[] = []
        const result = await runBatch(async (writer, getMeta, getAll) => {
          const [id, pagesOnDisk, recordsOnDisk, learnedOnDisk, times, lines, deleted] = await Promise.all([
            getMeta('datasetId'), getAll('pages'), getAll('records'), getMeta('learned'), getMeta('stamps'),
            quick ? getAll('entries') : [], made ? getMeta('gone') : undefined
          ])
          if (id !== dataset) return 'replaced' as const
          if (!live()) return 'stale' as const
          const hosts = Object.fromEntries(pagesOnDisk.map(p => [p.id, p]))
          const rows = Object.fromEntries(recordsOnDisk.map(r => [r.id, r]))
          lines.sort((a, b) => a.at - b.at)
          const issue = checkTargets(pages.value) ?? checkTargets(hosts)
          if (issue || !matches(rows, hosts, lines)) {
            // A delayed tab message must not leave the next picker with the same stale selection.
            const affected = new Set([...expected.keys(), ...descendants(roots, rows).map(r => r.id), ...(entry?.recordIds ?? [])])
            refreshSelection(affected, new Set([...from, ...targets.keys()]), rows, hosts)
            if (quick) {
              if (entry) take('entries', entry.id, lines.find(e => e.id === entry.id))
              const latest = clarification(lines, quick)
              if (latest && latest.id !== entry?.id) take('entries', latest.id, latest)
            }
            return issue ?? 'stale' as const
          }

          const batch: Publication = {
            writer, publish, start,
            publishHeld(row) {
              if (editable(rows[row.id])) refill(records.value[row.id]!, row)
            }
          }
          const words = (learnedOnDisk as Learned | undefined) ?? {}
          const change = changes(rows, hosts, words)
          if (typeof change === 'string') return change
          const { create, page, updates, route, dropId } = change
          if (create) saveMany('pages', [page], batch)
          else if (single?.byTitle && !same(pages.value[page.id], page)) {
            publish.push(() => {
              if (getTouched(`pages:${page.id}`) <= start) take('pages', page.id, page)
            })
          }
          saveMany('records', updates, batch)
          if (route) saveMany('entries', [route.after], batch)
          if (dropId) dropMovePage(dropId, batch, deleted as Gone | undefined)
          if (change.words !== words) {
            const saved = { settings: 0, learned: 0, ...times as Partial<Stamps> }
            see(saved.learned)
            const meta = new Map<string, unknown>([['learned', change.words], ['stamps', { ...saved, learned: stamp() }]])
            for (const [key, value] of meta) writer.setMeta(key, value)
            publish.push(() => {
              readMeta(meta)
              tell('meta', [...meta.keys()])
            })
          }
          return completed(change)
        }, current, { kinds: ['records'], ids: [...expected.keys()] })
        if (getDatasetId() !== dataset) return 'replaced' as const
        for (const update of publish) update()
        if (publish.length) changed()
        return result
      } finally {
        endScope()
      }
    }

    return { total: recordsAtOpen.length, trashed: recordsAtOpen.filter(r => r.deletedAt).length, run }
  }

  function unusedPage(made: Page, rows: Record<Id, Rec>, hosts: Record<Id, Page>, updates: Rec[]) {
    const dest = hosts[made.id]
    const moved = new Set(updates.map(r => r.id))
    return made.kind === 'page' && !made.deletedAt && dest && !unsaved.value && same({ ...dest, openedAt: made.openedAt, seenAt: made.seenAt }, made)
      && !Object.values(rows).some(r => (r.pageId === dest.id && !moved.has(r.id)) || r.links?.includes(dest.id) || r.mentions?.includes(dest.id))
      && !Object.values(hosts).some(p => p.mentions?.includes(dest.id) || p.views.some(v => v.pages?.includes(dest.id))
        || p.templates?.some(t => mentionIds(t.body).includes(dest.id)))
  }

  /** A move can map values or strip stock. Restore that placement only while the whole branch
   * still fits it. New children or new destination values would otherwise be detached or hidden. */
  function moveUndo(original: Rec[][], updates: Rec[], created: Page | undefined, sources: Map<Id, ReturnType<typeof moveSchema>>, route?: Routing) {
    const placement = ({ pageId, parentId, order, tags, guesses, values, valueOrigins, stockUnits, stockBuy, deletedAt }: Rec) =>
      ({ pageId, parentId, order, tags, guesses, values, valueOrigins, stockUnits, stockBuy, deletedAt })
    const branches = original.map(branch => branch.map(r => ({ id: r.id, before: placement(r) })))
    const made = created && clonePlain(created)
    const after = new Map(updates.map(r => [r.id, clonePlain(placement(r))]))
    return prepareRecordChange([...after.keys()], (rows, hosts) => {
      const updates: Rec[] = []
      const currentChildren = allChildren(rows)
      for (const branch of branches) {
        const root = branch[0]
        if (!root || descendants([root.id], rows, currentChildren).length !== branch.length) continue
        const dest = hosts[after.get(root.id)!.pageId]
        if (!dest || dest.deletedAt) continue
        const src = hosts[root.before.pageId]
        if (!src || src.deletedAt || !same(moveSchema(src), sources.get(src.id))) continue
        if (branch.some(({ id, before }) => {
          const r = rows[id]
          return !editable(r) || before.pageId !== src.id || !same(placement(r), after.get(id))
        })) continue
        for (const { id, before } of branch) {
          const parent = before.parentId && rows[before.parentId]
          const parentId = id !== root.id || (parent && !parent.deletedAt && parent.pageId === src.id) ? before.parentId : null
          updates.push({ ...rows[id]!, ...before, parentId })
        }
      }
      return { updates, dropId: made && unusedPage(made, rows, hosts, updates) ? made.id : undefined }
    }, 'move', route)
  }

  /** A place picked by hand on send: Авто learns the title's first word for it, silently (main flow, item 5) */
  function teach(title: string, pageId: Id) {
    if (pages.value[pageId]?.kind !== 'page') return
    const next = learnWord(learned.value, title, pageId)
    if (next === learned.value) return
    learned.value = next
    saveLearned()
  }

  return {
    prepareRecordChange,
    refreshSelection,
    editable,
    undoFields,
    prepareMove,
    teach
  }
}
