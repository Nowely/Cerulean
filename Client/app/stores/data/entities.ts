// Core entity CRUD (pages, records, sections, journal entries), favorites, department memory, bodies, and links for useDataStore.
// Zero db/* imports: all persistence flows through callbacks supplied by stores/data.ts.
import type { ComputedRef, Ref } from 'vue'
import type { BodyDoc, Entry, Id, Page, Rec, RecTemplate, Section, Settings } from '~/domain/types'
import type { SyncKind } from '~/domain/bucket'
import { bodyOf, isEmptyDoc, mentionIds, remapMentions, unmention, type BodyOwner } from '~/domain/body'
import { departmentProp, departmentStem } from '~/domain/departmentMemory'
import { newPage, newRecord, newSection } from '~/domain/factory'
import { uid } from '~/domain/ids'
import { retitle } from '~/domain/mention'
import { topOrder } from '~/domain/views'
import type { Creation, Publication, Save, SyncEntity, SystemEditEntry } from './helpers'

/** Opening a page is not a change to sync: it rides along with the page's next change */
const QUIET_PAGE = new Set(['seenAt', 'openedAt'])
// Only local layout and bookkeeping survive a read-only lock. A mixed patch is rejected as a unit.
const PERSONAL_PAGE = new Set([...QUIET_PAGE, 'sectionId', 'order', 'homeOrder', 'favorite', 'description', 'departmentMemory', 'deletedAt'])
const PERSONAL_RECORD = new Set(['favorite', 'openedAt', 'guesses', 'via', 'seed'])

export interface EntityActionsContext {
  pages: Ref<Record<Id, Page>>
  records: Ref<Record<Id, Rec>>
  sections: Ref<Record<Id, Section>>
  entries: Ref<Entry[]>
  settings: Ref<Settings>
  livePages: ComputedRef<Page[]>
  sectionList: ComputedRef<Section[]>
  favorites: ComputedRef<({ kind: 'page', page: Page, at: number } | { kind: 'record', rec: Rec, at: number })[]>
  recordsOf: (pageId: Id) => Rec[]
  subitemsOf: (recId: Id) => Rec[]
  descendants: (ids: Id[]) => Rec[]
  mentioned: (a: Id, b: Id) => boolean
  nameOf: (id: Id, label?: string) => string
  routePage: (id: Id) => Page | undefined
  shareIdPrefix: (pageId: Id) => string | undefined
  isReadonlyPage: (pageId: Id) => boolean
  hasSwitched: () => boolean
  hasStorage: () => boolean
  hasPageEdit: (id: Id) => boolean
  systemPagesOf: (rec: Rec) => Map<Id, Page['kind']>
  save: (kind: SyncKind, value: SyncEntity, mode?: Save) => void
  saveMany: (kind: SyncKind, values: SyncEntity[], mode?: Save | Publication, systemEdit?: SystemEditEntry | Map<Id, SystemEditEntry>) => void
  drop: (kind: SyncKind, ids: Id[]) => void
  setSettings: (patch: Partial<Settings>) => void
  persist: () => Promise<boolean | null>
  updateTemplate: (id: Id, patch: Partial<Omit<RecTemplate, 'id'>>) => void
}

