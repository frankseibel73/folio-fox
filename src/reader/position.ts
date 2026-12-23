/**
 * Reading positions: where a reader is in a book, how far along that is, and
 * saving it without writing to storage on every scroll or page turn.
 */

/** PDF: a 1-based page plus how far down that page (0–1) the top of the view is. */
export interface PdfPosition {
  kind: 'pdf'
  page: number
  offset: number
  fraction: number
}

/** EPUB: an EPUB CFI, which points at a spot in the text regardless of font size. */
export interface EpubPosition {
  kind: 'epub'
  cfi: string
  fraction: number
}

export type ReadingPosition = PdfPosition | EpubPosition

export const clamp01 = (n: number) => (Number.isFinite(n) ? Math.min(1, Math.max(0, n)) : 0)

/** How far through a PDF a position is, from 0 at the top of page 1 to 1 at the end. */
export function pdfFraction(page: number, offset: number, pageCount: number): number {
  if (!(pageCount > 0)) return 0
  return clamp01((page - 1 + clamp01(offset)) / pageCount)
}

export function pdfPosition(page: number, offset: number, pageCount: number): PdfPosition {
  const safePage = Math.min(Math.max(1, Math.floor(page) || 1), Math.max(1, pageCount))
  const safeOffset = clamp01(offset)
  return { kind: 'pdf', page: safePage, offset: safeOffset, fraction: pdfFraction(safePage, safeOffset, pageCount) }
}

/** Fits a saved PDF position to the document as it is now (it may have fewer pages). */
export const fitPdfPosition = (position: PdfPosition, pageCount: number): PdfPosition =>
  pdfPosition(position.page, position.offset, pageCount)

/**
 * Checks data read back from storage. Anything malformed (an older format, a
 * hand-edited database) gives null, and the book then opens at the start.
 */
export function parsePosition(value: unknown): ReadingPosition | null {
  if (typeof value !== 'object' || value === null) return null
  const v = value as Record<string, unknown>
  const fraction = typeof v.fraction === 'number' && Number.isFinite(v.fraction) ? clamp01(v.fraction) : 0
  if (v.kind === 'pdf') {
    if (typeof v.page !== 'number' || !Number.isInteger(v.page) || v.page < 1) return null
    const offset = typeof v.offset === 'number' ? clamp01(v.offset) : 0
    return { kind: 'pdf', page: v.page, offset, fraction }
  }
  if (v.kind === 'epub') {
    if (typeof v.cfi !== 'string' || !/^epubcfi\(.+\)$/.test(v.cfi) || v.cfi.length > 4096) return null
    return { kind: 'epub', cfi: v.cfi, fraction }
  }
  return null
}

/** True when two positions are close enough that saving again would be pointless. */
export function samePosition(a: ReadingPosition | null, b: ReadingPosition | null): boolean {
  if (!a || !b || a.kind !== b.kind) return false
  if (a.kind === 'pdf' && b.kind === 'pdf') return a.page === b.page && Math.abs(a.offset - b.offset) < 0.02
  if (a.kind === 'epub' && b.kind === 'epub') return a.cfi === b.cfi
  return false
}

/** "0%" to "100%". Only a position at the very end shows 100%. */
export function progressLabel(fraction: number): string {
  const f = clamp01(fraction)
  const percent = f >= 1 ? 100 : Math.min(99, Math.floor(f * 100))
  return `${percent}%`
}

/**
 * Saves the latest position a short while after the reader stops moving, and
 * at once on flush() (when the reader is closed or the tab is hidden). At most
 * one save runs at a time; the newest position always wins.
 */
export class PositionSaver {
  #save: (position: ReadingPosition) => Promise<void>
  #delay: number
  #timer: ReturnType<typeof setTimeout> | undefined
  #pending: ReadingPosition | null = null
  #lastSaved: ReadingPosition | null
  #running: Promise<void> = Promise.resolve()

  constructor(save: (position: ReadingPosition) => Promise<void>, options: { delayMs?: number; initial?: ReadingPosition | null } = {}) {
    this.#save = save
    this.#delay = options.delayMs ?? 1000
    this.#lastSaved = options.initial ?? null
  }

  update(position: ReadingPosition): void {
    if (samePosition(position, this.#pending ?? this.#lastSaved)) return
    this.#pending = position
    clearTimeout(this.#timer)
    this.#timer = setTimeout(() => void this.flush(), this.#delay)
  }

  /** Saves any pending position now. Resolves once it is stored. */
  flush(): Promise<void> {
    clearTimeout(this.#timer)
    this.#timer = undefined
    const position = this.#pending
    this.#pending = null
    if (position) {
      this.#running = this.#running.then(async () => {
        try {
          await this.#save(position)
          this.#lastSaved = position
        } catch (error) {
          console.warn('Could not save the reading position', error)
        }
      })
    }
    return this.#running
  }

  get hasPending(): boolean {
    return this.#pending !== null
  }
}
