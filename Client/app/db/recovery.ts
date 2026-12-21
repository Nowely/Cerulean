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

export function hasDestination(row: Rec, host?: Page, parent?: Rec) {
  if (!host || host.deletedAt) return false
  if (row.parentId && (!parent || parent.deletedAt || parent.pageId !== row.pageId)) return false
  const fields = Object.keys({ ...row.values, ...row.stockBuy, ...row.stockUnits })
  return fields.every(id => host.props.some(prop => prop.id === id))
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

  private ownKeys() {
    const ownPrefix = this.own('')
    return this.keys().filter(k => k.startsWith(ownPrefix))
  }

  save(key: string, copy: Refused) {
    const target = this.own(key)
    try {
      const existing = this.ownKeys()
      if (!existing.includes(target) && existing.length >= MAX_OWN_COPIES) {
        // Evict the oldest recovery entries for this tab before writing a new one
        const dated = existing.map((k) => {
          try {
            const parsed = JSON.parse(localStorage.getItem(k) ?? 'null') as Refused | null
            return { k, stamp: parsed?.value ? stampOf(parsed.value) : -1 }
          } catch {
            return { k, stamp: -1 }
          }
        }).sort((a, b) => a.stamp - b.stamp)
        for (const old of dated.slice(0, existing.length - MAX_OWN_COPIES + 1)) {
          localStorage.removeItem(old.k)
        }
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
