// ---- Waiting ----
// Anything that takes a while registers a wait: a line of text and a progress bar in the footer, and a larger copy in
// Settings. A value from 0 to 1 gives a bar that fills, no value a bar that slides, and `bar: false` text only. A `quick`
// wait is only shown once it has lasted a moment, so short jobs don't flash. A `settingsOnly` wait (a short step such as
// loading or saving the index) appears only in Settings; the footer is for long background jobs. The latest of those is
// the one in the footer.
/** @typedef {{text: string, value?: number|null, bar: boolean, quick: boolean, settingsOnly: boolean, since: number, said: number}} Wait */
/** @type {Map<string, Wait>} */
const waits = new Map();
let waitTimer = 0;
/** @param {string} key @param {string} text @param {number|null} [value] @param {{bar?: boolean, quick?: boolean, settingsOnly?: boolean}} [opts] */
function setWait(key, text, value, { bar = true, quick = false, settingsOnly = false } = {}) {
  const w = waits.get(key);
  waits.set(key, { text, value, bar, quick, settingsOnly, since: w?.since ?? performance.now(), said: w?.said ?? -1 });
  showWaits();
}
/** @param {string} key */
function endWait(key) {
  const w = waits.get(key);
  if (!w || !waits.delete(key)) return;
  if (waitShown(w) && w.bar && !w.settingsOnly) $('wait-live').textContent = 'Finished.';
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
  const list = shownWaits().filter((x) => !x.settingsOnly), w = list.at(-1);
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
/** The rows in Settings, by wait key. A row is kept and updated, not rebuilt, so its bar fills on instead of restarting. @type {Map<string, {row: HTMLElement, text: HTMLElement, bar: HTMLElement}>} */
const waitRows = new Map();
/** The waits in Settings, each with its own bar. */
function renderWaits() {
  const shown = new Set(shownWaits());
  const rows = [];
  for (const [key, w] of waits) {
    if (!shown.has(w)) continue;
    let r = waitRows.get(key);
    if (!r) {
      const row = document.createElement('div');
      row.className = 'wait big';
      const text = document.createElement('span');
      const bar = barEl();
      row.append(text, bar);
      waitRows.set(key, (r = { row, text, bar }));
    }
    r.text.textContent = w.text;
    paintBar(r.bar, w);
    rows.push(r.row);
  }
  for (const key of [...waitRows.keys()]) if (!waits.has(key) || !shown.has(/** @type {Wait} */ (waits.get(key)))) waitRows.delete(key);
  const box = $('settings-waits');
  if (rows.length !== box.children.length || rows.some((r, i) => box.children[i] !== r)) box.replaceChildren(...rows);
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
  const states = [];
  for (const id of sourceIds()) states.push(folders.has(id) ? await perm(folders.get(id) || null, 'read') : 'not chosen on this PC');
  const folderState = `${states.length} documents folder(s): ${states.join(', ')}`;
  return [
    `${all.length} documents, ${all.reduce((s, m) => s + m.pages, 0)} pages (${files.size} files seen in folder); ${probs.length} with problems, ${unreadable} unreadable; ` +
      `${consoleLog.length} errors or warnings; ${reading ? `reading now ${reading.done} of ${reading.total}` : 'not reading'}`,
    folderState,
    `watching ${watchers.size} of ${sourceIds().length} folder(s) for changes`,
    `index format ${indexFormat}, this PC's storage used ${mb(est?.usage)} of ${mb(est?.quota)}, kept when space is low: ${keptStorage === null ? 'unknown' : keptStorage ? 'yes' : 'no'}`,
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
