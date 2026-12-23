import type { EpubTheme } from '../storage/db.ts'

export interface ReadingColours {
  bg: string
  fg: string
  link: string
}

/** Page colours for EPUBs. The contrast test checks these. */
export const READING_THEMES: Record<EpubTheme, ReadingColours> = {
  light: { bg: '#fffaf3', fg: '#2b211b', link: '#a34b1c' },
  sepia: { bg: '#f3e7cf', fg: '#433427', link: '#8a3a12' },
  dark: { bg: '#1c1815', fg: '#e9dfd2', link: '#efa06b' },
}

export const THEME_NAMES: Record<EpubTheme, string> = { light: 'Light', sepia: 'Sepia', dark: 'Dark' }

/** The style sheet foliate-js puts in each section of the book. */
export function readingCss(theme: EpubTheme, fontSize: number): string {
  const { bg, fg, link } = READING_THEMES[theme]
  // Sepia and dark override the book's text colours; otherwise dark text
  // set by the book would be unreadable on a dark page.
  const recolour =
    theme === 'light'
      ? ''
      : `
    body, body *:not(img, svg, svg *, video, picture) {
      color: inherit !important;
      background-color: transparent !important;
      border-color: color-mix(in srgb, currentColor 40%, transparent) !important;
    }`
  return `
    @namespace epub "http://www.idpf.org/2007/ops";
    html {
      color-scheme: ${theme === 'dark' ? 'dark' : 'light'};
      color: ${fg};
      background: ${bg} !important;
      font-size: ${fontSize}% !important;
    }
    body { background: transparent !important; }
    ${recolour}
    a:any-link { color: ${link} !important; }
    p, li, blockquote, dd { line-height: 1.5; }
    ${theme === 'dark' ? 'img, svg, video { filter: brightness(0.9); }' : ''}
  `
}
