/** How the library orders, groups and queues books. Pure functions, no DOM. */
import type { BookRecord } from '../storage/db.ts'

const collator = new Intl.Collator(undefined, { sensitivity: 'base', numeric: true })

export interface AuthorGroup {
  /** The author's name as shown; null for books without one. */
  author: string | null
  books: BookRecord[]
}

/** True for "Jane Austen and Charles Dickens", which authorText makes from several authors. */
const isSeveral = (name: string) => / and | & /.test(name)

/** "Austen, Jane" as "Jane Austen". Leaves names with no comma, or several, alone. */
export function nameFirst(name: string): string {
  if (isSeveral(name)) return name
  const parts = name.split(',').map(p => p.trim())
  if (parts.length !== 2 || !parts[0] || !parts[1]) return name
  return `${parts[1]} ${parts[0]}`
}

const SUFFIX = /^(jr|sr|ii|iii|iv)\.?$/i

/**
 * The key that decides which authors are the same. It ignores case, accents,
 * dots, hyphens, apostrophes and spacing, spaces in initials, and
 * "Surname, First name" order: "J.R.R. Tolkien", "J. R. R. Tolkien",
 * "jrr tolkien" and "Tolkien, J. R. R." all match.
 */
export function authorKey(name: string): string {
  const words = nameFirst(name.trim())
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLocaleLowerCase()
    .replace(/['’‘`]/g, '')
    .replace(/[^\p{L}\p{N}&]+/gu, ' ')
    .trim()
    .split(' ')
    .filter(Boolean)
  // Run initials written apart together: "j r r tolkien" → "jrr tolkien".
  const merged: string[] = []
  let previousWasInitial = false
  for (const word of words) {
    const initial = word.length === 1 && /\p{L}/u.test(word)
    if (initial && previousWasInitial) merged[merged.length - 1] += word
    else merged.push(word)
    previousWasInitial = initial
  }
  return merged.join(' ')
}

/**
 * The name to sort an author by: the book's own sort name when it has one,
 * otherwise a guess that puts the last name first ("Austen Jane").
 */
export function authorSortKey(name: string, sortAs?: string): string {
  if (sortAs?.trim()) return sortAs.trim()
  if (isSeveral(name)) name = name.split(/,| and | & /)[0]
  if (name.includes(',')) return name.trim()
  const words = name.trim().split(/\s+/)
  const suffix = words.length > 2 && SUFFIX.test(words.at(-1)!) ? words.pop() : undefined
  if (words.length < 2) return name.trim()
  const last = words.pop()!
  return [last, ...words, suffix].filter(Boolean).join(' ')
}

/** The spelling a group shows: the most common "First Last" form, else the first one turned round. */
function displayName(names: string[]): string {
  const counts = new Map<string, number>()
  for (const name of names) counts.set(name, (counts.get(name) ?? 0) + 1)
  const ranked = [...counts.entries()].sort((a, b) => b[1] - a[1])
  const plain = ranked.find(([name]) => nameFirst(name) === name)
  return plain ? plain[0] : nameFirst(ranked[0][0])
}

/**
 * Books grouped by author (see authorKey for what counts as the same
 * author), authors sorted by last name and each author's books by title.
 * Books without an author come last.
 */
export function groupByAuthor(books: BookRecord[]): AuthorGroup[] {
  const groups = new Map<string, BookRecord[]>()
  for (const book of books) {
    const author = book.author?.trim()
    const key = author ? authorKey(author) : ''
    const group = groups.get(key) ?? groups.set(key, []).get(key)!
    group.push(book)
  }
  const result = [...groups.entries()].map(([key, members]) => {
    const author = key ? displayName(members.map(b => b.author!.trim())) : null
    const sortAs = members.find(b => b.authorSort?.trim())?.authorSort
    return { author, books: members, sort: author ? authorSortKey(author, sortAs) : '' }
  })
  result.sort((a, b) => {
    if (a.author === null) return 1
    if (b.author === null) return -1
    return collator.compare(a.sort, b.sort) || collator.compare(a.author, b.author)
  })
  for (const group of result) group.books.sort((a, b) => collator.compare(a.title, b.title))
  return result.map(({ author, books }) => ({ author, books }))
}

/** Text for matching: no case, accents or apostrophes, and other punctuation as spaces. */
export const foldText = (text: string) =>
  text
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLocaleLowerCase()
    .replace(/['’‘`]/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()

/**
 * The books whose title or author has every word of the query, in any
 * order, ignoring case, accents and punctuation: "rowling azkaban" finds
 * "Harry Potter and the Prisoner of Azkaban" by J. K. Rowling. A word may
 * also span spaces, so "jk" or "jrr" finds initials written with dots.
 * An empty query keeps every book.
 */
export function filterBooks(books: BookRecord[], query: string): BookRecord[] {
  // Single letters in a row are initials: "j. k." looks for "jk", not any j and any k.
  const words = foldText(query)
    .replace(/(?<![\p{L}\p{N}])\p{L}(?: \p{L}(?![\p{L}\p{N}]))+/gu, initials => initials.replace(/ /g, ''))
    .split(' ')
    .filter(Boolean)
  if (!words.length) return books
  return books.filter(book => {
    const text = foldText([book.title, book.author, book.author && nameFirst(book.author)].filter(Boolean).join(' '))
    const joined = text.replace(/ /g, '')
    return words.every(word => text.includes(word) || joined.includes(word))
  })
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
