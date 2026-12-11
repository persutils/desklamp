# DeskLamp

Offline document search that runs entirely in the browser (Edge), shipped as one self-contained page.

## Commands

- `npm ci` once, then:
- `npm run check`: type check (`tsc --checkJs` with `tsconfig.json` for the page, `tsconfig.worker.json` for the index worker)
- `npm run build`: writes `dist/DeskLamp.html` and the hosted site in `dist/site/`
- `npm test`: Playwright against the built `dist/DeskLamp.html`, so build first. Set `CHROME_PATH` to use an installed Chromium instead of `npx playwright install chromium`.
- The Check workflow runs exactly these (check, build, test) on every pull request. A PR is done only when Check passes.
- A pull request that changes `src/` or `public/` must also update `README.md` (the matching feature section, and the file table for a new file), or carry the `no-readme` label when nothing the README describes changed. The readme job in Check fails otherwise.

## How the code fits together

- Plain JavaScript with JSDoc types. No TypeScript files and no bundler: `build.mjs` inlines everything into `src/index.html` at the `/*NAME*/` markers.
- `src/app/*.js` are joined into one module script in the order of `APP_PARTS` in `build.mjs`; they share one scope and do not import each other. A new app file must be added to `APP_PARTS` and to `tsconfig.json`.
- `src/search.js` is shared by the page and the index worker (`src/worker.js`).
- Bump `FORMAT` in `src/worker.js` when a change alters what is indexed; older saved indexes are then rebuilt.

## Constraints

- No network at runtime: the page CSP has `connect-src 'self'` (Edge fetches the installed app's manifest icons under connect-src) and nothing else. Never add fetches, CDNs, analytics or remote fonts, and never add other origins to the CSP.
- Dependencies: only pdf.js and MiniSearch at runtime, pinned to exact versions. Add a dependency only when the browser has no native way to do the job.
- The same page must work in a plain Edge tab, as an installed app (GitHub Pages), and opened from `file://`. App-only features (file handlers, badge, shortcuts, persistent folder access, etc.) must be detected and degrade without breaking anything.
- Single user. No shared or multi-user modes.

## Gotchas

- On `file://`, module blob workers fail and classic blob workers work. `build.mjs` unwraps the pdf.js worker and MiniSearch for this; keep it that way when updating either library.
- pdf.js v6 has no `doc.destroy()`; release documents with `loadingTask.destroy()`.
- OPFS throws `SecurityError` on `file://`. Tests load the page from `file://` and stub `showDirectoryPicker` with an in-memory folder (`fakeDiskFolder`); a test that needs real handles or OPFS serves the page from a routed `http://localhost` origin instead.
- GitHub Pages caches files for about 10 minutes; the service worker (`public/sw.js`) must not serve a stale page or manifest.

## Tests and fixtures

- `tests/searches.csv` (`search,document,page`; blank page means any page) lists searches that must return that page as the top hit. Add a row for any search behaviour that changes or gets fixed, including symbols, punctuation and part-number styles.
- Fixture PDFs are generated in `tests/fixtures.mjs`. Keep all fixture content invented and generic (codes like `DOC-xx-MA-xxxx`). Never commit text, names, codes or samples taken from real documents or library profiles.
- Accessibility is checked with axe-core (WCAG 2.2 AA) in light and dark; keep those tests passing for UI changes.

## Wording

- Say "document", never "manual". Keep code, comments, UI text and fixtures free of industry or domain-specific terms.
