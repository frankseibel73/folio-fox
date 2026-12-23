import { addBooks, bookAction, epubFile, expect, numberedPages, pdfFile, test } from './helpers.ts'
import { epub } from '../tests/fixtures/zip.ts'

test.beforeEach(async ({ page }) => {
  await page.goto('/')
})

const headings = (page: import('@playwright/test').Page) => page.locator('.author-group h3')
const titlesIn = (page: import('@playwright/test').Page, author: string) =>
  page.getByRole('region', { name: author }).locator('.book-title')

test('groups books by author and remembers the choice', async ({ page, problems }) => {
  await addBooks(page, [
    pdfFile('p.pdf', { title: 'Persuasion', author: 'Jane Austen', pages: numberedPages(1) }),
    epubFile('m.epub', epub({ title: 'Middlemarch', author: 'George Eliot', chapters: ['<p>One</p>'] })),
    pdfFile('e.pdf', { title: 'Emma', author: 'Jane Austen', pages: numberedPages(1) }),
    pdfFile('n.pdf', { title: 'Nameless', pages: numberedPages(1) }),
  ])
  await expect(page.locator('.book-card')).toHaveCount(4)
  await expect(headings(page)).toHaveCount(0)

  await page.getByLabel('Group').selectOption('author')
  await expect(headings(page)).toHaveText(['Jane Austen', 'George Eliot', 'Unknown author'])
  await expect(titlesIn(page, 'Jane Austen')).toHaveText(['Emma', 'Persuasion'])
  await expect(titlesIn(page, 'Unknown author')).toHaveText(['Nameless'])

  await page.reload()
  await expect(page.getByLabel('Group')).toHaveValue('author')
  await expect(headings(page)).toHaveCount(3)

  await page.getByLabel('Group').selectOption('none')
  await expect(headings(page)).toHaveCount(0)
  await expect(page.locator('.book-card')).toHaveCount(4)
  expect(problems).toEqual([])
})

test('queues books in Up next, reorders them and takes them off', async ({ page, problems }) => {
  await addBooks(page, ['First', 'Second', 'Third'].map(title => pdfFile(`${title}.pdf`, { title, pages: numberedPages(1) })))
  const queue = page.getByRole('region', { name: 'Up next' })
  await expect(queue).toHaveCount(0)

  for (const title of ['Second', 'First', 'Third']) {
    await bookAction(page, title, 'Add to Up next')
    await expect(page.getByRole('button', { name: `Actions for ${title}` })).toBeFocused()
  }
  const queued = queue.locator('.book-title')
  await expect(queued).toHaveText(['Second', 'First', 'Third'])

  // Move with the keyboard: focus stays on the moved book's button.
  const earlier = queue.getByRole('button', { name: 'Move earlier: First' })
  await earlier.focus()
  await page.keyboard.press('Enter')
  await expect(queued).toHaveText(['First', 'Second', 'Third'])
  // Now first: "earlier" is disabled, so focus moved to "later".
  await expect(queue.getByRole('button', { name: 'Move earlier: First' })).toBeDisabled()
  await expect(queue.getByRole('button', { name: 'Move later: First' })).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(queued).toHaveText(['Second', 'First', 'Third'])
  await expect(queue.getByRole('button', { name: 'Move later: First' })).toBeFocused()

  // The actions sheet knows the book is queued.
  await page.getByRole('button', { name: 'Actions for Third' }).click()
  await expect(page.getByRole('dialog').getByRole('button', { name: 'Add to Up next' })).toHaveCount(0)
  await page.getByRole('dialog').getByRole('button', { name: 'Remove from Up next' }).click()
  await expect(queued).toHaveText(['Second', 'First'])

  // Taking one off in the list moves focus to the next one.
  await queue.getByRole('button', { name: 'Remove from Up next: Second' }).click()
  await expect(queued).toHaveText(['First'])
  await expect(queue.getByRole('button', { name: 'Remove from Up next: First' })).toBeFocused()

  // The queue survives a reload and opens the book.
  await page.reload()
  await expect(queued).toHaveText(['First'])
  await queue.getByRole('link', { name: /First/ }).click()
  await expect(page.locator('.reader')).toBeVisible()
  await page.getByRole('link', { name: 'Back to library' }).click()

  // Removing a book also takes it off the queue.
  await bookAction(page, 'First', 'Remove book')
  await page.getByRole('dialog').getByRole('button', { name: 'Remove', exact: true }).click()
  await expect(page.locator('.book-card')).toHaveCount(2)
  await expect(queue).toHaveCount(0)
  expect(problems).toEqual([])
})

