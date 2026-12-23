import { describeError, BookError, needsHttps } from '../errors.ts'
import type { BookFormat, BookRecord, Store } from '../storage/db.ts'
import { detectFormat, titleFromFileName } from './detect.ts'

export interface BookMetadata {
  title?: string
  author?: string
  /** The first author's name for sorting, e.g. "Austen, Jane". */
  authorSort?: string
  cover?: Blob
}

/**
 * Reads title, author and cover from a book. It throws a BookError when the
 * file is damaged or protected, which stops the import.
 */
export type MetadataReader = (file: Blob) => Promise<BookMetadata>

export type ImportResult =
  | { status: 'added'; name: string; book: BookRecord }
  | { status: 'duplicate'; name: string; book: BookRecord }
  | { status: 'failed'; name: string; message: string }

export async function sha256(file: Blob): Promise<string> {
  if (!globalThis.crypto?.subtle) throw needsHttps()
  const digest = await crypto.subtle.digest('SHA-256', await file.arrayBuffer())
  return Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('')
}

/** Trims and shortens metadata text, which comes from the (untrusted) file. */
export const cleanText = (text: string | undefined, max = 300): string | undefined => {
  const clean = text?.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim()
  return clean ? clean.slice(0, max) : undefined
}

export async function importFile(
  file: File,
  store: Store,
  readers: Partial<Record<BookFormat, MetadataReader>> = {},
  now = Date.now(),
): Promise<ImportResult> {
  const name = file.name
  try {
    const format = await detectFormat(file, name)
    const hash = await sha256(file)
    const existing = await store.findBySha256(hash)
    if (existing) return { status: 'duplicate', name, book: existing }

    let metadata: BookMetadata = {}
    const reader = readers[format]
    if (reader) {
      try {
        metadata = await reader(file)
      } catch (error) {
        if (error instanceof BookError) throw error
        // Unreadable metadata alone is no reason to refuse a book: fall back to the file name.
        console.warn(`Could not read metadata from ${name}`, error)
      }
    }

    const book: BookRecord = {
      id: crypto.randomUUID(),
      title: cleanText(metadata.title) ?? titleFromFileName(name),
      author: cleanText(metadata.author, 200),
      authorSort: cleanText(metadata.authorSort, 200),
      format,
      fileName: name,
      size: file.size,
      sha256: hash,
      addedAt: now,
      cover: metadata.cover,
    }
    await store.addBook(book, file)
    return { status: 'added', name, book }
  } catch (error) {
    if (!(error instanceof BookError)) console.warn(`Could not add ${name}`, error)
    return { status: 'failed', name, message: describeError(error) }
  }
}

/** Imports files one at a time, so a large batch doesn't hold every file in memory at once. */
export async function importFiles(
  files: Iterable<File>,
  store: Store,
  readers?: Partial<Record<BookFormat, MetadataReader>>,
): Promise<ImportResult[]> {
  const results: ImportResult[] = []
  for (const file of files) results.push(await importFile(file, store, readers))
  return results
}

/** One sentence summing up an import, for the status announcement. */
export function summarize(results: ImportResult[]): string {
  const added = results.filter(r => r.status === 'added').length
  const duplicates = results.filter(r => r.status === 'duplicate')
  const failed = results.filter(r => r.status === 'failed')
  const parts: string[] = []
  if (added) parts.push(`Added ${added} ${added === 1 ? 'book' : 'books'}.`)
  if (duplicates.length === 1) parts.push(`“${duplicates[0].book.title}” is already in your library.`)
  else if (duplicates.length > 1) parts.push(`${duplicates.length} books were already in your library.`)
  for (const f of failed) if (f.status === 'failed') parts.push(`${f.name}: ${f.message}`)
  return parts.join(' ')
}
