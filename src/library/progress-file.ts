/**
 * Exporting reading progress and the Up next queue to a file, and merging it
 * back in: in this browser after clearing its data, or in another browser or
 * on another device. Books are matched by their file's SHA-256, which is the
 * same wherever the same file was added. For each position, and for the
 * queue as a whole, the newer one wins.
 *
 * An imported file is untrusted: it is size-limited, every entry is checked,
 * and anything malformed is skipped.
 */
import { parsePosition, type ReadingPosition } from '../reader/position.ts'
import type { BookFormat, BookRecord, Store } from '../storage/db.ts'
import { upNext } from './shelf.ts'

export const PROGRESS_FILE_KIND = 'folio-fox-progress'
export const PROGRESS_FILE_VERSION = 1
/** Far more than any library needs (about 300 bytes a book). */
export const MAX_PROGRESS_FILE_SIZE = 5 * 1024 * 1024

export interface ProgressEntry {
  sha256: string
  /** Only to tell the reader which books were missing on import. */
  title: string
  format: BookFormat
  /** Null when the progress was cleared. */
  position: ReadingPosition | null
  updatedAt: number
}

export interface QueueEntry {
  sha256: string
  title: string
}

export interface QueueSnapshot {
  /** When the queue last changed in the exporting library. */
  updatedAt: number
  /** The queued books, in order. */
  books: QueueEntry[]
}

export interface ProgressFile {
  kind: typeof PROGRESS_FILE_KIND
  version: typeof PROGRESS_FILE_VERSION
  exportedAt: string
  books: ProgressEntry[]
  /** Absent in files from before the queue was exported. */
  queue?: QueueSnapshot
  /**
   * Every book in the exporting library. On import, a queued book that the
   * other library doesn't have stays queued: its absence from their queue
   * says nothing about it.
   */
  library?: string[]
}

/** What a file holds once checked. */
export interface ParsedProgress {
  entries: ProgressEntry[]
  queue?: QueueSnapshot
  library: Set<string>
  skipped: number
}

export interface ImportSummary {
  /** Books whose progress was taken from the file. */
  updated: number
  /** Books whose progress here was as new as the file's, or newer. */
  unchanged: number
  /** Whether the Up next queue changed. */
  queueUpdated: boolean
  /** Titles from the file of books that aren't in this library. */
  missing: string[]
  /** Entries that were malformed and skipped. */
  skipped: number
}

export class ProgressFileError extends Error {}

const NOT_A_PROGRESS_FILE = 'This is not a Folio Fox progress file.'
const SHA256 = /^[0-9a-f]{64}$/
/** More books than any library holds; a longer list is cut. */
const MAX_LIST = 100_000

export async function exportProgress(store: Store, now = new Date()): Promise<ProgressFile> {
  const [books, positions, queueUpdatedAt] = await Promise.all([store.listBooks(), store.listPositions(), store.getQueueUpdatedAt()])
  const byId = new Map(books.map(b => [b.id, b]))
  const entries: ProgressEntry[] = []
  for (const record of positions) {
    const book = byId.get(record.bookId)
    if (!book) continue
    entries.push({ sha256: book.sha256, title: book.title, format: book.format, position: record.position, updatedAt: record.updatedAt })
  }
  entries.sort((a, b) => a.title.localeCompare(b.title))
  const file: ProgressFile = { kind: PROGRESS_FILE_KIND, version: PROGRESS_FILE_VERSION, exportedAt: now.toISOString(), books: entries }
  // An untouched queue has no time; leave it out, so it can't empty a queue elsewhere.
  if (queueUpdatedAt > 0) {
    file.queue = { updatedAt: queueUpdatedAt, books: upNext(books).map(b => ({ sha256: b.sha256, title: b.title })) }
    file.library = books.map(b => b.sha256).sort()
  }
  return file
}

/** True when the file holds nothing worth exporting. */
export const isEmptyExport = (file: ProgressFile) => file.books.length === 0 && !file.queue?.books.length

/** A file name like folio-fox-progress-2026-12-23.json, in local time. */
export function progressFileName(now = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0')
  return `folio-fox-progress-${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}.json`
}

export function progressBlob(file: ProgressFile): Blob {
  return new Blob([JSON.stringify(file, null, 2) + '\n'], { type: 'application/json' })
}

/** Reads a progress file. Throws a ProgressFileError with a message for the reader. */
export async function readProgressFile(file: Blob): Promise<ParsedProgress> {
  if (file.size > MAX_PROGRESS_FILE_SIZE) throw new ProgressFileError(`${NOT_A_PROGRESS_FILE} It is too large.`)
  let data: unknown
  try {
    data = JSON.parse(await file.text())
  } catch {
    throw new ProgressFileError(NOT_A_PROGRESS_FILE)
  }
  return parseProgressFile(data)
}

export function parseProgressFile(data: unknown): ParsedProgress {
  if (typeof data !== 'object' || data === null) throw new ProgressFileError(NOT_A_PROGRESS_FILE)
  const d = data as Record<string, unknown>
  if (d.kind !== PROGRESS_FILE_KIND || !Array.isArray(d.books)) throw new ProgressFileError(NOT_A_PROGRESS_FILE)
  if (d.version !== PROGRESS_FILE_VERSION) {
    throw new ProgressFileError('This progress file comes from a newer version of Folio Fox. Reload the page and try again.')
  }
  const entries: ProgressEntry[] = []
  let skipped = 0
  for (const item of d.books.slice(0, MAX_LIST)) {
    const entry = parseEntry(item)
    if (entry) entries.push(entry)
    else skipped++
  }
  const library = new Set(Array.isArray(d.library) ? d.library.slice(0, MAX_LIST).filter(isSha256) : [])
  let queue: QueueSnapshot | undefined
  if (d.queue !== undefined) {
    const parsed = parseQueue(d.queue)
    queue = parsed?.queue
    skipped += parsed ? parsed.skipped : 1
  }
  return { entries, queue, library, skipped }
}

