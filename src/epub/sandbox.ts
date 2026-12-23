import { setIframeSandbox } from '../../vendor/foliate-js/sandbox.js'

let checked: Promise<boolean> | undefined

/**
 * Checks whether this browser delivers events to listeners on a document in
 * an iframe sandboxed without `allow-scripts`. Chromium and Firefox do; WebKit
 * doesn't (https://bugs.webkit.org/show_bug.cgi?id=218086), and foliate-js
 * needs those events for links, selection and swipes.
 */
export function eventsWorkWithoutScripts(): Promise<boolean> {
  checked ??= new Promise<boolean>(resolve => {
    const iframe = document.createElement('iframe')
    iframe.setAttribute('sandbox', 'allow-same-origin')
    iframe.setAttribute('aria-hidden', 'true')
    iframe.tabIndex = -1
    Object.assign(iframe.style, { position: 'fixed', width: '1px', height: '1px', opacity: '0', pointerEvents: 'none', border: '0' })
    const url = URL.createObjectURL(new Blob(['<!DOCTYPE html><title>check</title><p>check</p>'], { type: 'text/html' }))
    const finish = (result: boolean) => {
      clearTimeout(timer)
      iframe.remove()
      URL.revokeObjectURL(url)
      resolve(result)
    }
    // If the frame never loads, books can't be shown either; keep scripts off.
    const timer = setTimeout(() => finish(true), 3000)
    iframe.addEventListener('load', () => {
      const doc = iframe.contentDocument
      if (!doc) return finish(true)
      let heard = false
      doc.addEventListener('folio-check', () => (heard = true))
      doc.dispatchEvent(new Event('folio-check'))
      finish(heard)
    }, { once: true })
    iframe.src = url
    document.body.append(iframe)
  })
  return checked
}

/**
 * Sets the sandbox for book iframes: no `allow-scripts`, unless the browser
 * needs it for events. Then the CSP and the sanitiser still stop scripts.
 */
export async function configureSandbox(): Promise<string> {
  const flags = (await eventsWorkWithoutScripts()) ? 'allow-same-origin' : 'allow-same-origin allow-scripts'
  setIframeSandbox(flags)
  return flags
}
