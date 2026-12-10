// The page: folder access, reading PDFs, results (Top Hit, grouped by document), preview and keys.
// Uses the globals from search.js, which loads first.
export {};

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
const libUrl = (/** @type {string} */ id) => URL.createObjectURL(new Blob([$(id).textContent], { type: 'text/javascript' }));

/** @type {typeof import('pdfjs-dist')} */
const pdfjs = await import(libUrl('lib-pdf'));
const pdfWorkerUrl = libUrl('lib-pdf-worker');
const newPdfWorker = () => new pdfjs.PDFWorker({ port: /** @type {any} */ (new Worker(pdfWorkerUrl)) });
const DOC_OPTS = { isEvalSupported: false, enableXfa: false, stopAtErrors: false, useWasm: false };
const db = openDb();
const pageOf = (/** @type {number} */ id) => id % PAGE_ID;
const documentOf = (/** @type {number} */ id) => Math.floor(id / PAGE_ID);
let indexFormat = 0; // version of the saved index layout
/**
 * Your corrections (by file path) and plain names for document types, shared with other PCs.
 * sources: names of the documents folders, shared so every PC lists the same ones (see Folders below).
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

// A source is one documents folder. Its name is shared between PCs; the folder itself is chosen on each PC.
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
  setWait('list', `${what}…`, undefined, { quick: true });
  try {
    return await listFolder(dir, '', [], (n) => { if (n % 20 === 0) setWait('list', `${what}: ${n.toLocaleString()} documents found…`); });
  } finally { endWait('list'); }
}

/** Files from the older folder picker, which asks on every visit. @param {FileList} list @param {string} id @returns {Entry[]} */
const listPicked = (list, id) => [...list].filter((f) => /\.pdf$/i.test(f.name)).map((f) => ({
  path: inSource(id, f.webkitRelativePath.split('/').slice(1).join('/') || f.name), name: f.name, size: f.size, modified: f.lastModified, file: async () => f,
}));

/**
 * A document's file, asking for the folder if needed (call from a click or key). Without ask, only a folder that is
 * already allowed is used. @param {Doc} m @param {boolean} [ask]
 */
async function fileOf(m, ask = true) {
  const e = files.get(m.path);
  if (e) return e.file();
  const id = sourceOf(m.path);
  let root = folders.get(id);
  if (!root && viewer && ask) { await chooseFolder(id); root = folders.get(id); } // the first time a result is opened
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
  try { await useFolder(await /** @type {any} */ (window).showDirectoryPicker({ id: 'documents', mode: 'read', startIn: folders.get(id) || dataDir || 'documents' }), id); } catch { /* cancelled */ }
}

// ---- Index folder (shared through OneDrive) ----
// The index is kept in Edge on each PC for speed, and copied to a file in a OneDrive folder
// so another PC can load it in seconds instead of reading every document again.
const DATA_FILE = 'desklamp-index.gz';
/** @type {Folder|null} */ let dataDir = null;
/**
 * Viewer mode: the DeskLamp folder can't be written to (shared with you read-only). The shared index is searched as it is;
 * nothing is saved there and the documents folders are only asked for when a result is opened or previewed.
 */
let viewer = false;
const banner = (/** @type {string} */ text) => { $('banner').textContent = text; $('banner').hidden = !text; };

/** Switches viewer mode on or off and shows or hides what it turns off. @param {boolean} on */
function setViewer(on) {
  if (viewer !== on) { viewer = on; kvPut('viewer', on); }
  applyViewer();
}

function applyViewer() {
  $('reindex').hidden = viewer;
  $('rebuild').hidden = viewer;
  $('viewer-note').hidden = !viewer;
  $('add-folder').hidden = viewer;
  $('folders-viewer').hidden = !viewer;
  // A viewer has nothing to set up except connecting the owner's documents folders to its own copies.
  $('data').hidden = viewer;
  if (viewer) { $('recheck-wrap').hidden = true; $('setup').hidden = true; }
  showFolders(true);
}

/** Leaves viewer mode: forgets the shared folder on this PC and shows the setup page. */
async function leaveViewer() {
  trail('left viewer mode');
  dataDir = null;
  await kvPut('dataDir', null);
  banner('');
  $('data-done').hidden = true;
  setViewer(false);
  $('setup').hidden = false;
  showSettings(false);
}
$('viewer-leave').onclick = leaveViewer;

/** Whether this folder can be saved to: starts a save of the index file and cancels it, so nothing changes. @param {FileSystemFileHandle} h */
async function canWrite(h) {
  try {
    const w = await /** @type {any} */ (h).createWritable({ keepExistingData: true });
    await w.abort();
    return true;
  } catch { return false; }
}
const kvGet = (/** @type {string} */ k) => tx(db, 'kv', 'readonly', (t) => t.objectStore('kv').get(k));
const kvPut = (/** @type {string} */ k, /** @type {any} */ v) => tx(db, 'kv', 'readwrite', (t) => t.objectStore('kv').put(v, k)).catch(() => {});
/** @param {Folder|null} d @param {'read'|'readwrite'} mode */
const granted = async (d, mode) => !!d && (await d.queryPermission({ mode })) === 'granted';

/** Loads the shared index if another PC saved a newer one, then checks the documents folder. */
let pulling = Promise.resolve(false);
/** @param {boolean} [always] load even if this PC already has that version */
async function pullIndex(always = false) {
  pulling = loadShared(always); // set before any wait, so a documents check started meanwhile waits for it
  if (!(await pulling)) return;
  if (!(await connect()) && files.size) sync([...files.values()], [...new Set([...files.keys()].map(sourceOf))]);
}

/** @param {boolean} always @returns {Promise<boolean>} whether a newer index was loaded */
async function loadShared(always) {
  const write = await granted(dataDir, 'readwrite');
  if (!write && !(viewer && (await granted(dataDir, 'read')))) return false;
  /** @type {File} */ let f;
  try {
    const h = await /** @type {Folder} */ (dataDir).getFileHandle(DATA_FILE);
    if (write) setViewer(!(await canWrite(h)));
    f = await h.getFile();
  } catch { await pushIndex(); return false; }
  if (!always && f.lastModified <= ((await kvGet('syncedAt')) || 0)) return false;
  gen++;
  reading = null;
  setWait('index', `Loading the shared index from OneDrive (${fmtSize(f.size)})…`);
  /** @type {any[]|null} */ let list = null;
  try { list = await call('importBlob', { blob: f }); } catch (err) { if (!viewer) throw err; } finally { endWait('index'); }
  if (!list && viewer) {
    // A viewer can't rebuild the index, so say what to do instead.
    banner(`The shared index was made by a different version of DeskLamp and can't be read here. Ask the person who shared it to open DeskLamp once so it saves a new index, then choose the folder again.${documents.size ? ' Meanwhile this PC shows the last index it loaded.' : ''}`);
    return false;
  }
  banner('');
  if (list) {
    settings = (await call('init')).settings;
    documents.clear();
    byId.clear();
    nextId = 1;
    list.forEach(remember);
    for (const path of files.keys()) if (!sourceIds().includes(sourceOf(path))) files.delete(path); // a folder removed on another PC
    await kvPut('syncedAt', f.lastModified);
  }
  showStatus();
  refreshSoon(true);
  return true;
}

/** Saves the index to the OneDrive folder. */
async function pushIndex() {
  if (viewer || !(await granted(dataDir, 'readwrite'))) return;
  setWait('share', 'Saving the index to OneDrive…', undefined, { quick: true });
  try {
    const blob = await call('exportBlob');
    const h = await /** @type {Folder} */ (dataDir).getFileHandle(DATA_FILE, { create: true });
    const w = await h.createWritable();
    await w.write(blob);
    await w.close();
    await kvPut('syncedAt', (await h.getFile()).lastModified);
  } catch (err) {
    // A folder that refuses to be saved to is read-only for this person.
    if (/** @type {any} */ (err)?.name !== 'NotAllowedError' && /** @type {any} */ (err)?.name !== 'NoModificationAllowedError') throw err;
    setViewer(true);
  } finally { endWait('share'); }
}

// ---- Folder access ----
/**
 * Edge asks again for folder access each time a local page is opened. Rather than a separate
 * button press, each click or key press on a result asks for the next folder still waiting.
 */
/** @type {Set<Folder>} */ const declined = new Set();
async function askNext() {
  // Ask for every folder still waiting together, so one click covers all of them.
  /** @type {[Folder, 'read'|'readwrite', string|null][]} */
  const all = [...folders].filter(([id]) => sourceIds().includes(id)).map(([id, d]) => [d, 'read', id]);
  if (dataDir) all.unshift([dataDir, viewer ? 'read' : 'readwrite', null]);
  const waiting = [];
  for (const [d, mode, id] of all) {
    if (!declined.has(d) && !(await granted(d, mode))) waiting.push(d.requestPermission({ mode }).then((r) => /** @type {const} */ ([d, r, id])));
  }
  for (const [d, r, id] of await Promise.all(waiting)) {
    trail(`${id === null ? 'DeskLamp' : 'documents'} folder access ${r}`);
    if (r !== 'granted' && id === null && !viewer && (await granted(d, 'read'))) { setViewer(true); await pullIndex(); } // saving not allowed: view only
    else if (r !== 'granted') declined.add(d);
    else if (id === null) await pullIndex();
    else connect(id);
  }
  await showAccess();
}

/** A folder inside `dir` whose name matches, if there is one. @param {Folder} dir @param {RegExp} re @returns {Promise<Folder|null>} */
async function findSub(dir, re) {
  try {
    for await (const [name, h] of /** @type {any} */ (dir).entries()) if (h.kind === 'directory' && re.test(name)) return h;
  } catch { /* no access yet */ }
  return null;
}

/** Shows the Allow button while a folder still needs permission. */
async function showAccess() {
  let waiting = !!dataDir && !(await granted(dataDir, viewer ? 'read' : 'readwrite'));
  for (const id of sourceIds()) { const d = folders.get(id); if (d && !(await granted(d, 'read'))) waiting = true; }
  $('reconnect').hidden = !waiting;
  $('settings-flag').hidden = !waiting;
  $('settings-open').classList.toggle('attn', waiting);
}

/**
 * Checks the folders that are allowed now for new, changed or deleted documents, one after another.
 * @param {string} [only] just this source @returns {Promise<boolean>} whether any folder could be read
 */
async function connect(only) {
  await showAccess();
  if (viewer) return false; // the index is not rebuilt in viewer mode
  let any = false;
  const total = { at: Date.now(), added: 0, changed: 0, removed: 0, items: /** @type {Change[]} */ ([]) };
  for (const id of only === undefined ? sourceIds() : [only]) {
    const d = folders.get(id);
    if (!d || !(await granted(d, 'read'))) continue;
    any = true;
    const t0 = performance.now();
    const all = await listWithProgress(d, 'Checking for new or changed documents');
    timed(`list ${all.length} files`, performance.now() - t0);
    listings.set(id, subfolderCounts(all));
    const f = await sync(all.filter((e) => !isLeftOut(id, e.path)).map((e) => ({ ...e, path: inSource(id, e.path) })), [id]);
    total.added += f.added; total.changed += f.changed; total.removed += f.removed;
    total.items.push(...f.items);
  }
  if (any) {
    lastCheck = total;
    if (total.items.length) { lastChanges = total; kvPut('lastChanges', total); }
    scheduleSettings();
  }
  return any;
}

/** Remembers the folder handles for next time; skipped quietly where they can't be stored. */
const keepFolders = () => { scheduleSettings(); return kvPut('folders', Object.fromEntries(folders)); };

/** Saves the list of folders and shares it with the other PCs. @param {string[]} ids @param {Record<string, string[]>} [exclude] @param {Record<string, string[]>} [merged] */
async function setSources(ids, exclude = settings.exclude, merged = settings.merged) {
  settings = await call('setSources', { sources: ids, exclude, merged });
  await pushIndex();
  showFolders(true);
}

/**
 * Uses a picked folder as a source: a new one, or the folder for a source that has a name but no
 * folder on this PC yet (for example one added on another PC). @param {Folder} h @param {string} [id]
 */
async function useFolder(h, id) {
  if (id === undefined) {
    for (const [k, f] of folders) if (await f.isSameEntry(h)) id = k;
  }
  if (id === undefined && !viewer && folders.size && (await offerMerge(h))) return;
  if (id === undefined) {
    if (!settings.sources && !folders.size) id = ''; // the first folder, as in earlier versions
    else {
      const base = h.name.replace(/[:/\\]/g, '').trim() || 'Folder';
      let n = 1;
      while (sourceIds().includes(n > 1 ? `${base} ${n}` : base)) n++;
      id = n > 1 ? `${base} ${n}` : base;
    }
  }
  trail('documents folder chosen');
  folders.set(id, h);
  await keepFolders();
  $('setup').hidden = true;
  if (!viewer && (!sourceIds().includes(id) || !settings.sources)) await setSources([...new Set([...sourceIds(), id])]);
  else showFolders(true);
  if (!dataDir && !viewer) { const d = await findSub(h, /desk\s*lamp/i); if (d) await useDataFolder(d); }
  await connect(id);
}

/**
 * How a picked folder relates to the folders already used: one that is inside it (they merge into one source) or one
 * that it is inside (already included). @param {Folder} h
 * @returns {Promise<{children: [string, string][], inside: [string, string]|null}>} ids with their path inside h
 */
async function relate(h) {
  /** @type {[string, string][]} */ const children = [];
  /** @type {[string, string]|null} */ let inside = null;
  for (const [k, f] of folders) {
    if (!sourceIds().includes(k)) continue;
    try {
      const down = await /** @type {any} */ (h).resolve?.(f);
      if (down?.length) { children.push([k, `${down.join('/')}/`]); continue; }
      const up = await /** @type {any} */ (f).resolve?.(h);
      if (up?.length) inside = [k, `${up.join('/')}/`];
    } catch { /* a folder that can't be compared is treated as separate */ }
  }
  return { children, inside };
}

/**
 * Handles a picked folder that overlaps an existing source. Inside one: say so (and bring back a subfolder that was left
 * out). Around some: show what merging does and wait for a go-ahead. @param {Folder} h @returns {Promise<boolean>} whether handled
 */
async function offerMerge(h) {
  const { children, inside } = await relate(h);
  if (inside) {
    const [k, prefix] = inside;
    const was = settings.exclude?.[k] || [];
    if (was.some((p) => prefix.startsWith(p) || p.startsWith(prefix))) {
      await setSources(sourceIds(), { ...settings.exclude, [k]: was.filter((p) => !(prefix.startsWith(p) || p.startsWith(prefix))) });
      sourcesNote(`"${h.name}" is inside "${sourceLabel(k)}" and is included again.`);
      if (!reading) await connect(k);
    } else sourcesNote(`"${h.name}" is already included in "${sourceLabel(k)}".`);
    return true;
  }
  if (!children.length) return false;
  sourcesNote(`Checking "${h.name}"…`);
  $('setup').hidden = true;
  const t0 = performance.now();
  const entries = await listWithProgress(h, `Checking "${h.name}"`);
  timed(`list ${entries.length} files`, performance.now() - t0);
  const fresh = entries.filter((e) => {
    const c = children.find(([, prefix]) => e.path.startsWith(prefix));
    if (!c) return true;
    const rel = e.path.slice(c[1].length);
    if (isLeftOut(c[0], rel)) return false;
    const m = documents.get(inSource(c[0], rel));
    return !m || m.size !== e.size || m.modified !== e.modified;
  });
  const kept = [...documents.values()].filter((m) => children.some(([k]) => sourceOf(m.path) === k)).length;
  const base = h.name.replace(/[:/\\]/g, '').trim() || 'Folder';
  const taken = sourceIds().filter((k) => !children.some(([c]) => c === k));
  let n = 1;
  while (taken.includes(n > 1 ? `${base} ${n}` : base)) n++;
  plan = { kind: 'merge', h, id: n > 1 ? `${base} ${n}` : base, children, kept, count: fresh.length, bytes: fresh.reduce((t, e) => t + e.size, 0), names: children.map(([k]) => sourceLabel(k)) };
  sourcesNote('');
  showFolders(true);
  return true;
}

