# Folio Fox

A calm reader for EPUB and PDF books that runs entirely in your browser. There is no
backend, no account and no analytics: books are stored in the browser's own storage
(IndexedDB) and never leave your device. It works with a mouse, a keyboard or a touch
screen, on desktop and phone screens.

- **Library:** add books with the file picker or by dropping them on the page. Covers,
  titles and authors come from the books. Group the shelf by author, or keep it in
  the order you last read. Grouping treats spellings of the same name as one author
  ("J.R.R. Tolkien", "J. R. R. Tolkien", "Tolkien, J. R. R."), and sorts authors by
  last name, using the EPUB's own sort name where it has one. Each book's "⋯" button
  adds it to Up next, edits its title and author, clears your progress, or removes it
  (both after a confirmation).
- **Edit details:** correct a book's title or author, for example a misspelt author
  that grouping can't match. The change is stored in the library only; the file is
  untouched, and "Use the book's details" brings the file's details back.
- **Up next:** a reading queue at the top of the library. Reorder it with the arrow
  buttons, which also work from the keyboard. Removing a book takes it off the queue.
- **Reading:** turn pages with buttons, the keyboard or a swipe. There's a table of
  contents, a progress bar you can drag, and Folio Fox reopens each book where you left
  off.
- **Progress file:** export your reading progress and your Up next list to a small
  JSON file, and import it to restore them, in this browser or another one. Books are
  matched by their file's SHA-256, so the import finds the same files wherever they
  were added. For each book the newer position wins, so importing an old file never
  undoes newer reading, and a cleared book stays cleared. The Up next list is taken as
  a whole if the file's is newer; books queued here that the exporting library didn't
  have stay queued. Settings, edited details and the books themselves aren't in the
  file.
- **EPUB:** text size from 70% to 200%, and light, sepia and dark themes.
- **PDF:** zoom, fit to width and fit to page. Only the pages near the screen are drawn,
  so large PDFs stay light on memory.

## Running it

Folio Fox is a static site served by a small Node server (`serve.mjs`) that adds the
security headers. Node doesn't need to be installed: everything runs in Docker.

```sh
sh docker-run.sh --local     # build from this folder and start on http://localhost:8082
```

Without `--local`, the image clones the repository from GitHub
(`https://github.com/frankseibel73/folio-fox`) at build time. That repository has to
exist and be pushed first. A container built that way fetches the latest commit on
every restart (`docker restart folio-fox`) and rebuilds the site only if it changed.
`docker compose up -d --build` works too; set `REPO_URL=` to build from this folder.
`PORT` changes the port (default 8082).

**Use HTTPS.** Browsers only allow some features Folio Fox needs (Web Crypto, used
to fingerprint books) on HTTPS or `localhost`. Over plain `http://` to a server
address, the library opens but books can't be added, and Folio Fox says so. Put the
container behind an HTTPS reverse proxy (Caddy, Traefik, nginx and so on), or reach it
through an SSH tunnel to `localhost`.

Folio Fox can also live under a sub-path. With nginx, the trailing slashes make nginx
strip the prefix:

```nginx
location = /folio-fox { return 301 /folio-fox/; }
location /folio-fox/ { proxy_pass http://folio-fox:8000/; }
```

The build in the image runs the unit tests first, so a broken commit never replaces a
working site.

### Development

`dev.sh` runs any command in a `node:lts-slim` container with this folder mounted.
On Windows, `node_modules` lives in a Docker volume because a mounted one is slow.

```sh
sh dev.sh npm install        # install dependencies
sh dev.sh npm run dev        # dev server on http://localhost:5173
sh dev.sh npm test           # unit tests (Vitest)
sh dev.sh npm run build      # type-check everything and build into dist/
sh e2e/run.sh                # browser tests (Playwright), see below
```

With a current Node (22 or newer) installed, the same `npm` commands work directly.

### Tests

