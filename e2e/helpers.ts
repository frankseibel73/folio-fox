import { test as base, expect, type Page } from '@playwright/test'
import { makePdf, type PdfOptions } from '../tests/fixtures/pdf.ts'

export { expect }

export const pdfFile = (name: string, options: PdfOptions) => ({
  name,
  mimeType: 'application/pdf',
  buffer: Buffer.from(makePdf(options)),
})

export const numberedPages = (count: number) => Array.from({ length: count }, (_, i) => ({ text: `Page ${i + 1}` }))

/** Pages that log errors or CSP violations fail the test, unless the test expects them. */
export const test = base.extend<{ problems: string[] }>({
  problems: async ({ page }, use) => {
    const problems: string[] = []
    page.on('pageerror', error => problems.push(`page error: ${error.message}`))
    page.on('requestfailed', request => {
      const error = request.failure()?.errorText ?? ''
      // A book frame replaced while it loads (a quick page turn) cancels its blob: load.
      if (request.url().startsWith('blob:') && /ERR_ABORTED|cancelled/i.test(error)) return
      problems.push(`request failed: ${request.url()} ${error}`)
    })
    page.on('response', response => {
      if (response.status() >= 400) problems.push(`HTTP ${response.status()}: ${response.url()}`)
    })
    page.on('console', message => {
      if (message.type() !== 'error') return
      // Playwright sets up its isolated world in every frame, which Chromium
      // reports for the book's sandboxed frames. The EPUB tests check the
      // book documents directly instead.
      if (/^Blocked script execution in '(about:blank|blob:[^']*)' because the document's frame is sandboxed/.test(message.text())) return
      problems.push(`console: ${message.text()}`)
    })
    await use(problems)
  },
})

export async function addBooks(page: Page, files: { name: string; mimeType: string; buffer: Buffer }[]) {
  await page.locator('.app-header input[type=file]').setInputFiles(files)
}

export async function openBook(page: Page, title: string | RegExp) {
  await page.getByRole('link', { name: title }).click()
  await expect(page.locator('.reader')).toBeVisible()
}

export const progressText = (page: Page) => page.locator('.progress-text')

export const epubFile = (name: string, bytes: Uint8Array) => ({
  name,
  mimeType: 'application/epub+zip',
  buffer: Buffer.from(bytes),
})

type BookFrame = import('@playwright/test').ElementHandle<HTMLIFrameElement>

/**
 * The iframe showing the EPUB section that contains `text`. The iframes sit
 * in foliate-js's closed shadow root, so they are found through page.frames().
 * They are read from the parent page: Playwright's own scripts are never run
 * inside them, so any "Blocked script execution" message comes from the book.
 */
export async function bookFrame(page: Page, text: string): Promise<BookFrame> {
  let found: BookFrame | undefined
  await expect
    .poll(async () => {
      for (const frame of page.frames()) {
        if (!frame.url().startsWith('blob:')) continue
        const iframe = (await frame.frameElement().catch(() => null)) as BookFrame | null
        if (!iframe) continue
        const has = await iframe
          .evaluate((f, t) => !!f.contentDocument?.body?.textContent?.includes(t), text)
          .catch(() => false)
        if (has) {
          found = iframe
          return true
        }
      }
      return false
    }, { message: `a book frame containing "${text}"` })
    .toBe(true)
  return found!
}

/** Clicks or hovers an element in the book with the real mouse, or by an event if it's on another page. */
export async function pointAt(page: Page, iframe: BookFrame, selector: string, action: 'click' | 'hover' = 'click') {
  const point = await iframe.evaluate((f, sel) => {
    const el = f.contentDocument!.querySelector(sel)!
    const r = el.getBoundingClientRect()
    const box = f.getBoundingClientRect()
    return { x: box.left + r.left + r.width / 2, y: box.top + r.top + r.height / 2 }
  }, selector)
  const size = page.viewportSize()!
  const stage = (await page.locator('.reader-stage').boundingBox())!
  const visible = point.x > stage.x && point.x < stage.x + stage.width && point.y > stage.y && point.y < stage.y + stage.height
  if (visible && point.x < size.width) {
    if (action === 'click') await page.mouse.click(point.x, point.y)
    else await page.mouse.move(point.x, point.y)
  } else
    await iframe.evaluate(
      (f, [sel, type]) => f.contentDocument!.querySelector(sel!)!.dispatchEvent(new MouseEvent(type!, { bubbles: true })),
      [selector, action === 'click' ? 'click' : 'mouseover'],
    )
}

/** Opens a book's actions sheet in the library and picks one action. */
export async function bookAction(page: Page, title: string, action: string) {
  await page.getByRole('button', { name: `Actions for ${title}`, exact: true }).click()
  await page.getByRole('dialog', { name: title }).getByRole('button', { name: action, exact: true }).click()
}
