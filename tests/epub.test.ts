// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { BookError } from '../src/errors.ts'
import { openEpub } from '../src/epub/open.ts'
import { authorSortText, authorText, languageText } from '../src/epub/metadata.ts'
import { findProtection } from '../src/epub/protection.ts'
import { installSanitizer, isScriptType, markupType, sanitizeMarkup, sanitizeResource } from '../src/epub/sanitize.ts'
import { hostileEpub, hostileFiles } from './fixtures/hostile-epub.ts'
import { epub, zip } from './fixtures/zip.ts'

const blob = (bytes: Uint8Array) => new Blob([bytes as BlobPart])

/** Anything that could run a script if the markup were rendered. */
function expectInert(markup: string) {
  expect(markup).not.toMatch(/<(\w+:)?script\b/i)
  expect(markup).not.toMatch(/\son\w+\s*=/i)
  expect(markup).not.toMatch(/javascript:/i)
  expect(markup).not.toMatch(/<(\w+:)?(iframe|object|embed|base)\b/i)
  expect(markup).not.toMatch(/srcdoc|http-equiv/i)
  expect(markup).not.toMatch(/<(\w+:)?form\b/i)
  expect(markup).not.toMatch(/href="data:/i)
  expect(markup).not.toContain('pwned')
}

describe('sanitizeMarkup', () => {
  it.each(Object.entries(hostileFiles).filter(([name]) => !name.endsWith('.js')))('makes %s inert', (name, text) => {
    const type = name.endsWith('.svg') ? 'image/svg+xml' : name.endsWith('.html') ? 'text/html' : 'application/xhtml+xml'
    expectInert(sanitizeMarkup(text, type).data)
  })

  it('keeps ordinary content, links and images', () => {
    const { data } = sanitizeMarkup(
      '<?xml version="1.0"?><html xmlns="http://www.w3.org/1999/xhtml"><head><title>T</title><link rel="stylesheet" href="blob:x"/></head>' +
        '<body><h1 id="a" class="c" style="color: red">Title</h1><p><a href="c2.xhtml#x">Next</a> <img src="data:image/png;base64,AAAA" alt="pic"/></p></body></html>',
      'application/xhtml+xml',
    )
    expect(data).toContain('<h1 id="a" class="c" style="color: red">Title</h1>')
    expect(data).toContain('href="c2.xhtml#x"')
    expect(data).toContain('src="data:image/png;base64,AAAA"')
    expect(data).toContain('rel="stylesheet"')
  })

  it('catches javascript: URLs hidden with whitespace, entities and case', () => {
    const { data } = sanitizeMarkup('<p><a href=" JaVa&#x09;Script:alert(1)">x</a><a href="&#106;avascript:alert(1)">y</a></p>', 'text/html')
    expect(data).not.toMatch(/href=/i)
  })

  it('reads XHTML that is not well-formed as HTML', () => {
    const { data, type } = sanitizeMarkup(hostileFiles['OEBPS/broken.xhtml'], 'application/xhtml+xml')
    expect(type).toBe('text/html')
    expect(data).toContain('Broken XHTML')
    expectInert(data)
  })
})

describe('resource types', () => {
  it('recognises scripts', () => {
    for (const type of ['application/javascript', 'text/javascript', 'application/ecmascript', 'application/x-javascript', 'text/javascript; charset=utf-8', 'application/wasm'])
      expect(isScriptType(type)).toBe(true)
    for (const type of ['text/css', 'image/png', 'application/xhtml+xml']) expect(isScriptType(type)).toBe(false)
  })

  it('treats unknown, missing and parameterised types as markup', () => {
    expect(markupType('application/xhtml+xml; charset=utf-8')).toBe('application/xhtml+xml')
    expect(markupType('')).toBe('text/html')
    expect(markupType('application/octet-stream')).toBe('text/html')
    expect(markupType('IMAGE/SVG+XML')).toBe('image/svg+xml')
  })

  it('empties script files and passes images, fonts and CSS through unchanged', async () => {
    expect(await sanitizeResource('alert(1)', 'application/javascript')).toEqual({ data: '', type: 'text/plain' })
    const image = new Blob(['png'])
    expect((await sanitizeResource(image, 'image/png')).data).toBe(image)
    expect((await sanitizeResource('p{}', 'text/css')).data).toBe('p{}')
    expect((await sanitizeResource('font', 'font/woff2')).data).toBe('font')
  })

  it('reads markup that arrives as a blob', async () => {
    const result = await sanitizeResource(new Blob([hostileFiles['OEBPS/evil.svg']]), 'image/svg+xml')
    expectInert(result.data as string)
  })
})

describe('the hostile EPUB through the whole loader', () => {
  const created: Blob[] = []
  beforeEach(() => {
    created.length = 0
    URL.createObjectURL = vi.fn((b: Blob) => {
      created.push(b)
      return `blob:test/${created.length}`
    })
    URL.revokeObjectURL = vi.fn()
  })
  afterEach(() => vi.restoreAllMocks())

  it.each([false, true])('leaves nothing that can run (deflated: %s)', async deflate => {
    const { book, close } = await openEpub(blob(hostileEpub({ deflate })))
    installSanitizer(book.transformTarget)
    const loadEvents: { type: string; allowed: boolean }[] = []
    book.transformTarget.addEventListener('load', e => {
      const detail = (e as CustomEvent).detail
      queueMicrotask(() => loadEvents.push({ type: detail.type, allowed: detail.allow }))
    })

    expect(book.sections).toHaveLength(5)
    for (const section of book.sections) await section.load()

    expect(created.length).toBeGreaterThanOrEqual(5)
    for (const b of created) expectInert(await b.text())
    // The script file was refused, not just emptied.
    expect(loadEvents.filter(e => e.type === 'application/javascript').every(e => !e.allowed)).toBe(true)
    expect(created.some(b => /javascript/.test(b.type))).toBe(false)
    // Every chapter is still there to read.
    const texts = await Promise.all(created.map(b => b.text()))
    for (const heading of ['A perfectly ordinary chapter', 'Chapter 2', 'An HTML chapter', 'A chapter with an odd media type', 'Broken XHTML'])
      expect(texts.some(t => t.includes(heading))).toBe(true)
    await close()
  })
})

describe('openEpub', () => {
  it('reads title, author and contents', async () => {
    const { book, close } = await openEpub(blob(epub({ title: 'Moby &amp; Co', author: 'Herman', chapters: ['<p>a</p>', '<p>b</p>'], deflate: true })))
    expect(languageText(book.metadata.title)).toBe('Moby & Co')
    expect(authorText(book.metadata.author)).toBe('Herman')
    expect(authorSortText(book.metadata.author)).toBeUndefined()
    expect(book.toc?.map(item => item.label)).toEqual(['Chapter 1', 'Chapter 2'])
    await close()
  })

  it('reports a ZIP without an EPUB inside as damaged', async () => {
    const error = await openEpub(blob(zip([['mimetype', 'application/epub+zip'], ['hello.txt', 'hi']]))).catch(e => e)
    expect(error).toBeInstanceOf(BookError)
    expect(error.kind).toBe('corrupt')
  })

  it('reports a truncated file as damaged', async () => {
    const bytes = epub()
    const error = await openEpub(blob(bytes.slice(0, bytes.length - 40))).catch(e => e)
    expect(error).toBeInstanceOf(BookError)
    expect(error.kind).toBe('corrupt')
  })

  it('refuses books with DRM', async () => {
    const encryption =
      '<?xml version="1.0"?><encryption xmlns="urn:oasis:names:tc:opendocument:xmlns:container" xmlns:enc="http://www.w3.org/2001/04/xmlenc#">' +
      '<enc:EncryptedData><enc:EncryptionMethod Algorithm="http://www.w3.org/2001/04/xmlenc#aes128-cbc"/><enc:CipherData><enc:CipherReference URI="OEBPS/c1.xhtml"/></enc:CipherData></enc:EncryptedData></encryption>'
    const error = await openEpub(blob(epub({ extra: [['META-INF/encryption.xml', encryption]] }))).catch(e => e)
    expect(error).toBeInstanceOf(BookError)
    expect(error.kind).toBe('protected')
  })
})

describe('findProtection', () => {
  const enc = (...algorithms: string[]) =>
    `<encryption xmlns="urn:oasis:names:tc:opendocument:xmlns:container" xmlns:enc="http://www.w3.org/2001/04/xmlenc#">${algorithms
      .map(a => `<enc:EncryptedData><enc:EncryptionMethod Algorithm="${a}"/></enc:EncryptedData>`)
      .join('')}</encryption>`
  const none = new Set<string>()

  it('allows books without encryption', () => {
    expect(findProtection(none, null)).toBeNull()
  })

  it('allows font obfuscation, which is not DRM', () => {
    expect(findProtection(none, enc('http://www.idpf.org/2008/embedding', 'http://ns.adobe.com/pdf/enc#RC'))).toBeNull()
  })

  it('detects encrypted content', () => {
    expect(findProtection(none, enc('http://www.idpf.org/2008/embedding', 'http://www.w3.org/2001/04/xmlenc#aes128-cbc'))).toBe('encryption')
    expect(findProtection(none, `<EncryptionMethod Algorithm='http://www.w3.org/2001/04/xmlenc#aes256-cbc'/>`)).toBe('encryption')
  })

  it('detects Adobe, LCP and Apple DRM by their files', () => {
    expect(findProtection(new Set(['META-INF/rights.xml']), null)).toBe('Adobe')
    expect(findProtection(new Set(['META-INF/license.lcpl']), null)).toBe('Readium LCP')
    expect(findProtection(new Set(['META-INF/sinf.xml']), null)).toBe('Apple FairPlay')
  })
})

describe('author sort names', () => {
  it('reads an EPUB 3 file-as', async () => {
    const { book, close } = await openEpub(
      blob(
        epub({
          author: 'Jane Austen',
          creatorAttrs: ' id="creator"',
          metadataExtra: '<meta refines="#creator" property="file-as">Austen, Jane</meta>',
        }),
      ),
    )
    expect(authorText(book.metadata.author)).toBe('Jane Austen')
    expect(authorSortText(book.metadata.author)).toBe('Austen, Jane')
    await close()
  })

  it('reads an EPUB 2 opf:file-as', async () => {
    const { book, close } = await openEpub(
      blob(epub({ author: 'George Eliot', creatorAttrs: ' xmlns:opf="http://www.idpf.org/2007/opf" opf:file-as="Eliot, George"' })),
    )
    expect(authorSortText(book.metadata.author)).toBe('Eliot, George')
    await close()
  })

  it('uses the first author only', () => {
    expect(authorSortText([{ name: 'A', sortAs: 'A, X' }, { name: 'B', sortAs: 'B, Y' }])).toBe('A, X')
    expect(authorSortText(['A'])).toBeUndefined()
    expect(authorSortText(null)).toBeUndefined()
  })
})

describe('metadata text', () => {
  it('picks a string from a language map', () => {
    expect(languageText('Title')).toBe('Title')
    expect(languageText({ en: 'Title', ja: 'タイトル' })).toBe('Title')
    expect(languageText(null)).toBeUndefined()
  })

  it('joins authors', () => {
    expect(authorText(['A'])).toBe('A')
    expect(authorText([{ name: 'A' }, { name: { en: 'B' } }, 'C'])).toBe('A, B and C')
    expect(authorText([])).toBeUndefined()
    expect(authorText(null)).toBeUndefined()
  })
})