/** Folds the folders inside a picked folder into one source, keeping their documents and index data. */
async function mergeFolders() {
  const p = plan;
  if (p?.kind !== 'merge') return;
  plan = null;
  trail('documents folders merged');
  gen++; // stop reading
  reading = null;
  const { h, id, children } = p;
  const rest = (/** @type {string} */ k, /** @type {string} */ path) => (k ? path.slice(k.length + 1) : path);
  const moves = [...documents.values()].flatMap((m) => {
    const c = children.find(([k]) => sourceOf(m.path) === k);
    return c ? [{ document: m, path: inSource(id, c[1] + rest(c[0], m.path)) }] : [];
  });
  setWait('update', 'Merging folders into the index…', undefined, { quick: true });
  const moved = await call('moveDocuments', { moves }).finally(() => endWait('update'));
  moves.forEach((mv, i) => { documents.delete(mv.document.path); remember(moved[i]); });
  for (const [k] of children) {
    for (const path of files.keys()) if (sourceOf(path) === k) files.delete(path);
    folders.delete(k);
  }
  folders.set(id, h);
  await keepFolders();
  const exclude = { ...settings.exclude }, merged = { ...settings.merged };
  const left = children.flatMap(([k, prefix]) => (settings.exclude?.[k] || []).map((x) => prefix + x));
  for (const [k] of children) { delete exclude[k]; delete merged[k]; listings.delete(k); }
  exclude[id] = left;
  merged[id] = children.map(([, prefix]) => prefix);
  const first = Math.min(...children.map(([k]) => sourceIds().indexOf(k)));
  const next = sourceIds().filter((k) => !children.some(([c]) => c === k));
  next.splice(Math.min(first, next.length), 0, id);
  await saveIndex();
  await setSources(next, exclude, merged);
  approved.add(id);
  refreshSoon(true);
  await connect(id);
}

/** Takes a folder out of the list and drops its documents from the index (the files themselves are untouched). @param {string} id */
async function removeSource(id) {
  trail('documents folder removed');
  gen++; // stop reading
  reading = null;
  const gone = [...documents.values()].filter((m) => sourceOf(m.path) === id);
  for (const [i, m] of gone.entries()) {
    setWait('update', `Removing documents from the index: ${i + 1} of ${gone.length}`, i / gone.length, { quick: true });
    await call('remove', { document: m });
    documents.delete(m.path);
    byId.delete(m.id);
  }
  endWait('update');
  for (const path of files.keys()) if (sourceOf(path) === id) files.delete(path);
  folders.delete(id);
  await keepFolders();
  await saveIndex();
  const exclude = { ...settings.exclude }, merged = { ...settings.merged };
  delete exclude[id]; delete merged[id];
  listings.delete(id);
  await setSources(sourceIds().filter((k) => k !== id), exclude, merged);
  res = null;
  showStatus();
  refreshSoon(true);
}

/** @param {Folder} h */
async function useDataFolder(h) {
  trail('DeskLamp folder chosen');
  // Picked the folder that holds the DeskLamp folder: step into it.
  if (!h.name.match(/desk\s*lamp/i)) { const d = await findSub(h, /desk\s*lamp/i); if (d) h = d; }
  dataDir = h;
  scheduleSettings();
  const loading = pullIndex(true);
  $('data-done').hidden = false;
  await kvPut('dataDir', h);
  await loading;
  if (viewer) { $('setup').hidden = !!documents.size; return; } // the documents folders are asked for when a result is opened
  if (!folders.size) { const m = await findSub(h, /documents/i); if (m) await useFolder(m); }
}

/**
 * Brings the index up to date with the given folders: read only new or changed documents (by size and
 * modified time), drop deleted ones. Documents from other folders are left alone.
 * @param {Entry[]} entries @param {string[]} [ids] the sources these files come from
 * @returns {Promise<{added: number, changed: number, removed: number, items: Change[]}>}
 */
async function sync(entries, ids = sourceIds()) {
  const found = { added: 0, changed: 0, removed: 0, items: /** @type {Change[]} */ ([]) };
  if (viewer) return found;
  batch = found.items;
  if (plan?.kind === 'read') plan = null;
  await pulling; // a shared index being loaded may already cover these documents
  const g = gen;
  for (const path of files.keys()) if (ids.includes(sourceOf(path))) files.delete(path);
  for (const e of entries) files.set(e.path, e);
  schedulePreview();
  let changed = false;
  trail(`checking ${entries.length} files in ${ids.length} documents folder(s)`);
  const gone = [...documents.values()].filter((m) => ids.includes(sourceOf(m.path)) && !files.has(m.path));
  for (const [i, m] of gone.entries()) {
    setWait('update', `Removing deleted documents from the index: ${i + 1} of ${gone.length}`, i / gone.length, { quick: true });
    await call('remove', { document: m });
    batch.push({ path: m.path, status: 'removed', pages: m.pages });
    documents.delete(m.path);
    byId.delete(m.id);
    changed = true;
    found.removed++;
  }
  endWait('update');
  const todo = entries.filter((e) => {
    const m = documents.get(e.path);
    return !m || m.size !== e.size || m.modified !== e.modified;
  }).sort((a, b) => a.size - b.size);
  if (g !== gen) return found;
  // A large first read may download many online-only files, so it waits for a go-ahead.
  const bytes = todo.reduce((n, e) => n + e.size, 0);
  const key = ids.join('\n');
  if (todo.length > BIG_COUNT || bytes > BIG_BYTES) {
    if (!approved.delete(key)) {
      plan = { kind: 'read', ids, entries, count: todo.length, bytes };
      setWait('plan', `${todo.length.toLocaleString()} documents are waiting for your go-ahead (Settings).`, null, { bar: false });
      showFolders(true);
      return found;
    }
  }
  for (const e of todo) found[documents.has(e.path) ? 'changed' : 'added']++;
  await readAll(todo, g);
  if (g === gen && (changed || todo.length)) await pushIndex();
  return found;
}

/** Files found new, changed or removed by the check in progress. @type {Change[]} */
let batch = [];
// A first read of more than this waits for a go-ahead, since online-only OneDrive files are downloaded when read.
const BIG_COUNT = 2000, BIG_BYTES = 4 * 1073741824;
/** @type {Set<string>} sources whose next large read is already approved */ const approved = new Set();
/**
 * What is waiting for a go-ahead in Settings: merging folders into a picked one, or a large read.
 * @type {null | {kind: 'merge', h: Folder, id: string, children: [string, string][], kept: number, count: number, bytes: number, names: string[]}
 *   | {kind: 'read', ids: string[], entries: Entry[], count: number, bytes: number}}
 */
let plan = null;
/** Documents per top-level subfolder of each source, from the last look at its folder ("" = files directly inside). @type {Map<string, Map<string, {n: number, newest: number}>>} */
const listings = new Map();
/** @param {Entry[]} entries */
function subfolderCounts(entries) {
  /** @type {Map<string, {n: number, newest: number}>} */ const out = new Map();
  for (const e of entries) {
    const i = e.path.indexOf('/');
    const name = i < 0 ? '' : e.path.slice(0, i);
    const c = out.get(name) || { n: 0, newest: 0 };
    c.n++; c.newest = Math.max(c.newest, e.modified);
    out.set(name, c);
  }
  return out;
}
/** @param {string} text */
const sourcesNote = (text) => { $('sources-note').textContent = text; };

