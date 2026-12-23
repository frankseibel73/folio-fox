import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8')
const content = html.match(/<meta\s+http-equiv="Content-Security-Policy"\s+content="([^"]+)"/i)?.[1]
const directives = new Map<string, string[]>(
  (content ?? '')
    .split(';')
    .map(d => d.trim().split(/\s+/))
    .filter(parts => parts[0])
    .map(([name, ...values]): [string, string[]] => [name, values]),
)

describe('Content Security Policy', () => {
  it('is set in index.html', () => {
    expect(content).toBeTruthy()
  })

  it('only allows scripts from the app itself', () => {
    expect(directives.get('script-src')).toEqual(["'self'"])
    // These would let a book's markup run code: they must never be added.
    for (const unsafe of ["'unsafe-inline'", "'unsafe-eval'", 'blob:', 'data:', '*', "'strict-dynamic'"])
      expect(directives.get('script-src')).not.toContain(unsafe)
  })

  it('blocks everything not listed, plugins, and base and form hijacking', () => {
    expect(directives.get('default-src')).toEqual(["'none'"])
    expect(directives.get('object-src')).toEqual(["'none'"])
    expect(directives.get('base-uri')).toEqual(["'none'"])
    expect(directives.get('form-action')).toEqual(["'none'"])
  })

  it('never lets the page or a book contact other servers', () => {
    for (const [name, values] of directives)
      for (const value of values) expect(value, `${name} ${value}`).toMatch(/^('self'|'none'|'unsafe-inline'|blob:|data:)$/)
  })

  it('has no inline scripts in index.html', () => {
    const scripts = [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)]
    expect(scripts.length).toBeGreaterThan(0)
    for (const [, attrs, body] of scripts) {
      expect(attrs).toMatch(/\bsrc=/)
      expect(body.trim()).toBe('')
    }
  })
})
