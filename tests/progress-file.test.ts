import 'fake-indexeddb/auto'
import { afterEach, describe, expect, it } from 'vitest'
import { createStore, type BookRecord, type Store } from '../src/storage/db.ts'
import {
  exportProgress,
  importProgress,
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

    expect(await roundTrip(from, to)).toEqual({ updated: 1, unchanged: 0, missing: [], skipped: 0 })
    expect(await to.getPosition(here.id)).toEqual(pdf(7, 0.6))
    expect((await to.getBook(here.id))?.progress).toBe(0.6)
  })

  it('keeps the newer position on each side', async () => {
    const store = newStore()
    const b = book()
    await store.addBook(b, blob())
    await store.savePosition(b.id, pdf(9, 0.9), 5000)

    const older = await importProgress(store, { entries: [entry({ updatedAt: 4000 })], skipped: 0 })
    expect(older).toMatchObject({ updated: 0, unchanged: 1 })
    const same = await importProgress(store, { entries: [entry({ updatedAt: 5000 })], skipped: 0 })
    expect(same).toMatchObject({ updated: 0, unchanged: 1 })
    expect(await store.getPosition(b.id)).toEqual(pdf(9, 0.9))

    const newer = await importProgress(store, { entries: [entry({ updatedAt: 6000 })], skipped: 0 })
    expect(newer).toMatchObject({ updated: 1, unchanged: 0 })
    expect(await store.getPosition(b.id)).toEqual(pdf(5, 0.5))
  })

  it('takes a newer clear, and an older file does not undo a clear', async () => {
    const store = newStore()
    const b = book()
    await store.addBook(b, blob())
    await store.savePosition(b.id, pdf(9, 0.9), 5000)

    await importProgress(store, { entries: [entry({ position: null, updatedAt: 6000 })], skipped: 0 })
    expect(await store.getPosition(b.id)).toBeNull()
    expect((await store.getBook(b.id))?.progress).toBeUndefined()

    const stale = await importProgress(store, { entries: [entry({ updatedAt: 5500 })], skipped: 0 })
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
    })
    expect(summary).toEqual({ updated: 1, unchanged: 0, missing: ['Apple', 'Zebra'], skipped: 0 })
    expect((await store.listBooks())[0].progress).toBe(0.8)
  })

  it('skips an entry whose format does not match the book', async () => {
    const store = newStore()
    const b = book({ format: 'epub' })
    await store.addBook(b, blob())
    const summary = await importProgress(store, { entries: [entry()], skipped: 0 })
    expect(summary).toMatchObject({ updated: 0, skipped: 1 })
    expect(await store.getPosition(b.id)).toBeNull()
  })

  it('summarises the result in a sentence', () => {
    expect(summarizeImport({ updated: 2, unchanged: 1, missing: ['X'], skipped: 1 })).toBe(
      'Updated your progress in 2 books. 1 book was already up to date here. 1 book is not in this library. 1 damaged entry was skipped.',
    )
    expect(summarizeImport({ updated: 0, unchanged: 3, missing: [], skipped: 0 })).toBe(
      'No progress was updated. 3 books were already up to date here.',
    )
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
