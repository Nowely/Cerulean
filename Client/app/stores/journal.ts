// Filing, background AI refinement, inbox move planning, and undo for FlowField and record moves.
// Keeps `data.entries` populated for `data.recent` recency and S3 `bucket.ts:FORMAT = 1` backwards compatibility.
import { defineStore } from 'pinia'
import type { Id, Page, Rec, TemplateKey } from '~/domain/types'
import { useDataStore } from './data'
import { askModel, isConnected, ModelError } from '~/domain/model'
import { rank, templateFor } from '~/domain/rules'
import { readModel, type LineContext, type LineDraft } from '~/domain/auto'
import { newEntry, newPage } from '~/domain/factory'
import { applyTemplate, TEMPLATES } from '~/domain/templates'
import { capitalize } from '~/domain/text'
import { useNotify } from '~/composables/useNotify'
import { noteDoc } from '~/domain/body'
import { onlyCollects } from '~/domain/collect'
import { menLinks } from '~/domain/mention'
import { applyDepartment, departmentProp } from '~/domain/departmentMemory'

/** What one send of the field filed: its entry id, the records in order, the pages they went to */
export interface Filed {
  entryId: Id
  ids: Id[]
  pages: Id[]
}

/** A page, a new page (a starter's name makes it from that starter), a starter itself, or «Оставить там» */
export type Choice = { pageId: Id } | { newPage: string } | { newList: string } | { template: TemplateKey } | { keep: true }

function isOnline() {
  return typeof navigator === 'undefined' || navigator.onLine !== false
}