/** What the last check found, shown in Settings. @type {Check|null} */
let lastCheck = null;
/** The latest check that found anything, kept between visits (only this one, no history). @type {Check|null} */
let lastChanges = (await kvGet('lastChanges')) || null;
const fmtBytes = (/** @type {number} */ n) => (n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024)).toLocaleString()} KB`);
const fmtWhen = (/** @type {number} */ t) => new Date(t).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
/** What differs between two versions of a file, in plain words. @param {Change} c @returns {string[]} */
function changeNotes(c) {
  const { before: b, after: a } = c;
  if (!b || !a) return [];
  const notes = [];
  if (c.changedPages === 0 && b.pages === a.pages) notes.push('Text unchanged (file saved again)');
  if (c.changedPages) notes.push(`About ${c.changedPages.toLocaleString()} ${c.changedPages === 1 ? 'page differs' : 'pages differ'}`);
  if (b.pages !== a.pages) notes.push(`Pages ${b.pages.toLocaleString()} → ${a.pages.toLocaleString()}`);
  if (b.rev !== a.rev) notes.push(`Revision ${b.rev || 'none'} → ${a.rev || 'none'}`);
  if (b.title !== a.title) notes.push('Title changed');
  if (b.size !== a.size) notes.push(`Size ${fmtBytes(b.size)} → ${fmtBytes(a.size)}`);
  notes.push(`Modified ${fmtWhen(b.modified)} → ${fmtWhen(a.modified)}`);
  return notes;
}
const MAX_LISTED = 100;
/** Fills the list of files found by the latest check that found any. */
function showChanges() {
  const shown = lastCheck?.items.length ? lastCheck : lastChanges;
  $('changes').hidden = !shown;
  if (!shown) return;
  $('changes-count').textContent = shown.items.length.toLocaleString();
  $('changes-when').textContent = shown === lastCheck ? '' : `From the last check that found changes, ${fmtWhen(shown.at)}.`;
  $('changes-when').hidden = shown === lastCheck;
  /** @type {Node[]} */ const out = [];
  for (const [status, label] of /** @type {const} */ ([['changed', 'Changed'], ['new', 'New'], ['removed', 'Removed']])) {
    const items = shown.items.filter((c) => c.status === status);
    if (!items.length) continue;
    const h = document.createElement('h3');
    h.textContent = `${label} (${items.length.toLocaleString()})`;
    const ul = document.createElement('ul');
    for (const c of items.slice(0, MAX_LISTED)) {
      const li = document.createElement('li');
      li.append(shownPath(c.path));
      const notes = changeNotes(c);
      if (status === 'new') notes.push(`${c.pages.toLocaleString()} ${c.pages === 1 ? "page" : "pages"}`);
      for (const n of notes) { const sm = document.createElement('small'); sm.textContent = n; li.append(sm); }
      ul.append(li);
    }
    if (items.length > MAX_LISTED) { const li = document.createElement('li'); li.textContent = `and ${(items.length - MAX_LISTED).toLocaleString()} more`; ul.append(li); }
    out.push(h, ul);
  }
  $('changes-list').replaceChildren(...out);
}
/** Plain-language summary of the last check. */
function checkNote() {
  if (!lastCheck) return '';
  const { added, changed, removed } = lastCheck;
  const time = new Date(lastCheck.at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  const parts = [added && `${added} new`, changed && `${changed} changed`, removed && `${removed} removed`].filter(Boolean);
  return `Last checked at ${time}: ${parts.length ? parts.join(', ') : 'no changes'}.`;
}

// ---- Reading PDFs ----
/** Saves the index on this PC, with a notice if it takes a moment. */
const saveIndex = async () => {
  setWait('store', 'Saving the index on this PC…', undefined, { quick: true });
  try { return await call('save'); } finally { endWait('store'); }
};

/** @param {Entry[]} todo @param {number} g */
async function readAll(todo, g) {
  if (!todo.length) { await saveIndex(); showStatus(); return; }
  const st = reading = { done: 0, total: todo.length, bytes: 0, totalBytes: todo.reduce((s, e) => s + e.size, 0), start: performance.now() };
  const readers = Math.min(4, Math.max(1, (navigator.hardwareConcurrency || 2) - 1));
  let next = 0;
  let saved = performance.now(), pushed = performance.now();
  showStatus();
  await Promise.all(Array.from({ length: readers }, async () => {
    const w = newPdfWorker();
    while (next < todo.length && g === gen) {
      const e = todo[next++];
      await readOne(e, w, g);
      st.done++;
      st.bytes += e.size;
      showStatus();
      refreshSoon();
      if (performance.now() - saved > 120000) { saved = performance.now(); await saveIndex(); }
      if (performance.now() - pushed > 600000) { pushed = performance.now(); await pushIndex(); }
    }
    w.destroy();
  }));
  if (g !== gen) return;
  timed(`read ${todo.length} documents`, performance.now() - st.start);
  trail(`finished reading ${todo.length} documents`);
  reading = null;
  await saveIndex();
  showStatus();
  refreshSoon(true);
}

/** @param {Entry} e @param {any} w @param {number} g */
async function readOne(e, w, g) {
  const old = documents.get(e.path);
  /** @type {Doc} */
  const m = { id: old?.id ?? nextId++, path: e.path, name: e.name, title: '', size: e.size, modified: e.modified, pages: 0, empty: 0 };
  /** @type {string[]} */
  const pages = [];
  /** @type {Diag} */
  const diag = m.diag = { empty: [], ts: 'file name', sz: [0, 0], pr: [0, 0], bm: 0, hd: 0, rv: 0 };
  /** @type {string[]} Page numbers printed alone ("7", "Page 7", "- 7 -"), per page. */
  const bare = [];
  let task = null;
  try {
    task = pdfjs.getDocument({ data: await (await e.file()).arrayBuffer(), worker: w, ...DOC_OPTS });
    const doc = await task.promise;
    const info = /** @type {any} */ (await doc.getMetadata().catch(() => null))?.info;
    const [marks, dropped] = await sectionsOf(doc);
    m.sections = marks;
    diag.jk = dropped;
    m.detected = !m.sections.length;
    diag.bm = m.sections.length;
    m.printed = [];
    for (let p = 1; p <= doc.numPages && g === gen; p++) {
      const page = await doc.getPage(p);
      const tc = await page.getTextContent();
      const t = pageText(tc.items);
      if (p === 1) {
        const raw = titleOf(tc.items, info?.Title);
        m.title = cleanTitle(raw);
        if (m.title !== raw) diag.tr = 1;
        const hs = /** @type {any[]} */ (tc.items).filter((i) => i.str?.trim()).map((i) => Math.round(Math.hypot(i.transform[2], i.transform[3]))).sort((a, b) => a - b);
        diag.sz = [hs[Math.floor(hs.length / 10)] || 0, hs[hs.length - 1] || 0];
        const meta = typeof info?.Title === 'string' ? info.Title.trim().slice(0, 120) : '';
        diag.ts = !m.title ? 'file name' : m.title === meta ? 'metadata' : 'heading';
      }
      if (p <= 2 && !m.rev) {
        m.rev = revisionOf(t, e.name);
        if (m.rev && !diag.rl) diag.rl = edgeOf(t, /\b(?:rev|revision)\b|\b[A-Z0-9]{1,3}\s+\d+\s*\/\s*\d+/i) || 'x';
      }
      if (!diag.pp && /\b\d{1,4}\s*(?:of|\/)\s*\d{1,4}\b/i.test(t) && printedPage(t, doc.numPages)) diag.pp = edgeOf(t, /\b\d{1,4}\s*(?:of|\/)\s*\d{1,4}\b/i) || 'x';
      const of = printedPage(t, doc.numPages);
      m.printed.push(of);
      const alone = of ? '' : bareNumber(t) || edgeCount(t);
      bare.push(alone);
      if (alone && !diag.pp) diag.pp = edgeOf(t, BARE_PAGE) || 'x';
      if (m.detected && m.sections.length < 500) {
        const [found, junk] = headingsOf(tc.items);
        diag.jk = (diag.jk || 0) + junk;
        for (const [depth, title] of found) m.sections.push([p, depth, title]);
      }
      page.cleanup();
      if (t.trim().length < 20) { m.empty++; if (diag.empty.length < 40) diag.empty.push(p); }
      pages.push(t);
    }
  } catch (err) {
    m.error = /** @type {any} */ (err)?.name === 'PasswordException' ? 'password protected' : 'could not be read';
    diag.err = `${/** @type {any} */ (err)?.name || 'Error'}: ${String(/** @type {any} */ (err)?.message || '').slice(0, 100)}`;
  } finally {
    task?.destroy();
  }
  if (g !== gen) return;
  m.pages = pages.length;
  if (m.detected) { diag.hd = m.sections?.length || 0; diag.bm = 0; }
  diag.pr[0] = (m.printed || []).filter(Boolean).length;
  diag.rv = m.rev ? 1 : 0;
  if (!m.sections?.length) { delete m.sections; delete m.detected; }
  // Trust printed page numbers only when most pages show them with the same total.
  const totals = (m.printed || []).map((x) => x.split(' of ')[1]).filter(Boolean);
  const total = totals.sort((a, b) => totals.filter((t) => t === b).length - totals.filter((t) => t === a).length)[0];
  if (total && totals.filter((t) => t === total).length >= Math.max(2, m.pages / 2)) {
    m.printed = (m.printed || []).map((x) => (x.endsWith(` of ${total}`) ? x : ''));
    diag.pr[1] = 1;
  } else {
    // Numbers printed alone are trusted when they keep a steady offset from the PDF page: the most
    // common offset across the document, or the offset of a neighbouring page (numbering may restart
    // per chapter, and cover and front matter may be unnumbered).
    const offsets = bare.map((x, i) => (x ? Number(x) - (i + 1) : NaN));
    const found = offsets.filter((o) => !Number.isNaN(o));
    const best = found.sort((a, b) => found.filter((o) => o === b).length - found.filter((o) => o === a).length)[0];
    const near = (/** @type {number} */ i) => {
      for (let d = 1; d <= 3; d++) if (offsets[i - d] === offsets[i] || offsets[i + d] === offsets[i]) return true;
      return false;
    };
    const fits = bare.map((x, i) => (x && (offsets[i] === best || near(i)) ? x : ''));
    if (fits.filter(Boolean).length >= Math.max(3, m.pages / 3)) {
      m.printed = fits;
      diag.pr[1] = 1;
      diag.pi = 1;
    } else delete m.printed;
  }
  const kept = stripRepeats(pages);
  diag.edge = edgePatterns(pages);
  diag.rm = pages.reduce((n, t, i) => n + t.split('\n').length - kept[i].split('\n').length, 0);
  const diff = await call('add', { document: m, pages: kept });
  if (!m.error) batch.push({ path: m.path, status: old ? 'changed' : 'new', pages: m.pages, ...(old && { before: { size: old.size, modified: old.modified, pages: old.pages, title: old.title, rev: old.rev || '' }, after: { size: m.size, modified: m.modified, pages: m.pages, title: m.title, rev: m.rev || '' }, changedPages: diff?.changedPages ?? 0 }) });
  remember(m);
}

/**
 * A friendly name from the first page: the text set clearly larger than the rest (a heading),
 * skipping a short banner above it, else the PDF's own title if it looks like a real one,
 * else '' (the file name is used).
 * @param {any[]} items @param {unknown} meta
 */
function titleOf(items, meta) {
  const runs = items.filter((i) => i.str?.trim()).map((i) => ({ s: i.str.trim(), h: Math.round(Math.hypot(i.transform[2], i.transform[3])) }));
  const sizes = runs.map((r) => r.h).sort((a, b) => a - b);
  const typical = sizes[Math.floor(sizes.length / 10)] || 0; // body text: near the small end
  const groups = [...new Set(sizes)].filter((h) => h > typical * 1.25).sort((a, b) => b - a)
    .map((h) => runs.filter((r) => r.h === h).map((r) => r.s).join(' ').replace(/\s+/g, ' ').trim())
    .filter((t) => /\p{L}{2}/u.test(t) && !/^(confidential|restricted|proprietary)\b/i.test(t) && !NOT_TITLE.test(t));
  const words = (/** @type {string} */ t) => t.split(' ').length;
  const t = groups.length > 1 && words(groups[0]) <= 3 ? groups[1] : groups[0];
  if (t && t.length > 3) return t.slice(0, 120);
  const m = typeof meta === 'string' ? meta.trim() : '';
  return m.length > 3 && !/^(microsoft|untitled)|\.(docx?|pdf|xlsx?)$/i.test(m) && !NOT_TITLE.test(m) && !PATHLIKE.test(m) ? m.slice(0, 120) : '';
}

/** A revision or date field that the cover form puts on the same line as the title. */
const TITLE_FIELDS = /\s+(?:[-\u2013\u2014:|,]\s*)?(?:revision|rev\.?|issue|edition|date\s+of\s+(?:issue|revision)|revision\s+date|effective\s+date)\b.*$/i;

/** A title without trailing revision/date fields; '' when nothing meaningful is left. @param {string} t */
function cleanTitle(t) {
  const c = t.replace(TITLE_FIELDS, '').replace(/[\s\-\u2013\u2014:|,]+$/, '').trim();
  return /\p{L}{2}/u.test(c) && c.length > 3 ? c : '';
}

/** Words that head a page but do not name the document. */
const NOT_TITLE = /^(?:(?:table\s+of\s+)?contents?|index|list\s+of\s+(?:figures|tables|effective\s+pages)|record\s+of\s+revisions?|revision\s+(?:history|record)|page\s+\d+)\s*$/i;
/** A file path left in the PDF's title by the program that made it. */
const PATHLIKE = /^(?:[A-Za-z]:[\\/]|\\\\|\/|~\/)|[\\/][^\\/]+\.\w{2,5}$/;

/**
 * The document's bookmarks as [page, depth, title], in page order (up to 500), and how many
 * were dropped because they are not headings (a bare number, a bracketed label like "[NOTE]").
 * @param {any} doc @returns {Promise<[any[][], number]>}
 */
async function sectionsOf(doc) {
  /** @type {any[][]} */
  const out = [];
  let dropped = 0;
  /** @param {any[]} items @param {number} depth */
  const walk = async (items, depth) => {
    for (const it of items || []) {
      if (out.length >= 500) return;
      try {
        const dest = typeof it.dest === 'string' ? await doc.getDestination(it.dest) : it.dest;
        const ref = Array.isArray(dest) ? dest[0] : null;
        const page = ref === null ? 0 : typeof ref === 'number' ? ref + 1 : (await doc.getPageIndex(ref)) + 1;
        const title = String(it.title || '').trim().replace(/\s+/g, ' ');
        if (page && title) { if (junkHeading(title)) dropped++; else out.push([page, depth, title]); }
      } catch { /* bookmark without a usable page */ }
      if (depth < 3) await walk(it.items, depth + 1);
    }
  };
  await walk(await doc.getOutline().catch(() => null), 0);
  return [out.sort((a, b) => a[0] - b[0]), dropped];
}

/** A "heading" that is only a number or a bracketed label such as "[NOTE]". @param {string} t */
const junkHeading = (t) => /^[\d\s.()\-\u2013]*$/.test(t) || /^[[(][^\])]{1,30}[\])]:?$/.test(t) || !/\p{L}/u.test(t);

/** A page number or fraction at the very end of one of the first or last two lines ("CODE B 1/5", "Page 3 of 9"). @param {string} text */
function edgeCount(text) {
  const lines = text.split('\n').map((l) => l.trim()).filter(Boolean);
  for (const l of [...lines.slice(-2).reverse(), ...lines.slice(0, 2)]) {
    const m = l.match(/(?:\bpage\s*)?\b(\d{1,4})\s*(?:of|\/)\s*(\d{1,4})$/i);
    if (m && Number(m[1]) >= 1 && Number(m[1]) <= Number(m[2])) return String(Number(m[1]));
  }
  return '';
}

/**
 * Numbered headings on a page ("3.4 Removal") set larger than its body text, as [depth, title].
 * Used for documents without bookmarks. A number set alone on its line ("3.") is joined with the
 * heading text on the next line; other numbers and bracketed labels are left out, and counted.
 * @param {any[]} items @returns {[[number, string][], number]}
 */
function headingsOf(items) {
  /** @type {Map<number, {h: number, t: string}>} */
  const lines = new Map();
  /** @type {Map<number, number>} */
  const chars = new Map();
  for (const it of items) {
    if (!it.str?.trim()) continue;
    const h = Math.round(Math.hypot(it.transform[2], it.transform[3]));
    chars.set(h, (chars.get(h) || 0) + it.str.length);
    const y = Math.round(it.transform[5] / 2);
    const l = lines.get(y) || { h: 0, t: '' };
    l.h = Math.max(l.h, h);
    l.t += `${l.t ? ' ' : ''}${it.str.trim()}`;
    lines.set(y, l);
  }
  const body = [...chars].sort((a, b) => b[1] - a[1])[0]?.[0] || 0;
  /** @type {[number, string][]} */
  const out = [];
  let junk = 0;
  const rows = [...lines].sort((a, b) => b[0] - a[0]).map((r) => r[1]).filter((l) => l.h >= body * 1.15);
  for (let i = 0; i < rows.length; i++) {
    let text = rows[i].t;
    if (/^\d{1,2}(?:\.\d{1,2}){0,3}\.?$/.test(text) && rows[i + 1]) text += ` ${rows[++i].t}`;
    const h = headingLine(text);
    if (h) out.push(h);
    else if (junkHeading(text)) junk++;
  }
  return [out, junk];
}

/**
 * Reads one line as a heading, as [depth, title]: "3.4 Removal", "3. Removal", or a keyword form
 * such as "Chapter 3: Removal", "Section 2 - Removal", "Appendix B Data". Else null.
 * @param {string} text @returns {[number, string] | null}
 */
function headingLine(text) {
  const t = text.replace(/\s+/g, ' ').trim();
  const title = "(\\p{Lu}[\\p{L}\\p{N} ,&/()'-]{2,80})";
  const num = t.match(new RegExp(`^((\\d{1,2})(\\.\\d{1,2}){0,3})\\.?\\s+${title}$`, 'u'));
  if (num) return [num[1].split('.').length - 1, `${num[1]} ${num[4].trim()}`];
  const word = t.match(new RegExp(`^((?:chapter|section|part|appendix|annex)\\s+(?:\\d{1,2}|[A-Z]|[IVXL]{1,5}))\\s*[:.\\u2013\\u2014-]?\\s*${title}?$`, 'iu'));
  if (word) return [0, `${word[1]}${word[2] ? ` ${word[2].trim()}` : ''}`];
  return null;
}

/**
 * The revision, from the footer ("<document number> B 1/5") or a "Revision"/"Version" label.
 * @param {string} text @param {string} file
 */
function revisionOf(text, file) {
  const code = file.replace(/\.pdf$/i, '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const foot = text.match(new RegExp(`${code}\\s+([A-Z0-9]{1,3})\\s+\\d+\\s*/\\s*\\d+`));
  // Values are capitals/digits only, so "revision is ..." in a sentence is not read as a revision.
  const value = '([A-Z]{1,2}\\d{0,2}|\\d{1,3}(?:\\.\\d{1,2})?)\\b';
  const rev = '(?:[Rr]ev(?:ision)?|REV(?:ISION)?)\\b\\.?';
  const label = text.match(new RegExp(`${rev}\\s*(?:[Nn]o\\.?|[Nn]umber|[Ll]evel|[Ll]etter)?\\s*[:.]?\\s*${value}`)) ||
    text.match(new RegExp(`\\b(?:[Vv]ersion|VERSION|[Ii]ssue|ISSUE|[Ee]dition|EDITION|[Aa]mendment|AMENDMENT)\\s*(?:[Nn]o\\.?|[Nn]umber)?\\s*[:.]?\\s*${value}`));
  return (foot?.[1] || label?.[1] || '').toUpperCase();
}

/**
 * The page number printed on the page ("3 of 10", "3/10"), if it fits the document's length.
 * @param {string} text @param {number} pages
 */
function printedPage(text, pages) {
  const ends = `${text.slice(0, 300)}\n${text.slice(-400)}`;
  for (const m of ends.matchAll(/\b(?:page\s*)?(\d{1,4})\s*(?:of|\/)\s*(\d{1,4})\b/gi)) {
    const x = Number(m[1]), y = Number(m[2]);
    if (x >= 1 && x <= y && Math.abs(y - pages) <= Math.max(5, pages * 0.2)) return `${x} of ${y}`;
  }
  return '';
}

/** A line that is only a page number: "7", "Page 7", "- 7 -". */
const BARE_PAGE = /^[ \t]*(?:(?:page|pg\.?|p\.?)[ \t]*)?[-\u2013\u2014][ \t]*\d{1,4}[ \t]*[-\u2013\u2014]?[ \t]*$|^[ \t]*(?:(?:page|pg\.?|p\.?)[ \t]*)?\d{1,4}[ \t]*$/im;

/**
 * A page number printed alone on one of the first or last two lines of the page, else ''.
 * @param {string} text
 */
function bareNumber(text) {
  const lines = text.split('\n').map((l) => l.trim()).filter(Boolean);
  for (const l of [...lines.slice(-2).reverse(), ...lines.slice(0, 2)]) {
    const m = l.match(/^(?:(?:page|pg\.?|p\.?)\s*)?[-\u2013\u2014]?\s*(\d{1,4})\s*[-\u2013\u2014]?$/i);
    if (m && Number(m[1]) > 0) return String(Number(m[1]));
  }
  return '';
}

/**
 * Drops lines that repeat across many pages of one document while sitting at the top or bottom of
 * the page: running headers, footers, banners and legal notices. Digits, case and punctuation are
 * ignored when comparing, so "page 3" and "page 4" count as the same line. The first 5 lines at
 * each edge qualify on their own; a longer wrapped notice is followed up to 15 lines in as long as
 * the lines stay repeated, and a line that is only a piece of a repeated notice (wrapped
 * differently on another page) goes too. Revision and page numbers are read from the full text
 * before this runs.
 * @param {string[]} pages @returns {string[]}
 */
function stripRepeats(pages) {
  const EDGE = 5, REACH = 15;
  const key = (/** @type {string} */ l) => l.toLowerCase().replace(/\d+/g, '#').replace(/[^\p{L}\p{N}#]/gu, '');
  const split = pages.map((t) => t.split('\n'));
  /** The line numbers from the top (dir 1) or bottom (dir -1) that are in reach, nearest first. */
  const reach = (/** @type {string[]} */ lines, /** @type {number} */ dir) => {
    const out = [];
    for (let i = dir > 0 ? 0 : lines.length - 1; i >= 0 && i < lines.length && out.length < REACH; i += dir) if (key(lines[i])) out.push(i);
    return out;
  };
  const zones = split.map((lines) => [reach(lines, 1), reach(lines, -1)]);
  /** @type {Map<string, number>} */
  const seen = new Map();
  split.forEach((lines, p) => {
    for (const k of new Set(zones[p].flat().map((i) => key(lines[i])))) seen.set(k, (seen.get(k) || 0) + 1);
  });
  const need = Math.max(2, Math.ceil(pages.length * 0.3));
  /** Walks one edge; returns the lines to drop. @param {string[]} lines @param {number[]} order @param {(k: string) => boolean} isRepeat */
  const walk = (lines, order, isRepeat) => {
    /** @type {number[]} */
    const out = [];
    let last = -3;
    for (let n = 0; n < order.length; n++) {
      if (n >= EDGE && n - last > 2) break;
      if (isRepeat(key(lines[order[n]]))) { out.push(order[n]); last = n; }
    }
    return out;
  };
  const exact = (/** @type {string} */ k) => (seen.get(k) || 0) >= need;
  // Pieces of repeated notices, to recognise the same notice wrapped differently on another page.
  const blobs = new Set();
  split.forEach((lines, p) => {
    for (const order of zones[p]) {
      const run = walk(lines, order, exact).sort((a, b) => a - b).map((i) => key(lines[i])).join('');
      if (run.length >= 12 && blobs.size < 20) blobs.add(run);
    }
  });
  const piece = (/** @type {string} */ k) => exact(k) || (k.length >= 12 && [...blobs].some((b) => b.includes(k)));
  return split.map((lines, p) => {
    const drop = new Set(zones[p].flatMap((order) => walk(lines, order, piece)));
    return lines.filter((_, i) => !drop.has(i)).join('\n');
  });
}

/** Page text, with spaces where the PDF leaves gaps and line breaks where lines end. @param {any[]} items */
function pageText(items) {
  let out = '';
  /** @type {any} */ let prev = null;
  for (const it of items) {
    if (!('str' in it)) continue;
    if (prev && !prev.hasEOL && out && !/\s$/.test(out) && !/^\s/.test(it.str)) {
      const h = Math.hypot(it.transform[2], it.transform[3]) || 10;
      const gap = it.transform[4] - (prev.transform[4] + prev.width);
      if (Math.abs(it.transform[5] - prev.transform[5]) > h / 2 || gap > h * 0.15) out += ' ';
    }
    out += it.str + (it.hasEOL ? '\n' : '');
    prev = it;
  }
  return cleanText(out);
}

// ---- Field filters: "rev:M doc:0042 folder:Library type:GD page:10-20 modified:2026-03" ----
/** @typedef {{key: string, value: string, raw: string}} Filter */
const FILTER_KEYS = ['rev', 'doc', 'folder', 'type', 'page', 'modified', 'group', 'has'];
const FILTER_NAMES = { rev: 'Rev', doc: 'Document', folder: 'Folder', type: 'Type', page: 'Page', modified: 'Modified', group: 'Group', has: 'Contains' };
/** Filters about a page's content, applied by the index worker. */
const CONTENT_KEYS = ['group', 'has'];

/** Splits typed text into the words to search and the field filters in it. @param {string} q @returns {{text: string, filters: Filter[]}} */
function parseFilters(q) {
  /** @type {Filter[]} */
  const filters = [];
  const text = q.replace(/(^|\s)(rev|doc|folder|type|page|modified|group|has):("[^"]*"|\S*)/gi, (all, lead, key, v) => {
    const value = v.replace(/^"|"$/g, '').trim();
    if (value) filters.push({ key: key.toLowerCase(), value, raw: all.trim() });
    return lead;
  });
  return { text, filters };
}

/** The start and end (ms) of a date typed as 2026, 2026-03 or 2026-03-15, or null. @param {string} d @returns {[number, number]|null} */
function periodOf(d) {
  const m = d.match(/^(\d{4})(?:-(\d{1,2})(?:-(\d{1,2}))?)?$/);
  if (!m) return null;
  const y = +m[1], mo = m[2] ? +m[2] - 1 : 0, day = m[3] ? +m[3] : 1;
  const start = new Date(y, mo, day);
  const end = m[3] ? new Date(y, mo, day + 1) : m[2] ? new Date(y, mo + 1, 1) : new Date(y + 1, 0, 1);
  return [start.getTime(), end.getTime()];
}

const squash = (/** @type {string} */ x) => x.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');

/** Whether a document passes the filters about the document (page filters are applied to pages). @param {Doc} m @param {Filter[]} filters */
function passes(m, filters) {
  /** @type {Map<string, Filter[]>} */
  const byKey = new Map();
  for (const f of filters) if (f.key !== 'page' && !CONTENT_KEYS.includes(f.key)) byKey.set(f.key, [...(byKey.get(f.key) || []), f]);
  return [...byKey].every(([key, list]) => list.some((f) => {
    const v = f.value.toLowerCase();
    if (key === 'rev') return revOf(m).toLowerCase() === v.replace(/^rev\s*/, '');
    if (key === 'doc') return squash(m.name.replace(/\.pdf$/i, '')).includes(squash(v));
    if (key === 'folder') return locationOf(m.path).slice(0, -1).join('/').toLowerCase().includes(v);
    if (key === 'type') return typeOf(m).toLowerCase() === v || typeName(typeOf(m)).toLowerCase() === v;
    const op = v[0] === '>' || v[0] === '<' ? v[0] : '';
    const per = periodOf(op ? v.slice(1) : v);
    if (!per) return false;
    return op === '>' ? m.modified >= per[0] : op === '<' ? m.modified < per[0] : m.modified >= per[0] && m.modified < per[1];
  }));
}

/** Whether a page number passes the page filters ("26" or "10-20"). @param {number} n @param {Filter[]} filters */
function pagePasses(n, filters) {
  const list = filters.filter((f) => f.key === 'page');
  return !list.length || list.some((f) => {
    const m = f.value.match(/^(\d+)(?:\s*-\s*(\d+))?$/);
    return !!m && n >= +m[1] && n <= +(m[2] || m[1]);
  });
}

/** Shows each filter in the search box as a chip that removes it. @param {Filter[]} filters */
function showChips(filters) {
  const bar = $('filters');
  bar.replaceChildren();
  for (const f of filters) {
    const b = document.createElement('button');
    b.className = 'chip';
    b.setAttribute('aria-label', `Remove filter ${FILTER_NAMES[/** @type {'rev'} */ (f.key)]} ${f.value}`);
    const k = document.createElement('b');
    k.textContent = FILTER_NAMES[/** @type {'rev'} */ (f.key)];
    b.append(k, ` ${f.value} `, Object.assign(document.createElement('span'), { className: 'x', textContent: '✕', ariaHidden: 'true' }));
    b.onclick = () => { const q = $('q'); q.value = q.value.replace(f.raw, '').replace(/\s+/g, ' ').trim(); q.focus(); runSearch(); };
    bar.append(b);
  }
}

/** The group and part filters as the index worker takes them, or null. @param {Filter[]} filters */
function contentFilter(filters) {
  const g = filters.filter((f) => f.key === 'group').map((f) => f.value);
  const part = filters.some((f) => f.key === 'has' && /^part/i.test(f.value));
  return g.length || part ? { groups: g, part } : null;
}

/** Documents whose page groups are already worked out, so progress shows only the first time. @type {Set<number>} */
const flagged = new Set();
/** Works out group flags for documents, a few at a time, with progress in the footer. @param {number[]} ids */
async function prepareGroups(ids) {
  const todo = ids.filter((id) => !flagged.has(id));
  for (let i = 0; i < todo.length; i += 20) {
    $('progress').textContent = `Finding groups in documents: ${i.toLocaleString()} of ${todo.length.toLocaleString()}`;
    await call('prepare', { ids: todo.slice(i, i + 20) });
    for (const id of todo.slice(i, i + 20)) flagged.add(id);
  }
  if (todo.length) showStatus();
}

/** Results for filters with no search words: the matching documents (or pages, with a page filter), by name. @param {Filter[]} filters @returns {Results|null} */
function filterOnly(filters) {
  const all = [...documents.values()].filter((m) => !m.error && passes(m, filters));
  const docs = all.filter((m) => inScope(m)).sort((a, b) => a.name.localeCompare(b.name)).slice(0, 100);
  const asked = filters.some((f) => f.key === 'page');
  /** @type {Hit[]} */
  const hits = [];
  for (const m of docs) {
    let n = 0;
    for (let p = 1; p <= m.pages && n < 5; p++) if (asked ? pagePasses(p, filters) : p === 1) { hits.push({ id: m.id * PAGE_ID + p, tier: 3, terms: [] }); n++; }
  }
  return hits.length ? { hits, snippets: {}, pq: { slots: [], words: [], phrase: '' }, total: hits.length, matched: all.map((m) => m.id) } : null;
}

/** Suggested values for a filter field, from the documents. @param {string} key @returns {[string, string][]} value and what it means */
function valuesFor(key) {
  /** @type {Map<string, string>} */
  const out = new Map();
  const docs = [...documents.values()].filter((m) => inScope(m));
  const quote = (/** @type {string} */ v) => (/\s/.test(v) ? `"${v}"` : v);
  if (key === 'rev') for (const m of docs) { const r = revOf(m); if (r) out.set(r, ''); }
  else if (key === 'type') for (const m of docs) { const t = typeOf(m); if (t) out.set(t, typeName(t) === t ? '' : typeName(t)); }
  else if (key === 'folder') for (const m of docs) { const d = locationOf(m.path).slice(0, -1); for (let i = 1; i <= Math.min(2, d.length); i++) out.set(quote(d.slice(0, i).join('/')), ''); }
  else if (key === 'group') for (const g of groupDefs) out.set(/\s/.test(g.name) ? `"${g.name}"` : g.name, '');
  else if (key === 'has') out.set('part', 'a part number');
  else if (key === 'page') { out.set('1', 'one page'); out.set('10-20', 'a range'); }
  else if (key === 'modified') {
    const y = new Date().getFullYear();
    out.set(String(y), 'this year'); out.set(String(y - 1), 'last year'); out.set(`>${y - 1}`, `since the start of ${y - 1}`); out.set(`<${y - 1}`, `before ${y - 1}`);
  } else if (key === 'doc') out.set('', 'part of the file name, e.g. 0042');
  return [...out].sort((a, b) => a[0].localeCompare(b[0], undefined, { numeric: true })).slice(0, 12);
}
const FILTER_HINTS = { rev: 'revision', doc: 'document number', folder: 'folder', type: 'document type', page: 'page number', modified: 'date modified', group: groupDefs.length ? 'group of pages' : 'group of pages (set in Settings)', has: 'part number' };

/** The filter field being typed at the end of the search box, with the part of its value typed so far. */
const typingFilter = () => $('q').value.match(/(?:^|\s)(rev|doc|folder|type|page|modified|group|has):("?[^"\s]*)$/i);

/**
 * Opens a pop-up menu under its button, left edges aligned, kept inside the window.
 * @param {HTMLElement} pop @param {HTMLElement} button
 */
function placePop(pop, button) {
  pop.style.left = '0px';
  const room = /** @type {HTMLElement} */ (pop.offsetParent)?.clientWidth ?? innerWidth;
  pop.style.left = `${Math.max(16, Math.min(button.offsetLeft, room - pop.offsetWidth - 16))}px`;
  pop.style.top = `${button.offsetTop + button.offsetHeight + 4}px`;
}
addEventListener('resize', () => {
  if (!$('filter-pop').hidden) placePop($('filter-pop'), $('addfilter'));
  if (!$('scope-pop').hidden) placePop($('scope-pop'), $('scope'));
});

/** Lists filter fields, or the values of the field being typed. @param {boolean} [fields] */
function showFilterPop(fields = false) {
  const pop = $('filter-pop');
  const typing = fields ? null : typingFilter();
  pop.replaceChildren();
  const add = (/** @type {string} */ head, /** @type {string} */ note, /** @type {() => void} */ act) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'item';
    b.append(Object.assign(document.createElement('code'), { textContent: head }), Object.assign(document.createElement('span'), { className: 'note', textContent: note }));
    b.onclick = act;
    pop.append(b);
  };
  if (typing) {
    const key = typing[1].toLowerCase(), part = typing[2].replace(/^"/, '').toLowerCase();
    const list = valuesFor(key).filter(([v]) => v.replace(/^[<>"]/, '').toLowerCase().startsWith(part));
    if (!list.length) { pop.hidden = true; return; }
    pop.append(Object.assign(document.createElement('h2'), { textContent: `${FILTER_NAMES[/** @type {'rev'} */ (key)]}` }));
    for (const [v, note] of list) {
      if (v) add(v, note, () => { $('q').value = $('q').value.replace(/(:)"?[^"\s]*$/, (/** @type {string} */ _, /** @type {string} */ c) => `${c}${v} `); closeFilterPop(false); $('q').focus(); runSearch(); });
      else pop.append(Object.assign(document.createElement('p'), { className: 'hint', textContent: note }));
    }
  } else {
    pop.append(Object.assign(document.createElement('h2'), { textContent: 'Filter by' }));
    for (const k of FILTER_KEYS) add(`${k}:`, FILTER_HINTS[/** @type {'rev'} */ (k)], () => {
      const q = $('q'); q.value = `${q.value}${q.value && !/\s$/.test(q.value) ? ' ' : ''}${k}:`; q.focus(); showFilterPop();
    });
  }
  pop.hidden = false;
  placePop(pop, $('addfilter'));
  $('addfilter').setAttribute('aria-expanded', 'true');
}
/** @param {boolean} [focus] */
function closeFilterPop(focus = true) { $('filter-pop').hidden = true; $('addfilter').setAttribute('aria-expanded', 'false'); if (focus) $('q').focus(); }
$('addfilter').onclick = () => ($('filter-pop').hidden ? showFilterPop(true) : closeFilterPop(false));
$('q').addEventListener('input', () => { if (typingFilter()) showFilterPop(); else if (!$('filter-pop').hidden) closeFilterPop(false); });
$('filter-pop').addEventListener('keydown', (/** @type {KeyboardEvent} */ e) => {
  const items = [...$('filter-pop').querySelectorAll('button')];
  const i = items.indexOf(/** @type {any} */ (document.activeElement));
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); items[(i + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length]?.focus(); }
  else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeFilterPop(); }
});
$('q').addEventListener('keydown', (/** @type {KeyboardEvent} */ e) => {
  if (e.key === 'ArrowDown' && !$('filter-pop').hidden) { e.preventDefault(); e.stopImmediatePropagation(); $('filter-pop').querySelector('button')?.focus(); }
  else if (e.key === 'Escape' && !$('filter-pop').hidden) { e.preventDefault(); e.stopImmediatePropagation(); closeFilterPop(false); }
}, true);

// ---- Search and results ----
let busy = false, again = false, lastRefresh = 0;
async function runSearch(keepId = 0) {
  if (busy) { again = true; return; }
  busy = true;
  do {
    again = false;
    if (scope && !sourceIds().includes(scope.src)) setScope(null);
    const { text: q, filters } = parseFilters($('q').value);
    showChips(filters);
    const t0 = performance.now();
    const pf = contentFilter(filters);
    const byFilter = filters.some((f) => f.key !== 'page' && !CONTENT_KEYS.includes(f.key));
    const ids = (/** @type {(m: Doc) => boolean} */ keep) => [...documents.values()].filter(keep).map((m) => m.id);
    if (pf) await prepareGroups(ids((m) => !m.error && inScope(m) && passes(m, filters)));
    const r = !q.trim() && pf ? await call('groupPages', { pf, docs: ids((m) => !m.error && inScope(m) && passes(m, filters)) }) : !q.trim() && filters.length ? filterOnly(filters) : q.trim() ? await call('search', {
      q,
      docs: byFilter ? ids((m) => passes(m, filters)) : undefined,
      scoped: scope ? ids((m) => inScope(m)) : undefined,
      pf,
    }) : null;
    if (r && filters.some((f) => f.key === 'page')) { r.hits = r.hits.filter((/** @type {Hit} */ h) => pagePasses(pageOf(h.id), filters)); r.total = r.hits.length; }
    if (r) { timed('search', performance.now() - t0); trail(`search, ${r.total} matching pages`); }
    if (again) continue;
    const keep = keepId && r?.hits.findIndex((/** @type {Hit} */ h) => h.id === keepId);
    res = r;
    if (!$('scope-pop').hidden) fillScope(true);
    if (!keepId) { expanded.clear(); copies.clear(); }
    render(keep && keep > 0 ? keepId : 0);
  } while (again);
  busy = false;
}

/** While reading, update the results now and then so new documents show up. @param {boolean} [now] */
function refreshSoon(now = false) {
  if (!$('q').value.trim() || (!now && performance.now() - lastRefresh < 3000)) return;
  lastRefresh = performance.now();
  runSearch(opts[selected]?.hit?.id || -1);
}

/** @param {HTMLElement} el @param {{h: string, hm: number[][], t: string, m: number[][]}|undefined} s */
function fillSnippet(el, s) {
  if (!s) { el.textContent = ''; return; }
  /** @param {HTMLElement} to @param {string} t @param {number[][]} m */
  const put = (to, t, m) => {
    let at = 0;
    for (const [a, b] of m) {
      to.append(t.slice(at, a));
      const mk = document.createElement('mark');
      mk.textContent = t.slice(a, b);
      to.append(mk);
      at = b;
    }
    to.append(t.slice(at));
  };
  if (s.h) {
    const h = document.createElement('strong');
    h.className = 'sh';
    put(h, s.h, s.hm);
    el.append(h);
  }
  const body = document.createElement('span');
  body.className = 'sb';
  put(body, s.t, s.m);
  el.append(body);
}

/** True when the results differ in match type, so the label tells them apart. */
function mixedTiers() {
  const hits = res?.hits;
  return !!hits && hits.some((x) => x.tier !== hits[0].tier);
}

/** @param {Hit} h */
function optEl(h) {
  const el = document.createElement('div');
  el.className = 'opt';
  el.setAttribute('role', 'option');
  el.id = `r${h.id}`;
  const n = pageOf(h.id);
  const m = byId.get(documentOf(h.id));
  const printed = m?.printed?.[n - 1];
  const pg = document.createElement('span');
  pg.className = 'p';
  pg.textContent = `p. ${n}`;
  if (printed && parseInt(printed, 10) !== n) pg.title = `Printed page ${printed}`, pg.textContent += ` (${printed})`;
  const sec = sectionAt(m?.sections, n);
  const section = `${sec ? `${m?.detected ? '≈ ' : ''}${sec}` : ''}${h.tier < (res?.hits[0]?.tier ?? 0) ? `${sec ? ' · ' : ''}${['', 'some words', 'all words'][h.tier]}` : ''}`;
  const sc = document.createElement('span');
  sc.className = 's';
  sc.textContent = section;
  sc.title = section;
  const sn = document.createElement('div');
  sn.className = 'sn';
  fillSnippet(sn, res?.snippets[h.id]);
  el.append(pg, ...(section ? [sc] : []), sn);
  const i = opts.length;
  opts.push({ el, hit: h });
  el.onclick = () => { askNext(); select(i); $('q').focus(); };
  el.ondblclick = () => openHit(h);
  return el;
}

/** @param {Doc|undefined} m @param {string} [label] */
function groupEl(m, label) {
  const g = document.createElement('div');
  g.className = 'group';
  g.setAttribute('role', 'group');
  if (label) {
    g.classList.add('top');
    const l = document.createElement('div');
    l.className = 'label';
    l.setAttribute('aria-hidden', 'true');
    l.textContent = label;
    g.append(l);
  }
  const head = document.createElement('div');
  head.className = 'gh';
  head.setAttribute('aria-hidden', 'true'); // the group's aria-label carries the same text; a listbox may only hold options
  const h2 = document.createElement('h2');
  h2.textContent = m ? display(m) : 'Document';
  head.append(h2);
  const rev = m && revOf(m);
  if (rev) head.append(Object.assign(document.createElement('span'), { className: 'rev', textContent: `Rev ${rev}` }));
  const spoken = [h2.textContent, rev && `Rev ${rev}`].filter(Boolean).join(', ');
  g.append(head);
  if (m) {
    g.dataset.path = m.path;
    const loc = shownPath(m.path).replace(/\.pdf$/i, '');
    const l = document.createElement('div');
    l.className = 'loc';
    l.setAttribute('aria-hidden', 'true');
    l.textContent = loc;
    l.title = locationOf(m.path).join(' › ');
    g.append(l);
  }
  g.setAttribute('aria-label', [spoken, m && shownPath(m.path).replace(/\.pdf$/i, '')].filter(Boolean).join(', '));
  return g;
}

/** @param {number} [keepId] */
/** @type {'best'|'newest'|'name'} */
let sortBy = (() => { const v = (() => { try { return localStorage.getItem('sortBy'); } catch { return null; } })(); return v === 'newest' || v === 'name' ? v : 'best'; })();

/** Orders whole documents by date or name; pages keep their order inside a document. @param {Hit[]} hits */
function sorted(hits) {
  if (sortBy === 'best') return hits;
  const first = new Map(); // document -> its pages, in the order they were found
  for (const h of hits) { const id = documentOf(h.id); if (!first.has(id)) first.set(id, []); first.get(id).push(h); }
  const doc = (/** @type {number} */ id) => byId.get(id);
  const ids = [...first.keys()].sort(sortBy === 'newest'
    ? (x, y) => (doc(y)?.modified || 0) - (doc(x)?.modified || 0)
    : (x, y) => {
      const dx = doc(x), dy = doc(y);
      return (dx ? display(dx) : '').localeCompare(dy ? display(dy) : '', undefined, { numeric: true, sensitivity: 'base' });
    });
  return ids.flatMap((id) => first.get(id));
}

function render(keepId = 0) {
  renderStart();
  const box = $('results');
  box.replaceChildren();
  box.dataset.q = res ? $('q').value : '';
  opts = [];
  $('q').setAttribute('aria-expanded', String(!!res?.hits.length));
  $('empty').textContent = res && !res.hits.length ? `No results for “${$('q').value.trim()}”${scope ? ` in ${scopeName()}` : ''}.` : '';
  renderTips();
  renderParts();
  $('sortbar').hidden = !res?.hits.length;
  $('sort').value = sortBy;
  if (!res?.hits.length) { selected = 0; $('types').replaceChildren(); showStatus(); preview(); return; }
  const hits = sorted(typeButtons(res.hits));
  /** @type {Map<number, Hit[]>} */
  const groups = new Map();
  for (const h of hits) {
    const id = documentOf(h.id);
    if (!groups.has(id)) groups.set(id, []);
    groups.get(id)?.push(h);
  }
  const top = hits[0];
  const tg = groupEl(byId.get(documentOf(top.id)), sortBy === 'best' ? 'Top Hit' : sortBy === 'newest' ? 'Newest' : 'First by name');
  tg.append(optEl(top));
  box.append(tg);
  /** @type {number[]} */
  const need = res.snippets[top.id] ? [] : [top.id];
  // Copies of one document (same file name in another folder or revision) are folded under the first one found.
  /** @type {Map<string, number[]>} */
  const byKey = new Map([[copyKey(byId.get(documentOf(top.id)) || /** @type {Doc} */ ({ name: '' })), [documentOf(top.id)]]]);
  for (const mid of groups.keys()) {
    const k = copyKey(byId.get(mid) || /** @type {Doc} */ ({ name: '' }));
    const list = byKey.get(k);
    if (!list) byKey.set(k, [mid]); else if (!list.includes(mid)) list.push(mid);
  }
  /** @param {number} mid @param {Hit[]} rest @param {HTMLElement} g */
  const addPages = (mid, rest, g) => {
    const all = expanded.has(mid);
    for (const h of all ? rest : rest.slice(0, PAGES_SHOWN)) {
      g.append(optEl(h));
      if (!res?.snippets[h.id]) need.push(h.id);
    }
    if (rest.length > PAGES_SHOWN && !all) {
      const more = document.createElement('div');
      more.className = 'opt more';
      more.setAttribute('role', 'option');
      more.id = `m${mid}`;
      more.textContent = `Show ${rest.length - PAGES_SHOWN} more pages`;
      const i = opts.length;
      opts.push({ el: more, more: mid });
      more.onclick = () => { select(i); expand(mid); $('q').focus(); };
      g.append(more);
    }
  };
  /** The line under a document that names its other copies. @param {string} key @param {HTMLElement} g */
  const addCopies = (key, g) => {
    const others = (byKey.get(key) || []).slice(1);
    if (!others.length || copies.has(key)) return;
    const el = document.createElement('div');
    el.className = 'opt also';
    el.setAttribute('role', 'option');
    el.id = `c${others[0]}`;
    const where = others.map((o) => {
      const d = byId.get(o);
      return d ? [locationOf(d.path).slice(0, -1).join(' › '), revOf(d) && `Rev ${revOf(d)}`].filter(Boolean).join(' · ') : '';
    }).join('; ');
    const pages = others.reduce((n, o) => n + (groups.get(o)?.length || 0), 0);
    el.textContent = `Also in ${where} (${pages} matching page${pages === 1 ? '' : 's'})`;
    const i = opts.length;
    opts.push({ el, copies: key });
    el.onclick = () => { select(i); showCopies(key); $('q').focus(); };
    g.append(el);
  };
  const topKey = copyKey(byId.get(documentOf(top.id)) || /** @type {Doc} */ ({ name: '' }));
  let topLine = true;
  let shown = 0;
  for (const [mid, hs] of groups) {
    const d = byId.get(mid);
    const key = d ? copyKey(d) : '';
    const list = byKey.get(key) || [mid];
    if (list[0] !== mid && !copies.has(key)) continue; // a copy, folded under the first
    const rest = hs.filter((h) => h !== top);
    if (!rest.length) continue;
    if (++shown > 40) break;
    const g = groupEl(d);
    addPages(mid, rest, g);
    if (list[0] === mid) { addCopies(key, g); if (key === topKey) topLine = false; }
    box.append(g);
  }
  if (topLine && byKey.get(topKey)) addCopies(topKey, tg);
  if (need.length) loadSnippets(need);
  const k = keepId ? opts.findIndex((o) => o.hit?.id === keepId) : -1;
  select(k >= 0 ? k : 0, k >= 0);
  showStatus();
}

/**
 * Buttons to narrow results to one document type, with how many documents of each matched.
 * Returns the hits for the chosen type.
 * @param {Hit[]} hits
 */
function typeButtons(hits) {
  /** @type {Map<string, Set<number>>} */
  const types = new Map();
  for (const h of hits) {
    const m = byId.get(documentOf(h.id));
    const t = m ? typeOf(m) : '';
    if (!types.has(t)) types.set(t, new Set());
    types.get(t)?.add(documentOf(h.id));
  }
  if (!types.has(typeFilter)) typeFilter = '*';
  const bar = $('types');
  bar.replaceChildren();
  if (types.size > 1) {
    const all = new Set(hits.map((h) => documentOf(h.id))).size;
    for (const [t, n] of [['*', all], ...[...types].sort((a, b) => b[1].size - a[1].size).map(([t, ms]) => [t, ms.size])]) {
      const b = document.createElement('button');
      b.textContent = `${t === '*' ? 'All' : t ? typeName(String(t)) : 'Other'} ${n}`;
      b.setAttribute('aria-pressed', String(t === typeFilter));
      b.dataset.type = String(t);
      b.onclick = () => { typeFilter = String(t); render(); $('q').focus(); };
      bar.append(b);
    }
  }
  return typeFilter === '*' ? hits : hits.filter((h) => { const m = byId.get(documentOf(h.id)); return (m ? typeOf(m) : '') === typeFilter; });
}

/** @param {number[]} ids */
async function loadSnippets(ids) {
  const r = res;
  if (!r) return;
  const byHit = new Map(r.hits.map((h) => [h.id, h]));
  const got = await call('snippets', { q: parseFilters($('q').value).text, hits: ids.map((id) => ({ id, terms: byHit.get(id)?.terms || [] })) });
  if (r !== res) return;
  Object.assign(r.snippets, got);
  for (const o of opts) {
    if (o.hit && got[o.hit.id]) { const sn = /** @type {HTMLElement} */ (o.el.querySelector('.sn')); sn.replaceChildren(); fillSnippet(sn, got[o.hit.id]); }
  }
}

/** @param {string} key */
function showCopies(key) {
  copies.add(key);
  render(opts[selected]?.hit?.id || 0);
}

/** @param {number} mid */
function expand(mid) {
  expanded.add(mid);
  render(opts[selected]?.hit?.id || 0);
  // Move to the first page that was hidden (the 3rd in the group; the Top Hit card comes first).
  const inGroup = opts.map((o, i) => (i > 0 && o.hit && documentOf(o.hit.id) === mid ? i : -1)).filter((i) => i >= 0);
  if (inGroup[PAGES_SHOWN] !== undefined) select(inGroup[PAGES_SHOWN]);
}

/** @param {number} i @param {boolean} [quiet] keep the preview if the same page */
function select(i, quiet = false) {
  if (!opts.length) return;
  selected = Math.max(0, Math.min(opts.length - 1, i));
  opts.forEach((o, k) => o.el.setAttribute('aria-selected', String(k === selected)));
  const o = opts[selected];
  $('q').setAttribute('aria-activedescendant', o.el.id);
  o.el.scrollIntoView({ block: 'nearest' });
  if (!quiet || o.hit?.id !== shownId) schedulePreview();
}

/** @param {Hit} h */
async function openHit(h) {
  const m = byId.get(documentOf(h.id));
  if (!m) return;
  trail('open result in a new tab');
  rememberSearch();
  remember2('recentDocs', m.path);
  const f = await fileOf(m);
  if (!f) return;
  const url = URL.createObjectURL(f);
  window.open(`${url}#page=${pageOf(h.id)}`, '_blank');
  setTimeout(() => URL.revokeObjectURL(url), 300000);
  call('opened', { documentId: m.id });
}

