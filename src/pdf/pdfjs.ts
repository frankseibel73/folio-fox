import type { PDFDocumentLoadingTask, PDFDocumentProxy } from 'pdfjs-dist'
import { BookError, corrupt, protectedBook } from '../errors.ts'

type PdfJs = typeof import('pdfjs-dist')

let library: Promise<PdfJs> | undefined

/** Loads pdf.js (about 1 MB) the first time a PDF is needed. */
export function loadPdfjs(): Promise<PdfJs> {
  return (library ??= (async () => {
    const [pdfjs, worker] = await Promise.all([import('pdfjs-dist'), import('pdfjs-dist/build/pdf.worker.min.mjs?url')])
    pdfjs.GlobalWorkerOptions.workerSrc = worker.default
    return pdfjs
  })().catch(error => {
    library = undefined
    throw error
  }))
}

/** Turns pdf.js errors into messages for the reader. */
export function pdfError(error: unknown): Error {
  if (error instanceof BookError) return error
  const name = (error as { name?: string } | null)?.name
  if (name === 'PasswordException') return protectedBook('It needs a password.')
  // InvalidPDFException, FormatError, UnknownErrorException, …
  return corrupt(error)
}

export interface OpenPdf {
  doc: PDFDocumentProxy
  task: PDFDocumentLoadingTask
}

export async function openPdf(file: Blob): Promise<OpenPdf> {
  const pdfjs = await loadPdfjs()
  // Absolute, because pdf.js may fetch these from its worker, where a relative
  // URL would resolve against the worker script instead of the page.
  const base = new URL(`${import.meta.env.BASE_URL}pdfjs/`, document.baseURI).href
  const task = pdfjs.getDocument({
    // The array is transferred to the pdf.js worker, so the page doesn't keep a second copy.
    data: new Uint8Array(await file.arrayBuffer()),
    cMapUrl: `${base}cmaps/`,
    cMapPacked: true,
    standardFontDataUrl: `${base}standard_fonts/`,
    iccUrl: `${base}iccs/`,
    // WebAssembly would need 'wasm-unsafe-eval' in the CSP. The JavaScript decoders are used instead.
    useWasm: false,
    // XFA forms are rendered as HTML from the file: leave them off.
    enableXfa: false,
    disableWorkerRendering: true,
  })
  try {
    return { doc: await task.promise, task }
  } catch (error) {
    void task.destroy()
    throw pdfError(error)
  }
}
