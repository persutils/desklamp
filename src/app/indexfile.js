// ---- Index file ----
// The index can also be kept in a file of your choice. Another PC that opens the same file loads it in seconds instead
// of reading every document. Each PC keeps the file up to date, and loads it again when another PC saved a newer copy.
/** @typedef {FileSystemFileHandle & {queryPermission(o: object): Promise<string>, requestPermission(o: object): Promise<string>}} IndexFile */
/** @type {IndexFile|null} */ let indexFile = null;
/** The file as this PC last saved or loaded it: modified time, size, and whether this PC saved it. */
let fileState = { at: 0, size: 0, mine: false };
let fileProblem = '';
// A type of its own, so the Windows picker filters on the extension alone: application/octet-stream is a catch-all
// type that Windows maps to its own list of extensions, which hid saved index files under the default filter.
const INDEX_TYPES = [{ description: 'DeskLamp index', accept: { 'application/x-desklamp-index': ['.dlx'] } }];
const canUseFiles = 'showOpenFilePicker' in window && 'showSaveFilePicker' in window;

/** Says on the welcome screen what DeskLamp is doing, or what went wrong. @param {string} text */
const setupStatus = (text) => { $('setup-status').textContent = text; };
/** @param {string} problem shown in Details, and on the welcome screen, until the next save or load works */
const fileTrouble = (problem) => { fileProblem = problem; setupStatus(problem); trail('index file problem'); showFileBar(); scheduleSettings(); };
/** A short reason for an error, without any file contents. @param {any} err */
const errName = (err) => String(err?.name && err.name !== 'Error' ? err.name : err?.message || 'unknown error').slice(0, 80);
const keepFileState = (/** @type {typeof fileState} */ s) => { fileState = s; fileProblem = ''; showFileBar(); return kvPut('indexFileState', s); };

/**
 * Loads the index file when another PC saved it since this PC last saved or loaded it.
 * @param {boolean} [always] load it even if this PC already has that copy @returns {Promise<boolean>} whether it was loaded
 */
async function pullIndex(always = false) {
  if (!indexFile || !(await granted(/** @type {any} */ (indexFile), 'read'))) return false;
  /** @type {File} */ let f;
  try { f = await indexFile.getFile(); } catch (err) { fileTrouble(`The index file could not be opened (${errName(err)}). Open it again, or save the index as a new file.`); return false; }
  if (!always && f.lastModified <= fileState.at) return false;
  gen++; // stop reading: the loaded index replaces this one
  reading = null;
  setWait('index', `Loading the index file (${fmtSize(f.size)})…`);
  setupStatus(`Loading the index file "${f.name}" (${fmtSize(f.size)})… If it is stored online only, it is downloaded first, which can take a minute.`);
  /** @type {string} */ let why = '';
  const got = await call('importBlob', { blob: f }).catch((err) => { why = errName(err); return null; }).finally(() => endWait('index'));
  if (!got) {
    if (why) noteConsole('index file', why);
    fileTrouble(`"${f.name}" could not be loaded${why ? ` (${why})` : ''}. It may not be a DeskLamp index, may be empty, or was saved by a different version.`);
    return false;
  }
  setupStatus('');
  trail('index file loaded');
  settings = got.settings;
  documents.clear();
  byId.clear();
  nextId = 1;
  got.documents.forEach(remember);
  for (const path of files.keys()) if (!sourceIds().includes(sourceOf(path))) files.delete(path);
  res = null;
  await keepFileState({ at: f.lastModified, size: f.size, mine: false });
  showStatus();
  showFolders(true);
  refreshSoon(true);
  scheduleSettings();
  return true;
}

/** Loads a newer index file, then checks the documents folders for anything it does not have yet. */
async function loadNewer() {
  if (await pullIndex()) await connect();
}

