import { readdir, readFile, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { safeFileName } from '../server/library.ts'
import type { Book } from '../server/library.ts'
import { epub } from './fixtures/zip.ts'
import { makePdf } from './fixtures/pdf.ts'
import { json, sha256, startServer, type TestServer } from './server-helpers.ts'

let server: TestServer
beforeEach(async () => {
  server = await startServer()
})
afterEach(async () => {
  await server.close()
})

const story = epub({ title: 'A Story' })
const guide = makePdf({ title: 'A Guide', pages: [{ text: 'One' }] })
const pdfPosition = (page: number, fraction: number) => ({ kind: 'pdf', page, offset: 0, fraction })

async function scan(): Promise<Book[]> {
  const response = await server.api('scan', { method: 'POST' })
  expect(response.status).toBe(200)
  return ((await response.json()) as { books: Book[] }).books
}
const titles = (books: Book[]) => books.map(b => b.title).sort()

describe('scanning the folder', () => {
  it('finds EPUBs and PDFs in the folder and its subfolders', async () => {
    await server.put('story.epub', story)
    await server.put('Non-fiction/Guides/A_Guide.PDF', guide)
    const books = await scan()
    expect(titles(books)).toEqual(['A Guide', 'story'])
    const pdf = books.find(b => b.format === 'pdf')!
    expect(pdf).toMatchObject({ id: sha256(guide), sha256: sha256(guide), fileName: 'A_Guide.PDF', size: guide.length, metadataPending: true })
  })

  it('skips hidden folders, other files and files that only look like books', async () => {
    await server.put('.hidden/story.epub', story)
    await server.put('.story.epub', story)
    await server.put('notes.txt', 'hello')
    await server.put('fake.pdf', 'not a pdf at all')
    await server.put('empty.epub', '')
    expect(await scan()).toEqual([])
  })

  it('lists a file found in two places once', async () => {
    await server.put('a/story.epub', story)
    await server.put('b/story copy.epub', story)
    expect(await scan()).toHaveLength(1)
  })

  it('keeps progress when a file is moved or renamed, and when it comes back after being taken out', async () => {
    await server.put('story.epub', story)
    const [book] = await scan()
    await server.api(`positions/${book.id}`, { method: 'PUT', ...json({ position: { kind: 'epub', cfi: 'epubcfi(/6/4)', fraction: 0.5 }, updatedAt: 5 }) })

    await rename(join(server.root, 'story.epub'), join(server.root, 'Moved.epub'))
    expect(await scan()).toMatchObject([{ id: book.id, fileName: 'Moved.epub', progress: 0.5 }])

    await rename(join(server.root, 'Moved.epub'), join(server.root, '..', `${book.id}.epub`))
    expect(await scan()).toEqual([])
    expect((await server.api(`books/${book.id}/file`)).status).toBe(404)

    await rename(join(server.root, '..', `${book.id}.epub`), join(server.root, 'Back.epub'))
    expect(await scan()).toMatchObject([{ id: book.id, progress: 0.5 }])
  })

  it('reads a changed file again', async () => {
    await server.put('book.epub', story)
    const [first] = await scan()
    const other = epub({ title: 'Another, longer title' })
    await writeFile(join(server.root, 'book.epub'), other)
    const [second] = await scan()
    expect(second.id).toBe(sha256(other))
    expect(second.id).not.toBe(first.id)
  })

  it('serves the book file', async () => {
    await server.put('guide.pdf', guide)
    const [book] = await scan()
    const response = await server.api(`books/${book.id}/file`)
    expect(response.headers.get('content-type')).toBe('application/pdf')
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(guide)
  })

  it('keeps everything over a restart', async () => {
    await server.put('story.epub', story)
    const [book] = await scan()
    await server.api(`books/${book.id}/metadata`, { method: 'PUT', ...json({ title: 'A Story', author: 'Someone' }) })
    await server.api('queue', { method: 'PUT', ...json({ ids: [book.id], updatedAt: 7 }) })
    await server.restart()
    const after = (await (await server.api('books')).json()) as { books: Book[]; queueUpdatedAt: number }
    expect(after).toMatchObject({ books: [{ id: book.id, title: 'A Story', author: 'Someone', queue: 0 }], queueUpdatedAt: 7 })
  })

  it('sets aside an unreadable state file and starts afresh', async () => {
    await writeFile(join(server.root, '.folio-fox', 'state.json'), '{ broken')
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    await server.restart()
    expect(error).toHaveBeenCalled()
    error.mockRestore()
    expect((await readdir(join(server.root, '.folio-fox'))).some(name => name.startsWith('state.json.unreadable-'))).toBe(true)
    expect(await scan()).toEqual([])
  })
})

describe('uploads', () => {
  const upload = (content: Uint8Array, name: string, id = sha256(content)) =>
    server.api(`books/${id}/file?name=${encodeURIComponent(name)}`, { method: 'PUT', body: content as BlobPart })

  it('saves the file at the top of the folder, under a safe, free name', async () => {
    await server.put('Story.epub', epub({ title: 'Other' }))
    const response = await upload(story, '../Story.epub')
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({ id: sha256(story), fileName: 'Story (2).epub' })
    expect(await readFile(join(server.root, 'Story (2).epub'))).toEqual(Buffer.from(story))
    expect(await scan()).toHaveLength(2)
  })

  it('refuses a file that does not match its id, or is not a book', async () => {
    expect((await upload(story, 'a.epub', sha256('something else'))).status).toBe(400)
    const text = new TextEncoder().encode('just text')
    expect((await upload(text, 'a.pdf')).status).toBe(415)
    expect((await readdir(server.root)).filter(name => !name.startsWith('.'))).toEqual([])
  })

  it('does not write the file again if the folder has it, and brings back a removed book', async () => {
    await server.put('deep/story.epub', story)
    const [book] = await scan()
    await server.api(`books/${book.id}`, { method: 'DELETE' })
    expect(await scan()).toEqual([])

    expect((await upload(story, 'story.epub')).status).toBe(200)
    expect(await readdir(server.root)).not.toContain('story.epub')
    expect(await scan()).toMatchObject([{ id: book.id }])
  })

  it('makes safe file names', () => {
    expect(safeFileName('../../etc/passwd', 'pdf')).toBe('passwd.pdf')
    expect(safeFileName('C:\\Books\\My: Book?.EPUB', 'epub')).toBe('My Book.epub')
    expect(safeFileName('...', 'epub')).toBe('Untitled.epub')
    expect(safeFileName('.hidden.pdf', 'pdf')).toBe('hidden.pdf')
  })
})

describe('book details', () => {
  let id: string
  beforeEach(async () => {
    await server.put('story.epub', story)
    ;[{ id }] = await scan()
  })
  const book = async () => (await (await server.api(`books/${id}`)).json()) as Book

  it('saves what the app read from the file', async () => {
    await server.api(`books/${id}/metadata`, { method: 'PUT', ...json({ title: 'A Story', author: 'An Author', authorSort: 'Author, An' }) })
    const saved = await book()
    expect(saved).toMatchObject({ title: 'A Story', author: 'An Author', authorSort: 'Author, An' })
    expect(saved.metadataPending).toBeUndefined()
  })

  it('keeps the file name as the title when the file had none', async () => {
    await server.api(`books/${id}/metadata`, { method: 'PUT', ...json({}) })
    expect(await book()).toMatchObject({ title: 'story' })
    expect((await book()).metadataPending).toBeUndefined()
  })

  it('keeps an edit made before the details were read', async () => {
    await server.api(`books/${id}`, { method: 'PATCH', ...json({ title: 'My Title', original: { title: 'story' } }) })
    await server.api(`books/${id}/metadata`, { method: 'PUT', ...json({ title: 'A Story', author: 'An Author' }) })
    expect(await book()).toMatchObject({ title: 'My Title', original: { title: 'A Story', author: 'An Author' } })
  })

  it('needs a title', async () => {
    expect((await server.api(`books/${id}`, { method: 'PATCH', ...json({ title: '  ' }) })).status).toBe(400)
  })

  it('stores and serves a cover, of an image type only', async () => {
    const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 1, 2, 3])
    const put = (type: string) => server.api(`books/${id}/cover`, { method: 'PUT', headers: { 'Content-Type': type }, body: jpeg })
    expect((await put('image/svg+xml')).status).toBe(415)
    expect((await put('image/jpeg')).status).toBe(200)
    expect((await book()).coverUrl).toBe(`books/${id}/cover`)
    const cover = await server.api(`books/${id}/cover`)
    expect(cover.headers.get('content-type')).toBe('image/jpeg')
    expect(new Uint8Array(await cover.arrayBuffer())).toEqual(jpeg)
  })

  it('records when a book was opened', async () => {
    await server.api(`books/${id}/opened`, { method: 'POST', ...json({ when: 1234 }) })
    expect((await book()).lastOpenedAt).toBe(1234)
  })

  it('hides a removed book, forgets its position and leaves its file', async () => {
    await server.api(`positions/${id}`, { method: 'PUT', ...json({ position: pdfPosition(2, 0.4), updatedAt: 1 }) })
    expect((await server.api(`books/${id}`, { method: 'DELETE' })).status).toBe(200)
    expect((await server.api(`books/${id}`)).status).toBe(404)
    expect(await (await server.api('positions')).json()).toEqual([])
    expect(await readdir(server.root)).toContain('story.epub')
  })
})

