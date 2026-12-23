/** How the library orders, groups and queues books. Pure functions, no DOM. */
import type { BookRecord } from '../storage/db.ts'

const collator = new Intl.Collator(undefined, { sensitivity: 'base', numeric: true })

export interface AuthorGroup {
  /** The author as the book gives it; null for books without one. */
  author: string | null
  books: BookRecord[]
}

/**
 * Books grouped by author, authors A–Z and each author's books by title.
 * Authors that differ only in case or accents share a group. Books without
 * an author come last.
 */
export function groupByAuthor(books: BookRecord[]): AuthorGroup[] {
  const groups = new Map<string, AuthorGroup>()
  for (const book of books) {
    const author = book.author?.trim() || null
    const key = author === null ? '' : author.normalize('NFD').replace(/\p{M}/gu, '').toLocaleLowerCase()
    const group = groups.get(key) ?? groups.set(key, { author, books: [] }).get(key)!
    group.books.push(book)
  }
  const sorted = [...groups.values()].sort((a, b) => {
    if (a.author === null) return 1
    if (b.author === null) return -1
    return collator.compare(a.author, b.author)
  })
  for (const group of sorted) group.books.sort((a, b) => collator.compare(a.title, b.title))
  return sorted
}

/** The queued books, in queue order. */
export function upNext(books: BookRecord[]): BookRecord[] {
  return books.filter(b => typeof b.queue === 'number').sort((a, b) => a.queue! - b.queue!)
}

/** The queue's ids with one book added at the end, or taken out. */
export function toggleQueued(queue: BookRecord[], bookId: string): string[] {
  const ids = queue.map(b => b.id)
  return ids.includes(bookId) ? ids.filter(id => id !== bookId) : [...ids, bookId]
}

/** The queue's ids with one book moved one place earlier (-1) or later (+1). */
export function moveQueued(queue: BookRecord[], bookId: string, step: -1 | 1): string[] {
  const ids = queue.map(b => b.id)
  const from = ids.indexOf(bookId)
  const to = from + step
  if (from < 0 || to < 0 || to >= ids.length) return ids
  ;[ids[from], ids[to]] = [ids[to], ids[from]]
  return ids
}
