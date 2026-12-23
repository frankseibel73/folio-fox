/**
 * The library on the server: every EPUB and PDF in a folder and its
 * subfolders, plus what Folio Fox knows about them.
 *
 * The books are the files in the folder. Everything else (titles and covers
 * read from the books, edited details, reading positions, Up next, settings)
 * is kept in `.folio-fox/` inside that folder:
 *
 *   .folio-fox/state.json   books, positions, the queue and settings
 *   .folio-fox/covers/<id>  cover images
 *   .folio-fox/tmp/         uploads while they arrive
 *
 * A book's id is its file's SHA-256, so renaming a file or moving it to
 * another subfolder keeps its progress. Folders and files whose names start
 * with a dot are skipped.
 *
 * Runs in Node directly (type stripping), so it shares code with the app.
 */
import { createHash, randomUUID } from 'node:crypto'
import { createReadStream, createWriteStream } from 'node:fs'
import { mkdir, open, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { Transform, type Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { detectFormat, titleFromFileName } from '../src/library/detect.ts'
import { parsePosition, type ReadingPosition } from '../src/reader/position.ts'

export type Format = 'pdf' | 'epub'

export interface Details {
  title: string
  author?: string
  authorSort?: string
}

/** A book as the app sees it: the same fields as its BookRecord. */
export interface Book extends Details {
  id: string
  original?: Details
  format: Format
  fileName: string
  size: number
  sha256: string
  addedAt: number
  lastOpenedAt?: number
  progress?: number
  queue?: number
  /** Where to fetch the cover, relative to the API. */
  coverUrl?: string
  /** True until the app has read the title, author and cover from the file. */
  metadataPending?: boolean
}

interface BookState extends Details {
  original?: Details
  format: Format
  addedAt: number
  lastOpenedAt?: number
  progress?: number
  queue?: number
  /** The cover's MIME type, when there is one. */
  cover?: string
  metadataPending?: boolean
  /** Removed in the app. The file stays in the folder; hidden books aren't listed. */
  hidden?: boolean
}

/** What a scan learnt about a file, so it isn't read again until it changes. */
interface FileState {
  size: number
  mtimeMs: number
  /** Null for a file that isn't an EPUB or PDF after all. */
  sha256: string | null
  format: Format | null
}

interface PositionState {
  position: ReadingPosition | null
  updatedAt: number
}

interface State {
  version: 1
  books: Record<string, BookState>
  files: Record<string, FileState>
  positions: Record<string, PositionState>
  queueUpdatedAt: number
  settings?: unknown
}

/** An error the API turns into this HTTP status and message. */
export class LibraryError extends Error {
  readonly status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

export const isBookId = (id: string) => /^[0-9a-f]{64}$/.test(id)

const COVER_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp'])
export const MAX_COVER_SIZE = 5 * 1024 * 1024
const BOOK_NAME = /\.(epub|pdf)$/i

const emptyState = (): State => ({ version: 1, books: {}, files: {}, positions: {}, queueUpdatedAt: 0 })

/** Text from the app, trimmed and shortened; undefined if empty or not a string. */
function text(value: unknown, max: number): string | undefined {
  if (typeof value !== 'string') return undefined
  const clean = value.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim()
  return clean ? clean.slice(0, max) : undefined
}

function details(value: unknown): Details | undefined {
  if (typeof value !== 'object' || value === null) return undefined
  const v = value as Record<string, unknown>
  const title = text(v.title, 300)
  if (!title) return undefined
  return stripUndefined({ title, author: text(v.author, 200), authorSort: text(v.authorSort, 200) })
}

const time = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined)

function stripUndefined<T extends object>(value: T): T {
  return Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined)) as T
}

async function sha256Of(path: string): Promise<string> {
  const hash = createHash('sha256')
  await pipeline(createReadStream(path), hash)
  return hash.digest('hex')
}

/** The format from the file's first bytes (the same check as in the app), or null. */
async function formatOf(path: string, name: string): Promise<Format | null> {
  const handle = await open(path, 'r')
  try {
    const head = Buffer.alloc(1024)
    const { bytesRead } = await handle.read(head, 0, head.length, 0)
    if (bytesRead === 0) return null
    return await detectFormat(new Blob([head.subarray(0, bytesRead)]), name)
  } catch {
    return null
  } finally {
    await handle.close()
  }
}

