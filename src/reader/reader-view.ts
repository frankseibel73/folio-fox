import type { Store } from '../storage/db.ts'
import { h, icon } from '../ui/dom.ts'
import * as icons from '../ui/icons.ts'
import type { View } from '../library/library-view.ts'
import { readerShell } from './reader-shell.ts'

/** Shown when the reader can't open a book: a message and a way back. */
export function messageView(title: string, message: string): View {
  const backLink = h('a', { class: 'button primary', href: '#/' }, icon(icons.back), 'Back to library')
  return {
    element: h(
      'div',
      { class: 'message-view', 'data-title': title },
      icon(icons.foxLogo, 'logo message-logo'),
      h('h1', {}, title),
      h('p', {}, message),
      backLink,
    ),
    focus: () => backLink.focus(),
    dispose() {},
  }
}

export async function readerView(store: Store, bookId: string): Promise<View> {
  const book = await store.getBook(bookId)
  const file = book && (await store.getFile(book.id))
  if (!book || !file) return messageView('Book not found', 'This book is not in your library. It may have been removed.')

  const [settings, initial] = await Promise.all([store.getSettings(), store.getPosition(book.id)])
  await store.markOpened(book.id)

  if (book.format === 'pdf') {
    const { createPdfRenderer } = await import('../pdf/pdf-reader.ts')
    return readerShell({ store, book, settings, initial, createRenderer: host => createPdfRenderer(file, host) })
  }
  const { createEpubRenderer } = await import('../epub/epub-reader.ts')
  return readerShell({ store, book, settings, initial, createRenderer: host => createEpubRenderer(file, host) })
}