const isSha256 = (value: unknown): value is string => typeof value === 'string' && SHA256.test(value)
const cleanTitle = (value: unknown) => (typeof value === 'string' && value.trim() ? value.trim().slice(0, 300) : 'Untitled')
const isTime = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value > 0

function parseEntry(value: unknown): ProgressEntry | null {
  if (typeof value !== 'object' || value === null) return null
  const v = value as Record<string, unknown>
  if (!isSha256(v.sha256)) return null
  if (v.format !== 'pdf' && v.format !== 'epub') return null
  if (!isTime(v.updatedAt)) return null
  let position: ReadingPosition | null = null
  if (v.position !== null) {
    position = parsePosition(v.position)
    // A malformed position, or one for the other format, is skipped rather than taken as a clear.
    if (!position || position.kind !== v.format) return null
  }
  return { sha256: v.sha256, title: cleanTitle(v.title), format: v.format, position, updatedAt: v.updatedAt }
}

/** A queue with its malformed entries left out, or null when it is unusable as a whole. */
function parseQueue(value: unknown): { queue: QueueSnapshot; skipped: number } | null {
  if (typeof value !== 'object' || value === null) return null
  const v = value as Record<string, unknown>
  if (!isTime(v.updatedAt) || !Array.isArray(v.books)) return null
  const books: QueueEntry[] = []
  const seen = new Set<string>()
  let skipped = 0
  for (const item of v.books.slice(0, MAX_LIST)) {
    const sha256 = (item as Record<string, unknown> | null)?.sha256
    if (!isSha256(sha256)) skipped++
    else if (!seen.has(sha256)) {
      seen.add(sha256)
      books.push({ sha256, title: cleanTitle((item as Record<string, unknown>).title) })
    }
  }
  return { queue: { updatedAt: v.updatedAt, books }, skipped }
}

export async function importProgress(store: Store, file: ParsedProgress): Promise<ImportSummary> {
  const books = await store.listBooks()
  const bySha = new Map(books.map(b => [b.sha256, b]))
  const summary: ImportSummary = { updated: 0, unchanged: 0, queueUpdated: false, missing: [], skipped: file.skipped }
  const missing = new Map<string, string>()

  // If a file lists a book twice, the newest entry counts.
  const newest = new Map<string, ProgressEntry>()
  for (const entry of file.entries) {
    const seen = newest.get(entry.sha256)
    if (!seen || entry.updatedAt > seen.updatedAt) newest.set(entry.sha256, entry)
  }
  for (const entry of newest.values()) {
    const book = bySha.get(entry.sha256)
    if (!book) {
      missing.set(entry.sha256, entry.title)
    } else if (book.format !== entry.format) {
      summary.skipped++
    } else if (await store.mergePosition(book.id, entry.position, entry.updatedAt)) {
      summary.updated++
    } else {
      summary.unchanged++
    }
  }

  if (file.queue) {
    for (const entry of file.queue.books) if (!bySha.has(entry.sha256)) missing.set(entry.sha256, entry.title)
    // Equal times mean the same queue, taken again: that picks up books added since.
    if (file.queue.updatedAt >= (await store.getQueueUpdatedAt())) {
      const current = upNext(books).map(b => b.id)
      const next = mergeQueue(file.queue, file.library, books)
      if (next.join() !== current.join()) {
        await store.setQueue(next, file.queue.updatedAt)
        summary.queueUpdated = true
      }
    }
  }

  summary.missing = [...missing.values()].sort((a, b) => a.localeCompare(b))
  return summary
}

/**
 * The queue taken from a newer file: its books that are here, in its order,
 * followed by books queued here that the other library doesn't have (it
 * couldn't have queued or unqueued them).
 */
function mergeQueue(queue: QueueSnapshot, library: Set<string>, books: BookRecord[]): string[] {
  const bySha = new Map(books.map(b => [b.sha256, b]))
  const inFile = new Set(queue.books.map(e => e.sha256))
  const fromFile = queue.books.flatMap(e => bySha.get(e.sha256)?.id ?? [])
  const keptHere = upNext(books)
    .filter(b => !inFile.has(b.sha256) && !library.has(b.sha256))
    .map(b => b.id)
  return [...fromFile, ...keptHere]
}

/** One sentence for a screen reader, e.g. "Updated your progress in 2 books; 1 was already up to date." */
export function summarizeImport(s: ImportSummary): string {
  const books = (n: number) => `${n} ${n === 1 ? 'book' : 'books'}`
  const parts: string[] = []
  if (s.updated) parts.push(`Updated your progress in ${books(s.updated)}.`)
  if (s.queueUpdated) parts.push('Updated your Up next list.')
  if (!s.updated && !s.queueUpdated) parts.push('Nothing was updated.')
  if (s.unchanged) parts.push(`${books(s.unchanged)} ${s.unchanged === 1 ? 'was' : 'were'} already up to date here.`)
  if (s.missing.length) {
    parts.push(`${books(s.missing.length)} ${s.missing.length === 1 ? 'is' : 'are'} not in this library.`)
  }
  if (s.skipped) parts.push(`${s.skipped} damaged ${s.skipped === 1 ? 'entry was' : 'entries were'} skipped.`)
  return parts.join(' ')
}
