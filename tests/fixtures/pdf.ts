/** Builds small PDF files for tests: numbered pages, an outline, optional password protection. */

export interface PdfPage {
  width?: number
  height?: number
  text?: string
}

export interface PdfOptions {
  title?: string
  author?: string
  pages: PdfPage[]
  outline?: { title: string; page: number }[]
  /** Adds a standard security handler, so the file needs a password to open. */
  encrypted?: boolean
}

const escape = (text: string) => text.replace(/[\\()]/g, c => `\\${c}`)

export function makePdf(options: PdfOptions): Uint8Array {
  const objects: string[] = []
  const add = (body: string) => objects.push(body) // returns object number
  const ref = (n: number) => `${n} 0 R`

  const catalog = add('') // filled in below
  const pagesObj = add('')
  const font = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>')
  const pageRefs: number[] = []
  for (const [i, page] of options.pages.entries()) {
    const width = page.width ?? 612
    const height = page.height ?? 792
    const text = escape(page.text ?? `Page ${i + 1}`)
    const stream = `BT /F1 48 Tf 72 ${height - 120} Td (${text}) Tj ET\n0.8 0.4 0.15 RG 8 w 36 36 ${width - 72} ${height - 72} re S`
    const content = add(`<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`)
    pageRefs.push(
      add(`<< /Type /Page /Parent ${ref(pagesObj)} /MediaBox [0 0 ${width} ${height}] /Resources << /Font << /F1 ${ref(font)} >> >> /Contents ${ref(content)} >>`),
    )
  }
  objects[pagesObj - 1] = `<< /Type /Pages /Kids [${pageRefs.map(ref).join(' ')}] /Count ${pageRefs.length} >>`

  let outlines = ''
  if (options.outline?.length) {
    const root = add('')
    const first = objects.length + 1
    const items = options.outline.map((item, i) => {
      const n = first + i
      const prev = i > 0 ? ` /Prev ${ref(n - 1)}` : ''
      const next = i < options.outline!.length - 1 ? ` /Next ${ref(n + 1)}` : ''
      return `<< /Title (${escape(item.title)}) /Parent ${ref(root)}${prev}${next} /Dest [${ref(pageRefs[item.page - 1])} /XYZ 0 792 null] >>`
    })
    for (const item of items) add(item)
    objects[root - 1] = `<< /Type /Outlines /First ${ref(first)} /Last ${ref(first + items.length - 1)} /Count ${items.length} >>`
    outlines = ` /Outlines ${ref(root)} /PageMode /UseOutlines`
  }
  objects[catalog - 1] = `<< /Type /Catalog /Pages ${ref(pagesObj)}${outlines} >>`

  const infoParts = [options.title && `/Title (${escape(options.title)})`, options.author && `/Author (${escape(options.author)})`].filter(Boolean)
  const info = infoParts.length ? add(`<< ${infoParts.join(' ')} >>`) : 0
  // The password check fails without the right password, so pdf.js asks for one.
  const encrypt = options.encrypted
    ? add(`<< /Filter /Standard /V 1 /R 2 /Length 40 /P -44 /O <${'ab'.repeat(32)}> /U <${'cd'.repeat(32)}> >>`)
    : 0

  let out = '%PDF-1.7\n%\xe2\xe3\xcf\xd3\n'
  const offsets: number[] = []
  for (const [i, body] of objects.entries()) {
    offsets.push(out.length)
    out += `${i + 1} 0 obj\n${body}\nendobj\n`
  }
  const xref = out.length
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`
  for (const offset of offsets) out += `${String(offset).padStart(10, '0')} 00000 n \n`
  const id = '<0123456789abcdef0123456789abcdef>'
  out += `trailer\n<< /Size ${objects.length + 1} /Root ${ref(catalog)}${info ? ` /Info ${ref(info)}` : ''}${encrypt ? ` /Encrypt ${ref(encrypt)}` : ''} /ID [${id} ${id}] >>\nstartxref\n${xref}\n%%EOF\n`

  // Latin-1: one byte per character, so the offsets above are byte offsets.
  return Uint8Array.from(out, c => c.charCodeAt(0))
}
