// ---- Settings page: statistics and every control that used to sit in the bottom bar ----
const settingsOpen = () => document.body.dataset.view === 'settings';
const fmtSize = (/** @type {number} */ n) => (n >= 1073741824 ? `${(n / 1073741824).toFixed(1)} GB` : `${Math.max(1, Math.round(n / 1048576)).toLocaleString()} MB`);
const median = (/** @type {number[]|undefined} */ v) => (v?.length ? [...v].sort((a, b) => a - b)[v.length >> 1] : undefined);
let loadMs = 0;

/** Fills a list of statistic tiles. @param {string} id @param {[string, string, string?][]} items label, value, note */
function tiles(id, items) {
  $(id).removeAttribute('aria-busy');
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
  if (document.activeElement !== $('groups-text')) $('groups-text').value = groupDefs.map((g) => `${g.name}: ${g.words.join(', ')}`).join('\n');
  await showIndexFile();
  await showFolders();
}
// Catch up with changes held back while the person was working in the folder list.
$('folders-list').addEventListener('focusout', () => setTimeout(() => { if (foldersStale && !folderListBusy()) showFolders(); }, 0));

$('groups-save').onclick = async () => {
  groupDefs = parseGroups($('groups-text').value);
  flagged.clear();
  await call('setGroups', { groups: groupDefs });
  pushIndex();
  $('groups-note').textContent = groupDefs.length ? `Saved ${groupDefs.length} group${groupDefs.length === 1 ? '' : 's'}. Pages are sorted into them when you next use a group filter.` : 'No groups. Groups are off.';
  runSearch();
};

/** Shows or hides the settings page. @param {boolean} on */
function showSettings(on) {
  if (settingsOpen() === on) return Promise.resolve();
  return changeScreen(() => {
    document.body.dataset.view = on ? 'settings' : '';
    $('settings').hidden = !on;
    trail(on ? 'open settings' : 'close settings');
    if (on) { if (!$('tiles-search').children.length) { skeletonTiles('tiles-search', 3); skeletonTiles('tiles-pc', 3); } renderSettings(); $('settings-h').focus(); } else { $('q').focus(); schedulePreview(); }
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
