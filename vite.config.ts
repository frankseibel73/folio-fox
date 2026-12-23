import { cpSync, existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { defineConfig, type Plugin } from 'vitest/config'

// The Content Security Policy lives in index.html (a <meta> tag), so it applies
// on any static host; serve.mjs also sends it as a header. The dev server needs
// a WebSocket for hot reload, so only in dev is connect-src widened.
const devCsp = (): Plugin => ({
  name: 'folio-fox-dev-csp',
  apply: 'serve',
  transformIndexHtml: html => html.replace("connect-src 'self' blob:", "connect-src 'self' blob: ws: wss:"),
})

// pdf.js loads character maps (for CJK text), standard fonts and colour profiles
// on demand. Copy them into public/pdfjs so they are served from this site.
const pdfjsAssets = (): Plugin => ({
  name: 'folio-fox-pdfjs-assets',
  configResolved() {
    const from = fileURLToPath(new URL('./node_modules/pdfjs-dist/', import.meta.url))
    const to = fileURLToPath(new URL('./public/pdfjs/', import.meta.url))
    for (const dir of ['cmaps', 'standard_fonts', 'iccs'])
      if (existsSync(from + dir)) cpSync(from + dir, to + dir, { recursive: true })
  },
})

export default defineConfig({
  // Relative paths, so the same build works at / and under a sub-path such as
  // /folio-fox/ behind a reverse proxy.
  base: './',
  plugins: [devCsp(), pdfjsAssets()],
  build: {
    target: 'es2023',
    // pdf.js is large; it is in its own chunk, loaded only when a PDF is opened.
    chunkSizeWarningLimit: 1500,
  },
  test: {
    include: ['tests/**/*.test.ts'],
    environment: 'node',
  },
})