export function createEntityActions(ctx: EntityActionsContext) {
  const {
    pages, records, sections, entries, settings, livePages, sectionList, favorites,
    recordsOf, subitemsOf, descendants, mentioned, nameOf, routePage, shareIdPrefix, isReadonlyPage,
    hasSwitched, hasStorage, hasPageEdit, systemPagesOf,
    save, saveMany, drop, setSettings, persist, updateTemplate
  } = ctx

  // ---------- pages ----------

  function makePage(init: Partial<Page>, live: Page[]) {
    const inSection = live.filter(p => p.sectionId === (init.sectionId ?? null))
    const positions = inSection.filter(p => p.kind === 'page' && p.homeOrder?.sectionId === null && Number.isFinite(p.homeOrder.position)).map(p => p.homeOrder!.position)
    const home = (init.sectionId ?? null) === null && init.homeOrder === undefined && positions.length
      ? { homeOrder: { sectionId: null, position: positions.reduce((min, n) => Math.min(min, n), Infinity) - 1 } }
      : {}
    return newPage({ order: inSection.reduce((m, p) => Math.max(m, p.order), -1) + 1, ...home, ...init })
  }

  function createPage(init: Partial<Page> = {}): Page {
    if (init.id && isReadonlyPage(init.id)) throw new Error('Страница доступна только для просмотра')
    const page = makePage(init, livePages.value)
    pages.value[page.id] = page
    save('pages', page, 'create')
    return pages.value[page.id]!
  }

  function updatePage(id: Id, patch: Partial<Page>) {
    const page = pages.value[id]
    if (!page || (isReadonlyPage(id) && !Object.keys(patch).every(k => PERSONAL_PAGE.has(k)))) return
    const was = page.title
    Object.assign(page, patch)
    const visit = Object.keys(patch).every(k => QUIET_PAGE.has(k))
    if (visit && hasPageEdit(id)) return
    save('pages', page, visit ? 'visit' : 'edit')
    if (page.title !== was) follow(id, was, page.title)
  }

  function removePage(id: Id) {
    const page = pages.value[id]
    if (!page || page.kind !== 'page') return
    updatePage(id, { deletedAt: Date.now(), favorite: null })
  }

  function restorePage(id: Id): boolean {
    const page = pages.value[id]
    if (!page || !page.deletedAt) return false
    const orphan = page.sectionId && !sections.value[page.sectionId]
    updatePage(id, orphan ? { deletedAt: null, sectionId: null } : { deletedAt: null })
    return true
  }

  /** Opening a page: «новых» count from now on; the previous moment is returned to highlight what is new */
  function visitPage(id: Id): number {
    const page = pages.value[id]
    if (!page) return 0
    const before = page.seenAt
    const now = Date.now()
    updatePage(id, { seenAt: now, openedAt: now })
    return before
  }

  function toggleFavorite(target: { kind: 'page', id: Id } | { kind: 'record', id: Id }) {
    const next = favorites.value.reduce((m, f) => Math.max(m, f.at), -1) + 1
    if (target.kind === 'page') {
      const page = pages.value[target.id]
      if (page) updatePage(page.id, { favorite: page.favorite === null ? next : null })
    } else {
      const rec = records.value[target.id]
      if (rec) updateRecord(rec.id, { favorite: rec.favorite === null ? next : null })
    }
  }

  // ---------- records ----------

  function addRecord(init: Partial<Rec> & Pick<Rec, 'pageId' | 'text'>, mode: Creation = 'create'): Rec {
    const previous = init.id && records.value[init.id]
    if (isReadonlyPage(init.pageId) || (previous && isReadonlyPage(previous.pageId))) {
      throw new Error('Страница доступна только для просмотра')
    }
    // Subitems go to the end, records of a page on top. Batches already know the order.
    const order = init.order ?? (init.parentId
      ? subitemsOf(init.parentId).reduce((m, r) => Math.max(m, r.order), -1) + 1
      : topOrder(recordsOf(init.pageId)))
    const prefix = !init.id ? shareIdPrefix(init.pageId) : undefined
    const rec = newRecord({ ...(prefix ? { id: `${prefix}${uid('r')}` } : {}), ...init, order })
    records.value[rec.id] = rec
    save('records', rec, mode)
    // The first record is worth keeping: the browser is asked once, with no screen of ours around it
    if (!settings.value.persistAsked && hasStorage()) {
      setSettings({ persistAsked: true })
      void persist()
    }
    return records.value[rec.id]!
  }

  /** Templates and selected lines from a note append rows in the order shown. */
  function addGeneratedRows(pageId: Id, parentId: Id | null, items: Pick<Rec, 'text' | 'due'>[], via: Rec['via'] = 'manual') {
    if (!items.length || isReadonlyPage(pageId)) return []
    const host = pages.value[pageId]
    if (parentId && host?.kind === 'page' && !host.hasSubitems) {
      host.hasSubitems = true
      save('pages', host, 'enableSubitems')
    }
    const siblings = parentId ? subitemsOf(parentId) : recordsOf(pageId)
    let order = siblings.reduce((m, r) => Math.max(m, r.order), -1) + 1
    return items.map(({ text, due }) => addRecord({ pageId, parentId, text, due, via, order: order++ }, 'inline').id)
  }

  function canPatch(rec: Rec, patch: Partial<Rec>) {
    if (isReadonlyPage(rec.pageId)) return Object.keys(patch).every(k => PERSONAL_RECORD.has(k))
    return patch.pageId === undefined || !isReadonlyPage(patch.pageId)
  }

  function updateRecord(id: Id, patch: Partial<Rec>) {
    const rec = records.value[id]
    if (!rec || !canPatch(rec, patch)) return
    const was = rec.text
    const oldPage = rec.pageId
    Object.assign(rec, patch)
    const system = systemPagesOf(rec)
    const systemEdit = oldPage === rec.pageId && system.size
      ? { pages: system, fields: Object.keys(patch) as (keyof Rec)[] }
      : undefined
    const personal = Object.keys(patch).every(key => PERSONAL_RECORD.has(key))
    saveMany('records', [rec], personal ? 'personal' : 'edit', systemEdit)
    if (patch.pageId !== undefined && patch.pageId !== oldPage) {
      const children = descendants([id]).slice(1).filter(r => r.pageId !== rec.pageId)
      for (const child of children) child.pageId = rec.pageId
      saveMany('records', children)
    }
    if (rec.text !== was) follow(id, was, rec.text)
  }

  /** Applies patches to multiple records in a single IDB write, cascading pageId moves without double-writing descendants. */
  function updateRecords(patches: Map<Id, Partial<Rec>>) {
    if (!patches.size) return
    const updated: Rec[] = []
    const systemEdits = new Map<Id, SystemEditEntry>()
    const extraChildren: Rec[] = []
    const renamed: [Id, string, string][] = []
    const touchedIds = new Set<Id>()

    for (const [id, patch] of patches) {
      const rec = records.value[id]
      if (!rec || !canPatch(rec, patch)) continue
      const was = rec.text
      const oldPage = rec.pageId
      Object.assign(rec, patch)
      updated.push(rec)
      touchedIds.add(id)
      const system = systemPagesOf(rec)
      if (oldPage === rec.pageId && system.size) {
        systemEdits.set(id, { pages: system, fields: Object.keys(patch) as (keyof Rec)[] })
      }
      if (rec.text !== was) renamed.push([id, was, rec.text])
    }
    if (!updated.length) return

    for (const [id, patch] of patches) {
      if (patch.pageId === undefined || !touchedIds.has(id)) continue
      const rec = records.value[id]
      if (!rec) continue
      for (const child of descendants([id]).slice(1)) {
        if (touchedIds.has(child.id) || child.pageId === rec.pageId) continue
        child.pageId = rec.pageId
        touchedIds.add(child.id)
        extraChildren.push(child)
      }
    }

    const all = extraChildren.length ? [...updated, ...extraChildren] : updated
    saveMany('records', all, 'edit', systemEdits.size ? systemEdits : undefined)
    for (const [id, was, next] of renamed) follow(id, was, next)
  }

  /** Only explicit manual choices call this; undo is guarded against later page edits. */
  function teachDepartment(id: Id, propId: Id, before: Rec['values'][string] | undefined, after: Rec['values'][string] | undefined) {
    const rec = records.value[id]
    const page = rec && pages.value[rec.pageId]
    const prop = page && departmentProp(page)
    const stem = rec && departmentStem(rec.text)
    if (!rec || rec.deletedAt || !page || page.deletedAt || !prop || prop.id !== propId || !stem
      || before === after || typeof after !== 'string' || !prop.options?.some(o => o.id === after)) return
    const old = page.departmentMemory?.[propId]?.[stem]
    const next = { ...page.departmentMemory, [propId]: { ...page.departmentMemory?.[propId], [stem]: after } }
    updatePage(page.id, { departmentMemory: next })
    const stamp = page.updatedAt
    return () => {
      const current = pages.value[page.id]
      if (!current || current.deletedAt || current.updatedAt !== stamp || current.departmentMemory?.[propId]?.[stem] !== after) return
      const words = { ...current.departmentMemory[propId] }
      if (old === undefined) delete words[stem]
      else words[stem] = old
      const memory = { ...current.departmentMemory }
      if (Object.keys(words).length) memory[propId] = words
      else delete memory[propId]
      updatePage(current.id, { departmentMemory: Object.keys(memory).length ? memory : undefined })
    }
  }

  // ---------- rename following, bodies & links ----------

  /**
   * A rename follows in the titles that name the thing after «@» (v24, item 13): every record that links to it and the
   * line of every receipt that linked it. A typed «@word» with no link is left alone, and so is a name cleared to nothing
   */
  function follow(id: Id, was: string, now: string) {
    if (!was.trim() || !now.trim()) return
    const recPatches = new Map<Id, Partial<Rec>>()
    for (const r of Object.values(records.value)) {
      if (!r.links?.includes(id) || isReadonlyPage(r.pageId)) continue
      const text = retitle(r.text, was, now)
      if (text !== r.text) recPatches.set(r.id, { text })
    }
    if (recPatches.size) updateRecords(recPatches)
    const changedEntries: Entry[] = []
    for (const e of entries.value) {
      if (!e.links?.includes(id)) continue
      const text = retitle(e.text, was, now)
      if (text !== e.text) {
        e.text = text
        changedEntries.push(e)
      }
    }
    if (changedEntries.length) saveMany('entries', changedEntries, 'edit')
  }

  /**
   * A body's new content (v23). Empty, it is stored as none (a page note then stops being drawn); the mentions in it are
   * read out for «Связано», and the plain note from before v23 is left behind
   */
  function setBody(owner: BodyOwner, doc: BodyDoc | null) {
    let body = isEmptyDoc(doc) ? null : doc
    // A template's mentions link nothing until a record is made by it
    if (owner.kind === 'template') return updateTemplate(owner.id, { body })
    if (owner.kind === 'record') {
      const rec = records.value[owner.id]
      if (!rec || isReadonlyPage(rec.pageId)) return
    } else if (isReadonlyPage(owner.id)) {
      return
    }
    // A buffered editor change or undo may still name the previous Inbox or Today.
    let ids = mentionIds(body)
    const target = (id: Id) => routePage(id)?.id ?? id
    if (body && hasSwitched() && ids.some(id => target(id) !== id)) {
      body = remapMentions(body, target)
      ids = mentionIds(body)
    }
    const mentions = ids.filter(id => id !== owner.id)
    if (owner.kind === 'record') updateRecord(owner.id, { body, mentions, note: '' })
    else updatePage(owner.id, { body, mentions })
  }

  /** The mentions of `targetId` in the body of `holderId` become plain words */
  function unmentionIn(holderId: Id, targetId: Id) {
    const rec = records.value[holderId]
    if (rec ? isReadonlyPage(rec.pageId) : isReadonlyPage(holderId)) return
    const holder = rec ?? pages.value[holderId]
    const body = bodyOf(holder)
    if (!holder?.mentions?.includes(targetId) || !body) return
    setBody({ kind: rec ? 'record' : 'page', id: holderId }, unmention(body, targetId, nameOf))
  }

  /**
   * Links a record to a record or a page, or undoes the link from whichever side holds it. A link a mention made is
   * undone by turning the mention back into words (v23, Q3), and a hand link to the same thing goes with it
   */
  function toggleLink(recId: Id, targetId: Id) {
    const rec = records.value[recId]
    if (!rec || recId === targetId) return
    const other = records.value[targetId]
    const canEditRec = !isReadonlyPage(rec.pageId)
    const canEditOther = !other || !isReadonlyPage(other.pageId)
    if (mentioned(recId, targetId)) {
      unmentionIn(recId, targetId)
      unmentionIn(targetId, recId)
      if (canEditRec && rec.links?.includes(targetId)) updateRecord(recId, { links: rec.links.filter(id => id !== targetId) })
      if (other && canEditOther && other.links?.includes(recId)) updateRecord(targetId, { links: other.links.filter(id => id !== recId) })
      return
    }
    if (canEditRec && rec.links?.includes(targetId)) updateRecord(recId, { links: rec.links.filter(id => id !== targetId) })
    else if (other && canEditOther && other.links?.includes(recId)) updateRecord(targetId, { links: other.links.filter(id => id !== recId) })
    else if (canEditRec) updateRecord(recId, { links: [...(rec.links ?? []), targetId] })
  }

  // ---------- sections ----------

  /** A new section goes last, after `after`, or first when `after` is null */
  function createSection(name: string, after?: Id | null): Section {
    const list = sectionList.value
    const at = after === null ? 0 : after ? list.findIndex(x => x.id === after) + 1 : list.length
    const made = newSection(name, at)
    sections.value[made.id] = made
    const s = sections.value[made.id]!
    renumber([...list.slice(0, at), s, ...list.slice(at)])
    save('sections', s)
    return s
  }

  /** «Изменить порядок»: one step up or down */
  function moveSection(id: Id, by: -1 | 1) {
    const list = [...sectionList.value]
    const i = list.findIndex(x => x.id === id)
    const j = i + by
    if (i < 0 || j < 0 || j >= list.length) return
    ;[list[i], list[j]] = [list[j]!, list[i]!]
    renumber(list)
  }

  function renumber(list: Section[]) {
    list.forEach((x, i) => {
      if (x.order === i) return
      x.order = i
      save('sections', x)
    })
  }

  function updateSection(id: Id, patch: Partial<Section>) {
    const s = sections.value[id]
    if (!s) return
    Object.assign(s, patch)
    save('sections', s)
  }

  /**
   * Deleting a section keeps its pages: they move to «Мои страницы» (pages without a section). Returns the pages
   * moved and «Отменить», which brings the section back in its place with those pages, in their order (v22, G12)
   */
  function removeSection(id: Id): { pages: Id[], undo: () => void } {
    const section = sections.value[id]
    const moved = livePages.value.filter(p => p.sectionId === id).map(p => p.id)
    if (!section) return { pages: [], undo: () => {} }
    const kept = { ...section }
    const at = sectionList.value.findIndex(x => x.id === id)
    for (const pageId of moved) updatePage(pageId, { sectionId: null })
    delete sections.value[id]
    drop('sections', [id])
    return {
      pages: moved,
      undo: () => {
        if (sections.value[id]) return
        sections.value[id] = kept
        const back = sections.value[id]!
        const list = sectionList.value.filter(x => x.id !== id)
        renumber([...list.slice(0, at), back, ...list.slice(at)])
        save('sections', back)
        // A page moved elsewhere meanwhile stays where it was put
        for (const pageId of moved) if (pages.value[pageId] && !pages.value[pageId].sectionId) updatePage(pageId, { sectionId: id })
      }
    }
  }

  // ---------- journal ----------

  function addEntry(entry: Entry): Entry {
    entries.value.push(entry)
    save('entries', entry)
    return entries.value[entries.value.length - 1]!
  }

  function updateEntry(id: Id, patch: Partial<Entry>) {
    const e = entries.value.find(x => x.id === id)
    if (!e) return
    Object.assign(e, patch)
    save('entries', e)
  }

  return {
    makePage,
    createPage,
    updatePage,
    removePage,
    restorePage,
    visitPage,
    toggleFavorite,
    addRecord,
    addGeneratedRows,
    updateRecord,
    updateRecords,
    teachDepartment,
    follow,
    setBody,
    toggleLink,
    createSection,
    moveSection,
    updateSection,
    removeSection,
    addEntry,
    updateEntry
  }
}