/** Lets you correct a document's name, revision and type; empty fields go back to automatic. @param {Hit} h */
function rename(h) {
  trail('edit details');
  const m = byId.get(documentOf(h.id));
  if (!m) return;
  const d = $('edit');
  const f = fixOf(m);
  $('edit-file').textContent = m.path;
  $('edit-title').value = f.title || '';
  $('edit-title').placeholder = m.title || m.name.replace(/\.pdf$/i, '');
  $('edit-rev').value = f.rev || '';
  $('edit-rev').placeholder = m.rev || 'none found';
  $('edit-type').value = f.type || '';
  $('edit-type').placeholder = autoType(m) || 'none found';
  const code = typeOf(m);
  $('edit-typename-wrap').hidden = !code;
  $('edit-typename-code').textContent = code;
  $('edit-typename').value = settings.typeNames[code] || '';
  d.returnValue = '';
  d.onclose = async () => {
    if (d.returnValue !== 'save') return;
    const fix = { title: $('edit-title').value.trim(), rev: $('edit-rev').value.trim(), type: $('edit-type').value.trim().toUpperCase() };
    const type = { code: fix.type || autoType(m), name: $('edit-typename').value.trim() };
    settings = await call('fix', { document: m, fix, typeName: type });
    render(h.id);
    pushIndex();
  };
  d.showModal();
}

