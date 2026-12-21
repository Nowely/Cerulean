// Fast static guardrails (<200 ms, pure Node fs) enforcing AGENTS.md design-system,
// Tailwind v4 theme parity, horizontal scroll-through, safe-area ownership, Settings, and architecture invariants.
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { compileTemplate, parse } from 'vue/compiler-sfc'
import { describe, expect, it } from 'vitest'

const CLIENT_ROOT = resolve(import.meta.dirname, '..')
const APP_ROOT = join(CLIENT_ROOT, 'app')

function walk(dir: string, exts: Set<string>): string[] {
  const out: string[] = []
  for (const name of readdirSync(dir)) {
    const full = join(dir, name)
    const st = statSync(full)
    if (st.isDirectory()) out.push(...walk(full, exts))
    else if (exts.has(name.slice(name.lastIndexOf('.')))) out.push(full)
  }
  return out.sort()
}

const rel = (abs: string) => relative(APP_ROOT, abs).replaceAll('\\', '/')

const MAIN_CSS = readFileSync(join(APP_ROOT, 'assets/css/main.css'), 'utf8')
const APP_CONFIG = readFileSync(join(APP_ROOT, 'app.config.ts'), 'utf8')
const TYPES_TS = readFileSync(join(APP_ROOT, 'domain/types.ts'), 'utf8')

const CODE_FILES = walk(APP_ROOT, new Set(['.vue', '.ts', '.html']))
const CSS_FILES = walk(join(APP_ROOT, 'assets/css'), new Set(['.css']))

function extractBlock(src: string, header: RegExp): string {
  const m = header.exec(src)
  if (!m) throw new Error(`Missing block matching ${header}`)
  let depth = 0
  let start = -1
  for (let i = m.index; i < src.length; i++) {
    if (src[i] === '{') {
      if (depth === 0) start = i + 1
      depth++
    } else if (src[i] === '}') {
      depth--
      if (depth === 0) return src.slice(start, i)
    }
  }
  throw new Error(`Unclosed block matching ${header}`)
}

function parseArrayLiteral(src: string, pattern: RegExp): string[] {
  const m = pattern.exec(src)
  if (!m?.[1]) throw new Error(`Missing array literal matching ${pattern}`)
  return [...m[1].matchAll(/'([^']+)'/g)].map(x => x[1]!)
}

