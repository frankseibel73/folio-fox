import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { addBooks, bookFrame, epubFile, expect, numberedPages, openBook, pdfFile, test } from './helpers.ts'
import { epub } from '../tests/fixtures/zip.ts'

// Behind a reverse proxy, Folio Fox may live under a sub-path. This proxy
// does what an nginx `location /folio-fox/ { proxy_pass http://app/; }` does.
let proxy: http.Server
let origin = ''

test.beforeAll(async () => {
  proxy = http.createServer((req, res) => {
    const url = req.url ?? '/'
    if (url === '/folio-fox') {
      res.writeHead(301, { location: '/folio-fox/' }).end()
      return
    }
    if (!url.startsWith('/folio-fox/')) {
      res.writeHead(404).end('outside /folio-fox/')
      return
    }
    const upstream = http.request(
      { host: '127.0.0.1', port: 8000, path: url.slice('/folio-fox'.length), method: req.method, headers: req.headers },
      answer => {
        res.writeHead(answer.statusCode ?? 502, answer.headers)
        answer.pipe(res)
      },
    )
    req.pipe(upstream)
  })
  await new Promise<void>(resolve => proxy.listen(0, '127.0.0.1', resolve))
  origin = `http://127.0.0.1:${(proxy.address() as AddressInfo).port}`
})

test.afterAll(() => new Promise<void>(resolve => proxy.close(() => resolve())))

test('works under a sub-path behind a reverse proxy', async ({ page, problems }) => {
  const requests: string[] = []
  page.on('request', r => requests.push(r.url()))
  await page.goto(`${origin}/folio-fox`)
  await expect(page).toHaveURL(`${origin}/folio-fox/`)
  await expect(page.getByRole('heading', { name: 'Your library' })).toBeVisible()

  await addBooks(page, [
    pdfFile('guide.pdf', { title: 'A Guide', pages: numberedPages(2) }),
    epubFile('story.epub', epub({ title: 'A Story', chapters: ['<h1>One</h1><p>Under a sub-path.</p>'] })),
  ])
  await expect(page.locator('.book-card')).toHaveCount(2)

  await openBook(page, /A Guide/)
  await expect(page.locator('.pdf-page canvas').first()).toBeVisible()
  await page.getByRole('link', { name: 'Back to library' }).click()
  await openBook(page, /A Story/)
  await bookFrame(page, 'Under a sub-path.')

  // Everything came from under /folio-fox/ (or blob:/data:), and loaded.
  const outside = requests.filter(u => u.startsWith(origin) && u !== `${origin}/folio-fox` && !u.startsWith(`${origin}/folio-fox/`))
  expect(outside).toEqual([])
  expect(problems).toEqual([])
})
