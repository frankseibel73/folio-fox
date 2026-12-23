import 'fake-indexeddb/auto'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createStore, defaultSettings, parseSettings, type BookRecord, type Store } from '../src/storage/db.ts'
import type { ReadingPosition } from '../src/reader/position.ts'

let n = 0
const stores: Store[] = []
const newStore = () => {
  const store = createStore(`test-${++n}`)
  stores.push(store)
  return store
}
afterEach(async () => {
  for (const store of stores.splice(0)) await store.close()
})

const book = (overrides: Partial<BookRecord> = {}): BookRecord => ({
  id: crypto.randomUUID(),
  title: 'A Book',
  format: 'epub',
  fileName: 'a-book.epub',
  size: 4,
  sha256: crypto.randomUUID(),
  addedAt: 1000,
  ...overrides,
})

const file = (text = 'data') => new Blob([text], { type: 'application/epub+zip' })

describe('books and files', () => {
  it('stores a book and its file and reads them back', async () => {
    const store = newStore()
    const record = book({ title: 'Moby-Dick', author: 'Herman Melville' })
    await store.addBook(record, file('whale'))

    expect(await store.getBook(record.id)).toEqual(record)
    expect(await (await store.getFile(record.id))?.text()).toBe('whale')
    expect(await store.listBooks()).toEqual([record])
  })

  it('keeps a cover image blob', async () => {
    const store = newStore()
    const record = book({ cover: new Blob(['png'], { type: 'image/png' }) })
    await store.addBook(record, file())
    const cover = (await store.getBook(record.id))?.cover
    expect(cover?.type).toBe('image/png')
    expect(await cover?.text()).toBe('png')
  })

  it('lists the most recently opened or added book first', async () => {
    const store = newStore()
    const old = book({ title: 'Old', addedAt: 1 })
    const recent = book({ title: 'Recent', addedAt: 3 })
    const reopened = book({ title: 'Reopened', addedAt: 2 })
    for (const b of [old, recent, reopened]) await store.addBook(b, file())
    expect((await store.listBooks()).map(b => b.title)).toEqual(['Recent', 'Reopened', 'Old'])

    await store.markOpened(reopened.id, 10)
    expect((await store.listBooks()).map(b => b.title)).toEqual(['Reopened', 'Recent', 'Old'])
  })

  it('finds a book by its file hash and refuses a second copy', async () => {
    const store = newStore()
    const first = book({ sha256: 'abc' })
    await store.addBook(first, file())
    expect((await store.findBySha256('abc'))?.id).toBe(first.id)
    expect(await store.findBySha256('def')).toBeUndefined()
    await expect(store.addBook(book({ sha256: 'abc' }), file())).rejects.toThrow()
    // The failed add must not leave its file behind.
    expect(await store.listBooks()).toHaveLength(1)
  })

  it('removes a book together with its file and reading position', async () => {
    const store = newStore()
    const record = book()
    await store.addBook(record, file())
    await store.savePosition(record.id, { kind: 'epub', cfi: 'epubcfi(/6/4!/4/2)', fraction: 0.5 })

    await store.removeBook(record.id)
    expect(await store.getBook(record.id)).toBeUndefined()
    expect(await store.getFile(record.id)).toBeUndefined()
    expect(await store.getPosition(record.id)).toBeNull()
    expect(await store.listBooks()).toEqual([])
  })

  it('keeps everything after the database is closed and opened again', async () => {
    const name = `test-reopen-${++n}`
    const first = createStore(name)
    const record = book()
    await first.addBook(record, file('kept'))
    await first.savePosition(record.id, { kind: 'pdf', page: 3, offset: 0.25, fraction: 0.2 })
    await first.close()

    const second = createStore(name)
    stores.push(second)
    expect((await second.getBook(record.id))?.title).toBe('A Book')
    expect(await (await second.getFile(record.id))?.text()).toBe('kept')
    expect(await second.getPosition(record.id)).toEqual({ kind: 'pdf', page: 3, offset: 0.25, fraction: 0.2 })
  })
})

