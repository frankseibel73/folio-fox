import { EPUB } from '../../vendor/foliate-js/epub.js'
import { BookError, corrupt, protectedBook } from '../errors.ts'
import { findProtection } from './protection.ts'
import { openZip, type ZipLoader } from './zip.ts'

export interface OpenedEpub {
  book: EPUB
  zip: ZipLoader
  close(): Promise<void>
}

/** Opens an EPUB with foliate-js. Throws a BookError if it can't be read. */
export async function openEpub(file: Blob): Promise<OpenedEpub> {
  const zip = await openZip(file)
  try {
    const drm = findProtection(zip.names, await zip.loadText('META-INF/encryption.xml'))
    if (drm) throw protectedBook(drm === 'encryption' ? 'It is encrypted with DRM.' : `It is protected with ${drm} DRM.`)
    const book = await new EPUB(zip).init()
    if (!book.sections.length) throw corrupt()
    return {
      book,
      zip,
      async close() {
        book.destroy()
        await zip.close()
      },
    }
  } catch (error) {
    await zip.close().catch(() => {})
    throw error instanceof BookError ? error : corrupt(error)
  }
}
