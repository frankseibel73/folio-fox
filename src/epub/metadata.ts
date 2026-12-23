import type { Contributor, EpubMetadata, LanguageMap } from '../../vendor/foliate-js/epub.js'
import type { BookMetadata } from '../library/import.ts'
import { openEpub } from './open.ts'

const COVER_WIDTH = 360

export const languageText = (value: LanguageMap | null | undefined): string | undefined => {
  if (!value) return undefined
  if (typeof value === 'string') return value
  return Object.values(value).find(v => typeof v === 'string' && v.trim())
}

/** "A, B and C" from the book's authors. */
export function authorText(author: EpubMetadata['author']): string | undefined {
  const list = author == null ? [] : Array.isArray(author) ? author : [author]
  const names = list
    .map(a => (typeof a === 'string' ? a : languageText((a as Contributor)?.name ?? null)))
    .filter((name): name is string => !!name?.trim())
  if (!names.length) return undefined
  return names.length === 1 ? names[0] : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`
}

/** The first author's name for sorting ("file-as"), when the book gives one. */
export function authorSortText(author: EpubMetadata['author']): string | undefined {
  const first = author == null ? undefined : Array.isArray(author) ? author[0] : author
  if (!first || typeof first === 'string') return undefined
  return languageText(first.sortAs ?? null)?.trim() || undefined
}

/**
 * Re-encodes the cover as a small JPEG. Whatever the file claims the cover
 * is, only something the browser decodes as an image is kept.
 */
async function smallCover(blob: Blob): Promise<Blob | undefined> {
  const url = URL.createObjectURL(blob)
  try {
    const img = new Image()
    img.src = url
    await img.decode()
    if (!img.naturalWidth || !img.naturalHeight) return undefined
    const scale = Math.min(1, COVER_WIDTH / img.naturalWidth)
    const canvas = document.createElement('canvas')
    canvas.width = Math.max(1, Math.round(img.naturalWidth * scale))
    canvas.height = Math.max(1, Math.round(img.naturalHeight * scale))
    const context = canvas.getContext('2d')!
    context.fillStyle = '#ffffff'
    context.fillRect(0, 0, canvas.width, canvas.height)
    context.drawImage(img, 0, 0, canvas.width, canvas.height)
    const result = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/jpeg', 0.85))
    canvas.width = canvas.height = 0
    return result ?? undefined
  } finally {
    URL.revokeObjectURL(url)
  }
}

/** Title, author and cover for the library. */
export async function readEpubMetadata(file: Blob): Promise<BookMetadata> {
  const { book, close } = await openEpub(file)
  try {
    const title = languageText(book.metadata?.title)
    const author = authorText(book.metadata?.author)
    const authorSort = authorSortText(book.metadata?.author)
    let cover: Blob | undefined
    try {
      const blob = await book.getCover()
      if (blob) cover = await smallCover(blob)
    } catch (error) {
      console.warn('Could not read the cover of the EPUB', error)
    }
    return { title, author, authorSort, cover }
  } finally {
    await close()
  }
}
