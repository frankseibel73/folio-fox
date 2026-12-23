/** Starts the library API on a temporary folder, for tests. */
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { handleApi } from '../server/api.ts'
import { Library } from '../server/library.ts'

export interface TestServer {
  root: string
  library: Library
  /** The API's base URL, ending in "/api/". */
  base: string
  /** Puts a file in the library folder (`path` uses "/"). */
  put(path: string, content: Uint8Array | string): Promise<void>
  /** Fetches from the API, as the app does (with its header on changes). */
  api(path: string, init?: RequestInit): Promise<Response>
  /** Opens the folder again in a new Library, as after a restart. */
  restart(): Promise<void>
  close(): Promise<void>
}

export const sha256 = (content: Uint8Array | string) => createHash('sha256').update(content).digest('hex')

export async function startServer(): Promise<TestServer> {
  const root = await mkdtemp(join(tmpdir(), 'folio-fox-library-'))
  let library = await Library.open(root)
  const server = http.createServer((req, res) => {
    const url = req.url ?? '/'
    if (url.startsWith('/api/')) void handleApi(library, req, res, url.slice('/api/'.length), {})
    else res.writeHead(404).end()
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/`

  return {
    root,
    get library() {
      return library
    },
    base,
    async put(path, content) {
      const file = join(root, ...path.split('/'))
      await mkdir(dirname(file), { recursive: true })
      await writeFile(file, content)
    },
    api(path, init = {}) {
      const changes = init.method && init.method !== 'GET'
      return fetch(base + path, { ...init, headers: { ...(changes ? { 'X-Folio-Fox': '1' } : {}), ...init.headers } })
    },
    async restart() {
      library = await Library.open(root)
    },
    async close() {
      server.closeAllConnections()
      await new Promise<void>(resolve => server.close(() => resolve()))
      await rm(root, { recursive: true, force: true })
    },
  }
}

export const json = (value: unknown): RequestInit => ({ headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(value) })
