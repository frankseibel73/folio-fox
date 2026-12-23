import './ui/theme.css'
import './library/library.css'
import './reader/reader.css'
import { describeError } from './errors.ts'
import type { Store } from './storage/db.ts'
import { openStore, ServerError } from './storage/server-store.ts'
import { libraryView, type View } from './library/library-view.ts'
import type { MetadataReader } from './library/import.ts'
import { messageView, readerView } from './reader/reader-view.ts'

const main = document.getElementById('main') as HTMLElement
// The server's library folder if it has one, else this browser's storage.
// Asked again on the next navigation if the server was failing.
let store: Promise<Store> | undefined
const getStore = () =>
  (store ??= openStore().catch(error => {
    store = undefined
    throw error
  }))
let current: View | undefined
let navigation = 0

// Read title, author and cover when a book is added. pdf.js and foliate-js
// are loaded only then.
const readers: Record<'pdf' | 'epub', MetadataReader> = {
  pdf: async file => (await import('./pdf/pdf-metadata.ts')).readPdfMetadata(file),
  epub: async file => (await import('./epub/metadata.ts')).readEpubMetadata(file),
}

const show = (view: View) => {
  current = view
  main.replaceChildren(view.element)
  const title = view.element.dataset.title
  document.title = title ? `${title} · Folio Fox` : 'Folio Fox'
}

/** Hash routes: #/ is the library, #/read/<book id> opens a book. */
async function route() {
  const id = ++navigation
  const match = location.hash.match(/^#\/read\/([^/]+)$/)

  const previous = current
  current = undefined
  await previous?.dispose()

  let view: View
  try {
    const library = await getStore()
    view = match ? await readerView(library, decodeURIComponent(match[1])) : libraryView(library, readers)
  } catch (error) {
    console.error(error)
    view =
      error instanceof ServerError
        ? messageView('The library is not available', `Folio Fox could not reach its library on the server. ${error.message} Try again in a moment.`)
        : messageView('Something went wrong', 'Folio Fox could not open its storage. Private browsing can block it; try a normal window.')
  }
  // A newer navigation started while this one was loading.
  if (id !== navigation) return void view.dispose()

  show(view)
  try {
    await view.mount?.()
  } catch (error) {
    await view.dispose()
    // Leaving a book while it opens cancels its loading; that's not a failure.
    if (id !== navigation) return
    console.error(error)
    view = messageView('This book could not be opened', describeError(error))
    show(view)
  }
  if (id === navigation) view.focus?.()
}

window.addEventListener('hashchange', () => void route())
void route()
