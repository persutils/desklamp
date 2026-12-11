// ---- Folder access ----
/**
 * Edge asks again for folder access each time a local page is opened. Rather than a separate
 * button press, each click or key press on a result asks for the next folder still waiting.
 */
/** @type {Set<Folder>} */ const declined = new Set();
async function askNext() {
  // Ask for every folder still waiting together, so one click covers all of them.
  /** @type {[Folder, 'read', string][]} */
  const all = [...folders].filter(([id]) => sourceIds().includes(id)).map(([id, d]) => [d, 'read', id]);
  const waiting = [];
  for (const [d, mode, id] of all) {
    if (!declined.has(d) && !(await granted(d, mode))) waiting.push(d.requestPermission({ mode }).then((r) => /** @type {const} */ ([d, r, id])));
  }
  const file = indexFile && !declined.has(/** @type {any} */ (indexFile)) && !(await granted(/** @type {any} */ (indexFile), 'readwrite')) ? indexFile : null;
  const asked = file?.requestPermission({ mode: 'readwrite' });
  for (const [d, r, id] of await Promise.all(waiting)) {
    trail(`documents folder access ${r}`);
    if (r !== 'granted') declined.add(d);
    else connect(id);
  }
  if (file) {
    const r = await asked;
    trail(`index file access ${r}`);
    if (r !== 'granted') declined.add(/** @type {any} */ (file));
    else loadNewer();
  }
  await showAccess();
}

/** Shows the Allow button while a folder still needs permission. */
async function showAccess() {
  let waiting = !!indexFile && !(await granted(/** @type {any} */ (indexFile), 'readwrite'));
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
    watchSources();
    lastCheck = total;
    if (total.items.length) { lastChanges = total; kvPut('lastChanges', total); }
    scheduleSettings();
  }
  return any;
}

// ---- Watching folders ----
/** Folders being watched for changes, by source id. @type {Map<string, {dir: Folder, observer: any, timer: number}>} */
const watchers = new Map();
const WATCH_DELAY = 3000; // wait for a burst of changes (a sync, a copy) to settle before checking

/** Whether a watch record could change what is indexed: a document, a folder, or a lost count. @param {string} id @param {any} r */
function matters(id, r) {
  if (r.type === 'errored' || r.type === 'unknown') return true;
  const parts = [...(r.relativePathComponents || [])];
  if (r.changedHandle?.kind === 'directory') return true; // a folder moved or removed takes its documents with it
  const name = String(parts.at(-1) || r.changedHandle?.name || '');
  return /\.pdf$/i.test(name) && !isLeftOut(id, parts.join('/'));
}

/** Checks a source again once its changes have settled, and not while documents are being read. @param {string} id */
function recheckSoon(id) {
  const w = watchers.get(id);
  if (!w) return;
  clearTimeout(w.timer);
  w.timer = window.setTimeout(async () => {
    if (watchers.get(id) !== w) return;
    if (reading) { recheckSoon(id); return; }
    trail('documents folder changed, checking');
    await connect(id);
  }, WATCH_DELAY);
}

/**
 * Keeps the index up to date while the page is open: when documents appear, change or go, the folder is checked again.
 * Where the browser cannot watch folders (or a folder is not allowed yet) nothing changes: Reindex and the check at
 * startup still work. @param {string} id
 */
async function watchSource(id) {
  const Observer = /** @type {any} */ (window).FileSystemObserver;
  const dir = folders.get(id);
  if (!Observer || !dir || watchers.has(id) || !(await granted(dir, 'read'))) return;
  /** @type {{dir: Folder, observer: any, timer: number}} */
  const w = { dir, observer: null, timer: 0 };
  w.observer = new Observer((/** @type {any[]} */ records) => {
    if (!sourceIds().includes(id) || folders.get(id) !== dir) { w.observer.disconnect(); watchers.delete(id); return; }
    if (records.some((r) => matters(id, r))) recheckSoon(id);
  });
  watchers.set(id, w);
  try { await w.observer.observe(dir, { recursive: true }); trail('watching a documents folder'); } catch { watchers.delete(id); }
}

/** Starts watching every source that is allowed now. */
const watchSources = () => Promise.all(sourceIds().map(watchSource));

/** Remembers the folder handles for next time; skipped quietly where they can't be stored. */
const keepFolders = () => { scheduleSettings(); return kvPut('folders', Object.fromEntries(folders)); };

/** Saves the list of folders. @param {string[]} ids @param {Record<string, string[]>} [exclude] @param {Record<string, string[]>} [merged] */
async function setSources(ids, exclude = settings.exclude, merged = settings.merged) {
  settings = await call('setSources', { sources: ids, exclude, merged });
  showFolders(true);
  pushIndex();
}

/**
 * Uses a picked folder as a source: a new one, or the folder for a source that has a name but no
 * folder on this PC yet. @param {Folder} h @param {string} [id]
 */
async function useFolder(h, id) {
  if (id === undefined) {
    for (const [k, f] of folders) if (await f.isSameEntry(h)) id = k;
  }
  if (id === undefined) {
    // A source from a loaded index file that has no folder on this PC yet: the one with this name, or the first one.
    const missing = sourceIds().filter((k) => !folders.has(k));
    id = missing.find((k) => k === h.name) ?? (folders.size ? undefined : missing[0]);
  }
  if (id === undefined && folders.size && (await offerMerge(h))) return;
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
  if ((!sourceIds().includes(id) || !settings.sources)) await setSources([...new Set([...sourceIds(), id])]);
  else showFolders(true);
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

/**
 * Brings the index up to date with the given folders: read only new or changed documents (by size and
 * modified time), drop deleted ones. Documents from other folders are left alone.
 * @param {Entry[]} entries @param {string[]} [ids] the sources these files come from
 * @returns {Promise<{added: number, changed: number, removed: number, items: Change[]}>}
 */
async function sync(entries, ids = sourceIds()) {
  const found = { added: 0, changed: 0, removed: 0, items: /** @type {Change[]} */ ([]) };
  batch = found.items;
  if (plan?.kind === 'read') plan = null;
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
  if (g === gen && (changed || todo.length)) pushIndex();
  return found;
}

/** Files found new, changed or removed by the check in progress. @type {Change[]} */
let batch = [];
// A first read of more than this waits for a go-ahead, since online-only files are downloaded when read.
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
let lastChanges = null; // restored at the start of the page (start.js)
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
