// ---- Details panel: opens under the bottom bar with the library, sources, index location and technical details ----
const settingsOpen = () => !$('settings').hidden;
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
  $('log').textContent = [...trailLines().slice(-12), ...(consoleLog.length ? ['', 'Errors and warnings:', ...consoleLines().slice(-6)] : [])].join('\n');
  $('log').scrollTop = $('log').scrollHeight;
  if (run !== settingsRun) return; // a newer refresh is already painting
  await showFolders();
}
// Catch up with changes held back while the person was working in the folder list.
$('folders-list').addEventListener('focusout', () => setTimeout(() => { if (foldersStale && !folderListBusy()) showFolders(); }, 0));

/** Opens or closes the Details panel; the page above stays usable. @param {boolean} on */
function showSettings(on) {
  if (settingsOpen() === on) return Promise.resolve();
  return changeScreen(() => {
    $('settings').hidden = !on;
    $('settings-open').setAttribute('aria-expanded', String(on));
    $('settings-arrow').textContent = on ? '▾' : '▴';
    trail(on ? 'open details' : 'close details');
    if (on) renderSettings(); else $('q').focus();
    schedulePreview();
  });
}
$('settings-open').onclick = () => showSettings(!settingsOpen());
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
