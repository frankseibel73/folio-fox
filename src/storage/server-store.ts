/**
 * The library on the server: the books in its library folder, with
 * positions, Up next and settings kept there too (server/library.ts). Used
 * instead of IndexedDB when the server has a library (see openStore).
 *
 * Book ids are the files' SHA-256. Paths are relative to the page, so the app
 * also works under a sub-path such as /folio-fox/.
 */
import { BookError } from '../errors.ts'
import { parsePosition, type ReadingPosition } from '../reader/position.ts'
import { createStore, parseSettings, withDetails, type BookRecord, type Store } from './db.ts'

/** A request to the server failed. */
export class ServerError extends Error {
  readonly status: number
  constructor(status: number, message: string) {
    super(message)
    this.name = 'ServerError'
    this.status = status
  }
}

export function createServerStore(base = 'api/'): Store {
  const url = (path: string) => new URL(path, new URL(base, globalThis.location?.href)).href

  async function call(path: string, init: RequestInit = {}): Promise<Response> {
    const changes = init.method && init.method !== 'GET'
    let response: Response
    try {
      response = await fetch(url(path), {
        ...init,
        cache: 'no-store',
        // Marks the request as Folio Fox's own (see server/api.ts).
        headers: changes ? { 'X-Folio-Fox': '1', ...init.headers } : init.headers,
      })
    } catch (error) {
      throw new ServerError(0, `The server could not be reached. ${error instanceof Error ? error.message : ''}`.trim())
    }
    if (!response.ok) {
      const body = (await response.json().catch(() => ({}))) as { error?: unknown }
      throw new ServerError(response.status, typeof body.error === 'string' ? body.error : `The server answered ${response.status}.`)
    }
    return response
  }
  /** Sends a request whose answer isn't needed, reading it to the end so the request completes. */
  const run = async (path: string, init: RequestInit) => void (await (await call(path, init)).arrayBuffer())
  const get = async <T>(path: string): Promise<T> => (await call(path)).json() as Promise<T>
  const send = async <T>(method: string, path: string, body: unknown, keepalive = false): Promise<T> =>
    (await call(path, { method, keepalive, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })).json() as Promise<T>
  /** Null on 404, for lookups of books that may be gone. */
  const orNull = async <T>(request: Promise<T>): Promise<T | null> => {
    try {
      return await request
    } catch (error) {
      if (error instanceof ServerError && error.status === 404) return null
      throw error
    }
  }

  /** Cover URLs from the server are relative to the API. */
  const revive = (book: BookRecord): BookRecord => (book.coverUrl ? { ...book, coverUrl: url(book.coverUrl) } : book)
  const book = (id: string) => `books/${encodeURIComponent(id)}`
  const position = (id: string) => `positions/${encodeURIComponent(id)}`

  return {
    kind: 'server',

    async addBook(record, file) {
      if (file.size > 0 && record.sha256) {
        try {
          await run(`${book(record.sha256)}/file?name=${encodeURIComponent(record.fileName)}`, {
            method: 'PUT',
            headers: { 'Content-Type': file.type || 'application/octet-stream' },
            body: file,
          })
        } catch (error) {
          if (error instanceof ServerError && error.status === 413) {
            throw new BookError('too-large', 'The file is too large to upload. Copy it into the library folder on the server instead.')
          }
          const reason = error instanceof ServerError ? error.message : ''
          throw new BookError('storage', `The server could not save the book. ${reason}`.trim(), { cause: error })
        }
      }
      await this.saveMetadata!(record.sha256, {
        title: record.title,
        author: record.author,
        authorSort: record.authorSort,
        cover: record.cover,
      })
    },

    async listBooks() {
      return (await get<{ books: BookRecord[] }>('books')).books.map(revive)
    },

    async refresh() {
      await run('scan', { method: 'POST' })
    },

    async getBook(id) {
      const found = await orNull(get<BookRecord>(book(id)))
      return found ? revive(found) : undefined
    },

    async findBySha256(sha256) {
      // From the list, not books/<id>: a new book's 404 would show as an error in the browser's console.
      return (await this.listBooks()).find(book => book.sha256 === sha256)
    },

    async getFile(id) {
      const response = await orNull(call(`${book(id)}/file`))
      return response ? response.blob() : undefined
    },

    async markOpened(id, when = Date.now()) {
      await orNull(send('POST', `${book(id)}/opened`, { when }))
    },

    async removeBook(id) {
      await run(book(id), { method: 'DELETE' })
    },

    async clearPosition(bookId, when = Date.now()) {
      await orNull(send('PUT', position(bookId), { position: null, updatedAt: when }))
    },

    async updateDetails(bookId, details) {
      const current = await this.getBook(bookId)
      if (!current) return undefined
      const next = withDetails(current, details)
      const saved = await orNull(
        send<BookRecord>('PATCH', book(bookId), { title: next.title, author: next.author, authorSort: next.authorSort, original: next.original }),
      )
      return saved ? revive(saved) : undefined
    },

    async setQueue(bookIds, when = Date.now()) {
      await send('PUT', 'queue', { ids: bookIds, updatedAt: when })
    },

    async getQueueUpdatedAt() {
      return (await get<{ queueUpdatedAt: number }>('books')).queueUpdatedAt
    },

    async listPositions() {
      const records = await get<{ bookId: string; position: unknown; updatedAt: number }[]>('positions')
      return records.map(r => ({ bookId: r.bookId, position: parsePosition(r.position), updatedAt: r.updatedAt }))
    },

    async mergePosition(bookId, value, updatedAt) {
      const result = await orNull(send<{ saved: boolean }>('PUT', position(bookId), { position: value, updatedAt, merge: true }))
      return result?.saved ?? false
    },

    async getPosition(bookId) {
      const result = await orNull(get<{ position: unknown }>(position(bookId)))
      return parsePosition(result?.position)
    },

    async savePosition(bookId, value: ReadingPosition, when = Date.now()) {
      // keepalive lets the last save finish when the tab is closing.
      await orNull(send('PUT', position(bookId), { position: value, updatedAt: when }, true))
    },

    async getSettings() {
      return parseSettings((await get<{ settings: unknown }>('settings')).settings)
    },

    async saveSettings(settings) {
      await send('PUT', 'settings', { settings: parseSettings(settings) })
    },

    async saveMetadata(bookId, metadata) {
      await send('PUT', `${book(bookId)}/metadata`, { title: metadata.title, author: metadata.author, authorSort: metadata.authorSort })
      if (metadata.cover) {
        try {
          await run(`${book(bookId)}/cover`, { method: 'PUT', headers: { 'Content-Type': metadata.cover.type }, body: metadata.cover })
        } catch (error) {
          // The book is fine without its cover.
          console.warn('Could not save the cover', error)
        }
      }
    },

    async close() {},
  }
}

/**
 * The server's library if it has one, or else this browser's IndexedDB.
 * Throws if the server answers with an error (it is there, but failing),
 * rather than quietly showing an empty browser library.
 */
export async function openStore(base = 'api/'): Promise<Store> {
  let response: Response
  try {
    response = await fetch(new URL('status', new URL(base, location.href)), { cache: 'no-store' })
  } catch {
    return createStore()
  }
  // A static host (or the dev server) answers 404, or the page itself.
  if (response.status === 404 || !/^application\/json/.test(response.headers.get('content-type') ?? '')) return createStore()
  if (!response.ok) throw new ServerError(response.status, `The server answered ${response.status}.`)
  const status = (await response.json().catch(() => ({}))) as { library?: unknown }
  return status.library === true ? createServerStore(base) : createStore()
}
