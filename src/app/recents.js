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
  if (!list.length || $('q').value) { closePop(pop); return; }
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
  openPop(pop, $('q'));
}
/** @param {string} term */
function runRecent(term) { $('q').value = term; closePop($('recent-pop')); $('q').focus(); runSearch(); }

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