// ---- Preview ----
const canvas = $('pv-canvas'), markCanvas = $('pv-marks');
/** @type {{path: string, task: any, doc: any}|null} */ let pv = null;
/** @type {any} */ let pvWorker = null;
/** @type {any} */ let renderTask = null;
let pvTimer = 0, pvSeq = 0, shownId = 0;
const schedulePreview = () => { clearTimeout(pvTimer); pvTimer = setTimeout(preview, 100); };

/** Where a document is: the source name, its folders, then the file name. @param {string} path */
function locationOf(path) {
  const id = sourceOf(path);
  return [sourceLabel(id), ...path.slice(id ? id.length + 1 : 0).split('/')];
}

// ---- Recent searches and recently opened documents, kept only in this browser ----
const RECENT_MAX = 8;
/** @param {string} key @returns {string[]} */
function recents(key) { try { const v = JSON.parse(localStorage.getItem(key) || '[]'); return Array.isArray(v) ? v.filter((x) => typeof x === 'string') : []; } catch { return []; } }
/** @param {string} key @param {string[]} list */
function saveRecents(key, list, max = RECENT_MAX) { try { localStorage.setItem(key, JSON.stringify(list.slice(0, max))); } catch { /* storage unavailable */ } }
/** @param {string} key @param {string} value */
function remember2(key, value) { if (value) saveRecents(key, [value, ...recents(key).filter((x) => x !== value)]); }
const rememberSearch = () => remember2('recentSearches', $('q').value.trim());

function fillRecentSearches() {
  const pop = $('recent-pop');
  const list = recents('recentSearches');
  pop.replaceChildren();
  if (!list.length || $('q').value) { pop.hidden = true; return; }
  const hd = document.createElement('div');
  hd.className = 'hd';
  hd.append('Recent searches');
  const clear = document.createElement('button');
  clear.type = 'button';
  clear.textContent = 'Clear all';
  clear.onclick = () => { saveRecents('recentSearches', []); fillRecentSearches(); renderStart(); $('q').focus(); };
  hd.append(clear);
  pop.append(hd);
  for (const term of list) {
    const row = document.createElement('div');
    row.className = 'row';
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'term';
    b.textContent = term;
    b.onclick = () => runRecent(term);
    const x = document.createElement('button');
    x.type = 'button';
    x.className = 'rm';
    x.textContent = '✕';
    x.setAttribute('aria-label', `Remove ${term} from recent searches`);
    x.onclick = () => { saveRecents('recentSearches', recents('recentSearches').filter((t) => t !== term)); fillRecentSearches(); renderStart(); };
    row.append(b, x);
    pop.append(row);
  }
  pop.hidden = false;
}
/** @param {string} term */
function runRecent(term) { $('q').value = term; $('recent-pop').hidden = true; $('q').focus(); runSearch(); }

