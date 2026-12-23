// A small static server for the built app (no dependencies).
//
//   node serve.mjs                       serves ./dist on port 8000
//   SITE_DIR=/srv/site PORT=8080 node serve.mjs
//
// Books never reach this server: they are read and stored in the browser.
// It only serves the app's own files, with security headers. The Content
// Security Policy is taken from index.html's <meta> tag, so there's one copy.
import { createServer } from 'node:http'
import { createReadStream } from 'node:fs'
import { readFile, stat } from 'node:fs/promises'
import { extname, join, normalize, resolve, sep } from 'node:path'
import { createGzip } from 'node:zlib'

const ROOT = resolve(process.env.SITE_DIR ?? 'dist')
const PORT = Number(process.env.PORT ?? 8000)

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

const server = createServer(async (req, res) => {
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

server.listen(PORT, () => console.log(`Folio Fox: serving ${ROOT} on http://0.0.0.0:${PORT}`))

const stop = () => server.close(() => process.exit(0))
process.on('SIGTERM', stop)
process.on('SIGINT', stop)
