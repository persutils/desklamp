// ---- Settings page: every control that used to sit in the bottom bar ----
const settingsOpen = () => document.body.dataset.view === 'settings';
const fmtSize = (/** @type {number} */ n) => (n >= 1073741824 ? `${(n / 1073741824).toFixed(1)} GB` : `${Math.max(1, Math.round(n / 1048576)).toLocaleString()} MB`);

let settingsTimer = 0;
/** Refreshes the settings page soon, if it is showing. */
function scheduleSettings() {
  if (!settingsOpen() || settingsTimer) return;
  settingsTimer = window.setTimeout(() => { settingsTimer = 0; renderSettings(); }, 300);
}

let settingsRun = 0;
async function renderSettings() {
  const run = ++settingsRun;
  const probs = problemDocuments();
  const r = reading;
  renderWaits();
  $('reading-note').textContent = r ? 'You can keep searching while documents are read.' : `The index is up to date with the folders that are allowed on this PC. ${checkNote()}`.trim();
  $('problems-count').textContent = probs.length.toLocaleString();
  $('problems-none').hidden = probs.length > 0;
  $('problems-list').replaceChildren(...probs.map((m) => {
    const li = document.createElement('li');
    li.textContent = `${shownPath(m.path)}: ${m.error || problemNote(m)}`;
    return li;
  }));
  await showIndexFile();
  if (run !== settingsRun) return; // a newer refresh is already painting
  await showFolders();
}
// Catch up with changes held back while the person was working in the folder list.
$('folders-list').addEventListener('focusout', () => setTimeout(() => { if (foldersStale && !folderListBusy()) showFolders(); }, 0));

/** Shows or hides the settings page. @param {boolean} on */
function showSettings(on) {
  if (settingsOpen() === on) return Promise.resolve();
  return changeScreen(() => {
    document.body.dataset.view = on ? 'settings' : '';
    $('settings').hidden = !on;
    trail(on ? 'open settings' : 'close settings');
    if (on) { renderSettings(); $('settings-h').focus(); } else { $('q').focus(); schedulePreview(); }
  });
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
