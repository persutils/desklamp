// The page: folder access, reading PDFs, results (Top Hit, grouped by document), preview and keys.
// Uses the globals from search.js, which loads first.

/** @typedef {{path: string, name: string, size: number, modified: number, file: () => Promise<File>}} Entry */
/**
 * @typedef {{id: number, path: string, name: string, title: string, size: number, modified: number, pages: number, empty: number,
 *   error?: string, diag?: Diag, rev?: string, sections?: any[][], detected?: boolean, printed?: string[]}} Doc
 */
/**
 * @typedef {{empty: number[], err?: string, ts: string, sz: number[], pr: number[], bm: number, hd: number, rv: number, jk?: number, tr?: number, pi?: number,
 *   edge?: {h: [string, number][], f: [string, number][]}, rm?: number, pp?: string, rl?: string}} Diag
 * What was found while reading: edge/rm/pp/rl feed the library profile (masked patterns only, no text).
 */
/**
 * One file found by a check. A changed file keeps what it looked like before and after; changedPages is a rough count.
 * @typedef {{path: string, status: 'new'|'changed'|'removed', pages: number, before?: Version, after?: Version, changedPages?: number}} Change
 * @typedef {{size: number, modified: number, pages: number, title: string, rev: string}} Version
 * @typedef {{at: number, added: number, changed: number, removed: number, items: Change[]}} Check
 */
/** @typedef {{id: number, tier: number, terms: string[]}} Hit */
/** @typedef {FileSystemDirectoryHandle & {queryPermission(o: object): Promise<string>, requestPermission(o: object): Promise<string>}} Folder */
/** @typedef {{hits: Hit[], snippets: Record<number, {h: string, hm: number[][], t: string, m: number[][]}>, pq: Query, total: number, matched?: number[], parts?: {name: string, number: string, id: number}[]}} Results */

const $ = (/** @type {string} */ id) => /** @type {any} */ (document.getElementById(id));

// Pop-up menus are popovers: the browser keeps one open at a time and closes it on a click elsewhere.
/** @param {HTMLElement} pop */
const isOpen = (pop) => pop.matches(':popover-open');
/** Opens a pop-up; clicks on its source do not close it. @param {HTMLElement} pop @param {HTMLElement} source */
const openPop = (pop, source) => { if (!isOpen(pop)) /** @type {any} */ (pop).showPopover({ source }); };
/** @param {HTMLElement} pop */
const closePop = (pop) => { if (isOpen(pop)) pop.hidePopover(); };
const libUrl = (/** @type {string} */ id) => URL.createObjectURL(new Blob([$(id).textContent], { type: 'text/javascript' }));

/** @type {typeof import('pdfjs-dist')} */
let pdfjs; // loaded at the start of the page (start.js)
const pdfWorkerUrl = libUrl('lib-pdf-worker');
const newPdfWorker = () => new pdfjs.PDFWorker({ port: /** @type {any} */ (new Worker(pdfWorkerUrl)) });
const DOC_OPTS = { isEvalSupported: false, enableXfa: false, stopAtErrors: false, useWasm: false };
const db = openDb();
/** Whether the browser promised to keep the saved index when disk space is low (null: not answered yet). @type {boolean | null} */
let keptStorage = null;
const pageOf = (/** @type {number} */ id) => id % PAGE_ID;
const documentOf = (/** @type {number} */ id) => Math.floor(id / PAGE_ID);
let indexFormat = 0; // version of the saved index layout
/**
 * Your corrections (by file path) and plain names for document types.
 * sources: names of the documents folders (see Folders below).
 * exclude: subfolders left out of a source, as paths ending in "/" inside it. merged: folders that were folded into a source, same form.
 * @type {{fixes: Record<string, {title?: string, rev?: string, type?: string}>, typeNames: Record<string, string>, sources?: string[], exclude?: Record<string, string[]>, merged?: Record<string, string[]>}}
 */
