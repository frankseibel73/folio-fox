// Detects DRM in an EPUB. Font obfuscation (IDPF and Adobe) uses
// META-INF/encryption.xml too, but it isn't DRM and foliate-js undoes it.

const OBFUSCATION = new Set(['http://www.idpf.org/2008/embedding', 'http://ns.adobe.com/pdf/enc#RC'])

const MARKERS: [file: string, name: string][] = [
  ['META-INF/rights.xml', 'Adobe'],
  ['META-INF/license.lcpl', 'Readium LCP'],
  ['META-INF/sinf.xml', 'Apple FairPlay'],
]

/**
 * Returns a short description of the DRM (or other encryption) the book
 * uses, or null if it has none.
 */
export function findProtection(names: ReadonlySet<string>, encryptionXml: string | null): string | null {
  for (const [file, name] of MARKERS) if (names.has(file)) return name
  if (!encryptionXml) return null
  const algorithms = [...encryptionXml.matchAll(/<(?:[\w.-]+:)?EncryptionMethod\b[^>]*?\bAlgorithm\s*=\s*(["'])(.*?)\1/g)].map(m => m[2]!.trim())
  return algorithms.some(a => !OBFUSCATION.has(a)) ? 'encryption' : null
}
