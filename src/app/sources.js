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
    // Removing drops the folder's documents from the index, so it takes a second press.
    rm.onclick = () => {
      if (rm.dataset.sure) { removeSource(id); return; }
      rm.dataset.sure = '1';
      rm.textContent = `Remove ${n} documents from the index?`;
      rm.setAttribute('aria-label', rm.textContent);
      rm.onblur = () => { delete rm.dataset.sure; rm.textContent = 'Remove'; rm.setAttribute('aria-label', `Remove ${sourceLabel(id)}`); };
    };
    act.append(choose);
    if (ok) {
      const check = document.createElement('button');
      check.type = 'button';
      check.textContent = 'Check for changes';
      check.setAttribute('aria-label', `Check for changes: ${sourceLabel(id)}`);
      check.onclick = async () => { if (!reading) await connect(id); };
      act.append(check);
    }
    act.append(rm);
    li.append(text, act);
    const sub = subfolderTable(id, ok);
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
  if (fresh) showSettings(true).then(() => h.focus());
}
