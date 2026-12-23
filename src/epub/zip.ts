import { configure, BlobReader, BlobWriter, TextWriter, ZipReader, type Entry } from '../../vendor/foliate-js/vendor/zip.js'
import type { EpubLoader } from '../../vendor/foliate-js/epub.js'
import { corrupt, protectedBook } from '../errors.ts'

export interface ZipLoader extends EpubLoader {
  names: ReadonlySet<string>
  close(): Promise<void>
}

/** Reads entries from an EPUB (a ZIP file), in the main thread. */
export async function openZip(file: Blob): Promise<ZipLoader> {
  // No web workers: they would need blob: or extra scripts in the CSP.
  configure({ useWebWorkers: false })
  const reader = new ZipReader(new BlobReader(file))
  let entries: Entry[]
  try {
    entries = await reader.getEntries()
  } catch (error) {
    throw corrupt(error)
  }
  if (entries.some(entry => entry.encrypted)) throw protectedBook('The file is protected with a password.')
  const map = new Map(entries.filter(entry => !entry.directory).map(entry => [entry.filename, entry]))
  const read = async <T>(name: string, read: (entry: Entry) => Promise<T>): Promise<T | null> => {
    const entry = map.get(name)
    if (!entry) return null
    try {
      return await read(entry)
    } catch (error) {
      throw corrupt(error)
    }
  }
  return {
    names: new Set(map.keys()),
    loadText: name => read(name, entry => entry.getData(new TextWriter())),
    loadBlob: (name, type) => read(name, entry => entry.getData(new BlobWriter(type))),
    getSize: name => map.get(name)?.uncompressedSize ?? 0,
    close: () => reader.close(),
  }
}
