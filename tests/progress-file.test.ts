import 'fake-indexeddb/auto'
import { afterEach, describe, expect, it } from 'vitest'
import { createStore, type BookRecord, type Store } from '../src/storage/db.ts'
import {
  exportProgress,
  importProgress,
  isEmptyExport,
  MAX_PROGRESS_FILE_SIZE,
  parseProgressFile,
  progressBlob,
  progressFileName,
  readProgressFile,
  summarizeImport,
  type ProgressEntry,
} from '../src/library/progress-file.ts'
import type { ReadingPosition } from '../src/reader/position.ts'

let n = 0
const stores: Store[] = []
const newStore = () => {
  const store = createStore(`progress-${++n}`)
  stores.push(store)
  return store
}
afterEach(async () => {
  for (const store of stores.splice(0)) await store.close()
})

const sha = (c: string) => c.repeat(64)
const book = (overrides: Partial<BookRecord> = {}): BookRecord => ({
  id: crypto.randomUUID(),
  title: 'A Book',
  format: 'pdf',
  fileName: 'a.pdf',
  size: 4,
  sha256: sha('a'),
  addedAt: 1000,
  ...overrides,
})
const blob = () => new Blob(['data'])
const pdf = (page: number, fraction: number): ReadingPosition => ({ kind: 'pdf', page, offset: 0, fraction })
const entry = (overrides: Partial<ProgressEntry> = {}): ProgressEntry => ({
  sha256: sha('a'),
  title: 'A Book',
  format: 'pdf',
  position: pdf(5, 0.5),
  updatedAt: 2000,
  ...overrides,
})

/** Exports from one store and imports into another, through the file's text. */
async function roundTrip(from: Store, to: Store) {
  const text = await progressBlob(await exportProgress(from)).text()
  return importProgress(to, await readProgressFile(new Blob([text])))
}

describe('exporting progress', () => {
  it('lists started and cleared books by SHA-256, and leaves out unread ones', async () => {
    const store = newStore()
    const read = book({ title: 'Read', sha256: sha('a') })
    const cleared = book({ title: 'Cleared', sha256: sha('b'), format: 'epub' })
    const unread = book({ title: 'Unread', sha256: sha('c') })
    for (const b of [read, cleared, unread]) await store.addBook(b, blob())
    await store.savePosition(read.id, pdf(3, 0.2), 5000)
    await store.savePosition(cleared.id, { kind: 'epub', cfi: 'epubcfi(/6/4!/4/2)', fraction: 0.3 }, 5000)
    await store.clearPosition(cleared.id, 6000)

    const file = await exportProgress(store, new Date('2026-12-23T10:00:00Z'))
    expect(file).toEqual({
      kind: 'folio-fox-progress',
      version: 1,
      exportedAt: '2026-12-23T10:00:00.000Z',
      books: [
        { sha256: sha('b'), title: 'Cleared', format: 'epub', position: null, updatedAt: 6000 },
        { sha256: sha('a'), title: 'Read', format: 'pdf', position: pdf(3, 0.2), updatedAt: 5000 },
      ],
    })
    // Nothing about the files themselves, or this browser's ids.
    const text = JSON.stringify(file)
    expect(text).not.toContain(read.id)
    expect(text).not.toContain('a.pdf')
  })

  it('names the file after the local date', () => {
    expect(progressFileName(new Date(2026, 0, 5, 23, 59))).toBe('folio-fox-progress-2026-01-05.json')
  })
})

