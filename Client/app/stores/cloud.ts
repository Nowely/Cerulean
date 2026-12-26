// Sync through the person's own bucket (sync delta, items 5–16). IndexedDB stays the source: a round trip reads
// `cerulean/data.json` (only when it changed, by ETag), merges it with what is here (the later version of each thing
// wins whole) and writes it back when this side has anything the bucket lacks. It runs 2 s after a change, when the
// app opens or comes back, when the network comes back and every 30 s. One tab of a browser runs it (a Web Lock).
// A failure of one try shows nothing; the same failure three times in a row stops sync and Настройки say why.
import { defineStore } from 'pinia'
import { computed, ref, watch } from 'vue'
import { useDataStore } from './data'
import {
  CHECK_KEY, DATA_KEY, emptySide, fileOf, mergeSides, parseFile, receiptText, signOf, stateText,
  type CloudMeta, type Side, type SyncError, type SyncView
} from '~/domain/bucket'
import { getObject, putObject, S3Error, YANDEX, type S3Config, type S3Fail } from '~/domain/s3'
import { uid } from '~/domain/ids'

/** A round trip waits this long after a change, so a run of edits goes in one */
const AFTER_CHANGE_MS = 2000
const EVERY_MS = 30_000
/** The same failure this many times in a row stops sync and says so (item 12) */
const STOP_AFTER = 3
/** Cap consecutive 412 conflict retries inside a single roundTrip so a busy or buggy server cannot spin forever */
const MAX_CONFLICT_RETRIES = 3

/** What «Подключить» can answer besides success (item 7) */
export type ConnectFail = 'key' | 'access' | 'reach' | 'offline' | 'storage'

export interface SyncForm {
  bucket: string
  keyId: string
  secret: string
  /** «Другой адрес»; empty: Yandex Object Storage */
  endpoint?: string
  region?: string
}

/** The theme is kept by color-mode, outside the data store: the app hands it over */
export interface ThemeSlot {
  get: () => string
  set: (v: string) => void
}

const config = (m: Pick<CloudMeta, keyof S3Config>): S3Config => ({ endpoint: m.endpoint, region: m.region, bucket: m.bucket, keyId: m.keyId, secret: m.secret })

/** The bucket's file, or why it cannot be read: anything but Cerulean's file is a bucket that does not answer */
function read(got: { status: number, body: string }): { side: Side, newer: boolean } {
  if (got.status === 404) return { side: emptySide(), newer: false }
  try {
    return parseFile(got.body)
  } catch {
    throw new S3Error('reach', got.status, 'NotOurFile')
  }
}

