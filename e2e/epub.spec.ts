import { addBooks, bookFrame, epubFile, expect, openBook, pointAt, progressText, test } from './helpers.ts'
import { hostileEpub } from '../tests/fixtures/hostile-epub.ts'
import { solidPng } from '../tests/fixtures/png.ts'
import { epub } from '../tests/fixtures/zip.ts'
import type { Page } from '@playwright/test'

const paragraphs = (chapter: number) =>
  Array.from(
    { length: 40 },
    (_, i) =>
      `<p>Chapter ${chapter}, paragraph ${i + 1}. The fox walked through the quiet wood, past the old oak and the stream, ` +
      'thinking about nothing much at all while the light turned slowly golden over the hills.</p>',
  ).join('')

const novel = () =>
  epub({
    title: 'The Fox Novel',
    author: 'Vixen Writer',
    deflate: true,
    chapters: [1, 2, 3].map(n => `<h1>Chapter ${n}</h1>${paragraphs(n)}`),
    coverId: 'cover',
    manifestExtra: '<item id="cover" href="cover.png" media-type="image/png" properties="cover-image"/>',
    extra: [['OEBPS/cover.png', solidPng(60, 90, [200, 90, 30])]],
  })

const percent = async (page: Page) => Number((await progressText(page).textContent())?.match(/(\d+)%/)?.[1] ?? NaN)

const frameHas = async (page: Page, text: string) => {
  for (const frame of page.frames()) {
    if (!frame.url().startsWith('blob:')) continue
    const iframe = await frame.frameElement().catch(() => null)
    const has = await iframe
      ?.evaluate((f, t) => !!(f as HTMLIFrameElement).contentDocument?.body?.textContent?.includes(t), text)
      .catch(() => false)
    if (has) return true
  }
  return false
}

/** Turns pages until a section containing `text` is shown. */
async function pageUntil(page: Page, text: string) {
  for (let i = 0; i < 20 && !(await frameHas(page, text)); i++) {
    await page.keyboard.press('ArrowRight')
    await page.waitForTimeout(150)
  }
  await bookFrame(page, text)
}

async function openNovel(page: Page) {
  await addBooks(page, [epubFile('novel.epub', novel())])
  await openBook(page, /The Fox Novel/)
  await bookFrame(page, 'Chapter 1, paragraph 1.')
  await expect(progressText(page)).toContainText('Chapter 1')
}

test.beforeEach(async ({ page }) => {
  await page.goto('/')
})

