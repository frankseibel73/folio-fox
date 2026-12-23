// Trusted, hand-written SVG. Never put text from a book file in here.

/** The Folio Fox logo: a fox's head with tall ears and a pale muzzle. */
export const foxLogo = `
<svg viewBox="0 0 64 64" xmlns="http://www.w3.org/2000/svg">
  <path fill="#c4612a" d="M7 6 26 21h12L57 6l-4 27c-2 13-10 22-21 26C21 55 13 46 11 33Z"/>
  <path fill="#8f3f17" d="m12 13 10 9-7 6Zm40 0-10 9 7 6Z"/>
  <path fill="#fbf3e7" d="M12 34c7-1 14 2 20 11 6-9 13-12 20-11-3 12-10 20-20 25-10-5-17-13-20-25Z"/>
  <circle cx="23.5" cy="33" r="2.6" fill="#2b211b"/>
  <circle cx="40.5" cy="33" r="2.6" fill="#2b211b"/>
  <path fill="#2b211b" d="M28.5 49.5h7L32 54Z"/>
</svg>`

/** A bookmark ribbon with its top corner folded down. */
export const bookmark = `
<svg viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" stroke-linecap="round">
  <path d="M6 3h9l3 3v15l-6-4-6 4Z"/>
  <path d="M15 3v3h3"/>
</svg>`

const stroke = (paths: string) => `
<svg viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" stroke-linecap="round">${paths}</svg>`

export const plus = stroke('<path d="M12 5v14M5 12h14"/>')
export const trash = stroke('<path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3"/>')
export const back = stroke('<path d="M15 5l-7 7 7 7"/>')
export const next = stroke('<path d="M9 5l7 7-7 7"/>')
export const contents = stroke('<path d="M8 6h12M8 12h12M8 18h12M4 6h.01M4 12h.01M4 18h.01"/>')
export const close = stroke('<path d="M6 6l12 12M18 6 6 18"/>')
export const settings = stroke('<path d="M4 7h10M18 7h2M4 17h4M12 17h8"/><circle cx="16" cy="7" r="2"/><circle cx="10" cy="17" r="2"/>')
export const zoomIn = stroke('<circle cx="11" cy="11" r="6"/><path d="m20 20-4.5-4.5M11 8v6M8 11h6"/>')
export const zoomOut = stroke('<circle cx="11" cy="11" r="6"/><path d="m20 20-4.5-4.5M8 11h6"/>')
export const fitWidth = stroke('<path d="M3 5v14M21 5v14M7 12h10M10 9l-3 3 3 3M14 9l3 3-3 3"/>')
export const fitPage = stroke('<rect x="6" y="3" width="12" height="18" rx="1.5"/><path d="M9 9h6M9 13h6"/>')
export const upload = stroke('<path d="M12 16V4M7 9l5-5 5 5M5 20h14"/>')
export const textSmaller = stroke('<path d="M3 19 8 6l5 13M5 15h6M16 12h5"/>')
export const textLarger = stroke('<path d="M3 19 8 6l5 13M5 15h6M16 12h6M19 9v6"/>')
export const refresh = stroke('<path d="M19.5 12a7.5 7.5 0 1 1-2.2-5.3M19.5 4v4h-4"/>')
export const restart = stroke('<path d="M4.5 12a7.5 7.5 0 1 0 2.2-5.3M4.5 4v4h4"/>')
export const download = stroke('<path d="M12 4v12M7 11l5 5 5-5M5 20h14"/>')
export const more = stroke('<circle cx="5" cy="12" r="1.4"/><circle cx="12" cy="12" r="1.4"/><circle cx="19" cy="12" r="1.4"/>')
export const arrowUp = stroke('<path d="M12 19V5M6 11l6-6 6 6"/>')
export const arrowDown = stroke('<path d="M12 5v14M6 13l6 6 6-6"/>')
export const queueAdd = stroke('<path d="M4 6h11M4 12h11M4 18h7M18 15v6M15 18h6"/>')
export const queueRemove = stroke('<path d="M4 6h11M4 12h11M4 18h7M15 18h6"/>')
export const edit = stroke('<path d="M4 20h4L19 9l-4-4L4 16v4zM13.5 6.5l4 4"/>')