/** Opens a document at its first page from the start screen. @param {Doc} m */
async function openDocument(m) {
  const f = await fileOf(m);
  if (!f) return;
  remember2('recentDocs', m.path);
  const url = URL.createObjectURL(f);
  window.open(`${url}#page=1`, '_blank');
  setTimeout(() => URL.revokeObjectURL(url), 300000);
  renderStart();
}

/** Suggestions shown when a search finds nothing. */
/** The part numbers, with their names, found on the pages of the results when a group or part filter is on. */
function renderParts() {
  const box = $('parts');
  box.replaceChildren();
  const rows = /** @type {{name: string, number: string, id: number}[]} */ (res?.parts || []);
  box.hidden = !rows.length;
  if (!rows.length) return;
  const head = document.createElement('div');
  head.className = 'hd';
  const h = document.createElement('h2');
  h.id = 'parts-h';
  h.textContent = `Part numbers on these pages (${rows.length}${rows.length >= 100 ? '+' : ''})`;
  const copy = document.createElement('button');
  copy.type = 'button';
  copy.textContent = 'Copy all';
  copy.onclick = async () => {
    try { await navigator.clipboard.writeText(rows.map((r) => `${r.name}\t${r.number}`).join('\n')); copy.textContent = 'Copied'; } catch { copy.textContent = 'Copy failed'; }
    setTimeout(() => { copy.textContent = 'Copy all'; }, 2000);
  };
  head.append(h, copy);
  const ul = document.createElement('ul');
  ul.className = 'plain';
  ul.setAttribute('aria-labelledby', 'parts-h');
  for (const r of rows) {
    const li = document.createElement('li');
    const find = document.createElement('button');
    find.type = 'button';
    find.className = 'num';
    find.textContent = r.number;
    find.title = 'Search for this number everywhere';
    find.onclick = () => { $('q').value = r.number; $('q').focus(); runSearch(); };
    const name = document.createElement('span');
    name.textContent = r.name;
    const m = byId.get(documentOf(r.id));
    const where = document.createElement('span');
    where.className = 'where';
    where.textContent = `${m ? display(m) : ''} · p. ${pageOf(r.id)}`;
    li.append(name, find, where);
    ul.append(li);
  }
  box.append(head, ul);
}

function renderTips() {
  const box = $('tips');
  box.replaceChildren();
  box.hidden = !(res && !res.hits.length);
  if (box.hidden) return;
  const ul = document.createElement('ul');
  const tip = (/** @type {string} */ t) => { const li = document.createElement('li'); li.append(t); ul.append(li); return li; };
  if (scope) {
    const li = tip('This search covers only one folder. ');
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = 'Search everything';
    b.onclick = () => { setScope(null); $('q').focus(); };
    li.append(b);
  }
  tip('Check the spelling, or try fewer or different words.');
  tip('Part numbers and codes can be searched as typed, with or without dashes.');
  const h = document.createElement('p');
  h.textContent = 'Try this:';
  h.style.margin = '4px 0 0';
  box.append(h, ul);
}

/** The start screen: what was opened and searched lately, shown while the search box is empty. */
function renderStart() {
  const box = $('start');
  box.replaceChildren();
  const pinned = recents('pinnedDocs').map((p) => documents.get(p)).filter((m) => !!m);
  const docs = recents('recentDocs').map((p) => documents.get(p)).filter((m) => !!m && !pinned.includes(m));
  const terms = recents('recentSearches');
  box.hidden = !!res || !(pinned.length || docs.length || terms.length);
  if (box.hidden) return;
  /** @type {[string, Doc[], string][]} */
  const sections = [['Pinned', /** @type {Doc[]} */ (pinned), 'pinnedDocs'], ['Recently opened', /** @type {Doc[]} */ (docs), 'recentDocs']];
  /** A section heading with its own button to clear that list only. @param {string} title @param {string} key */
  const heading = (title, key) => {
    const h = document.createElement('h2');
    h.append(title);
    const clear = document.createElement('button');
    clear.type = 'button';
    clear.className = 'clear';
    clear.textContent = 'Clear';
    clear.setAttribute('aria-label', `Clear ${title.toLowerCase()}`);
    clear.onclick = () => {
      saveRecents(key, []);
      renderStart();
      fillRecentSearches();
      (box.hidden ? $('q') : box.querySelector('button.clear') || $('q')).focus();
      trail(`cleared ${title.toLowerCase()}`);
    };
    h.append(clear);
    return h;
  };
  for (const [title, list, key] of sections) {
    if (!list.length) continue;
    box.append(heading(title, key));
    for (const m of list) {
      if (!m) continue;
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'doc';
      const t = document.createElement('b');
      t.textContent = display(m);
      const p = document.createElement('span');
      p.textContent = locationOf(m.path).slice(0, -1).join(' › ');
      b.append(t, p);
      b.onclick = () => openDocument(m);
      box.append(b);
    }
  }
  if (terms.length) {
    box.append(heading('Recent searches', 'recentSearches'));
    const chips = document.createElement('div');
    chips.className = 'chips';
    for (const term of terms) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'chip';
      b.textContent = term;
      b.onclick = () => runRecent(term);
      chips.append(b);
    }
    box.append(chips);
  }
}

// ---- Search scope: search everything, or only one source or folder ----
/** @type {{src: string, dir: string}|null} */ let scope = null;
const relOf = (/** @type {Doc} */ m) => m.path.slice(sourceOf(m.path) ? sourceOf(m.path).length + 1 : 0);
const inScope = (/** @type {Doc} */ m, sc = scope) => !sc || (sourceOf(m.path) === sc.src && (!sc.dir || relOf(m).startsWith(`${sc.dir}/`)));
const scopeName = (sc = scope) => !sc ? 'Everything' : sc.dir ? sc.dir.split('/').pop() || '' : sourceLabel(sc.src);

/** @param {{src: string, dir: string}|null} sc */
function setScope(sc) {
  scope = sc;
  expanded.clear();
  $('scope-name').textContent = scopeName();
  $('scope').title = scope ? `Searching only ${[sourceLabel(scope.src), ...(scope.dir ? scope.dir.split('/') : [])].join(' › ')}` : '';
  trail(scope ? 'search scoped to a folder' : 'search scope cleared');
  if (!$('scope-pop').hidden) { fillScope(); /** @type {HTMLElement|null} */ (document.querySelector('#scope-pop button[aria-current="true"]'))?.focus(); }
  runSearch();
}

/** @param {boolean} [keepFocus] keep the focused row focused when the counts change */
function fillScope(keepFocus = false) {
  const pop = $('scope-pop');
  const at = keepFocus ? [...pop.querySelectorAll('button')].indexOf(/** @type {any} */ (document.activeElement)) : -1;
  pop.replaceChildren();
  // With words or filters typed, count only the documents that match, and leave out folders with none.
  const found = res?.matched ? new Set(res.matched) : null;
  const h = document.createElement('h2');
  h.textContent = 'Search in';
  pop.append(h);
  const docsIn = (/** @type {{src: string, dir: string}|null} */ sc) => [...documents.values()].filter((m) => inScope(m, sc) && (!found || found.has(m.id))).length;
  const same = (/** @type {{src: string, dir: string}|null} */ a, /** @type {{src: string, dir: string}|null} */ b) => (a?.src ?? null) === (b?.src ?? null) && (a?.dir ?? '') === (b?.dir ?? '');
  const add = (/** @type {string} */ text, /** @type {{src: string, dir: string}|null} */ sc, /** @type {boolean} */ kid) => {
    const count = docsIn(sc);
    if (found && !count && sc && !same(sc, scope)) return;
    const b = document.createElement('button');
    b.type = 'button';
    b.className = kid ? 'item kid' : 'item';
    b.setAttribute('aria-current', String(same(sc, scope)));
    const lab = document.createElement('span');
    lab.className = 't';
    lab.textContent = text;
    b.title = text;
    b.append(lab);
    const n = document.createElement('span');
    n.className = 'n';
    n.textContent = `${count}`;
    b.append(n);
    b.onclick = () => { if (same(sc, scope)) closeScope(); else setScope(sc); };
    pop.append(b);
  };
  add('Everything', null, false);
  for (const id of sourceIds()) add(sourceLabel(id), { src: id, dir: '' }, false);
  if (scope) {
    // The chosen folder, then the folders directly inside it.
    const here = scope.dir ? scope.dir.split('/') : [];
    const kids = new Set();
    for (const m of documents.values()) {
      if (!inScope(m)) continue;
      const rest = relOf(m).slice(scope.dir ? scope.dir.length + 1 : 0).split('/');
      if (rest.length > 1) kids.add(rest[0]);
    }
    if (here.length) add(here.join(' › '), scope, true);
    for (const k of [...kids].sort((x, y) => x.localeCompare(y))) add(k, { src: scope.src, dir: scope.dir ? `${scope.dir}/${k}` : k }, true);
  }
  if (!pop.hidden) placePop(pop, $('scope'));
  if (at >= 0) (pop.querySelectorAll('button')[at] || pop.querySelector('button[aria-current="true"]'))?.focus();
}
function openScope() { fillScope(); $('scope-pop').hidden = false; placePop($('scope-pop'), $('scope')); $('scope').setAttribute('aria-expanded', 'true'); /** @type {HTMLElement|null} */ (document.querySelector('#scope-pop button[aria-current="true"]'))?.focus(); }
function closeScope() { $('scope-pop').hidden = true; $('scope').setAttribute('aria-expanded', 'false'); $('scope').focus(); }
$('scope').onclick = () => ($('scope-pop').hidden ? openScope() : closeScope());
addEventListener('mousedown', (e) => { if (!$('scope-pop').hidden && !(/** @type {Element} */ (e.target)).closest('#scope-pop, #scope')) { $('scope-pop').hidden = true; $('scope').setAttribute('aria-expanded', 'false'); } });
addEventListener('keydown', (e) => { if (e.key === 'Escape' && !$('scope-pop').hidden) { e.preventDefault(); closeScope(); } }, true);

/** The location of the selected document, shown above its name. @param {Doc} m */
function crumbEl(m) {
  const parts = locationOf(m.path);
  const nav = document.createElement('nav');
  nav.className = 'crumb';
  nav.setAttribute('aria-label', 'File location');
  parts.forEach((part, i) => {
    if (i) nav.append(Object.assign(document.createElement('span'), { className: 'sep', textContent: '›' }));
    const last = i === parts.length - 1;
    const s = document.createElement(last ? 'span' : 'button');
    s.textContent = part;
    if (last) { s.className = 'cur'; s.setAttribute('aria-current', 'page'); }
    else {
      s.className = 'seg';
      s.title = `Search only in ${part}`;
      s.onclick = () => setScope({ src: sourceOf(m.path), dir: parts.slice(1, i + 1).join('/') });
    }
    nav.append(s);
  });
  return nav;
}

/** @type {Doc|null} */ let crumbFor = null;

/** @param {string} text @param {(() => void)} [action] @param {string} [label] */
function showNote(text, action, label) {
  const head = $('pv-head');
  head.textContent = '';
  if (crumbFor) {
    head.append(crumbEl(crumbFor));
    const cp = document.createElement('button');
    cp.className = 'copy-path';
    cp.textContent = 'Copy path';
    cp.title = 'Copy the document location';
    const m = crumbFor;
    cp.onclick = async () => { await copyText(locationOf(m.path).join(' › ')); cp.textContent = 'Copied'; setTimeout(() => { cp.textContent = 'Copy path'; }, 1500); };
    head.append(cp);
  }
  head.append(text);
  if (action) {
    const b = document.createElement('button');
    b.textContent = label || 'Open';
    b.onclick = action;
    head.append(b);
  }
}

/** Moves to the next or previous matching page of the document being previewed. @param {number} dir */
function stepMatch(dir) {
  const cur = opts[selected]?.hit;
  if (!cur || !res) return;
  const mid = documentOf(cur.id);
  const pages = res.hits.filter((x) => documentOf(x.id) === mid).sort((x, y) => x.id - y.id);
  const next = pages[(pages.findIndex((x) => x.id === cur.id) + dir + pages.length) % pages.length];
  if (!next || next === cur) return;
  const k = opts.findIndex((o) => o.hit?.id === next.id);
  if (k >= 0) select(k);
  else { expanded.add(mid); render(next.id); }
}

async function preview() {
  const my = ++pvSeq;
  const h = opts[selected]?.hit;
  crumbFor = null;
  if (!h || !res) {
    shownId = 0;
    $('pv-head').textContent = '';
    canvas.hidden = markCanvas.hidden = true;
    return;
  }
  const m = byId.get(documentOf(h.id));
  if (!m) return;
  shownId = h.id;
  crumbFor = m;
  showNote(`${display(m)}, page ${pageOf(h.id)}`, () => openHit(h), 'Open in Edge');
  if (!viewer) {
    const rb = document.createElement('button');
    rb.textContent = 'Edit details';
    rb.title = 'Correct the name, revision or type (F2)';
    rb.onclick = () => rename(h);
    $('pv-head').append(rb);
  }
  const ref = document.createElement('button');
  ref.textContent = 'Copy reference';
  ref.title = 'Copy the document name and page number, to share with a colleague (Ctrl+C in the results)';
  ref.onclick = async () => { await copyText(`${display(m)} (${m.name.replace(/\.pdf$/i, '')}), page ${pageOf(h.id)}`); ref.textContent = 'Copied'; setTimeout(() => { ref.textContent = 'Copy reference'; }, 1500); };
  const pin = document.createElement('button');
  const isPinned = () => recents('pinnedDocs').includes(m.path);
  const pinLabel = () => { pin.textContent = isPinned() ? 'Unpin' : 'Pin'; pin.setAttribute('aria-pressed', String(isPinned())); };
  pin.title = 'Keep this document on the start screen';
  pin.onclick = () => { saveRecents('pinnedDocs', isPinned() ? recents('pinnedDocs').filter((p) => p !== m.path) : [m.path, ...recents('pinnedDocs')], 20); pinLabel(); };
  pinLabel();
  $('pv-head').append(ref, pin);
  const same = res.hits.filter((x) => documentOf(x.id) === documentOf(h.id)).sort((x, y) => x.id - y.id);
  if (same.length > 1) {
    const nav = document.createElement('span');
    nav.className = 'match-nav';
    const prev = document.createElement('button');
    prev.textContent = '‹';
    prev.title = 'Previous matching page in this document (Shift+F3)';
    prev.setAttribute('aria-label', 'Previous match in this document');
    prev.onclick = () => stepMatch(-1);
    const next = document.createElement('button');
    next.textContent = '›';
    next.title = 'Next matching page in this document (F3)';
    next.setAttribute('aria-label', 'Next match in this document');
    next.onclick = () => stepMatch(1);
    const count = document.createElement('span');
    count.setAttribute('role', 'status');
    count.textContent = `Match ${same.findIndex((x) => x.id === h.id) + 1} of ${same.length}`;
    nav.append(prev, count, next);
    $('pv-head').append(nav);
  }
  const e = files.get(m.path);
  const src = sourceOf(m.path), root = folders.get(src);
  // The list of files may not be ready yet (or a viewer has none), so a document is also found by its path in a folder that is already allowed.
  const readable = !!e || (!!root && (await granted(root, 'read')));
  if (my !== pvSeq) return;
  if (!readable) {
    if (root) showNote(`${display(m)}, page ${pageOf(h.id)}. Reconnect the folder to see the page.`, async () => { await fileOf(m); schedulePreview(); }, 'Reconnect');
    else if (viewer) showNote(`${display(m)}, page ${pageOf(h.id)}. Choose the folder "${sourceLabel(src)}" on this PC to see the page.`, async () => { await chooseFolder(src); schedulePreview(); }, 'Choose folder');
    canvas.hidden = markCanvas.hidden = true;
    return;
  }
  const slow = window.setTimeout(() => { if (my === pvSeq) $('pv-wait').hidden = false; }, 300);
  try {
    if (pv?.path !== m.path) {
      pv?.task.destroy();
      pv = null;
      pvWorker ??= newPdfWorker();
      const file = await (e ? e.file() : fileOf(m, false));
      if (!file) throw new Error('document not found');
      const task = pdfjs.getDocument({ data: await file.arrayBuffer(), worker: pvWorker, ...DOC_OPTS });
      pv = { path: m.path, task, doc: await task.promise };
    }
    if (my !== pvSeq) return;
    const page = await pv.doc.getPage(pageOf(h.id));
    const width = $('pv-body').clientWidth - 12;
    const vp = page.getViewport({ scale: width / page.getViewport({ scale: 1 }).width });
    const dpr = window.devicePixelRatio || 1;
    renderTask?.cancel();
    // Draw off-screen, then swap in at once, so a half-drawn (blank white) page is never visible.
    const buf = document.createElement('canvas');
    buf.width = Math.floor(vp.width * dpr);
    buf.height = Math.floor(vp.height * dpr);
    const t0 = performance.now();
    renderTask = page.render({ canvas: buf, viewport: vp, transform: dpr === 1 ? undefined : [dpr, 0, 0, dpr, 0, 0] });
    await renderTask.promise;
    if (my !== pvSeq) return;
    timed('page preview', performance.now() - t0);
    for (const c of [canvas, markCanvas]) {
      c.width = buf.width;
      c.height = buf.height;
      c.style.width = `${vp.width}px`;
      c.style.height = `${vp.height}px`;
    }
    canvas.getContext('2d').drawImage(buf, 0, 0);
    canvas.hidden = markCanvas.hidden = false;
    await highlight(page, vp, dpr, h);
  } catch (err) {
    if (/** @type {any} */ (err)?.name !== 'RenderingCancelledException' && my === pvSeq) showNote(`${display(m)}: the page could not be shown.`);
  } finally {
    clearTimeout(slow);
    if (my === pvSeq) $('pv-wait').hidden = true;
  }
}