describe('importing progress', () => {
  it('carries progress to another library that has the same files', async () => {
    const from = newStore()
    const to = newStore()
    const there = book({ id: 'there' })
    const here = book({ id: 'here' })
    await from.addBook(there, blob())
    await to.addBook(here, blob())
    await from.savePosition(there.id, pdf(7, 0.6), 5000)

    expect(await roundTrip(from, to)).toEqual({ updated: 1, unchanged: 0, queueUpdated: false, missing: [], skipped: 0 })
    expect(await to.getPosition(here.id)).toEqual(pdf(7, 0.6))
    expect((await to.getBook(here.id))?.progress).toBe(0.6)
  })

  it('keeps the newer position on each side', async () => {
    const store = newStore()
    const b = book()
    await store.addBook(b, blob())
    await store.savePosition(b.id, pdf(9, 0.9), 5000)

    const older = await importProgress(store, { entries: [entry({ updatedAt: 4000 })], skipped: 0, library: new Set<string>() })
    expect(older).toMatchObject({ updated: 0, unchanged: 1 })
    const same = await importProgress(store, { entries: [entry({ updatedAt: 5000 })], skipped: 0, library: new Set<string>() })
    expect(same).toMatchObject({ updated: 0, unchanged: 1 })
    expect(await store.getPosition(b.id)).toEqual(pdf(9, 0.9))

    const newer = await importProgress(store, { entries: [entry({ updatedAt: 6000 })], skipped: 0, library: new Set<string>() })
    expect(newer).toMatchObject({ updated: 1, unchanged: 0 })
    expect(await store.getPosition(b.id)).toEqual(pdf(5, 0.5))
  })

  it('takes a newer clear, and an older file does not undo a clear', async () => {
    const store = newStore()
    const b = book()
    await store.addBook(b, blob())
    await store.savePosition(b.id, pdf(9, 0.9), 5000)

    await importProgress(store, { entries: [entry({ position: null, updatedAt: 6000 })], skipped: 0, library: new Set<string>() })
    expect(await store.getPosition(b.id)).toBeNull()
    expect((await store.getBook(b.id))?.progress).toBeUndefined()

    const stale = await importProgress(store, { entries: [entry({ updatedAt: 5500 })], skipped: 0, library: new Set<string>() })
    expect(stale).toMatchObject({ updated: 0, unchanged: 1 })
    expect(await store.getPosition(b.id)).toBeNull()
  })

  it('lists books that are not in the library, and counts each book once', async () => {
    const store = newStore()
    await store.addBook(book(), blob())
    const summary = await importProgress(store, {
      entries: [
        entry({ updatedAt: 3000 }),
        entry({ updatedAt: 4000, position: pdf(8, 0.8) }),
        entry({ sha256: sha('f'), title: 'Zebra' }),
        entry({ sha256: sha('e'), title: 'Apple' }),
      ],
      skipped: 0,
      library: new Set<string>(),
    })
    expect(summary).toEqual({ updated: 1, unchanged: 0, queueUpdated: false, missing: ['Apple', 'Zebra'], skipped: 0 })
    expect((await store.listBooks())[0].progress).toBe(0.8)
  })

  it('skips an entry whose format does not match the book', async () => {
    const store = newStore()
    const b = book({ format: 'epub' })
    await store.addBook(b, blob())
    const summary = await importProgress(store, { entries: [entry()], skipped: 0, library: new Set<string>() })
    expect(summary).toMatchObject({ updated: 0, skipped: 1 })
    expect(await store.getPosition(b.id)).toBeNull()
  })

  it('summarises the result in a sentence', () => {
    expect(summarizeImport({ updated: 2, unchanged: 1, queueUpdated: false, missing: ['X'], skipped: 1 })).toBe(
      'Updated your progress in 2 books. 1 book was already up to date here. 1 book is not in this library. 1 damaged entry was skipped.',
    )
    expect(summarizeImport({ updated: 0, unchanged: 3, queueUpdated: false, missing: [], skipped: 0 })).toBe(
      'Nothing was updated. 3 books were already up to date here.',
    )
    expect(summarizeImport({ updated: 0, unchanged: 0, queueUpdated: true, missing: [], skipped: 0 })).toBe('Updated your Up next list.')
  })
})

