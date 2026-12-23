import '../../vendor/foliate-js/view.js'
import type { TocEntry } from '../../vendor/foliate-js/epub.js'
import type { RelocateDetail, View as FoliateView } from '../../vendor/foliate-js/view.js'
import { cleanText } from '../library/import.ts'
import { FONT_SIZES, type EpubTheme, type Settings } from '../storage/db.ts'
import { h, icon } from '../ui/dom.ts'
import * as icons from '../ui/icons.ts'
import { clamp01, type ReadingPosition } from '../reader/position.ts'
import { classifyGesture } from '../reader/swipe.ts'
import type { ReaderHost } from '../reader/reader-shell.ts'
import type { BookRenderer, TocItem } from '../reader/types.ts'
import { openEpub, type OpenedEpub } from './open.ts'
import { installSanitizer } from './sanitize.ts'
import { configureSandbox } from './sandbox.ts'
import { READING_THEMES, THEME_NAMES, readingCss } from './themes.ts'

const THEMES: EpubTheme[] = ['light', 'sepia', 'dark']

const reducedMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches

/** Keys pressed inside the book's iframe, passed on to the reader shell. */
function forwardKeys(doc: Document, target: HTMLElement) {
  doc.addEventListener('keydown', e => {
    const copy = new KeyboardEvent('keydown', {
      key: e.key,
      code: e.code,
      shiftKey: e.shiftKey,
      altKey: e.altKey,
      ctrlKey: e.ctrlKey,
      metaKey: e.metaKey,
      repeat: e.repeat,
      bubbles: true,
      cancelable: true,
    })
    target.dispatchEvent(copy)
    if (copy.defaultPrevented) e.preventDefault()
  })
}

