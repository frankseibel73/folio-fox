/**
 * Folio Fox keeps its library in one of two places, behind the same Store
 * interface:
 *
 * - On the server, when it has a library folder (server-store.ts).
 * - Otherwise in this browser's IndexedDB (createStore, below):
 *
 *   books      one record per book: title, format, cover… (small, listed often)
 *   files      the book file itself, keyed by book id (large, read when opening)
 *   positions  the reading position, keyed by book id
 *   settings   reader preferences, under a single key
 */
import { parsePosition, type ReadingPosition } from '../reader/position.ts'

export type BookFormat = 'pdf' | 'epub'

export interface BookDetails {
  title: string
  author?: string
  authorSort?: string
}

export interface BookRecord {
  id: string
  title: string
  author?: string
  /** The first author's name for sorting, from the book (EPUB "file-as"). */
  authorSort?: string
  /** The details from the file, kept once the reader has edited them. */
  original?: BookDetails
  format: BookFormat
  fileName: string
  size: number
  /** SHA-256 of the file, to notice the same book being added twice. */
  sha256: string
  addedAt: number
  lastOpenedAt?: number
  /** Copied from the latest saved position, so the library can show it without another read. */
  progress?: number
  /** Place in the "Up next" queue, from 0; absent when the book isn't queued. */
  queue?: number
  cover?: Blob
  /** On the server: where the cover image is (a URL instead of a Blob). */
  coverUrl?: string
  /** On the server: a book found in the folder whose title, author and cover haven't been read yet. */
  metadataPending?: boolean
}

/** What is read from a book file when it is added. */
export interface BookMetadata {
  title?: string
  author?: string
  /** The first author's name for sorting, e.g. "Austen, Jane". */
  authorSort?: string
  cover?: Blob
}

/**
 * A Blob kept as plain bytes. WebKit can't store Blobs in IndexedDB in
 * private browsing (the transaction fails without saying why), so there
 * the file and cover are stored like this instead.
 */
interface StoredBytes {
  bytes: ArrayBuffer
  type: string
}
const isStoredBytes = (value: unknown): value is StoredBytes =>
  typeof value === 'object' && value !== null && (value as StoredBytes).bytes instanceof ArrayBuffer
const toBytes = async (blob: Blob): Promise<StoredBytes> => ({ bytes: await blob.arrayBuffer(), type: blob.type })
const toBlob = <T>(value: T | StoredBytes): T | Blob => (isStoredBytes(value) ? new Blob([value.bytes], { type: value.type }) : value)
const reviveBook = <T extends BookRecord | undefined>(book: T): T =>
  book && isStoredBytes(book.cover) ? { ...book, cover: toBlob(book.cover) } : book

/**
 * Whether this browser can keep Blobs in IndexedDB. Checked in a throwaway
 * database: in WebKit a refused Blob can leave its transaction unfinished,
 * which would block every later write to the same stores.
 */
export function canStoreBlobs(): Promise<boolean> {
  return new Promise(resolve => {
    const name = 'folio-fox-blob-check'
    let settled = false
    let db: IDBDatabase | undefined
    const done = (ok: boolean) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      db?.close()
      indexedDB.deleteDatabase(name)
      resolve(ok)
    }
    const timer = setTimeout(() => done(false), 3000)
    const req = indexedDB.open(name, 1)
    req.onupgradeneeded = () => req.result.createObjectStore('check')
    req.onerror = () => done(false)
    req.onsuccess = () => {
      db = req.result
      try {
        const t = db.transaction('check', 'readwrite')
        t.objectStore('check').put(new Blob(['check']), 1)
        t.oncomplete = () => done(true)
        t.onerror = t.onabort = () => done(false)
      } catch {
        done(false)
      }
    }
  })
}

export type EpubTheme = 'light' | 'dark' | 'sepia'
export type PdfZoom = 'fit-width' | 'fit-page' | number

export type LibraryGrouping = 'none' | 'author'

export interface Settings {
  epub: { fontSize: number; theme: EpubTheme }
  pdf: { zoom: PdfZoom }
  library: { group: LibraryGrouping }
}

export const FONT_SIZES = { min: 70, max: 200, step: 10 } as const
export const PDF_ZOOM = { min: 0.25, max: 5 } as const

