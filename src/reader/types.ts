import type { ReadingPosition } from './position.ts'

export interface TocItem {
  id: string
  label: string
  children: TocItem[]
}

export interface Location {
  position: ReadingPosition
  /** Short text for the progress area, e.g. "Page 12 of 300". */
  label: string
  /** The table of contents entry the reader is in, if known. */
  tocId?: string
}

/** What the reader shell needs from the PDF and EPUB renderers. */
export interface BookRenderer {
  /** The reading area, placed in the shell. */
  readonly element: HTMLElement
  /** Called whenever the reading position changes. */
  onLocation?: (location: Location) => void
  open(initial: ReadingPosition | null): Promise<void>
  toc(): TocItem[]
  goToToc(id: string): Promise<void>
  /** Jumps to a point from 0 to 1 through the book (the progress slider). */
  goToFraction(fraction: number): Promise<void>
  next(): void
  prev(): void
  /** Controls for the settings panel. */
  settingsControls(): HTMLElement
  /** Extra controls for the contents panel (e.g. "Go to page"), above the list. */
  tocExtras?(close: () => void): HTMLElement | null
  /** Handles a key not used by the shell. True if it was used. */
  handleKey?(event: KeyboardEvent): boolean
  /** Moves keyboard focus into the reading area. */
  focus(): void
  destroy(): void | Promise<void>
}
