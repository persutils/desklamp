// ---- Field filters: "rev:M doc:0042 folder:Library type:GD page:10-20 modified:2026-03" ----
/** @typedef {{key: string, value: string, raw: string}} Filter */
const FILTER_KEYS = ['rev', 'doc', 'folder', 'type', 'page', 'modified', 'group', 'has'];
const FILTER_NAMES = { rev: 'Rev', doc: 'Document', folder: 'Folder', type: 'Type', page: 'Page', modified: 'Modified', group: 'Group', has: 'Contains' };
/** Filters about a page's content, applied by the index worker. */
const CONTENT_KEYS = ['group', 'has'];

/** Splits typed text into the words to search and the field filters in it. @param {string} q @returns {{text: string, filters: Filter[]}} */
function parseFilters(q) {
  /** @type {Filter[]} */
  const filters = [];
  const text = q.replace(/(^|\s)(rev|doc|folder|type|page|modified|group|has):("[^"]*"|\S*)/gi, (all, lead, key, v) => {
    const value = v.replace(/^"|"$/g, '').trim();
    if (value) filters.push({ key: key.toLowerCase(), value, raw: all.trim() });
    return lead;
  });
  return { text, filters };
}

/** The start and end (ms) of a date typed as 2026, 2026-03 or 2026-03-15, or null. @param {string} d @returns {[number, number]|null} */
function periodOf(d) {
  const m = d.match(/^(\d{4})(?:-(\d{1,2})(?:-(\d{1,2}))?)?$/);
  if (!m) return null;
  const y = +m[1], mo = m[2] ? +m[2] - 1 : 0, day = m[3] ? +m[3] : 1;
  const start = new Date(y, mo, day);
  const end = m[3] ? new Date(y, mo, day + 1) : m[2] ? new Date(y, mo + 1, 1) : new Date(y + 1, 0, 1);
  return [start.getTime(), end.getTime()];
}

const squash = (/** @type {string} */ x) => x.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');

/** Whether a document passes the filters about the document (page filters are applied to pages). @param {Doc} m @param {Filter[]} filters */
function passes(m, filters) {
  /** @type {Map<string, Filter[]>} */
  const byKey = new Map();
  for (const f of filters) if (f.key !== 'page' && !CONTENT_KEYS.includes(f.key)) byKey.set(f.key, [...(byKey.get(f.key) || []), f]);
  return [...byKey].every(([key, list]) => list.some((f) => {
    const v = f.value.toLowerCase();
    if (key === 'rev') return revOf(m).toLowerCase() === v.replace(/^rev\s*/, '');
    if (key === 'doc') return squash(m.name.replace(/\.pdf$/i, '')).includes(squash(v));
    if (key === 'folder') return locationOf(m.path).slice(0, -1).join('/').toLowerCase().includes(v);
    if (key === 'type') return typeOf(m).toLowerCase() === v || typeName(typeOf(m)).toLowerCase() === v;
    const op = v[0] === '>' || v[0] === '<' ? v[0] : '';
    const per = periodOf(op ? v.slice(1) : v);
    if (!per) return false;
    return op === '>' ? m.modified >= per[0] : op === '<' ? m.modified < per[0] : m.modified >= per[0] && m.modified < per[1];
  }));
}

/** Whether a page number passes the page filters ("26" or "10-20"). @param {number} n @param {Filter[]} filters */
function pagePasses(n, filters) {
  const list = filters.filter((f) => f.key === 'page');
  return !list.length || list.some((f) => {
    const m = f.value.match(/^(\d+)(?:\s*-\s*(\d+))?$/);
    return !!m && n >= +m[1] && n <= +(m[2] || m[1]);
  });
}

/** Shows each filter in the search box as a chip that removes it. @param {Filter[]} filters */
function showChips(filters) {
  const bar = $('filters');
  bar.replaceChildren();
  for (const f of filters) {
    const b = document.createElement('button');
    b.className = 'chip';
    b.setAttribute('aria-label', `Remove filter ${FILTER_NAMES[/** @type {'rev'} */ (f.key)]} ${f.value}`);
    const k = document.createElement('b');
    k.textContent = FILTER_NAMES[/** @type {'rev'} */ (f.key)];
    b.append(k, ` ${f.value} `, Object.assign(document.createElement('span'), { className: 'x', textContent: '✕', ariaHidden: 'true' }));
    b.onclick = () => { const q = $('q'); q.value = q.value.replace(f.raw, '').replace(/\s+/g, ' ').trim(); q.focus(); runSearch(); };
    bar.append(b);
  }
}

