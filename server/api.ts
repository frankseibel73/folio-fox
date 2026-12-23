/**
 * The library's HTTP API, under /api/. The app uses it when the server has a
 * library folder (LIBRARY_DIR); see server/library.ts.
 *
 * There are no accounts: whoever can reach the server can use the library.
 * Requests that change something must carry an `X-Folio-Fox` header. Other
 * sites can't send a custom header to this origin without a CORS preflight,
 * which this server never approves, so a page elsewhere can't change the
 * library through the reader's browser.
 */
import { createReadStream } from 'node:fs'
import { stat } from 'node:fs/promises'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { isBookId, Library, LibraryError, MAX_COVER_SIZE } from './library.ts'

/** The largest book that can be uploaded; the app refuses larger ones too. */
export const MAX_UPLOAD_SIZE = 500 * 1024 * 1024
const MAX_JSON_SIZE = 256 * 1024

type Headers = Record<string, string>

async function readBody(req: IncomingMessage, max: number): Promise<Buffer> {
  const length = Number(req.headers['content-length'])
  if (length > max) throw new LibraryError(413, 'The request is too large.')
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of req as AsyncIterable<Buffer>) {
    size += chunk.length
    if (size > max) throw new LibraryError(413, 'The request is too large.')
    chunks.push(chunk)
  }
  return Buffer.concat(chunks)
}

async function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  if (!/^application\/json\b/i.test(req.headers['content-type'] ?? '')) throw new LibraryError(415, 'Send JSON.')
  try {
    const value: unknown = JSON.parse((await readBody(req, MAX_JSON_SIZE)).toString('utf8'))
    if (typeof value === 'object' && value !== null && !Array.isArray(value)) return value as Record<string, unknown>
  } catch (error) {
    if (error instanceof LibraryError) throw error
  }
  throw new LibraryError(400, 'The request is not valid JSON.')
}

/** Answers a request under /api/. `path` is what follows "/api/", with the query. */
export async function handleApi(
  library: Library,
  req: IncomingMessage,
  res: ServerResponse,
  path: string,
  headers: Headers,
): Promise<void> {
  const json = (status: number, value: unknown) => {
    res.writeHead(status, { ...headers, 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' })
    res.end(JSON.stringify(value))
  }
  const sendFile = async (file: string, type: string, cache: string) => {
    const info = await stat(file).catch(() => undefined)
    if (!info?.isFile()) throw new LibraryError(404, 'Not found.')
    res.writeHead(200, { ...headers, 'Content-Type': type, 'Content-Length': info.size, 'Cache-Control': cache })
    if (req.method === 'HEAD') return void res.end()
    const stream = createReadStream(file)
    stream.on('error', () => res.destroy())
    stream.pipe(res)
  }

  try {
    const method = req.method ?? 'GET'
    const reading = method === 'GET' || method === 'HEAD'
    if (!reading) {
      // See the note at the top: a custom header means a same-origin request.
      if (!req.headers['x-folio-fox'] || req.headers['sec-fetch-site'] === 'cross-site') {
        throw new LibraryError(403, 'This request has to come from Folio Fox.')
      }
    }
    const url = new URL(path, 'http://localhost/')
    const parts = url.pathname.split('/').filter(Boolean)
    // "books/<id>/file" becomes "books/:id/file"; the id must look like a SHA-256.
    const hasId = parts.length > 1 && (parts[0] === 'books' || parts[0] === 'positions')
    const id = hasId ? parts[1] : ''
    if (hasId && !isBookId(id)) throw new LibraryError(404, 'Not found.')
    const pattern = parts.map((part, i) => (hasId && i === 1 ? ':id' : part)).join('/')

    switch (`${method === 'HEAD' ? 'GET' : method} ${pattern}`) {
      case 'GET status':
        return json(200, { library: true })
      case 'GET books':
        return json(200, await library.list())
      case 'POST scan':
        await library.scan()
        return json(200, await library.list())
      case 'GET books/:id': {
        const book = await library.get(id)
        if (!book) throw new LibraryError(404, 'This book is not in the library.')
        return json(200, book)
      }
      case 'PATCH books/:id':
        return json(200, await library.setDetails(id, await readJson(req)))
      case 'DELETE books/:id':
        await library.remove(id)
        return json(200, { ok: true })
      case 'GET books/:id/file': {
        const file = await library.filePath(id)
        const book = await library.get(id)
        if (!file || !book) throw new LibraryError(404, 'This book is not in the library.')
        // The id is the file's hash, so a URL's content never changes.
        return await sendFile(file, book.format === 'pdf' ? 'application/pdf' : 'application/epub+zip', 'private, max-age=31536000, immutable')
      }
      case 'PUT books/:id/file': {
        const name = url.searchParams.get('name') ?? ''
        return json(200, await library.upload(id, name, req, MAX_UPLOAD_SIZE))
      }
      case 'GET books/:id/cover': {
        const cover = await library.cover(id)
        if (!cover) throw new LibraryError(404, 'This book has no cover.')
        return await sendFile(cover.path, cover.type, 'private, max-age=86400')
      }
      case 'PUT books/:id/cover': {
        const type = (req.headers['content-type'] ?? '').split(';')[0].trim().toLowerCase()
        await library.saveCover(id, type, await readBody(req, MAX_COVER_SIZE))
        return json(200, { ok: true })
      }
      case 'PUT books/:id/metadata':
        return json(200, await library.saveMetadata(id, await readJson(req)))
      case 'POST books/:id/opened':
        await library.markOpened(id, (await readJson(req)).when)
        return json(200, { ok: true })
      case 'PUT queue': {
        const body = await readJson(req)
        await library.setQueue(body.ids, body.updatedAt)
        return json(200, { ok: true })
      }
      case 'GET positions':
        return json(200, await library.positions())
      case 'GET positions/:id':
        return json(200, { position: await library.position(id) })
      case 'PUT positions/:id':
        return json(200, { saved: await library.putPosition(id, await readJson(req)) })
      case 'GET settings':
        return json(200, { settings: library.settings() })
      case 'PUT settings':
        await library.saveSettings((await readJson(req)).settings)
        return json(200, { ok: true })
      default:
        throw new LibraryError(404, 'Not found.')
    }
  } catch (error) {
    if (res.headersSent) return void res.destroy()
    if (error instanceof LibraryError) return json(error.status, { error: error.message })
    console.error('Folio Fox: API request failed', error)
    return json(500, { error: 'Something went wrong on the server.' })
  } finally {
    // Unread upload data would keep the connection busy; drop it.
    if (!req.complete) req.resume()
  }
}