let pushing = Promise.resolve();
/** Saves the index to the index file, one save at a time. */
const pushIndex = () => (pushing = pushing.then(push, () => {}));
async function push() {
  if (!indexFile || !(await granted(/** @type {any} */ (indexFile), 'readwrite'))) return;
  // A newer copy from another PC wins; whatever differs in the documents folders is then read again.
  if (fileState.at && (await pullIndex())) { connect(); return; }
  setWait('file', 'Saving the index file…', undefined, { quick: true, settingsOnly: true });
  try {
    const blob = await call('exportBlob');
    const w = await indexFile.createWritable();
    await w.write(blob);
    await w.close();
    const f = await indexFile.getFile();
    await keepFileState({ at: f.lastModified, size: f.size, mine: true });
    trail('index file saved');
  } catch (err) {
    fileTrouble(`The index file could not be saved (${errName(err)}).`);
  } finally {
    endWait('file');
    scheduleSettings();
  }
}

/**
 * Starts using a file: loads it (open) or saves the index into it (a new location). Saving to an opened file needs a
 * separate allow, asked from the bar under the search box: asked right after a picker, the question can sit behind it.
 * @param {IndexFile} h @param {boolean} load
 */
async function useIndexFile(h, load) {
  trail(load ? 'index file opened' : 'index location chosen');
  indexFile = h;
  await kvPut('indexFile', h);
  await keepFileState({ at: 0, size: 0, mine: false });
  watchIndexFile();
  if (load) { if ((await pullIndex(true)) && folders.size) await connect(); } else await pushIndex();
  showSetup();
  await showAccess();
  scheduleSettings();
}

/**
 * The welcome screen has two steps: the documents folder, then where to keep the index. It closes once both are done
 * (or the browser cannot keep an index file).
 */
function showSetup() {
  if ($('setup').hidden) return;
  const dir = [...folders.values()][0];
  $('setup-folder-done').hidden = !dir;
  $('setup-folder-text').hidden = !!dir;
  if (dir) {
    const b = document.createElement('b');
    b.textContent = `✓ ${dir.name}`;
    $('setup-folder-done').replaceChildren(b, ' · Reading has started in the background.');
    $('pick').textContent = 'Choose another folder';
    $('pick').classList.remove('accent');
  }
  if (indexFile) {
    const b = document.createElement('b');
    b.textContent = `✓ ${indexFile.name}`;
    $('setup-file-text').replaceChildren(b, documents.size && !dir ? ` · ${documents.size.toLocaleString()} documents loaded. Now choose your documents folder, so DeskLamp can open them and find changes.` : ' · Kept up to date.');
  }
  if (dir && (indexFile || !canUseFiles)) $('setup').hidden = true;
}

/** Shows the index file's sync state in the bottom bar, with Allow while DeskLamp may not write to it. */
async function showFileBar() {
  const f = indexFile;
  const waiting = !!f && !(await granted(/** @type {any} */ (f), 'readwrite'));
  const s = $('file-status');
  s.hidden = !f;
  s.classList.toggle('warn', waiting || !!fileProblem);
  s.textContent = !f ? '' : fileProblem ? 'Index file problem' : waiting ? "Index file can't be updated" : fileState.at ? `Index synced ${fmtWhen(fileState.at)}` : 'Index file not saved yet';
  s.title = f ? `${f.name}: ${fileProblem || (waiting ? 'allow DeskLamp to update it, so your other PCs get your changes' : 'kept up to date')}` : '';
  $('file-allow').hidden = !waiting;
  $('file-allow').setAttribute('aria-label', `Allow DeskLamp to update the index file ${f?.name || ''}`);
}
$('file-status').onclick = () => showSettings(true).then(() => $('s-file').scrollIntoView({ block: 'nearest' }));
$('file-allow').onclick = async () => {
  const f = indexFile;
  if (!f) return;
  const r = await f.requestPermission({ mode: 'readwrite' }).catch(() => 'denied');
  trail(`index file access ${r}`);
  await showAccess();
  if (r === 'granted') { await loadNewer(); pushIndex(); }
};

