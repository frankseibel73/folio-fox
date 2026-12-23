import { describe, expect, it } from 'vitest'
import type { BookRecord } from '../src/storage/db.ts'
import { groupByAuthor, moveQueued, toggleQueued, upNext } from '../src/library/shelf.ts'

const book = (id: string, overrides: Partial<BookRecord> = {}): BookRecord => ({
  id,
  title: id,
  format: 'epub',
  fileName: `${id}.epub`,
  size: 1,
  sha256: id,
  addedAt: 1,
  ...overrides,
})
const ids = (books: BookRecord[]) => books.map(b => b.id)

describe('grouping by author', () => {
  it('sorts authors and their titles, with unknown authors last', () => {
    const groups = groupByAuthor([
      book('b', { title: 'Persuasion', author: 'Jane Austen' }),
      book('x', { title: 'Anonymous Pamphlet' }),
      book('a', { title: 'Emma', author: 'Jane Austen' }),
      book('c', { title: 'Middlemarch', author: 'George Eliot' }),
      book('y', { title: 'Blank Author', author: '   ' }),
    ])
    expect(groups.map(g => g.author)).toEqual(['George Eliot', 'Jane Austen', null])
    expect(groups.map(g => ids(g.books))).toEqual([['c'], ['a', 'b'], ['x', 'y']])
  })

  it('puts spellings that differ only in case or accents together, under the first one seen', () => {
    const groups = groupByAuthor([
      book('a', { author: 'Émile Zola' }),
      book('b', { author: 'emile zola' }),
      book('c', { author: 'Emile Zola ' }),
    ])
    expect(groups).toHaveLength(1)
    expect(groups[0].author).toBe('Émile Zola')
  })

  it('sorts numbers in titles naturally', () => {
    const [group] = groupByAuthor([book('a', { title: 'Part 10' }), book('b', { title: 'Part 2' })])
    expect(group.books.map(b => b.title)).toEqual(['Part 2', 'Part 10'])
  })
})

describe('the Up next queue', () => {
  const queued = [book('c', { queue: 2 }), book('x'), book('a', { queue: 0 }), book('b', { queue: 1 })]

  it('lists queued books in order', () => {
    expect(ids(upNext(queued))).toEqual(['a', 'b', 'c'])
  })

  it('adds a book at the end, or takes it out', () => {
    const queue = upNext(queued)
    expect(toggleQueued(queue, 'x')).toEqual(['a', 'b', 'c', 'x'])
    expect(toggleQueued(queue, 'b')).toEqual(['a', 'c'])
  })

  it('moves a book one place, and not past either end', () => {
    const queue = upNext(queued)
    expect(moveQueued(queue, 'b', -1)).toEqual(['b', 'a', 'c'])
    expect(moveQueued(queue, 'b', 1)).toEqual(['a', 'c', 'b'])
    expect(moveQueued(queue, 'a', -1)).toEqual(['a', 'b', 'c'])
    expect(moveQueued(queue, 'c', 1)).toEqual(['a', 'b', 'c'])
    expect(moveQueued(queue, 'x', 1)).toEqual(['a', 'b', 'c'])
  })
})