/** The group and part filters as the index worker takes them, or null. @param {Filter[]} filters */
function contentFilter(filters) {
  const g = filters.filter((f) => f.key === 'group').map((f) => f.value);
  const part = filters.some((f) => f.key === 'has' && /^part/i.test(f.value));
  return g.length || part ? { groups: g, part } : null;
}

/** Documents whose page groups are already worked out, so progress shows only the first time. @type {Set<number>} */
const flagged = new Set();
/** Works out group flags for documents, a few at a time, with progress in the footer. @param {number[]} ids */
async function prepareGroups(ids) {
  const todo = ids.filter((id) => !flagged.has(id));
  for (let i = 0; i < todo.length; i += 20) {
    $('progress').textContent = `Finding groups in documents: ${i.toLocaleString()} of ${todo.length.toLocaleString()}`;
    await call('prepare', { ids: todo.slice(i, i + 20) });
    for (const id of todo.slice(i, i + 20)) flagged.add(id);
  }
  if (todo.length) showStatus();
}

/** Results for filters with no search words: the matching documents (or pages, with a page filter), by name. @param {Filter[]} filters @returns {Results|null} */
function filterOnly(filters) {
  const all = [...documents.values()].filter((m) => !m.error && passes(m, filters));
  const docs = all.filter((m) => inScope(m)).sort((a, b) => a.name.localeCompare(b.name)).slice(0, 100);
  const asked = filters.some((f) => f.key === 'page');
  /** @type {Hit[]} */
  const hits = [];
  for (const m of docs) {
    let n = 0;
    for (let p = 1; p <= m.pages && n < 5; p++) if (asked ? pagePasses(p, filters) : p === 1) { hits.push({ id: m.id * PAGE_ID + p, tier: 3, terms: [] }); n++; }
  }
  return hits.length ? { hits, snippets: {}, pq: { slots: [], words: [], phrase: '' }, total: hits.length, matched: all.map((m) => m.id) } : null;
}

/** Suggested values for a filter field, from the documents. @param {string} key @returns {[string, string][]} value and what it means */
function valuesFor(key) {
  /** @type {Map<string, string>} */
  const out = new Map();
  const docs = [...documents.values()].filter((m) => inScope(m));
  const quote = (/** @type {string} */ v) => (/\s/.test(v) ? `"${v}"` : v);
  if (key === 'rev') for (const m of docs) { const r = revOf(m); if (r) out.set(r, ''); }
  else if (key === 'type') for (const m of docs) { const t = typeOf(m); if (t) out.set(t, typeName(t) === t ? '' : typeName(t)); }
  else if (key === 'folder') for (const m of docs) { const d = locationOf(m.path).slice(0, -1); for (let i = 1; i <= Math.min(2, d.length); i++) out.set(quote(d.slice(0, i).join('/')), ''); }
  else if (key === 'group') for (const g of groupDefs) out.set(/\s/.test(g.name) ? `"${g.name}"` : g.name, '');
  else if (key === 'has') out.set('part', 'a part number');
  else if (key === 'page') { out.set('1', 'one page'); out.set('10-20', 'a range'); }
  else if (key === 'modified') {
    const y = new Date().getFullYear();
    out.set(String(y), 'this year'); out.set(String(y - 1), 'last year'); out.set(`>${y - 1}`, `since the start of ${y - 1}`); out.set(`<${y - 1}`, `before ${y - 1}`);
  } else if (key === 'doc') out.set('', 'part of the file name, e.g. 0042');
  return [...out].sort((a, b) => a[0].localeCompare(b[0], undefined, { numeric: true })).slice(0, 12);
}
const FILTER_HINTS = { rev: 'revision', doc: 'document number', folder: 'folder', type: 'document type', page: 'page number', modified: 'date modified', group: groupDefs.length ? 'group of pages' : 'group of pages (set in Settings)', has: 'part number' };

/** The filter field being typed at the end of the search box, with the part of its value typed so far. */
const typingFilter = () => $('q').value.match(/(?:^|\s)(rev|doc|folder|type|page|modified|group|has):("?[^"\s]*)$/i);

