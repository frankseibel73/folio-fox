import type { BookMetadata } from '../library/import.ts'
import { openPdf, pdfError } from './pdfjs.ts'

const COVER_WIDTH = 360

/** Title, author and a cover (page 1, small) for the library. */
export async function readPdfMetadata(file: Blob): Promise<BookMetadata> {
  const { doc, task } = await openPdf(file)
  try {
    const { info, metadata } = (await doc.getMetadata().catch(() => ({ info: {}, metadata: null }))) as {
      info: Record<string, unknown>
      metadata: { get(name: string): unknown } | null
    }
    const text = (value: unknown) => (typeof value === 'string' && value.trim() ? value : undefined)
    const title = text(metadata?.get('dc:title')) ?? text(info.Title)
    const author = text(metadata?.get('dc:creator')) ?? text(info.Author)

    let cover: Blob | undefined
    try {
      const page = await doc.getPage(1)
      const base = page.getViewport({ scale: 1 })
      const viewport = page.getViewport({ scale: COVER_WIDTH / base.width })
      const canvas = document.createElement('canvas')
      canvas.width = Math.round(viewport.width)
      canvas.height = Math.round(viewport.height)
      await page.render({ canvas, viewport }).promise
      cover = (await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/jpeg', 0.85))) ?? undefined
      canvas.width = canvas.height = 0
    } catch (error) {
      console.warn('Could not render a cover for the PDF', error)
    }
    return { title, author, cover }
  } catch (error) {
    throw pdfError(error)
  } finally {
    await task.destroy()
  }
}
