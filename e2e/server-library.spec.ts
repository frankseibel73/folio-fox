import { access, mkdir, readdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { addBooks, bookAction, epubFile, expect, numberedPages, openBook, pdfFile, test } from './helpers.ts'
import { epub } from '../tests/fixtures/zip.ts'
import { makePdf } from '../tests/fixtures/pdf.ts'

// The library folder of the server on port 8001 (see playwright.config.ts).
// The tests share it, so they run in order and build on each other.
const LIBRARY_DIR = '/tmp/folio-fox-e2e-library'
test.describe.configure({ mode: 'serial' })

const put = async (path: string, bytes: Uint8Array) => {
  const file = join(LIBRARY_DIR, ...path.split('/'))
  await mkdir(join(file, '..'), { recursive: true })
  await writeFile(file, bytes)
}

test.beforeEach(async ({ page }) => {
  await page.goto('/')
  await expect(page.getByRole('heading', { name: 'Your library' })).toBeVisible()
})

test('starts empty, and says the books are on the server', async ({ page, problems }) => {
  await expect(page.getByText('Your shelf is empty')).toBeVisible()
  await expect(page.getByText('Books are kept on the server, in its library folder')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Refresh' })).toBeVisible()
  expect(problems).toEqual([])
})

test('finds books put in the folder when Refresh is chosen, with their details', async ({ page, problems }) => {
  await put('Fiction/Novels/folder_story.epub', epub({ title: 'Folder Story', author: 'Ann Writer', chapters: ['<p>From the folder.</p>'] }))
  await put('manual.pdf', makePdf({ title: 'Folder Manual', pages: numberedPages(3) }))

  await page.getByRole('button', { name: 'Refresh' }).click()
  await expect(page.getByRole('status').filter({ hasText: 'Found 2 new books.' })).toBeAttached()
  // The titles start as file names, then come from the books.
  await expect(page.getByRole('link', { name: /Folder Story/ })).toContainText('Ann Writer')
  await expect(page.getByRole('link', { name: /Folder Manual/ })).toBeVisible()
  await expect(page.locator('.book-card')).toHaveCount(2)

  await page.getByRole('button', { name: 'Refresh' }).click()
  await expect(page.getByRole('status').filter({ hasText: 'No new books.' })).toBeAttached()
  expect(problems).toEqual([])
})

test('opens a book from the folder and keeps the place on the server', async ({ page, browser, problems }) => {
  await openBook(page, /Folder Manual/)
  await expect(page.locator('.pdf-page canvas').first()).toBeVisible()
  await page.keyboard.press('End')
  await expect(page.locator('.progress-text')).toContainText('3')
  await page.getByRole('link', { name: 'Back to library' }).click()
  const card = page.getByRole('link', { name: /Folder Manual/ })
  await expect(card).not.toContainText('not started')
  await expect(card).toHaveAccessibleName(/read$/)

  // Another browser, with no storage of its own, sees the same place.
  const other = await browser.newContext()
  const otherPage = await other.newPage()
  await otherPage.goto('/')
  await expect(otherPage.getByRole('link', { name: /Folder Manual/ })).toHaveAccessibleName(/read$/)
  await other.close()
  expect(problems).toEqual([])
})

test('adds books from the app into the folder', async ({ page, problems }) => {
  await addBooks(page, [
    pdfFile('uploaded.pdf', { title: 'Uploaded Guide', pages: numberedPages(1) }),
    epubFile('upload story.epub', epub({ title: 'Uploaded Story', chapters: ['<p>Sent from the app.</p>'] })),
  ])
  await expect(page.getByRole('status').filter({ hasText: 'Added 2 books.' })).toBeAttached()
  await expect(page.getByRole('link', { name: /Uploaded Guide/ })).toBeVisible()
  expect(await readdir(LIBRARY_DIR)).toEqual(expect.arrayContaining(['uploaded.pdf', 'upload story.epub']))

  await page.reload()
  await openBook(page, /Uploaded Story/)
  await expect(page.locator('.reader')).toBeVisible()
  await page.getByRole('link', { name: 'Back to library' }).click()
  await expect(page.locator('.book-card')).toHaveCount(4)
  expect(problems).toEqual([])
})

test('removing a book takes it off the shelf and leaves its file', async ({ page, problems }) => {
  await bookAction(page, 'Uploaded Guide', 'Remove book')
  const dialog = page.getByRole('dialog', { name: 'Remove this book?' })
  await expect(dialog).toContainText('Its file stays in the library folder on the server')
  await dialog.getByRole('button', { name: 'Remove' }).click()
  await expect(page.getByRole('link', { name: /Uploaded Guide/ })).toHaveCount(0)
  await access(join(LIBRARY_DIR, 'uploaded.pdf'))

  await page.getByRole('button', { name: 'Refresh' }).click()
  await expect(page.getByRole('status').filter({ hasText: 'No new books.' })).toBeAttached()
  await expect(page.getByRole('link', { name: /Uploaded Guide/ })).toHaveCount(0)
  expect(problems).toEqual([])
})