- **Unit tests** (`tests/`) cover storage, reading positions, import, file
  detection, PDF layout, the EPUB sanitiser, DRM detection, the Content Security Policy
  and colour contrast. The test books are generated in code (`tests/fixtures/`),
  including `hostile-epub.ts`: an EPUB that tries to run scripts in about 20 ways.
- **Browser tests** (`e2e/`) build the app and run it through `serve.mjs` with its real
  headers in Chromium (desktop and phone sizes) and WebKit. A test fails on any console
  error, failed request or CSP violation it doesn't expect. They also run axe-core
  accessibility checks on every screen and panel. `sh e2e/run.sh` builds the browser
  image (`e2e/Dockerfile`) on first use. Arguments are passed on to Playwright, for
  example `sh e2e/run.sh --project=phone` or `sh e2e/run.sh -g contents`.

## Keyboard

| Keys | In the reader |
| --- | --- |
| → ←, Space, Page Down, Page Up | Next or previous page |
| Home, End | Start or end of the book |
| + − | Larger or smaller text (EPUB), zoom (PDF) |
| C | Contents |
| F | Hide or show the toolbars |
| Esc | Close a panel, or show the toolbars |

The list is also in the reader under Display settings → Keyboard shortcuts.

## Security

Book files are treated as untrusted. For EPUBs, three independent layers keep the
scripts inside a book from running:

1. **Sanitising.** Before foliate-js turns a chapter into a `blob:` URL, Folio Fox
   removes the following: `<script>`, event handler attributes, `javascript:` URLs,
   `data:` links, iframes, objects, embeds, forms, `<base>`, meta refresh and SVG
   animations of links. Script files in the book are never loaded. Resources with unknown
   or odd media types are sanitised as HTML, because a browser might sniff them as HTML
   (`src/epub/sanitize.ts`).