/**
 * Opens a pop-up menu under its button, left edges aligned, kept inside the window.
 * @param {HTMLElement} pop @param {HTMLElement} button
 */
function placePop(pop, button) {
  pop.style.left = '0px';
  const room = /** @type {HTMLElement} */ (pop.offsetParent)?.clientWidth ?? innerWidth;
  pop.style.left = `${Math.max(16, Math.min(button.offsetLeft, room - pop.offsetWidth - 16))}px`;
  pop.style.top = `${button.offsetTop + button.offsetHeight + 4}px`;
}
addEventListener('resize', () => {
  if (!$('filter-pop').hidden) placePop($('filter-pop'), $('addfilter'));
  if (!$('scope-pop').hidden) placePop($('scope-pop'), $('scope'));
});

/** Lists filter fields, or the values of the field being typed. @param {boolean} [fields] */
function showFilterPop(fields = false) {
  const pop = $('filter-pop');
  const typing = fields ? null : typingFilter();
  pop.replaceChildren();
  const add = (/** @type {string} */ head, /** @type {string} */ note, /** @type {() => void} */ act) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'item';
    b.append(Object.assign(document.createElement('code'), { textContent: head }), Object.assign(document.createElement('span'), { className: 'note', textContent: note }));
    b.onclick = act;
    pop.append(b);
  };
  if (typing) {
    const key = typing[1].toLowerCase(), part = typing[2].replace(/^"/, '').toLowerCase();
    const list = valuesFor(key).filter(([v]) => v.replace(/^[<>"]/, '').toLowerCase().startsWith(part));
    if (!list.length) { pop.hidden = true; return; }
    pop.append(Object.assign(document.createElement('h2'), { textContent: `${FILTER_NAMES[/** @type {'rev'} */ (key)]}` }));
    for (const [v, note] of list) {
      if (v) add(v, note, () => { $('q').value = $('q').value.replace(/(:)"?[^"\s]*$/, (/** @type {string} */ _, /** @type {string} */ c) => `${c}${v} `); closeFilterPop(false); $('q').focus(); runSearch(); });
      else pop.append(Object.assign(document.createElement('p'), { className: 'hint', textContent: note }));
    }
  } else {
    pop.append(Object.assign(document.createElement('h2'), { textContent: 'Filter by' }));
    for (const k of FILTER_KEYS) add(`${k}:`, FILTER_HINTS[/** @type {'rev'} */ (k)], () => {
      const q = $('q'); q.value = `${q.value}${q.value && !/\s$/.test(q.value) ? ' ' : ''}${k}:`; q.focus(); showFilterPop();
    });
  }
  closeScope(false);
  $('recent-pop').hidden = true;
  pop.hidden = false;
  placePop(pop, $('addfilter'));
  $('addfilter').setAttribute('aria-expanded', 'true');
}
/** @param {boolean} [focus] */
function closeFilterPop(focus = true) { $('filter-pop').hidden = true; $('addfilter').setAttribute('aria-expanded', 'false'); if (focus) $('q').focus(); }
$('addfilter').onclick = () => ($('filter-pop').hidden ? showFilterPop(true) : closeFilterPop(false));
$('q').addEventListener('input', () => { if (typingFilter()) showFilterPop(); else if (!$('filter-pop').hidden) closeFilterPop(false); });
$('filter-pop').addEventListener('keydown', (/** @type {KeyboardEvent} */ e) => {
  const items = [...$('filter-pop').querySelectorAll('button')];
  const i = items.indexOf(/** @type {any} */ (document.activeElement));
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); items[(i + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length]?.focus(); }
  else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeFilterPop(); }
});
$('q').addEventListener('keydown', (/** @type {KeyboardEvent} */ e) => {
  if (e.key === 'ArrowDown' && !$('filter-pop').hidden) { e.preventDefault(); e.stopImmediatePropagation(); $('filter-pop').querySelector('button')?.focus(); }
  else if (e.key === 'Escape' && !$('filter-pop').hidden) { e.preventDefault(); e.stopImmediatePropagation(); closeFilterPop(false); }
}, true);

addEventListener('keydown', (e) => { if (e.key === 'Escape' && !$('filter-pop').hidden && e.target === $('addfilter')) { e.preventDefault(); e.stopPropagation(); closeFilterPop(); } }, true);