test('adds an EPUB with its title, author and cover', async ({ page, problems }) => {
  await addBooks(page, [epubFile('novel.epub', novel())])
  const card = page.locator('.book-card')
  await expect(card).toContainText('The Fox Novel')
  await expect(card).toContainText('Vixen Writer')
  const cover = card.locator('img')
  await expect(cover).toBeVisible()
  expect(await cover.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(0)
  expect(problems).toEqual([])
})

test('reads and turns pages with keys and buttons', async ({ page, problems }) => {
  await openNovel(page)
  await expect(page.getByRole('button', { name: 'Next page' })).toBeVisible()
  // Progress shows where the page starts: the first page is 0%.
  await expect(progressText(page)).toHaveText('Chapter 1 · 0%')
  const start = await percent(page)
  await page.keyboard.press('ArrowRight')
  await page.keyboard.press('ArrowRight')
  await expect.poll(() => percent(page)).toBeGreaterThan(start)
  const after = await percent(page)
  await page.getByRole('button', { name: 'Previous page' }).click()
  await expect.poll(() => percent(page)).toBeLessThan(after)
  await page.keyboard.press('End')
  await expect(progressText(page)).toContainText('Chapter 3')
  expect(problems).toEqual([])
})

test('keys still work after clicking into the book text', async ({ page }) => {
  await openNovel(page)
  const frame = await bookFrame(page, 'Chapter 1, paragraph 1.')
  await pointAt(page, frame, 'p')
  const start = await percent(page)
  await page.keyboard.press('ArrowRight')
  await page.keyboard.press('ArrowRight')
  await expect.poll(() => percent(page)).toBeGreaterThan(start)
})

test('goes to a chapter from the contents and resumes there', async ({ page }) => {
  await openNovel(page)
  await page.getByRole('button', { name: 'Contents' }).click()
  const contents = page.getByRole('dialog', { name: 'Contents' })
  await expect(contents.getByRole('button', { name: 'Chapter 1' })).toHaveAttribute('aria-current', 'location')
  await contents.getByRole('button', { name: 'Chapter 3' }).click()
  await expect(progressText(page)).toContainText('Chapter 3')
  await bookFrame(page, 'Chapter 3, paragraph 1.')
  await page.keyboard.press('ArrowRight')
  const label = await progressText(page).textContent()

  // Back to the library and in again, then a reload.
  await page.getByRole('link', { name: 'Back to library' }).click()
  await openBook(page, /The Fox Novel/)
  await expect(progressText(page)).toHaveText(label!)
  await page.reload()
  await expect(progressText(page)).toHaveText(label!)
  await page.getByRole('button', { name: 'Contents' }).click()
  await expect(page.getByRole('dialog', { name: 'Contents' }).getByRole('button', { name: 'Chapter 3' })).toHaveAttribute(
    'aria-current',
    'location',
  )
})

test('changes the text size and theme, and remembers them', async ({ page, problems }) => {
  await openNovel(page)
  const frame = await bookFrame(page, 'Chapter 1, paragraph 1.')
  const fontSize = () => frame.evaluate(f => parseFloat(getComputedStyle(f.contentDocument!.documentElement).fontSize))
  const base = await fontSize()

  await page.getByRole('button', { name: 'Display settings' }).click()
  const dialog = page.getByRole('dialog', { name: 'Display' })
  await dialog.getByRole('button', { name: 'Larger text' }).click()
  await dialog.getByRole('button', { name: 'Larger text' }).click()
  await expect(dialog.getByRole('status', { name: 'Current text size' })).toHaveText('120%')
  await expect.poll(fontSize).toBeCloseTo(base * 1.2, 0)

  await dialog.getByRole('radio', { name: 'Dark' }).check()
  await expect(page.locator('.reader')).toHaveAttribute('data-reading-theme', 'dark')
  const background = () => frame.evaluate(f => getComputedStyle(f.contentDocument!.documentElement).backgroundColor)
  await expect.poll(background).toBe('rgb(28, 24, 21)')
  await dialog.getByRole('button', { name: 'Close settings' }).click()

  await page.keyboard.press('-')
  await expect.poll(fontSize).toBeCloseTo(base * 1.1, 0)
  // Settings are saved in the background; wait for the write before reloading.
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          new Promise(resolve => {
            const open = indexedDB.open('folio-fox')
            open.onsuccess = () => {
              const get = open.result.transaction('settings').objectStore('settings').getAll()
              get.onsuccess = () => {
                resolve(JSON.stringify(get.result))
                open.result.close()
              }
            }
          }),
      ),
    )
    .toContain('"fontSize":110')
  await page.reload()
  await expect(page.locator('.reader')).toHaveAttribute('data-reading-theme', 'dark')
  await page.getByRole('button', { name: 'Display settings' }).click()
  await expect(page.getByRole('radio', { name: 'Dark' })).toBeChecked()
  await expect(page.getByRole('status', { name: 'Current text size' })).toHaveText('110%')
  expect(problems).toEqual([])
})

test('opens a fixed-layout EPUB', async ({ page, problems }) => {
  const pageBody = (n: number) =>
    `<div style="width: 600px; height: 800px; background: #f6d8b0"><h1>Picture page ${n}</h1></div>`
  const book = epub({
    title: 'Picture Book',
    chapters: [1, 2, 3].map(pageBody),
    metadataExtra: '<meta property="rendition:layout">pre-paginated</meta>',
  })
  await addBooks(page, [epubFile('pictures.epub', book)])
  await openBook(page, /Picture Book/)
  await bookFrame(page, 'Picture page 1')
  const start = await percent(page)
  await page.keyboard.press('ArrowRight')
  await expect.poll(() => percent(page)).toBeGreaterThan(start)
  await page.getByRole('button', { name: 'Display settings' }).click()
  await expect(page.getByRole('dialog', { name: 'Display' })).toContainText('fixed page layout')
  expect(problems).toEqual([])
})

