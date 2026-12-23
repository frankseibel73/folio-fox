import 'fake-indexeddb/auto'
import { describe, expect, it, vi } from 'vitest'
import { detectFormat, titleFromFileName } from '../src/library/detect.ts'
import { cleanText, importFile, summarize } from '../src/library/import.ts'
import { createStore } from '../src/storage/db.ts'
import { protectedBook } from '../src/errors.ts'
import { epub, zip } from './fixtures/zip.ts'

const pdfBytes = '%PDF-1.7\n1 0 obj << >> endobj\ntrailer << >>\n%%EOF'
const file = (content: BlobPart, name: string) => new File([content], name)

describe('detectFormat', () => {
  it('recognises PDF and EPUB by their content, not their name', async () => {
    expect(await detectFormat(file(pdfBytes, 'book.epub'), 'book.epub')).toBe('pdf')
    expect(await detectFormat(file(epub() as BlobPart, 'book.pdf'), 'book.pdf')).toBe('epub')
  })

  it('accepts a PDF with a little junk before the header', async () => {
    expect(await detectFormat(file('\n\n' + pdfBytes, 'x.pdf'))).toBe('pdf')
  })

  it('accepts a ZIP named .epub even if its mimetype entry is not first', async () => {
    const sloppy = zip([['META-INF/container.xml', '<container/>'], ['mimetype', 'application/epub+zip']])
    expect(await detectFormat(file(sloppy as BlobPart, 'Sloppy.EPUB'), 'Sloppy.EPUB')).toBe('epub')
  })

  it('explains why other files are refused', async () => {
    await expect(detectFormat(file('', 'empty.pdf'), 'empty.pdf')).rejects.toThrow('The file is empty.')
    await expect(detectFormat(file('hello', 'notes.txt'), 'notes.txt')).rejects.toThrow("isn't supported")
    await expect(detectFormat(file(zip([['a.txt', 'a']]) as BlobPart, 'photos.zip'), 'photos.zip')).rejects.toThrow('ZIP archive')
    await expect(detectFormat(file('BOOKMOBI', 'b.mobi'), 'b.mobi')).rejects.toThrow('Kindle')
  })

  it('refuses files too large to import, with their size', async () => {
    // A small PDF that claims to be 1.5 GB, so the test doesn't need the memory.
    const huge = Object.defineProperty(file('%PDF-1.7', 'huge.pdf'), 'size', { value: 1.5 * 1024 ** 3 })
    await expect(detectFormat(huge, 'huge.pdf')).rejects.toThrow('The file is too large (1.5 GB). Folio Fox can add books up to 500 MB.')
  })
})

describe('titles and text from files', () => {
  it('makes a title from a file name', () => {
    expect(titleFromFileName('The_Hobbit.epub')).toBe('The Hobbit')
    expect(titleFromFileName('C:\\Books\\annual report 2026.PDF')).toBe('annual report 2026')
    expect(titleFromFileName('.pdf')).toBe('Untitled')
  })

  it('cleans metadata text', () => {
    expect(cleanText('  A\n\tTitle\u0000 ')).toBe('A Title')
    expect(cleanText('   ')).toBeUndefined()
    expect(cleanText('x'.repeat(500))).toHaveLength(300)
  })
})

describe('importFile', () => {
  it('adds a book with metadata from the format reader', async () => {
    const store = createStore('import-1')
    const cover = new Blob(['img'], { type: 'image/png' })
    const result = await importFile(file(pdfBytes, 'report.pdf'), store, {
      pdf: async () => ({ title: ' Annual  Report ', author: 'Folio Fox Ltd', cover }),
    })
    expect(result.status).toBe('added')
    const [book] = await store.listBooks()
    expect(book).toMatchObject({ title: 'Annual Report', author: 'Folio Fox Ltd', format: 'pdf', fileName: 'report.pdf' })
    expect(book.sha256).toMatch(/^[0-9a-f]{64}$/)
    expect(await (await store.getFile(book.id))?.text()).toBe(pdfBytes)
    await store.close()
  })

  it('falls back to the file name when metadata cannot be read', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const store = createStore('import-2')
    const result = await importFile(file(pdfBytes, 'my_notes.pdf'), store, {
      pdf: async () => {
        throw new TypeError('bad metadata')
      },
    })
    expect(result.status === 'added' && result.book.title).toBe('my notes')
    expect(warn).toHaveBeenCalledOnce()
    warn.mockRestore()
    await store.close()
  })

  it('refuses protected files with a clear message', async () => {
    const store = createStore('import-3')
    const result = await importFile(file(pdfBytes, 'locked.pdf'), store, {
      pdf: async () => {
        throw protectedBook('It needs a password.')
      },
    })
    expect(result).toMatchObject({ status: 'failed', name: 'locked.pdf' })
    expect(result.status === 'failed' && result.message).toContain('It needs a password.')
    expect(await store.listBooks()).toEqual([])
    await store.close()
  })

  it('notices the same file being added twice', async () => {
    const store = createStore('import-4')
    const first = await importFile(file(epub() as BlobPart, 'a.epub'), store)
    const second = await importFile(file(epub() as BlobPart, 'copy of a.epub'), store)
    expect(first.status).toBe('added')
    expect(second.status).toBe('duplicate')
    expect(await store.listBooks()).toHaveLength(1)
    await store.close()
  })

  it('summarises a batch', () => {
    const book = { id: '1', title: 'Emma', format: 'epub', fileName: 'emma.epub', size: 1, sha256: 'x', addedAt: 0 } as const
    expect(
      summarize([
        { status: 'added', name: 'a.pdf', book },
        { status: 'added', name: 'b.pdf', book },
        { status: 'duplicate', name: 'emma.epub', book },
        { status: 'failed', name: 'c.txt', message: 'Not supported.' },
      ]),
    ).toBe('Added 2 books. “Emma” is already in your library. c.txt: Not supported.')
  })
})
