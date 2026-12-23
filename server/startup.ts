/** Checks at startup, so a misconfigured container says so in its log. */

/** A variable name with invisible or unusual characters shown as \u{…}, so they can be seen in a log. */
export const showName = (name: string) => name.replace(/[^\x21-\x7e]/gu, c => `\\u{${c.codePointAt(0)!.toString(16)}}`)

/**
 * A warning for the log when there is no library folder, or undefined when
 * there is one (or LIBRARY_DIR was set empty on purpose, for browser mode).
 * Names that are LIBRARY_DIR apart from hidden or odd characters, such as a
 * zero-width space pasted along with it, are pointed out.
 */
export function libraryWarning(env: Record<string, string | undefined>): string | undefined {
  if (env.LIBRARY_DIR !== undefined) return undefined
  const lookalikes = Object.keys(env).filter(name => name.replace(/[^A-Za-z0-9_]/g, '').toUpperCase() === 'LIBRARY_DIR')
  const start = 'Folio Fox: WARNING: no library folder, so books are kept in each reader’s browser.'
  if (lookalikes.length) {
    const names = lookalikes.map(name => `"${showName(name)}"`).join(', ')
    return (
      `${start} LIBRARY_DIR is not set, but ${names} is: its name has hidden or odd characters. ` +
      'Type the name again by hand, as LIBRARY_DIR.'
    )
  }
  return `${start} Set LIBRARY_DIR=/library and map a folder there to keep the library on the server.`
}