describe('reading an untrusted progress file', () => {
  const valid = { kind: 'folio-fox-progress', version: 1, books: [entry()] }
  const text = (s: string) => new Blob([s])

  it('rejects files that are not progress files', async () => {
    for (const bad of ['not json', 'null', '[]', '{"kind":"something-else","version":1,"books":[]}', '{"kind":"folio-fox-progress","version":1}']) {
      await expect(readProgressFile(text(bad))).rejects.toThrow('This is not a Folio Fox progress file.')
    }
  })

  it('rejects a newer version and a file that is too large', async () => {
    await expect(readProgressFile(text(JSON.stringify({ ...valid, version: 2 })))).rejects.toThrow('newer version')
    const big = new Blob([new Uint8Array(MAX_PROGRESS_FILE_SIZE + 1)])
    await expect(readProgressFile(big)).rejects.toThrow('too large')
  })

  it('skips malformed entries and keeps the good ones', () => {
    const books = [
      entry(),
      null,
      'text',
      entry({ sha256: 'not-a-hash' }),
      entry({ sha256: sha('A') }),
      { ...entry(), format: 'mobi' },
      entry({ updatedAt: Number.NaN }),
      { ...entry(), updatedAt: '2000' },
      entry({ updatedAt: -1 }),
      { ...entry(), position: { kind: 'pdf', page: 0 } },
      { ...entry(), position: { kind: 'epub', cfi: 'javascript:alert(1)', fraction: 0 } },
      { ...entry(), position: { kind: 'epub', cfi: 'epubcfi(/6/2)', fraction: 0.1 } },
      { ...entry(), position: undefined },
      entry({ position: null }),
    ]
    const { entries, skipped } = parseProgressFile({ ...valid, books })
    expect(entries).toEqual([entry(), entry({ position: null })])
    expect(skipped).toBe(12)
  })

  it('tidies titles and keeps positions within range', () => {
    const { entries } = parseProgressFile({
      ...valid,
      books: [{ ...entry(), title: `  ${'x'.repeat(500)}  `, position: { kind: 'pdf', page: 2, offset: 9, fraction: -3, extra: '<b>' } }],
    })
    expect(entries[0].title).toBe('x'.repeat(300))
    expect(entries[0].position).toEqual({ kind: 'pdf', page: 2, offset: 1, fraction: 0 })
    expect(parseProgressFile({ ...valid, books: [{ ...entry(), title: 42 }] }).entries[0].title).toBe('Untitled')
  })
})

