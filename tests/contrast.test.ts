import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

// Checks the theme colours against WCAG 2.2 contrast: 4.5:1 for text, 3:1 for
// focus rings and other non-text marks.

const css = readFileSync(new URL('../src/ui/theme.css', import.meta.url), 'utf8')

const variables = (block: string) =>
  Object.fromEntries([...block.matchAll(/--([\w-]+):\s*(#[0-9a-f]{6})/gi)].map(([, name, value]) => [name, value]))

const light = variables(css.match(/:root\s*{([^}]*)}/)![1])
const dark = variables(css.match(/prefers-color-scheme:\s*dark\)\s*{\s*:root\s*{([^}]*)}/)![1])

const luminance = (hex: string) => {
  const [r, g, b] = [1, 3, 5].map(i => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}
const contrast = (a: string, b: string) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x)
  return (hi + 0.05) / (lo + 0.05)
}

const text: [string, string][] = [
  ['ink', 'bg'],
  ['ink', 'surface'],
  ['ink', 'surface-2'],
  ['muted', 'bg'],
  ['muted', 'surface'],
  ['accent-ink', 'accent'],
  ['accent-ink', 'danger'],
  ['accent', 'surface'],
  ['ink', 'accent-soft'],
]
const marks: [string, string][] = [
  ['focus', 'bg'],
  ['focus', 'surface'],
  ['accent', 'bg'],
  ['danger', 'surface'],
]

describe.each([
  ['light', light],
  ['dark', dark],
])('%s theme', (_, colours) => {
  it.each(text)('%s on %s is readable text (4.5:1)', (fg, bg) => {
    expect(contrast(colours[fg], colours[bg])).toBeGreaterThanOrEqual(4.5)
  })
  it.each(marks)('%s on %s is visible (3:1)', (fg, bg) => {
    expect(contrast(colours[fg], colours[bg])).toBeGreaterThanOrEqual(3)
  })
})

// The EPUB reading themes: the toolbars (reader.css) and the page (themes.ts).
const readerCss = readFileSync(new URL('../src/reader/reader.css', import.meta.url), 'utf8')
const readingTheme = (name: string) => variables(readerCss.match(new RegExp(`data-reading-theme='${name}'\\]\\s*{([^}]*)}`))![1]!)

describe.each(['light', 'sepia', 'dark'] as const)('%s reading theme', name => {
  const colours = readingTheme(name)
  it.each(text)('%s on %s is readable text (4.5:1)', (fg, bg) => {
    // Colours the reading themes don't change (e.g. danger) come from the app theme.
    if (!colours[fg] || !colours[bg]) return
    expect(contrast(colours[fg], colours[bg])).toBeGreaterThanOrEqual(4.5)
  })
  it.each(marks)('%s on %s is visible (3:1)', (fg, bg) => {
    if (!colours[fg] || !colours[bg]) return
    expect(contrast(colours[fg], colours[bg])).toBeGreaterThanOrEqual(3)
  })
  it('book text and links are readable on the page', async () => {
    const { READING_THEMES } = await import('../src/epub/themes.ts')
    const { bg, fg, link } = READING_THEMES[name]
    expect(contrast(fg, bg)).toBeGreaterThanOrEqual(7)
    expect(contrast(link, bg)).toBeGreaterThanOrEqual(4.5)
  })
})
