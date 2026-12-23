import type { BookRecord, Settings, Store } from '../storage/db.ts'
import { announce, h, icon } from '../ui/dom.ts'
import * as icons from '../ui/icons.ts'
import type { View } from '../library/library-view.ts'
import { PositionSaver, progressLabel, type ReadingPosition } from './position.ts'
import type { BookRenderer, Location, TocItem } from './types.ts'

/** What a renderer may ask of the shell around it. */
export interface ReaderHost {
  /** Shows or hides the toolbars (a tap in the middle of the page). */
  toggleChrome(): void
  settings(): Settings
  saveSettings(settings: Settings): void
}

const isTyping = (target: EventTarget | null) =>
  target instanceof HTMLElement && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName))

/**
 * The reading screen around a renderer: toolbars, contents, settings,
 * progress, keyboard shortcuts and saving the position.
 */
export function readerShell(options: {
  store: Store
  book: BookRecord
  settings: Settings
  initial: ReadingPosition | null
  createRenderer: (host: ReaderHost) => BookRenderer
}): View {
  const { store, book } = options
  let settings = options.settings
  let location: Location | undefined

  const saver = new PositionSaver(position => store.savePosition(book.id, position), { initial: options.initial })

  const host: ReaderHost = {
    toggleChrome: () => setImmersive(!element.classList.contains('immersive')),
    settings: () => settings,
    saveSettings(next) {
      settings = next
      void store.saveSettings(next)
    },
  }
  const renderer = options.createRenderer(host)

  // Top bar
  const backLink = h('a', { class: 'icon-button', href: '#/', 'aria-label': 'Back to library', title: 'Back to library' }, icon(icons.back))
  const tocButton = h(
    'button',
    { type: 'button', class: 'icon-button', 'aria-label': 'Contents', title: 'Contents (C)', 'aria-haspopup': 'dialog' },
    icon(icons.contents),
  )
  const settingsButton = h(
    'button',
    { type: 'button', class: 'icon-button', 'aria-label': 'Display settings', title: 'Display settings', 'aria-haspopup': 'dialog' },
    icon(icons.settings),
  )
  const top = h(
    'header',
    { class: 'reader-bar reader-top' },
    backLink,
    h('h1', { class: 'reader-title' }, book.title),
    tocButton,
    settingsButton,
  )

  // Bottom bar
  const prevButton = h('button', { type: 'button', class: 'icon-button', 'aria-label': 'Previous page', title: 'Previous page (←)' }, icon(icons.back))
  const nextButton = h('button', { type: 'button', class: 'icon-button', 'aria-label': 'Next page', title: 'Next page (→)' }, icon(icons.next))
  const slider = h('input', {
    type: 'range',
    class: 'progress-slider',
    min: 0,
    max: 1000,
    step: 1,
    value: 0,
    'aria-label': 'Position in book',
  })
  const progressText = h('span', { class: 'progress-text', 'aria-hidden': 'true' }, '')
  const bottom = h(
    'footer',
    { class: 'reader-bar reader-bottom' },
    prevButton,
    h('div', { class: 'progress' }, slider, progressText),
    nextButton,
  )

  const stage = h('div', { class: 'reader-stage' }, renderer.element)
  const tocDialog = h('dialog', { class: 'drawer', 'aria-labelledby': 'toc-heading' })
  const settingsDialog = h('dialog', { class: 'settings-dialog', 'aria-labelledby': 'settings-heading' })

  const element = h(
    'div',
    { class: 'reader', 'data-format': book.format, 'data-title': book.title },
    top,
    stage,
    bottom,
    tocDialog,
    settingsDialog,
  )

  function setImmersive(on: boolean) {
    element.classList.toggle('immersive', on)
  }
  // Keyboard users never lose the toolbars: focusing one brings it back.
  element.addEventListener('focusin', e => {
    if (top.contains(e.target as Node) || bottom.contains(e.target as Node)) setImmersive(false)
  })

  renderer.onLocation = loc => {
    location = loc
    saver.update(loc.position)
    const fraction = loc.position.fraction
    if (document.activeElement !== slider) slider.value = String(Math.round(fraction * 1000))
    slider.style.setProperty('--fill', `${fraction * 100}%`)
    const text = `${loc.label} · ${progressLabel(fraction)}`
    slider.setAttribute('aria-valuetext', text)
    progressText.textContent = text
  }

  prevButton.addEventListener('click', () => renderer.prev())
  nextButton.addEventListener('click', () => renderer.next())
  slider.addEventListener('change', () => void renderer.goToFraction(Number(slider.value) / 1000))

  // Contents
  function tocList(items: TocItem[], current?: string): HTMLUListElement {
    return h(
      'ul',
      {},
      ...items.map(item =>
        h(
          'li',
          {},
          h(
            'button',
            {
              type: 'button',
              class: 'toc-item',
              'aria-current': item.id === current ? 'location' : undefined,
              onclick: async () => {
                tocDialog.close()
                await renderer.goToToc(item.id)
                renderer.focus()
              },
            },
            item.label,
          ),
          item.children.length ? tocList(item.children, current) : null,
        ),
      ),
    )
  }

  function openToc() {
    const items = renderer.toc()
    const closeButton = h(
      'button',
      { type: 'button', class: 'icon-button', 'aria-label': 'Close contents', onclick: () => tocDialog.close() },
      icon(icons.close),
    )
    tocDialog.replaceChildren(
      h('div', { class: 'drawer-head' }, h('h2', { id: 'toc-heading' }, 'Contents'), closeButton),
      renderer.tocExtras?.(() => tocDialog.close()) ?? '',
      items.length
        ? h('nav', { class: 'toc', 'aria-labelledby': 'toc-heading' }, tocList(items, location?.tocId))
        : h('p', { class: 'toc-empty' }, 'This book has no table of contents.'),
    )
    tocDialog.showModal()
    const current = tocDialog.querySelector<HTMLElement>('[aria-current]')
    current?.scrollIntoView({ block: 'center' })
    ;(current ?? closeButton).focus()
  }
  tocButton.addEventListener('click', openToc)
  tocDialog.addEventListener('close', () => tocButton.focus({ preventScroll: true }))
  // Clicking the backdrop (outside the drawer) closes it.
  for (const dialog of [tocDialog, settingsDialog])
    dialog.addEventListener('click', e => {
      if (e.target === dialog) dialog.close()
    })

  // Settings
  const shortcuts = () => {
    const sizeKeys = book.format === 'pdf' ? 'Zoom in or out' : 'Larger or smaller text'
    const rows: [string, string][] = [
      ['→ ←', 'Next or previous page'],
      ['Space, Page Down, Page Up', 'Next or previous page'],
      ['Home, End', 'Start or end of the book'],
      ['+ −', sizeKeys],
      ['C', 'Contents'],
      ['F', 'Hide or show the toolbars'],
      ['Esc', 'Close a panel, or show the toolbars'],
    ]
    return h(
      'details',
      { class: 'shortcuts' },
      h('summary', {}, 'Keyboard shortcuts'),
      h('dl', {}, ...rows.flatMap(([keys, action]) => [h('dt', {}, keys), h('dd', {}, action)])),
    )
  }
  settingsButton.addEventListener('click', () => {
    const closeButton = h(
      'button',
      { type: 'button', class: 'icon-button', 'aria-label': 'Close settings', onclick: () => settingsDialog.close() },
      icon(icons.close),
    )
    settingsDialog.replaceChildren(
      h('div', { class: 'drawer-head' }, h('h2', { id: 'settings-heading' }, 'Display'), closeButton),
      renderer.settingsControls(),
      shortcuts(),
    )
    settingsDialog.showModal()
    closeButton.focus()
  })
  settingsDialog.addEventListener('close', () => settingsButton.focus({ preventScroll: true }))

  // Keyboard
  const onKey = (e: KeyboardEvent) => {
    if (e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey || isTyping(e.target)) return
    if (tocDialog.open || settingsDialog.open) return
    if (e.key === 'ArrowRight') renderer.next()
    else if (e.key === 'ArrowLeft') renderer.prev()
    else if (e.key === 'c' || e.key === 'C') openToc()
    else if (e.key === 'f' || e.key === 'F') {
      const on = !element.classList.contains('immersive')
      setImmersive(on)
      announce(on ? 'Toolbars hidden. Press F or Escape to show them.' : 'Toolbars shown.')
    } else if (e.key === 'Escape' && element.classList.contains('immersive')) setImmersive(false)
    else if (!renderer.handleKey?.(e)) return
    e.preventDefault()
  }
  document.addEventListener('keydown', onKey)

  // Save the position when the tab is hidden or closed, which may be the last chance.
  const onHide = () => {
    if (document.visibilityState === 'hidden') void saver.flush()
  }
  const onPageHide = () => void saver.flush()
  document.addEventListener('visibilitychange', onHide)
  window.addEventListener('pagehide', onPageHide)

  return {
    element,
    async mount() {
      await renderer.open(options.initial)
      if (options.initial && location) announce(`Resumed at ${location.label}.`)
    },
    focus: () => renderer.focus(),
    async dispose() {
      document.removeEventListener('keydown', onKey)
      document.removeEventListener('visibilitychange', onHide)
      window.removeEventListener('pagehide', onPageHide)
      await saver.flush()
      await renderer.destroy()
    },
  }
}
