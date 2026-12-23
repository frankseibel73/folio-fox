import { describe, expect, it } from 'vitest'
import { CSS_PER_PT, PADDING, PAGE_GAP, PageLayout, outputScale, pageScales, scaleFor, stepZoom } from '../src/pdf/layout.ts'
import { classifyGesture } from '../src/reader/swipe.ts'

const letter = { width: 612, height: 792 }

describe('scaleFor', () => {
  it('fits the page width inside the padding', () => {
    expect(scaleFor('fit-width', letter, { width: 612 + 2 * PADDING, height: 500 })).toBe(1)
  })

  it('fits the whole page when asked', () => {
    const scale = scaleFor('fit-page', letter, { width: 2000, height: 792 / 2 + 2 * PADDING })
    expect(scale).toBeCloseTo(0.5)
  })

  it('treats a number as a percentage of actual size', () => {
    expect(scaleFor(1, letter, { width: 10, height: 10 })).toBeCloseTo(CSS_PER_PT)
  })

  it('stays within the zoom limits', () => {
    expect(scaleFor('fit-width', letter, { width: 100000, height: 10 })).toBeCloseTo(5 * CSS_PER_PT)
    expect(scaleFor('fit-width', letter, { width: 1, height: 1 })).toBeCloseTo(0.25 * CSS_PER_PT)
  })
})

describe('pageScales', () => {
  const landscape = { width: 792, height: 612 }
  const phone = { width: 412, height: 700 }

  it('fits every page on its own in fit modes, so none is wider than the view', () => {
    const scales = pageScales('fit-width', [letter, landscape], phone)
    const layout = new PageLayout([letter, landscape], scales)
    expect(layout.widths).toEqual([412 - 2 * PADDING, 412 - 2 * PADDING])
  })

  it('uses one scale for a fixed zoom', () => {
    const scales = pageScales(1, [letter, landscape], phone)
    expect(new Set(scales).size).toBe(1)
    expect(new PageLayout([letter, landscape], scales).widths[1]).toBe(Math.floor(792 * CSS_PER_PT))
  })
})

describe('stepZoom', () => {
  it('moves to the next step up or down', () => {
    expect(stepZoom(1 * CSS_PER_PT, 1)).toBe(1.1)
    expect(stepZoom(1 * CSS_PER_PT, -1)).toBe(0.9)
    expect(stepZoom(1.2 * CSS_PER_PT, 1)).toBe(1.25)
    expect(stepZoom(5 * CSS_PER_PT, 1)).toBe(5)
    expect(stepZoom(0.25 * CSS_PER_PT, -1)).toBe(0.25)
  })
})

describe('PageLayout', () => {
  // Three pages 100 px tall at scale 1, the middle one twice as tall.
  const layout = new PageLayout([{ width: 80, height: 100 }, { width: 80, height: 200 }, { width: 80, height: 100 }], 1)

  it('stacks pages with a gap and padding', () => {
    expect(layout.tops).toEqual([PADDING, PADDING + 100 + PAGE_GAP, PADDING + 300 + 2 * PAGE_GAP, PADDING * 2 + 400 + 2 * PAGE_GAP])
    expect(layout.totalHeight).toBe(2 * PADDING + 400 + 2 * PAGE_GAP)
  })

  it('finds the page at a height', () => {
    expect(layout.pageAt(0)).toBe(0)
    expect(layout.pageAt(PADDING + 50)).toBe(0)
    expect(layout.pageAt(layout.tops[1] + 10)).toBe(1)
    expect(layout.pageAt(layout.tops[1] - 1)).toBe(1) // in the gap above page 2
    expect(layout.pageAt(99999)).toBe(2)
  })

  it('turns a scroll offset into a position and back', () => {
    const top = layout.tops[1] + 50 // a quarter of the way down page 2
    const position = layout.positionAt(top, 100)
    expect(position).toMatchObject({ page: 2, offset: 0.25 })
    expect(position.fraction).toBeCloseTo((1 + 0.25) / 3)
    expect(layout.scrollTopFor(position)).toBe(top)
  })

  it('reports 100% when scrolled to the very end', () => {
    const viewHeight = 150
    expect(layout.positionAt(layout.totalHeight - viewHeight, viewHeight)).toMatchObject({ page: 3, offset: 1, fraction: 1 })
  })

  it('shows the start of a page just below the gap above it', () => {
    expect(layout.scrollTopFor({ page: 2, offset: 0 })).toBe(layout.tops[1] - PADDING / 2)
    expect(layout.positionAt(layout.scrollTopFor({ page: 2, offset: 0 }), 100)).toMatchObject({ page: 2, offset: 0 })
  })

  it('calls the page in the middle of the view the current page', () => {
    expect(layout.currentPage(0, 100)).toBe(1)
    expect(layout.currentPage(layout.tops[1] - 40, 100)).toBe(2)
  })

  it('turns to the next page when the whole page is in view', () => {
    const target = layout.turnTarget(layout.scrollTopFor({ page: 1, offset: 0 }), 150, 1)
    expect(target).toBe(layout.tops[1] - PADDING / 2)
  })

  it('reads a tall page a screenful at a time', () => {
    const start = layout.scrollTopFor({ page: 2, offset: 0 })
    const down = layout.turnTarget(start, 120, 1)
    expect(down).toBeGreaterThan(start)
    expect(down).toBeLessThan(layout.tops[1] + 200) // still on page 2
    // Back up from there returns to the top of page 2.
    expect(layout.turnTarget(down, 120, -1)).toBe(start)
  })

  it('goes back to the last screenful of a tall previous page', () => {
    const atPage3 = layout.scrollTopFor({ page: 3, offset: 0 })
    const back = layout.turnTarget(atPage3, 120, -1)
    expect(back).toBeGreaterThan(layout.tops[1]) // inside page 2, not its top
    expect(back).toBeLessThan(atPage3)
  })

  it('never scrolls past either end', () => {
    expect(layout.turnTarget(0, 150, -1)).toBe(0)
    const end = layout.totalHeight - 150
    expect(layout.turnTarget(end, 150, 1)).toBe(end)
  })
})

describe('outputScale', () => {
  it('uses the screen density for normal pages', () => {
    expect(outputScale(800, 1000, 2)).toBe(2)
    expect(outputScale(800, 1000, 0)).toBe(1)
  })

  it('lowers the density for huge canvases to cap memory', () => {
    const scale = outputScale(4000, 5000, 3, 16_000_000)
    expect(4000 * 5000 * scale * scale).toBeCloseTo(16_000_000)
  })
})

describe('classifyGesture', () => {
  it('recognises swipes, taps and scrolls', () => {
    expect(classifyGesture(-120, 10, 200)).toBe('left')
    expect(classifyGesture(120, -15, 200)).toBe('right')
    expect(classifyGesture(2, 3, 100)).toBe('tap')
    expect(classifyGesture(30, 200, 300)).toBeNull() // vertical scroll
    expect(classifyGesture(-120, 10, 2000)).toBeNull() // too slow
    expect(classifyGesture(-40, 0, 200)).toBeNull() // too short
  })
})
