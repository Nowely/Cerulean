// Filing, background AI refinement, inbox move planning, and undo for FlowField and record moves.
// Keeps `data.entries` populated for `data.recent` recency and S3 `bucket.ts:FORMAT = 1` backwards compatibility.
import { defineStore } from 'pinia'
import { computed } from 'vue'
import type { Id, Page, Rec, TemplateKey } from '~/domain/types'
import { useDataStore } from './data'
import { useShareStore } from './share'
import { askModel, isConnected, ModelError } from '~/domain/model'
import { rank } from '~/domain/rules'
import { readModel, type LineContext, type LineDraft } from '~/domain/auto'
import { newEntry, newPage } from '~/domain/factory'
import { applyTemplate, TEMPLATES } from '~/domain/templates'
import { capitalize } from '~/domain/text'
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

export interface BoardOption {
  pageId: Id
  propId: Id
  optionId: Id
}

/** A page, a new page (a starter's name makes it from that starter), or a starter itself */
export type Choice = { pageId: Id } | { newPage: string } | { newList: string } | { template: TemplateKey }

function isOnline() {
  return typeof navigator === 'undefined' || navigator.onLine !== false
}

export const useJournalStore = defineStore('journal', () => {
  const data = useDataStore()
  const share = useShareStore()

  const hasModel = () => isConnected(data.settings) && data.settings.keyState !== 'bad'
  const choices = computed(() => data.livePages.filter(p => !onlyCollects(p) && !share.isReadonly(p.id)))
  /** Automatic filing never introduces another reader. A shared page can only be chosen explicitly. */
  const targets = (explicit?: Id | null) => choices.value.filter(p => p.id === explicit || !share.isShared(p.id))
  const todayTarget = computed(() => targets().find(p => p.kind === 'page' && p.template === 'todo') ?? data.inbox)
  const rememberedPlace = (id: Id | null) => id && !share.isShared(id) ? id : null
  const endOf = (pageId: Id) => data.recordsOf(pageId).reduce((last, r) => Math.max(last, r.order), -1) + 1
  const autoDepartment = () => hasModel() && isOnline() && data.settings.aiDepartment !== false

  function departmentValues(page: Page, text: string, values: Rec['values']) {
    if (autoDepartment()) return applyDepartment(page, text, values)
    const prop = departmentProp(page)
    if (!prop || !(prop.id in values)) return values
    const next = { ...values }
    delete next[prop.id]
    return next
  }

  /** A page created during a send goes away again while nothing else was put there */
  function dropIfEmpty(pageId: Id | undefined) {
    if (pageId && !Object.values(data.records).some(r => r.pageId === pageId)) data.purgePages([pageId])
  }

  function validPage(id: string | null): Page | undefined {
    const p = id ? data.pages[id] : undefined
    return p && !p.deletedAt && p.kind === 'page' && !onlyCollects(p) && !share.isReadonly(p.id) ? p : undefined
  }

  function planTarget(choice: Choice) {
    if ('pageId' in choice) {
      if (share.isReadonly(choice.pageId)) return undefined
      const page = data.pages[choice.pageId]
      return page ? { page, create: false } : undefined
    }
    if ('newList' in choice) {
      const title = capitalize(choice.newList)
      return { page: newPage({ title, glyph: 'list' }), create: true, byTitle: true }
    }
    const title = 'newPage' in choice && choice.newPage.trim() ? choice.newPage : ''
    const template = 'template' in choice ? choice.template : TEMPLATES.find(t => t.name.toLowerCase() === title.trim().toLowerCase() && !data.livePages.some(p => p.template === t.key))?.key
    const page = newPage({ title: template ? '' : title })
    if (template) Object.assign(page, applyTemplate(page, template))
    return { page, create: true }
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

  function canFile(draft: LineDraft) {
    return !share.isReadonly(draft.pageId) && (draft.by !== 'auto' || !share.isShared(draft.pageId))
  }

  /**
   * Files what the field shows: each record on its page (in the order written, the note as its text), plus one entry
   * keeping recent page order and undo tracking. `here`: written on the open page itself, so it is not marked new.
   */
  function write(text: string, drafts: LineDraft[], opts: { here: (d: LineDraft) => boolean, links?: Id[], column?: BoardOption }): Filed {
    if (!drafts.every(canFile)) throw new Error('Проверьте, куда записать')
    const at = Date.now()
    // The active column is an explicit view choice and takes precedence over automatic department guesses.
    const initialValues = (d: LineDraft) => {
      const values = departmentValues(data.pages[d.pageId]!, d.text, d.values)
      const column = opts.column
      if (column?.pageId !== d.pageId || column.propId in d.values) return values
      return { ...values, [column.propId]: column.optionId }
    }
    const ids = drafts.map(d => data.addRecord({
      pageId: d.pageId,
      text: d.text,
      due: d.due,
      values: initialValues(d),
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
    if (!drafts.length || old.some(r => !r || r.deletedAt || share.isReadonly(r.pageId))) return null
    if (!drafts.every(canFile)) return null
    const same = drafts.length === old.length && drafts.every((d, i) => {
      const r = old[i]!
      return r.pageId === d.pageId && r.text === d.text && docOf(r) === d.note && JSON.stringify(r.due) === JSON.stringify(d.due) && JSON.stringify(r.values) === JSON.stringify(departmentValues(data.pages[d.pageId]!, d.text, d.values))
    })
    if (same) return null
    const entryLinks = data.entries.find(e => e.id === filed.entryId)?.links
    const at = old[0]!.addedAt
    const ids = drafts.map((d, i) => {
      const fields = { pageId: d.pageId, text: d.text, due: d.due, values: departmentValues(data.pages[d.pageId]!, d.text, d.values), body: noteDoc(d.note), via: opts.here(d) ? 'manual' as const : 'chat' as const, addedAt: at }
      const r = old[i]
      if (r) {
        const cleanedLinks = entryLinks?.length && r.links?.length ? r.links.filter(id => !entryLinks.includes(id)) : undefined
        data.updateRecord(r.id, {
          ...fields,
          note: '',
          parentId: null,
          ...(cleanedLinks !== undefined ? { links: cleanedLinks.length ? cleanedLinks : undefined } : {}),
          ...(r.pageId !== d.pageId ? { order: endOf(d.pageId) } : {})
        })
        return r.id
      }
      return data.addRecord({ ...fields, order: endOf(d.pageId) }).id
    })
    linkWords(ids, entryLinks)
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
      const result = await askModel(data.settings, title, targets(ctx.place?.pageId), ctx.now, undefined, ctx.place?.pageId ?? null)
      if (!hasModel() || before !== JSON.stringify(filed.ids.map(id => data.records[id])) || entry !== JSON.stringify(data.entries.find(e => e.id === filed.entryId))) return
      if (data.settings.aiSplit === false && filed.ids.length > 1) return
      if (data.settings.aiRoute === false && filed.pages.length > 1) return
      const place = data.settings.aiRoute === false && !ctx.place ? { pageId: filed.pages[0]!, by: 'user' as const } : ctx.place
      const current = { ...ctx, pages: targets(), choices: choices.value, place, route: data.settings.aiRoute !== false && !ctx.place, split: data.settings.aiSplit !== false, department: data.settings.aiDepartment !== false }
      const read = readModel(result, title, note, current)
      const next = read.length === 1 && kept ? [{ ...read[0]!, text: kept.text, note: kept.note }] : read
      const again = refile(filed, next, opts)
      if (again) then(again)
    } catch (e) {
      const reason = e instanceof ModelError ? e.reason : 'other'
      if (reason === 'key' || reason === 'model') data.setSettings({ keyState: 'bad' })
    }
  }

  /** Prefer learned destinations, then saved suggestions and optionally recent pages. */
  function guessesFor(rec: Rec, recent = true): Id[] {
    const ok = (id: Id) => id !== rec.pageId && !!validPage(id)
    const ranked = rank(rec.text, data.livePages, data.learned).map(r => r.pageId)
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

  return { hasModel, targets, choices, todayTarget, rememberedPlace, canFile, write, refile, lateRead, planTarget, guessesFor, undo }
})