/** The EPUB theme starts out matching the system's light or dark mode. */
const systemTheme = (): EpubTheme => (globalThis.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light')

export const defaultSettings = (): Settings => ({
  epub: { fontSize: 100, theme: systemTheme() },
  pdf: { zoom: 'fit-width' },
  library: { group: 'none' },
})

/** Fills in defaults and drops values that are out of range, so stored data can't break the reader. */
export function parseSettings(value: unknown): Settings {
  const settings = defaultSettings()
  if (typeof value !== 'object' || value === null) return settings
  const { epub, pdf, library } = value as Partial<Record<keyof Settings, Record<string, unknown>>>
  if (library && (library.group === 'none' || library.group === 'author')) settings.library.group = library.group
  if (epub) {
    const size = epub.fontSize
    if (typeof size === 'number' && size >= FONT_SIZES.min && size <= FONT_SIZES.max) settings.epub.fontSize = Math.round(size)
    if (epub.theme === 'light' || epub.theme === 'dark' || epub.theme === 'sepia') settings.epub.theme = epub.theme
  }
  if (pdf) {
    const zoom = pdf.zoom
    if (zoom === 'fit-width' || zoom === 'fit-page') settings.pdf.zoom = zoom
    else if (typeof zoom === 'number' && zoom >= PDF_ZOOM.min && zoom <= PDF_ZOOM.max) settings.pdf.zoom = zoom
  }
  return settings
}

const VERSION = 1
const SETTINGS_KEY = 'settings'
/** In the settings store: when the Up next queue last changed. */
const QUEUE_KEY = 'queue'

const request = <T>(req: IDBRequest<T>) =>
  new Promise<T>((resolve, reject) => {
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  })

const finished = (tx: IDBTransaction) =>
  new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve()
    // The failing request has the error; the transaction gets it only once it aborts.
    tx.onerror = event =>
      reject((event.target as IDBRequest | null)?.error ?? tx.error ?? new DOMException('The transaction failed', 'UnknownError'))
    tx.onabort = () => reject(tx.error ?? new DOMException('The transaction was aborted', 'AbortError'))
  })

function open(name: string): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(name, VERSION)
    req.onupgradeneeded = () => {
      const db = req.result
      const books = db.createObjectStore('books', { keyPath: 'id' })
      books.createIndex('sha256', 'sha256', { unique: true })
      db.createObjectStore('files')
      db.createObjectStore('positions', { keyPath: 'bookId' })
      db.createObjectStore('settings')
    }
    req.onsuccess = () => {
      const db = req.result
      // Another tab is upgrading the database: step aside rather than block it.
      db.onversionchange = () => db.close()
      resolve(db)
    }
    req.onerror = () => reject(req.error)
    req.onblocked = () => reject(new DOMException('Close other Folio Fox tabs and reload.', 'InvalidStateError'))
  })
}

export interface PositionRecord {
  bookId: string
  /** Null when the progress was cleared. */
  position: ReadingPosition | null
  updatedAt: number
}

export interface Store {
  /** Where the library is kept. */
  readonly kind: 'browser' | 'server'
  /**
   * Adds a book. The server store keys books by the file's SHA-256, so
   * there the book's id is the same as its sha256 (whatever `book.id` was).
   */
  addBook(book: BookRecord, file: Blob): Promise<void>
  listBooks(): Promise<BookRecord[]>
  getBook(id: string): Promise<BookRecord | undefined>
  findBySha256(sha256: string): Promise<BookRecord | undefined>
  getFile(id: string): Promise<Blob | undefined>
  markOpened(id: string, when?: number): Promise<void>
  removeBook(id: string): Promise<void>
  /**
   * Forgets the reading position, so the book opens at the start again. It
   * leaves a dated "cleared" record, so a merge from an older export won't
   * bring the position back.
   */
  clearPosition(bookId: string, when?: number): Promise<void>
  /**
   * Changes a book's title and author, keeping the file's own details so
   * 'reset' can bring them back. Returns the updated book.
   */
  updateDetails(bookId: string, details: { title: string; author?: string } | 'reset'): Promise<BookRecord | undefined>
  /**
   * Sets the "Up next" queue to these books, in this order. Books not listed
   * leave the queue; ids of books that no longer exist are ignored. `when`
   * records when the queue changed (now, or an imported queue's time).
   */
  setQueue(bookIds: string[], when?: number): Promise<void>
  /** When the queue last changed, or 0 if it never has. */
  getQueueUpdatedAt(): Promise<number>
  /** Every saved position (null where it was cleared), with when it was saved. */
  listPositions(): Promise<PositionRecord[]>
  /**
   * Takes a position (or a clear) from elsewhere if it is newer than the one
   * stored. Returns true if it was taken.
   */
  mergePosition(bookId: string, position: ReadingPosition | null, updatedAt: number): Promise<boolean>
  getPosition(bookId: string): Promise<ReadingPosition | null>
  savePosition(bookId: string, position: ReadingPosition, when?: number): Promise<void>
  getSettings(): Promise<Settings>
  saveSettings(settings: Settings): Promise<void>
  /** Server only: looks in the library folder again for added, moved and removed files. */
  refresh?(): Promise<void>
  /** Server only: saves what was read from a book found in the folder (see metadataPending). */
  saveMetadata?(bookId: string, metadata: BookMetadata): Promise<void>
  close(): Promise<void>
}