// ---- Watching the index file ----
/** @type {{file: IndexFile, observer: any, timer: number} | null} */ let fileWatch = null;
/** Loads a copy saved by another PC a few seconds after it arrives, where the browser can watch files. */
function watchIndexFile() {
  const Observer = /** @type {any} */ (window).FileSystemObserver;
  fileWatch?.observer.disconnect();
  fileWatch = null;
  if (!Observer || !indexFile) return;
  /** @type {{file: IndexFile, observer: any, timer: number}} */
  const w = { file: indexFile, observer: null, timer: 0 };
  const check = () => {
    clearTimeout(w.timer);
    w.timer = window.setTimeout(async () => {
      if (fileWatch !== w) return;
      if (reading) { check(); return; }
      await pushing; // this PC's own save also shows up here; it is not newer than what was saved
      trail('index file changed, checking');
      await loadNewer();
    }, WATCH_DELAY);
  };
  w.observer = new Observer(check);
  fileWatch = w;
  w.observer.observe(indexFile).catch(() => { if (fileWatch === w) fileWatch = null; });
}

/**
 * Runs a picker step. Anything other than a cancelled picker is shown, instead of failing silently.
 * @param {() => Promise<void>} step @param {(text: string) => void} say where to show a problem
 */
async function picked(step, say) {
  try { await step(); } catch (err) {
    if (/** @type {any} */ (err)?.name === 'AbortError') return;
    noteConsole('picker', errName(err));
    say(`That did not work (${errName(err)}). Try again, or copy the technical details (Details, under Technical details).`);
  }
}
const openIndexFile = () => picked(async () => { const [h] = await /** @type {any} */ (window).showOpenFilePicker({ id: 'index', types: INDEX_TYPES }); await useIndexFile(h, true); }, fileTrouble);
const chooseLocation = () => picked(async () => useIndexFile(await /** @type {any} */ (window).showSaveFilePicker({ id: 'index', suggestedName: 'DeskLamp index.dlx', types: INDEX_TYPES }), false), fileTrouble);

/** Stops keeping the index in the file. The file itself is left as it is. */
async function stopIndexFile() {
  trail('index file no longer used');
  indexFile = null;
  watchIndexFile();
  fileProblem = '';
  await tx(db, 'kv', 'readwrite', (t) => { t.objectStore('kv').delete('indexFile'); t.objectStore('kv').delete('indexFileState'); }).catch(() => {});
  await showAccess();
  scheduleSettings();
}

/** Fills the Index location section of Details. */
async function showIndexFile() {
  const f = indexFile;
  const allowed = f ? await granted(/** @type {any} */ (f), 'readwrite') : false;
  const s = fileState;
  const status = fileProblem || (!allowed ? 'Not allowed to save yet. Press Allow in the bottom bar.' : s.at ? 'Up to date' : 'Not saved yet');
  const saved = s.at ? `saved ${fmtWhen(s.at)} by ${s.mine ? 'this PC' : 'another PC'} · ${fmtSize(s.size)}` : '';
  const name = document.createElement('b');
  name.textContent = f?.name || '';
  if (f) $('file-state').replaceChildren(name, ` · ${[status, saved].filter(Boolean).join(' · ')}`);
  else $('file-state').textContent = 'No location chosen. The index is kept on this PC only.';
  $('file-open').textContent = f ? 'Open another index file' : 'Open existing index';
  $('file-stop').hidden = !f;
}

$('setup-open').onclick = $('file-open').onclick = openIndexFile;
$('setup-save').onclick = $('file-save').onclick = chooseLocation;
$('file-stop').onclick = stopIndexFile;
// Coming back to DeskLamp picks up an index file saved on another PC in the meantime.
document.addEventListener('visibilitychange', () => { if (!document.hidden && !reading) loadNewer(); });
