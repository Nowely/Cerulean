// IndexedDB: the only storage. Everything is read into memory once; every change is written through.
import { openDB, unwrap, type DBSchema, type IDBPDatabase } from 'idb'
import { uid } from '~/domain/ids'
import type { Entry, Page, Rec, Section } from '~/domain/types'

interface Schema extends DBSchema {
  pages: { key: string, value: Page }
  records: { key: string, value: Rec, indexes: { pageId: string } }
  sections: { key: string, value: Section }
  entries: { key: string, value: Entry }
  meta: { key: string, value: unknown }
}

export type Kind = 'pages' | 'records' | 'sections' | 'entries'
export const KINDS: Kind[] = ['pages', 'records', 'sections', 'entries']

/** What a write was about, handed to the error callback when the browser refuses it */
export interface Touched {
  kinds: (Kind | 'meta')[]
  ids: string[]
}

export interface Loaded {
  pages: Page[]
  records: Rec[]
  sections: Section[]
  entries: Entry[]
  meta: Map<string, unknown>
}

/** Writes scoped to a single IndexedDB transaction. */
export interface SyncWriter {
  putMany: (kind: Kind, values: (Page | Rec | Section | Entry)[]) => void
  delete: (kind: Kind, ids: string[]) => void
  setMeta: (key: string, value: unknown) => void
}

type ReadMeta = (key: string) => Promise<unknown>
type ReadAll = <K extends Kind>(kind: K, id?: string) => Promise<Schema[K]['value'][]>

/**
 * Reactive objects are proxies, and structured clone refuses them (the DataCloneError on main).
 * Writes go through JSON, which reads through proxies and keeps only plain data.
 */
export function plain<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T
}

interface DatasetScope {
  getDatasetId: () => string | undefined
  reload: () => Promise<void>
}

// Share bindings and the default bucket follow the owner between devices. A room cursor is local.
const affectsSync = (key: string) => key === 'stamps' || key === 'gone' || key === 'shares' || key === 'shareS3'

export class Storage {
  private queue: Promise<unknown> = Promise.resolve()

  private constructor(private db: IDBPDatabase<Schema>, private onError: (e: unknown, what: Touched) => void, private scope?: DatasetScope) {}

  static async open(name = 'cerulean', onError: (e: unknown, what: Touched) => void = console.error, scope?: DatasetScope): Promise<Storage> {
    const db = await openDB<Schema>(name, 1, {
      upgrade(db) {
        db.createObjectStore('pages', { keyPath: 'id' })
        db.createObjectStore('records', { keyPath: 'id' }).createIndex('pageId', 'pageId')
        db.createObjectStore('sections', { keyPath: 'id' })
        db.createObjectStore('entries', { keyPath: 'id' })
        db.createObjectStore('meta')
      }
    })
    return new Storage(db, onError, scope)
  }

  async load(): Promise<Loaded> {
    const tx = this.db.transaction(['pages', 'records', 'sections', 'entries', 'meta'])
    const [pages, records, sections, entries, keys, values] = await Promise.all([
      tx.objectStore('pages').getAll(),
      tx.objectStore('records').getAll(),
      tx.objectStore('sections').getAll(),
      tx.objectStore('entries').getAll(),
      tx.objectStore('meta').getAllKeys(),
      tx.objectStore('meta').getAll()
    ])
    return { pages, records, sections, entries, meta: new Map(keys.map((k, i) => [k, values[i]])) }
  }

  /** Capture the dataset before enqueueing. A peer can replace it before this transaction runs. */
  private localWrite(
    write: (tx: IDBTransaction) => void, what: Touched | null, markForSync: boolean, settled?: (ok: boolean) => void
  ): Promise<boolean> {
    const dataset = this.scope?.getDatasetId()
    return this.atomic(async (tx, readMeta) => {
      if (this.scope && await readMeta('datasetId') !== dataset) return false
      write(tx)
      if (this.scope && markForSync) tx.objectStore('meta').put(uid(), 'syncRevision')
      return true
    }, what, (ok, written) => {
      if (this.scope && this.scope.getDatasetId() !== dataset) return
      if (ok && !written) void this.scope?.reload()
      else settled?.(ok)
    }).catch(() => false)
  }

  async putMany(kind: Kind, values: (Page | Rec | Section | Entry)[], settled?: (ok: boolean) => void): Promise<void> {
    const data = values.map(plain)
    await this.localWrite((tx) => {
      for (const value of data) tx.objectStore(kind).put(value)
    }, { kinds: [kind], ids: values.map(v => v.id) }, true, settled)
  }

  async delete(kind: Kind, ids: string[]): Promise<void> {
    await this.localWrite((tx) => {
      for (const id of ids) tx.objectStore(kind).delete(id)
    }, { kinds: [kind], ids }, true)
  }