describe('the Up next queue in the file', () => {
  /** A library with books titled by letter, each with the SHA-256 'x' repeated. */
  async function library(...letters: string[]) {
    const store = newStore()
    const ids: Record<string, string> = {}
    for (const l of letters) {
      const record = book({ id: `${l}-${n}`, title: l.toUpperCase(), sha256: sha(l) })
      await store.addBook(record, blob())
      ids[l] = record.id
    }
    const queue = async () => (await store.listBooks()).filter(b => b.queue !== undefined).sort((a, b) => a.queue! - b.queue!).map(b => b.title)
    return { store, ids, queue }
  }
  const viaFile = async (file: Awaited<ReturnType<typeof exportProgress>>) =>
    readProgressFile(new Blob([JSON.stringify(file)]))

  it('exports the queue in order, once it has been used', async () => {
    const { store, ids } = await library('a', 'b', 'c')
    expect((await exportProgress(store)).queue).toBeUndefined()
    expect(isEmptyExport(await exportProgress(store))).toBe(true)

    await store.setQueue([ids.c, ids.a], 7000)
    const file = await exportProgress(store)
    expect(file.queue).toEqual({ updatedAt: 7000, books: [{ sha256: sha('c'), title: 'C' }, { sha256: sha('a'), title: 'A' }] })
    expect(file.library).toEqual([sha('a'), sha('b'), sha('c')])
    expect(isEmptyExport(file)).toBe(false)

    // An emptied queue is still exported: emptying it is a change too.
    await store.setQueue([], 8000)
    expect((await exportProgress(store)).queue).toEqual({ updatedAt: 8000, books: [] })
  })

  it('restores the queue into a library that never used it', async () => {
    const there = await library('a', 'b', 'c')
    await there.store.setQueue([there.ids.b, there.ids.c, there.ids.a], 5000)
    const here = await library('a', 'b', 'c')

    const summary = await importProgress(here.store, await viaFile(await exportProgress(there.store)))
    expect(summary).toMatchObject({ queueUpdated: true, missing: [] })
    expect(await here.queue()).toEqual(['B', 'C', 'A'])
    expect(await here.store.getQueueUpdatedAt()).toBe(5000)
    expect(summarizeImport(summary)).toBe('Updated your Up next list.')

    // Taking it again changes nothing.
    expect(await importProgress(here.store, await viaFile(await exportProgress(there.store)))).toMatchObject({ queueUpdated: false })
  })

  it('keeps the newer queue', async () => {
    const there = await library('a', 'b')
    await there.store.setQueue([there.ids.a, there.ids.b], 5000)
    const file = await viaFile(await exportProgress(there.store))

    const here = await library('a', 'b')
    await here.store.setQueue([here.ids.b], 6000)
    expect(await importProgress(here.store, file)).toMatchObject({ queueUpdated: false })
    expect(await here.queue()).toEqual(['B'])

    await here.store.setQueue([here.ids.b], 4000)
    expect(await importProgress(here.store, file)).toMatchObject({ queueUpdated: true })
    expect(await here.queue()).toEqual(['A', 'B'])
  })

  it('drops books the other library took off, but keeps books it does not have', async () => {
    // There: has a, b, c; queued a, then took b off.
    const there = await library('a', 'b', 'c')
    await there.store.setQueue([there.ids.a], 9000)
    // Here: has a, b, d; queued b and d earlier.
    const here = await library('a', 'b', 'd')
    await here.store.setQueue([here.ids.b, here.ids.d], 1000)

    await importProgress(here.store, await viaFile(await exportProgress(there.store)))
    // b was taken off there; d is unknown there, so it stays.
    expect(await here.queue()).toEqual(['A', 'D'])
  })

  it('lists queued books that are missing, and picks them up once added', async () => {
    const there = await library('a', 'b')
    await there.store.setQueue([there.ids.b, there.ids.a], 5000)
    const file = await viaFile(await exportProgress(there.store))

    const here = await library('a')
    expect(await importProgress(here.store, file)).toMatchObject({ queueUpdated: true, missing: ['B'] })
    expect(await here.queue()).toEqual(['A'])

    // Add the missing book and import the same file again.
    await here.store.addBook(book({ id: 'b-here', title: 'B', sha256: sha('b') }), blob())
    expect(await importProgress(here.store, file)).toMatchObject({ queueUpdated: true, missing: [] })
    expect(await here.queue()).toEqual(['B', 'A'])
  })

  it('leaves the queue alone for a file without one', async () => {
    const here = await library('a')
    await here.store.setQueue([here.ids.a], 5000)
    const old = { kind: 'folio-fox-progress', version: 1, exportedAt: '2026-01-01T00:00:00Z', books: [] }
    expect(await importProgress(here.store, await readProgressFile(new Blob([JSON.stringify(old)])))).toMatchObject({
      queueUpdated: false,
      skipped: 0,
    })
    expect(await here.queue()).toEqual(['A'])
  })

  it('checks the queue and library lists', () => {
    const base = { kind: 'folio-fox-progress', version: 1, books: [] }
    expect(parseProgressFile({ ...base, queue: 'nope' })).toMatchObject({ queue: undefined, skipped: 1 })
    expect(parseProgressFile({ ...base, queue: { updatedAt: -5, books: [] } })).toMatchObject({ queue: undefined, skipped: 1 })
    expect(parseProgressFile({ ...base, queue: { updatedAt: 5, books: {} } })).toMatchObject({ queue: undefined, skipped: 1 })

    const parsed = parseProgressFile({
      ...base,
      queue: { updatedAt: 5, books: [{ sha256: sha('a'), title: ' A ' }, null, { sha256: 'bad' }, { sha256: sha('a') }, { sha256: sha('b'), title: 7 }] },
      library: [sha('a'), 'bad', 42, sha('b')],
    })
    expect(parsed.queue).toEqual({ updatedAt: 5, books: [{ sha256: sha('a'), title: 'A' }, { sha256: sha('b'), title: 'Untitled' }] })
    expect(parsed.skipped).toBe(2)
    expect([...parsed.library]).toEqual([sha('a'), sha('b')])
  })
})