export function createEpubRenderer(file: Blob, host: ReaderHost): BookRenderer {
  const element = h('div', { class: 'epub-stage', tabindex: '-1', role: 'region', 'aria-label': 'Book text' })
  let opened: OpenedEpub | undefined
  let view: FoliateView | undefined
  let tocItems: TocItem[] = []
  const hrefs = new Map<string, string>()
  let destroyed = false

  let fontSizeLabel: HTMLOutputElement | undefined

  const epubSettings = () => host.settings().epub

  function applyStyles() {
    const { theme, fontSize } = epubSettings()
    const colours = READING_THEMES[theme]
    element.style.background = colours.bg
    element.closest('.reader')?.setAttribute('data-reading-theme', theme)
    // Fixed-layout books (comics, picture books) keep their own styles.
    view?.renderer.setStyles?.(readingCss(theme, fontSize))
    if (fontSizeLabel) fontSizeLabel.textContent = `${fontSize}%`
  }

  function saveEpubSettings(change: Partial<Settings['epub']>) {
    const settings = host.settings()
    host.saveSettings({ ...settings, epub: { ...settings.epub, ...change } })
    applyStyles()
  }

  function setFontSize(size: number) {
    const fontSize = Math.min(FONT_SIZES.max, Math.max(FONT_SIZES.min, size))
    if (fontSize !== epubSettings().fontSize) saveEpubSettings({ fontSize })
  }

  function convertToc(entries: TocEntry[] | undefined | null): TocItem[] {
    return (entries ?? []).map((entry, i) => {
      const id = String(entry.id ?? `x${hrefs.size}-${i}`)
      if (entry.href) hrefs.set(id, entry.href)
      return {
        id,
        label: cleanText(entry.label, 200) ?? 'Untitled',
        children: convertToc(entry.subitems),
      }
    })
  }

  /**
   * `detail` is foliate-js's location, where `fraction` is where the visible
   * page ends. `page` is the renderer's: which section, and where in it the
   * page starts. Progress shows where the page starts, like the PDF reader,
   * and 100% on the last page.
   */
  function onRelocate(detail: RelocateDetail, page: { index: number; fraction?: number }) {
    const bounds = view?.getSectionFractions() ?? []
    const from = bounds[page.index]
    const to = bounds[page.index + 1]
    const start = from != null && to != null ? from + (page.fraction ?? 0) * (to - from) : detail.fraction
    const fraction = view?.renderer.atEnd && detail.fraction >= 0.99 ? 1 : clamp01(start)
    const tocLabel = cleanText(detail.tocItem?.label, 80)
    const label =
      tocLabel ?? (detail.section ? `Section ${detail.section.current + 1} of ${detail.section.total}` : 'Reading')
    renderer.onLocation?.({
      position: { kind: 'epub', cfi: detail.cfi, fraction },
      label,
      tocId: detail.tocItem?.id != null ? String(detail.tocItem.id) : undefined,
    })
  }

  /** Each section of the book is a new document in an iframe. */
  function onSectionLoad(doc: Document) {
    forwardKeys(doc, element)
    // A tap with a finger: the outer quarters turn the page, the middle
    // shows or hides the toolbars. Swipes are handled by foliate-js.
    let start: { x: number; y: number; t: number } | null = null
    doc.addEventListener('pointerdown', e => {
      start = e.pointerType === 'touch' && e.isPrimary ? { x: e.clientX, y: e.clientY, t: e.timeStamp } : null
    })
    doc.addEventListener('pointercancel', () => (start = null))
    doc.addEventListener('pointerup', e => {
      if (!start || e.pointerType !== 'touch') return
      const gesture = classifyGesture(e.clientX - start.x, e.clientY - start.y, e.timeStamp - start.t)
      start = null
      if (gesture !== 'tap') return
      if ((e.target as Element | null)?.closest?.('a[href]')) return
      if (doc.getSelection()?.type === 'Range') return
      // The iframe holds the whole section and is scrolled sideways, so
      // convert to a position in the visible page.
      const frame = doc.defaultView?.frameElement?.getBoundingClientRect()
      const box = element.getBoundingClientRect()
      const x = (frame?.left ?? box.left) + e.clientX - box.left
      const edge = box.width / 4
      if (x < edge) renderer.prev()
      else if (x > box.width - edge) renderer.next()
      else host.toggleChrome()
    })
  }

  const renderer: BookRenderer = {
    element,

    async open(initial: ReadingPosition | null) {
      await configureSandbox()
      opened = await openEpub(file)
      if (destroyed) return void opened.close()
      const { book } = opened
      // Before foliate-js adds its own listeners, so every resource passes through.
      installSanitizer(book.transformTarget)

      view = document.createElement('foliate-view') as FoliateView
      element.append(view)
      view.addEventListener('load', e => onSectionLoad((e as CustomEvent<{ doc: Document }>).detail.doc))
      view.addEventListener('external-link', e => {
        e.preventDefault()
        const href = (e as CustomEvent<{ href_: string }>).detail.href_
        // Only web links, in a new tab that can't reach back to this one.
        if (/^https?:\/\//i.test(href)) window.open(href, '_blank', 'noopener,noreferrer')
      })
      await view.open(book)

      const paginator = view.renderer
      // After foliate-js's own listener, which has then set `lastLocation`.
      paginator.addEventListener('relocate', e => {
        if (view?.lastLocation) onRelocate(view.lastLocation, (e as CustomEvent<{ index: number; fraction?: number }>).detail)
      })
      paginator.setAttribute('flow', 'paginated')
      paginator.setAttribute('max-inline-size', '720px')
      paginator.setAttribute('max-column-count', '2')
      paginator.setAttribute('gap', '6%')
      paginator.setAttribute('margin', '40px')
      if (!reducedMotion()) paginator.setAttribute('animated', '')
      applyStyles()

      tocItems = convertToc(book.toc)

      if (initial?.kind === 'epub') {
        try {
          await view.goTo(initial.cfi)
          if (view.lastLocation) return
        } catch (error) {
          console.warn('Could not go to the saved position', error)
        }
        // The saved CFI didn't resolve (e.g. the book changed); fall back to
        // the same point by fraction.
        await view.goToFraction(initial.fraction)
        return
      }
      await view.goToTextStart().catch(() => undefined)
      if (!view.lastLocation) await view.goTo(0)
    },

    toc: () => tocItems,

    async goToToc(id) {
      const href = hrefs.get(id)
      if (href) await view?.goTo(href)
    },

    async goToFraction(fraction) {
      await view?.goToFraction(clamp01(fraction))
    },

    next: () => void view?.next(),
    prev: () => void view?.prev(),

    settingsControls() {
      const { fontSize, theme } = epubSettings()
      fontSizeLabel = h('output', { class: 'zoom-level', 'aria-live': 'polite', 'aria-label': 'Current text size' }, `${fontSize}%`)
      const step = (dir: number) => setFontSize(epubSettings().fontSize + dir * FONT_SIZES.step)
      const themeOptions = THEMES.map(name =>
        h(
          'label',
          { class: `theme-option theme-${name}` },
          h('input', {
            type: 'radio',
            name: 'reading-theme',
            value: name,
            checked: name === theme,
            onchange: () => saveEpubSettings({ theme: name }),
          }),
          h('span', { class: 'theme-swatch', 'aria-hidden': 'true' }, 'Aa'),
          THEME_NAMES[name],
        ),
      )
      const themes = h('fieldset', { class: 'theme-row' }, h('legend', { class: 'settings-label' }, 'Theme'), ...themeOptions)
      if (view?.isFixedLayout)
        return h(
          'div',
          { class: 'settings-group' },
          h('p', { class: 'settings-note' }, 'This book has a fixed page layout, so its text size and colours can’t be changed.'),
          themes,
        )
      return h(
        'div',
        { class: 'settings-group' },
        h('p', { class: 'settings-label', id: 'font-size-label' }, 'Text size'),
        h(
          'div',
          { class: 'zoom-row', role: 'group', 'aria-labelledby': 'font-size-label' },
          h(
            'button',
            { type: 'button', class: 'icon-button bordered', 'aria-label': 'Smaller text', title: 'Smaller text (−)', onclick: () => step(-1) },
            icon(icons.textSmaller),
          ),
          fontSizeLabel,
          h(
            'button',
            { type: 'button', class: 'icon-button bordered', 'aria-label': 'Larger text', title: 'Larger text (+)', onclick: () => step(1) },
            icon(icons.textLarger),
          ),
        ),
        themes,
      )
    },

    handleKey(e) {
      const { key } = e
      if (key === '+' || key === '=') setFontSize(epubSettings().fontSize + FONT_SIZES.step)
      else if (key === '-' || key === '_') setFontSize(epubSettings().fontSize - FONT_SIZES.step)
      else if (key === 'PageDown' || (key === ' ' && !e.shiftKey)) void view?.next()
      else if (key === 'PageUp' || (key === ' ' && e.shiftKey)) void view?.prev()
      else if (key === 'Home') void view?.goToFraction(0)
      else if (key === 'End') void view?.goToFraction(1)
      else return false
      return true
    },

    focus: () => element.focus({ preventScroll: true }),

    async destroy() {
      destroyed = true
      view?.close()
      view?.remove()
      view = undefined
      await opened?.close()
      opened = undefined
    },
  }
  return renderer
}