  async setMeta(key: string, value: unknown): Promise<void> {
    const data = plain(value)
    await this.localWrite(tx => tx.objectStore('meta').put(data, key), { kinds: ['meta'], ids: [key] }, affectsSync(key))
  }

  /** Best-effort metadata write queued in order without triggering the global write-failure handler. */
  trySetMeta(key: string, value: unknown): Promise<boolean> {
    const data = plain(value)
    return this.localWrite(tx => tx.objectStore('meta').put(data, key), null, false)
  }

  /** Reads items back by id (what another tab wrote); undefined for those that are gone */
  getMany<K extends Kind>(kind: K, ids: string[]): Promise<(Schema[K]['value'] | undefined)[]> {
    const tx = this.db.transaction(kind)
    return Promise.all(ids.map(id => tx.store.get(id)))
  }

  getMeta(keys: string[]): Promise<unknown[]> {
    const tx = this.db.transaction('meta')
    return Promise.all(keys.map(k => tx.store.get(k)))
  }

  /** Serialize local work with full replacements here and in other tabs. No network calls inside. */
  private atomic<T>(
    write: (raw: IDBTransaction, readMeta: ReadMeta, readAll: ReadAll) => T | Promise<T>,
    what: Touched | null = { kinds: [...KINDS, 'meta'], ids: [] }, settled?: (ok: boolean, result?: T) => void
  ): Promise<T> {
    const next = this.queue.then(async () => {
      const tx = this.db.transaction([...KINDS, 'meta'], 'readwrite')
      let result: T
      try {
        result = await write(unwrap(tx), key => tx.objectStore('meta').get(key), (kind, id) => tx.objectStore(kind).getAll(id))
      } catch (e) {
        // A synchronous put error must also roll back earlier writes.
        if (!tx.error) tx.abort()
        await tx.done.catch(() => {})
        throw e
      }
      await tx.done
      return result
    })
    // Report refusals before flush resolves, and let the next queued write run after an abort.
    this.queue = next.then(result => settled?.(true, result), (e) => {
      if (what) this.onError(e, what)
      settled?.(false)
    })
    return next
  }

  /** Only await reads from this transaction. Notify settled before flush resolves, even on abort. */
  batch<T>(
    write: (writer: SyncWriter, readMeta: ReadMeta, readAll: ReadAll) => T | Promise<T>,
    current?: () => boolean, what?: Touched, settled?: (ok: boolean, result?: T) => void, source: 'local' | 'quiet' = 'local'
  ): Promise<T> {
    return this.atomic(async (tx, readMeta, readAll) => {
      let last: EventTarget | undefined
      let changed = false
      const result = await write({
        putMany(kind, values) {
          if (values.length) changed = true
          for (const value of values) last = tx.objectStore(kind).put(plain(value))
        },
        delete(kind, ids) {
          if (ids.length) changed = true
          for (const id of ids) last = tx.objectStore(kind).delete(id)
        },
        setMeta(key, value) {
          if (affectsSync(key)) changed = true
          last = tx.objectStore('meta').put(plain(value), key)
        }
      }, readMeta, readAll)
      if (this.scope && changed && source === 'local') last = tx.objectStore('meta').put(uid(), 'syncRevision')
      // A local edit may queue behind this batch while its writes are still running.
      if (current) last?.addEventListener('success', () => {
        if (!current()) tx.abort()
      })
      return result
    }, what, settled)
  }

  /** Replaces everything (import, «Удалить всё») in one transaction */
  replaceAll(
    data: Omit<Loaded, 'meta'>, meta: Map<string, unknown>, accept?: (readMeta: ReadMeta) => Promise<boolean>
  ): Promise<'saved' | 'dataset-changed' | 'metadata-changed'> {
    const copy = plain(data)
    const metaCopy = [...meta].map(([k, v]) => [k, plain(v)] as const)
    const dataset = this.scope?.getDatasetId()
    return this.atomic(async (raw, readMeta) => {
      if (this.scope && await readMeta('datasetId') !== dataset) return 'dataset-changed'
      if (accept && !await accept(readMeta)) return 'metadata-changed'
      for (const kind of KINDS) {
        const store = raw.objectStore(kind)
        store.clear()
        for (const value of copy[kind]) store.put(value)
      }
      const store = raw.objectStore('meta')
      store.clear()
      for (const [k, v] of metaCopy) store.put(v, k)
      return 'saved'
    })
  }

  /** Resolves when every write made so far has finished (tests, before reload) */
  flush(): Promise<void> {
    return this.queue.then(() => undefined)
  }

  close() {
    this.db.close()
  }
}
