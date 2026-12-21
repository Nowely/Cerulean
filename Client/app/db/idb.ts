// IndexedDB: the only storage. Everything is read into memory once; every change is written through.
import { openDB, unwrap, type DBSchema, type IDBPDatabase } from 'idb'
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

export class Storage {
  private queue: Promise<unknown> = Promise.resolve()

  private constructor(private db: IDBPDatabase<Schema>, private onError: (e: unknown, what: Touched) => void) {}

  static async open(name = 'cerulean', onError: (e: unknown, what: Touched) => void = console.error): Promise<Storage> {
    const db = await openDB<Schema>(name, 1, {
      upgrade(db) {
        db.createObjectStore('pages', { keyPath: 'id' })
        db.createObjectStore('records', { keyPath: 'id' }).createIndex('pageId', 'pageId')
        db.createObjectStore('sections', { keyPath: 'id' })
        db.createObjectStore('entries', { keyPath: 'id' })
        db.createObjectStore('meta')
      }
    })
    return new Storage(db, onError)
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

  /** Writes run one after another, in the order they were made; a refused one is reported with what it was about */
  private run(task: () => Promise<unknown>, what: Touched, propagate = false, settled?: (ok: boolean) => void): Promise<void> {
    const next = this.queue.then(task)
    this.queue = next.then(() => settled?.(true), (e) => {
      this.onError(e, what)
      settled?.(false)
    })
    return (propagate ? next : this.queue).then(() => undefined)
  }

  putMany(kind: Kind, values: (Page | Rec | Section | Entry)[], settled?: (ok: boolean) => void): Promise<void> {
    const data = values.map(plain)
    return this.run(async () => {
      if (data.length === 1) return this.db.put(kind, data[0] as never)
      const tx = this.db.transaction(kind, 'readwrite')
      try {
        for (const value of data) unwrap(tx).objectStore(kind).put(value)
      } catch (e) {
        tx.abort()
        await tx.done.catch(() => {})
        throw e
      }
      await tx.done
    }, { kinds: [kind], ids: values.map(v => v.id) }, false, settled)
  }

  delete(kind: Kind, ids: string[]): Promise<void> {
    return this.run(async () => {
      const tx = this.db.transaction(kind, 'readwrite')
      await Promise.all([...ids.map(id => tx.store.delete(id)), tx.done])
    }, { kinds: [kind], ids })
  }

  setMeta(key: string, value: unknown): Promise<void> {
    const data = plain(value)
    return this.run(() => this.db.put('meta', data, key), { kinds: ['meta'], ids: [key] })
  }

  /** Best-effort metadata write queued in order without triggering the global write-failure handler. */
  trySetMeta(key: string, value: unknown): Promise<boolean> {
    const data = plain(value)
    let ok = false
    const next = this.queue.then(async () => {
      await this.db.put('meta', data, key)
      ok = true
    })
    this.queue = next.catch(() => {})
    return next.then(() => ok, () => false)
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
  private async atomic<T>(
    write: (raw: IDBTransaction, readMeta: ReadMeta, readAll: ReadAll) => T | Promise<T>,
    what?: Touched, settled?: (ok: boolean, result?: T) => void
  ): Promise<T> {
    let result!: T
    await this.run(async () => {
      const tx = this.db.transaction([...KINDS, 'meta'], 'readwrite')
      try {
        result = await write(unwrap(tx), key => tx.objectStore('meta').get(key), (kind, id) => tx.objectStore(kind).getAll(id))
      } catch (e) {
        // A synchronous put error must also roll back earlier writes.
        if (!tx.error) tx.abort()
        await tx.done.catch(() => {})
        throw e
      }
      await tx.done
    }, what ?? { kinds: [...KINDS, 'meta'], ids: [] }, true, ok => settled?.(ok, ok ? result : undefined))
    return result
  }

  /** Only await reads from this transaction. Notify settled before flush resolves, even on abort. */
  batch<T>(
    write: (writer: SyncWriter, readMeta: ReadMeta, readAll: ReadAll) => T | Promise<T>,
    current?: () => boolean, what?: Touched, settled?: (ok: boolean, result?: T) => void
  ): Promise<T> {
    return this.atomic(async (tx, readMeta, readAll) => {
      let last: EventTarget | undefined
      const result = await write({
        putMany(kind, values) {
          for (const value of values) last = tx.objectStore(kind).put(plain(value))
        },
        delete(kind, ids) {
          for (const id of ids) last = tx.objectStore(kind).delete(id)
        },
        setMeta(key, value) {
          last = tx.objectStore('meta').put(plain(value), key)
        }
      }, readMeta, readAll)
      // A local edit may queue behind this batch while its writes are still running.
      if (current) last?.addEventListener('success', () => {
        if (!current()) tx.abort()
      })
      return result
    }, what, settled)
  }

  /** Replaces everything (import, «Удалить всё») in one transaction */
  replaceAll(data: Omit<Loaded, 'meta'>, meta: Map<string, unknown>): Promise<void> {
    const copy = plain(data)
    const metaCopy = [...meta].map(([k, v]) => [k, plain(v)] as const)
    return this.atomic((raw) => {
      for (const kind of KINDS) {
        const store = raw.objectStore(kind)
        store.clear()
        for (const value of copy[kind]) store.put(value)
      }
      const store = raw.objectStore('meta')
      store.clear()
      for (const [k, v] of metaCopy) store.put(v, k)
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