interface StoredPosition {
  bookId: string
  position?: unknown
  updatedAt?: unknown
}

const updatedAt = (record: { updatedAt?: unknown }) =>
  typeof record.updatedAt === 'number' && Number.isFinite(record.updatedAt) ? record.updatedAt : 0

/** Leaves out properties set to undefined, so a stored record has no empty fields. */
function stripUndefined<T extends object>(value: T): T {
  return Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined)) as T
}

/**
 * The book with new details, or with the file's own details back ('reset').
 * The file's details are kept in `original` while they differ.
 */
export function withDetails(book: BookRecord, details: { title: string; author?: string } | 'reset'): BookRecord {
  const { original, title, author, authorSort, ...rest } = book
  const from: BookDetails = original ?? { title, author, authorSort }
  const next: BookDetails =
    details === 'reset'
      ? from
      : {
          title: details.title,
          author: details.author || undefined,
          // The file's sort name only fits the file's author.
          authorSort: details.author === from.author ? from.authorSort : undefined,
        }
  const same = next.title === from.title && next.author === from.author
  return stripUndefined({ ...rest, ...next, original: same ? undefined : from })
}

/** The book record with its progress set from a position, or removed for null. */
function withProgress(book: BookRecord, position: ReadingPosition | null): BookRecord {
  const { progress: _, ...rest } = book
  return position ? { ...rest, progress: position.fraction } : rest
}