describe('browsers that cannot store Blobs (WebKit in private browsing)', () => {
  afterEach(() => vi.restoreAllMocks())

  it('stores the file and cover as bytes instead, and gives Blobs back', async () => {
    const put = IDBObjectStore.prototype.put
    const add = IDBObjectStore.prototype.add
    const refuseBlobs = (original: typeof put) =>
      function (this: IDBObjectStore, value: unknown, key?: IDBValidKey) {
        const hasBlob = value instanceof Blob || (typeof value === 'object' && value !== null && Object.values(value).some(v => v instanceof Blob))
        if (hasBlob) throw new DOMException('Blobs are not supported', 'UnknownError')
        return original.call(this, value, key)
      }
    vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(refuseBlobs(put))
    vi.spyOn(IDBObjectStore.prototype, 'add').mockImplementation(refuseBlobs(add))

    const store = newStore()
    const record = book({ cover: new Blob(['png'], { type: 'image/png' }) })
    await store.addBook(record, file('the book'))
    const saved = (await store.getBook(record.id))!
    expect(saved.cover).toBeInstanceOf(Blob)
    expect(saved.cover!.type).toBe('image/png')
    expect(await saved.cover!.text()).toBe('png')
    const stored = (await store.getFile(record.id))!
    expect(stored).toBeInstanceOf(Blob)
    expect(stored.type).toBe('application/epub+zip')
    expect(await stored.text()).toBe('the book')
    expect((await store.listBooks())[0]!.cover).toBeInstanceOf(Blob)

    // Saving a position rewrites the record; the cover must survive that.
    await store.savePosition(record.id, { kind: 'epub', cfi: 'epubcfi(/6/2!/4/2)', fraction: 0.5 })
    expect(await (await store.getBook(record.id))!.cover!.text()).toBe('png')
  })

  it('still refuses a duplicate book', async () => {
    const store = newStore()
    const record = book()
    await store.addBook(record, file())
    await expect(store.addBook({ ...book(), sha256: record.sha256 }, file())).rejects.toMatchObject({ name: 'ConstraintError' })
  })
})