/** Paths of the EPUB and PDF files under the folder, with `/` between parts, relative to it. */
async function findBooks(root: string, rel = ''): Promise<string[]> {
  let entries
  try {
    entries = await readdir(rel ? join(root, ...rel.split('/')) : root, { withFileTypes: true })
  } catch (error) {
    console.warn(`Folio Fox: could not read the folder ${rel || '.'}`, error)
    return []
  }
  const found: string[] = []
  for (const entry of entries) {
    if (entry.name.startsWith('.')) continue
    const path = rel ? `${rel}/${entry.name}` : entry.name
    if (entry.isDirectory()) found.push(...(await findBooks(root, path)))
    // Links to files count; links to folders are skipped, as they could loop.
    else if ((entry.isFile() || entry.isSymbolicLink()) && BOOK_NAME.test(entry.name)) found.push(path)
  }
  return found
}

/** A file name for an upload: no folders, no odd characters, the right extension. */
export function safeFileName(name: string, format: Format): string {
  const base = basename(name.replace(/\\/g, '/'))
    .replace(/[\u0000-\u001f\u007f<>:"/\\|?*]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^\.+/, '')
    .slice(0, 150)
  const stem = base.replace(BOOK_NAME, '').trim() || 'Untitled'
  return `${stem}.${format}`
}

export class Library {
  readonly root: string
  readonly #dir: string
  #state: State
  /** Where each book's file is: SHA-256 → path relative to the root. From the last scan. */
  #paths = new Map<string, string>()
  #lock: Promise<unknown> = Promise.resolve()
  #scanning: Promise<void> | undefined
  /** Files uploaded while a scan runs, which that scan may have missed. */
  #uploaded = new Set<string>()
  #scanned: Promise<void> | undefined

  private constructor(root: string, state: State) {
    this.root = root
    this.#dir = join(root, '.folio-fox')
    this.#state = state
  }

  static async open(root: string): Promise<Library> {
    const dir = join(root, '.folio-fox')
    await mkdir(join(dir, 'covers'), { recursive: true })
    await rm(join(dir, 'tmp'), { recursive: true, force: true })
    await mkdir(join(dir, 'tmp'), { recursive: true })
    let state = emptyState()
    const file = join(dir, 'state.json')
    try {
      const parsed = JSON.parse(await readFile(file, 'utf8')) as Partial<State>
      if (parsed?.version !== 1) throw new Error(`unknown version ${String(parsed?.version)}`)
      state = { ...emptyState(), ...parsed }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        // Keep the unreadable file for a person to look at, and start afresh.
        const kept = `${file}.unreadable-${Date.now()}`
        console.error(`Folio Fox: ${file} could not be read; it was moved to ${kept}`, error)
        await rename(file, kept).catch(() => {})
      }
    }
    return new Library(root, state)
  }

  /** Runs changes to the state one at a time, and saves after each. */
  #change<T>(fn: (state: State) => T | Promise<T>): Promise<T> {
    const run = this.#lock.then(async () => {
      const result = await fn(this.#state)
      await this.#save()
      return result
    })
    this.#lock = run.catch(() => {})
    return run
  }

  async #save() {
    const file = join(this.#dir, 'state.json')
    const tmp = `${file}.tmp`
    await writeFile(tmp, JSON.stringify(this.#state))
    await rename(tmp, file)
  }

  /**
   * Looks through the folder for added, changed, moved and removed files.
   * Only new or changed files are read (to fingerprint them). Calls made
   * while a scan runs share it.
   */
  scan(): Promise<void> {
    this.#scanning ??= this.#scan().finally(() => (this.#scanning = undefined))
    this.#scanned ??= this.#scanning
    return this.#scanning
  }

  /** Waits for the first scan, starting it if needed. */
  #ready(): Promise<void> {
    return this.#scanned ?? this.scan()
  }

  async #scan() {
    this.#uploaded.clear()
    const known = this.#state.files
    const files: Record<string, FileState> = {}
    for (const path of (await findBooks(this.root)).sort()) {
      const abs = join(this.root, ...path.split('/'))
      try {
        const info = await stat(abs)
        if (!info.isFile()) continue
        const cached = known[path]
        if (cached && cached.size === info.size && cached.mtimeMs === info.mtimeMs) {
          files[path] = cached
          continue
        }
        const format = await formatOf(abs, path)
        files[path] = { size: info.size, mtimeMs: info.mtimeMs, format, sha256: format && (await sha256Of(abs)) }
      } catch (error) {
        // Removed while scanning, or unreadable: leave it out this time.
        console.warn(`Folio Fox: could not read ${path}`, error)
      }
    }

    await this.#change(state => {
      const now = Date.now()
      for (const path of this.#uploaded) files[path] ??= state.files[path]
      const paths = new Map<string, string>()
      for (const [path, file] of Object.entries(files)) {
        if (!file.sha256 || !file.format || paths.has(file.sha256)) continue
        paths.set(file.sha256, path)
        state.books[file.sha256] ??= {
          title: titleFromFileName(path),
          format: file.format,
          addedAt: now,
          metadataPending: true,
        }
      }
      state.files = files
      this.#paths = paths
    })
  }

  #toBook(id: string, book: BookState): Book {
    const path = this.#paths.get(id) ?? ''
    const { cover, hidden: _, ...rest } = book
    return stripUndefined({
      ...rest,
      id,
      sha256: id,
      fileName: path.slice(path.lastIndexOf('/') + 1),
      size: this.#state.files[path]?.size ?? 0,
      coverUrl: cover ? `books/${id}/cover` : undefined,
    })
  }

  /** The visible book with this id: its file is in the folder and it wasn't removed. */
  #visible(id: string): BookState | undefined {
    const book = this.#state.books[id]
    return book && !book.hidden && this.#paths.has(id) ? book : undefined
  }

  #require(id: string): BookState {
    const book = this.#visible(id)
    if (!book) throw new LibraryError(404, 'This book is not in the library.')
    return book
  }

  /** The books in the folder, most recently read (or added) first. */
  async list(): Promise<{ books: Book[]; queueUpdatedAt: number }> {
    await this.#ready()
    const books = [...this.#paths.keys()]
      .flatMap(id => {
        const book = this.#visible(id)
        return book ? [this.#toBook(id, book)] : []
      })
      .sort((a, b) => (b.lastOpenedAt ?? b.addedAt) - (a.lastOpenedAt ?? a.addedAt) || a.title.localeCompare(b.title))
    return { books, queueUpdatedAt: this.#state.queueUpdatedAt }
  }

  async get(id: string): Promise<Book | undefined> {
    await this.#ready()
    const book = this.#visible(id)
    return book && this.#toBook(id, book)
  }

  /** The book file's absolute path, for sending it. */
  async filePath(id: string): Promise<string | undefined> {
    await this.#ready()
    const path = this.#visible(id) && this.#paths.get(id)
    return path ? join(this.root, ...path.split('/')) : undefined
  }

  async cover(id: string): Promise<{ path: string; type: string } | undefined> {
    await this.#ready()
    const type = this.#visible(id)?.cover
    return type ? { path: join(this.#dir, 'covers', id), type } : undefined
  }

  /**
   * Adds a book uploaded from the app, saved in the top of the folder. The
   * body must hash to `id`. If the folder already has the file (or the book
   * was removed in the app), nothing is written and the book is shown again.
   */
  async upload(id: string, name: string, body: Readable, maxSize: number): Promise<Book> {
    await this.#ready()
    const tmp = join(this.#dir, 'tmp', randomUUID())
    try {
      const hash = createHash('sha256')
      let size = 0
      const count = new Transform({
        transform(chunk: Buffer, _encoding, done) {
          size += chunk.length
          if (size > maxSize) return done(new LibraryError(413, 'The file is too large.'))
          hash.update(chunk)
          done(null, chunk)
        },
      })
      await pipeline(body, count, createWriteStream(tmp))
      if (size === 0) throw new LibraryError(400, 'The file is empty.')
      if (hash.digest('hex') !== id) throw new LibraryError(400, 'The file does not match its fingerprint.')
      const format = await formatOf(tmp, name)
      if (!format) throw new LibraryError(415, 'This is not an EPUB or PDF file.')

      return await this.#change(async state => {
        if (!this.#paths.has(id)) {
          const fileName = await this.#freeName(safeFileName(name, format))
          await rename(tmp, join(this.root, fileName))
          const info = await stat(join(this.root, fileName))
          state.files[fileName] = { size: info.size, mtimeMs: info.mtimeMs, sha256: id, format }
          this.#paths.set(id, fileName)
          this.#uploaded.add(fileName)
        }
        const book = state.books[id]
        if (book) delete book.hidden
        else state.books[id] = { title: titleFromFileName(name), format, addedAt: Date.now(), metadataPending: true }
        return this.#toBook(id, state.books[id])
      })
    } finally {
      await rm(tmp, { force: true })
    }
  }

  /** "Name.epub", or "Name (2).epub" and so on if that's taken. */
  async #freeName(name: string): Promise<string> {
    const dot = name.lastIndexOf('.')
    for (let n = 1; ; n++) {
      const candidate = n === 1 ? name : `${name.slice(0, dot)} (${n})${name.slice(dot)}`
      try {
        await stat(join(this.root, candidate))
      } catch {
        return candidate
      }
    }
  }

  /**
   * Saves the title, author and cover the app read from the file. If the
   * details were edited meanwhile, the edit stays and these become the
   * book's own details behind it.
   */
  async saveMetadata(id: string, value: unknown): Promise<Book> {
    await this.#ready()
    return this.#change(() => {
      const book = this.#require(id)
      const found = details(value)
      if (found) {
        if (book.original) book.original = found
        else {
          book.title = found.title
          if (found.author) book.author = found.author
          else delete book.author
          if (found.authorSort) book.authorSort = found.authorSort
          else delete book.authorSort
        }
      }
      delete book.metadataPending
      return this.#toBook(id, book)
    })
  }

  async saveCover(id: string, type: string, data: Buffer): Promise<void> {
    await this.#ready()
    if (!COVER_TYPES.has(type)) throw new LibraryError(415, 'Covers must be JPEG, PNG or WebP images.')
    if (data.length === 0 || data.length > MAX_COVER_SIZE) throw new LibraryError(413, 'The cover is too large.')
    await this.#change(async () => {
      const book = this.#require(id)
      await writeFile(join(this.#dir, 'covers', id), data)
      book.cover = type
    })
  }

  /** Sets the book's details as the app worked them out (an edit, or a reset). */
  async setDetails(id: string, value: unknown): Promise<Book> {
    await this.#ready()
    const next = details(value)
    if (!next) throw new LibraryError(400, 'A book needs a title.')
    const original = details((value as { original?: unknown }).original)
    return this.#change(state => {
      const book = this.#require(id)
      const { title: _t, author: _a, authorSort: _s, original: _o, ...rest } = book
      state.books[id] = stripUndefined({ ...rest, ...next, original })
      return this.#toBook(id, state.books[id])
    })
  }

  async markOpened(id: string, when: unknown): Promise<void> {
    await this.#ready()
    await this.#change(() => {
      this.#require(id).lastOpenedAt = time(when) ?? Date.now()
    })
  }

  /**
   * Removes the book from the app: it isn't listed, and its position and
   * place in Up next are forgotten. The file stays in the folder.
   */
  async remove(id: string): Promise<void> {
    await this.#ready()
    await this.#change(state => {
      const book = state.books[id]
      if (!book) return
      book.hidden = true
      delete book.queue
      delete book.progress
      delete state.positions[id]
    })
  }

  async setQueue(ids: unknown, when: unknown): Promise<void> {
    await this.#ready()
    if (!Array.isArray(ids) || ids.length > 10_000) throw new LibraryError(400, 'The queue must be a list of book ids.')
    await this.#change(state => {
      state.queueUpdatedAt = time(when) ?? Date.now()
      const order = new Map<string, number>()
      for (const id of ids) if (typeof id === 'string' && this.#visible(id) && !order.has(id)) order.set(id, order.size)
      for (const [id, book] of Object.entries(state.books)) {
        const place = order.get(id)
        if (place === undefined) delete book.queue
        else book.queue = place
      }
    })
  }

  async positions(): Promise<{ bookId: string; position: ReadingPosition | null; updatedAt: number }[]> {
    await this.#ready()
    return Object.entries(this.#state.positions)
      .filter(([id]) => this.#visible(id))
      .map(([bookId, p]) => ({ bookId, ...p }))
  }

  async position(id: string): Promise<ReadingPosition | null> {
    await this.#ready()
    return (this.#visible(id) && this.#state.positions[id]?.position) || null
  }

  /**
   * Saves a position, or a clear (null). With `merge`, only if it is newer
   * than the one stored. Returns whether it was saved.
   */
  async putPosition(id: string, value: { position?: unknown; updatedAt?: unknown; merge?: unknown }): Promise<boolean> {
    await this.#ready()
    const position = value.position === null ? null : parsePosition(value.position)
    if (value.position !== null && !position) throw new LibraryError(400, 'This is not a reading position.')
    const updatedAt = time(value.updatedAt)
    if (updatedAt === undefined) throw new LibraryError(400, 'The position needs a time.')
    return this.#change(state => {
      const book = this.#visible(id)
      if (!book) return false
      const current = state.positions[id]
      if (value.merge === true && current && updatedAt <= current.updatedAt) return false
      state.positions[id] = { position, updatedAt }
      if (position) book.progress = position.fraction
      else delete book.progress
      return true
    })
  }

  settings(): unknown {
    return this.#state.settings ?? null
  }

  async saveSettings(settings: unknown): Promise<void> {
    if (typeof settings !== 'object' || settings === null) throw new LibraryError(400, 'Settings must be an object.')
    await this.#change(state => {
      state.settings = settings
    })
  }
}
