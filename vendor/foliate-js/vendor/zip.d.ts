// Folio Fox: TypeScript declarations for the parts of zip.js the app uses.
export function configure(options: { useWebWorkers?: boolean; useCompressionStream?: boolean }): void
export interface Entry {
  filename: string
  directory: boolean
  uncompressedSize: number
  encrypted: boolean
  getData<T>(writer: Writer<T>, options?: object): Promise<T>
}
export interface Writer<T> {
  readonly __type?: T
}
export class BlobReader {
  constructor(blob: Blob)
}
export class TextWriter implements Writer<string> {
  constructor(encoding?: string)
}
export class BlobWriter implements Writer<Blob> {
  constructor(mimeType?: string)
}
export class ZipReader {
  constructor(reader: BlobReader)
  getEntries(): Promise<Entry[]>
  close(): Promise<void>
}
