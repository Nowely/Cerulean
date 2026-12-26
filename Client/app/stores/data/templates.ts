// Page template gallery and per-page record template actions for useDataStore.
// Zero db/* imports: all persistence flows through the callbacks supplied by stores/data.ts.
import type { ComputedRef, Ref } from 'vue'
import type { BodyDoc, Due, Id, Page, Rec, RecTemplate, Settings } from '~/domain/types'
import { bodyOf, type BodyOwner } from '~/domain/body'
import { uid } from '~/domain/ids'
import { hasValue, isStockProperty, isSystemPropType } from '~/domain/props'
import { buildQuickStart } from '~/domain/quickStart'
import { copyDoc, findTemplate } from '~/domain/recordTemplates'
import { instantiatePageTemplate, snapshotPageAsTemplate, type BuiltinTemplateKey } from '~/domain/templateCatalog'
import { applyTemplate } from '~/domain/templates'
import { madeOnDesk, quickStartFolds } from './helpers'

export interface TemplateActionsContext {
  pages: Ref<Record<Id, Page>>
  records: Ref<Record<Id, Rec>>
  settings: Ref<Settings>
  livePages: ComputedRef<Page[]>
  recordsOf: (pageId: Id) => Rec[]
  subitemsOf: (parentId: Id) => Rec[]
  makePage: (init: Partial<Page>, live: Page[]) => Page
  savePage: (page: Page, mode: 'create' | 'edit') => void
  savePageWithRecords: (page: Page, created: Rec[], pageMode: 'create' | 'edit') => void
  updatePage: (id: Id, patch: Partial<Page>) => void
  updateRecord: (id: Id, patch: Partial<Rec>) => void
  addRecord: (init: Partial<Rec> & Pick<Rec, 'pageId' | 'text'>, mode?: 'create' | 'inline') => Rec
  addGeneratedRows: (pageId: Id, parentId: Id | null, items: { text: string, due: Due | null }[], via?: Rec['via']) => Id[]
  setSettings: (patch: Partial<Settings>) => void
  follow: (id: Id, was: string, now: string) => void
  setBody: (owner: BodyOwner, doc: BodyDoc | null) => void
  isReadonlyPage: (id: Id) => boolean
}

