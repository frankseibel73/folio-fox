import { emptyFile, MAX_FILE_SIZE, tooLarge, unsupported } from '../errors.ts'
import type { BookFormat } from '../storage/db.ts'

const ascii = (bytes: Uint8Array) => String.fromCharCode(...bytes)

/**
 * Works out a file's format from its first bytes. The name and MIME type are
 * not trusted for this, although an `.epub` name is used for ZIP files whose
 * `mimetype` entry is not stored first (common in sloppily made books).
 */
export async function detectFormat(file: Blob, name = ''): Promise<BookFormat> {
  if (file.size === 0) throw emptyFile()
  if (file.size > MAX_FILE_SIZE) throw tooLarge(file.size)
  const head = new Uint8Array(await file.slice(0, 1024).arrayBuffer())

  // PDF: "%PDF-" should start the file, but readers accept it within the first 1 KB.
  if (ascii(head).includes('%PDF-')) return 'pdf'

  const isZip = head[0] === 0x50 && head[1] === 0x4b && head[2] === 0x03 && head[3] === 0x04
  if (isZip) {
    // EPUB: the first ZIP entry is an uncompressed file named "mimetype" with this content.
    const nameLength = head[26] | (head[27] << 8)
    const extraLength = head[28] | (head[29] << 8)
    const entryName = ascii(head.subarray(30, 30 + nameLength))
    const start = 30 + nameLength + extraLength
    const content = ascii(head.subarray(start, start + 20))
    if (entryName === 'mimetype' && content === 'application/epub+zip') return 'epub'
    if (/\.epub$/i.test(name)) return 'epub'
    throw unsupported("It's a ZIP archive, not an EPUB or PDF.")
  }

  if (/\.(mobi|azw3?|kfx)$/i.test(name)) throw unsupported('Kindle books need to be converted to EPUB first.')
  throw unsupported()
}

/** A readable title from a file name, for books whose metadata has none. */
export function titleFromFileName(name: string): string {
  const title = name
    .replace(/^.*[\\/]/, '')
    .replace(/\.(epub|pdf)$/i, '')
    .replace(/[_]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  return title || 'Untitled'
}
