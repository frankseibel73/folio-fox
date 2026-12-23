import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  PositionSaver,
  fitPdfPosition,
  parsePosition,
  pdfFraction,
  pdfPosition,
  progressLabel,
  samePosition,
  type ReadingPosition,
} from '../src/reader/position.ts'

describe('PDF positions', () => {
  it('measures progress from the top of page 1 to the end of the last page', () => {
    expect(pdfFraction(1, 0, 10)).toBe(0)
    expect(pdfFraction(6, 0, 10)).toBe(0.5)
    expect(pdfFraction(6, 0.5, 10)).toBeCloseTo(0.55)
    expect(pdfFraction(10, 1, 10)).toBe(1)
  })

  it('handles empty or odd input without NaN', () => {
    expect(pdfFraction(1, 0, 0)).toBe(0)
    expect(pdfFraction(3, Number.NaN, 10)).toBeCloseTo(0.2)
    expect(pdfFraction(50, 0, 10)).toBe(1)
  })

  it('keeps the page within the document', () => {
    expect(pdfPosition(0, 0, 5).page).toBe(1)
    expect(pdfPosition(-3, 2, 5)).toEqual({ kind: 'pdf', page: 1, offset: 1, fraction: 0.2 })
    expect(pdfPosition(2.7, 0, 5).page).toBe(2)
    expect(pdfPosition(99, 0.5, 5).page).toBe(5)
  })

  it('fits a saved position to a document with fewer pages', () => {
    const saved = pdfPosition(40, 0.3, 50)
    expect(fitPdfPosition(saved, 12)).toEqual({ kind: 'pdf', page: 12, offset: 0.3, fraction: (11 + 0.3) / 12 })
  })
})

describe('parsePosition', () => {
  it('accepts valid positions', () => {
    expect(parsePosition({ kind: 'pdf', page: 4, offset: 0.25, fraction: 0.3 })).toEqual({ kind: 'pdf', page: 4, offset: 0.25, fraction: 0.3 })
    expect(parsePosition({ kind: 'epub', cfi: 'epubcfi(/6/4!/4/2/1:10)', fraction: 0.1 })).toEqual({
      kind: 'epub',
      cfi: 'epubcfi(/6/4!/4/2/1:10)',
      fraction: 0.1,
    })
  })

  it('clamps out-of-range numbers', () => {
    expect(parsePosition({ kind: 'pdf', page: 2, offset: 7, fraction: -1 })).toEqual({ kind: 'pdf', page: 2, offset: 1, fraction: 0 })
    expect(parsePosition({ kind: 'epub', cfi: 'epubcfi(/6/2)', fraction: Infinity })?.fraction).toBe(0)
  })

  it('rejects anything malformed', () => {
    for (const bad of [
      null,
      undefined,
      'epubcfi(/6/4)',
      42,
      {},
      { kind: 'mobi' },
      { kind: 'pdf' },
      { kind: 'pdf', page: 0 },
      { kind: 'pdf', page: 1.5 },
      { kind: 'pdf', page: '3' },
      { kind: 'epub' },
      { kind: 'epub', cfi: '' },
      { kind: 'epub', cfi: 'javascript:alert(1)' },
      { kind: 'epub', cfi: `epubcfi(${'x'.repeat(5000)})` },
    ])
      expect(parsePosition(bad), JSON.stringify(bad)).toBeNull()
  })
})

describe('samePosition', () => {
  const pdf = (page: number, offset: number): ReadingPosition => ({ kind: 'pdf', page, offset, fraction: 0 })
  const epub = (cfi: string): ReadingPosition => ({ kind: 'epub', cfi, fraction: 0 })

  it('treats tiny scrolls within a page as the same place', () => {
    expect(samePosition(pdf(3, 0.5), pdf(3, 0.51))).toBe(true)
    expect(samePosition(pdf(3, 0.5), pdf(3, 0.6))).toBe(false)
    expect(samePosition(pdf(3, 0.5), pdf(4, 0.5))).toBe(false)
  })

  it('compares EPUB positions by CFI', () => {
    expect(samePosition(epub('epubcfi(/6/4)'), epub('epubcfi(/6/4)'))).toBe(true)
    expect(samePosition(epub('epubcfi(/6/4)'), epub('epubcfi(/6/6)'))).toBe(false)
  })

  it('is false for nulls and mixed kinds', () => {
    expect(samePosition(null, pdf(1, 0))).toBe(false)
    expect(samePosition(pdf(1, 0), epub('epubcfi(/6/4)'))).toBe(false)
  })
})

