import { addBooks, bookAction, expect, numberedPages, openBook, pdfFile, progressText, test } from './helpers.ts'

test.beforeEach(async ({ page }) => {
  await page.goto('/')
})

test('exports progress to a file and imports it back after the book was re-added', async ({ page, problems }) => {
  const guide = pdfFile('guide.pdf', { title: 'Field Guide', pages: numberedPages(10) })
  await addBooks(page, [guide, pdfFile('other.pdf', { title: 'Unread', pages: numberedPages(2) })])

  const tools = page.getByRole('region', { name: 'Reading progress' })
  await tools.getByRole('button', { name: 'Export progress' }).click()
  const nothing = page.getByRole('dialog', { name: 'Nothing to export yet' })
  await expect(nothing).toBeVisible()
  await nothing.getByRole('button', { name: 'OK', exact: true }).click()
  await expect(tools.getByRole('button', { name: 'Export progress' })).toBeFocused()

  await openBook(page, /Field Guide/)
  await expect(progressText(page)).toContainText('Page 1 of 10')
  await page.keyboard.press('End')
  await expect(progressText(page)).toContainText('Page 10 of 10')
  await page.getByRole('link', { name: 'Back to library' }).click()
  await bookAction(page, 'Field Guide', 'Add to Up next')
  await bookAction(page, 'Unread', 'Add to Up next')
  const queue = page.getByRole('region', { name: 'Up next' }).locator('.book-title')
  await expect(queue).toHaveText(['Field Guide', 'Unread'])

  const [download] = await Promise.all([page.waitForEvent('download'), tools.getByRole('button', { name: 'Export progress' }).click()])
  expect(download.suggestedFilename()).toMatch(/^folio-fox-progress-\d{4}-\d{2}-\d{2}\.json$/)
  // Chromium in the test container cancels every download before saving it, so
  // read the exported file from its blob: URL (still valid for a minute).
  expect(download.url()).toMatch(/^blob:/)
  const exported = JSON.parse(await page.evaluate(url => fetch(url).then(r => r.text()), download.url()))
  expect(exported).toMatchObject({ kind: 'folio-fox-progress', version: 1 })
  expect(exported.books).toHaveLength(1)
  expect(exported.books[0]).toMatchObject({ title: 'Field Guide', format: 'pdf', position: { kind: 'pdf', page: 10 } })
  expect(exported.queue.books.map((b: { title: string }) => b.title)).toEqual(['Field Guide', 'Unread'])
  expect(exported.library).toHaveLength(2)

  // Remove the book and add it again: a new record without progress.
  await bookAction(page, 'Field Guide', 'Remove book')
  await page.getByRole('dialog').getByRole('button', { name: 'Remove', exact: true }).click()
  await addBooks(page, [guide])
  await expect(page.locator('.book-card').getByRole('link', { name: /Field Guide/ })).toContainText('not started')
  await expect(queue).toHaveText(['Unread'])

  // Import the file, plus a book this library doesn't have.
  exported.books.push({ ...exported.books[0], sha256: 'f'.repeat(64), title: 'Missing Book' })
  await page.locator('.progress-tools input[type=file]').setInputFiles({
    name: 'progress.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(exported)),
  })
  const dialog = page.getByRole('dialog', { name: 'Progress imported' })
  await expect(dialog).toContainText('Updated your progress in 1 book. Updated your Up next list. 1 book is not in this library.')
  await expect(dialog.getByRole('listitem')).toHaveText(['Missing Book'])
  await dialog.getByRole('button', { name: 'OK', exact: true }).click()
  await expect(tools.getByRole('button', { name: 'Import progress' })).toBeFocused()
  await expect(page.locator('.book-progress')).toHaveText('100%')
  await expect(queue).toHaveText(['Field Guide', 'Unread'])

  await page.locator('.book-card').getByRole('link', { name: /Field Guide/ }).click()
  await expect(progressText(page)).toContainText('Page 10 of 10')
  expect(problems).toEqual([])
})

test('explains when a file is not a progress file', async ({ page, problems }) => {
  await addBooks(page, [pdfFile('a.pdf', { title: 'A', pages: numberedPages(1) })])
  await page.locator('.progress-tools input[type=file]').setInputFiles({
    name: 'notes.json',
    mimeType: 'application/json',
    buffer: Buffer.from('{"hello": "world"}'),
  })
  const dialog = page.getByRole('dialog', { name: 'Progress could not be imported' })
  await expect(dialog).toContainText('“notes.json”: This is not a Folio Fox progress file.')
  await dialog.getByRole('button', { name: 'OK', exact: true }).click()
  expect(problems).toEqual([])
})

test('hides the progress tools while the library is empty', async ({ page }) => {
  await expect(page.getByText('Your shelf is empty')).toBeVisible()
  await expect(page.getByRole('region', { name: 'Reading progress' })).toHaveCount(0)
})
