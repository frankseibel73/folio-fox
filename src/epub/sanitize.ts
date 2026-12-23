/**
 * Book content is untrusted. Before foliate-js turns a file from the EPUB
 * into a blob: URL, these hooks drop scripts and neutralise markup that could
 * run code. They are one of three layers: the iframes are sandboxed without
 * `allow-scripts`, and the Content Security Policy (inherited by blob:
 * documents) only allows the app's own scripts.
 */

const essence = (type: string) => type.split(';')[0]!.trim().toLowerCase()

export const isScriptType = (type: string) => /(?:java|ecma|j)script|^text\/x-javascript|wasm/.test(essence(type))

/** Types that are safe to pass through untouched: they can't hold scripts. */
const isInertType = (type: string) => {
  const e = essence(type)
  if (e === 'image/svg+xml') return false
  return (
    e === 'text/css' ||
    /^(image|audio|video|font)\//.test(e) ||
    /^application\/(x-)?font-/.test(e) ||
    e === 'application/vnd.ms-opentype' ||
    e === 'application/vnd.ms-fontobject' ||
    e === 'application/pls+xml' ||
    e === 'application/smil+xml'
  )
}

/** Which parser a markup resource needs, and the type it is served with. */
export const markupType = (type: string): DOMParserSupportedType => {
  const e = essence(type)
  if (e === 'application/xhtml+xml') return 'application/xhtml+xml'
  if (e === 'image/svg+xml') return 'image/svg+xml'
  if (e === 'text/xml' || e === 'application/xml' || e.endsWith('+xml')) return 'application/xml'
  // Anything else (text/html, unknown or missing types) is treated as HTML,
  // which is how a browser might sniff it.
  return 'text/html'
}

const REMOVE = 'script, iframe, frame, frameset, object, embed, applet, base, portal, meta[http-equiv]'
const URL_ATTRS = new Set(['href', 'xlink:href', 'src', 'action', 'formaction', 'data', 'poster', 'background', 'srcset', 'to', 'from', 'values', 'by'])
// eslint-disable-next-line no-control-regex
const squash = (value: string) => value.replace(/[\u0000-\u0020\u007f-\u009f]+/g, '').toLowerCase()
const isDangerousUrl = (name: string, value: string) => {
  const v = squash(value)
  if (/(^|[;,])(java|vb)script:/.test(v)) return true
  // data: URLs are fine for images, not as link targets (they could be HTML)
  return (name === 'href' || name === 'xlink:href') && v.startsWith('data:')
}

/** Removes scripts, event handlers and script URLs from a parsed document. */
export function sanitizeDocument(doc: Document): void {
  for (const el of Array.from(doc.querySelectorAll(REMOVE))) el.remove()
  // Forms can't be submitted from the sandbox anyway; keep what's inside.
  for (const el of Array.from(doc.querySelectorAll('form'))) el.replaceWith(...Array.from(el.childNodes))
  for (const el of Array.from(doc.getElementsByTagName('*'))) {
    // SVG animations can set attributes, e.g. an href to javascript:
    const local = el.localName.toLowerCase()
    if (local === 'animate' || local === 'set' || local === 'animatemotion' || local === 'animatetransform') {
      const target = squash(el.getAttribute('attributeName') ?? '')
      if (target.startsWith('on') || target.endsWith('href')) {
        el.remove()
        continue
      }
    }
    for (const attr of Array.from(el.attributes)) {
      const name = attr.name.toLowerCase()
      if (name.startsWith('on') || (URL_ATTRS.has(name) && isDangerousUrl(name, attr.value)) || name === 'srcdoc')
        el.removeAttributeNode(attr)
    }
  }
}

/** Parses markup, sanitises it and serialises it again. */
export function sanitizeMarkup(text: string, type: string): { data: string; type: string } {
  let parseAs = markupType(type)
  const parser = new DOMParser()
  let doc = parser.parseFromString(text, parseAs)
  if (parseAs !== 'text/html' && (doc.getElementsByTagName('parsererror').length || !doc.documentElement)) {
    // Not well-formed XML: read it as HTML instead, like foliate-js does.
    parseAs = 'text/html'
    doc = parser.parseFromString(text, parseAs)
  }
  sanitizeDocument(doc)
  const data = new XMLSerializer().serializeToString(doc)
  return { data, type: parseAs === 'application/xml' ? 'application/xml' : parseAs }
}

/** Sanitises one resource on its way to a blob: URL. */
export async function sanitizeResource(data: unknown, type: string): Promise<{ data: unknown; type: string }> {
  if (isScriptType(type)) return { data: '', type: 'text/plain' }
  if (isInertType(type)) return { data, type }
  const text = typeof data === 'string' ? data : data instanceof Blob ? await data.text() : ''
  return sanitizeMarkup(text, type)
}

interface LoadDetail {
  type: string
  isScript: boolean
  allow: boolean | Promise<boolean>
}
interface DataDetail {
  data: unknown
  type: string | Promise<string>
}

/** Hooks the sanitiser into a book's loader (foliate-js `transformTarget`). */
export function installSanitizer(target: EventTarget): void {
  target.addEventListener('load', event => {
    const detail = (event as CustomEvent<LoadDetail>).detail
    if (detail.isScript || isScriptType(detail.type)) detail.allow = false
  })
  target.addEventListener('data', event => {
    const detail = (event as CustomEvent<DataDetail>).detail
    const result = Promise.all([detail.data, detail.type]).then(([data, type]) => sanitizeResource(data, String(type ?? '')))
    detail.data = result.then(r => r.data)
    detail.type = result.then(r => r.type)
    // foliate-js awaits `data` first; if that fails, `type` is never awaited.
    detail.type.catch(() => {})
  })
}