describe('positions, Up next and settings', () => {
  let ids: string[]
  beforeEach(async () => {
    await server.put('story.epub', story)
    await server.put('guide.pdf', guide)
    ids = (await scan()).map(b => b.id)
  })
  const put = (id: string, body: unknown) => server.api(`positions/${id}`, { method: 'PUT', ...json(body) })
  const get = async (id: string) => ((await (await server.api(`positions/${id}`)).json()) as { position: unknown }).position

  it('saves a position and the progress it shows', async () => {
    expect(await (await put(ids[0], { position: pdfPosition(3, 0.25), updatedAt: 10 })).json()).toEqual({ saved: true })
    expect(await get(ids[0])).toEqual(pdfPosition(3, 0.25))
    expect(await (await server.api(`books/${ids[0]}`)).json()).toMatchObject({ progress: 0.25 })
    expect(await (await server.api('positions')).json()).toEqual([{ bookId: ids[0], position: pdfPosition(3, 0.25), updatedAt: 10 }])
  })

  it('merges only newer positions, and keeps a clear', async () => {
    await put(ids[0], { position: null, updatedAt: 10 })
    expect(await (await put(ids[0], { position: pdfPosition(2, 0.5), updatedAt: 9, merge: true })).json()).toEqual({ saved: false })
    expect(await get(ids[0])).toBeNull()
    expect(await (await put(ids[0], { position: pdfPosition(2, 0.5), updatedAt: 11, merge: true })).json()).toEqual({ saved: true })
    expect(await get(ids[0])).toEqual(pdfPosition(2, 0.5))
  })

  it('refuses positions that are malformed or have no time', async () => {
    expect((await put(ids[0], { position: { kind: 'pdf', page: -1 }, updatedAt: 1 })).status).toBe(400)
    expect((await put(ids[0], { position: pdfPosition(1, 0) })).status).toBe(400)
    // A book that isn't in the library: nothing to save it for.
    expect(await (await put('0'.repeat(64), { position: pdfPosition(1, 0), updatedAt: 1 })).json()).toEqual({ saved: false })
  })

  it('sets the Up next order, ignoring unknown ids', async () => {
    await server.api('queue', { method: 'PUT', ...json({ ids: [ids[1], 'nope', ids[0]], updatedAt: 3 }) })
    const { books, queueUpdatedAt } = (await (await server.api('books')).json()) as { books: Book[]; queueUpdatedAt: number }
    expect(Object.fromEntries(books.map(b => [b.id, b.queue]))).toEqual({ [ids[1]]: 0, [ids[0]]: 1 })
    expect(queueUpdatedAt).toBe(3)
  })

  it('stores settings', async () => {
    expect(await (await server.api('settings')).json()).toEqual({ settings: null })
    await server.api('settings', { method: 'PUT', ...json({ settings: { library: { group: 'author' } } }) })
    expect(await (await server.api('settings')).json()).toEqual({ settings: { library: { group: 'author' } } })
  })
})

describe('requests', () => {
  it('refuses changes without the Folio Fox header, or from another site', async () => {
    const body = json({ settings: {} })
    expect((await fetch(`${server.base}settings`, { method: 'PUT', ...body })).status).toBe(403)
    const crossSite = await fetch(`${server.base}settings`, {
      method: 'PUT',
      body: body.body,
      headers: { 'Content-Type': 'application/json', 'X-Folio-Fox': '1', 'Sec-Fetch-Site': 'cross-site' },
    })
    expect(crossSite.status).toBe(403)
  })

  it('wants JSON for JSON requests', async () => {
    const response = await server.api('settings', { method: 'PUT', headers: { 'Content-Type': 'text/plain' }, body: '{}' })
    expect(response.status).toBe(415)
  })

  it('answers 404 for unknown routes and ids that are not SHA-256', async () => {
    for (const path of ['nothing', 'books/abc', 'books/..%2F..%2Fetc/file', `books/${'0'.repeat(64)}`, `books/${'0'.repeat(64)}/file`]) {
      expect((await server.api(path)).status, path).toBe(404)
    }
  })
})
