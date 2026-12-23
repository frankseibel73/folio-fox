import { readdir } from 'node:fs/promises'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fillMetadata, importFile, type MetadataReader } from '../src/library/import.ts'
import { exportProgress, importProgress, parseProgressFile } from '../src/library/progress-file.ts'
import type { Store } from '../src/storage/db.ts'
import { createServerStore } from '../src/storage/server-store.ts'
import { epub } from './fixtures/zip.ts'
import { makePdf } from './fixtures/pdf.ts'
import { sha256, startServer, type TestServer } from './server-helpers.ts'

let server: TestServer
let store: Store
beforeEach(async () => {
  server = await startServer()
  store = createServerStore(server.base)
})
afterEach(async () => {
  await server.close()
})

const story = epub({ title: 'A Story' })
const guide = makePdf({ title: 'A Guide', pages: [{ text: 'One' }] })
const readers: Record<'pdf' | 'epub', MetadataReader> = {
  epub: async () => ({ title: 'A Story', author: 'Jane Austen', authorSort: 'Austen, Jane', cover: new Blob(['jpg'], { type: 'image/jpeg' }) }),
  pdf: async () => ({ title: 'A Guide' }),
}

describe('the server store', () => {
  it('adds a book from the app: the file goes to the folder, the details to the library', async () => {
    const result = await importFile(new File([story as BlobPart], 'story.epub'), store, readers)
    expect(result.status).toBe('added')
    expect(await readdir(server.root)).toContain('story.epub')

    const [book] = await store.listBooks()
    expect(book).toMatchObject({ id: sha256(story), title: 'A Story', author: 'Jane Austen', authorSort: 'Austen, Jane', format: 'epub' })
    expect(book.metadataPending).toBeUndefined()
    expect(book.coverUrl).toBe(`${server.base}books/${book.id}/cover`)
    expect(await (await fetch(book.coverUrl!)).text()).toBe('jpg')
    expect(await (await store.getFile(book.id))?.arrayBuffer()).toEqual(story.buffer)

    expect((await importFile(new File([story as BlobPart], 'again.epub'), store, readers)).status).toBe('duplicate')
  })

  it('finds books put in the folder on refresh, and reads their details', async () => {
    await server.put('Fiction/story.epub', story)
    await server.put('guide.pdf', guide)
    await store.refresh!()
    const found = await store.listBooks()
    expect(found.map(b => b.title).sort()).toEqual(['guide', 'story'])

    const progress = vi.fn()
    expect(await fillMetadata(store, found, readers, progress, undefined, 1)).toBe(2)
    expect(progress).toHaveBeenCalledTimes(2)
    const books = await store.listBooks()
    expect(books.map(b => b.title).sort()).toEqual(['A Guide', 'A Story'])
    expect(books.every(b => !b.metadataPending)).toBe(true)
    expect(await fillMetadata(store, books, readers, progress)).toBe(0)
  })

  it('reads no further once stopped', async () => {
    await server.put('story.epub', story)
    await server.put('guide.pdf', guide)
    await store.refresh!()
    const stop = new AbortController()
    stop.abort()
    expect(await fillMetadata(store, await store.listBooks(), readers, () => {}, stop.signal)).toBe(0)
  })

  it('keeps a damaged book under its file name', async () => {
    await server.put('story.epub', story)
    await store.refresh!()
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    await fillMetadata(store, await store.listBooks(), { epub: () => Promise.reject(new Error('broken')) }, () => {})
    warn.mockRestore()
    expect(await store.listBooks()).toMatchObject([{ title: 'story' }])
    expect((await store.listBooks())[0].metadataPending).toBeUndefined()
  })

  it('edits details and brings the book’s own back', async () => {
    await importFile(new File([story as BlobPart], 'story.epub'), store, readers)
    const id = sha256(story)
    expect(await store.updateDetails(id, { title: 'Emma', author: 'J. Austen' })).toMatchObject({
      title: 'Emma',
      author: 'J. Austen',
      original: { title: 'A Story', author: 'Jane Austen', authorSort: 'Austen, Jane' },
    })
    const reset = await store.updateDetails(id, 'reset')
    expect(reset).toMatchObject({ title: 'A Story', author: 'Jane Austen', authorSort: 'Austen, Jane' })
    expect(reset?.original).toBeUndefined()
  })

  it('saves positions, settings and the queue, and removes books', async () => {
    await importFile(new File([guide as BlobPart], 'guide.pdf'), store, readers)
    const id = sha256(guide)
    await store.savePosition(id, { kind: 'pdf', page: 1, offset: 0.5, fraction: 0.5 }, 20)
    expect(await store.getPosition(id)).toEqual({ kind: 'pdf', page: 1, offset: 0.5, fraction: 0.5 })
    expect(await store.mergePosition(id, null, 10)).toBe(false)
    await store.clearPosition(id, 30)
    expect(await store.getPosition(id)).toBeNull()

    await store.setQueue([id], 40)
    expect(await store.getQueueUpdatedAt()).toBe(40)
    expect((await store.getBook(id))?.queue).toBe(0)

    const settings = await store.getSettings()
    await store.saveSettings({ ...settings, library: { group: 'author' } })
    expect((await store.getSettings()).library.group).toBe('author')

    await store.markOpened(id, 50)
    expect((await store.getBook(id))?.lastOpenedAt).toBe(50)

    await store.removeBook(id)
    expect(await store.getBook(id)).toBeUndefined()
    expect(await store.getFile(id)).toBeUndefined()
    // Saving into a removed book is quietly dropped, as in the browser store.
    await store.savePosition(id, { kind: 'pdf', page: 1, offset: 0, fraction: 0 })
  })

  it('takes in a progress file exported from a browser library', async () => {
    await server.put('story.epub', story)
    await store.refresh!()
    const exported = {
      kind: 'folio-fox-progress',
      version: 1,
      exportedAt: new Date(0).toISOString(),
      books: [{ sha256: sha256(story), title: 'A Story', format: 'epub', position: { kind: 'epub', cfi: 'epubcfi(/6/4)', fraction: 0.3 }, updatedAt: 5 }],
      queue: { updatedAt: 6, books: [{ sha256: sha256(story), title: 'A Story' }] },
    }
    const summary = await importProgress(store, parseProgressFile(exported))
    expect(summary).toMatchObject({ updated: 1, queueUpdated: true, missing: [] })
    expect(await store.listBooks()).toMatchObject([{ progress: 0.3, queue: 0 }])
    expect((await exportProgress(store)).books).toMatchObject([{ sha256: sha256(story), updatedAt: 5 }])
  })

  it('says when the server cannot be reached', async () => {
    const away = createServerStore('http://127.0.0.1:9/api/')
    await expect(away.listBooks()).rejects.toThrow('The server could not be reached.')
  })
})
