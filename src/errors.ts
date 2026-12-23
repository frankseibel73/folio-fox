/** Problems with a book file or with storing it, worded for the reader. */
export type BookErrorKind = 'unsupported' | 'corrupt' | 'protected' | 'empty' | 'too-large' | 'insecure' | 'storage'

export class BookError extends Error {
  readonly kind: BookErrorKind
  constructor(kind: BookErrorKind, message: string, options?: { cause?: unknown }) {
    super(message, options)
    this.name = 'BookError'
    this.kind = kind
  }
}

export const unsupported = (detail = "It isn't an EPUB or PDF file.") =>
  new BookError('unsupported', `This file type isn't supported. ${detail}`)

export const corrupt = (cause?: unknown) =>
  new BookError('corrupt', 'The file seems to be damaged or incomplete, so it could not be opened.', { cause })

export const protectedBook = (detail = 'It is protected with DRM or a password.') =>
  new BookError('protected', `This book can't be opened. ${detail} Folio Fox only reads unprotected books.`)

export const emptyFile = () => new BookError('empty', 'The file is empty.')

/**
 * Browsers only offer the Web Crypto API (used to fingerprint books) on
 * HTTPS or localhost. Over plain HTTP to another address it is missing.
 */
export const INSECURE_MESSAGE =
  'Books can only be added when Folio Fox is opened over HTTPS (or on localhost). This page was opened over plain HTTP, so the browser turns off features Folio Fox needs.'

export const needsHttps = () => new BookError('insecure', INSECURE_MESSAGE)

/** The largest file Folio Fox adds: importing reads the whole file into memory once. */
export const MAX_FILE_SIZE = 500 * 1024 * 1024

export const formatSize = (bytes: number) =>
  bytes >= 1024 ** 3 ? `${(bytes / 1024 ** 3).toFixed(1)} GB` : `${Math.round(bytes / 1024 ** 2)} MB`

export const tooLarge = (size: number) =>
  new BookError('too-large', `The file is too large (${formatSize(size)}). Folio Fox can add books up to ${formatSize(MAX_FILE_SIZE)}.`)

/** Turns any error into a sentence that can be shown to the reader. */
export const describeError = (error: unknown): string => {
  if (error instanceof BookError) return error.message
  if (error instanceof DOMException && error.name === 'QuotaExceededError')
    return 'There is not enough storage space in this browser for the book. Remove some books and try again.'
  return 'Something went wrong while opening the file.'
}
