import AxeBuilder from '@axe-core/playwright'
import type { Page } from '@playwright/test'
import { addBooks, bookAction, bookFrame, epubFile, expect, numberedPages, openBook, pdfFile, test } from './helpers.ts'
import { epub } from '../tests/fixtures/zip.ts'

// Automated accessibility checks (axe-core, WCAG 2.2 A and AA) on every
// screen and panel. The book text itself is the publisher's and isn't checked.

async function check(page: Page, what: string) {
  const { violations, passes } = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'])
    .analyze()
  const summary = violations.map(v => `${what}: ${v.id} (${v.impact}) ${v.help}\n  ${v.nodes.map(n => n.target.join(' ')).join('\n  ')}`)
  expect(summary).toEqual([])
  // A sanity check that axe really looked at the page.
  expect(passes.length, what).toBeGreaterThan(15)
}

const chapters = [1, 2].map(n => `<h1>Chapter ${n}</h1><p>Some text for chapter ${n}.</p>`)

test.beforeEach(async ({ page }) => {
  await page.goto('/')
})

test('library', async ({ page }) => {
  await check(page, 'empty library')
  await addBooks(page, [
    pdfFile('guide.pdf', { title: 'A Guide', author: 'Someone', pages: numberedPages(2) }),
    epubFile('story.epub', epub({ title: 'A Story', chapters })),
  ])
  await expect(page.locator('.book-card')).toHaveCount(2)
  await check(page, 'library with books')

  await page.getByRole('button', { name: 'Actions for A Guide' }).click()
  await check(page, 'actions sheet')
  await page.getByRole('dialog').getByRole('button', { name: 'Add to Up next' }).click()
  await page.getByLabel('Group').selectOption('author')
  await expect(page.getByRole('heading', { name: 'Someone' })).toBeVisible()
  await check(page, 'grouped library with Up next')
  await page.getByRole('searchbox', { name: 'Filter' }).fill('nothing like this')
  await expect(page.getByRole('button', { name: 'Clear filter' })).toBeVisible()
  await check(page, 'filter with no matches')
  await page.getByRole('button', { name: 'Clear filter' }).click()
  await bookAction(page, 'A Guide', 'Edit details')
  await check(page, 'edit details dialog')
  await page.getByRole('dialog').getByLabel('Title').fill('')
  await page.getByRole('dialog').getByRole('button', { name: 'Save' }).click()
  await check(page, 'edit details with an error')
  await page.keyboard.press('Escape')
  await bookAction(page, 'A Guide', 'Remove book')
  await check(page, 'remove dialog')
  await page.keyboard.press('Escape')

  await addBooks(page, [{ name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('text') }])
  await expect(page.getByRole('dialog')).toBeVisible()
  await check(page, 'import problem dialog')
})

test('PDF reader', async ({ page }) => {
  await addBooks(page, [pdfFile('guide.pdf', { title: 'A Guide', pages: numberedPages(3), outline: [{ title: 'Start', page: 1 }] })])
  await openBook(page, /A Guide/)
  await expect(page.locator('.pdf-page canvas').first()).toBeVisible()
  await check(page, 'PDF reader')
  await page.getByRole('button', { name: 'Contents' }).click()
  await check(page, 'PDF contents')
  await page.keyboard.press('Escape')
  await page.getByRole('button', { name: 'Display settings' }).click()
  await check(page, 'PDF settings')
})

test('EPUB reader in every theme', async ({ page }) => {
  await addBooks(page, [epubFile('story.epub', epub({ title: 'A Story', chapters }))])
  await openBook(page, /A Story/)
  await bookFrame(page, 'Some text for chapter 1.')
  await check(page, 'EPUB reader')
  await page.getByRole('button', { name: 'Contents' }).click()
  await check(page, 'EPUB contents')
  await page.keyboard.press('Escape')
  for (const theme of ['Sepia', 'Dark', 'Light']) {
    await page.getByRole('button', { name: 'Display settings' }).click()
    await page.getByRole('radio', { name: theme }).check()
    await check(page, `EPUB settings, ${theme}`)
    await page.keyboard.press('Escape')
    await check(page, `EPUB reader, ${theme}`)
  }
})

test('message for a missing book', async ({ page }) => {
  await page.goto('/#/read/no-such-book')
  await expect(page.getByRole('heading', { name: 'Book not found' })).toBeVisible()
  await check(page, 'book not found')
})

test.describe('dark mode', () => {
  test.use({ colorScheme: 'dark' })
  test('library and PDF reader', async ({ page }) => {
    await addBooks(page, [pdfFile('guide.pdf', { title: 'A Guide', pages: numberedPages(1) })])
    await expect(page.locator('.book-card')).toHaveCount(1)
    await check(page, 'dark library')
    await openBook(page, /A Guide/)
    await page.getByRole('button', { name: 'Display settings' }).click()
    await check(page, 'dark PDF settings')
  })

  test('a new reader in dark mode gets the dark EPUB theme', async ({ page }) => {
    await addBooks(page, [epubFile('story.epub', epub({ title: 'A Story', chapters }))])
    await openBook(page, /A Story/)
    await expect(page.locator('.reader')).toHaveAttribute('data-reading-theme', 'dark')
  })
})

test('works with the keyboard alone', async ({ page }) => {
  await addBooks(page, [epubFile('story.epub', epub({ title: 'A Story', chapters }))])
  await page.getByRole('link', { name: /A Story/ }).focus()
  await page.keyboard.press('Enter')
  await bookFrame(page, 'Some text for chapter 1.')
  await expect(page.locator('.epub-stage')).toBeFocused()

  // Contents: focus goes to the current chapter, and back to the button on close.
  await page.keyboard.press('c')
  await expect(page.getByRole('button', { name: 'Chapter 1' })).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(page.getByRole('button', { name: 'Contents' })).toBeFocused()

  // F hides the toolbars; moving focus into them brings them back.
  await page.keyboard.press('f')
  await expect(page.locator('.reader')).toHaveClass(/immersive/)
  await page.keyboard.press('Escape')
  await expect(page.locator('.reader')).not.toHaveClass(/immersive/)
  await page.keyboard.press('f')
  await page.keyboard.press('Shift+Tab')
  await expect(page.locator('.reader')).not.toHaveClass(/immersive/)

  // The settings panel lists the shortcuts.
  await page.getByRole('button', { name: 'Display settings' }).focus()
  await page.keyboard.press('Enter')
  await page.getByText('Keyboard shortcuts').click()
  await expect(page.getByRole('dialog', { name: 'Display' })).toContainText('Hide or show the toolbars')
})