let settings = { fixes: {}, typeNames: {} };
/** Groups of pages set in Settings (kept on this PC): name and the heading words that start the group. @type {{name: string, words: string[]}[]} */
let groupDefs = [];
const fixOf = (/** @type {Doc} */ m) => settings.fixes[m.path] || {};
/** A document's friendly name: your name for it, else the heading on its first page, else its file name. */
const display = (/** @type {Doc} */ m) => fixOf(m).title || m.title || m.name.replace(/\.pdf$/i, '');
const revOf = (/** @type {Doc} */ m) => fixOf(m).rev || m.rev || '';
/** Document type code from file names like XX-YY-07-FO-0004 (two letters after a two-digit group). */
const autoType = (/** @type {Doc} */ m) => m.name.match(/-\d{2}-([A-Za-z]{2,3})-\d/)?.[1].toUpperCase() || '';
const typeOf = (/** @type {Doc} */ m) => fixOf(m).type || autoType(m);
const typeName = (/** @type {string} */ code) => settings.typeNames[code] || code;

// ---- Index worker ----
const indexer = new Worker(libUrl('lib-index-worker'));
let callNo = 0;
/** @type {Map<number, {resolve: (v: any) => void, reject: (e: Error) => void}>} */
const pending = new Map();
indexer.onmessage = ({ data }) => {
  const p = pending.get(data.id);
  pending.delete(data.id);
  if (data.error) noteConsole('worker', data.error);
  if (data.error) p?.reject(new Error(data.error));
  else p?.resolve(data.result);
};
indexer.onerror = (e) => noteConsole('worker', e.message);
/** @param {string} type @param {object} [args] @returns {Promise<any>} */
const call = (type, args = {}) => new Promise((resolve, reject) => {
  const id = ++callNo;
  pending.set(id, { resolve, reject });
  indexer.postMessage({ id, type, ...args });
});

// ---- State ----
/** @type {Map<string, Doc>} */ const documents = new Map();
/** @type {Map<number, Doc>} */ const byId = new Map();
/** @type {Map<string, Entry>} */ let files = new Map();
/** The documents folders chosen on this PC, by source name. @type {Map<string, Folder>} */ let folders = new Map();
let nextId = 1;
let gen = 0; // bumped by Rebuild so older reading stops
/** @type {{done: number, total: number, bytes: number, totalBytes: number, start: number}|null} */
let reading = null;
/** @type {Results|null} */ let res = null;
/** @type {{el: HTMLElement, hit?: Hit, more?: number, copies?: string}[]} */ let opts = [];
let selected = 0;
/** @type {Set<number>} */ const expanded = new Set();
/** Document numbers whose other copies are shown. @type {Set<string>} */ const copies = new Set();
/** Pages shown for a document before "Show more". */
const PAGES_SHOWN = 2;
/** What copies of one document share: the file name without its extension. @param {Doc} m */
const copyKey = (m) => m.name.replace(/\.pdf$/i, '').toLowerCase();
let typeFilter = '*';

// A source is one documents folder. Its name is saved with the index; the folder itself is chosen on this PC.
// A document's path is "name:folder/file.pdf" (names can't hold ":" and file names can't on Windows), or
// just "folder/file.pdf" for the first source, so indexes made before there were sources keep working.
const sourceIds = () => settings.sources || [''];
const sourceOf = (/** @type {string} */ path) => { const i = path.indexOf(':'); return i < 0 ? '' : path.slice(0, i); };
const inSource = (/** @type {string} */ id, /** @type {string} */ rel) => (id ? `${id}:${rel}` : rel);
const sourceLabel = (/** @type {string} */ id) => id || folders.get('')?.name || 'Main folder';
/** A readable path: "Source › folder/file". @param {string} path */
const shownPath = (path) => { const id = sourceOf(path); return id ? `${id} › ${path.slice(id.length + 1)}` : path; };

const remember = (/** @type {Doc} */ m) => { documents.set(m.path, m); byId.set(m.id, m); nextId = Math.max(nextId, m.id + 1); };

// ---- Folder ----
/** Whether a path inside a source is in a subfolder left out of it. @param {string} id @param {string} rel */
const isLeftOut = (id, rel) => !!settings.exclude?.[id]?.some((p) => rel.startsWith(p));
/** @param {FileSystemDirectoryHandle} dir @param {string} path @param {Entry[]} out @param {(found: number) => void} [tick] @returns {Promise<Entry[]>} */
async function listFolder(dir, path = '', out = [], tick = undefined) {
  for await (const h of /** @type {any} */ (dir).values()) {
    if (h.kind === 'directory') await listFolder(h, `${path}${h.name}/`, out, tick);
    else if (/\.pdf$/i.test(h.name)) {
      const f = await h.getFile();
      out.push({ path: path + h.name, name: h.name, size: f.size, modified: f.lastModified, file: () => h.getFile() });
      tick?.(out.length);
    }
  }
  return out;
}

