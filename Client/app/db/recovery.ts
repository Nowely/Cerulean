import { stampOf, type Gone } from '~/domain/bucket'
import { uid } from '~/domain/ids'
import type { Rec, Page } from '~/domain/types'

interface Refused {
  kind: 'records' | 'pages'
  base: number | null
  value: Page | Rec
  conflict?: boolean
}

export interface Recovery extends Refused {
  key: string
  raw: string
}

/** A newly created object expects no existing row. A tombstone is not an empty slot. */
export function matchesBase(copy: Refused, stored: Page | Rec | undefined, gone?: Gone) {
  return copy.base === null
    ? !stored && !gone?.[copy.kind][copy.value.id]
    : !!stored && stampOf(stored) === copy.base
}

export function hasDestination(row: Rec, host?: Page, parent?: Rec, stored?: Page | Rec) {
  if (!host || host.deletedAt) return false
  if (row.parentId && (!parent || parent.deletedAt || parent.pageId !== row.pageId)) return false
  const fields = new Set(host.props.map(p => p.id))
  if (Object.keys({ ...row.stockBuy, ...row.stockUnits }).some(id => !fields.has(id))) return false

  // A move keeps the original value alongside its visible copy. A retry may carry it through unchanged.
  const base = stored && 'pageId' in stored && stored.id === row.id && stored.pageId === row.pageId ? stored : undefined
  const linked = new Set(Object.entries(base?.valueOrigins ?? {}).flat())
  for (const id of Object.keys({ ...base?.values, ...row.values })) {
    if (!fields.has(id) && (!linked.has(id) || row.values[id] !== base?.values[id])) return false
  }
  return true
}

const MAX_OWN_COPIES = 64

/** One local key per failed edit and tab. Older databases have no dataset marker until their first replacement. */
export class RecoveryCopies {
  private readonly tab = uid()
  private prefix: string

  constructor(private name: string, dataset?: string) {
    this.prefix = `${name}:recovery:${dataset ?? ''}:`
  }

  private own(key: string) {
    return this.prefix + this.tab + ':' + key
  }

  save(key: string, copy: Refused) {
    const target = this.own(key)
    try {
      // A refused backup is visible to the editor. Evicting another active edit would hide its loss.
      if (!this.hasOwn(key)) {
        const prefix = this.own('')
        if (this.keys().filter(k => k.startsWith(prefix)).length >= MAX_OWN_COPIES) return false
      }
      localStorage.setItem(target, JSON.stringify(copy))
      return true
    } catch {
      return false
    }
  }

  hasOwn(key: string) {
    try {
      return localStorage.getItem(this.own(key)) !== null
    } catch {
      return false
    }
  }

  remove(key: string) {
    try {
      localStorage.removeItem(this.own(key))
    } catch { /* Site data blocked. */ }
  }

  private keys() {
    try {
      return Object.keys(localStorage).filter(key => key.startsWith(this.prefix))
    } catch {
      return []
    }
  }

  load() {
    const copies: Recovery[] = []
    const seen = new Set<string>()
    for (const key of this.keys()) {
      if (key.startsWith(this.own(''))) continue
      const removeKey = (k: string) => {
        try {
          localStorage.removeItem(k)
        } catch { /* Site data blocked. */ }
      }
      try {
        const raw = localStorage.getItem(key)
        if (!raw) continue
        const copy = JSON.parse(raw) as Refused
        const { kind, value, base } = copy
        if (!value?.id || !key.endsWith(`:${kind}:${value.id}`) || !(base === null || Number.isFinite(base))) {
          removeKey(key)
          continue
        }
        if (kind === 'pages'
          ? !('title' in value && Array.isArray(value.views) && Array.isArray(value.props))
          : kind !== 'records' || !('pageId' in value && typeof value.text === 'string')) {
          removeKey(key)
          continue
        }
        const sig = `${kind}:${value.id}:${base}:${JSON.stringify(value)}`
        if (seen.has(sig)) {
          removeKey(key)
          continue
        }
        seen.add(sig)
        copies.push({ ...copy, key, raw })
      } catch {
        // One unreadable copy must not prevent startup, hide another edit, or keep consuming quota.
        removeKey(key)
      }
    }
    return copies.sort((a, b) => stampOf(a.value) - stampOf(b.value))
  }

  current(copy: Recovery) {
    try {
      return localStorage.getItem(copy.key) === copy.raw
    } catch {
      return false
    }
  }

  discard(copy: Recovery) {
    // The original tab could still be typing.
    if (this.current(copy)) {
      try {
        localStorage.removeItem(copy.key)
      } catch { /* Site data blocked. */ }
    }
  }

  pruneOtherDatasets() {
    const root = `${this.name}:recovery:`
    try {
      for (const key of Object.keys(localStorage)) {
        if (key.startsWith(root) && !key.startsWith(this.prefix)) localStorage.removeItem(key)
      }
    } catch { /* Site data blocked. */ }
  }

  replace(dataset?: string) {
    const next = new RecoveryCopies(this.name, dataset)
    next.pruneOtherDatasets()
    return next
  }
}