export const useCloudStore = defineStore('cloud', () => {
  const data = useDataStore()
  const meta = computed(() => data.cloud)
  const on = computed(() => !!meta.value)
  const connectionKey = computed(() => {
    const m = meta.value
    return m ? [m.endpoint, m.region, m.bucket, m.keyId, m.secret, m.device].join('\0') : null
  })
  const online = ref(typeof navigator === 'undefined' || navigator.onLine !== false)

  // Refreshing the last check time alone must not rescan all rows in Settings.
  const syncedThrough = computed(() => meta.value?.synced)
  const pending = computed(() => syncedThrough.value === undefined ? { count: 0, first: null } : data.pendingAfter(syncedThrough.value))
  const view = computed<SyncView & { waitingSince: number | null }>(() => ({
    on: on.value,
    at: meta.value?.at ?? 0,
    offline: !online.value,
    pending: pending.value.count,
    error: meta.value?.error ?? null,
    newer: meta.value?.newer ?? false,
    waitingSince: pending.value.first
  }))
  /** Connected and neither stopped by an error nor read-only: the copy reminders rest meanwhile (item 3) */
  const working = computed(() => !!meta.value && !meta.value.error && !meta.value.newer)
  const stopped = computed(() => !!meta.value && (!!meta.value.error || meta.value.newer))
  const state = (now: number) => stateText(
    online.value
      ? { on: on.value, at: meta.value?.at ?? 0, offline: false, pending: 0, error: meta.value?.error ?? null, newer: meta.value?.newer ?? false }
      : view.value,
    now
  )
  const sign = (now: number) => {
    const m = meta.value
    if (!m) return null
    if (m.error || m.newer) return 'warn' as const
    if (online.value) return null
    return signOf(view.value, now)
  }

  // ---------- the theme ----------

  let theme: ThemeSlot | null = null
  /** The theme a round trip just set: its echo through color-mode is not a change of the person's */
  let applied: string | null = null

  function applyTheme(v: string | undefined) {
    if (!theme || !v || theme.get() === v) return
    applied = v
    theme.set(v)
  }

  function themeChanged(v: string) {
    if (v === applied) {
      applied = null
      return
    }
    applied = null
    data.touchSettings()
  }

  /** What syncs from here: the data store's side, the theme added to its settings */
  function here(): Side {
    const side = data.side()
    return theme && side.settings ? { ...side, settings: { ...side.settings, value: { ...side.settings.value, theme: theme.get() } } } : side
  }

  // ---------- writing the file ----------

  /** A service that refuses a conditional write (501) is written to plainly: the next round trips heal a lost race */
  let plainWrites = false

  async function write(cfg: S3Config, body: string, cond: { ifMatch?: string | null, ifNoneMatch?: boolean }) {
    const { signal } = session
    try {
      return await putObject(cfg, DATA_KEY, body, plainWrites ? {} : cond, signal)
    } catch (e) {
      if (signal.aborted || !(e instanceof S3Error && e.reason === 'unsupported') || plainWrites) throw e
      plainWrites = true
      return putObject(cfg, DATA_KEY, body, {}, signal)
    }
  }

  // ---------- a round trip ----------

  /** Stop requests and ignore any late response from a previous connection. */
  let session = new AbortController()
  function resetSession() {
    session.abort()
    session = new AbortController()
    return session
  }

  let knownConnection: string | null = connectionKey.value
  let fails: { reason: S3Fail | null, n: number } = { reason: null, n: 0 }
  let again = false

  async function once(m: CloudMeta, mine: AbortController) {
    const cfg = config(m)
    const mark = data.clockNow()
    const got = await getObject(cfg, DATA_KEY, m.etag, mine.signal)
    if (mine !== session || data.cloud !== m) return
    const there = got.status === 304 ? null : read(got)
    const newer = there?.newer ?? m.newer
    let etag = got.etag
    let synced = mark
    let syncedRevision = m.syncedRevision
    let upload: string | undefined
    const applied = await data.syncIfCurrent(m, (writer, latest, revision) => {
      let ahead: boolean
      if (there) {
        const quiet = data.clockNow() === mark
        const merged = mergeSides(here(), there.side)
        applyTheme(data.takeRemote(merged, writer)?.theme)
        ahead = merged.ahead
        if (quiet && !(ahead && newer)) synced = data.clockNow()
      } else {
        // A delayed tab can save a different object below our clock. Older clients only advance stamps.
        ahead = revision !== m.syncedRevision || latest > m.synced
      }
      // A device returning after a month offline must see restorations before expiring trash.
      if (!newer && data.purgeOld(writer)) ahead = true
      if (ahead && newer) {
        synced = m.synced
        return
      }
      syncedRevision = revision
      if (ahead) {
        // Capture exactly this transaction, before another edit can enter the in-memory side.
        synced = data.clockNow()
        upload = JSON.stringify(fileOf(here()))
      }
    })
    if (!applied || mine !== session) return
    if (upload) {
      etag = (await write(cfg, upload, got.status === 404 ? { ifNoneMatch: true } : { ifMatch: etag })).etag
      if (mine !== session) return
    }
    await data.patchCloud(m, { etag, at: Date.now(), synced, syncedRevision, error: null, newer })
  }

  async function failed(e: unknown, m: CloudMeta, canRetryConflict = false): Promise<boolean> {
    const reason: S3Fail = e instanceof S3Error ? e.reason : 'reach'
    if (reason === 'offline') {
      online.value = false
      return false
    }
    // Someone wrote between the read and the write: read again immediately up to MAX_CONFLICT_RETRIES
    if (reason === 'conflict' && canRetryConflict) {
      again = true
      return true
    }
    fails = fails.reason === reason ? { reason, n: fails.n + 1 } : { reason, n: 1 }
    if (fails.n >= STOP_AFTER && m.error === null) {
      const error: SyncError = reason === 'key' || reason === 'access' ? reason : 'reach'
      await data.patchCloud(m, { error })
    }
    return false
  }

  /** A key that stopped working or lost its rights waits for «Ввести ключ заново»; a bucket that does not answer is tried again */
  const waitsForKey = () => data.cloud?.error === 'key' || data.cloud?.error === 'access'

  const disconnecting = ref(false)
  let current: Promise<void> | null = null

  /** One round trip at a time; asked during one, it runs once more right after. Resolves when they are through */
  function roundTrip(): Promise<void> {
    if (current) {
      again = true
      return current
    }
    const run = async () => {
      let conflicts = 0
      do {
        again = false
        const m = data.cloud
        if (!m || disconnecting.value || waitsForKey() || !online.value) return
        const mine = session
        try {
          await once(m, mine)
          conflicts = 0
          fails = { reason: null, n: 0 }
        } catch (e) {
          if (mine === session && data.cloud === m) {
            if (await failed(e, m, conflicts < MAX_CONFLICT_RETRIES)) conflicts++
            else conflicts = 0
          }
        }
      } while (again)
    }
    // Cleared after the assignment even when the run ends at once (nothing connected): `.finally` waits a microtask
    current = run().finally(() => {
      current = null
    })
    return current
  }

  // ---------- when ----------

  let soon: ReturnType<typeof setTimeout> | undefined
  /** One tab of this browser runs the round trips; the others take what it brings through IndexedDB */
  let leader = false

  function schedule(ms = AFTER_CHANGE_MS) {
    clearTimeout(soon)
    if (!data.cloud) return
    soon = setTimeout(() => {
      if (leader) void roundTrip()
    }, ms)
  }

  let started = false
  /** Starts the triggers once the data is read (app.vue) */
  function start(slot?: ThemeSlot) {
    if (started) return
    started = true
    if (slot) {
      theme = slot
      watch(slot.get, v => themeChanged(v))
    }
    data.onChange(() => schedule())
    // Connected, rekeyed, switched bucket, or disconnected in another tab: reset state and wake leader cleanly
    knownConnection = connectionKey.value
    watch(connectionKey, (next) => {
      if (next === knownConnection) return
      knownConnection = next
      resetSession()
      clearTimeout(soon)
      fails = { reason: null, n: 0 }
      plainWrites = false
      if (next && leader) schedule(0)
    })
    if (typeof window === 'undefined') {
      leader = true
      return
    }
    window.addEventListener('online', () => {
      online.value = true
      if (leader) void roundTrip()
    })
    window.addEventListener('offline', () => {
      online.value = false
    })
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible' && leader) void roundTrip()
    })
    setInterval(() => {
      if (leader && document.visibilityState !== 'hidden') void roundTrip()
    }, EVERY_MS)
    const lead = () => {
      leader = true
      void roundTrip()
    }
    const locks = (navigator as Navigator & { locks?: LockManager }).locks
    if (locks?.request) void locks.request('cerulean-sync', () => new Promise<void>(() => lead())).catch(lead)
    else lead()
  }

  // ---------- Настройки ----------

  /**
   * «Подключить» (items 7, 8): a small test object is written and read back with its ETag; nothing is kept until that
   * works. Then the first connect merges both sides with no question and the receipt says what came from the bucket
   */
  async function connect(form: SyncForm): Promise<{ ok: true, text: string } | { ok: false, reason: ConnectFail }> {
    const cfg: S3Config = {
      endpoint: form.endpoint?.trim() || YANDEX.endpoint,
      region: form.region?.trim() || YANDEX.region,
      bucket: form.bucket.trim(),
      keyId: form.keyId.trim(),
      secret: form.secret.trim()
    }
    if (!online.value) return { ok: false, reason: 'offline' }
    const device = data.cloud?.device ?? uid('d')
    const startedIn = session
    const commit = data.beginConnect()
    let got: Awaited<ReturnType<typeof getObject>>
    let there: ReturnType<typeof read>
    try {
      const probe = JSON.stringify({ app: 'cerulean', device, at: Date.now() })
      await putObject(cfg, CHECK_KEY, probe)
      const back = await getObject(cfg, CHECK_KEY)
      if (back.status !== 200 || back.body !== probe) throw new S3Error('reach', back.status, 'ProbeLost')
      got = await getObject(cfg, DATA_KEY)
      there = read(got)
    } catch (e) {
      const reason = e instanceof S3Error ? e.reason : 'reach'
      return { ok: false, reason: reason === 'key' || reason === 'access' || reason === 'offline' ? reason : 'reach' }
    }
    if (startedIn !== session) return { ok: false, reason: 'storage' }
    const result = await commit({ ...cfg, device, etag: got.etag, at: Date.now(), error: null, newer: there.newer }, there.side).catch(() => null)
    if (!result) return { ok: false, reason: 'storage' }
    knownConnection = connectionKey.value
    const mine = resetSession()
    clearTimeout(soon)
    applyTheme(result.theme)
    fails = { reason: null, n: 0 }
    plainWrites = false
    const m = data.cloud!
    if (result.upload) {
      try {
        const put = await write(cfg, JSON.stringify(fileOf(here())), got.status === 404 ? { ifNoneMatch: true } : { ifMatch: got.etag })
        if (mine === session) await data.patchCloud(m, { etag: put.etag, synced: result.at, syncedRevision: result.revision, at: Date.now() })
      } catch (e) {
        if (mine === session) {
          // The check passed a moment ago: the next round trips send it
          await failed(e, m)
          await data.patchCloud(m, { etag: null })
          schedule()
        }
      }
    }
    return { ok: true, text: receiptText(result.added) }
  }

  /** «Синхронизировать сейчас» */
  async function now() {
    await roundTrip()
  }

  /** Stop this session immediately. Report success only when the browser has forgotten the key. */
  async function disconnect() {
    if (!data.cloud || disconnecting.value) return null
    disconnecting.value = true
    resetSession()
    clearTimeout(soon)
    try {
      const restore = await data.disconnectCloud()
      if (!restore) return null
      fails = { reason: null, n: 0 }
      plainWrites = false
      return async () => {
        if (!await restore()) return false
        void roundTrip()
        return true
      }
    } finally {
      disconnecting.value = false
    }
  }

  return { meta, on, online, working, stopped, pending, state, sign, start, connect, now, disconnect, disconnecting, roundTrip }
})
