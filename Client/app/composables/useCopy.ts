// «Сохранить копию»: everything in this browser as a file. The browser's own download is the only feedback.
import { useDataStore } from '~/stores/data'
import { dayKey } from '~/domain/dates'
import type { Page, Rec } from '~/domain/types'

export type CopyFormat = 'json' | 'md'

export function useCopy() {
  const data = useDataStore()

  function download(name: string, text: string, type: string) {
    const url = URL.createObjectURL(new File([text], name, { type }))
    const a = document.createElement('a')
    a.href = url
    a.download = name
    a.click()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
  }

  /** JSON can be loaded back («Загрузить копию»); Markdown is for reading */
  async function saveCopy(format: CopyFormat = 'json', opts: { record?: boolean } = {}) {
    const now = Date.now()
    const snap = format === 'json' ? data.snapshot() : null
    const mdInput = format === 'md'
      ? { pages: data.livePages.filter(p => p.kind === 'page' || p.kind === 'inbox'), records: data.liveRecords, sections: data.sectionList }
      : null
    const { toJSON, toMarkdown } = await import('~/domain/export')
    const stamp = dayKey(now)
    if (snap) {
      download(`cerulean-${stamp}.json`, toJSON(snap, now), 'application/json')
    } else if (mdInput) {
      download(`cerulean-${stamp}.md`, toMarkdown(mdInput.pages, mdInput.records, mdInput.sections, now, data.nameOf), 'text/markdown')
    }
    if (opts.record !== false && !data.storageError && !data.unsaved && data.writeFailed?.reason !== 'quota') {
      void data.markCopied()
    }
  }

  /** One local edit, not a database snapshot. Do not reset the ordinary copy reminder. */
  function saveEdit(value: Page | Rec) {
    download(`cerulean-edit-${dayKey(Date.now())}.json`, JSON.stringify(value, null, 2), 'application/json')
  }

  return { saveCopy, saveEdit }
}
