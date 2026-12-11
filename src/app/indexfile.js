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
/** @param {string} problem shown in Settings, and on the welcome screen, until the next save or load works */
const fileTrouble = (problem) => { fileProblem = problem; setupStatus(problem); trail('index file problem'); scheduleSettings(); };
/** A short reason for an error, without any file contents. @param {any} err */
const errName = (err) => String(err?.name && err.name !== 'Error' ? err.name : err?.message || 'unknown error').slice(0, 80);
const keepFileState = (/** @type {typeof fileState} */ s) => { fileState = s; fileProblem = ''; return kvPut('indexFileState', s); };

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
  groupDefs = got.groups;
  flagged.clear();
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

/** Starts using a file: loads it (open) or saves the index into it (save as). @param {IndexFile} h @param {boolean} load */
async function useIndexFile(h, load) {
  trail(load ? 'index file opened' : 'index file chosen');
  // Ask to save to an opened file right away, while the click still counts.
  const asking = load ? h.requestPermission({ mode: 'readwrite' }).catch(() => 'denied') : null;
  indexFile = h;
  await kvPut('indexFile', h);
  await keepFileState({ at: 0, size: 0, mine: false });
  if (load) {
    const loaded = await pullIndex(true);
    if (loaded && !$('setup').hidden && documents.size) {
      $('setup-file-text').textContent = `Loaded ${documents.size.toLocaleString()} documents. Now choose your documents folder, so DeskLamp can open them and find changes.`;
      $('setup-open').hidden = true;
    } else if (loaded) await connect();
    await asking; // a question that is still open must not hold back what is shown above
  } else await pushIndex();
  await showAccess();
  scheduleSettings();
}

/**
 * Runs a picker step. Anything other than a cancelled picker is shown, instead of failing silently.
 * @param {() => Promise<void>} step @param {(text: string) => void} say where to show a problem
 */
async function picked(step, say) {
  try { await step(); } catch (err) {
    if (/** @type {any} */ (err)?.name === 'AbortError') return;
    noteConsole('picker', errName(err));
    say(`That did not work (${errName(err)}). Try again, or copy the technical details in Settings under Troubleshooting.`);
  }
}
const openIndexFile = () => picked(async () => { const [h] = await /** @type {any} */ (window).showOpenFilePicker({ id: 'index', types: INDEX_TYPES }); await useIndexFile(h, true); }, fileTrouble);
const saveIndexAs = () => picked(async () => useIndexFile(await /** @type {any} */ (window).showSaveFilePicker({ id: 'index', suggestedName: 'DeskLamp index.dlx', types: INDEX_TYPES }), false), fileTrouble);

/** Stops keeping the index in the file. The file itself is left as it is. */
async function stopIndexFile() {
  trail('index file no longer used');
  indexFile = null;
  fileProblem = '';
  await tx(db, 'kv', 'readwrite', (t) => { t.objectStore('kv').delete('indexFile'); t.objectStore('kv').delete('indexFileState'); }).catch(() => {});
  await showAccess();
  scheduleSettings();
}

/** Fills the Index file section of Settings. */
async function showIndexFile() {
  const f = indexFile;
  const allowed = f ? await granted(/** @type {any} */ (f), 'readwrite') : false;
  const s = fileState;
  const status = fileProblem || (!allowed ? 'Allow access to keep it up to date' : s.at ? 'Up to date' : 'Not saved yet');
  const saved = s.at ? `saved ${fmtWhen(s.at)} by ${s.mine ? 'this PC' : 'another PC'} · ${fmtSize(s.size)}` : '';
  const name = document.createElement('b');
  name.textContent = f?.name || '';
  if (f) $('file-state').replaceChildren(name, ` · ${[status, saved].filter(Boolean).join(' · ')}`);
  else $('file-state').textContent = 'No index file. The index is kept on this PC only.';
  $('file-open').textContent = f ? 'Open another index file' : 'Open index file';
  $('file-stop').hidden = !f;
}

$('setup-open').onclick = $('file-open').onclick = openIndexFile;
$('file-save').onclick = saveIndexAs;
$('file-stop').onclick = stopIndexFile;
// Coming back to DeskLamp picks up an index file saved on another PC in the meantime.
document.addEventListener('visibilitychange', () => { if (!document.hidden && !reading) loadNewer(); });