test.describe('an EPUB that tries to run scripts', () => {
  const pwned = (page: Page) =>
    page.evaluate(() => [document.documentElement.dataset.pwned, localStorage.getItem('pwned')].filter(Boolean))

  test('never runs them', async ({ page, problems }, testInfo) => {
    await addBooks(page, [epubFile('hostile.epub', hostileEpub({ deflate: true }))])
    await expect(page.locator('.book-card')).toContainText('The Hostile Book')
    await openBook(page, /The Hostile Book/)
    const frame = await bookFrame(page, 'A perfectly ordinary chapter')

    // allow-scripts is only granted where events need it (older WebKit, bug
    // 218086); Chromium and current WebKit don't, so it isn't. Where it is
    // granted, the CSP stops scripts (tested below).
    const sandbox = await frame.getAttribute('sandbox')
    if (testInfo.project.name === 'webkit') expect(['allow-same-origin', 'allow-same-origin allow-scripts']).toContain(sandbox)
    else expect(sandbox).toBe('allow-same-origin')

    // Try everything a reader might do with the page.
    await pointAt(page, frame, '#hover', 'hover')
    await pointAt(page, frame, '#hover')
    await pointAt(page, frame, '#js-link')
    await pointAt(page, frame, '#data-link')
    await pointAt(page, frame, '#svg-link')
    await pointAt(page, frame, '#details summary')
    await pointAt(page, frame, '#form-button')
    await pointAt(page, frame, '#bad-img', 'hover')

    // Then read through every section, including the HTML, odd-typed and broken ones.
    const seen = new Map<string, string>()
    const record = async () => {
      for (const f of page.frames()) {
        if (!f.url().startsWith('blob:')) continue
        const iframe = await f.frameElement().catch(() => null)
        const markup = await iframe?.evaluate(el => (el as HTMLIFrameElement).contentDocument?.documentElement.outerHTML ?? '').catch(() => '')
        if (markup && /<h1/i.test(markup)) seen.set(f.url(), markup)
      }
    }
    await record()
    for (const text of ['Chapter 2', 'An HTML chapter', 'A chapter with an odd media type', 'Broken XHTML']) {
      await pageUntil(page, text)
      await record()
    }
    await page.waitForTimeout(300)

    expect(await pwned(page)).toEqual([])
    // Every book document that was shown: nothing that could run is left in it.
    expect(seen.size).toBeGreaterThanOrEqual(5)
    for (const markup of seen.values()) {
      expect(markup).not.toMatch(/<(\w+:)?(script|iframe|object|embed|form)\b/i)
      expect(markup).not.toMatch(/\son\w+\s*=/i)
      expect(markup).not.toMatch(/javascript:/i)
      expect(markup).not.toContain('pwned')
    }
    // Nothing even tried to run: the sanitiser removed it all before the
    // sandbox or the CSP had to step in (they would log a console error).
    expect(problems).toEqual([])
  })

  test('a script added to the book page later still cannot run', async ({ page }) => {
    await addBooks(page, [epubFile('hostile.epub', hostileEpub())])
    await openBook(page, /The Hostile Book/)
    const frame = await bookFrame(page, 'A perfectly ordinary chapter')
    // As if the sanitiser had missed a script: the sandbox must stop it.
    await frame.evaluate(iframe => {
      const doc = iframe.contentDocument!
      const script = doc.createElementNS('http://www.w3.org/1999/xhtml', 'script')
      script.textContent = "top.document.documentElement.dataset.pwned = 'injected'"
      doc.body.append(script)
      const img = doc.createElementNS('http://www.w3.org/1999/xhtml', 'img')
      img.setAttribute('src', 'data:,')
      img.setAttribute('onerror', "top.document.documentElement.dataset.pwned = 'injected-onerror'")
      doc.body.append(img)
    })
    await page.waitForTimeout(300)
    expect(await pwned(page)).toEqual([])
  })

  test('the Content Security Policy blocks scripts even in a frame that allows them', async ({ page, problems }) => {
    // The fallback for browsers that need allow-scripts (Safari): then the
    // CSP, which blob: documents inherit, is what stops scripts.
    await page.evaluate(async () => {
      const iframe = document.createElement('iframe')
      iframe.setAttribute('sandbox', 'allow-same-origin allow-scripts')
      const html = "<!DOCTYPE html><p>test</p><script>top.document.documentElement.dataset.pwned = 'csp'</script><img src='data:,' onerror=\"top.document.documentElement.dataset.pwned = 'csp-onerror'\">"
      iframe.src = URL.createObjectURL(new Blob([html], { type: 'text/html' }))
      await new Promise(resolve => {
        iframe.onload = resolve
        document.body.append(iframe)
      })
    })
    await page.waitForTimeout(300)
    expect(await pwned(page)).toEqual([])
    expect(problems.some(p => /Content Security Policy/i.test(p))).toBe(true)
  })
})