/** Lists a folder while showing how many documents were found so far. @param {Folder} dir @param {string} what */
async function listWithProgress(dir, what) {
  setWait('list', `${what}…`, undefined, { quick: true, settingsOnly: true });
  try {
    return await listFolder(dir, '', [], (n) => { if (n % 20 === 0) setWait('list', `${what}: ${n.toLocaleString()} documents found…`, undefined, { quick: true, settingsOnly: true }); });
  } finally { endWait('list'); }
}

/**
 * A document's file, asking for the folder if needed (call from a click or key). Without ask, only a folder that is
 * already allowed is used. @param {Doc} m @param {boolean} [ask]
 */
async function fileOf(m, ask = true) {
  const e = files.get(m.path);
  if (e) return e.file();
  const id = sourceOf(m.path);
  let root = folders.get(id);
  if (!root) { if (ask) showNote(`Choose the folder "${sourceLabel(id)}" on this PC (Settings) to open this document.`); return null; }
  if (!(await granted(root, 'read'))) {
    if (!ask || (await root.requestPermission({ mode: 'read' })) !== 'granted') return null;
    connect(id);
  }
  try {
    /** @type {any} */ let h = root;
    const parts = m.path.slice(id ? id.length + 1 : 0).split('/');
    for (const p of parts.slice(0, -1)) h = await h.getDirectoryHandle(p);
    return await (await h.getFileHandle(parts.at(-1))).getFile();
  } catch {
    if (ask) showNote(`"${display(m)}" was not found in the folder "${sourceLabel(id)}". Choose the folder that holds it (Settings).`);
    return null;
  }
}

/** Asks for the documents folder of a source on this PC. @param {string} id */
async function chooseFolder(id) {
  try { await useFolder(await /** @type {any} */ (window).showDirectoryPicker({ id: 'documents', mode: 'read', startIn: folders.get(id) || 'documents' }), id); } catch { /* cancelled */ }
}

// ---- Saved data ----
const banner = (/** @type {string} */ text) => { $('banner').textContent = text; $('banner').hidden = !text; };

const kvGet = (/** @type {string} */ k) => tx(db, 'kv', 'readonly', (t) => t.objectStore('kv').get(k));
const kvPut = (/** @type {string} */ k, /** @type {any} */ v) => tx(db, 'kv', 'readwrite', (t) => t.objectStore('kv').put(v, k)).catch(() => {});
/** @param {Folder|null} d @param {'read'|'readwrite'} mode */
const granted = async (d, mode) => !!d && (await d.queryPermission({ mode })) === 'granted';

/** Placeholder shapes for content that is still loading. @param {...string} classes one entry per line, e.g. "w60 lg" */
function skLines(...classes) {
  return classes.map((c) => { const i = document.createElement('i'); i.className = `sk ${c}`.trim(); return i; });
}
/** Shows placeholder tiles in a statistics list. @param {string} id @param {number} n */
function skeletonTiles(id, n) {
  $(id).replaceChildren(...Array.from({ length: n }, () => {
    const box = document.createElement('div'), dd = document.createElement('dd');
    dd.append(...skLines('num'));
    box.append(document.createElement('dt'), dd);
    return box;
  }));
  $(id).setAttribute('aria-busy', 'true');
}

/**
 * Runs a change of screen inside a View Transition (a short cross-fade) where the browser has them and the person has not
 * asked for less motion; otherwise it runs right away. Resolves once the change has been made. @param {() => void} change
 * @returns {Promise<void>}
 */
function changeScreen(change) {
  const start = /** @type {any} */ (document).startViewTransition;
  if (!start || matchMedia('(prefers-reduced-motion: reduce)').matches) { change(); return Promise.resolve(); }
  return start.call(document, change).updateCallbackDone.catch(() => {});
}

