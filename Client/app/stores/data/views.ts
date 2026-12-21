// Reactive read layer, indexes, descendant queries, link graph, and Home/Favorites/Trash projections for useDataStore.
// Zero db/* imports: pure reactive selectors over the store's in-memory collections.
import { computed, type Ref } from 'vue'
import type { Entry, Id, Page, Rec, Section } from '~/domain/types'
import type { Hit } from '~/domain/search'
import { bodyOf, mentionReason } from '~/domain/body'
import { homeOrder } from '~/domain/homeOrder'
import { recentPages } from '~/domain/seed'
import { allChildren, descendantsOf } from './helpers'

/** A row of «Связано» and why it is there: see `relatedOf` */
export interface Related {
  hit: Hit
  why: 'text' | 'quote' | 'hand'
  /** `quote`: the sentence of the other body that mentions this record */
  quote?: string
}

export interface ViewSelectorsContext {
  pages: Ref<Record<Id, Page>>
  records: Ref<Record<Id, Rec>>
  sections: Ref<Record<Id, Section>>
  entries: Ref<Entry[]>
  getSwitchedInbox: () => Id | undefined
}

export function createViewSelectors(ctx: ViewSelectorsContext) {
  const { pages, records, sections, entries, getSwitchedInbox } = ctx

  const livePages = computed(() => Object.values(pages.value).filter(p => !p.deletedAt && p.kind !== 'template').sort((a, b) => a.order - b.order))
  const pageTemplates = computed(() => Object.values(pages.value).filter(p => !p.deletedAt && p.kind === 'template').sort((a, b) => b.createdAt - a.createdAt))
  const liveIds = computed(() => new Set(livePages.value.map(p => p.id)))
  /** Live records whose page is live too */
  const liveRecords = computed(() => Object.values(records.value).filter(r => !r.deletedAt && liveIds.value.has(r.pageId)))

  const byPage = computed(() => {
    const map = new Map<Id, Rec[]>()
    for (const r of liveRecords.value) {
      if (r.parentId) continue
      const list = map.get(r.pageId) ?? []
      list.push(r)
      map.set(r.pageId, list)
    }
    return map
  })

  const byParent = computed(() => {
    const map = new Map<Id, Rec[]>()
    for (const r of liveRecords.value) {
      if (!r.parentId) continue
      const list = map.get(r.parentId) ?? []
      list.push(r)
      map.set(r.parentId, list)
    }
    for (const list of map.values()) list.sort((a, b) => a.order - b.order)
    return map
  })

  // Selection previews and the action share the same index, including children in trash.
  const childrenByParent = computed(() => allChildren(records.value))

  const recordsOf = (pageId: Id) => byPage.value.get(pageId) ?? []
  const subitemsOf = (recId: Id) => byParent.value.get(recId) ?? []

  /** Walk all descendants, including trash, independently of object insertion order. */
  function descendants(ids: Id[], source = records.value, children = source === records.value ? childrenByParent.value : allChildren(source)): Rec[] {
    return descendantsOf(ids, source, children)
  }

  function recordScope(ids: Id[]) {
    const rows = descendants(ids)
    return { total: rows.length, trashed: rows.filter(r => r.deletedAt).length }
  }

  /** Who links to a thing, by the thing: hand links (`links`) and mentions in a body (`mentions`, of records and pages) */
  const incoming = computed(() => {
    const hand = new Map<Id, Rec[]>()
    const text = new Map<Id, Hit[]>()
    const add = <T>(map: Map<Id, T[]>, id: Id, x: T) => {
      const list = map.get(id) ?? []
      list.push(x)
      map.set(id, list)
    }
    for (const r of liveRecords.value) {
      for (const id of r.links ?? []) add(hand, id, r)
      for (const id of r.mentions ?? []) add(text, id, { kind: 'record', rec: r })
    }
    for (const p of livePages.value) for (const id of p.mentions ?? []) add(text, id, { kind: 'page', page: p })
    return { hand, text }
  })

  /** The live name of what a mention points at (the name it had when it was made, once that is gone for good) */
  function nameOf(id: Id, label?: string): string {
    const rec = records.value[id]
    if (rec) return rec.text
    const page = pages.value[id]
    if (page) return page.title || 'Без названия'
    return label ?? ''
  }

  function hitOf(id: Id): Hit | null {
    const rec = records.value[id]
    const page = pages.value[id]
    if (rec && !rec.deletedAt && liveIds.value.has(rec.pageId)) return { kind: 'record', rec }
    if (page && !page.deletedAt && page.kind !== 'template') return { kind: 'page', page }
    return null
  }

  const idOfHit = (h: Hit) => h.kind === 'page' ? h.page.id : h.rec.id

  /**
   * «Связано» of a record and why each row is there (v23): `text` its own body mentions the thing («Покупки · в тексте»),
   * `quote` the thing's body mentions this record (the sentence around the mention), `hand` a link made in «Связать».
   * What it mentions and links to first, then what mentions it and links to it; live things only, each once, a mention
   * winning over a hand link to the same thing
   */
  function relatedOf(recId: Id): Related[] {
    const rec = records.value[recId]
    const page = rec ? undefined : pages.value[recId]
    const out: Related[] = []
    const seen = new Set<Id>([recId])
    const fromText = incoming.value.text.get(recId) ?? []
    const quote = (h: Hit) => mentionReason(bodyOf(h.kind === 'page' ? h.page : h.rec), recId, nameOf)
    const push = (hit: Hit | null | undefined, why: Related['why']) => {
      if (!hit || seen.has(idOfHit(hit))) return
      seen.add(idOfHit(hit))
      out.push(why === 'quote' ? { hit, why, quote: quote(hit) } : { hit, why })
    }
    // Its own links first (a mention of the same thing gives the row its reason), then its own mentions, then the others'
    for (const id of rec?.links ?? []) {
      const back = fromText.find(h => idOfHit(h) === id)
      if (rec?.mentions?.includes(id)) push(hitOf(id), 'text')
      else push(back ?? hitOf(id), back ? 'quote' : 'hand')
    }
    for (const id of rec?.mentions ?? page?.mentions ?? []) push(hitOf(id), 'text')
    for (const h of fromText) push(h, 'quote')
    for (const r of incoming.value.hand.get(recId) ?? []) push({ kind: 'record', rec: r }, 'hand')
    return out
  }

  /** «Связано» of a record: what it mentions or links to, then what mentions it or links to it */
  function linksOf(recId: Id): Hit[] {
    return relatedOf(recId).map(x => x.hit)
  }

  /** Whether `a` and `b` are linked by a mention in either body (as against only by hand) */
  function mentioned(a: Id, b: Id): boolean {
    const holds = (x: Id, y: Id) => (records.value[x]?.mentions ?? pages.value[x]?.mentions ?? []).includes(y)
    return holds(a, b) || holds(b, a)
  }

  const inbox = computed(() => {
    const switchedTo = getSwitchedInbox()
    const target = switchedTo && pages.value[switchedTo]
    return target && !target.deletedAt ? target : livePages.value.find(p => p.kind === 'inbox')!
  })

  const sectionList = computed(() => Object.values(sections.value).sort((a, b) => a.order - b.order))

  /** «Мои страницы»: pages without a section and outside Избранное, newest first by creation (a list you aim at must not reorder) */
  const recentlyMade = computed(() => livePages.value
    .filter(p => p.kind === 'page' && (!p.sectionId || !sections.value[p.sectionId]) && p.favorite === null)
    .sort((a, b) => b.createdAt - a.createdAt))

  /** The legacy order is the baseline until a person drags; favourites stay in their section's order. */
  function homePages(sectionId: Id | null): Page[] {
    const list = livePages.value.filter(p => sectionId === null
      ? p.kind === 'page' && (!p.sectionId || !sections.value[p.sectionId])
      : p.sectionId === sectionId)
    if (sectionId === null) list.sort((a, b) => b.createdAt - a.createdAt)
    return homeOrder(list, sectionId)
  }

  /** Избранное: pages and records with a position. Сегодня is not one: it sits at the top with Входящие (main flow, item 1) */
  const favorites = computed(() => [
    ...livePages.value.filter(p => p.favorite !== null && p.kind !== 'today').map(page => ({ kind: 'page' as const, page, at: page.favorite! })),
    ...liveRecords.value.filter(r => r.favorite !== null).map(rec => ({ kind: 'record' as const, rec, at: rec.favorite! }))
  ].sort((a, b) => a.at - b.at))

  const trash = computed(() => [
    ...Object.values(pages.value).filter(p => p.deletedAt && p.kind !== 'template').map(page => ({ kind: 'page' as const, page, at: page.deletedAt! })),
    ...Object.values(records.value).filter(r => r.deletedAt && (!r.parentId || records.value[r.parentId]?.deletedAt !== r.deletedAt) && liveIds.value.has(r.pageId)).map(rec => ({ kind: 'record' as const, rec, at: rec.deletedAt! }))
  ].sort((a, b) => b.at - a.at))

  const recent = computed(() => recentPages(entries.value))

  /** Where a record lives, for «в Задачи»: its page, or the record it is a subitem of */
  function placeOf(rec: Rec): { title: string, page: Page | undefined, parent: Rec | undefined } {
    const parent = rec.parentId ? records.value[rec.parentId] : undefined
    const page = pages.value[rec.pageId]
    return { title: parent?.text ?? page?.title ?? '', page, parent }
  }

  return {
    livePages,
    pageTemplates,
    liveIds,
    liveRecords,
    byPage,
    byParent,
    childrenByParent,
    recordsOf,
    subitemsOf,
    descendants,
    recordScope,
    incoming,
    nameOf,
    hitOf,
    relatedOf,
    linksOf,
    mentioned,
    inbox,
    sectionList,
    recentlyMade,
    homePages,
    favorites,
    trash,
    recent,
    placeOf
  }
}