test('matches spellings of an author, and edits details to fix the rest', async ({ page, problems }) => {
  await addBooks(page, [
    pdfFile('e.pdf', { title: 'Emma', author: 'Jane Austen', pages: numberedPages(1) }),
    pdfFile('p.pdf', { title: 'Persuasion', author: 'Jane Austin', pages: numberedPages(1) }),
    pdfFile('h.pdf', { title: 'The Hobbit', author: 'Tolkien, J. R. R.', pages: numberedPages(1) }),
    pdfFile('s.pdf', { title: 'The Silmarillion', author: 'J.R.R. Tolkien', pages: numberedPages(1) }),
  ])
  await page.getByLabel('Group').selectOption('author')
  // Spellings are matched; a real misspelling is not. Sorted by last name.
  await expect(headings(page)).toHaveText(['Jane Austen', 'Jane Austin', 'J.R.R. Tolkien'])
  await expect(titlesIn(page, 'J.R.R. Tolkien')).toHaveText(['The Hobbit', 'The Silmarillion'])

  // Fix the author.
  await bookAction(page, 'Persuasion', 'Edit details')
  const dialog = page.getByRole('dialog', { name: 'Edit details' })
  await expect(dialog.getByLabel('Title')).toBeFocused()
  await expect(dialog.getByLabel('Title')).toHaveValue('Persuasion')
  await expect(dialog.getByRole('button', { name: 'Use the book’s details' })).toHaveCount(0)
  await dialog.getByLabel('Author').fill('Jane Austen')
  await dialog.getByLabel('Author').press('Enter')
  await expect(dialog).toBeHidden()
  await expect(headings(page)).toHaveText(['Jane Austen', 'J.R.R. Tolkien'])
  await expect(titlesIn(page, 'Jane Austen')).toHaveText(['Emma', 'Persuasion'])
  await expect(page.getByRole('button', { name: 'Actions for Persuasion' })).toBeFocused()

  // A title is required.
  await bookAction(page, 'The Hobbit', 'Edit details')
  await dialog.getByLabel('Title').fill('   ')
  await dialog.getByRole('button', { name: 'Save' }).click()
  await expect(dialog.getByText('A book needs a title.')).toBeVisible()
  await expect(dialog.getByLabel('Title')).toBeFocused()
  await dialog.getByLabel('Title').fill('The Hobbit, or There and Back Again')
  await dialog.getByRole('button', { name: 'Save' }).click()
  await expect(titlesIn(page, 'J.R.R. Tolkien')).toHaveText(['The Hobbit, or There and Back Again', 'The Silmarillion'])

  // Edits survive a reload, and the dialog shows the file's own details.
  await page.reload()
  await bookAction(page, 'Persuasion', 'Edit details')
  await expect(dialog).toContainText('the book’s own details: “Persuasion” by Jane Austin')
  await dialog.getByRole('button', { name: 'Use the book’s details' }).click()
  await expect(headings(page)).toHaveText(['Jane Austen', 'Jane Austin', 'J.R.R. Tolkien'])

  // Cancel changes nothing.
  await bookAction(page, 'The Silmarillion', 'Edit details')
  await dialog.getByLabel('Author').fill('Someone Else')
  await dialog.getByRole('button', { name: 'Cancel' }).click()
  await expect(titlesIn(page, 'J.R.R. Tolkien')).toHaveText(['The Hobbit, or There and Back Again', 'The Silmarillion'])
  expect(problems).toEqual([])
})
