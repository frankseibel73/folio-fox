// Folio Fox: TypeScript declarations for the parts of view.js the app uses.
import type { EPUB, TocEntry } from './epub.js'

export interface RelocateDetail {
  fraction: number
  section?: { current: number; total: number }
  location?: { current: number; next: number; total: number }
  tocItem?: TocEntry | null
  cfi: string
}

export interface Paginator extends HTMLElement {
  /** Not in the fixed-layout renderer. */
  setStyles?(styles: string | [string, string]): void
  focusView(): void
  getContents(): { doc: Document; index: number }[]
  readonly atStart: boolean
  readonly atEnd: boolean
}

export class View extends HTMLElement {
  book: EPUB
  renderer: Paginator
  isFixedLayout: boolean
  lastLocation: RelocateDetail | null
  open(book: EPUB): Promise<void>
  close(): void
  init(options: { lastLocation?: string | null; showTextStart?: boolean }): Promise<void>
  goTo(target: string | number): Promise<unknown>
  goToFraction(fraction: number): Promise<void>
  goToTextStart(): Promise<unknown>
  next(distance?: number): Promise<void>
  prev(distance?: number): Promise<void>
  goLeft(): Promise<void>
  goRight(): Promise<void>
  resolveNavigation(target: string | number): unknown
  /** Where each section starts, from 0 to 1 (and 1 at the end). */
  getSectionFractions(): number[]
}
