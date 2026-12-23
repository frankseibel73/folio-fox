/**
 * Exporting reading progress to a file, and merging it back in: in this
 * browser after clearing its data, or in another browser or on another
 * device. Books are matched by their file's SHA-256, which is the same
 * wherever the same file was added; the newer of two positions wins.
 *
 * An imported file is untrusted: it is size-limited, every entry is checked,
 * and anything malformed is skipped.
 */
import { parsePosition, type ReadingPosition } from '../reader/position.ts'
import type { BookFormat, Store } from '../storage/db.ts'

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

export interface ProgressFile {
  kind: typeof PROGRESS_FILE_KIND
  version: typeof PROGRESS_FILE_VERSION
  exportedAt: string
  books: ProgressEntry[]
}

export interface ImportSummary {
  /** Books whose progress was taken from the file. */
  updated: number
  /** Books whose progress here was as new as the file's, or newer. */
  unchanged: number
  /** Titles from the file of books that aren't in this library. */
  missing: string[]
  /** Entries that were malformed and skipped. */
  skipped: number
}

export class ProgressFileError extends Error {}

const NOT_A_PROGRESS_FILE = 'This is not a Folio Fox progress file.'

export async function exportProgress(store: Store, now = new Date()): Promise<ProgressFile> {
  const [books, positions] = await Promise.all([store.listBooks(), store.listPositions()])
  const byId = new Map(books.map(b => [b.id, b]))
  const entries: ProgressEntry[] = []
  for (const record of positions) {
    const book = byId.get(record.bookId)
    if (!book) continue
    entries.push({ sha256: book.sha256, title: book.title, format: book.format, position: record.position, updatedAt: record.updatedAt })
  }
  entries.sort((a, b) => a.title.localeCompare(b.title))
  return { kind: PROGRESS_FILE_KIND, version: PROGRESS_FILE_VERSION, exportedAt: now.toISOString(), books: entries }
}

/** A file name like folio-fox-progress-2026-12-23.json, in local time. */
export function progressFileName(now = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0')
  return `folio-fox-progress-${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}.json`
}

export function progressBlob(file: ProgressFile): Blob {
  return new Blob([JSON.stringify(file, null, 2) + '\n'], { type: 'application/json' })
}

/** Reads a progress file. Throws a ProgressFileError with a message for the reader. */
export async function readProgressFile(file: Blob): Promise<{ entries: ProgressEntry[]; skipped: number }> {
  if (file.size > MAX_PROGRESS_FILE_SIZE) throw new ProgressFileError(`${NOT_A_PROGRESS_FILE} It is too large.`)
  let data: unknown
  try {
    data = JSON.parse(await file.text())
  } catch {
    throw new ProgressFileError(NOT_A_PROGRESS_FILE)
  }
  return parseProgressFile(data)
}

export function parseProgressFile(data: unknown): { entries: ProgressEntry[]; skipped: number } {
  if (typeof data !== 'object' || data === null) throw new ProgressFileError(NOT_A_PROGRESS_FILE)
  const d = data as Record<string, unknown>
  if (d.kind !== PROGRESS_FILE_KIND || !Array.isArray(d.books)) throw new ProgressFileError(NOT_A_PROGRESS_FILE)
  if (d.version !== PROGRESS_FILE_VERSION) {
    throw new ProgressFileError('This progress file comes from a newer version of Folio Fox. Reload the page and try again.')
  }
  const entries: ProgressEntry[] = []
  let skipped = 0
  for (const item of d.books) {
    const entry = parseEntry(item)
    if (entry) entries.push(entry)
    else skipped++
  }
  return { entries, skipped }
}

function parseEntry(value: unknown): ProgressEntry | null {
  if (typeof value !== 'object' || value === null) return null
  const v = value as Record<string, unknown>
  if (typeof v.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(v.sha256)) return null
  if (v.format !== 'pdf' && v.format !== 'epub') return null
  if (typeof v.updatedAt !== 'number' || !Number.isFinite(v.updatedAt) || v.updatedAt <= 0) return null
  const title = typeof v.title === 'string' && v.title.trim() ? v.title.trim().slice(0, 300) : 'Untitled'
  let position: ReadingPosition | null = null
  if (v.position !== null) {
    position = parsePosition(v.position)
    // A malformed position, or one for the other format, is skipped rather than taken as a clear.
    if (!position || position.kind !== v.format) return null
  }
  return { sha256: v.sha256, title, format: v.format, position, updatedAt: v.updatedAt }
}

export async function importProgress(store: Store, file: { entries: ProgressEntry[]; skipped: number }): Promise<ImportSummary> {
  const books = await store.listBooks()
  const bySha = new Map(books.map(b => [b.sha256, b]))
  const summary: ImportSummary = { updated: 0, unchanged: 0, missing: [], skipped: file.skipped }
  // If a file lists a book twice, the newest entry counts.
  const newest = new Map<string, ProgressEntry>()
  for (const entry of file.entries) {
    const seen = newest.get(entry.sha256)
    if (!seen || entry.updatedAt > seen.updatedAt) newest.set(entry.sha256, entry)
  }
  for (const entry of newest.values()) {
    const book = bySha.get(entry.sha256)
    if (!book) {
      summary.missing.push(entry.title)
    } else if (book.format !== entry.format) {
      summary.skipped++
    } else if (await store.mergePosition(book.id, entry.position, entry.updatedAt)) {
      summary.updated++
    } else {
      summary.unchanged++
    }
  }
  summary.missing.sort((a, b) => a.localeCompare(b))
  return summary
}

/** One sentence for a screen reader, e.g. "Updated your progress in 2 books; 1 was already up to date." */
export function summarizeImport(s: ImportSummary): string {
  const books = (n: number) => `${n} ${n === 1 ? 'book' : 'books'}`
  const parts: string[] = []
  parts.push(s.updated ? `Updated your progress in ${books(s.updated)}.` : 'No progress was updated.')
  if (s.unchanged) parts.push(`${books(s.unchanged)} ${s.unchanged === 1 ? 'was' : 'were'} already up to date here.`)
  if (s.missing.length) {
    parts.push(`${books(s.missing.length)} ${s.missing.length === 1 ? 'is' : 'are'} not in this library.`)
  }
  if (s.skipped) parts.push(`${s.skipped} damaged ${s.skipped === 1 ? 'entry was' : 'entries were'} skipped.`)
  return parts.join(' ')
}
