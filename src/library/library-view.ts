import { INSECURE_MESSAGE } from '../errors.ts'
import type { BookFormat, BookRecord, LibraryGrouping, Store } from '../storage/db.ts'
import { progressLabel } from '../reader/position.ts'
import { announce, h, icon } from '../ui/dom.ts'
import * as icons from '../ui/icons.ts'
import { importFiles, summarize, type MetadataReader } from './import.ts'
import {
  exportProgress,
  importProgress,
  isEmptyExport,
  ProgressFileError,
  progressBlob,
  progressFileName,
  readProgressFile,
  summarizeImport,
  type ImportSummary,
} from './progress-file.ts'
import { groupByAuthor, moveQueued, toggleQueued, upNext } from './shelf.ts'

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
  let books: BookRecord[] = []
  let grouping: LibraryGrouping = 'none'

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
  const groupSelect = h(
    'select',
    { id: 'group-select', onchange: () => void changeGrouping() },
    h('option', { value: 'none' }, 'Don’t group'),
    h('option', { value: 'author' }, 'By author'),
  )
  const toolbar = h(
    'div',
    { class: 'shelf-toolbar', hidden: true },
    h('h2', { id: 'all-books-heading' }, 'All books'),
    h('label', { class: 'group-control', for: 'group-select' }, 'Group', groupSelect),
  )
  /** Holds one grid of cards, or one section per author. */
  const list = h('div', { class: 'shelf-books' })
  const queueList = h('ol', { class: 'up-next', 'aria-labelledby': 'up-next-heading' })
  const queueSection = h(
    'section',
    { class: 'up-next-section', 'aria-labelledby': 'up-next-heading', hidden: true },
    h('h2', { id: 'up-next-heading' }, 'Up next'),
    queueList,
  )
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
      'Save your place in every book, and your Up next list, to a file. Import it to restore them after clearing this ' +
        'browser’s data, or in another browser or on another device that has the same books.',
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
      queueSection,
      toolbar,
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

  const bookHref = (book: BookRecord) => `#/read/${encodeURIComponent(book.id)}`
  const readLabel = (progress: number) => (progress > 0 ? `, ${progressLabel(progress)} read` : ', not started')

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
        { class: 'book-open', href: bookHref(book) },
        cover(book),
        started ? bar : null,
        h('span', { class: 'book-title' }, book.title),
        book.author ? h('span', { class: 'book-author' }, book.author) : null,
        h('span', { class: 'visually-hidden' }, readLabel(progress)),
      ),
      h(
        'div',
        { class: 'book-meta' },
        h('span', { class: 'format-badge' }, book.format.toUpperCase()),
        started ? h('span', { class: 'book-progress', 'aria-hidden': 'true' }, icon(icons.bookmark), progressLabel(progress)) : null,
        h(
          'button',
          {
            type: 'button',
            class: 'icon-button book-actions',
            title: 'Actions',
            'aria-label': `Actions for ${book.title}`,
            'aria-haspopup': 'dialog',
            'data-actions': book.id,
            onclick: () => showActions(book),
          },
          icon(icons.more),
        ),
      ),
    )
  }

  function queueItem(book: BookRecord, index: number, count: number): HTMLLIElement {
    const progress = book.progress ?? 0
    const control = (label: string, svg: string, data: string, onclick: () => void, disabled = false) =>
      h('button', { type: 'button', class: 'icon-button', title: label, 'aria-label': `${label}: ${book.title}`, 'data-queue': data, disabled, onclick }, icon(svg))
    return h(
      'li',
      { class: 'up-next-item' },
      h(
        'a',
        { class: 'up-next-open', href: bookHref(book) },
        cover(book),
        h(
          'span',
          { class: 'up-next-text' },
          h('span', { class: 'book-title' }, book.title),
          book.author ? h('span', { class: 'book-author' }, book.author) : null,
          h('span', { class: 'up-next-progress', 'aria-hidden': 'true' }, progress > 0 ? `${progressLabel(progress)} read` : 'Not started'),
          h('span', { class: 'visually-hidden' }, readLabel(progress)),
        ),
      ),
      h(
        'div',
        { class: 'up-next-controls' },
        control('Move earlier', icons.arrowUp, `${book.id}:earlier`, () => void move(book, -1), index === 0),
        control('Move later', icons.arrowDown, `${book.id}:later`, () => void move(book, 1), index === count - 1),
        control('Remove from Up next', icons.close, `${book.id}:remove`, () => void toggleQueue(book, 'queue')),
      ),
    )
  }

  function grid(items: BookRecord[], labelledBy: string): HTMLUListElement {
    return h('ul', { class: 'book-grid', 'aria-labelledby': labelledBy }, ...items.map(card))
  }

  async function render() {
    books = await store.listBooks()
    for (const url of coverUrls.splice(0)) URL.revokeObjectURL(url)

    const queued = upNext(books)
    queueList.replaceChildren(...queued.map((book, i) => queueItem(book, i, queued.length)))
    queueSection.hidden = queued.length === 0

    if (grouping === 'author') {
      list.replaceChildren(
        ...groupByAuthor(books).map((group, i) =>
          h(
            'section',
            { class: 'author-group', 'aria-labelledby': `author-${i}` },
            h('h3', { id: `author-${i}` }, group.author ?? 'Unknown author'),
            grid(group.books, `author-${i}`),
          ),
        ),
      )
    } else {
      list.replaceChildren(grid(books, 'all-books-heading'))
    }
    list.hidden = books.length === 0
    toolbar.hidden = books.length === 0
    empty.hidden = books.length > 0
    progressTools.hidden = books.length === 0
  }

  /** Focuses a control after a re-render, by a data attribute; falls back to "Add books". */
  function focusAfterRender(...selectors: string[]) {
    for (const selector of selectors) {
      const target = element.querySelector<HTMLButtonElement>(selector)
      if (target && !target.disabled) {
        target.focus()
        return
      }
    }
    addButton.focus()
  }
  const actionsButton = (book: BookRecord) => `[data-actions="${CSS.escape(book.id)}"]`
  const queueButton = (id: string, which: string) => `[data-queue="${CSS.escape(`${id}:${which}`)}"]`

  async function changeGrouping() {
    grouping = groupSelect.value === 'author' ? 'author' : 'none'
    const settings = await store.getSettings()
    await store.saveSettings({ ...settings, library: { group: grouping } })
    await render()
    announce(grouping === 'author' ? 'Books are grouped by author.' : 'Books are no longer grouped.')
  }

  /**
   * Adds a book to Up next, or takes it off. `from` says where the reader
   * acted, so focus can stay nearby.
   */
  async function toggleQueue(book: BookRecord, from: 'card' | 'queue') {
    const queued = upNext(books)
    const index = queued.findIndex(b => b.id === book.id)
    await store.setQueue(toggleQueued(queued, book.id))
    await render()
    if (index < 0) {
      announce(`Added “${book.title}” to Up next, at place ${queued.length + 1}.`)
      focusAfterRender(actionsButton(book))
    } else {
      announce(`Removed “${book.title}” from Up next.`)
      if (from === 'card') focusAfterRender(actionsButton(book))
      else {
        // Stay in the list: the book that took its place, or the one before it.
        const neighbour = queued[index + 1] ?? queued[index - 1]
        focusAfterRender(...(neighbour ? [queueButton(neighbour.id, 'remove')] : []), actionsButton(book))
      }
    }
  }

  async function move(book: BookRecord, step: -1 | 1) {
    const ids = moveQueued(upNext(books), book.id, step)
    await store.setQueue(ids)
    await render()
    announce(`Moved “${book.title}” to place ${ids.indexOf(book.id) + 1} of ${ids.length}.`)
    const same = step < 0 ? 'earlier' : 'later'
    const other = step < 0 ? 'later' : 'earlier'
    focusAfterRender(queueButton(book.id, same), queueButton(book.id, other))
  }

  function showActions(book: BookRecord) {
    const progress = book.progress ?? 0
    const queued = typeof book.queue === 'number'
    const action = (label: string, svg: string, onclick: () => void, className = '') =>
      h('button', { type: 'button', class: `action ${className}`.trim(), onclick }, icon(svg), label)
    const first = action(
      queued ? 'Remove from Up next' : 'Add to Up next',
      queued ? icons.queueRemove : icons.queueAdd,
      () => {
        dialog.close()
        void toggleQueue(book, 'card')
      },
    )
    const details = [book.author, book.format.toUpperCase(), progress > 0 ? `${progressLabel(progress)} read` : 'Not started']
    dialog.replaceChildren(
      h('h2', { id: 'remove-heading' }, book.title),
      h('p', { id: 'remove-text' }, details.filter(Boolean).join(' · ')),
      h(
        'div',
        { class: 'action-list' },
        first,
        action('Edit details', icons.edit, () => editDetails(book)),
        progress > 0 ? action('Clear progress', icons.restart, () => confirmClear(book)) : null,
        action('Remove book', icons.trash, () => confirmRemove(book), 'danger'),
      ),
      h('div', { class: 'dialog-actions' }, h('button', { type: 'button', class: 'button', onclick: () => dialog.close() }, 'Cancel')),
    )
    // Closing restores focus to the actions button by itself, unless a re-render
    // replaced that button meanwhile; then focus its replacement.
    dialog.addEventListener(
      'close',
      () => {
        const active = document.activeElement
        if (!active || active === document.body || !active.isConnected) focusAfterRender(actionsButton(book))
      },
      { once: true },
    )
    dialog.showModal()
    first.focus()
  }

  function editDetails(book: BookRecord) {
    const field = (id: string, label: string, value: string, required: boolean) => {
      const input = h('input', { id, type: 'text', value, maxlength: 300, required, autocomplete: 'off', spellcheck: 'false' })
      return { input, row: h('div', { class: 'field' }, h('label', { for: id }, label), input) }
    }
    const title = field('edit-title', 'Title', book.title, true)
    const author = field('edit-author', 'Author', book.author ?? '', false)
    const save = async (details: { title: string; author?: string } | 'reset') => {
      dialog.close()
      const updated = await store.updateDetails(book.id, details)
      await render()
      if (updated) {
        announce(details === 'reset' ? `Restored the details of “${updated.title}” from the book.` : `Saved the details of “${updated.title}”.`)
      }
      focusAfterRender(actionsButton(book))
    }
    const form = h(
      'form',
      {
        class: 'details-form',
        novalidate: true,
        onsubmit: (event: Event) => {
          event.preventDefault()
          const newTitle = title.input.value.trim().replace(/\s+/g, ' ')
          if (!newTitle) {
            title.input.setAttribute('aria-invalid', 'true')
            title.input.setAttribute('aria-describedby', 'edit-title-error')
            error.hidden = false
            title.input.focus()
            return
          }
          void save({ title: newTitle, author: author.input.value.trim().replace(/\s+/g, ' ') || undefined })
        },
      },
      title.row,
      author.row,
      h(
        'div',
        { class: 'dialog-actions' },
        book.original
          ? h('button', { type: 'button', class: 'button reset-details', onclick: () => void save('reset') }, 'Use the book’s details')
          : null,
        h('button', { type: 'button', class: 'button', onclick: () => dialog.close() }, 'Cancel'),
        h('button', { type: 'submit', class: 'button primary' }, 'Save'),
      ),
    )
    const error = h('p', { id: 'edit-title-error', class: 'field-error', hidden: true }, 'A book needs a title.')
    title.row.append(error)
    const original = book.original
    dialog.replaceChildren(
      h('h2', { id: 'remove-heading' }, 'Edit details'),
      h(
        'p',
        { id: 'remove-text' },
        original
          ? `Changed here from the book’s own details: “${original.title}”${original.author ? ` by ${original.author}` : ''}. The file itself is not changed.`
          : 'Changes are saved in this library only. The file itself is not changed.',
      ),
      form,
    )
    if (!dialog.open) dialog.showModal()
    title.input.focus()
    title.input.select()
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
          focusAfterRender(actionsButton(book))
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
    if (isEmptyExport(file)) {
      showMessage('Nothing to export yet', 'You haven’t started any of your books or added any to Up next, so there is nothing to save.')
      return
    }
    const url = URL.createObjectURL(progressBlob(file))
    const link = h('a', { href: url, download: progressFileName() })
    document.body.append(link)
    link.click()
    link.remove()
    setTimeout(() => URL.revokeObjectURL(url), 60_000)
    const n = file.books.length
    const queued = file.queue?.books.length ?? 0
    announce(
      `Exported your progress in ${n} ${n === 1 ? 'book' : 'books'}` +
        (queued ? ` and ${queued} ${queued === 1 ? 'book' : 'books'} in Up next.` : '.'),
    )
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
                ? 'Add this book, then import the file again to include it:'
                : 'Add these books, then import the file again to include them:',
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

  void (async () => {
    grouping = (await store.getSettings()).library.group
    groupSelect.value = grouping
    await render()
  })()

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
