// Fast static guardrails (<200 ms, pure Node fs) enforcing AGENTS.md design-system,
// Tailwind v4 theme parity, horizontal scroll-through, safe-area ownership, and live Settings invariants.
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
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

  it('keeps env(safe-area-inset-top) strictly inside AppScreen, FindScreen, and spa-loading-template', () => {
    const allowed = new Set([
      'components/shell/AppScreen.vue',
      'components/overlay/FindScreen.vue',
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
