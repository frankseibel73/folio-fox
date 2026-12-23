import { addBooks, bookAction, expect, numberedPages, openBook, pdfFile, progressText, test } from './helpers.ts'

test.beforeEach(async ({ page }) => {
  await page.goto('/')
})

test('starts with an empty, labelled library', async ({ page, problems }) => {
  await expect(page.getByRole('heading', { name: 'Your library' })).toBeVisible()
  await expect(page.getByText('Your shelf is empty')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Add books' })).toBeVisible()
  expect(problems).toEqual([])
})

test('adds a PDF with its title, author and cover', async ({ page, problems }) => {
  await addBooks(page, [pdfFile('handbook.pdf', { title: 'Fox Handbook', author: 'R. Fox', pages: numberedPages(3) })])
  const card = page.getByRole('link', { name: /Fox Handbook/ })
  await expect(card).toBeVisible()
  await expect(card).toContainText('R. Fox')
  await expect(card.locator('img')).toHaveCount(1)
  await expect(page.getByRole('status').filter({ hasText: 'Added 1 book.' })).toBeAttached()
  expect(problems).toEqual([])
})

test('names a PDF without metadata after its file', async ({ page }) => {
  await addBooks(page, [pdfFile('field_notes.pdf', { pages: numberedPages(1) })])
  await expect(page.getByRole('link', { name: /field notes/ })).toBeVisible()
})

test('keeps books after a reload', async ({ page }) => {
  await addBooks(page, [pdfFile('kept.pdf', { title: 'Kept Book', pages: numberedPages(1) })])
  await expect(page.getByRole('link', { name: /Kept Book/ })).toBeVisible()
  await page.reload()
  await expect(page.getByRole('link', { name: /Kept Book/ })).toBeVisible()
})

test('turns away a duplicate', async ({ page }) => {
  const file = pdfFile('twice.pdf', { title: 'Twice', pages: numberedPages(1) })
  await addBooks(page, [file])
  await expect(page.getByRole('link', { name: /Twice/ })).toBeVisible()
  await addBooks(page, [{ ...file, name: 'twice-copy.pdf' }])
  await expect(page.getByRole('status').filter({ hasText: 'already in your library' })).toBeAttached()
  await expect(page.locator('.book-card')).toHaveCount(1)
})

test('explains unsupported, damaged and protected files', async ({ page, problems }) => {
  await addBooks(page, [
    { name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('just text') },
    { name: 'broken.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.7\nthis is not really a pdf') },
    pdfFile('locked.pdf', { title: 'Locked', pages: numberedPages(1), encrypted: true }),
  ])
  const dialog = page.getByRole('dialog', { name: 'Some files could not be added' })
  await expect(dialog).toBeVisible()
  await expect(dialog).toContainText("notes.txt This file type isn't supported.")
  await expect(dialog).toContainText('broken.pdf The file seems to be damaged')
  await expect(dialog).toContainText('locked.pdf This book can\'t be opened. It needs a password.')
  await dialog.getByRole('button', { name: 'OK' }).click()
  await expect(page.locator('.book-card')).toHaveCount(0)
  // pdf.js logs its own warnings for the damaged file; nothing else should go wrong.
  expect(problems.filter(p => !/pdf|Invalid|password/i.test(p))).toEqual([])
})

test('removes a book after asking', async ({ page }) => {
  await addBooks(page, [pdfFile('gone.pdf', { title: 'Soon Gone', pages: numberedPages(1) })])
  await bookAction(page, 'Soon Gone', 'Remove book')
  const dialog = page.getByRole('dialog', { name: 'Remove this book?' })
  await expect(dialog.getByRole('button', { name: 'Keep it' })).toBeFocused()
  await dialog.getByRole('button', { name: 'Keep it' }).click()
  await expect(page.locator('.book-card')).toHaveCount(1)

  await expect(page.getByRole('button', { name: 'Actions for Soon Gone' })).toBeFocused()
  await bookAction(page, 'Soon Gone', 'Remove book')
  await page.getByRole('dialog').getByRole('button', { name: 'Remove', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Add books' })).toBeFocused()
  await expect(page.getByText('Your shelf is empty')).toBeVisible()
})

test('sends the security headers', async ({ page }) => {
  const response = await page.request.get('/')
  const csp = response.headers()['content-security-policy']
  expect(csp).toContain("script-src 'self';")
  expect(csp).toContain("frame-ancestors 'self'")
  expect(response.headers()['x-content-type-options']).toBe('nosniff')
})

test('clears the progress in a book after asking', async ({ page, problems }) => {
  await addBooks(page, [pdfFile('long.pdf', { title: 'Long Read', pages: numberedPages(10) })])
  // Not started: the actions sheet has no "Clear progress".
  await page.getByRole('button', { name: 'Actions for Long Read' }).click()
  await expect(page.getByRole('dialog', { name: 'Long Read' })).toContainText('Not started')
  await expect(page.getByRole('dialog').getByRole('button', { name: 'Clear progress' })).toHaveCount(0)
  await page.keyboard.press('Escape')

  await openBook(page, /Long Read/)
  await expect(progressText(page)).toContainText('Page 1 of 10')
  await page.keyboard.press('End')
  await expect(progressText(page)).toContainText('Page 10 of 10')
  await page.getByRole('link', { name: 'Back to library' }).click()
  await expect(page.locator('.book-progress')).toHaveText('100%')

  // Keep it: nothing changes.
  await bookAction(page, 'Long Read', 'Clear progress')
  const dialog = page.getByRole('dialog', { name: 'Clear your progress?' })
  await expect(dialog).toContainText('Your place in “Long Read” will be forgotten')
  await expect(dialog.getByRole('button', { name: 'Keep it' })).toBeFocused()
  await dialog.getByRole('button', { name: 'Keep it' }).click()
  await expect(page.locator('.book-progress')).toHaveText('100%')

  await expect(page.getByRole('button', { name: 'Actions for Long Read' })).toBeFocused()

  // Clear it: the progress goes, and focus goes back to the book's actions.
  await bookAction(page, 'Long Read', 'Clear progress')
  await dialog.getByRole('button', { name: 'Clear progress' }).click()
  await expect(page.locator('.book-progress')).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Actions for Long Read' })).toBeFocused()
  await expect(page.getByRole('link', { name: /Long Read/ })).toContainText('not started')

  // It opens at the beginning, also after a reload.
  await page.reload()
  await openBook(page, /Long Read/)
  await expect(progressText(page)).toContainText('Page 1 of 10')
  expect(problems).toEqual([])
})