export function createTemplateActions(ctx: TemplateActionsContext) {
  const {
    pages, records, settings, livePages, recordsOf, subitemsOf,
    makePage, savePage, savePageWithRecords, updatePage, updateRecord,
    addRecord, addGeneratedRows, setSettings, follow, setBody, isReadonlyPage
  } = ctx

  // ---------- page templates & Quick Start ----------

  /** Populates a page with the interactive 3-view «Быстрый старт» showcase */
  function applyQuickStart(id: Id): Page | null {
    const page = pages.value[id]
    if (!page || page.deletedAt || page.kind !== 'page' || isReadonlyPage(id)) return null
    const was = page.title
    const shopPage = livePages.value.find(p => p.id !== id && (p.template === 'shop' || p.title.trim().toLowerCase() === 'покупки'))
    const todoPage = livePages.value.find(p => p.id !== id && (p.template === 'todo' || p.title.trim().toLowerCase() === 'задачи'))
    const now = Date.now()
    const built = buildQuickStart(id, {
      now,
      desk: madeOnDesk(),
      seed: false,
      title: page.title.trim() ? page.title : 'Быстрый старт',
      shopPage,
      todoPage
    })
    // Backdate newly applied Quick Start rows past the 5 s fresh window so they never flash as "just added"
    for (const r of built.records) r.addedAt = Math.min(r.addedAt, now) - 10_000
    Object.assign(page, built.patch, { autoGlyph: false, seenAt: now })
    for (const r of built.records) records.value[r.id] = r
    savePageWithRecords(page, built.records, 'edit')
    setSettings({ folded: [...settings.value.folded, ...quickStartFolds(built.records)] })
    if (page.title !== was) follow(id, was, page.title)
    return page
  }

  /** Saves an existing user page as a reusable gallery template (`kind: 'template'`). */
  function savePageAsTemplate(
    pageId: Id,
    opts: { title?: string, hint?: string, includeRecords?: boolean } = {}
  ): Page | null {
    const source = pages.value[pageId]
    if (!source || source.deletedAt || source.kind !== 'page') return null
    const tpl = snapshotPageAsTemplate(source, recordsOf(pageId), subitemsOf, {
      title: opts.title ?? source.title,
      hint: opts.hint,
      includeRecords: opts.includeRecords
    })
    pages.value[tpl.id] = tpl
    savePage(tpl, 'create')
    return pages.value[tpl.id]!
  }

  /** Renames or updates the gallery description of a user page template. */
  function updatePageTemplate(id: Id, patch: { title?: string, templateHint?: string }): Page | null {
    const tpl = pages.value[id]
    if (!tpl || tpl.deletedAt || tpl.kind !== 'template') return null
    const next: Partial<Page> = {}
    if (patch.title !== undefined) {
      const trimmed = patch.title.trim()
      if (!trimmed) return null
      next.title = trimmed
    }
    if (patch.templateHint !== undefined) {
      const trimmed = patch.templateHint.trim()
      next.templateHint = trimmed || undefined
    }
    Object.assign(tpl, next)
    savePage(tpl, 'edit')
    return tpl
  }

  /** Soft-deletes a user page template (excluded from Trash UI; syncs tombstones via S3 and supports undo). */
  function removePageTemplate(id: Id): { undo: () => void } | null {
    const tpl = pages.value[id]
    if (!tpl || tpl.deletedAt || tpl.kind !== 'template') return null
    tpl.deletedAt = Date.now()
    savePage(tpl, 'edit')
    return {
      undo: () => {
        const cur = pages.value[id]
        if (!cur || !cur.deletedAt || cur.kind !== 'template') return
        cur.deletedAt = null
        savePage(cur, 'edit')
      }
    }
  }

  /** Creates a new page or populates an existing blank page from any built-in or user template. */
  function createFromPageTemplate(
    source: { builtin: BuiltinTemplateKey } | { templateId: Id },
    opts: { targetPageId?: Id, sectionId?: Id | null } = {}
  ): Page | null {
    const now = Date.now()
    if ('builtin' in source) {
      if (source.builtin === 'quick-start') {
        if (opts.targetPageId) return applyQuickStart(opts.targetPageId)
        const base = makePage({ sectionId: opts.sectionId ?? null }, livePages.value)
        const shopPage = livePages.value.find(p => p.template === 'shop' || p.title.trim().toLowerCase() === 'покупки')
        const todoPage = livePages.value.find(p => p.template === 'todo' || p.title.trim().toLowerCase() === 'задачи')
        const built = buildQuickStart(base.id, {
          now,
          desk: madeOnDesk(),
          seed: false,
          title: 'Быстрый старт',
          shopPage,
          todoPage
        })
        for (const r of built.records) r.addedAt = Math.min(r.addedAt, now) - 10_000
        const page: Page = { ...base, ...built.patch, autoGlyph: false, seenAt: now }
        pages.value[page.id] = page
        for (const r of built.records) records.value[r.id] = r
        savePageWithRecords(page, built.records, 'create')
        setSettings({ folded: [...settings.value.folded, ...quickStartFolds(built.records)] })
        return pages.value[page.id]!
      }
      if (opts.targetPageId) {
        const target = pages.value[opts.targetPageId]
        if (!target || target.deletedAt || target.kind !== 'page' || isReadonlyPage(target.id)) return null
        const was = target.title
        Object.assign(target, applyTemplate(target, source.builtin), { autoGlyph: false, seenAt: now })
        savePage(target, 'edit')
        if (target.title !== was) follow(target.id, was, target.title)
        return target
      }
      const base = makePage({ sectionId: opts.sectionId ?? null }, livePages.value)
      const page: Page = { ...base, ...applyTemplate(base, source.builtin), autoGlyph: false, seenAt: now }
      pages.value[page.id] = page
      savePage(page, 'create')
      return pages.value[page.id]!
    }

    const tpl = pages.value[source.templateId]
    if (!tpl || tpl.deletedAt || tpl.kind !== 'template') return null
    if (opts.targetPageId) {
      const target = pages.value[opts.targetPageId]
      if (!target || target.deletedAt || target.kind !== 'page' || isReadonlyPage(target.id)) return null
      const was = target.title
      const { patch, records: created } = instantiatePageTemplate(tpl, target.id, { title: target.title, now })
      Object.assign(target, patch)
      for (const r of created) records.value[r.id] = r
      savePageWithRecords(target, created, 'edit')
      if (target.title !== was) follow(target.id, was, target.title)
      return target
    }
    const base = makePage({ sectionId: opts.sectionId ?? null }, livePages.value)
    const { patch, records: created } = instantiatePageTemplate(tpl, base.id, { now })
    const page: Page = { ...base, ...patch }
    pages.value[page.id] = page
    for (const r of created) records.value[r.id] = r
    savePageWithRecords(page, created, 'create')
    return pages.value[page.id]!
  }

  // ---------- record templates (v24, И9, И7): kept on their page, never records ----------

  /** A template and the page it belongs to */
  function templateOf(id: Id) {
    return findTemplate(livePages.value, id)
  }

  /** The page's templates, with `tpl` put in or taken out at its place */
  function placeTemplate(pageId: Id, tpl: RecTemplate, at: number | null) {
    if (isReadonlyPage(pageId)) return
    const list = (pages.value[pageId]?.templates ?? []).filter(t => t.id !== tpl.id)
    if (at !== null) list.splice(Math.min(at, list.length), 0, tpl)
    updatePage(pageId, { templates: list })
  }

  /**
   * «Сделать шаблоном»: the record's body and its subitems, unticked, become a template of its page named after it; a
   * template of that name is updated instead. The record stays as it is. `undo` takes exactly that back
   */
  function makeTemplate(recId: Id): { tpl: RecTemplate, page: Page, updated: boolean, undo: () => void } | null {
    const rec = records.value[recId]
    const page = rec && pages.value[rec.pageId]
    if (!rec || !page || isReadonlyPage(page.id)) return null
    const list = page.templates ?? []
    const at = list.findIndex(t => t.name === rec.text)
    const had = list[at]
    const values: Rec['values'] = {}
    for (const p of page.props) {
      if (isSystemPropType(p.type) || isStockProperty(page, p.id)) continue
      const v = rec.values[p.id]
      if (v !== null && v !== undefined && v !== '' && v !== false) values[p.id] = v
    }
    const tpl: RecTemplate = {
      id: had?.id ?? uid('t'),
      name: rec.text,
      body: copyDoc(bodyOf(rec)),
      subs: subitemsOf(rec.id).map(s => s.text),
      ...(Object.keys(values).length ? { values } : {})
    }
    placeTemplate(page.id, tpl, had ? at : list.length)
    return { tpl, page, updated: !!had, undo: () => placeTemplate(page.id, had ?? tpl, had ? at : null) }
  }

  function updateTemplate(id: Id, patch: Partial<Omit<RecTemplate, 'id'>>) {
    const found = templateOf(id)
    if (!found || isReadonlyPage(found.page.id)) return
    updatePage(found.page.id, { templates: found.page.templates!.map(t => t.id === id ? { ...t, ...patch } : t) })
  }

  /** «Удалить шаблон» (medium): it goes at once and `undo` puts it back in its place; records made by it stay */
  function removeTemplate(id: Id): { tpl: RecTemplate, page: Page, undo: () => void } | null {
    const found = templateOf(id)
    if (!found || isReadonlyPage(found.page.id)) return null
    const at = found.page.templates!.findIndex(t => t.id === id)
    placeTemplate(found.page.id, found.tpl, null)
    return { ...found, undo: () => placeTemplate(found.page.id, found.tpl, at) }
  }

  /** Creates a blank record template directly on a page so templates do not require creating a record first. */
  function createTemplate(pageId: Id, name = 'Новый шаблон'): RecTemplate | null {
    const page = pages.value[pageId]
    if (!page || page.deletedAt || page.kind !== 'page' || isReadonlyPage(pageId)) return null
    const list = page.templates ?? []
    const tpl: RecTemplate = { id: uid('t'), name: name.trim() || 'Новый шаблон', body: null, subs: [] }
    placeTemplate(page.id, tpl, list.length)
    return tpl
  }

  /** A record made by a template (v24, item 6) gets a copy of its body, subitems (unticked), and saved property values */
  function fillFromTemplate(recId: Id, tplId: Id) {
    const found = templateOf(tplId)
    const rec = records.value[recId]
    if (!found || !rec || isReadonlyPage(rec.pageId)) return []
    const host = pages.value[rec.pageId]
    if (found.tpl.values && Object.keys(found.tpl.values).length && host) {
      const valid: Rec['values'] = {}
      for (const [propId, v] of Object.entries(found.tpl.values)) {
        const prop = host.props.find(p => p.id === propId)
        if (!prop || isSystemPropType(prop.type) || isStockProperty(host, prop.id) || !hasValue(v)) continue
        if (prop.type === 'select' && (typeof v !== 'string' || !prop.options?.some(o => o.id === v))) continue
        if (prop.type === 'number' && typeof v !== 'number') continue
        if (prop.type === 'checkbox' && typeof v !== 'boolean') continue
        if ((prop.type === 'text' || prop.type === 'date') && typeof v !== 'string') continue
        valid[propId] = v
      }
      if (Object.keys(valid).length) updateRecord(rec.id, { values: { ...valid, ...rec.values } })
    }
    const body = copyDoc(found.tpl.body)
    if (body) {
      // The composer has already filed the note. Keep its blocks above the template's.
      const note = bodyOf(rec)
      if (note?.content) body.content = [...note.content, ...body.content ?? []]
      setBody({ kind: 'record', id: rec.id }, body)
    }
    return addGeneratedRows(rec.pageId, rec.id, found.tpl.subs.map(text => ({ text, due: null })), rec.via)
  }

  /** 1-tap Notion template instantiation: creates a record immediately with the template's name, properties, body, and subitems. */
  function createFromRecordTemplate(pageId: Id, tplId: Id): Rec | null {
    const page = pages.value[pageId]
    const tpl = page?.templates?.find(t => t.id === tplId)
    if (!page || page.deletedAt || !tpl || isReadonlyPage(pageId)) return null
    const rec = addRecord({ pageId: page.id, text: tpl.name || 'Новая запись', via: 'manual' }, 'inline')
    fillFromTemplate(rec.id, tpl.id)
    return records.value[rec.id] ?? rec
  }

  return {
    applyQuickStart,
    savePageAsTemplate,
    updatePageTemplate,
    removePageTemplate,
    createFromPageTemplate,
    templateOf,
    makeTemplate,
    createTemplate,
    updateTemplate,
    removeTemplate,
    fillFromTemplate,
    createFromRecordTemplate
  }
}