describe('progressLabel', () => {
  it('rounds down, so 100% means finished', () => {
    expect(progressLabel(0)).toBe('0%')
    expect(progressLabel(0.426)).toBe('42%')
    expect(progressLabel(0.999)).toBe('99%')
    expect(progressLabel(1)).toBe('100%')
    expect(progressLabel(Number.NaN)).toBe('0%')
    expect(progressLabel(3)).toBe('100%')
  })
})

describe('PositionSaver', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  const at = (page: number): ReadingPosition => ({ kind: 'pdf', page, offset: 0, fraction: page / 10 })

  it('saves once, after the reader stops moving', async () => {
    const save = vi.fn(async () => {})
    const saver = new PositionSaver(save, { delayMs: 500 })
    saver.update(at(1))
    await vi.advanceTimersByTimeAsync(300)
    saver.update(at(2))
    await vi.advanceTimersByTimeAsync(300)
    saver.update(at(3))
    expect(save).not.toHaveBeenCalled()

    await vi.advanceTimersByTimeAsync(500)
    expect(save).toHaveBeenCalledTimes(1)
    expect(save).toHaveBeenCalledWith(at(3))
  })

  it('saves at once on flush, and not again when the timer would have fired', async () => {
    const save = vi.fn(async () => {})
    const saver = new PositionSaver(save, { delayMs: 500 })
    saver.update(at(4))
    await saver.flush()
    expect(save).toHaveBeenCalledWith(at(4))
    await vi.advanceTimersByTimeAsync(1000)
    expect(save).toHaveBeenCalledTimes(1)
    expect(saver.hasPending).toBe(false)
  })

  it('skips positions that match the one already saved', async () => {
    const save = vi.fn(async () => {})
    const saver = new PositionSaver(save, { delayMs: 100, initial: at(5) })
    saver.update(at(5))
    await vi.advanceTimersByTimeAsync(200)
    expect(save).not.toHaveBeenCalled()

    saver.update(at(6))
    await vi.advanceTimersByTimeAsync(200)
    saver.update(at(6))
    await vi.advanceTimersByTimeAsync(200)
    expect(save).toHaveBeenCalledTimes(1)
  })

  it('keeps the newest position when saves overlap', async () => {
    const saved: number[] = []
    let release: (() => void) | undefined
    const save = vi.fn((p: ReadingPosition) => {
      if (p.kind !== 'pdf') return Promise.resolve()
      if (p.page === 1)
        return new Promise<void>(resolve => (release = () => (saved.push(1), resolve())))
      saved.push(p.page)
      return Promise.resolve()
    })
    const saver = new PositionSaver(save, { delayMs: 100 })
    saver.update(at(1))
    const first = saver.flush()
    saver.update(at(2))
    const second = saver.flush()
    // The first save starts on a microtask; wait until it is in flight, then let it finish.
    while (!release) await Promise.resolve()
    expect(saved).toEqual([])
    release()
    await Promise.all([first, second])
    expect(saved).toEqual([1, 2])
  })

  it('keeps working after a failed save', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const save = vi.fn().mockRejectedValueOnce(new Error('disk full')).mockResolvedValue(undefined)
    const saver = new PositionSaver(save, { delayMs: 100 })
    saver.update(at(1))
    await saver.flush()
    saver.update(at(2))
    await saver.flush()
    expect(save).toHaveBeenCalledTimes(2)
    expect(warn).toHaveBeenCalledOnce()
    warn.mockRestore()
  })
})