describe('reading positions', () => {
  it('saves a position and copies its progress to the book record', async () => {
    const store = newStore()
    const record = book()
    await store.addBook(record, file())
    const position: ReadingPosition = { kind: 'epub', cfi: 'epubcfi(/6/8!/4/2/1:0)', fraction: 0.42 }

    await store.savePosition(record.id, position)
    expect(await store.getPosition(record.id)).toEqual(position)
    expect((await store.getBook(record.id))?.progress).toBe(0.42)
  })

  it('replaces the previous position', async () => {
    const store = newStore()
    const record = book({ format: 'pdf' })
    await store.addBook(record, file())
    await store.savePosition(record.id, { kind: 'pdf', page: 2, offset: 0, fraction: 0.1 })
    await store.savePosition(record.id, { kind: 'pdf', page: 9, offset: 0.5, fraction: 0.85 })
    expect(await store.getPosition(record.id)).toEqual({ kind: 'pdf', page: 9, offset: 0.5, fraction: 0.85 })
  })

  it('edits a book’s details and resets them to the file’s', async () => {
    const store = newStore()
    const record = book({ title: 'Emma', author: 'Austen, Jane', authorSort: 'Austen, Jane' })
    await store.addBook(record, file())

    // A new title keeps the author and its sort name.
    let updated = await store.updateDetails(record.id, { title: 'Emma (Annotated)', author: 'Austen, Jane' })
    expect(updated).toMatchObject({ title: 'Emma (Annotated)', author: 'Austen, Jane', authorSort: 'Austen, Jane' })
    expect(updated?.original).toEqual({ title: 'Emma', author: 'Austen, Jane', authorSort: 'Austen, Jane' })

    // A new author drops the file's sort name; the original stays the file's.
    updated = await store.updateDetails(record.id, { title: 'Emma', author: 'Jane Austen' })
    expect(updated?.author).toBe('Jane Austen')
    expect(updated && 'authorSort' in updated).toBe(false)
    expect(updated?.original).toEqual({ title: 'Emma', author: 'Austen, Jane', authorSort: 'Austen, Jane' })

    // No author at all is allowed.
    updated = await store.updateDetails(record.id, { title: 'Emma' })
    expect(updated && 'author' in updated).toBe(false)

    updated = await store.updateDetails(record.id, 'reset')
    expect(updated).toEqual(record)
    expect(await store.getBook(record.id)).toEqual(record)

    // Editing back to the file's details needs no "original" either.
    await store.updateDetails(record.id, { title: 'Other', author: 'Austen, Jane' })
    updated = await store.updateDetails(record.id, { title: 'Emma', author: 'Austen, Jane' })
    expect(updated).toEqual(record)
    expect(await store.updateDetails('no-such-book', 'reset')).toBeUndefined()
  })

  it('sets the Up next queue in one go, and forgets removed books', async () => {
    const store = newStore()
    const [a, b, c] = [book({ title: 'A' }), book({ title: 'B' }), book({ title: 'C' })]
    for (const record of [a, b, c]) await store.addBook(record, file())
    const queueOf = async () =>
      Object.fromEntries((await store.listBooks()).map(r => [r.title, r.queue]))

    await store.setQueue([c.id, a.id, 'no-such-book', c.id])
    expect(await queueOf()).toEqual({ A: 1, B: undefined, C: 0 })
    await store.setQueue([a.id])
    expect(await queueOf()).toEqual({ A: 0, B: undefined, C: undefined })
    expect('queue' in (await store.getBook(c.id))!).toBe(false)

    await store.removeBook(a.id)
    await store.setQueue([])
    expect(await queueOf()).toEqual({ B: undefined, C: undefined })
  })

  it('clears a position and the progress on the book record', async () => {
    const store = newStore()
    const record = book({ cover: new Blob(['png'], { type: 'image/png' }) })
    await store.addBook(record, file())
    await store.savePosition(record.id, { kind: 'pdf', page: 12, offset: 0.5, fraction: 0.4 })
    await store.clearPosition(record.id)
    expect(await store.getPosition(record.id)).toBeNull()
    const cleared = (await store.getBook(record.id))!
    expect(cleared.progress).toBeUndefined()
    expect(cleared.title).toBe(record.title)
    expect(await cleared.cover!.text()).toBe('png')
    expect(await store.getFile(record.id)).toBeDefined()
    // Clearing a book that is gone (or never read) is harmless.
    await store.clearPosition('no-such-book')
  })

  it('returns null for a book that was never opened', async () => {
    expect(await newStore().getPosition('missing')).toBeNull()
  })

  it('does not save a position for a book that no longer exists', async () => {
    const store = newStore()
    await store.savePosition('gone', { kind: 'pdf', page: 1, offset: 0, fraction: 0 })
    expect(await store.getPosition('gone')).toBeNull()
  })

  it('ignores a malformed stored position', async () => {
    const name = `test-bad-${++n}`
    const store = createStore(name)
    stores.push(store)
    const record = book()
    await store.addBook(record, file())
    await store.close()

    // Write a bad record directly, as an older version or a hand edit might.
    await new Promise<void>((resolve, reject) => {
      const req = indexedDB.open(name)
      req.onsuccess = () => {
        const tx = req.result.transaction('positions', 'readwrite')
        tx.objectStore('positions').put({ bookId: record.id, position: { kind: 'pdf', page: 'seven' } })
        tx.oncomplete = () => {
          req.result.close()
          resolve()
        }
        tx.onerror = () => reject(tx.error)
      }
      req.onerror = () => reject(req.error)
    })

    expect(await store.getPosition(record.id)).toBeNull()
  })
})

describe('settings', () => {
  it('starts with the defaults', async () => {
    expect(await newStore().getSettings()).toEqual(defaultSettings())
  })

  it('saves and reads settings', async () => {
    const store = newStore()
    const settings = { epub: { fontSize: 130, theme: 'sepia' as const }, pdf: { zoom: 1.5 }, library: { group: 'author' as const } }
    await store.saveSettings(settings)
    expect(await store.getSettings()).toEqual(settings)
  })

  it('replaces values that are missing or out of range with defaults', () => {
    expect(parseSettings(null)).toEqual(defaultSettings())
    expect(parseSettings({ epub: { fontSize: 5000, theme: 'neon' }, pdf: { zoom: -1 } })).toEqual(defaultSettings())
    expect(parseSettings({ epub: { theme: 'dark' } })).toEqual({
      epub: { fontSize: 100, theme: 'dark' },
      pdf: { zoom: 'fit-width' },
      library: { group: 'none' },
    })
    expect(parseSettings({ library: { group: 'author' } }).library.group).toBe('author')
    expect(parseSettings({ library: { group: 'publisher' } }).library.group).toBe('none')
    expect(parseSettings({ pdf: { zoom: 'fit-page' } }).pdf.zoom).toBe('fit-page')
  })
})