/** Yellow boxes over the words that matched. @param {any} page @param {any} vp @param {number} dpr @param {Hit} h */
async function highlight(page, vp, dpr, h) {
  const ctx = markCanvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, vp.width, vp.height);
  if (!res) return;
  const pq = { ...res.pq, terms: h.terms };
  ctx.fillStyle = matchMedia('(forced-colors: active)').matches ? 'Mark' : 'rgba(255, 214, 0, 0.5)';
  for (const it of (await page.getTextContent()).items) {
    if (!it.str) continue;
    const ranges = marks(it.str, pq);
    if (!ranges.length) continue;
    const t = pdfjs.Util.transform(vp.transform, it.transform);
    const fh = Math.hypot(t[2], t[3]);
    const cw = (it.width * vp.scale) / it.str.length;
    for (const [a, b] of ranges) ctx.fillRect(t[4] + a * cw - 1, t[5] - fh * 0.95, (b - a) * cw + 2, fh * 1.25);
  }
}

// ---- Folders dialog ----
/** Lists the documents folders with what each needs on this PC. */
/** True while the person is working inside the folder list (focus in it), so a background refresh must not rebuild it. */
const folderListBusy = () => $('folders-list').contains(document.activeElement);
let foldersStale = false;
let foldersRun = 0;
/** @param {boolean} [force] rebuild even while the list is in use (after an action the person just took) */
async function showFolders(force = false) {
  const ul = $('folders-list');
  if (!force && folderListBusy()) { foldersStale = true; return; }
  const run = ++foldersRun;
  const rows = [];
  for (const id of sourceIds()) {
    const d = folders.get(id);
    const n = [...documents.values()].filter((m) => sourceOf(m.path) === id).length;
    const ok = d ? await granted(d, 'read') : false;
    const li = document.createElement('li');
    const name = document.createElement('b');
    name.textContent = sourceLabel(id);
    const mergedCount = settings.merged?.[id]?.length;
    if (mergedCount) {
      const badge = document.createElement('span');
      badge.className = 'badge';
      badge.textContent = `Merged from ${mergedCount} folder${mergedCount > 1 ? 's' : ''}`;
      name.append(badge);
    }
    const info = document.createElement('span');
    info.className = 'hint';
    info.textContent = `${n.toLocaleString()} documents · ${d ? (ok ? 'Connected' : 'Allow access to read it') : 'Choose this folder on this PC'}`;
    const text = document.createElement('div');
    text.append(name, info);
    const act = document.createElement('div');
    const choose = document.createElement('button');
    choose.type = 'button';
    choose.textContent = d ? (ok ? 'Change folder' : 'Allow access') : 'Choose folder';
    if (d && !ok) choose.classList.add('accent');
    choose.setAttribute('aria-label', `${choose.textContent}: ${sourceLabel(id)}`);
    choose.onclick = async () => {
      if (d && !ok) { declined.delete(d); await askNext(); showFolders(true); return; }
      await chooseFolder(id);
    };
    const rm = document.createElement('button');
    rm.type = 'button';
    rm.textContent = 'Remove';
    rm.setAttribute('aria-label', `Remove ${sourceLabel(id)}`);
    // Removing drops the folder's documents from the index for every PC, so it takes a second press.
    rm.onclick = () => {
      if (rm.dataset.sure) { removeSource(id); return; }
      rm.dataset.sure = '1';
      rm.textContent = `Remove ${n} documents from the index?`;
      rm.setAttribute('aria-label', rm.textContent);
      rm.onblur = () => { delete rm.dataset.sure; rm.textContent = 'Remove'; rm.setAttribute('aria-label', `Remove ${sourceLabel(id)}`); };
    };
    act.append(choose);
    if (ok && !viewer) {
      const check = document.createElement('button');
      check.type = 'button';
      check.textContent = 'Check for changes';
      check.setAttribute('aria-label', `Check for changes: ${sourceLabel(id)}`);
      check.onclick = async () => { if (!reading) await connect(id); };
      act.append(check);
    }
    if (!viewer) act.append(rm); // the list is shared, so only the owner of the DeskLamp folder changes it
    li.append(text, act);
    const sub = subfolderTable(id, ok && !viewer);
    if (sub) li.append(sub);
    rows.push(li);
  }
  // A newer refresh started while folders were being checked, or the person moved into the list: drop this one.
  if (run !== foldersRun || (!force && folderListBusy())) { if (run === foldersRun) foldersStale = true; return; }
  foldersStale = false;
  ul.replaceChildren(...rows);
  $('folders-empty').hidden = rows.length > 0;
  showPlan();
}

/** Source names whose subfolder list is open. @type {Set<string>} */
const openLists = new Set();
/**
 * The subfolders of a source with a tick box each: unticked ones are left out of search. Counts come from the last look
 * at the folder, or from the index before that. @param {string} id @param {boolean} editable
 */
function subfolderTable(id, editable) {
  /** @type {Map<string, {n: number, newest: number, left: boolean}>} */ const subs = new Map();
  const listing = listings.get(id);
  if (listing) for (const [k, c] of listing) { if (k) subs.set(k, { ...c, left: false }); }
  else for (const m of documents.values()) {
    if (sourceOf(m.path) !== id) continue;
    const rel = m.path.slice(id ? id.length + 1 : 0), i = rel.indexOf('/');
    if (i < 0) continue;
    const c = subs.get(rel.slice(0, i)) || { n: 0, newest: 0, left: false };
    c.n++; c.newest = Math.max(c.newest, m.modified);
    subs.set(rel.slice(0, i), c);
  }
  for (const p of settings.exclude?.[id] || []) {
    const k = p.slice(0, -1);
    if (!k.includes('/')) subs.set(k, { ...(subs.get(k) || { n: 0, newest: 0 }), left: true });
  }
  if (!subs.size) return null;
  const indexed = (/** @type {string} */ k) => { let n = 0; for (const m of documents.values()) if (sourceOf(m.path) === id && m.path.slice(id ? id.length + 1 : 0).startsWith(`${k}/`)) n++; return n; };
  const details = document.createElement('details');
  details.className = 'subs';
  details.open = openLists.has(id) || !!settings.exclude?.[id]?.length;
  details.ontoggle = () => { if (details.open) openLists.add(id); else openLists.delete(id); };
  const sum = document.createElement('summary');
  sum.textContent = `Subfolders of ${sourceLabel(id)} (${subs.size})`;
  const table = document.createElement('table');
  table.innerHTML = '<caption class="sr">Tick the subfolders to search</caption><thead><tr><th scope="col"><span class="sr">Include</span></th><th scope="col">Folder</th><th scope="col" class="num">Documents</th><th scope="col">Updated</th></tr></thead>';
  const body = document.createElement('tbody');
  for (const [k, c] of [...subs].sort((a, b) => a[0].localeCompare(b[0]))) {
    const tr = document.createElement('tr');
    const box = document.createElement('input');
    box.type = 'checkbox';
    box.checked = !c.left;
    box.disabled = !editable;
    box.setAttribute('aria-label', `Include ${k}`);
    box.onchange = async () => {
      const prefix = `${k}/`, cur = settings.exclude?.[id] || [];
      trail(`subfolder ${box.checked ? 'included' : 'left out'}`);
      if (reading) { gen++; reading = null; }
      await setSources(sourceIds(), { ...settings.exclude, [id]: box.checked ? cur.filter((x) => x !== prefix) : [...new Set([...cur, prefix])] });
      await connect(id);
      refreshSoon(true);
    };
    const read = indexed(k);
    const status = c.left ? 'Left out' : listing && read < c.n ? `${read.toLocaleString()} of ${c.n.toLocaleString()} read` : '';
    const cells = [document.createElement('td'), document.createElement('td'), document.createElement('td'), document.createElement('td')];
    cells[0].append(box);
    cells[1].textContent = k;
    if (status) { const hint = document.createElement('span'); hint.className = 'hint'; hint.textContent = status; cells[1].append(hint); }
    cells[2].className = 'num';
    cells[2].textContent = (listing ? c.n : read).toLocaleString();
    cells[3].textContent = c.newest ? new Date(c.newest).toLocaleDateString([], { year: 'numeric', month: 'short', day: 'numeric' }) : '–';
    tr.append(...cells);
    body.append(tr);
  }
  table.append(body);
  details.append(sum, table);
  return details;
}

/** Shows what is waiting for a go-ahead: merging folders, or a large read. */
function showPlan() {
  const box = $('sources-plan');
  if (!plan) { box.hidden = true; box.replaceChildren(); return; }
  const p = plan;
  const h = document.createElement('h3');
  h.id = 'plan-h';
  h.tabIndex = -1;
  const list = document.createElement('ul');
  const item = (/** @type {string} */ t) => { const li = document.createElement('li'); li.textContent = t; list.append(li); };
  const go = document.createElement('button');
  go.type = 'button';
  go.className = 'accent';
  const no = document.createElement('button');
  no.type = 'button';
  if (p.kind === 'merge') {
    h.textContent = `Adding "${p.h.name}" merges ${p.names.map((n) => `"${n}"`).join(', ')} into it`;
    item(`${p.kept.toLocaleString()} documents already read are kept as they are, and are not read again.`);
    item(p.count ? `${p.count.toLocaleString()} more documents will be read (${fmtSize(p.bytes)}).` : 'There is nothing more to read.');
    if (p.count) item('Online-only OneDrive files are downloaded to this PC when they are read.');
    go.textContent = 'Merge and continue';
    go.onclick = () => mergeFolders();
    no.textContent = 'Cancel';
    no.onclick = () => { plan = null; showPlan(); };
  } else {
    h.textContent = `Read ${p.count.toLocaleString()} documents?`;
    item(`${fmtSize(p.bytes)} will be read. Nothing is read until you continue.`);
    item('Online-only OneDrive files are downloaded to this PC when they are read, which can take a while and use disk space.');
    go.textContent = 'Read documents';
    go.onclick = () => { const { ids, entries } = p; plan = null; approved.add(ids.join('\n')); showPlan(); endWait('plan'); sync(entries, ids); };
    no.textContent = 'Not now';
    no.onclick = () => { plan = null; endWait('plan'); showPlan(); };
  }
  const row = document.createElement('div');
  row.className = 'row';
  row.append(go, no);
  const fresh = box.hidden || box.dataset.kind !== p.kind;
  box.dataset.kind = p.kind;
  box.hidden = false;
  box.replaceChildren(h, list, row);
  box.setAttribute('aria-labelledby', 'plan-h');
  if (fresh) { showSettings(true); h.focus(); }
}

// ---- Waiting ----
// Anything that takes a while registers a wait: a line of text and a progress bar in the footer, and a larger copy in
// Settings. A value from 0 to 1 gives a bar that fills, no value a bar that slides, and `bar: false` text only. A `quick`
// wait is only shown once it has lasted a moment, so short jobs don't flash. The latest wait is the one in the footer.
/** @typedef {{text: string, value?: number|null, bar: boolean, quick: boolean, since: number, said: number}} Wait */
/** @type {Map<string, Wait>} */
const waits = new Map();
let waitTimer = 0;
/** @param {string} key @param {string} text @param {number|null} [value] @param {{bar?: boolean, quick?: boolean}} [opts] */
function setWait(key, text, value, { bar = true, quick = false } = {}) {
  const w = waits.get(key);
  waits.set(key, { text, value, bar, quick, since: w?.since ?? performance.now(), said: w?.said ?? -1 });
  showWaits();
}
/** @param {string} key */
function endWait(key) {
  const w = waits.get(key);
  if (!w || !waits.delete(key)) return;
  if (waitShown(w) && w.bar) $('wait-live').textContent = 'Finished.';
  showWaits();
}
const waitShown = (/** @type {{quick: boolean, since: number}} */ w) => !w.quick || performance.now() - w.since >= 400;
/** "about 4 min left" @param {number} ms */
function timeLeft(ms) {
  const min = Math.ceil(ms / 60000);
  if (ms < 60000) return 'less than a minute left';
  return min < 60 ? `about ${min} min left` : `about ${Math.floor(min / 60)} h ${min % 60} min left`;
}
/** Fills a progress bar element. @param {HTMLElement} el @param {{text: string, value?: number|null, bar: boolean}|undefined} w */
function paintBar(el, w) {
  el.hidden = !w?.bar;
  if (!w?.bar) return;
  const known = typeof w.value === 'number';
  el.classList.toggle('indeterminate', !known);
  el.setAttribute('aria-label', w.text);
  if (known) {
    const pct = Math.round(Math.min(1, Math.max(0, /** @type {number} */ (w.value))) * 100);
    el.setAttribute('aria-valuenow', String(pct));
    /** @type {HTMLElement} */ (el.firstElementChild).style.width = `${pct}%`;
  } else {
    el.removeAttribute('aria-valuenow');
    /** @type {HTMLElement} */ (el.firstElementChild).style.width = '';
  }
}
/** A progress bar element. */
function barEl() {
  const el = document.createElement('div');
  el.className = 'bar';
  el.setAttribute('role', 'progressbar');
  el.setAttribute('aria-valuemin', '0');
  el.setAttribute('aria-valuemax', '100');
  el.append(document.createElement('i'));
  return el;
}
/** Shows the waits that have lasted long enough. @returns {Wait[]} */
function shownWaits() {
  const all = [...waits.values()];
  if (all.some((w) => !waitShown(w)) && !waitTimer) waitTimer = window.setTimeout(() => { waitTimer = 0; showWaits(); }, 420);
  return all.filter(waitShown);
}
function showWaits() {
  const list = shownWaits(), w = list.at(-1);
  $('wait').hidden = !w;
  $('progress').textContent = w?.text ?? '';
  paintBar($('bar'), w);
  // Screen readers hear a wait when it starts and at each tenth, not every update.
  for (const x of list) {
    const step = typeof x.value === 'number' ? Math.floor(x.value * 10) : 0;
    if (x.said !== step) { x.said = step; if (x === w) $('wait-live').textContent = x.text; }
  }
  scheduleSettings();
}
/** The waits in Settings, each with its own bar. */
function renderWaits() {
  $('settings-waits').replaceChildren(...shownWaits().map((w) => {
    const row = document.createElement('div');
    row.className = 'wait big';
    const t = document.createElement('span');
    t.textContent = w.text;
    const bar = barEl();
    paintBar(bar, w);
    row.append(t, bar);
    return row;
  }));
}

