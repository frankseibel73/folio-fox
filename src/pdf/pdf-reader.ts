import type { PDFDocumentLoadingTask, PDFDocumentProxy, PDFPageProxy, RenderTask } from 'pdfjs-dist'
import type { PdfZoom } from '../storage/db.ts'
import { h, icon } from '../ui/dom.ts'
import * as icons from '../ui/icons.ts'
import { fitPdfPosition, pdfPosition, type PdfPosition, type ReadingPosition } from '../reader/position.ts'
import type { ReaderHost } from '../reader/reader-shell.ts'
import { detectSwipes } from '../reader/swipe.ts'
import type { BookRenderer, Location, TocItem } from '../reader/types.ts'
import { CSS_PER_PT, PADDING, PageLayout, outputScale, pageScales, stepZoom, type PageSize } from './layout.ts'
import { openPdf } from './pdfjs.ts'

/** Pages rendered at once; the rest wait their turn. */
const CONCURRENT_RENDERS = 2

interface Slot {
  index: number
  el: HTMLDivElement
  /** Whether the page is in or near the view (within one screen). Only these keep a canvas. */
  near: boolean
  page?: PDFPageProxy
  loading?: Promise<PDFPageProxy>
  canvas?: HTMLCanvasElement
  renderedScale?: number
  task?: RenderTask
}

interface Outline {
  item: TocItem
  dest: string | unknown[] | null
  page?: number
}

const freeCanvas = (canvas: HTMLCanvasElement | undefined) => {
  // Shrinking the canvas releases its pixel memory right away, rather than whenever it is collected.
  if (canvas) canvas.width = canvas.height = 0
}

