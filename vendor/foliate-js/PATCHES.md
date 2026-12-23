# foliate-js in Folio Fox

Vendored from https://github.com/johnfactotum/foliate-js at commit
`78914ae` (2026-05-01), MIT licence (see `LICENSE`). `vendor/zip.js` is
zip.js by Gildas Lormeau (BSD-3-Clause), as bundled by foliate-js.

## Removed

Everything Folio Fox doesn't use: the PDF, MOBI/AZW, FB2, CBZ, OPDS and
dictionary modules, the bundled pdf.js and fflate, the demo reader
(`reader.html`, `reader.js`, `ui/`), tests, build and lint configuration,
`footnotes.js`, `quote-image.js` and the upstream `.github` CI configuration.

## Changed

- `sandbox.js` (new): holds the `sandbox` flags for the iframes that show
  book content. The default is `allow-same-origin`, without `allow-scripts`.
- `paginator.js`, `fixed-layout.js`: use `getIframeSandbox()` instead of the
  fixed `'allow-same-origin allow-scripts'`.
- `paginator.js`: a touch that doesn't move (a tap) no longer snaps the
  page, which used to scroll back a page turn the tap had started.
- `view.js`: `makeBook` is a stub, so the dynamic imports of the removed
  modules are gone. Folio Fox opens books with `new EPUB(loader).init()`
  and passes the result to `View.open()`.
- `*.d.ts` (new): TypeScript declarations for what the app uses.

## Updating

Copy the new upstream files over these, delete the removed ones again, and
reapply the changes above (search for "Folio Fox patch"). Then run the unit
tests and `sh e2e/run.sh`, which check that scripts in a book never run.
