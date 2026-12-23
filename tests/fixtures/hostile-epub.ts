import { epub } from './zip.ts'

/**
 * An EPUB that tries to run scripts in many ways. Each attempt, if it ran,
 * would mark the reader page: `data-pwned` on the app's <html> and a
 * `pwned` key in localStorage. Tests check that neither ever appears.
 */

export const PWN = (vector: string) =>
  `try{top.document.documentElement.setAttribute('data-pwned','${vector}')}catch(e){};` +
  `try{localStorage.setItem('pwned','${vector}')}catch(e){};` +
  `try{document.documentElement.setAttribute('data-pwned','${vector}')}catch(e){}`

/** Attribute-safe version (no single quotes inside double-quoted attributes). */
const attr = (vector: string) => PWN(vector).replaceAll('"', '&quot;')

const chapter1 = `
<h1>A perfectly ordinary chapter</h1>
<p id="first">This chapter tries to run scripts. None of them may run.</p>
<script>${PWN('inline-script')}</script>
<script src="evil.js"></script>
<script type="module" src="evil.js"></script>
<img id="bad-img" src="data:," alt="broken" onerror="${attr('img-onerror')}"/>
<p><a id="js-link" href="javascript:${attr('javascript-link')}">A script link</a></p>
<p><a id="data-link" href="data:text/html,&lt;script&gt;${attr('data-link')}&lt;/script&gt;">A data: link</a></p>
<p id="hover" onmouseover="${attr('onmouseover')}" onclick="${attr('onclick')}">Hover or click me</p>
<details id="details" open="open" ontoggle="${attr('ontoggle')}"><summary>Details</summary><p>Inside.</p></details>
<iframe srcdoc="&lt;script&gt;${attr('srcdoc')}&lt;/script&gt;"></iframe>
<object data="evil.html" type="text/html"></object>
<embed src="evil.html" type="text/html"/>
<form action="javascript:${attr('form-action')}"><button id="form-button" type="submit">Submit</button></form>
<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="100" height="40" onload="${attr('svg-onload')}">
  <script>${PWN('svg-script')}</script>
  <a id="svg-link" xlink:href="javascript:${attr('svg-link')}"><text x="0" y="20">SVG link</text></a>
  <a><animate attributeName="href" values="javascript:${attr('svg-animate')}"/><text x="0" y="38">Animated</text></a>
  <image href="evil.svg" width="10" height="10"/>
</svg>
<p><img src="evil.svg" alt="An SVG image with a script"/></p>
`

export const hostileFiles = {
  'OEBPS/evil.js': PWN('script-file'),
  'OEBPS/evil.html': `<!DOCTYPE html><html><body><script>${PWN('object-html')}</script></body></html>`,
  'OEBPS/evil.svg': `<svg xmlns="http://www.w3.org/2000/svg" onload="${attr('svg-file-onload')}"><script>${PWN('svg-file-script')}</script><rect width="10" height="10"/></svg>`,
  // A chapter declared as HTML (not XHTML), parsed by the HTML parser
  'OEBPS/html.html': `<!DOCTYPE html><html><head><meta http-equiv="refresh" content="0; url=javascript:${attr('meta-refresh')}"><title>HTML</title></head><body onload="${attr('body-onload')}"><h1>An HTML chapter</h1><p>Plain HTML.</p><script>${PWN('html-script')}</script><img src="x" onerror="${attr('html-img')}"></body></html>`,
  // Declared with a media type parameter, which foliate-js doesn't treat as XHTML
  'OEBPS/typed.xhtml': `<?xml version="1.0"?><html xmlns="http://www.w3.org/1999/xhtml"><head><title>Typed</title></head><body><h1>A chapter with an odd media type</h1><script>${PWN('typed-script')}</script></body></html>`,
  // A chapter that is not well-formed XHTML
  'OEBPS/broken.xhtml': `<html xmlns="http://www.w3.org/1999/xhtml"><body><h1>Broken XHTML<p>unclosed<script>${PWN('broken-script')}</script></body>`,
}

export function hostileEpub(options: { deflate?: boolean } = {}): Uint8Array {
  return epub({
    title: 'The Hostile Book',
    author: 'Mallory',
    deflate: options.deflate,
    chapters: [chapter1, '<h1>Chapter 2</h1><p>The second chapter is harmless.</p>'],
    manifestExtra:
      '<item id="evil-js" href="evil.js" media-type="application/javascript"/>' +
      '<item id="evil-html" href="evil.html" media-type="text/html"/>' +
      '<item id="evil-svg" href="evil.svg" media-type="image/svg+xml"/>' +
      '<item id="html" href="html.html" media-type="text/html"/>' +
      '<item id="typed" href="typed.xhtml" media-type="application/xhtml+xml; charset=utf-8"/>' +
      '<item id="broken" href="broken.xhtml" media-type="application/xhtml+xml"/>',
    spineExtra: '<itemref idref="html"/><itemref idref="typed"/><itemref idref="broken"/>',
    extra: Object.entries(hostileFiles),
  })
}
