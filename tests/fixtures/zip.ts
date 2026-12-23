/** A minimal ZIP writer (stored or deflated entries) for building test EPUBs. */
import { deflateRawSync } from 'node:zlib'

const CRC_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    table[n] = c >>> 0
  }
  return table
})()

const crc32 = (data: Uint8Array) => {
  let crc = 0xffffffff
  for (const byte of data) crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8)
  return (crc ^ 0xffffffff) >>> 0
}

export function zip(files: [name: string, content: string | Uint8Array][], options: { deflate?: boolean } = {}): Uint8Array {
  const encoder = new TextEncoder()
  const locals: Uint8Array[] = []
  const centrals: Uint8Array[] = []
  let offset = 0

  for (const [name, content] of files) {
    const nameBytes = encoder.encode(name)
    const data = typeof content === 'string' ? encoder.encode(content) : content
    const crc = crc32(data)
    // The EPUB spec wants `mimetype` stored, so it stays uncompressed.
    const deflate = options.deflate && name !== 'mimetype'
    const stored = deflate ? new Uint8Array(deflateRawSync(data)) : data
    const method = deflate ? 8 : 0

    const local = new Uint8Array(30 + nameBytes.length + stored.length)
    const lv = new DataView(local.buffer)
    lv.setUint32(0, 0x04034b50, true)
    lv.setUint16(4, 20, true) // version needed
    lv.setUint16(8, method, true)
    lv.setUint32(14, crc, true)
    lv.setUint32(18, stored.length, true)
    lv.setUint32(22, data.length, true)
    lv.setUint16(26, nameBytes.length, true)
    local.set(nameBytes, 30)
    local.set(stored, 30 + nameBytes.length)

    const central = new Uint8Array(46 + nameBytes.length)
    const cv = new DataView(central.buffer)
    cv.setUint32(0, 0x02014b50, true)
    cv.setUint16(4, 20, true)
    cv.setUint16(6, 20, true)
    cv.setUint16(10, method, true)
    cv.setUint32(16, crc, true)
    cv.setUint32(20, stored.length, true)
    cv.setUint32(24, data.length, true)
    cv.setUint16(28, nameBytes.length, true)
    cv.setUint32(42, offset, true)
    central.set(nameBytes, 46)

    locals.push(local)
    centrals.push(central)
    offset += local.length
  }

  const centralSize = centrals.reduce((n, c) => n + c.length, 0)
  const end = new Uint8Array(22)
  const ev = new DataView(end.buffer)
  ev.setUint32(0, 0x06054b50, true)
  ev.setUint16(8, files.length, true)
  ev.setUint16(10, files.length, true)
  ev.setUint32(12, centralSize, true)
  ev.setUint32(16, offset, true)

  const out = new Uint8Array(offset + centralSize + end.length)
  let at = 0
  for (const part of [...locals, ...centrals, end]) {
    out.set(part, at)
    at += part.length
  }
  return out
}

/** A small valid EPUB 3 with the given chapter bodies (raw XHTML body content). */
export interface EpubOptions {
  title?: string
  author?: string
  /** Attributes for the dc:creator element, e.g. ` id="creator"`. */
  creatorAttrs?: string
  /** XHTML body content of each chapter. */
  chapters?: string[]
  /** Extra files in the ZIP, e.g. images or META-INF/encryption.xml. */
  extra?: [string, string | Uint8Array][]
  manifestExtra?: string
  metadataExtra?: string
  spineExtra?: string
  /** Id of a manifest item to mark as the cover image. */
  coverId?: string
  deflate?: boolean
}

export function epub(options: EpubOptions = {}): Uint8Array {
  const title = options.title ?? 'Test Book'
  const author = options.author ?? 'Test Author'
  const chapters = options.chapters ?? ['<h1>Chapter 1</h1><p>Hello.</p>']
  const items = chapters
    .map((_, i) => `<item id="c${i + 1}" href="c${i + 1}.xhtml" media-type="application/xhtml+xml"/>`)
    .join('')
  const spine = chapters.map((_, i) => `<itemref idref="c${i + 1}"/>`).join('')
  const navList = chapters.map((_, i) => `<li><a href="c${i + 1}.xhtml">Chapter ${i + 1}</a></li>`).join('')
  return zip([
    ['mimetype', 'application/epub+zip'],
    [
      'META-INF/container.xml',
      '<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>',
    ],
    [
      'OEBPS/content.opf',
      `<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="id">urn:uuid:00000000-0000-4000-8000-000000000000</dc:identifier><dc:title>${title}</dc:title><dc:creator${options.creatorAttrs ?? ''}>${author}</dc:creator>${options.coverId ? `<meta name="cover" content="${options.coverId}"/>` : ''}<dc:language>en</dc:language>${options.metadataExtra ?? ''}<meta property="dcterms:modified">2026-01-01T00:00:00Z</meta></metadata><manifest><item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>${items}${options.manifestExtra ?? ''}</manifest><spine>${spine}${options.spineExtra ?? ''}</spine></package>`,
    ],
    [
      'OEBPS/nav.xhtml',
      `<?xml version="1.0"?><html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><head><title>Contents</title></head><body><nav epub:type="toc"><ol>${navList}</ol></nav></body></html>`,
    ],
    ...chapters.map(
      (body, i): [string, string] => [
        `OEBPS/c${i + 1}.xhtml`,
        `<?xml version="1.0"?><html xmlns="http://www.w3.org/1999/xhtml"><head><title>Chapter ${i + 1}</title></head><body>${body}</body></html>`,
      ],
    ),
    ...(options.extra ?? []),
  ], { deflate: options.deflate })
}
