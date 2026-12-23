type Attrs = Record<string, string | number | boolean | undefined | null | EventListener>
type Child = Node | string | null | undefined | false

/**
 * Builds an element. Strings become text nodes, never HTML, so titles and
 * other text read from book files can't inject markup. Attributes named
 * on<event> with a function value become listeners.
 */
export function h<K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Attrs = {}, ...children: Child[]): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag)
  for (const [key, value] of Object.entries(attrs)) {
    if (value === undefined || value === null || value === false) continue
    if (typeof value === 'function') el.addEventListener(key.slice(2).toLowerCase(), value)
    else if (value === true) el.setAttribute(key, '')
    else el.setAttribute(key, String(value))
  }
  for (const child of children) if (child) el.append(child)
  return el
}

/** An inline SVG icon from one of the trusted strings in icons.ts. */
export function icon(svg: string, className = 'icon'): SVGElement {
  const template = document.createElement('template')
  template.innerHTML = svg.trim()
  const el = template.content.firstElementChild as SVGElement
  el.classList.add(...className.split(' '))
  el.setAttribute('aria-hidden', 'true')
  el.setAttribute('focusable', 'false')
  return el
}

/** Reads a message to screen reader users through the page's live region. */
export function announce(message: string): void {
  const region = document.getElementById('announcer')
  if (!region) return
  region.textContent = ''
  // A fresh change is needed for the same message to be read twice.
  requestAnimationFrame(() => (region.textContent = message))
}
