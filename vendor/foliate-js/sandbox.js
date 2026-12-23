// Folio Fox patch: the sandbox flags for the iframes that show book content.
// Upstream foliate-js always uses 'allow-same-origin allow-scripts', because
// WebKit doesn't deliver events to listeners in a sandboxed iframe without
// `allow-scripts` (https://bugs.webkit.org/show_bug.cgi?id=218086).
// The default here never lets scripts run; the app adds `allow-scripts` only
// after a check shows that this browser needs it.
let flags = 'allow-same-origin'
export const getIframeSandbox = () => flags
export const setIframeSandbox = value => { flags = value }
