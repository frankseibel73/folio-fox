import { INSECURE_MESSAGE } from '../errors.ts'
import type { BookFormat, BookRecord, Store } from '../storage/db.ts'
import { progressLabel } from '../reader/position.ts'
import { announce, h, icon } from '../ui/dom.ts'
import * as icons from '../ui/icons.ts'
import { importFiles, summarize, type MetadataReader } from './import.ts'
import {
  exportProgress,
  importProgress,
  ProgressFileError,
  progressBlob,
  progressFileName,
  readProgressFile,
  summarizeImport,
  type ImportSummary,
} from './progress-file.ts'

export interface View {
  element: HTMLElement
  /** Runs once the element is in the page (so it can measure itself). May throw a BookError. */
  mount?(): Promise<void>
  /** Focus the element a keyboard user would expect after the view opens. */
  focus?(): void
  dispose(): void | Promise<void>
}

const ACCEPT = '.epub,.pdf,application/epub+zip,application/pdf'

/** A stable, gentle colour for a book without a cover. */
const hueFor = (id: string) => [...id].reduce((sum, c) => (sum * 31 + c.charCodeAt(0)) % 360, 7)

export function libraryView(store: Store, readers: Partial<Record<BookFormat, MetadataReader>>): View {
  const coverUrls: string[] = []
  let busy = false

  const fileInput = h('input', {
    type: 'file',
    accept: ACCEPT,
    multiple: true,
    class: 'visually-hidden',
    tabindex: -1,
    'aria-hidden': 'true',
  })
  const addButton = h(
    'button',
    { type: 'button', class: 'button primary', onclick: () => fileInput.click() },
    icon(icons.plus),
    'Add books',
  )
  const list = h('ul', { class: 'book-grid', 'aria-labelledby': 'library-heading' })
  const empty = h(
    'div',
    { class: 'empty-state' },
    icon(icons.upload, 'icon empty-icon'),
    h('p', { class: 'empty-title' }, 'Your shelf is empty'),
    h('p', {}, 'Drop EPUB or PDF files anywhere on this page, or choose them with “Add books”.'),
    h('p', { class: 'empty-note' }, 'Books stay on this device. They are stored in this browser and never uploaded.'),
  )
  const busyNote = h('p', { class: 'busy-note', hidden: true, role: 'status' }, 'Adding books…')
  const dropOverlay = h(
    'div',
    { class: 'drop-overlay', hidden: true, 'aria-hidden': 'true' },
    h('div', { class: 'drop-target' }, icon(icons.upload, 'icon drop-icon'), h('p', {}, 'Drop to add to your library')),
  )
  const dialog = h('dialog', { 'aria-labelledby': 'remove-heading', 'aria-describedby': 'remove-text' })

  const progressInput = h('input', {
    type: 'file',
    accept: '.json,application/json',
    class: 'visually-hidden',
    tabindex: -1,
    'aria-hidden': 'true',
  })
  const exportButton = h(
    'button',
    { type: 'button', class: 'button', onclick: () => void exportFile() },
    icon(icons.download),
    'Export progress',
  )
  const importButton = h(
    'button',
    { type: 'button', class: 'button', onclick: () => progressInput.click() },
    icon(icons.upload),
    'Import progress',
  )
  const progressTools = h(
    'section',
    { class: 'progress-tools', 'aria-labelledby': 'progress-heading', hidden: true },
    h('h2', { id: 'progress-heading' }, 'Reading progress'),
    h(
      'p',
      {},
      'Save your place in every book to a file. Import it to restore your progress after clearing this browser’s data, ' +
        'or in another browser or on another device that has the same books.',
    ),
    h('div', { class: 'progress-actions' }, exportButton, importButton, progressInput),
  )

  const element = h(
    'div',
    { class: 'library' },
    h(
      'header',
      { class: 'app-header' },
      h('div', { class: 'brand' }, icon(icons.foxLogo, 'logo'), h('span', { class: 'brand-name' }, 'Folio Fox')),
      addButton,
      fileInput,
    ),
    h(
      'section',
      { class: 'shelf' },
      h('h1', { id: 'library-heading', class: 'shelf-heading' }, 'Your library'),
      window.isSecureContext ? null : h('p', { class: 'notice', role: 'note' }, INSECURE_MESSAGE),
      busyNote,
      list,
      empty,
      progressTools,
    ),
    dropOverlay,
    dialog,
  )

  function cover(book: BookRecord): HTMLElement {
    if (book.cover) {
      const url = URL.createObjectURL(book.cover)
      coverUrls.push(url)
      return h('div', { class: 'cover' }, h('img', { src: url, alt: '', loading: 'lazy', decoding: 'async' }))
    }
    const generated = h(
      'div',
      { class: 'cover generated' },
      h('span', { class: 'generated-title' }, book.title),
      book.author ? h('span', { class: 'generated-author' }, book.author) : null,
      icon(icons.foxLogo, 'generated-logo'),
    )
    generated.style.setProperty('--hue', String(hueFor(book.id)))
    return generated
  }

  function card(book: BookRecord): HTMLLIElement {
    const progress = book.progress ?? 0
    const started = progress > 0
    const bar = h('div', { class: 'progress-bar', 'aria-hidden': 'true' }, h('span'))
    ;(bar.firstElementChild as HTMLElement).style.width = `${progress * 100}%`
    return h(
      'li',
      { class: 'book-card' },
      h(
        'a',
        { class: 'book-open', href: `#/read/${encodeURIComponent(book.id)}` },
        cover(book),
        started ? bar : null,
        h('span', { class: 'book-title' }, book.title),
        book.author ? h('span', { class: 'book-author' }, book.author) : null,
        h('span', { class: 'visually-hidden' }, started ? `, ${progressLabel(progress)} read` : ', not started'),
      ),
      h(
        'div',
        { class: 'book-meta' },
        h('span', { class: 'format-badge' }, book.format.toUpperCase()),
        started ? h('span', { class: 'book-progress', 'aria-hidden': 'true' }, icon(icons.bookmark), progressLabel(progress)) : null,
        started
          ? h(
              'button',
              {
                type: 'button',
                class: 'icon-button clear-progress',
                'aria-label': `Clear progress in ${book.title}`,
                title: 'Clear progress',
                onclick: () => confirmClear(book),
              },
              icon(icons.restart),
            )
          : null,
        h(
          'button',
          { type: 'button', class: 'icon-button remove', title: 'Remove book', 'aria-label': `Remove ${book.title}`, onclick: () => confirmRemove(book) },
          icon(icons.trash),
        ),
      ),
    )
  }

  async function render() {
    const books = await store.listBooks()
    for (const url of coverUrls.splice(0)) URL.revokeObjectURL(url)
    list.replaceChildren(...books.map(card))
    list.hidden = books.length === 0
    empty.hidden = books.length > 0
    progressTools.hidden = books.length === 0
  }

  function confirmRemove(book: BookRecord) {
    const cancel = h('button', { type: 'button', class: 'button', onclick: () => dialog.close() }, 'Keep it')
    const remove = h(
      'button',
      {
        type: 'button',
        class: 'button danger',
        onclick: async () => {
          dialog.close()
          await store.removeBook(book.id)
          await render()
          announce(`Removed “${book.title}”.`)
          addButton.focus()
        },
      },
      'Remove',
    )
    dialog.replaceChildren(
      h('h2', { id: 'remove-heading' }, 'Remove this book?'),
      h('p', { id: 'remove-text' }, `“${book.title}” and your place in it will be deleted from this browser.`),
      h('div', { class: 'dialog-actions' }, cancel, remove),
    )
    dialog.showModal()
    cancel.focus()
  }

  function confirmClear(book: BookRecord) {
    const cancel = h('button', { type: 'button', class: 'button', onclick: () => dialog.close() }, 'Keep it')
    const clear = h(
      'button',
      {
        type: 'button',
        class: 'button primary',
        onclick: async () => {
          dialog.close()
          await store.clearPosition(book.id)
          await render()
          announce(`Cleared your progress in “${book.title}”.`)
          // The clear button is gone now; focus the book itself.
          list.querySelector<HTMLElement>(`a[href="#/read/${CSS.escape(encodeURIComponent(book.id))}"]`)?.focus()
        },
      },
      'Clear progress',
    )
    dialog.replaceChildren(
      h('h2', { id: 'remove-heading' }, 'Clear your progress?'),
      h('p', { id: 'remove-text' }, `Your place in “${book.title}” will be forgotten, and the book will open at the beginning.`),
      h('div', { class: 'dialog-actions' }, cancel, clear),
    )
    dialog.showModal()
    cancel.focus()
  }

  async function exportFile() {
    const file = await exportProgress(store)
    if (!file.books.length) {
      showMessage('Nothing to export yet', 'You haven’t started any of your books, so there is no progress to save.')
      return
    }
    const url = URL.createObjectURL(progressBlob(file))
    const link = h('a', { href: url, download: progressFileName() })
    document.body.append(link)
    link.click()
    link.remove()
    setTimeout(() => URL.revokeObjectURL(url), 60_000)
    const n = file.books.length
    announce(`Exported your progress in ${n} ${n === 1 ? 'book' : 'books'}.`)
  }

  async function importFile(file: File) {
    let summary: ImportSummary
    try {
      summary = await importProgress(store, await readProgressFile(file))
    } catch (error) {
      if (!(error instanceof ProgressFileError)) console.warn('Progress import failed', error)
      const message = error instanceof ProgressFileError ? error.message : 'Something went wrong while reading the file.'
      showMessage('Progress could not be imported', `“${file.name}”: ${message}`, importButton)
      return
    }
    await render()
    // The dialog's description reads the summary out, so no separate announcement.
    const text = summarizeImport(summary)
    const missing = summary.missing
    const shown = missing.slice(0, 20)
    showMessage(
      'Progress imported',
      text,
      importButton,
      missing.length
        ? [
            h(
              'p',
              {},
              missing.length === 1
                ? 'Add this book, then import the file again to pick up your place in it:'
                : 'Add these books, then import the file again to pick up your place in them:',
            ),
            h(
              'ul',
              { class: 'problem-list' },
              ...shown.map(title => h('li', {}, h('strong', {}, title))),
              missing.length > shown.length ? h('li', {}, `and ${missing.length - shown.length} more`) : null,
            ),
          ]
        : [],
    )
  }

  function showMessage(heading: string, text: string, returnFocus: HTMLElement = exportButton, extra: Node[] = []) {
    const ok = h('button', { type: 'button', class: 'button primary', onclick: () => dialog.close() }, 'OK')
    dialog.replaceChildren(
      h('h2', { id: 'remove-heading' }, heading),
      h('p', { id: 'remove-text' }, text),
      ...extra,
      h('div', { class: 'dialog-actions' }, ok),
    )
    dialog.addEventListener('close', () => returnFocus.focus(), { once: true })
    dialog.showModal()
    ok.focus()
  }

  async function add(files: File[]) {
    if (!files.length || busy) return
    busy = true
    busyNote.hidden = false
    addButton.disabled = true
    try {
      const results = await importFiles(files, store, readers)
      if (results.some(r => r.status === 'added')) void navigator.storage?.persist?.()
      await render()
      const message = summarize(results)
      announce(message)
      if (results.some(r => r.status === 'failed')) showProblems(results.flatMap(r => (r.status === 'failed' ? [r] : [])))
    } finally {
      busy = false
      busyNote.hidden = true
      addButton.disabled = false
    }
  }

  function showProblems(failed: { name: string; message: string }[]) {
    const ok = h('button', { type: 'button', class: 'button primary', onclick: () => dialog.close() }, 'OK')
    dialog.replaceChildren(
      h('h2', { id: 'remove-heading' }, failed.length === 1 ? 'A file could not be added' : 'Some files could not be added'),
      h('ul', { id: 'remove-text', class: 'problem-list' }, ...failed.map(f => h('li', {}, h('strong', {}, f.name), ' ', f.message))),
      h('div', { class: 'dialog-actions' }, ok),
    )
    dialog.showModal()
    ok.focus()
  }

  progressInput.addEventListener('change', () => {
    const file = progressInput.files?.[0]
    progressInput.value = ''
    if (file) void importFile(file)
  })

  fileInput.addEventListener('change', () => {
    const files = Array.from(fileInput.files ?? [])
    fileInput.value = ''
    void add(files)
  })

  // Drag and drop anywhere on the page.
  let dragDepth = 0
  const hasFiles = (e: DragEvent) => e.dataTransfer?.types.includes('Files') ?? false
  const onDragEnter = (e: DragEvent) => {
    if (!hasFiles(e)) return
    e.preventDefault()
    dragDepth++
    dropOverlay.hidden = false
  }
  const onDragOver = (e: DragEvent) => {
    if (!hasFiles(e)) return
    e.preventDefault()
    if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy'
  }
  const onDragLeave = (e: DragEvent) => {
    if (!hasFiles(e)) return
    dragDepth = Math.max(0, dragDepth - 1)
    if (dragDepth === 0) dropOverlay.hidden = true
  }
  const onDrop = (e: DragEvent) => {
    if (!hasFiles(e)) return
    e.preventDefault()
    dragDepth = 0
    dropOverlay.hidden = true
    void add(Array.from(e.dataTransfer?.files ?? []))
  }
  document.addEventListener('dragenter', onDragEnter)
  document.addEventListener('dragover', onDragOver)
  document.addEventListener('dragleave', onDragLeave)
  document.addEventListener('drop', onDrop)

  void render()

  return {
    element,
    focus: () => addButton.focus({ preventScroll: true }),
    dispose() {
      document.removeEventListener('dragenter', onDragEnter)
      document.removeEventListener('dragover', onDragOver)
      document.removeEventListener('dragleave', onDragLeave)
      document.removeEventListener('drop', onDrop)
      for (const url of coverUrls.splice(0)) URL.revokeObjectURL(url)
    },
  }
}