const themeBlock = extractBlock(MAIN_CSS, /@theme\s*\{/)
const themeInlineBlock = extractBlock(MAIN_CSS, /@theme\s+inline\s*\{/)

const themeTextSizes = new Set(
  [...themeBlock.matchAll(/^\s*--text-([a-z0-9-]+)\s*:/gm)]
    .map(m => m[1]!)
    .filter(name => !name.includes('--'))
)
const themeRadii = [...themeBlock.matchAll(/^\s*--radius-([a-z0-9-]+)\s*:/gm)].map(m => m[1]!)
const themeShadows = [...themeInlineBlock.matchAll(/^\s*--shadow-([a-z0-9-]+)\s*:/gm)].map(m => m[1]!)

describe('Tailwind v4 theme & app.config.ts parity', () => {
  it('mirrors every custom @theme font-size, radius, and shadow token in app.config.ts twMergeConfig', () => {
    const standardTwText = new Set(['xs', 'sm', 'base', 'lg', 'xl'])
    const expectedTextRoles = [...themeTextSizes].filter(t => !standardTwText.has(t)).sort()
    const configTextRoles = parseArrayLiteral(APP_CONFIG, /const textRoles = \[([^\]]+)\]/).sort()
    expect(configTextRoles).toEqual(expectedTextRoles)

    const configRadii = parseArrayLiteral(APP_CONFIG, /const radii = \[([^\]]+)\]/).sort()
    expect(configRadii).toEqual([...themeRadii].sort())

    const configShadows = parseArrayLiteral(APP_CONFIG, /shadow:\s*\[([^\]]+)\]/).sort()
    expect(configShadows).toEqual([...themeShadows].sort())
  })

  it('never uses dropped or unmapped Tailwind text-* size utilities (main.css sets --text-*: initial)', () => {
    const droppedTwSizes = new Set(['xs', 'sm', 'base', 'lg', 'xl', '2xl', '3xl', '4xl', '5xl', '6xl', '7xl', '8xl', '9xl'])
    const bad: string[] = []
    for (const file of CODE_FILES) {
      const lines = readFileSync(file, 'utf8').split('\n')
      lines.forEach((line, idx) => {
        for (const m of line.matchAll(/(?:^|[\s'"`:!])text-(\d+|[2-9]xl|xs|sm|base|lg|xl)(?=[\s'"`/$]|$)/g)) {
          const step = m[1]!
          if ((/^\d+$/.test(step) || droppedTwSizes.has(step)) && !themeTextSizes.has(step)) {
            bad.push(`${rel(file)}:${idx + 1} uses unmapped "text-${step}"`)
          }
        }
      })
    }
    expect(bad).toEqual([])
  })
})

describe('AGENTS.md styling & token hygiene', () => {
  it('keeps raw colours strictly inside tokens.css (no #hex, rgb(), or hsl() in components or other CSS)', () => {
    const rawColor = /(?<![&\w])#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})\b|\b(?:rgba?|hsla?)\s*\(/g
    const violations: string[] = []
    for (const file of [...CODE_FILES, ...CSS_FILES]) {
      const path = rel(file)
      if (path === 'assets/css/tokens.css') continue
      const lines = readFileSync(file, 'utf8').split('\n')
      lines.forEach((line, idx) => {
        // Mask gradients in main.css only use opaque #000 alpha stops, not visible colours
        if (path === 'assets/css/main.css' && line.includes('mask-image:')) return
        for (const m of line.matchAll(rawColor)) {
          violations.push(`${path}:${idx + 1} has raw colour "${m[0]}"`)
        }
      })
    }
    expect(violations).toEqual([])
  })

  it('forbids :deep() everywhere and restricts !important to the documented CSS reset allowlist', () => {
    const importantAllowed = new Set(['assets/css/main.css', 'assets/css/body.css'])
    const violations: string[] = []
    for (const file of [...CODE_FILES, ...CSS_FILES]) {
      const path = rel(file)
      const lines = readFileSync(file, 'utf8').split('\n')
      lines.forEach((line, idx) => {
        if (line.includes(':deep(')) violations.push(`${path}:${idx + 1} uses :deep()`)
        if (line.includes('!important') && !importantAllowed.has(path)) {
          violations.push(`${path}:${idx + 1} uses !important`)
        }
      })
    }
    expect(violations).toEqual([])
  })

  it('forbids text-muted outside app.config.ts (--ui-text-muted maps to --faint, use text-toned or text-dimmed)', () => {
    const violations: string[] = []
    for (const file of CODE_FILES) {
      const path = rel(file)
      if (path === 'app.config.ts') continue
      const lines = readFileSync(file, 'utf8').split('\n')
      lines.forEach((line, idx) => {
        if (/(?:^|[\s'"`:!])text-muted(?=[\s'"`/]|$)/.test(line)) {
          violations.push(`${path}:${idx + 1} uses text-muted`)
        }
      })
    }
    expect(violations).toEqual([])
  })
})

describe('Layout, safe-area, and shell header invariants', () => {
  it('pairs every horizontal scroller (overflow-x-auto / overflow-x: auto) with overflow-y-hidden', () => {
    const violations: string[] = []
    for (const file of CODE_FILES) {
      const path = rel(file)
      const lines = readFileSync(file, 'utf8').split('\n')
      lines.forEach((line, idx) => {
        const m = /\b((?:[a-z0-9-]+:)*)overflow-x-auto\b/.exec(line)
        if (!m) return
        const prefix = m[1]!
        if (!line.includes(`${prefix}overflow-y-hidden`)) {
          violations.push(`${path}:${idx + 1} has ${prefix}overflow-x-auto without ${prefix}overflow-y-hidden`)
        }
      })
    }
    for (const file of CSS_FILES) {
      const path = rel(file)
      const src = readFileSync(file, 'utf8')
      for (const block of src.matchAll(/\{[^{}]*\}/g)) {
        const text = block[0]
        if (/overflow-x\s*:\s*auto\b/.test(text) && !/overflow-y\s*:\s*hidden\b/.test(text)) {
          violations.push(`${path} has CSS block with overflow-x: auto without overflow-y: hidden`)
        }
      }
    }
    expect(violations).toEqual([])
  })

  it('keeps env(safe-area-inset-top) strictly inside AppScreen, teleported overlays, and spa-loading-template', () => {
    const allowed = new Set([
      'components/shell/AppScreen.vue',
      'components/overlay/FindScreen.vue',
      'components/home/HomeHoldMenu.vue',
      'components/record/RecordHoldMenu.vue',
      'spa-loading-template.html'
    ])
    const violations: string[] = []
    for (const file of [...CODE_FILES, ...CSS_FILES]) {
      const path = rel(file)
      if (allowed.has(path)) continue
      if (readFileSync(file, 'utf8').includes('safe-area-inset-top')) {
        violations.push(`${path} references safe-area-inset-top`)
      }
    }
    expect(violations).toEqual([])
  })

  it('keeps shell *Header.vue borders on border-line and desktop bars aligned to h-12', () => {
    const headers = walk(join(APP_ROOT, 'components/shell'), new Set(['.vue']))
      .filter(f => f.endsWith('Header.vue'))
    expect(headers.length).toBeGreaterThanOrEqual(4)
    const desktopHeaders = new Set(['ScreenHeader.vue', 'TitleHeader.vue', 'DeskHeader.vue'])
    for (const file of headers) {
      const path = rel(file)
      const name = path.split('/').pop()!
      const src = readFileSync(file, 'utf8')
      expect(src, `${path} should use border-line instead of border-default`).not.toContain('border-default')
      if (desktopHeaders.has(name)) {
        expect(src, `${path} desktop bar should use h-12`).toMatch(/\bh-12\b/)
      }
    }
  })
})

describe('No disconnected Settings keys', () => {
  it('reads every Settings property in app/ outside schema, factory, migration, and export plumbing', () => {
    // Legacy FORMAT = 1 compatibility fields kept tolerant in storage/snapshots without active UI
    const compatOnly = new Set(['rulesFirst', 'dismissed'])
    const plumbing = new Set([
      'domain/types.ts',
      'domain/factory.ts',
      'domain/migrate.ts',
      'domain/export.ts',
      'domain/bucket.ts'
    ])

    const block = extractBlock(TYPES_TS, /export interface Settings\s*\{/)
    const keys = [...block.matchAll(/^\s*([a-zA-Z_][a-zA-Z0-9_]*)\??\s*:/gm)].map(m => m[1]!)
    expect(keys.length).toBeGreaterThan(10)

    const consumerSources = CODE_FILES
      .filter(f => !plumbing.has(rel(f)))
      .map(f => readFileSync(f, 'utf8'))
      .join('\n')

    const unread: string[] = []
    for (const key of keys) {
      if (compatOnly.has(key)) continue
      // Must be read as a property access (`.key`), not merely written inside `setSettings({ key: ... })`
      const readPattern = new RegExp(`\\.${key}\\b`)
      if (!readPattern.test(consumerSources)) unread.push(key)
    }
    expect(unread).toEqual([])
  })
})

function extractFunctionBody(src: string, name: string): string {
  const header = new RegExp(`\\b(?:async\\s+)?function\\s+${name}(?:<[^>]+>)?\\s*\\(`)
  const m = header.exec(src)
  if (!m) throw new Error(`Missing function ${name}`)
  let parens = 0
  let i = m.index + m[0].length - 1
  for (; i < src.length; i++) {
    if (src[i] === '(') parens++
    else if (src[i] === ')') {
      parens--
      if (parens === 0) break
    }
  }
  if (parens !== 0) throw new Error(`Unclosed parameter list for ${name}`)

  let angles = 0
  let depth = 0
  let start = -1
  for (let j = i + 1; j < src.length; j++) {
    const ch = src[j]!
    if (depth === 0) {
      if (ch === '<') angles++
      else if (ch === '>' && src[j - 1] !== '=') angles = Math.max(0, angles - 1)
      else if (angles === 0 && ch === '{') {
        start = j + 1
        depth = 1
      }
    } else {
      if (ch === '{') depth++
      else if (ch === '}') {
        depth--
        if (depth === 0) return src.slice(start, j)
      }
    }
  }
  throw new Error(`Unclosed body for ${name}`)
}

describe('Architecture & data-safety invariants', () => {
  it('keeps app/domain/ framework-free (no Vue, Nuxt, Pinia, store, composable, or component imports)', () => {
    const domainFiles = walk(join(APP_ROOT, 'domain'), new Set(['.ts']))
    expect(domainFiles.length).toBeGreaterThan(20)
    const forbidden = /\bfrom\s+['"](?:vue|#imports|pinia|[@~]\/(?:stores|composables|components)|(?:\.\.\/)+(?:stores|composables|components))(?:\/[^'"]*)?['"]/
    const violations: string[] = []
    for (const file of domainFiles) {
      const path = rel(file)
      const lines = readFileSync(file, 'utf8').split('\n')
      lines.forEach((line, idx) => {
        if (forbidden.test(line)) violations.push(`${path}:${idx + 1} imports framework/UI layer`)
      })
    }
    expect(violations).toEqual([])
  })

  it('confines app/db/ imports strictly to stores/data.ts (single persistence boundary)', () => {
    const dbImport = /\b(?:from\s+|import\s*\(\s*)['"](?:[@~]\/db\/|(?:\.\.?\/)+db\/)[^'"]+['"]/
    const violations: string[] = []
    for (const file of CODE_FILES) {
      const path = rel(file)
      if (path === 'stores/data.ts' || path.startsWith('db/')) continue
      const lines = readFileSync(file, 'utf8').split('\n')
      lines.forEach((line, idx) => {
        if (dbImport.test(line)) violations.push(`${path}:${idx + 1} bypasses stores/data.ts to import app/db/`)
      })
    }
    expect(violations).toEqual([])
  })

  it('keeps stores/data/* submodules acyclic and isolated from Pinia/UI layers', () => {
    const dataSubmodules = walk(join(APP_ROOT, 'stores/data'), new Set(['.ts']))
    expect(dataSubmodules.length).toBeGreaterThanOrEqual(9)
    const forbidden = /\b(?:from\s+|import\s*\(\s*)['"](?:\.\.\/data(?:\.ts)?|pinia|#imports|[@~]\/(?:stores|composables|components)(?:\/[^'"]*)?|(?:\.\.\/)+(?:stores|composables|components)(?:\/[^'"]*)?)['"]/
    const violations: string[] = []
    for (const file of dataSubmodules) {
      const path = rel(file)
      const lines = readFileSync(file, 'utf8').split('\n')
      lines.forEach((line, idx) => {
        if (forbidden.test(line)) violations.push(`${path}:${idx + 1} breaks stores/data/* DAG isolation`)
      })
    }
    expect(violations).toEqual([])
  })

  it('keeps stores/data/* internal to stores/data.ts (public store facade)', () => {
    const internalDataImport = /\b(?:from\s+|import\s*\(\s*)['"](?:[@~]\/stores\/data\/|(?:\.\.?\/)+stores\/data\/|\.\/data\/)[^'"]+['"]/
    const violations: string[] = []
    for (const file of CODE_FILES) {
      const path = rel(file)
      if (path === 'stores/data.ts' || path.startsWith('stores/data/')) continue
      const lines = readFileSync(file, 'utf8').split('\n')
      lines.forEach((line, idx) => {
        if (internalDataImport.test(line)) violations.push(`${path}:${idx + 1} imports stores/data/* internals directly`)
      })
    }
    expect(violations).toEqual([])
  })

  it('confines @tiptap/*, prosemirror*, and lazy editor chunks to the async editor boundary', () => {
    const tiptapAllowed = new Set([
      'components/body/BodyEditor.vue',
      'components/body/extensions.ts',
      'components/body/bodyBlockNodes.ts',
      'components/body/detailsNodes.ts',
      'components/body/mentionExtension.ts',
      'components/body/useBodyCut.ts',
      'components/body/useBodyPersistence.ts',
      'components/body/MentionNode.vue',
      'components/body/TaskItemNode.vue',
      'components/body/DetailsNode.vue',
      'components/body/CalloutNode.vue',
      'components/composer/ComposerEditor.vue'
    ])
    const tiptapImport = /\b(?:from\s+|import\s*\(\s*)['"](?:@tiptap\/|prosemirror)/
    const staticLazyEntry = /\bfrom\s+['"][^'"]*(?:BodyEditor|ComposerEditor)\.vue['"]/
    const internalEditorHelper = /\b(?:from\s+|import\s*\(\s*)['"][^'"]*(?:body\/(?:extensions|bodyBlockNodes|detailsNodes|mentionExtension)|\/useBodyCut|\/useBodyPersistence|\.\/(?:extensions|bodyBlockNodes|detailsNodes|mentionExtension|useBodyCut|useBodyPersistence))['"]/
    const violations: string[] = []
    for (const file of CODE_FILES) {
      const path = rel(file)
      const lines = readFileSync(file, 'utf8').split('\n')
      lines.forEach((line, idx) => {
        if (tiptapImport.test(line) && !tiptapAllowed.has(path)) {
          violations.push(`${path}:${idx + 1} leaks Tiptap/ProseMirror outside async editor chunk`)
        }
        if (staticLazyEntry.test(line)) {
          violations.push(`${path}:${idx + 1} statically imports lazy editor entrypoint`)
        }
        if (internalEditorHelper.test(line) && !tiptapAllowed.has(path)) {
          violations.push(`${path}:${idx + 1} imports internal Tiptap editor helpers outside async editor chunk`)
        }
      })
    }
    expect(violations).toEqual([])
  })

  it('keeps the openai SDK dynamically imported (never bundled statically)', () => {
    const staticOpenai = /^\s*import\s+(?!type\b).*?\bfrom\s+['"]openai['"]/
    const violations: string[] = []
    for (const file of CODE_FILES) {
      const path = rel(file)
      const lines = readFileSync(file, 'utf8').split('\n')
      lines.forEach((line, idx) => {
        if (staticOpenai.test(line)) violations.push(`${path}:${idx + 1} statically imports openai`)
      })
    }
    expect(violations).toEqual([])
  })

  it('forbids useToast() across app/ (use useNotice() / NoticeSlot.vue)', () => {
    const violations: string[] = []
    for (const file of CODE_FILES) {
      const path = rel(file)
      const lines = readFileSync(file, 'utf8').split('\n')
      lines.forEach((line, idx) => {
        if (/\buseToast\s*\(/.test(line)) violations.push(`${path}:${idx + 1} calls useToast()`)
      })
    }
    expect(violations).toEqual([])
  })

  it('runs migrateDataset() on every dataset ingress in stores/data.ts', () => {
    const dataStore = readFileSync(join(APP_ROOT, 'stores/data.ts'), 'utf8')
    for (const fn of ['init', 'importSnapshot', 'addSnapshot', 'mergeBatch']) {
      const body = extractFunctionBody(dataStore, fn)
      expect(body, `stores/data.ts:${fn} must migrate incoming datasets via migrateDataset()`).toContain('migrateDataset(')
    }
  })

  it('compiles every Vue SFC template cleanly with @vue/compiler-sfc (catches expression errors vue-tsc misses)', () => {
    const vueFiles = CODE_FILES.filter(f => f.endsWith('.vue'))
    expect(vueFiles.length).toBeGreaterThan(80)
    const violations: string[] = []
    for (const file of vueFiles) {
      const path = rel(file)
      const { descriptor, errors } = parse(readFileSync(file, 'utf8'), { filename: path })
      for (const err of errors) violations.push(`${path}: ${err.message}`)
      if (descriptor.template) {
        const res = compileTemplate({
          source: descriptor.template.content,
          filename: path,
          id: path,
          compilerOptions: { expressionPlugins: ['typescript'] }
        })
        for (const err of res.errors) {
          violations.push(`${path}: ${typeof err === 'string' ? err : err.message}`)
        }
      }
    }
    expect(violations).toEqual([])
  })
})
