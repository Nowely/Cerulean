// Filing, background AI refinement, inbox move planning, and undo for FlowField and record moves.
// Keeps `data.entries` populated for `data.recent` recency and S3 `bucket.ts:FORMAT = 1` backwards compatibility.
import { defineStore } from 'pinia'
import { computed } from 'vue'
import type { Entry, Id, Page, Rec, TemplateKey } from '~/domain/types'
import { useDataStore, type Sent } from './data'
import { useShareStore } from './share'
import { askModel, isConnected, ModelError } from '~/domain/model'
import { rank } from '~/domain/rules'
import { readModel, type LineContext, type LineDraft } from '~/domain/auto'
import { newEntry, newPage, newRecord } from '~/domain/factory'
import { applyTemplate, TEMPLATES } from '~/domain/templates'
import { capitalize } from '~/domain/text'
import { noteDoc } from '~/domain/body'
import { onlyCollects } from '~/domain/collect'
import { menLinks } from '~/domain/mention'
import { applyDepartment, departmentProp } from '~/domain/departmentMemory'

/** What one send of the field filed: its entry id, the records in order, the pages they went to */
export interface Filed {
  entryId: Id
  sent: Sent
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

  function receipt(entry: Entry, rows: Rec[], children: Id[] = []): Filed {
    return {
      entryId: entry.id,
      ids: rows.map(r => r.id),
      pages: [...new Set(rows.map(r => r.pageId))],
      sent: data.captureFiling(entry, [...rows, ...children.map(id => data.records[id]!)])
    }
  }

  function linksIn(text: string, links: Id[] | undefined) {
    if (!links?.length) return
    const ids = menLinks(text, links.map(id => ({ id, name: data.nameOf(id) }))).map(link => link.id)
    return ids.length ? ids : undefined
  }

  // ---------- the field of Главная and pages (main flow, items 9, 10, 24) ----------

  function canFile(draft: LineDraft) {
    return !share.isReadonly(draft.pageId) && (draft.by !== 'auto' || !share.isShared(draft.pageId))
  }

  /**
   * Files what the field shows: each record on its page (in the order written, the note as its text), plus one entry
   * keeping recent page order and undo tracking. `here`: written on the open page itself, so it is not marked new.
   */
  function write(text: string, drafts: LineDraft[], opts: { here: (d: LineDraft) => boolean, links?: Id[], column?: BoardOption, templateId?: Id }): Filed {
    if (!drafts.every(canFile)) throw new Error('Проверьте, куда записать')
    const at = Date.now()
    // The active column is an explicit view choice and takes precedence over automatic department guesses.
    const initialValues = (d: LineDraft) => {
      const values = departmentValues(data.pages[d.pageId]!, d.text, d.values)
      const column = opts.column
      if (column?.pageId !== d.pageId || column.propId in d.values) return values
      return { ...values, [column.propId]: column.optionId }
    }
    const rows = drafts.map(d => data.addRecord({
      pageId: d.pageId,
      text: d.text,
      links: linksIn(d.text, opts.links),
      due: d.due,
      values: initialValues(d),
      body: noteDoc(d.note),
      via: opts.here(d) ? 'manual' : 'chat',
      addedAt: at,
      order: endOf(d.pageId)
    }, 'inline'))
    const ids = rows.map(r => r.id)
    const templateId = opts.templateId
    const children = templateId ? ids.flatMap(id => data.fillFromTemplate(id, templateId)) : []
    const pages = [...new Set(drafts.map(d => d.pageId))]
    const entry = data.addEntry(newEntry({ at, text, kind: 'routed', pageId: pages[0], recordIds: ids, ...(pages.length > 1 ? { split: true } : {}), ...(opts.links?.length ? { links: opts.links } : {}) }))
    return receipt(entry, rows, children)
  }

  /** Keep original IDs and publish the whole model result only after the transaction commits. */
  async function refile(filed: Filed, drafts: LineDraft[], opts: { here: (d: LineDraft) => boolean }): Promise<Filed | null> {
    const { sent } = filed
    if (!drafts.length || sent.rows.length !== filed.ids.length) return null
    if (!drafts.every(canFile) || sent.rows.some(r => share.isReadonly(r.pageId)) || drafts.some(d => !data.pages[d.pageId])) return null
    const order = new Map<Id, number>()
    const rows = drafts.map((draft, index) => {
      const row = sent.rows[index]
      const { pageId, text, due } = draft
      const values = departmentValues(data.pages[pageId]!, text, draft.values)
      const fields = {
        pageId, text, due, values, links: linksIn(text, sent.entry.links),
        body: noteDoc(draft.note), note: '', addedAt: sent.entry.at,
        via: opts.here(draft) ? 'manual' as const : 'chat' as const
      }
      const position = row?.pageId === pageId ? row.order : order.get(pageId) ?? endOf(pageId)
      if (row?.pageId !== pageId) order.set(pageId, position + 1)
      if (row) return { ...row, ...fields, order: position }
      const created = newRecord({ ...fields, order: position })
      const prefix = data.shareOf(pageId)?.idPrefix
      if (prefix) created.id = prefix + created.id
      return created
    })
    if (!await data.changeFiling(sent, rows)) return null
    const entry = data.entries.find(e => e.id === filed.entryId)!
    return receipt(entry, rows)
  }

  /**
   * The send did not wait for the model (item 24): it reads the same words now and, when it reads them otherwise, the
   * records are filed again. `then` hears where they went, so the screen can light those pages and the notice follow
   */
  async function lateRead(filed: Filed, title: string, note: string, ctx: LineContext, opts: { here: (d: LineDraft) => boolean, keepTitle: (d: LineDraft) => LineDraft }, then: (f: Filed) => void) {
    if (!hasModel() || !isOnline()) return
    const kept = note.trim() ? opts.keepTitle({ pageId: filed.pages[0]!, text: title, due: null, values: {}, note: '', by: 'auto' }) : null
    try {
      const result = await askModel(data.settings, title, targets(ctx.place?.pageId), ctx.now, undefined, ctx.place?.pageId ?? null)
      if (!hasModel()) return
      if (data.settings.aiSplit === false && filed.ids.length > 1) return
      if (data.settings.aiRoute === false && filed.pages.length > 1) return
      const place = data.settings.aiRoute === false && !ctx.place ? { pageId: filed.pages[0]!, by: 'user' as const } : ctx.place
      const current = { ...ctx, pages: targets(), choices: choices.value, place, route: data.settings.aiRoute !== false && !ctx.place, split: data.settings.aiSplit !== false, department: data.settings.aiDepartment !== false }
      const read = readModel(result, title, note, current)
      const next = read.length === 1 && kept ? [{ ...read[0]!, text: kept.text, note: kept.note }] : read
      const again = await refile(filed, next, opts)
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

  function undo(filed: Filed) {
    return data.changeFiling(filed.sent, null)
  }

  return { hasModel, targets, choices, todayTarget, rememberedPlace, canFile, write, refile, lateRead, planTarget, guessesFor, undo }
})
