import { readdirSync } from 'node:fs'
import type { Page } from '@playwright/test'
import { addBooks, expect, numberedPages, openBook, pdfFile, progressText, test } from './helpers.ts'

const handbook = pdfFile('handbook.pdf', {
  title: 'Fox Handbook',
  pages: [...numberedPages(30).slice(0, 10), { width: 792, height: 612, text: 'Page 11 (landscape)' }, ...numberedPages(30).slice(11)],
  outline: [
    { title: 'Chapter 1', page: 1 },
    { title: 'Chapter 2', page: 11 },
    { title: 'Chapter 3', page: 21 },
  ],
})

async function setZoom(page: Page, name: 'Fit width' | 'Fit page') {
  await page.getByRole('button', { name: 'Display settings' }).click()
  const dialog = page.getByRole('dialog', { name: 'Display' })
  await dialog.getByRole('button', { name }).click()
  await expect(dialog.getByRole('button', { name })).toHaveAttribute('aria-pressed', 'true')
  await dialog.getByRole('button', { name: 'Close settings' }).click()
}

test.beforeEach(async ({ page }) => {
  await page.goto('/')
  await addBooks(page, [handbook])
  await openBook(page, /Fox Handbook/)
  await expect(progressText(page)).toHaveText('Page 1 of 30 · 0%')
})

test('renders pages and labels the controls', async ({ page, problems }) => {
  await expect(page.locator('.pdf-page').first().locator('canvas')).toBeVisible()
  // pdf.js's fonts and character maps (for PDFs that don't embed theirs) are served from this site.
  for (const dir of ['standard_fonts', 'cmaps']) {
    const [file] = readdirSync(`dist/pdfjs/${dir}`)
    expect((await page.request.get(`/pdfjs/${dir}/${file}`)).ok(), dir).toBe(true)
  }
  for (const name of ['Back to library', 'Contents', 'Display settings', 'Previous page', 'Next page'])
    await expect(page.getByRole('link', { name }).or(page.getByRole('button', { name }))).toBeVisible()
  await expect(page.getByRole('slider', { name: 'Position in book' })).toHaveAttribute('aria-valuetext', 'Page 1 of 30 · 0%')
  expect(problems).toEqual([])
})

test('turns pages with keys and buttons', async ({ page }) => {
  await setZoom(page, 'Fit page')
  await page.keyboard.press('ArrowRight')
  await expect(progressText(page)).toHaveText(/^Page 2 of 30/)
  await page.getByRole('button', { name: 'Next page' }).click()
  await expect(progressText(page)).toHaveText(/^Page 3 of 30/)
  await page.keyboard.press('ArrowLeft')
  await expect(progressText(page)).toHaveText(/^Page 2 of 30/)
  await page.keyboard.press('End')
  await expect(progressText(page)).toHaveText('Page 30 of 30 · 100%')
})

test('goes to a chapter from the contents', async ({ page }) => {
  await page.getByRole('button', { name: 'Contents' }).click()
  const drawer = page.getByRole('dialog', { name: 'Contents' })
  await drawer.getByRole('button', { name: 'Chapter 3' }).click()
  await expect(drawer).toBeHidden()
  await expect(progressText(page)).toHaveText(/^Page 21 of 30/)

  await page.getByRole('button', { name: 'Contents' }).click()
  await expect(drawer.getByRole('button', { name: 'Chapter 3' })).toHaveAttribute('aria-current', 'location')
  await page.keyboard.press('Escape')
})

test('goes to a page by number', async ({ page }) => {
  await page.getByRole('button', { name: 'Contents' }).click()
  await page.getByLabel('Go to page (1–30)').fill('17')
  await page.getByRole('button', { name: 'Go' }).click()
  await expect(progressText(page)).toHaveText(/^Page 17 of 30/)
})