export function createPdfRenderer(file: Blob, host: ReaderHost): BookRenderer {
  const pagesEl = h('div', { class: 'pdf-pages' })
  const scroller = h('div', { class: 'pdf-scroller', tabindex: 0, role: 'region', 'aria-label': 'PDF pages' }, pagesEl)

  let doc: PDFDocumentProxy | undefined
  let task: PDFDocumentLoadingTask | undefined
  let slots: Slot[] = []
  let sizes: PageSize[] = []
  let layout = new PageLayout([], 1)
  let zoom: PdfZoom = host.settings().pdf.zoom
  /** The current page's scale, shown as the zoom level; and every page's. */
  let scale = 1
  let scales: number[] = []
  let rendering = 0
  let destroyed = false
  let outline: Outline[] = []
  const outlineById = new Map<string, Outline>()
  let zoomLabel: HTMLElement | undefined
  let fitButtons: { width: HTMLButtonElement; page: HTMLButtonElement } | undefined

  const view = () => ({ width: scroller.clientWidth, height: scroller.clientHeight })
  const position = (): PdfPosition => layout.positionAt(scroller.scrollTop, scroller.clientHeight)

  /** Recomputes the scale and page positions, keeping the reader's place. */
  function applyLayout(keep: Pick<PdfPosition, 'page' | 'offset'> | null = position()) {
    if (!sizes.length) return
    const current = keep ? keep.page - 1 : 0
    scales = pageScales(zoom, sizes, view())
    scale = scales[current] ?? scales[0]
    layout = new PageLayout(sizes, scales)
    const widest = Math.max(...layout.widths)
    pagesEl.style.height = `${layout.totalHeight}px`
    pagesEl.style.width = `max(100%, ${widest + 2 * PADDING}px)`
    for (const slot of slots) {
      const { style } = slot.el
      style.top = `${layout.tops[slot.index]}px`
      style.width = `${layout.widths[slot.index]}px`
      style.height = `${layout.heights[slot.index]}px`
      style.left = `calc(50% - ${layout.widths[slot.index] / 2}px)`
    }
    // Horizontal swipes turn pages unless the pages are wider than the view and need panning.
    scroller.style.touchAction = widest + 2 * PADDING > scroller.clientWidth ? 'pan-x pan-y pinch-zoom' : 'pan-y pinch-zoom'
    if (keep) scroller.scrollTop = layout.scrollTopFor(keep)
    updateZoomControls()
    schedule()
    report()
  }

  let relayoutQueued = false
  /** A page's real size differed from the estimate: lay out again on the next frame. */
  function queueRelayout() {
    if (relayoutQueued) return
    relayoutQueued = true
    requestAnimationFrame(() => {
      relayoutQueued = false
      // The position is read now, not when queued, so a page turn in between isn't undone.
      if (!destroyed) applyLayout()
    })
  }

  function getPage(slot: Slot): Promise<PDFPageProxy> {
    if (!slot.loading) {
      slot.loading = doc!.getPage(slot.index + 1).then(page => {
        slot.page = page
        const { width, height } = page.getViewport({ scale: 1 })
        const known = sizes[slot.index]
        if (Math.abs(known.width - width) > 0.5 || Math.abs(known.height - height) > 0.5) {
          sizes[slot.index] = { width, height }
          queueRelayout()
        }
        return page
      })
      slot.loading.catch(() => (slot.loading = undefined))
    }
    return slot.loading
  }

  /** Renders the nearest pages that need it, a couple at a time. */
  function schedule() {
    if (destroyed) return
    while (rendering < CONCURRENT_RENDERS) {
      const middle = scroller.scrollTop + scroller.clientHeight / 2
      const next = slots
        .filter(s => s.near && !s.task && s.renderedScale !== scales[s.index])
        .sort((a, b) => Math.abs(layout.tops[a.index] - middle) - Math.abs(layout.tops[b.index] - middle))[0]
      if (!next) return
      rendering++
      void render(next).finally(() => {
        rendering--
        schedule()
      })
    }
  }

  async function render(slot: Slot) {
    const targetScale = scales[slot.index]
    let page: PDFPageProxy
    try {
      page = await getPage(slot)
    } catch (error) {
      console.warn(`Could not load page ${slot.index + 1}`, error)
      slot.renderedScale = targetScale // don't retry endlessly
      slot.el.classList.add('failed')
      return
    }
    if (destroyed || !slot.near || targetScale !== scales[slot.index]) return

    const cssWidth = layout.widths[slot.index]
    const cssHeight = layout.heights[slot.index]
    const out = outputScale(cssWidth, cssHeight, window.devicePixelRatio)
    const viewport = page.getViewport({ scale: (cssWidth / sizes[slot.index].width) * out })
    const canvas = h('canvas', { class: 'pdf-canvas', 'aria-hidden': 'true' })
    canvas.width = Math.floor(viewport.width)
    canvas.height = Math.floor(viewport.height)

    slot.task = page.render({ canvas, viewport, background: '#ffffff' })
    try {
      await slot.task.promise
    } catch (error) {
      freeCanvas(canvas)
      if ((error as { name?: string }).name !== 'RenderingCancelledException') {
        console.warn(`Could not render page ${slot.index + 1}`, error)
        slot.renderedScale = targetScale
        slot.el.classList.add('failed')
      }
      return
    } finally {
      slot.task = undefined
    }
    if (destroyed || !slot.near) return freeCanvas(canvas)
    // Swap in the new canvas only when it is ready, so zooming doesn't flash blank pages.
    freeCanvas(slot.canvas)
    slot.canvas = canvas
    slot.renderedScale = targetScale
    slot.el.classList.remove('failed')
    slot.el.replaceChildren(canvas)
  }

  /** Frees a page that has left the view: its canvas and pdf.js's cached data for it. */
  function release(slot: Slot) {
    slot.task?.cancel()
    freeCanvas(slot.canvas)
    slot.canvas = undefined
    slot.renderedScale = undefined
    slot.el.replaceChildren()
    slot.page?.cleanup()
  }

  const observer = new IntersectionObserver(
    entries => {
      for (const entry of entries) {
        const slot = slots[Number((entry.target as HTMLElement).dataset.index)]
        if (!slot) continue
        slot.near = entry.isIntersecting
        if (!slot.near) release(slot)
      }
      schedule()
    },
    // "Near" means within one screen above or below the view.
    { root: scroller, rootMargin: '100% 0px' },
  )

  const resizeObserver = new ResizeObserver(() => {
    if (slots.length) queueRelayout()
  })

  // Reporting the location, at most once a frame while scrolling.
  let reportQueued = false
  function report() {
    if (!slots.length) return
    const pos = position()
    const page = layout.currentPage(scroller.scrollTop, scroller.clientHeight)
    let tocId: string | undefined
    for (const entry of outline) if (entry.page !== undefined && entry.page <= page) tocId = entry.item.id
    const location: Location = { position: pos, label: `Page ${page} of ${slots.length}`, tocId }
    renderer.onLocation?.(location)
  }
  scroller.addEventListener(
    'scroll',
    () => {
      if (reportQueued) return
      reportQueued = true
      requestAnimationFrame(() => {
        reportQueued = false
        if (!destroyed) report()
      })
    },
    { passive: true },
  )

  const stopSwipes = detectSwipes(scroller, {
    onSwipe: direction => (direction === 'left' ? renderer.next() : renderer.prev()),
    onTap: e => {
      if (e.pointerType !== 'mouse') host.toggleChrome()
    },
    enabled: () => scroller.scrollWidth <= scroller.clientWidth + 1,
  })

  const scrollTo = (top: number) => scroller.scrollTo({ top, behavior: 'instant' })

  function goToPage(page: number, offset = 0) {
    scrollTo(layout.scrollTopFor(pdfPosition(page, offset, slots.length)))
  }

  /** The page (0-based) and how far down it an outline destination points. */
  async function resolveDest(dest: Outline['dest']): Promise<{ index: number; offset: number } | null> {
    if (!doc) return null
    const explicit = typeof dest === 'string' ? await doc.getDestination(dest) : dest
    if (!Array.isArray(explicit) || explicit.length === 0) return null
    const ref = explicit[0]
    const index =
      typeof ref === 'number' && Number.isInteger(ref)
        ? ref
        : ref && typeof ref === 'object'
          ? await doc.getPageIndex(ref as Parameters<PDFDocumentProxy['getPageIndex']>[0])
          : null
    if (index === null || index < 0 || index >= slots.length) return null
    // [ref, {name: 'XYZ'}, left, top, zoom] or [ref, {name: 'FitH'}, top]
    const kind = (explicit[1] as { name?: string } | undefined)?.name
    const top = kind === 'XYZ' ? explicit[3] : kind === 'FitH' || kind === 'FitBH' ? explicit[2] : null
    let offset = 0
    if (typeof top === 'number') {
      const page = await getPage(slots[index])
      const viewport = page.getViewport({ scale: 1 })
      offset = Math.min(1, Math.max(0, viewport.convertToViewportPoint(0, top)[1] / viewport.height))
    }
    return { index, offset }
  }

  async function loadOutline() {
    const nodes = await doc!.getOutline().catch(() => null)
    if (!nodes || destroyed) return
    type Node = { title: string; dest: string | unknown[] | null; items: Node[] }
    const build = (list: Node[], prefix: string): TocItem[] =>
      list.map((node, i) => {
        const id = `${prefix}${i}`
        const item: TocItem = { id, label: node.title.trim() || 'Untitled', children: [] }
        const entry: Outline = { item, dest: node.dest }
        outline.push(entry)
        outlineById.set(id, entry)
        item.children = build(node.items ?? [], `${id}.`)
        return item
      })
    tocItems = build(nodes as Node[], 'o')
    // Find each entry's page in the background, so the current chapter can be shown.
    for (const entry of outline) {
      if (destroyed) return
      const target = await resolveDest(entry.dest).catch(() => null)
      if (target) entry.page = target.index + 1
    }
    report()
  }
  let tocItems: TocItem[] = []

  function setZoom(next: PdfZoom) {
    zoom = next
    applyLayout()
    const settings = host.settings()
    host.saveSettings({ ...settings, pdf: { zoom: next } })
  }

  function updateZoomControls() {
    if (zoomLabel) zoomLabel.textContent = `${Math.round((scale / CSS_PER_PT) * 100)}%`
    if (fitButtons) {
      fitButtons.width.setAttribute('aria-pressed', String(zoom === 'fit-width'))
      fitButtons.page.setAttribute('aria-pressed', String(zoom === 'fit-page'))
    }
  }


  const renderer: BookRenderer = {
    element: scroller,

    async open(initial: ReadingPosition | null) {
      ;({ doc, task } = await openPdf(file))
      if (destroyed) return void task.destroy()
      const count = doc.numPages
      const start = initial?.kind === 'pdf' ? fitPdfPosition(initial, count) : pdfPosition(1, 0, count)

      // Estimate every page's size from the first one (and the one being resumed); the
      // rest are corrected as they load.
      // Closing the reader meanwhile destroys the document, which rejects this.
      const first = await doc.getPage(1).catch(error => {
        if (destroyed) return null
        throw error
      })
      if (!first || destroyed) return
      const base = first.getViewport({ scale: 1 })
      sizes = Array.from({ length: count }, () => ({ width: base.width, height: base.height }))
      slots = sizes.map((_, index) => {
        const el = h('div', { class: 'pdf-page', 'data-index': index, role: 'img', 'aria-label': `Page ${index + 1}` })
        return { index, el, near: false }
      })
      slots[0].page = first
      slots[0].loading = Promise.resolve(first)
      if (start.page > 1) await getPage(slots[start.page - 1]).catch(() => undefined)
      pagesEl.replaceChildren(...slots.map(s => s.el))

      applyLayout(start)
      for (const slot of slots) observer.observe(slot.el)
      resizeObserver.observe(scroller)
      void loadOutline()
    },

    toc: () => tocItems,

    async goToToc(id) {
      const entry = outlineById.get(id)
      const target = entry && (await resolveDest(entry.dest).catch(() => null))
      if (target) goToPage(target.index + 1, target.offset)
    },

    async goToFraction(fraction) {
      const exact = Math.min(Math.max(0, fraction), 1) * slots.length
      const index = Math.min(slots.length - 1, Math.floor(exact))
      goToPage(index + 1, exact - index)
    },

    next: () => scrollTo(layout.turnTarget(scroller.scrollTop, scroller.clientHeight, 1)),
    prev: () => scrollTo(layout.turnTarget(scroller.scrollTop, scroller.clientHeight, -1)),

    settingsControls() {
      zoomLabel = h('output', { class: 'zoom-level', 'aria-live': 'polite', 'aria-label': 'Zoom level' })
      const width = h(
        'button',
        { type: 'button', class: 'button toggle', onclick: () => setZoom('fit-width') },
        icon(icons.fitWidth),
        'Fit width',
      )
      const page = h(
        'button',
        { type: 'button', class: 'button toggle', onclick: () => setZoom('fit-page') },
        icon(icons.fitPage),
        'Fit page',
      )
      fitButtons = { width, page }
      updateZoomControls()
      return h(
        'div',
        { class: 'settings-group' },
        h('p', { class: 'settings-label', id: 'zoom-label' }, 'Zoom'),
        h(
          'div',
          { class: 'zoom-row', role: 'group', 'aria-labelledby': 'zoom-label' },
          h(
            'button',
            { type: 'button', class: 'icon-button bordered', 'aria-label': 'Zoom out', title: 'Zoom out (−)', onclick: () => setZoom(stepZoom(scale, -1)) },
            icon(icons.zoomOut),
          ),
          zoomLabel,
          h(
            'button',
            { type: 'button', class: 'icon-button bordered', 'aria-label': 'Zoom in', title: 'Zoom in (+)', onclick: () => setZoom(stepZoom(scale, 1)) },
            icon(icons.zoomIn),
          ),
        ),
        h('div', { class: 'fit-row' }, width, page),
      )
    },

    tocExtras(close) {
      const input = h('input', {
        type: 'number',
        id: 'go-to-page',
        min: 1,
        max: slots.length,
        value: layout.currentPage(scroller.scrollTop, scroller.clientHeight),
        inputmode: 'numeric',
      })
      const form = h(
        'form',
        { class: 'go-to-page' },
        h('label', { for: 'go-to-page' }, `Go to page (1–${slots.length})`),
        h('div', { class: 'go-row' }, input, h('button', { type: 'submit', class: 'button primary' }, 'Go')),
      )
      form.addEventListener('submit', e => {
        e.preventDefault()
        const page = Number(input.value)
        if (!Number.isInteger(page) || page < 1 || page > slots.length) {
          input.setCustomValidity(`Enter a page from 1 to ${slots.length}.`)
          input.reportValidity()
          return
        }
        close()
        goToPage(page)
        scroller.focus()
      })
      input.addEventListener('input', () => input.setCustomValidity(''))
      return form
    },

    handleKey(e) {
      switch (e.key) {
        case '+':
        case '=':
          setZoom(stepZoom(scale, 1))
          return true
        case '-':
          setZoom(stepZoom(scale, -1))
          return true
        case 'PageDown':
          renderer.next()
          return true
        case 'PageUp':
          renderer.prev()
          return true
        case ' ':
          if (e.shiftKey) renderer.prev()
          else renderer.next()
          return true
        case 'Home':
          scrollTo(0)
          return true
        case 'End':
          scrollTo(layout.totalHeight)
          return true
        case 'ArrowDown':
          scroller.scrollBy({ top: 48, behavior: 'instant' })
          return true
        case 'ArrowUp':
          scroller.scrollBy({ top: -48, behavior: 'instant' })
          return true
        default:
          return false
      }
    },

    focus: () => scroller.focus({ preventScroll: true }),

    async destroy() {
      destroyed = true
      observer.disconnect()
      resizeObserver.disconnect()
      stopSwipes()
      for (const slot of slots) {
        slot.task?.cancel()
        freeCanvas(slot.canvas)
      }
      slots = []
      await task?.destroy()
    },
  }

  return renderer
}
