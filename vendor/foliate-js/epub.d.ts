// Folio Fox: TypeScript declarations for the parts of epub.js the app uses.
export interface EpubLoader {
  loadText(name: string): Promise<string | null> | string | null
  loadBlob(name: string, type?: string): Promise<Blob | null> | Blob | null
  getSize(name: string): number
}

export type LanguageMap = string | Record<string, string>

export interface Contributor {
  name?: LanguageMap | null
  /** The name for sorting (EPUB "file-as"), e.g. "Austen, Jane". */
  sortAs?: LanguageMap | null
}

export interface EpubMetadata {
  title?: LanguageMap | null
  author?: (string | Contributor)[] | string | Contributor | null
  language?: string[] | string | null
}

export interface TocEntry {
  id?: number
  label?: string
  href?: string
  subitems?: TocEntry[] | null
}

export interface Section {
  id: string
  load(): Promise<string | null>
  unload(): void
  createDocument(): Promise<Document>
  size: number
  linear?: string
  cfi?: string
}

export class EPUB {
  constructor(loader: EpubLoader)
  init(): Promise<this>
  metadata: EpubMetadata
  sections: Section[]
  toc?: TocEntry[]
  transformTarget: EventTarget
  rendition?: { layout?: string }
  dir?: string
  getCover(): Promise<Blob | null>
  resolveHref(href: string): { index: number } | null
  isExternal(uri: string): boolean
  destroy(): void
}