export function createStore(name = 'folio-fox'): Store {
  let db: Promise<IDBDatabase> | undefined
  const connection = () => (db ??= open(name).catch(error => {
    db = undefined
    throw error
  }))

  const tx = async (stores: string[], mode: IDBTransactionMode) => (await connection()).transaction(stores, mode)
  let blobs: Promise<boolean> | undefined

  return {
    kind: 'browser',

    async addBook(book, file) {
      blobs ??= canStoreBlobs()
      const [record, data] = (await blobs)
        ? [book, file]
        : [{ ...book, cover: book.cover && (await toBytes(book.cover)) }, await toBytes(file)]
      const t = await tx(['books', 'files'], 'readwrite')
      t.objectStore('books').add(record)
      t.objectStore('files').put(data, book.id)
      await finished(t)
    },

    async listBooks() {
      const t = await tx(['books'], 'readonly')
      const books = (await request(t.objectStore('books').getAll() as IDBRequest<BookRecord[]>)).map(reviveBook)
      // Most recently read (or added) first.
      return books.sort((a, b) => (b.lastOpenedAt ?? b.addedAt) - (a.lastOpenedAt ?? a.addedAt))
    },

    async getBook(id) {
      const t = await tx(['books'], 'readonly')
      return reviveBook(await request(t.objectStore('books').get(id) as IDBRequest<BookRecord | undefined>))
    },

    async findBySha256(sha256) {
      const t = await tx(['books'], 'readonly')
      return reviveBook(await request(t.objectStore('books').index('sha256').get(sha256) as IDBRequest<BookRecord | undefined>))
    },

    async getFile(id) {
      const t = await tx(['files'], 'readonly')
      return toBlob(await request(t.objectStore('files').get(id) as IDBRequest<Blob | StoredBytes | undefined>))
    },

    async markOpened(id, when = Date.now()) {
      const t = await tx(['books'], 'readwrite')
      const books = t.objectStore('books')
      const book = await request(books.get(id) as IDBRequest<BookRecord | undefined>)
      if (book) books.put({ ...book, lastOpenedAt: when })
      await finished(t)
    },

    async clearPosition(bookId, when = Date.now()) {
      const t = await tx(['books', 'positions'], 'readwrite')
      const books = t.objectStore('books')
      const book = await request(books.get(bookId) as IDBRequest<BookRecord | undefined>)
      if (book) {
        t.objectStore('positions').put({ bookId, position: null, updatedAt: when })
        books.put(withProgress(book, null))
      }
      await finished(t)
    },

    async updateDetails(bookId, details) {
      const t = await tx(['books'], 'readwrite')
      const books = t.objectStore('books')
      const book = await request(books.get(bookId) as IDBRequest<BookRecord | undefined>)
      let updated: BookRecord | undefined
      if (book) {
        updated = withDetails(book, details)
        books.put(updated)
      }
      await finished(t)
      return reviveBook(updated)
    },

    async getQueueUpdatedAt() {
      const t = await tx(['settings'], 'readonly')
      const record = await request(t.objectStore('settings').get(QUEUE_KEY) as IDBRequest<{ updatedAt?: unknown } | undefined>)
      return record ? updatedAt(record) : 0
    },

    async setQueue(bookIds, when = Date.now()) {
      const t = await tx(['books', 'settings'], 'readwrite')
      t.objectStore('settings').put({ updatedAt: when }, QUEUE_KEY)
      const books = t.objectStore('books')
      const order = new Map<string, number>()
      for (const id of bookIds) if (!order.has(id)) order.set(id, order.size)
      for (const book of await request(books.getAll() as IDBRequest<BookRecord[]>)) {
        const place = order.get(book.id)
        if (place === book.queue) continue
        const { queue: _, ...rest } = book
        books.put(place === undefined ? rest : { ...rest, queue: place })
      }
      await finished(t)
    },

    async listPositions() {
      const t = await tx(['positions'], 'readonly')
      const records = await request(t.objectStore('positions').getAll() as IDBRequest<StoredPosition[]>)
      return records.map(r => ({ bookId: r.bookId, position: parsePosition(r.position), updatedAt: updatedAt(r) }))
    },

    async mergePosition(bookId, position, when) {
      const t = await tx(['books', 'positions'], 'readwrite')
      const books = t.objectStore('books')
      const positions = t.objectStore('positions')
      const book = await request(books.get(bookId) as IDBRequest<BookRecord | undefined>)
      const current = await request(positions.get(bookId) as IDBRequest<StoredPosition | undefined>)
      const newer = Number.isFinite(when) && (!current || when > updatedAt(current))
      if (book && newer) {
        positions.put({ bookId, position, updatedAt: when })
        books.put(withProgress(book, position))
      }
      await finished(t)
      return Boolean(book && newer)
    },

    async removeBook(id) {
      const t = await tx(['books', 'files', 'positions'], 'readwrite')
      t.objectStore('books').delete(id)
      t.objectStore('files').delete(id)
      t.objectStore('positions').delete(id)
      await finished(t)
    },

    async getPosition(bookId) {
      const t = await tx(['positions'], 'readonly')
      const record = await request(t.objectStore('positions').get(bookId) as IDBRequest<{ position?: unknown } | undefined>)
      return parsePosition(record?.position)
    },

    async savePosition(bookId, position, when = Date.now()) {
      const t = await tx(['books', 'positions'], 'readwrite')
      const books = t.objectStore('books')
      const book = await request(books.get(bookId) as IDBRequest<BookRecord | undefined>)
      // Don't save a position for a book that was removed meanwhile (e.g. in another tab).
      if (book) {
        t.objectStore('positions').put({ bookId, position, updatedAt: when })
        books.put({ ...book, progress: position.fraction })
      }
      await finished(t)
    },

    async getSettings() {
      const t = await tx(['settings'], 'readonly')
      return parseSettings(await request(t.objectStore('settings').get(SETTINGS_KEY)))
    },

    async saveSettings(settings) {
      const t = await tx(['settings'], 'readwrite')
      t.objectStore('settings').put(parseSettings(settings), SETTINGS_KEY)
      await finished(t)
    },

    async close() {
      if (db) (await db).close()
      db = undefined
    },
  }
}
