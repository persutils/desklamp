# DeskLamp

DeskLamp searches the text inside a folder of PDF files. It runs entirely in the browser (Edge), makes no network connections, and keeps everything on the PC it runs on, or in an index file you choose.

Think of it as Spotlight for one folder of PDFs: type a word, a phrase or a part number, and get the matching pages with a preview and the matches highlighted.

## Contents

- [Features](#features)
- [Search syntax](#search-syntax)
- [Keyboard shortcuts](#keyboard-shortcuts)
- [Bottom bar and Details](#bottom-bar-and-details)
- [How the parts connect](#how-the-parts-connect)
- [Data and storage](#data-and-storage)
- [Privacy and offline use](#privacy-and-offline-use)
- [Installing and updating](#installing-and-updating)
- [Development](#development)

## Features

### Searching

- Results are grouped by document. The best match is shown first as the Top Hit, and each document lists its matching pages with a short snippet.
- Each snippet shows the nearest numbered heading in bold, so a hit reads in context.
- Typing is forgiving: small typos still match, and part numbers match with or without dashes, spaces or other punctuation.
- Sort by best match, newest or name. The choice is remembered.
- Document type buttons narrow the results to one type of document.
- When several copies of a document exist, the newest is shown and the others can be expanded.
- Search starts a moment after the last key press, so fast typing does not trigger a search per letter.

### Preview

- Selecting a result shows the real PDF page with yellow boxes over the matched words.
- Next and previous match buttons (and F3 / Shift+F3) step through the matching pages of the document.
- A document opens in the browser's own PDF viewer at the right page.
- A document's name, revision and type are worked out automatically from its text and file name, and can be corrected by hand (F2 on a selected result). Empty fields go back to automatic.

### Sources and scope

- A source is one folder of documents. Several sources can be added or removed. Adding a folder that holds sources already added makes them one source, keeping the documents already read; adding a folder inside a source reports that it is already included. Removing a source only forgets it in DeskLamp, never deletes files.
- Subfolders can be left out of a source individually.
- The scope button limits a search to everything, one source, or one folder.

### Start screen

- With the search box empty, the start screen shows recent searches, recently opened documents, tips, and suggestions when a search finds nothing.
- Recents are kept only in this browser.

### Keeping the index current

- The first read of a folder builds the index in the background. Later checks read only new or changed documents and drop deleted ones. Where the browser supports it, folders are watched and re-checked automatically a moment after files change.
- Reindex re-reads new or changed files. Rebuild forgets everything first.
- A first read of a very large folder waits for a go-ahead.
- Details shows how many files the last check found added, changed or removed.
- Documents that could not be read are listed as problems.

### Index location

- The welcome screen has two steps: add your documents, then choose where to keep the index, or open an existing index file. Where the browser cannot choose files, the second step is left out.
- Once a location is chosen, the index and your corrections to document details are saved there automatically: after each check that finds changes, after source or title changes, and at most every 10 minutes while documents are being read.
- Another PC opens the same file (Open existing index on the welcome screen, or in Details under Index location) and is ready to search in seconds, instead of reading every document. Choosing the documents folder afterwards reads only documents that differ from the file.
- The file stays in sync: DeskLamp loads it when it starts, when it comes back into view, and, where the browser can watch files, a moment after another PC saves it. Before saving, a PC loads any newer copy first, so the newest save wins.
- When the browser has not yet allowed DeskLamp to write the file, the bottom bar shows Allow. No file picker covers the browser's question.
- Stop using this file leaves the file as it is and keeps the index on this PC only.
- The welcome screen says what it is doing while a folder or index file is opened, and why when it cannot use one.

### Progress and waiting

- Anything slow shows a line of text and a progress bar in the bottom bar, with a larger copy in Details. A bar fills when the amount is known and slides when it is not.
- Loading areas show placeholder shapes instead of blank space.

### Look and accessibility

- Follows Microsoft Fluent 2 design guidance and WCAG 2.2 AA.
- Light and dark mode follow the system setting.
- Fully usable from the keyboard.
- Accessibility is checked automatically (axe-core) in light and dark.

## Search syntax

Type words to search for them. Put words in quotes for an exact phrase. Field filters narrow the results and show as chips that can be removed. Typing a field name followed by a colon suggests values.

| Filter | Meaning | Example |
| --- | --- | --- |
| `rev:` | Revision | `rev:M` |
| `doc:` | Part of the document name or number | `doc:0042` |
| `folder:` | Folder path contains | `folder:Library` |
| `type:` | Document type, by code or name | `type:GD` |
| `page:` | One page or a range | `page:10-20` |
| `modified:` | Date as year, month or day; `>` and `<` for after or before | `modified:2026-03`, `modified:>2026` |

Filters can be used alone, with no search words, to list the matching documents or pages. Repeating a filter widens it (any of them); different filters combine (all of them).

## Keyboard shortcuts

| Keys | Action |
| --- | --- |
| Ctrl+K | Focus the search box |
| Ctrl+, | Open or close Details |
| Up / Down | Move through results |
| Enter | Open the selected result |
| Esc | Clear the search, or close a panel |
| F3 / Shift+F3 | Next or previous matching page |
| F2 | Edit the selected document's details |
| Ctrl+C | Copy the selected result's location (with nothing selected in the box) |

## Bottom bar and Details

The bottom bar shows the document count, progress of anything slow, folder access, the index file's sync state (with Allow when it may not be written yet), and a Details button. Details slides a panel up under the results, so search stays in view:

- **Library**: what the last check found, Reindex and Rebuild, and documents with problems.
- **Sources**: the folders being searched, their subfolders, and what each needs on this PC.
- **Index location**: the file the index is kept in, when it was last saved and by which PC, and buttons to open another file, choose a new location, or stop using it.
- **Technical details**: the version, a live log of recent steps and errors, and Copy details (counts, states and timings only; no document text, file names or search words).

## How the parts connect

```
 Edge (page)                                 Background
 ┌─────────────────────────────────────┐    ┌──────────────────────────┐
 │ src/app/*  screen and behaviour     │───▶│ worker.js  index worker  │
 │   uses search.js (text handling)    │◀───│   uses search.js         │
 │   uses pdf.js to draw previews      │    │   builds/searches index  │
 └─────────────────────────────────────┘    └──────────────────────────┘
          │                                          │
          ▼                                          ▼
   Your folder (read-only)                  Saved on this PC (browser storage)
```

The app is plain JavaScript with no bundler. At build time the files are joined into one page, in the order below, and share one scope.

| File | Role |
| --- | --- |
| `src/app/core.js` | Shared state, names, source paths, placeholders |
| `src/app/folders.js` | Folder access and permission, watching for changes, checking for new or changed files |
| `src/app/reading.js` | Reads PDFs: titles, revisions, headings, page numbers, repeated headers and footers; saves the index |
| `src/app/filters.js` | Field filters, chips and value suggestions |
| `src/app/results.js` | Search, result list, sorting, editing a document's details, preview |
| `src/app/recents.js` | Recent searches and documents, start screen |
| `src/app/scope.js` | Search scope, preview page and match stepping, highlights |
| `src/app/sources.js` | The sources list in Details, subfolder choices, and the go-ahead for a large first read |
| `src/app/progress.js` | Waiting and progress bars, status line, support report |
| `src/app/indexfile.js` | The index location: saving the index to a chosen file, loading newer copies saved by another PC, watching the file, and its Allow in the bottom bar |
| `src/app/settings.js` | The Details panel and its shortcuts |
| `src/app/start.js` | Event wiring and startup, including install-related launch handling |
| `src/search.js` | Text cleaning, tokens, queries, snippets (shared by page and worker) |
| `src/worker.js` | Index worker: builds and queries the search index off the main thread |
| `src/debug.js` | Action trail and error capture for the support report |
| `public/sw.js` | Service worker: offline copy of the page, network first |
| `public/manifest.webmanifest` | Install details: icons, shortcuts, file handler |
| `build.mjs` | Joins everything into the page and the hosted site |

Libraries: pdf.js (reading and drawing PDFs) and MiniSearch (the search index). Both are pinned and built into the page.

## Data and storage

Everything is stored in this browser on this PC, and optionally also in an index file you choose:

- The search index and the extracted page text (browser database). The index is saved in a compact form that opens without being rebuilt, so a large index is ready to search almost at once; each word's entries are unpacked the first time a search uses it.
- The remembered folder links, so folders do not need to be picked again where the browser allows it.
- Settings such as sort order, recent searches and recently opened documents.

Nothing is written into the document folders. The only file DeskLamp writes is the index file, and only once you choose one. It holds the index, page text, document details, corrections and open counts in one compressed file; folder links stay on each PC. Rebuild in Details clears all of it and reads everything again. When an update changes what is indexed, older saved indexes are rebuilt automatically.

## Privacy and offline use

- The page's content security policy blocks connections to every other site, so nothing can be sent anywhere. The installed app may only reload its own files (such as its icons) from the address it was installed from.
- No analytics, remote fonts or CDNs.
- The support report contains counts and states only.
- After the first visit the app works offline through the service worker.

## Installing and updating

DeskLamp is hosted on GitHub Pages and can be used in a plain Edge tab or installed as an Edge app (the install option in the address bar or the browser menu). Installing adds a window of its own, a taskbar shortcut with "New search", an "Open with DeskLamp" entry for PDF files, and longer-lived folder access.

Updates arrive by themselves: the service worker checks the server on every visit, so a new version shows the next time the app opens or reloads. Version and date are shown in Details, under Technical details. After an update that changes what is indexed, the first open rebuilds the index.

The page also works opened directly from a file. A built `DeskLamp.html` is produced by every build.

## Development

Commands, constraints and project conventions are in [CLAUDE.md](CLAUDE.md). In short:

```
npm ci
npm run check   # type check
npm run build   # writes dist/
npm test        # Playwright tests against the built page
```

Every pull request runs these checks and merges automatically when they pass.

### Keeping this README current

A change to files under `src/` or `public/` must also change this README, or carry the `no-readme` label for fixes and refactors that change nothing described here. The check fails otherwise. When adding a feature, update the matching section above, and the file table if a file is added.
