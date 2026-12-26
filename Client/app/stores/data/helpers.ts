// Pure state, comparison, tree-walk, and purchase-undo helpers shared across stores/data.ts and its submodules.
// Zero db/* imports so the single persistence boundary in stores/data.ts remains intact.
import type { Gone, SyncKind } from '~/domain/bucket'
import type { ShareBindingEntry, ShareRuntimeState } from '~/domain/sharedCrypto'
import type { Dataset } from '~/domain/seed'
import type { Entry, Id, Page, Rec, Section } from '~/domain/types'

export interface EntityMap {
  pages: Page
  records: Rec
  sections: Section
  entries: Entry
}

export type SyncEntity = Page | Rec | Section | Entry

export interface BatchWriter {
  putMany: (kind: SyncKind, values: SyncEntity[]) => void
  delete: (kind: SyncKind, ids: Id[]) => void
  setMeta: (key: string, value: unknown) => void
}

export interface StoreReader {
  load: () => Promise<Dataset & { meta: Map<string, unknown> }>
  getMany: <K extends SyncKind>(kind: K, ids: Id[]) => Promise<(EntityMap[K] | undefined)[]>
  getMeta: (keys: string[]) => Promise<unknown[]>
}

export type ReadMeta = (key: string) => Promise<unknown>
export type ReadAll = <K extends SyncKind>(kind: K, id?: Id) => Promise<EntityMap[K][]>

export interface BatchTouched {
  kinds: (SyncKind | 'meta')[]
  ids: Id[]
}

export type RunBatch = <T>(
  write: (writer: BatchWriter, readMeta: ReadMeta, readAll: ReadAll) => T | Promise<T>,
  current?: () => boolean,
  what?: BatchTouched,
  settled?: (ok: boolean, result?: T) => void,
  source?: 'local' | 'quiet'
) => Promise<T>

export type Creation = 'create' | 'inline'
export type Save = 'edit' | 'personal' | Creation | 'visit' | 'enableSubitems'

/** Publish changes together, only after the transaction succeeds. */
export interface Publication {
  writer: BatchWriter
  publish: (() => void)[]
  start?: number
  publishHeld?: (row: Rec) => void
  localPage?: boolean
}

export type UndoMarks = Record<string, [version: number, afterUndo: number]>

export interface Staged extends Publication {
  gone: Gone
  meta: Map<string, unknown>
  marks: UndoMarks
  shares?: Record<Id, ShareBindingEntry>
  shareState?: Record<Id, ShareRuntimeState>
}

/** When settings and learned words last changed here (sync compares them as one thing each) */
export interface Stamps {
  settings: number
  learned: number
}

export type SystemEditEntry = { pages: Map<Id, Page['kind']>, fields: (keyof Rec)[] }

export type SyncChange = Partial<Record<SyncKind | 'meta', string[]>> & {
  system?: Record<string, string>
  all?: boolean
  remote?: boolean
}

/** Fields that can change in another tab without anything to show on the record's page (the sync stamp among them) */
const QUIET_FIELDS = new Set(['openedAt', 'order', 'updatedAt'])

/** Plain JSON clone suitable for snapshotting reactive objects without touching db/idb. */
export function clonePlain<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T
}

/** Same plain data, whatever the key order (a stored copy and Object.assign order keys differently) */
export function same(a: unknown, b: unknown, top = false): boolean {
  if (a === b) return true
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false
  const x = a as Record<string, unknown>
  const y = b as Record<string, unknown>
  let count = 0
  for (const k of Object.keys(x)) {
    if (x[k] === undefined || (top && QUIET_FIELDS.has(k))) continue
    if (!same(x[k], y[k])) return false
    count++
  }
  for (const k of Object.keys(y)) {
    if (y[k] !== undefined && !(top && QUIET_FIELDS.has(k))) count--
  }
  return count === 0
}

/** Another tab's version goes into the object already on screen, so whatever holds that object keeps it */
export function refill<T extends object>(here: T, value: T) {
  for (const k of Object.keys(here)) if (!(k in value)) delete (here as Record<string, unknown>)[k]
  Object.assign(here, value)
}

export function into<T extends { id: Id }>(map: Record<Id, T>, id: Id, value: T | undefined) {
  const here = map[id]
  if (!value) delete map[id]
  else if (here) refill(here, value)
  else map[id] = value
}

/** Settings that follow the person to other devices (sync): every one but the connection and the keeping fields */
export const LOCAL_SETTINGS = new Set<string>([
  'provider', 'apiKey', 'baseUrl', 'modelId', 'keyState', 'copiedAt', 'copyHiddenAt', 'startedAt', 'persistAsked'
])

/** Only fold the sample branches at creation. Reopening respects the user’s choice. */
export function quickStartFolds(records: Rec[]): string[] {
  return [...new Set(records.flatMap(r => r.parentId ? ['record:' + r.parentId] : []))]
}

/** On a computer «Быстрый старт» points to the list on the right. */
export const madeOnDesk = () => typeof window !== 'undefined' && !!window.matchMedia?.('(min-width: 56.25rem)').matches

export type Tick = Pick<Rec, 'done' | 'doneAt' | 'tickedAt'>

export function tick({ done, doneAt, tickedAt }: Tick): Tick {
  return { done, doneAt, tickedAt }
}

export function purchaseFields(r: Rec) {
  return { ...tick(r), pageId: r.pageId, values: { ...r.values }, stockBuy: r.stockBuy && { ...r.stockBuy } }
}

export type Purchase = ReturnType<typeof purchaseFields>

export function undoPurchase(rec: Rec, before: Purchase, after: Purchase, amountProp: Id): Partial<Rec> | undefined {
  const changed = (key: 'done' | 'doneAt' | 'tickedAt') => !Object.is(before[key], after[key])
  const amountChanged = !Object.is(before.values[amountProp], after.values[amountProp]) || (amountProp in before.values) !== (amountProp in after.values)
  const buyChanged = (amountProp in (before.stockBuy ?? {})) !== (amountProp in (after.stockBuy ?? {}))
    || !Object.is(before.stockBuy?.[amountProp], after.stockBuy?.[amountProp])
  if ((['done', 'doneAt', 'tickedAt'] as const).some(key => changed(key) && !Object.is(rec[key], after[key]))
    || (amountChanged && (!Object.is(rec.values[amountProp], after.values[amountProp]) || (amountProp in rec.values) !== (amountProp in after.values)))
    || (buyChanged && (!Object.is(rec.stockBuy?.[amountProp], after.stockBuy?.[amountProp]) || (amountProp in (rec.stockBuy ?? {})) !== (amountProp in (after.stockBuy ?? {}))))) {
    return undefined
  }
  const patch: Partial<Rec> = {}
  if (changed('done')) patch.done = before.done
  if (changed('doneAt')) patch.doneAt = before.doneAt
  if (changed('tickedAt')) patch.tickedAt = before.tickedAt
  if (amountChanged) {
    const values = { ...rec.values }
    if (amountProp in before.values) values[amountProp] = before.values[amountProp]!
    else delete values[amountProp]
    patch.values = values
  }
  if (buyChanged) {
    const stockBuy = { ...rec.stockBuy }
    if (before.stockBuy && amountProp in before.stockBuy) stockBuy[amountProp] = before.stockBuy[amountProp]!
    else delete stockBuy[amountProp]
    patch.stockBuy = !before.stockBuy && !Object.keys(stockBuy).length ? undefined : stockBuy
  }
  return patch
}
