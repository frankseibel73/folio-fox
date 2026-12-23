// A small server for the built app (no dependencies).
//
//   node serve.mjs                       serves ./dist on port 8000
//   SITE_DIR=/srv/site PORT=8080 node serve.mjs
//   LIBRARY_DIR=/library node serve.mjs  also serves the books in that folder
//
// It serves the app's own files with security headers. The Content Security
// Policy is taken from index.html's <meta> tag, so there's one copy.
//
// With LIBRARY_DIR, the library lives on the server: every EPUB and PDF in
// that folder and its subfolders, with reading progress kept in its
// .folio-fox/ subfolder (server/api.ts, server/library.ts). Without it, the
// server only serves the app, and the app keeps books in the browser.
import { createServer } from 'node:http'
import { createReadStream } from 'node:fs'
import { readFile, stat } from 'node:fs/promises'
import { extname, join, normalize, resolve, sep } from 'node:path'
import { createGzip } from 'node:zlib'
import { handleApi } from './server/api.ts'
import { Library } from './server/library.ts'
import { libraryWarning } from './server/startup.ts'

const ROOT = resolve(process.env.SITE_DIR ?? 'dist')
const PORT = Number(process.env.PORT ?? 8000)
const LIBRARY_DIR = process.env.LIBRARY_DIR ? resolve(process.env.LIBRARY_DIR) : undefined

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.wasm': 'application/wasm',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  // pdf.js data files
  '.bcmap': 'application/octet-stream',
  '.pfb': 'application/octet-stream',
  '.ttf': 'font/ttf',
}
const COMPRESSIBLE = new Set(['.html', '.js', '.mjs', '.css', '.json', '.webmanifest', '.svg', '.txt', '.map'])

export const cspFromHtml = html => {
  const match = html.match(/<meta\s+http-equiv="Content-Security-Policy"\s+content="([^"]+)"/i)
  if (!match) throw new Error('index.html has no Content-Security-Policy meta tag')
  // frame-ancestors only works as a header; it stops other sites framing the
  // app. It is 'self', not 'none': the book's blob: iframes inherit this
  // policy, and WebKit applies it to them, so 'none' would block every book.
  return `${match[1].trim()}; frame-ancestors 'self'`
}

const csp = cspFromHtml(await readFile(join(ROOT, 'index.html'), 'utf8'))

const securityHeaders = {
  'Content-Security-Policy': csp,
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Resource-Policy': 'same-origin',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=(), usb=()',
}

const send = (res, status, text) => {
  res.writeHead(status, { ...securityHeaders, 'Content-Type': 'text/plain; charset=utf-8' })
  res.end(text)
}

let library
const warning = libraryWarning(process.env)
if (warning) console.warn(warning)
if (LIBRARY_DIR) {
  try {
    library = await Library.open(LIBRARY_DIR)
  } catch (error) {
    console.error(
      `Folio Fox: can't use the library folder ${LIBRARY_DIR}. It must exist and be writable by this user ` +
        `(uid ${process.getuid?.() ?? '?'}); on the host, for example: chown -R 1000:1000 <folder>.`,
      error,
    )
    process.exit(1)
  }
  // Fingerprint the folder's books now, so the first visit is quick.
  library.scan().then(
    async () => {
      const count = (await library.list()).books.length
      console.log(`Folio Fox: ${count} ${count === 1 ? 'book' : 'books'} in ${LIBRARY_DIR}`)
    },
    error => console.error('Folio Fox: scanning the library failed', error),
  )
}

const server = createServer(async (req, res) => {
  const url = req.url ?? '/'
  if (url.startsWith('/api/')) {
    if (library) return handleApi(library, req, res, url.slice('/api/'.length), securityHeaders)
    // The app asks this to choose where to keep books: here, in the browser.
    if (url === '/api/status') {
      res.writeHead(200, { ...securityHeaders, 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' })
      return res.end(JSON.stringify({ library: false }))
    }
    return send(res, 404, 'Not found')
  }
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.setHeader('Allow', 'GET, HEAD')
    return send(res, 405, 'Method not allowed')
  }
  let pathname
  try {
    pathname = decodeURIComponent(new URL(req.url ?? '/', 'http://localhost').pathname)
  } catch {
    return send(res, 400, 'Bad request')
  }
  if (pathname === '/healthz') return send(res, 200, 'ok')
  if (pathname.endsWith('/')) pathname += 'index.html'

  const file = normalize(join(ROOT, pathname))
  if (file !== ROOT && !file.startsWith(ROOT + sep)) return send(res, 404, 'Not found')

  let info
  try {
    info = await stat(file)
  } catch {
    return send(res, 404, 'Not found')
  }
  if (!info.isFile()) return send(res, 404, 'Not found')

  const ext = extname(file).toLowerCase()
  const headers = {
    ...securityHeaders,
    'Content-Type': TYPES[ext] ?? 'application/octet-stream',
    // Vite puts content hashes in file names under /assets, so they never change.
    'Cache-Control': pathname.startsWith('/assets/') ? 'public, max-age=31536000, immutable' : 'no-cache',
    'Last-Modified': info.mtime.toUTCString(),
  }
  const gzip = COMPRESSIBLE.has(ext) && /\bgzip\b/.test(req.headers['accept-encoding'] ?? '')
  if (gzip) {
    headers['Content-Encoding'] = 'gzip'
    headers['Vary'] = 'Accept-Encoding'
  } else {
    headers['Content-Length'] = info.size
  }
  res.writeHead(200, headers)
  if (req.method === 'HEAD') return res.end()

  const stream = createReadStream(file)
  stream.on('error', () => res.destroy())
  if (gzip) stream.pipe(createGzip()).pipe(res)
  else stream.pipe(res)
})

server.listen(PORT, () =>
  console.log(`Folio Fox: serving ${ROOT} on http://0.0.0.0:${PORT}` + (LIBRARY_DIR ? `, library in ${LIBRARY_DIR}` : '')),
)

const stop = () => server.close(() => process.exit(0))
process.on('SIGTERM', stop)
process.on('SIGINT', stop)
