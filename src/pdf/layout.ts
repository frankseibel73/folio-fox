/**
 * Geometry of the PDF reader: pages stacked top to bottom with a gap. Pure
 * functions, so the scrolling and position logic can be tested without a browser.
 */
import { PDF_ZOOM, type PdfZoom } from '../storage/db.ts'
import { pdfPosition, type PdfPosition } from '../reader/position.ts'

/** CSS pixels per PDF point at 100% (96 dpi / 72 dpi). */
export const CSS_PER_PT = 96 / 72
export const PAGE_GAP = 12
export const PADDING = 16

export interface PageSize {
  width: number
  height: number
}

/** The CSS-pixels-per-point scale for a zoom setting and page in a view of the given size. */
export function scaleFor(zoom: PdfZoom, page: PageSize, view: PageSize): number {
  const fitWidth = Math.max(1, view.width - 2 * PADDING) / page.width
  let scale: number
  if (zoom === 'fit-width') scale = fitWidth
  else if (zoom === 'fit-page') scale = Math.min(fitWidth, Math.max(1, view.height - 2 * PADDING) / page.height)
  else scale = zoom * CSS_PER_PT
  return Math.min(PDF_ZOOM.max * CSS_PER_PT, Math.max(PDF_ZOOM.min * CSS_PER_PT, scale))
}

/** The scale of every page: fitted one by one for fit modes, the same for a fixed zoom. */
export const pageScales = (zoom: PdfZoom, sizes: readonly PageSize[], view: PageSize): number[] =>
  sizes.map(size => scaleFor(zoom, size, view))

const ZOOM_STEPS = [0.25, 0.33, 0.5, 0.67, 0.75, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3, 4, 5]

/** The next zoom step (as a fraction of 100%) above or below the current scale. */
export function stepZoom(scale: number, direction: 1 | -1): number {
  const current = scale / CSS_PER_PT
  if (direction > 0) return ZOOM_STEPS.find(z => z > current + 0.001) ?? ZOOM_STEPS.at(-1)!
  return [...ZOOM_STEPS].reverse().find(z => z < current - 0.001) ?? ZOOM_STEPS[0]
}

export class PageLayout {
  /** Top of each page in CSS pixels, plus the total height as the last entry. */
  readonly tops: number[]
  readonly heights: number[]
  readonly widths: number[]

  /**
   * @param scale CSS pixels per PDF point: one number for every page, or one per
   *   page (fit modes scale each page to fit, so a landscape page among portrait
   *   ones doesn't spill off a phone screen).
   */
  constructor(sizes: readonly PageSize[], scale: number | readonly number[]) {
    const scaleOf = (i: number) => (typeof scale === 'number' ? scale : scale[i])
    this.widths = sizes.map((s, i) => Math.floor(s.width * scaleOf(i)))
    this.heights = sizes.map((s, i) => Math.floor(s.height * scaleOf(i)))
    this.tops = []
    let y = PADDING
    for (const height of this.heights) {
      this.tops.push(y)
      y += height + PAGE_GAP
    }
    this.tops.push(y - PAGE_GAP + PADDING)
  }

  get count(): number {
    return this.heights.length
  }

  get totalHeight(): number {
    return this.tops[this.count]
  }

  /** The 0-based index of the page at a vertical position (a gap counts as the page below it). */
  pageAt(y: number): number {
    let lo = 0
    let hi = this.count - 1
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1
      if (this.tops[mid] - PAGE_GAP <= y) lo = mid
      else hi = mid - 1
    }
    return lo
  }

  /** The reading position for a scroll offset: the page at the top of the view. */
  positionAt(scrollTop: number, viewHeight: number): PdfPosition {
    if (this.count === 0) return pdfPosition(1, 0, 1)
    // Scrolled to the very end: report the end of the last page, so progress reaches 100%.
    if (scrollTop + viewHeight >= this.totalHeight - 2 && scrollTop > 0) return pdfPosition(this.count, 1, this.count)
    const index = this.pageAt(scrollTop)
    const offset = (scrollTop - this.tops[index]) / Math.max(1, this.heights[index])
    return pdfPosition(index + 1, offset, this.count)
  }

  /** The scroll offset that shows a position at the top of the view. */
  scrollTopFor(position: Pick<PdfPosition, 'page' | 'offset'>): number {
    const index = Math.min(Math.max(0, position.page - 1), this.count - 1)
    if (index < 0) return 0
    const top = position.offset > 0 ? this.tops[index] + position.offset * this.heights[index] : this.tops[index] - PADDING / 2
    return Math.max(0, Math.round(top))
  }

  /** The page a reader would call "the current page": the one in the middle of the view. */
  currentPage(scrollTop: number, viewHeight: number): number {
    if (scrollTop + viewHeight >= this.totalHeight - 2 && scrollTop > 0) return this.count
    return this.pageAt(scrollTop + viewHeight / 2) + 1
  }

  /**
   * Where "next page" or "previous page" scrolls to. A page taller than the view
   * (common on phones) is read a screenful at a time before moving on.
   */
  turnTarget(scrollTop: number, viewHeight: number, direction: 1 | -1): number {
    const overlap = Math.min(48, viewHeight * 0.1)
    const maxTop = Math.max(0, this.totalHeight - viewHeight)
    const index = this.pageAt(scrollTop + 1)
    const pageTop = this.tops[index]
    const pageBottom = pageTop + this.heights[index]
    if (direction > 0) {
      const viewBottom = scrollTop + viewHeight
      const target = pageBottom > viewBottom + 1 ? viewBottom - overlap : this.tops[Math.min(index + 1, this.count - 1)] - PADDING / 2
      return Math.min(maxTop, Math.max(scrollTop + 1, Math.round(target)))
    }
    if (scrollTop > pageTop - PADDING / 2 + 1) {
      // Part of this page is above the view: go up a screenful, or to the top of this page.
      return Math.max(0, Math.round(Math.max(pageTop - PADDING / 2, scrollTop - viewHeight + overlap)))
    }
    const previous = Math.max(0, index - 1)
    const previousTop = this.tops[previous] - PADDING / 2
    const previousBottom = this.tops[previous] + this.heights[previous]
    // A tall previous page: land on its last screenful rather than its top.
    const target = this.heights[previous] > viewHeight ? previousBottom - viewHeight + PAGE_GAP : previousTop
    return Math.max(0, Math.round(Math.min(target, scrollTop - 1)))
  }
}

/** Canvas pixels per CSS pixel: the screen's density, lowered for very large pages to bound memory. */
export function outputScale(cssWidth: number, cssHeight: number, devicePixelRatio: number, maxPixels = 16_777_216): number {
  const dpr = Math.max(1, devicePixelRatio || 1)
  const pixels = cssWidth * cssHeight * dpr * dpr
  return pixels > maxPixels ? Math.sqrt(maxPixels / (cssWidth * cssHeight)) : dpr
}
