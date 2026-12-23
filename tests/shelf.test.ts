import { describe, expect, it } from 'vitest'
import type { BookRecord } from '../src/storage/db.ts'
import { authorKey, authorSortKey, filterBooks, groupByAuthor, moveQueued, nameFirst, toggleQueued, upNext } from '../src/library/shelf.ts'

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

describe('filtering by title or author', () => {
  const shelf = [
    book('azkaban', { title: 'Harry Potter and the Prisoner of Azkaban', author: 'J. K. Rowling & Mary Grandpré' }),
    book('fellowship', { title: 'The Fellowship of the Ring', author: 'Tolkien, J.R.R.' }),
    book('emma', { title: 'Emma', author: 'Jane Austen' }),
    book('nameless', { title: 'Brontë’s Notes' }),
  ]
  const filter = (query: string) => ids(filterBooks(shelf, query))

  it('keeps every book for an empty query', () => {
    expect(filter('')).toEqual(ids(shelf))
    expect(filter('   ')).toEqual(ids(shelf))
  })

  it('matches parts of the title or the author, ignoring case', () => {
    expect(filter('azka')).toEqual(['azkaban'])
    expect(filter('AUSTEN')).toEqual(['emma'])
    expect(filter('the')).toEqual(['azkaban', 'fellowship'])
  })

  it('needs every word, in any order, across title and author', () => {
    expect(filter('rowling azkaban')).toEqual(['azkaban'])
    expect(filter('azkaban austen')).toEqual([])
  })

  it('ignores accents, apostrophes and punctuation', () => {
    expect(filter('grandpre')).toEqual(['azkaban'])
    expect(filter('brontes')).toEqual(['nameless'])
    expect(filter('j.k.')).toEqual(['azkaban'])
    expect(filter('j. r. r.')).toEqual(['fellowship'])
  })

  it('finds initials written with dots or spaces, and "Last, First" names either way', () => {
    expect(filter('jk rowling')).toEqual(['azkaban'])
    expect(filter('jrr tolkien')).toEqual(['fellowship'])
    expect(filter('tolkien jrr')).toEqual(['fellowship'])
  })
})

describe('grouping by author', () => {
  it('sorts authors and their titles, with unknown authors last', () => {
    const groups = groupByAuthor([
      book('b', { title: 'Persuasion', author: 'Jane Austen' }),
      book('x', { title: 'Anonymous Pamphlet' }),
      book('a', { title: 'Emma', author: 'Jane Austen' }),
      book('c', { title: 'Middlemarch', author: 'George Eliot' }),
      book('y', { title: 'Blank Author', author: '   ' }),
    ])
    // By last name: Austen before Eliot.
    expect(groups.map(g => g.author)).toEqual(['Jane Austen', 'George Eliot', null])
    expect(groups.map(g => ids(g.books))).toEqual([['a', 'b'], ['c'], ['x', 'y']])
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

describe('matching author names', () => {
  it('treats spellings of the same name as one author', () => {
    const same = [
      ['J.R.R. Tolkien', 'J. R. R. Tolkien', 'JRR Tolkien', 'j r r tolkien', 'Tolkien, J. R. R.', 'Tolkien, J.R.R.'],
      ['Jane Austen', 'Austen, Jane', 'jane  austen', ' Jane Austen '],
      ['Émile Zola', 'Emile Zola', 'Zola, Émile'],
      ['Jean-Paul Sartre', 'Jean Paul Sartre'],
      ['Flannery O’Connor', "Flannery O'Connor", 'Flannery OConnor'],
      ['Ursula K. Le Guin', 'Ursula K Le Guin'],
    ]
    for (const names of same) expect(new Set(names.map(authorKey)), names.join(' / ')).toHaveLength(1)
  })

  it('keeps different authors apart', () => {
    const different = ['Jane Austen', 'Jane Austin', 'J. Austen', 'Austen', 'Charlotte Brontë', 'Emily Brontë', 'Anne Brontë']
    expect(new Set(different.map(authorKey))).toHaveLength(different.length)
    // Several authors stay one group of their own.
    expect(authorKey('Neil Gaiman and Terry Pratchett')).not.toBe(authorKey('Neil Gaiman'))
  })

  it('turns "Last, First" round, but not several names', () => {
    expect(nameFirst('Austen, Jane')).toBe('Jane Austen')
    expect(nameFirst('Jane Austen')).toBe('Jane Austen')
    expect(nameFirst('A, B and C')).toBe('A, B and C')
    expect(nameFirst('One, Two, Three')).toBe('One, Two, Three')
  })

  it('sorts by the book’s sort name, or by a guessed last name', () => {
    expect(authorSortKey('Jane Austen', 'Austen, Jane')).toBe('Austen, Jane')
    expect(authorSortKey('Jane Austen')).toBe('Austen Jane')
    expect(authorSortKey('Martin Luther King Jr.')).toBe('King Martin Luther Jr.')
    expect(authorSortKey('Homer')).toBe('Homer')
    expect(authorSortKey('Austen, Jane')).toBe('Austen, Jane')
    expect(authorSortKey('Neil Gaiman and Terry Pratchett')).toBe('Gaiman Neil')
  })

  it('groups different spellings under the most common plain one, sorted by last name', () => {
    const groups = groupByAuthor([
      book('t1', { author: 'Tolkien, J. R. R.' }),
      book('t2', { author: 'J.R.R. Tolkien' }),
      book('t3', { author: 'J.R.R. Tolkien' }),
      book('t4', { author: 'J. R. R. Tolkien' }),
      book('a1', { author: 'Austen, Jane' }),
      book('w1', { author: 'Virginia Woolf', authorSort: 'Woolf, Virginia' }),
      book('b1', { author: 'Anne Brontë' }),
    ])
    expect(groups.map(g => g.author)).toEqual(['Jane Austen', 'Anne Brontë', 'J.R.R. Tolkien', 'Virginia Woolf'])
    expect(groups.find(g => g.author === 'J.R.R. Tolkien')!.books).toHaveLength(4)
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
