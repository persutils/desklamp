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
    closePop($('recent-pop'));
    $('q').value = '';
    runSearch();
  } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'c' && $('q').selectionStart === $('q').selectionEnd && o?.hit) {
    e.preventDefault();
    const m = byId.get(documentOf(o.hit.id));
    if (m) navigator.clipboard.writeText(`${display(m)} (${m.name.replace(/\.pdf$/i, '')}), page ${pageOf(o.hit.id)}`);
  } else if (e.key === 'F2' && o?.hit) {
    e.preventDefault();
    rename(o.hit);
  }
});
$('pick').onclick = $('add-folder').onclick = () => picked(async () => {
  const h = await /** @type {any} */ (window).showDirectoryPicker({ id: 'documents', mode: 'read', startIn: 'documents' });
  setupStatus(`Opening "${h.name}"…`);
  await useFolder(h);
  setupStatus('');
}, (text) => { setupStatus(text); sourcesNote(text); });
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
export {}; // the only part that waits at the top level, so the only part that is a module for the type check
setWait('load', 'Loading the index…', undefined, { settingsOnly: true });
lastChanges = (await kvGet('lastChanges')) || null;
const initStart = performance.now();
const init = await call('init');
loadMs = performance.now() - initStart;
timed('index load from this PC', loadMs);

indexFormat = init.format;
groupDefs = init.groups || [];
settings = init.settings; // init clears saved data first if an older, incompatible version made it
for (const m of await tx(db, 'documents', 'readonly', (t) => t.objectStore('documents').getAll())) remember(m);
folders = new Map(Object.entries((await kvGet('folders')) || ((await kvGet('folder')) ? { '': await kvGet('folder') } : {})));
if (!('showDirectoryPicker' in window)) {
  for (const id of ['pick', 'add-folder']) $(id).hidden = true;
  $('pick-unsupported').hidden = false;
}
if (!canUseFiles) $('setup-file').hidden = $('file-section').hidden = true;
indexFile = (await kvGet('indexFile')) || null;
fileState = (await kvGet('indexFileState')) || fileState;
if (!folders.size && !documents.size && !files.size) $('setup').hidden = false;
await showFolders(true);
await showAccess();
showStatus();
endWait('load');
$('boot').remove();
$('q').focus();
timed('startup until ready', performance.now());
trail('page ready');
if ($('q').value.trim()) runSearch(); // typed before the page was ready
await pullIndex(); // an index file saved on another PC since this PC last used it
connect();

// A new search: back to the search box with nothing typed, from the taskbar shortcut ("?new=1").
function newSearch() {
  const go = () => { $('q').value = ''; runSearch(); $('q').focus(); };
  if (settingsOpen()) showSettings(false);
  go();
}
if (new URLSearchParams(location.search).has('new')) newSearch();

// Launched from Windows: "Open with DeskLamp" on a PDF searches for that document by its name, and the shortcut starts a
// new search. A plain browser tab has no launch queue, so nothing happens there.
/** @type {any} */ (window).launchQueue?.setConsumer(async (/** @type {any} */ launch) => {
  const handle = launch.files?.[0];
  if (handle) {
    trail('opened with a document');
    const name = String((await handle.getFile().catch(() => handle)).name || '').replace(/\.pdf$/i, '').trim();
    if (name) {
      const go = () => { $('q').value = name; runSearch(); $('q').focus(); };
      if (settingsOpen()) showSettings(false);
      go();
    }
  } else if (launch.targetURL && new URL(launch.targetURL).searchParams.has('new')) newSearch();
});

// Ask the browser to keep the saved index when disk space runs low. Not every browser or mode answers yes; searching works either way.
navigator.storage?.persist?.().then((ok) => { keptStorage = ok; }, () => {});

// Over http(s) the page can be installed as an app, which keeps folder access between visits.
if ('serviceWorker' in navigator && location.protocol !== 'file:') navigator.serviceWorker.register('sw.js').catch(() => {});