// ---- Status line ----
function showStatus() {
  let pages = 0;
  for (const m of documents.values()) pages += m.pages;
  const ms = `${documents.size.toLocaleString()} documents, ${pages.toLocaleString()} pages`;
  if (res) {
    const n = new Set(res.hits.map((h) => documentOf(h.id))).size;
    $('count').textContent = res.total ? `${res.total.toLocaleString()} matching pages in ${n}${res.total > res.hits.length ? '+' : ''} documents` : 'No results';
  } else $('count').textContent = ms;
  const r = reading;
  if (r) {
    const el = performance.now() - r.start, frac = r.bytes / (r.totalBytes || 1);
    const left = frac > 0.03 ? ` · ${timeLeft(el / frac - el)}` : '';
    setWait('read', `Reading documents: ${r.done.toLocaleString()} of ${r.total.toLocaleString()} (${Math.floor(frac * 100)}%)${left}`, frac);
  } else endWait('read');
  scheduleSettings();
}

/**
 * What to tell the person about a document with empty pages. A document with (almost) no text is
 * a scan: it cannot be searched without text recognition, so it is called out as such.
 * @param {Doc} m
 */
function problemNote(m) {
  if (m.pages && m.empty >= m.pages * 0.9) return 'no searchable text (scanned images); search cannot find anything in it';
  if (m.pages && m.empty >= m.pages * 0.5) return `${m.empty} of ${m.pages} pages have no searchable text (mostly scanned)`;
  return `${m.empty} of ${m.pages} pages have no text`;
}

function problemDocuments() {
  return [...documents.values()].filter((m) => m.error || m.empty).sort((a, b) => a.name.localeCompare(b.name));
}

/** Puts text on the clipboard. @param {string} text */
async function copyText(text) {
  try { await navigator.clipboard.writeText(text); } catch {
    const ta = document.createElement('textarea');
    ta.value = text;
    document.body.append(ta);
    ta.select();
    document.execCommand('copy');
    ta.remove();
  }
}

/** Lines for the troubleshooting copy: counts and states only, no document text, file names or search words. */
async function stateLines() {
  const perm = async (/** @type {Folder|null} */ d, /** @type {'read'|'readwrite'} */ mode) => (d ? await d.queryPermission({ mode }) : 'not chosen');
  const est = await navigator.storage?.estimate?.().catch(() => null);
  const mb = (/** @type {number|undefined} */ n) => (n === undefined ? '?' : `${(n / 1048576).toFixed(0)} MB`);
  const all = [...documents.values()];
  const probs = problemDocuments();
  const unreadable = all.filter((m) => m.error).length;
  const dataPerm = await perm(dataDir, viewer ? 'read' : 'readwrite');
  const states = [];
  for (const id of sourceIds()) states.push(folders.has(id) ? await perm(folders.get(id) || null, 'read') : 'not chosen on this PC');
  const folderState = `${states.length} documents folder(s): ${states.join(', ')}${!folders.size && files.size ? ' (picked the older way, asks every visit)' : ''}; ` +
    `DeskLamp folder ${dataDir ? 'chosen' : 'not chosen'}, permission ${dataPerm}${viewer ? ', read-only (viewer mode)' : ''}`;
  return [
    `${all.length} documents, ${all.reduce((s, m) => s + m.pages, 0)} pages (${files.size} files seen in folder); ${probs.length} with problems, ${unreadable} unreadable; ` +
      `${consoleLog.length} errors or warnings; ${reading ? `reading now ${reading.done} of ${reading.total}` : 'not reading'}`,
    folderState,
    `index format ${indexFormat}, this PC's storage used ${mb(est?.usage)} of ${mb(est?.quota)}`,
  ];
}

/** Text for troubleshooting: no document text, file names or search words. */
async function detailsText() {
  trail('copy details');
  /** Sections with nothing to show are left out. @param {string} title @param {string[]} lines */
  const section = (title, lines) => (lines.length ? ['', `== ${title}`, ...lines] : []);
  return [
    `DeskLamp details ${new Date().toISOString().slice(0, 10)}`,
    'Document text, file names and search words are not included. Nothing is sent anywhere.',
    ...section('Summary', await stateLines()),
    ...section('Debug info', [`version ${$('version').textContent}`, ...environmentLines()]),
    ...section('Timings', timingLines().filter((l) => l !== 'none yet')),
    ...section(`Errors and warnings (${consoleLog.length}, newest last)`, consoleLog.length ? consoleLines() : []),
    ...section('Recent actions', trailLines().filter((l) => l !== 'none').slice(-RECENT_ACTIONS)),
  ].join('\n');
}

/** Most recent actions listed in the copied details. */
const RECENT_ACTIONS = 8;

if (location.protocol === 'https:') $('check-link').hidden = false; // the feature check page exists only on the website
$('copy-details').onclick = async () => {
  await copyText(await detailsText());
  $('copy-note').textContent = 'Copied';
  setTimeout(() => { $('copy-note').textContent = ''; }, 4000);
};

// ---- Settings page: statistics and every control that used to sit in the bottom bar ----
const settingsOpen = () => document.body.dataset.view === 'settings';
const fmtSize = (/** @type {number} */ n) => (n >= 1073741824 ? `${(n / 1073741824).toFixed(1)} GB` : `${Math.max(1, Math.round(n / 1048576)).toLocaleString()} MB`);
const median = (/** @type {number[]|undefined} */ v) => (v?.length ? [...v].sort((a, b) => a - b)[v.length >> 1] : undefined);
let loadMs = 0;

/** Fills a list of statistic tiles. @param {string} id @param {[string, string, string?][]} items label, value, note */
function tiles(id, items) {
  $(id).replaceChildren(...items.map(([label, value, note]) => {
    const box = document.createElement('div');
    const dt = document.createElement('dt');
    dt.textContent = label;
    const dd = document.createElement('dd');
    dd.textContent = value;
    if (note) { const n = document.createElement('small'); n.textContent = note; dd.append(n); }
    box.append(dt, dd);
    return box;
  }));
}

let settingsTimer = 0;
/** Refreshes the settings page soon, if it is showing. */
function scheduleSettings() {
  if (!settingsOpen() || settingsTimer) return;
  settingsTimer = window.setTimeout(() => { settingsTimer = 0; renderSettings(); }, 300);
}

let settingsRun = 0;
async function renderSettings() {
  const run = ++settingsRun;
  const all = [...documents.values()];
  const pages = all.reduce((s, m) => s + m.pages, 0);
  const probs = problemDocuments();
  tiles('tiles-lib', [
    ['Documents', all.length.toLocaleString()],
    ['Pages', pages.toLocaleString()],
    ['Total size', fmtSize(all.reduce((s, m) => s + m.size, 0))],
    ['With problems', probs.length.toLocaleString()],
  ]);
  const r = reading;
  renderWaits();
  $('reading-note').textContent = r ? 'You can keep searching while documents are read.' : `The index is up to date with the folders that are allowed on this PC. ${checkNote()}`.trim();
  showChanges();
  $('problems-count').textContent = probs.length.toLocaleString();
  $('problems-none').hidden = probs.length > 0;
  $('problems-list').replaceChildren(...probs.map((m) => {
    const li = document.createElement('li');
    li.textContent = `${shownPath(m.path)}: ${m.error || problemNote(m)}`;
    return li;
  }));
  const timing = (/** @type {string} */ k) => median(timings[k]);
  const search = timing('search');
  const est = await navigator.storage?.estimate?.().catch(() => null);
  if (run !== settingsRun) return; // a newer refresh is already painting
  tiles('tiles-search', [
    ['Index load time', loadMs ? `${(loadMs / 1000).toFixed(1)} s` : '–', 'at startup'],
    ['Typical search', search === undefined ? '–' : `${search} ms`, search === undefined ? 'search to measure' : 'median this session'],
    ['Page preview', timing('page preview') === undefined ? '–' : `${timing('page preview')} ms`, 'median this session'],
  ]);
  tiles('tiles-pc', [
    ['Storage used', est?.usage === undefined ? '–' : fmtSize(est.usage), est?.quota ? `of ${fmtSize(est.quota)}` : ''],
    ['Version', $('version').textContent],
    ['Index format', String(indexFormat)],
  ]);
  const dataOk = dataDir ? await granted(dataDir, viewer ? 'read' : 'readwrite') : false;
  $('data-state').textContent = dataDir ? `${dataDir.name} · ${dataOk ? 'Connected' : 'Allow access to use it'}${viewer ? ' · read-only' : ''}` : 'Not chosen yet.';
  $('data').textContent = dataDir ? 'Change DeskLamp folder' : 'Choose DeskLamp folder';
  if (document.activeElement !== $('groups-text')) $('groups-text').value = groupDefs.map((g) => `${g.name}: ${g.words.join(', ')}`).join('\n');
  await showFolders();
}
// Catch up with changes held back while the person was working in the folder list.
$('folders-list').addEventListener('focusout', () => setTimeout(() => { if (foldersStale && !folderListBusy()) showFolders(); }, 0));

$('groups-save').onclick = async () => {
  groupDefs = parseGroups($('groups-text').value);
  flagged.clear();
  await call('setGroups', { groups: groupDefs });
  $('groups-note').textContent = groupDefs.length ? `Saved ${groupDefs.length} group${groupDefs.length === 1 ? '' : 's'}. Pages are sorted into them when you next use a group filter.` : 'No groups. Groups are off.';
  runSearch();
};

/** Shows or hides the settings page. @param {boolean} on */
function showSettings(on) {
  if (settingsOpen() === on) return;
  document.body.dataset.view = on ? 'settings' : '';
  $('settings').hidden = !on;
  trail(on ? 'open settings' : 'close settings');
  if (on) { renderSettings(); $('settings-h').focus(); } else { $('q').focus(); schedulePreview(); }
}
$('settings-open').onclick = () => showSettings(true);
$('settings-back').onclick = () => showSettings(false);
addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && settingsOpen() && !document.querySelector('dialog[open]')) { e.preventDefault(); showSettings(false); }
  else if (e.key === 'F3' && !settingsOpen()) { e.preventDefault(); stepMatch(e.shiftKey ? -1 : 1); }
  else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); if (settingsOpen()) showSettings(false); $('q').focus(); $('q').select(); }
  else if ((e.ctrlKey || e.metaKey) && e.key === ',') { e.preventDefault(); showSettings(!settingsOpen()); }
});

async function resetAll() {
  gen++;
  reading = null;
  await call('reset');
  documents.clear();
  byId.clear();
  nextId = 1;
  res = null;
  render();
}

// ---- Events ----
$('sort').onchange = () => {
  sortBy = $('sort').value;
  try { localStorage.setItem('sortBy', sortBy); } catch { /* storage unavailable */ }
  trail(`sort: ${sortBy}`);
  render(opts[selected]?.hit?.id || 0);
};
let typingTimer = 0;
// Wait a moment after the last key so a fast typist triggers one search, not one per letter.
$('q').addEventListener('focus', fillRecentSearches);
$('q').addEventListener('click', fillRecentSearches);
addEventListener('mousedown', (e) => { if (!$('recent-pop').hidden && !(/** @type {Element} */ (e.target)).closest('#recent-pop, #q')) $('recent-pop').hidden = true; });
$('q').addEventListener('input', () => {
  fillRecentSearches();
  clearTimeout(typingTimer);
  typingTimer = window.setTimeout(() => runSearch(), 60);
});
$('q').addEventListener('keydown', (/** @type {KeyboardEvent} */ e) => {
  const o = opts[selected];
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    e.preventDefault();
    askNext();
    select(selected + (e.key === 'ArrowDown' ? 1 : -1));
  } else if (e.key === 'Enter') {
    e.preventDefault();
    rememberSearch();
    if (o?.more) expand(o.more);
    else if (o?.copies) showCopies(o.copies);
    else if (o?.hit) openHit(o.hit);
  } else if (e.key === 'Escape') {
    e.preventDefault();
    $('recent-pop').hidden = true;
    $('q').value = '';
    runSearch();
  } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'c' && $('q').selectionStart === $('q').selectionEnd && o?.hit) {
    e.preventDefault();
    const m = byId.get(documentOf(o.hit.id));
    if (m) navigator.clipboard.writeText(`${display(m)} (${m.name.replace(/\.pdf$/i, '')}), page ${pageOf(o.hit.id)}`);
  } else if (e.key === 'F2' && o?.hit && !viewer) {
    e.preventDefault();
    rename(o.hit);
  }
});
$('pick').onclick = $('add-folder').onclick = async () => {
  try { await useFolder(await /** @type {any} */ (window).showDirectoryPicker({ id: 'documents', mode: 'read', startIn: dataDir || 'documents' })); } catch { /* cancelled */ }
};
for (const id of ['pick-old', 'recheck']) {
  $(id).onchange = () => {
    $('setup').hidden = true;
    $('recheck-wrap').hidden = false;
    const first = sourceIds()[0] ?? '';
    sync(listPicked($(id).files, first), [first]);
  };
}
$('pick-data').onclick = $('data').onclick = async () => {
  try { await useDataFolder(await /** @type {any} */ (window).showDirectoryPicker({ id: 'desklamp', mode: 'readwrite', startIn: dataDir || [...folders.values()][0] || 'documents' })); } catch { /* cancelled */ }
};
$('reconnect').onclick = askNext;
// Reindex reads only new or changed documents and drops deleted ones; Rebuild forgets everything first.
$('reindex').onclick = async () => {
  trail('reindex');
  if (reading) return;
  if (!(await connect())) $('reading-note').textContent = 'Allow access to a documents folder first (see Sources below).';
};
$('rebuild').onclick = async () => {
  const b = $('rebuild');
  if (!b.dataset.sure) {
    b.dataset.sure = '1';
    b.textContent = 'Read every document again?';
    b.onblur = () => { delete b.dataset.sure; b.textContent = 'Rebuild from scratch'; };
    return;
  }
  b.onblur = null;
  delete b.dataset.sure;
  b.textContent = 'Rebuild from scratch';
  trail('rebuild');
  const entries = [...files.values()];
  setWait('reset', 'Clearing the index…');
  try { await resetAll(); } finally { endWait('reset'); }
  if (await connect()) return;
  if (entries.length) sync(entries, [...new Set(entries.map((e) => sourceOf(e.path)))]);
  else { $('setup').hidden = false; showSettings(false); }
};
addEventListener('resize', schedulePreview);

// ---- Start ----
const initStart = performance.now();
const init = await call('init');
loadMs = performance.now() - initStart;
timed('index load from this PC', loadMs);

indexFormat = init.format;
groupDefs = init.groups || [];
settings = init.settings; // init clears saved data first if an older, incompatible release made it
for (const m of await tx(db, 'documents', 'readonly', (t) => t.objectStore('documents').getAll())) remember(m);
folders = new Map(Object.entries((await kvGet('folders')) || ((await kvGet('folder')) ? { '': await kvGet('folder') } : {})));
dataDir = (await kvGet('dataDir')) || null;
viewer = !!(await kvGet('viewer'));
if (!('showDirectoryPicker' in window)) {
  for (const id of ['pick-data', 'pick', 'add-folder', 'data']) $(id).hidden = true;
}
if (!folders.size && !documents.size && !files.size) $('setup').hidden = false;
else if (!folders.size && !viewer) $('recheck-wrap').hidden = false;
$('data-done').hidden = !dataDir;
applyViewer();
await showAccess();
showStatus();
$('boot').remove();
$('q').focus();
timed('startup until ready', performance.now());
trail('page ready');
if ($('q').value.trim()) runSearch(); // typed before the page was ready
await pullIndex();
connect();

// Over http(s) the page can be installed as an app, which keeps folder access between visits.
if ('serviceWorker' in navigator && location.protocol !== 'file:') navigator.serviceWorker.register('sw.js').catch(() => {});