2. **Sandbox.** Chapters are shown in `<iframe sandbox="allow-same-origin">`, without
   `allow-scripts`. Upstream foliate-js always adds `allow-scripts`, because of
   [WebKit bug 218086](https://bugs.webkit.org/show_bug.cgi?id=218086): events didn't
   reach a sandboxed page without it. Folio Fox checks this at startup
   (`src/epub/sandbox.ts`) and adds `allow-scripts` only in a browser that needs it.
   Chromium and current WebKit don't.
3. **Content Security Policy.** `script-src 'self'`, with no inline scripts, no `eval`
   and no WebAssembly. `blob:` documents inherit the policy, so even in a frame that
   allows scripts, a book's scripts are blocked.

The browser tests check each layer on its own. They read every displayed chapter of the
hostile EPUB, add a script to a live chapter page, and run a script in a frame that
allows scripts.

Other measures:
- `serve.mjs` sends the CSP as a header and adds `frame-ancestors 'self'`,
  `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, cross-origin opener
  and resource policies and a Permissions-Policy.
- The app makes no requests to other hosts. `connect-src` is `'self' blob:`.
- pdf.js runs without its WebAssembly decoders and without XFA, so it needs neither
  `'wasm-unsafe-eval'` nor scripting. PDF JavaScript never runs.
- Metadata from books (titles, authors, contents labels) is only ever inserted as text.
  Covers are decoded and re-encoded as small JPEGs.
- Links in books open in a new tab with `noopener,noreferrer`, and only for `http(s)`.

## Why foliate-js and not epub.js

I compared both in December 2026:

- **epub.js:** the last release was v0.3.88, in 2020. Snyk rates the package inactive,
  and the maintained work happens in forks.
- **foliate-js:** in active development (latest commit May 2026), used by the Foliate
  and Readest apps, written as modern ES modules without dependencies, and MIT licensed.
  It handles EPUB CFI positions, pagination, fixed-layout books and font deobfuscation.

foliate-js has no releases and its API can change, so it is vendored at a pinned commit
in `vendor/foliate-js`. Its README recommends this. Unused modules were removed, which
took it from 13 MB to under 300 KB. The few changes are listed in
`vendor/foliate-js/PATCHES.md`, with notes on updating.

## Project layout

```
src/
  main.ts              routes between the library and the reader
  errors.ts            the messages for bad files
  storage/db.ts        IndexedDB: books, files, positions, settings
  library/             library view, grouping and Up next, import, file type detection,
                       progress file
  reader/              reader shell (toolbars, contents, keys, progress), positions, swipes
  pdf/                 pdf.js loading, metadata, lazy page layout and rendering
  epub/                foliate-js setup, sanitiser, sandbox check, DRM check, themes
  ui/                  theme, icons (fox logo, folded-corner bookmark), DOM helpers
vendor/foliate-js/     the EPUB engine (pinned, trimmed, patched)
tests/  e2e/           unit tests and browser tests
serve.mjs              static server with the security headers
Dockerfile  docker-run.sh  docker-compose.yml  dev.sh
```

## Known limitations

**Not in this version:** highlights, notes, search, sync between devices, and books
with DRM. DRM-protected EPUBs (Adobe, Readium LCP, Apple FairPlay) and
password-protected PDFs are refused with a message.

**Storage**
- Books live only in this browser's storage. Clearing the site's data, or uninstalling
  the browser, deletes them and your reading positions. Export your progress to keep
  it; the books themselves have to be added again from your own copies.
- Edited titles and authors are lost if you remove a book and add it again, and aren't
  in the progress file. Books by several authors form a group of their own.
- Exporting and importing progress is manual: the file is only as current as your
  last export. Positions match only the identical file: another edition, or the same
  book from another source, counts as a different book.
- Folio Fox asks the browser to keep its storage persistent. A browser that refuses,
  or a phone low on space, may still evict it.
- Importing reads the whole file into memory once, to fingerprint it and spot
  duplicates, so files over 500 MB are refused. Opening a PDF also loads it fully.
- In WebKit private browsing, the browser can't store files the usual way. Folio Fox
  then stores the raw bytes, which costs more memory when you open a book.

**PDF**
- Pages are drawn as images: text can't be selected, screen readers can't read it, and
  links inside PDFs don't work. pdf.js's text and annotation layers would fix this.
- Without pdf.js's WebAssembly decoders, some scanned PDFs (JPEG 2000, JBIG2 images)
  render more slowly.
- Password-protected PDFs aren't opened, even with the password.

**EPUB**
- Text size changes the base font size, which only scales books that size text in
  relative units (`em`, `rem`, `%`). Most do; books with sizes fixed in pixels won't
  change.
- Sepia and dark override the book's text and background colours. Light keeps the
  publisher's colours.
- Fixed-layout books (comics, picture books) keep their own layout: text size and
  colours don't apply.
- In right-to-left books, the arrow keys aren't mirrored: → always goes forward.
- Scripted or interactive EPUB 3 content doesn't work, by design. Audio, video and
  read-aloud media overlays aren't supported.
- The percentage comes from the amount of text in each chapter, the way foliate-js
  measures it. EPUBs have no fixed pages, so it isn't a page count.

**Browsers**
- Tested automatically in Chromium and in Playwright's WebKit, at desktop and phone
  sizes. Firefox, and Safari on real Apple devices, haven't been tested yet.
- If a browser needs `allow-scripts` for events in book pages (older Safari), Folio Fox
  grants it. Scripts are then stopped by the sanitiser and the CSP rather than by the
  sandbox too.
- The security headers, including `frame-ancestors`, come from `serve.mjs`. Hosting
  `dist/` with another server keeps the CSP (it's also a meta tag in `index.html`),
  but you should add the other headers there yourself.

## Third-party code

Folio Fox has no licence of its own yet. It includes [pdf.js](https://github.com/mozilla/pdf.js) (Apache-2.0),
[foliate-js](https://github.com/johnfactotum/foliate-js) (MIT) and
[zip.js](https://github.com/gildas-lormeau/zip.js) (BSD-3-Clause), as bundled by
foliate-js.