test('explains damaged and DRM-protected EPUBs', async ({ page, problems }) => {
  const encryption =
    '<?xml version="1.0"?><encryption xmlns="urn:oasis:names:tc:opendocument:xmlns:container" xmlns:enc="http://www.w3.org/2001/04/xmlenc#">' +
    '<enc:EncryptedData><enc:EncryptionMethod Algorithm="http://www.w3.org/2001/04/xmlenc#aes128-cbc"/><enc:CipherData><enc:CipherReference URI="OEBPS/c1.xhtml"/></enc:CipherData></enc:EncryptedData></encryption>'
  const good = epub({ title: 'Damaged' })
  await addBooks(page, [
    epubFile('drm.epub', epub({ title: 'Locked', extra: [['META-INF/encryption.xml', encryption]] })),
    epubFile('adobe.epub', epub({ title: 'Adobe', extra: [['META-INF/rights.xml', '<rights/>']] })),
    epubFile('damaged.epub', good.slice(0, good.length - 60)),
  ])
  const dialog = page.getByRole('dialog', { name: 'Some files could not be added' })
  await expect(dialog).toContainText("drm.epub This book can't be opened. It is encrypted with DRM.")
  await expect(dialog).toContainText('adobe.epub This book can\'t be opened. It is protected with Adobe DRM.')
  await expect(dialog).toContainText('damaged.epub The file seems to be damaged')
  await dialog.getByRole('button', { name: 'OK' }).click()
  await expect(page.locator('.book-card')).toHaveCount(0)
  expect(problems).toEqual([])
})

test.describe('on a touch screen', () => {
  test.beforeEach(({}, testInfo) => test.skip(testInfo.project.name !== 'phone', 'touch only'))

  /** A real touch gesture (CDP), which reaches into the book's iframe. */
  async function touch(page: Page, points: [number, number][]) {
    const cdp = await page.context().newCDPSession(page)
    const [first, ...rest] = points
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: first![0], y: first![1] }] })
    for (const [x, y] of rest) {
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y }] })
      await page.waitForTimeout(16)
    }
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    await cdp.detach()
  }

  test('a swipe turns the page', async ({ page }) => {
    await openNovel(page)
    const box = (await page.locator('.epub-stage').boundingBox())!
    const y = box.y + box.height / 2
    const start = await percent(page)
    const steps = (from: number, to: number) =>
      Array.from({ length: 8 }, (_, i): [number, number] => [from + ((to - from) * i) / 7, y])
    await touch(page, steps(box.x + box.width * 0.8, box.x + box.width * 0.2))
    await expect.poll(() => percent(page)).toBeGreaterThan(start)
    const after = await percent(page)
    await touch(page, steps(box.x + box.width * 0.2, box.x + box.width * 0.8))
    await expect.poll(() => percent(page)).toBeLessThan(after)
  })

  test('taps: the edges turn pages, the middle hides the toolbars', async ({ page }) => {
    await openNovel(page)
    const box = (await page.locator('.epub-stage').boundingBox())!
    const y = box.y + box.height / 2
    const start = await percent(page)
    await page.touchscreen.tap(box.x + box.width * 0.92, y)
    await expect.poll(() => percent(page)).toBeGreaterThan(start)
    await page.touchscreen.tap(box.x + box.width / 2, y)
    await expect(page.locator('.reader')).toHaveClass(/immersive/)
    await page.touchscreen.tap(box.x + box.width / 2, y)
    await expect(page.locator('.reader')).not.toHaveClass(/immersive/)
  })
})