test('resumes where the reader left off, with the same zoom', async ({ page }) => {
  await setZoom(page, 'Fit page')
  await page.getByRole('button', { name: 'Contents' }).click()
  await page.getByLabel(/Go to page/).fill('12')
  await page.getByRole('button', { name: 'Go' }).click()
  await expect(progressText(page)).toHaveText(/^Page 12 of 30/)

  // Leaving the book saves the position at once.
  await page.getByRole('link', { name: 'Back to library' }).click()
  await expect(page.getByRole('link', { name: /Fox Handbook/ })).toContainText('36%')
  await openBook(page, /Fox Handbook/)
  await expect(progressText(page)).toHaveText(/^Page 12 of 30/)

  // A reload (after the debounce) resumes too.
  await page.keyboard.press('ArrowRight')
  await expect(progressText(page)).toHaveText(/^Page 13 of 30/)
  await page.waitForTimeout(1500)
  await page.reload()
  await expect(progressText(page)).toHaveText(/^Page 13 of 30/)
  await page.getByRole('button', { name: 'Display settings' }).click()
  await expect(page.getByRole('button', { name: 'Fit page' })).toHaveAttribute('aria-pressed', 'true')
})

test('zooms in and out', async ({ page }) => {
  await setZoom(page, 'Fit page')
  const width = async () => (await page.locator('.pdf-page').first().boundingBox())!.width
  const before = await width()
  await page.keyboard.press('+')
  await expect.poll(width).toBeGreaterThan(before)
  await page.keyboard.press('-')
  await page.keyboard.press('-')
  await expect.poll(width).toBeLessThan(before)
})

test('keeps only nearby pages rendered', async ({ page }) => {
  await page.getByRole('link', { name: 'Back to library' }).click()
  await addBooks(page, [pdfFile('long.pdf', { title: 'Long Report', pages: numberedPages(300) })])
  await openBook(page, /Long Report/)
  await expect(progressText(page)).toHaveText(/^Page 1 of 300/)

  const canvases = () => page.locator('.pdf-page canvas').count()
  for (const target of ['80', '150', '299']) {
    await page.getByRole('button', { name: 'Contents' }).click()
    await page.getByLabel(/Go to page/).fill(target)
    await page.getByRole('button', { name: 'Go' }).click()
    await expect(progressText(page)).toHaveText(new RegExp(`^Page ${target} of 300`))
    await expect(page.locator(`.pdf-page[data-index="${Number(target) - 1}"] canvas`)).toBeVisible()
    expect(await canvases()).toBeLessThanOrEqual(8)
  }
  // Pages that were shown earlier were freed.
  await expect(page.locator('.pdf-page[data-index="79"] canvas')).toHaveCount(0)
})

test('swipes to turn pages on a touch screen', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'phone', 'touch only')
  await setZoom(page, 'Fit page')
  const swipe = (dx: number) =>
    page.locator('.pdf-scroller').evaluate((el, dx) => {
      const opts = { bubbles: true, isPrimary: true, pointerId: 7, pointerType: 'touch' }
      el.dispatchEvent(new PointerEvent('pointerdown', { ...opts, clientX: 200, clientY: 300 }))
      el.dispatchEvent(new PointerEvent('pointerup', { ...opts, clientX: 200 + dx, clientY: 305 }))
    }, dx)
  await swipe(-150)
  await expect(progressText(page)).toHaveText(/^Page 2 of 30/)
  await swipe(150)
  await expect(progressText(page)).toHaveText(/^Page 1 of 30/)
})

test('a tap hides and shows the toolbars on a touch screen', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'phone', 'touch only')
  await page.locator('.pdf-scroller').tap({ position: { x: 150, y: 250 } })
  await expect(page.locator('.reader')).toHaveClass(/immersive/)
  await page.locator('.pdf-scroller').tap({ position: { x: 150, y: 250 } })
  await expect(page.locator('.reader')).not.toHaveClass(/immersive/)
})

test('leaving a PDF while it opens is not an error', async ({ page, problems }) => {
  await page.getByRole('link', { name: 'Back to library' }).click()
  await addBooks(page, [pdfFile('quick.pdf', { title: 'Quick', pages: numberedPages(30) })])
  for (let i = 0; i < 8; i++) {
    await page.getByRole('link', { name: /Quick/ }).click()
    await page.waitForTimeout(i * 15)
    await page.goBack()
    await expect(page.getByRole('heading', { name: 'Your library' })).toBeVisible()
  }
  await page.waitForTimeout(300)
  expect(problems).toEqual([])
})
