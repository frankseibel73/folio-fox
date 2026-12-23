import { networkInterfaces } from 'node:os'
import { addBooks, epubFile, expect, test } from './helpers.ts'
import { epub } from '../tests/fixtures/zip.ts'

// Opened over plain HTTP at a network address (not localhost), the page isn't
// a secure context and the browser hides the Web Crypto API. Folio Fox must
// say so instead of failing with a vague message.
test('explains that adding books needs HTTPS', async ({ page }) => {
  const ip = Object.values(networkInterfaces())
    .flat()
    .find(i => i?.family === 'IPv4' && !i.internal)?.address
  test.skip(!ip, 'no network address to test with')
  await page.goto(`http://${ip}:8000/`)
  expect(await page.evaluate(() => window.isSecureContext)).toBe(false)
  await expect(page.getByRole('note')).toContainText('opened over HTTPS')

  await addBooks(page, [epubFile('book.epub', epub({ title: 'A Book' }))])
  const dialog = page.getByRole('dialog', { name: 'A file could not be added' })
  await expect(dialog).toContainText('book.epub Books can only be added when Folio Fox is opened over HTTPS')
})