export const useJournalStore = defineStore('journal', () => {
  const data = useDataStore()
  const notify = useNotify()

  const hasModel = () => isConnected(data.settings) && data.settings.keyState !== 'bad'
  /** Pages Авто files to: never one whose every view collects (v24), nothing is filed there by words */
  const targets = () => data.livePages.filter(p => !onlyCollects(p))
  const endOf = (pageId: Id) => data.recordsOf(pageId).reduce((last, r) => Math.max(last, r.order), -1) + 1
  const autoDepartment = () => hasModel() && data.settings.aiDepartment !== false

  function departmentValues(page: Page, text: string, values: Rec['values']) {
    if (autoDepartment()) return applyDepartment(page, text, values)
    const prop = departmentProp(page)
    if (!prop || !(prop.id in values)) return values
    const next = { ...values }
    delete next[prop.id]
    return next
  }

  /** A page created during a move or send goes away again while nothing else was put there */
  function dropIfEmpty(pageId: Id | undefined) {
    if (pageId && !Object.values(data.records).some(r => r.pageId === pageId)) data.purgePages([pageId])
  }

  function validPage(id: string | null): Page | undefined {
    const p = id ? data.pages[id] : undefined
    return p && !p.deletedAt && p.kind === 'page' && !onlyCollects(p) ? p : undefined
  }

  function planTarget(choice: Exclude<Choice, { keep: true }>): { page: Page, create: boolean } | undefined {
    if ('pageId' in choice) {
      const page = data.pages[choice.pageId]
      return page ? { page, create: false } : undefined
    }
    if ('newList' in choice) {
      const title = capitalize(choice.newList)
      const same = data.livePages.find(p => (p.kind === 'page' || p.kind === 'inbox') && p.title.trim().toLowerCase() === title.toLowerCase())
      return same ? { page: same, create: false } : { page: newPage({ title, glyph: 'list' }), create: true }
    }
    const title = 'newPage' in choice && choice.newPage.trim() ? choice.newPage : ''
    const template = 'template' in choice ? choice.template : TEMPLATES.find(t => t.name.toLowerCase() === title.trim().toLowerCase() && !data.livePages.some(p => p.template === t.key))?.key
    const page = newPage({ title: template ? '' : title })
    if (template) Object.assign(page, applyTemplate(page, template))
    return { page, create: true }
  }

  function commitTarget(plan: { page: Page, create: boolean }): Page {
    if (!plan.create) return plan.page
    const { order: _order, ...init } = plan.page
    return data.createPage(init)
  }

  /** Include all records a legacy clarification entry would resolve, not just the selected row. */
  function clarificationIds(ids: Id[], onlyTagged = false) {
    const all = new Set(ids)
    for (const id of ids) {
      if (onlyTagged && !data.records[id]?.tags.includes('clarify')) continue
      const entry = [...data.entries].reverse().find(e => (e.kind === 'ask' || e.kind === 'offline') && e.recordIds?.includes(id))
      for (const recId of entry?.recordIds ?? []) if (data.records[recId]) all.add(recId)
    }
    return [...all]
  }

  function planMove(ids: Id[], choice: Exclude<Choice, { keep: true }>, clarify = false) {
    const target = planTarget(choice)
    if (!target) return { ok: false as const, reason: 'missing-target' as const }
    const checked = data.checkMoveRecords(clarify ? clarificationIds(ids, true) : ids, target.page)
    return checked.ok ? { ok: true as const, target } : checked
  }

  function moveRefused(reason: 'stock-conflict' | 'missing-target') {
    notify(reason === 'stock-conflict'
      ? 'Не удалось переместить: настройки запасов на страницах несовместимы.'
      : 'Не удалось переместить: страница не найдена.', undefined, undefined, { keepCard: true })
  }

  /**
   * «@» (v24, item 13): each record links to the names its own text holds with their marker («позвонить @Стоматолог, купить
   * хлеб» links only the first). The link is the record's own, so «Связано» lists it on both sides and «Отменить», which
   * takes the record, takes the link with it
   */
  function linkWords(recIds: Id[], links: Id[] | undefined) {
    if (!links?.length) return
    const named = links.map(id => ({ id, name: data.nameOf(id) }))
    for (const id of recIds) {
      const rec = data.records[id]
      const add = rec ? menLinks(rec.text, named).map(l => l.id).filter(x => x !== id && !rec.links?.includes(x)) : []
      if (rec && add.length) data.updateRecord(id, { links: [...(rec.links ?? []), ...add] })
    }
  }

  // ---------- the field of Главная and pages (main flow, items 9, 10, 24) ----------

  /**
   * Files what the field shows: each record on its page (in the order written, the note as its text), plus one entry
   * keeping recent page order and undo tracking. `here`: written on the open page itself, so it is not marked new.
   */
  function write(text: string, drafts: LineDraft[], opts: { here: (d: LineDraft) => boolean, links?: Id[] }): Filed {
    const at = Date.now()
    const ids = drafts.map(d => data.addRecord({
      pageId: d.pageId,
      text: d.text,
      due: d.due,
      values: departmentValues(data.pages[d.pageId]!, d.text, d.values),
      body: noteDoc(d.note),
      via: opts.here(d) ? 'manual' : 'chat',
      addedAt: at,
      order: endOf(d.pageId)
    }).id)
    linkWords(ids, opts.links)
    const pages = [...new Set(drafts.map(d => d.pageId))]
    const entry = data.addEntry(newEntry({ at, text, kind: 'routed', pageId: pages[0], recordIds: ids, ...(pages.length > 1 ? { split: true } : {}), ...(opts.links?.length ? { links: opts.links } : {}) }))
    return { entryId: entry.id, ids, pages }
  }

  /** A send filed by the rules while the model was still reading: what the model reads replaces it, keeping the ids */
  function refile(filed: Filed, drafts: LineDraft[], opts: { here: (d: LineDraft) => boolean }): Filed | null {
    const old = filed.ids.map(id => data.records[id])
    if (!drafts.length || old.some(r => !r || r.deletedAt)) return null
    const same = drafts.length === old.length && drafts.every((d, i) => {
      const r = old[i]!
      return r.pageId === d.pageId && r.text === d.text && docOf(r) === d.note && JSON.stringify(r.due) === JSON.stringify(d.due) && JSON.stringify(r.values) === JSON.stringify(departmentValues(data.pages[d.pageId]!, d.text, d.values))
    })
    if (same) return null
    const at = old[0]!.addedAt
    const ids = drafts.map((d, i) => {
      const fields = { pageId: d.pageId, text: d.text, due: d.due, values: departmentValues(data.pages[d.pageId]!, d.text, d.values), body: noteDoc(d.note), via: opts.here(d) ? 'manual' as const : 'chat' as const, addedAt: at }
      const r = old[i]
      if (r) {
        data.updateRecord(r.id, { ...fields, note: '', parentId: null, ...(r.pageId !== d.pageId ? { order: endOf(d.pageId) } : {}) })
        return r.id
      }
      return data.addRecord({ ...fields, order: endOf(d.pageId) }).id
    })
    data.purgeRecords(filed.ids.slice(drafts.length))
    const pages = [...new Set(drafts.map(d => d.pageId))]
    data.updateEntry(filed.entryId, { pageId: pages[0], recordIds: ids, split: pages.length > 1 || undefined })
    return { entryId: filed.entryId, ids, pages }
  }

  const docOf = (r: Rec) => (r.body?.content ?? []).map(p => (p.content ?? []).map(n => n.text ?? '').join('')).join('\n')

  /**
   * The send did not wait for the model (item 24): it reads the same words now and, when it reads them otherwise, the
   * records are filed again. `then` hears where they went, so the screen can light those pages and the notice follow
   */
  async function lateRead(filed: Filed, title: string, note: string, ctx: LineContext, opts: { here: (d: LineDraft) => boolean, keepTitle: (d: LineDraft) => LineDraft }, then: (f: Filed) => void) {
    if (!hasModel() || !isOnline()) return
    const before = JSON.stringify(filed.ids.map(id => data.records[id]))
    const entry = JSON.stringify(data.entries.find(e => e.id === filed.entryId))
    const kept = note.trim() ? opts.keepTitle({ pageId: filed.pages[0]!, text: title, due: null, values: {}, note: '', by: 'auto' }) : null
    try {
      const result = await askModel(data.settings, title, targets(), ctx.now, undefined, ctx.place?.pageId ?? null)
      if (!hasModel() || before !== JSON.stringify(filed.ids.map(id => data.records[id])) || entry !== JSON.stringify(data.entries.find(e => e.id === filed.entryId))) return
      if (data.settings.aiSplit === false && filed.ids.length > 1) return
      if (data.settings.aiRoute === false && filed.pages.length > 1) return
      const place = data.settings.aiRoute === false && !ctx.place ? { pageId: filed.pages[0]!, by: 'user' as const } : ctx.place
      const current = { ...ctx, pages: targets(), place, route: data.settings.aiRoute !== false && !ctx.place, split: data.settings.aiSplit !== false, department: data.settings.aiDepartment !== false }
      const read = readModel(result, title, note, current)
      const next = read.length === 1 && kept ? [{ ...read[0]!, text: kept.text, note: kept.note }] : read
      const again = refile(filed, next, opts)
      if (again) then(again)
    } catch (e) {
      const reason = e instanceof ModelError ? e.reason : 'other'
      if (reason === 'key' || reason === 'model') data.setSettings({ keyState: 'bad' })
    }
  }

  /** Moves a record from Входящие (or another page) to a chosen destination, resolving any legacy ask/offline entry. */
  function chooseForRecord(recId: Id, choice: Choice): Page | undefined {
    const entry = [...data.entries].reverse().find(e => (e.kind === 'ask' || e.kind === 'offline') && e.recordIds?.includes(recId))
    const ids = entry ? (entry.recordIds?.filter(id => data.records[id]) ?? []) : (data.records[recId] ? [recId] : [])
    if (!ids.length) return
    if ('keep' in choice) {
      for (const id of ids) data.updateRecord(id, { tags: [], guesses: undefined })
      if (entry) data.updateEntry(entry.id, { kind: 'routed', pageId: data.inbox.id })
      return data.inbox
    }
    const plan = planMove(ids, choice)
    if (!plan.ok) {
      moveRefused(plan.reason)
      return
    }
    const page = commitTarget(plan.target)
    const moved = data.moveRecords(ids, page.id)
    if (!moved.ok) {
      moveRefused(moved.reason)
      return
    }
    if (entry) {
      const made = entry.made ? entry.pageId : undefined
      data.updateEntry(entry.id, { kind: 'routed', pageId: page.id, moved: entry.kind !== 'ask', made: false, note: undefined })
      if (made !== page.id) dropIfEmpty(made)
    }
    return page
  }

  /**
   * Runs a change to records (a move, a choice) so it can be taken back: the records, their subitems and the
   * entries about them return to how they were, and a page the change made goes again while it is empty.
   */
  function undoable<T>(recIds: Id[], run: () => T): { result: T, undo: () => void } {
    const children = new Map<Id, Id[]>()
    for (const r of Object.values(data.records)) {
      if (!r.parentId) continue
      const siblings = children.get(r.parentId) ?? []
      siblings.push(r.id)
      children.set(r.parentId, siblings)
    }
    const ids = new Set<Id>()
    const visit = (roots: Id[], seen: Set<Id>) => {
      const queue = [...roots]
      for (let i = 0; i < queue.length; i++) {
        const id = queue[i]!
        if (seen.has(id) || !data.records[id]) continue
        seen.add(id)
        queue.push(...(children.get(id) ?? []))
      }
    }
    visit(recIds, ids)
    // Restore ancestors first: changing a page also carries its descendants.
    const ordered = new Set<Id>()
    visit([...ids].filter(id => !data.records[id]?.parentId || !ids.has(data.records[id]!.parentId!)), ordered)
    visit([...ids], ordered) // malformed cycles still terminate
    const recs = [...ordered].map(id => data.records[id]).filter((r): r is Rec => !!r)
      .map(r => ({ id: r.id, pageId: r.pageId, parentId: r.parentId, tags: [...r.tags], guesses: r.guesses && [...r.guesses], values: { ...r.values }, stockUnits: r.stockUnits && { ...r.stockUnits }, stockBuy: r.stockBuy && { ...r.stockBuy }, order: r.order }))
    const lines = data.entries.filter(e => e.recordIds?.some(id => ids.has(id)))
      .map(e => ({ id: e.id, kind: e.kind, pageId: e.pageId, moved: e.moved, made: e.made, note: e.note, learn: e.learn, learned: e.learned }))
    const before = new Set(Object.keys(data.pages))
    const result = run()
    const created = Object.keys(data.pages).filter(id => !before.has(id))
    return {
      result,
      undo: () => {
        for (const { id, ...patch } of recs) {
          const pageLive = data.pages[patch.pageId] && !data.pages[patch.pageId]!.deletedAt
          const safePageId = pageLive ? patch.pageId : data.inbox.id
          const parent = patch.parentId ? data.records[patch.parentId] : undefined
          const safeParentId = parent && !parent.deletedAt && parent.pageId === safePageId ? patch.parentId : null
          data.updateRecord(id, { ...patch, pageId: safePageId, parentId: safeParentId })
        }
        for (const { id, ...patch } of lines) data.updateEntry(id, patch)
        for (const id of created) dropIfEmpty(id)
      }
    }
  }

  /**
   * Recomputed from the pages as they are now. A line no page matches but a starter fits gets no guesses,
   * so the starter («Задачи») and «Новая страница» lead; earlier guesses and recent pages fill in otherwise.
   */
  function guessesFor(rec: Rec, recent = true): Id[] {
    const ok = (id: Id) => id !== rec.pageId && !!validPage(id)
    const ranked = rank(rec.text, data.livePages, data.learned).map(r => r.pageId)
    if (!ranked.length && templateFor(rec.text, data.livePages)) return []
    const out = [...ranked, ...(rec.guesses ?? [])].filter((id, i, a) => a.indexOf(id) === i && ok(id))
    return (out.length || !recent ? out : data.recent.filter(ok)).slice(0, 3)
  }

  /** «Отменить» after a send: the records are purged and the entry is marked undone */
  function undo(entryId: Id) {
    const entry = data.entries.find(e => e.id === entryId)
    if (!entry) return
    const made = entry.made ? entry.pageId : undefined
    data.purgeRecords(entry.recordIds ?? [])
    data.updateEntry(entry.id, { kind: 'undone', recordIds: [], made: false })
    dropIfEmpty(made)
  }

  return { hasModel, targets, write, refile, lateRead, linkWords, chooseForRecord, planMove, commitTarget, moveRefused, clarificationIds, undoable, guessesFor, undo }
})
