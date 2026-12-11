// ---- Search and results ----
let busy = false, again = false, lastRefresh = 0;
async function runSearch(keepId = 0) {
  if (busy) { again = true; return; }
  busy = true;
  // Placeholders only if the search takes noticeable time, so quick searches do not flash.
  const slow = window.setTimeout(showResultsSkeleton, 120);
  do {
    again = false;
    if (scope && !sourceIds().includes(scope.src)) setScope(null);
    const { text: q, filters } = parseFilters($('q').value);
    showChips(filters);
    const t0 = performance.now();
    const pf = contentFilter(filters);
    const byFilter = filters.some((f) => f.key !== 'page' && !CONTENT_KEYS.includes(f.key));
    const ids = (/** @type {(m: Doc) => boolean} */ keep) => [...documents.values()].filter(keep).map((m) => m.id);
    if (pf) await prepareGroups(ids((m) => !m.error && inScope(m) && passes(m, filters)));
    const r = !q.trim() && pf ? await call('groupPages', { pf, docs: ids((m) => !m.error && inScope(m) && passes(m, filters)) }) : !q.trim() && filters.length ? filterOnly(filters) : q.trim() ? await call('search', {
      q,
      docs: byFilter ? ids((m) => passes(m, filters)) : undefined,
      scoped: scope ? ids((m) => inScope(m)) : undefined,
      pf,
    }) : null;
    if (r && filters.some((f) => f.key === 'page')) { r.hits = r.hits.filter((/** @type {Hit} */ h) => pagePasses(pageOf(h.id), filters)); r.total = r.hits.length; }
    if (r) { timed('search', performance.now() - t0); trail(`search, ${r.total} matching pages`); }
    if (again) continue;
    const keep = keepId && r?.hits.findIndex((/** @type {Hit} */ h) => h.id === keepId);
    res = r;
    if (isOpen($('scope-pop'))) fillScope(true);
    if (!keepId) { expanded.clear(); copies.clear(); }
    render(keep && keep > 0 ? keepId : 0);
  } while (again);
  clearTimeout(slow);
  hideResultsSkeleton();
  busy = false;
}

function showResultsSkeleton() {
  const sk = $('results-sk');
  if (!sk.hidden || !$('q').value.trim()) return;
  sk.replaceChildren(...Array.from({ length: 3 }, () => {
    const g = document.createElement('div');
    g.className = 'group';
    g.append(...skLines('w60 lg', 'w30'));
    for (let i = 0; i < 2; i++) {
      const row = document.createElement('div'), txt = document.createElement('div');
      row.className = 'skrow';
      txt.append(...skLines('', 'w80'));
      row.append(...skLines('w100'), txt);
      g.append(row);
    }
    return g;
  }));
  sk.hidden = false;
  $('list').setAttribute('aria-busy', 'true');
}
function hideResultsSkeleton() {
  $('results-sk').hidden = true;
  $('list').removeAttribute('aria-busy');
}

/** While reading, update the results now and then so new documents show up. @param {boolean} [now] */
function refreshSoon(now = false) {
  if (!$('q').value.trim() || (!now && performance.now() - lastRefresh < 3000)) return;
  lastRefresh = performance.now();
  runSearch(opts[selected]?.hit?.id || -1);
}

/** @param {HTMLElement} el @param {{h: string, hm: number[][], t: string, m: number[][]}|undefined} s */
function fillSnippet(el, s) {
  if (!s) { el.textContent = ''; return; }
  /** @param {HTMLElement} to @param {string} t @param {number[][]} m */
  const put = (to, t, m) => {
    let at = 0;
    for (const [a, b] of m) {
      to.append(t.slice(at, a));
      const mk = document.createElement('mark');
      mk.textContent = t.slice(a, b);
      to.append(mk);
      at = b;
    }
    to.append(t.slice(at));
  };
  if (s.h) {
    const h = document.createElement('strong');
    h.className = 'sh';
    put(h, s.h, s.hm);
    el.append(h);
  }
  const body = document.createElement('span');
  body.className = 'sb';
  put(body, s.t, s.m);
  el.append(body);
}

/** True when the results differ in match type, so the label tells them apart. */
function mixedTiers() {
  const hits = res?.hits;
  return !!hits && hits.some((x) => x.tier !== hits[0].tier);
}

/** @param {Hit} h */
function optEl(h) {
  const el = document.createElement('div');
  el.className = 'opt';
  el.setAttribute('role', 'option');
  el.id = `r${h.id}`;
  const n = pageOf(h.id);
  const m = byId.get(documentOf(h.id));
  const printed = m?.printed?.[n - 1];
  const pg = document.createElement('span');
  pg.className = 'p';
  pg.textContent = `p. ${n}`;
  if (printed && parseInt(printed, 10) !== n) pg.title = `Printed page ${printed}`, pg.textContent += ` (${printed})`;
  const sec = sectionAt(m?.sections, n);
  const section = `${sec ? `${m?.detected ? '≈ ' : ''}${sec}` : ''}${h.tier < (res?.hits[0]?.tier ?? 0) ? `${sec ? ' · ' : ''}${['', 'some words', 'all words'][h.tier]}` : ''}`;
  const sc = document.createElement('span');
  sc.className = 's';
  sc.textContent = section;
  sc.title = section;
  const sn = document.createElement('div');
  sn.className = 'sn';
  fillSnippet(sn, res?.snippets[h.id]);
  if (!res?.snippets[h.id]) { const l = document.createElement('div'); l.className = 'sk-lines'; l.append(...skLines('', 'w80')); sn.append(l); }
  el.append(pg, ...(section ? [sc] : []), sn);
  const i = opts.length;
  opts.push({ el, hit: h });
  el.onclick = () => { askNext(); select(i); $('q').focus(); };
  el.ondblclick = () => openHit(h);
  return el;
}

/** @param {Doc|undefined} m @param {string} [label] */
function groupEl(m, label) {
  const g = document.createElement('div');
  g.className = 'group';
  g.setAttribute('role', 'group');
  if (label) {
    g.classList.add('top');
    const l = document.createElement('div');
    l.className = 'label';
    l.setAttribute('aria-hidden', 'true');
    l.textContent = label;
    g.append(l);
  }
  const head = document.createElement('div');
  head.className = 'gh';
  head.setAttribute('aria-hidden', 'true'); // the group's aria-label carries the same text; a listbox may only hold options
  const h2 = document.createElement('h2');
  h2.textContent = m ? display(m) : 'Document';
  head.append(h2);
  const rev = m && revOf(m);
  if (rev) head.append(Object.assign(document.createElement('span'), { className: 'rev', textContent: `Rev ${rev}` }));
  const spoken = [h2.textContent, rev && `Rev ${rev}`].filter(Boolean).join(', ');
  g.append(head);
  if (m) {
    g.dataset.path = m.path;
    const loc = shownPath(m.path).replace(/\.pdf$/i, '');
    const l = document.createElement('div');
    l.className = 'loc';
    l.setAttribute('aria-hidden', 'true');
    l.textContent = loc;
    l.title = locationOf(m.path).join(' › ');
    g.append(l);
  }
  g.setAttribute('aria-label', [spoken, m && shownPath(m.path).replace(/\.pdf$/i, '')].filter(Boolean).join(', '));
  return g;
}

/** @param {number} [keepId] */
/** @type {'best'|'newest'|'name'} */
let sortBy = (() => { const v = (() => { try { return localStorage.getItem('sortBy'); } catch { return null; } })(); return v === 'newest' || v === 'name' ? v : 'best'; })();

/** Orders whole documents by date or name; pages keep their order inside a document. @param {Hit[]} hits */
function sorted(hits) {
  if (sortBy === 'best') return hits;
  const first = new Map(); // document -> its pages, in the order they were found
  for (const h of hits) { const id = documentOf(h.id); if (!first.has(id)) first.set(id, []); first.get(id).push(h); }
  const doc = (/** @type {number} */ id) => byId.get(id);
  const ids = [...first.keys()].sort(sortBy === 'newest'
    ? (x, y) => (doc(y)?.modified || 0) - (doc(x)?.modified || 0)
    : (x, y) => {
      const dx = doc(x), dy = doc(y);
      return (dx ? display(dx) : '').localeCompare(dy ? display(dy) : '', undefined, { numeric: true, sensitivity: 'base' });
    });
  return ids.flatMap((id) => first.get(id));
}

function render(keepId = 0) {
  renderStart();
  const box = $('results');
  box.replaceChildren();
  box.dataset.q = res ? $('q').value : '';
  opts = [];
  $('q').setAttribute('aria-expanded', String(!!res?.hits.length));
  $('empty').textContent = res && !res.hits.length ? `No results for “${$('q').value.trim()}”${scope ? ` in ${scopeName()}` : ''}.` : '';
  renderTips();
  renderParts();
  $('sortbar').hidden = !res?.hits.length;
  $('sort').value = sortBy;
  if (!res?.hits.length) { selected = 0; $('types').replaceChildren(); showStatus(); preview(); return; }
  const hits = sorted(typeButtons(res.hits));
  /** @type {Map<number, Hit[]>} */
  const groups = new Map();
  for (const h of hits) {
    const id = documentOf(h.id);
    if (!groups.has(id)) groups.set(id, []);
    groups.get(id)?.push(h);
  }
  const top = hits[0];
  const tg = groupEl(byId.get(documentOf(top.id)), sortBy === 'best' ? 'Top Hit' : sortBy === 'newest' ? 'Newest' : 'First by name');
  tg.append(optEl(top));
  box.append(tg);
  /** @type {number[]} */
  const need = res.snippets[top.id] ? [] : [top.id];
  // Copies of one document (same file name in another folder or revision) are folded under the first one found.
  /** @type {Map<string, number[]>} */
  const byKey = new Map([[copyKey(byId.get(documentOf(top.id)) || /** @type {Doc} */ ({ name: '' })), [documentOf(top.id)]]]);
  for (const mid of groups.keys()) {
    const k = copyKey(byId.get(mid) || /** @type {Doc} */ ({ name: '' }));
    const list = byKey.get(k);
    if (!list) byKey.set(k, [mid]); else if (!list.includes(mid)) list.push(mid);
  }
  /** @param {number} mid @param {Hit[]} rest @param {HTMLElement} g */
  const addPages = (mid, rest, g) => {
    const all = expanded.has(mid);
    for (const h of all ? rest : rest.slice(0, PAGES_SHOWN)) {
      g.append(optEl(h));
      if (!res?.snippets[h.id]) need.push(h.id);
    }
    if (rest.length > PAGES_SHOWN && !all) {
      const more = document.createElement('div');
      more.className = 'opt more';
      more.setAttribute('role', 'option');
      more.id = `m${mid}`;
      more.textContent = `Show ${rest.length - PAGES_SHOWN} more pages`;
      const i = opts.length;
      opts.push({ el: more, more: mid });
      more.onclick = () => { select(i); expand(mid); $('q').focus(); };
      g.append(more);
    }
  };
  /** The line under a document that names its other copies. @param {string} key @param {HTMLElement} g */
  const addCopies = (key, g) => {
    const others = (byKey.get(key) || []).slice(1);
    if (!others.length || copies.has(key)) return;
    const el = document.createElement('div');
    el.className = 'opt also';
    el.setAttribute('role', 'option');
    el.id = `c${others[0]}`;
    const where = others.map((o) => {
      const d = byId.get(o);
      return d ? [locationOf(d.path).slice(0, -1).join(' › '), revOf(d) && `Rev ${revOf(d)}`].filter(Boolean).join(' · ') : '';
    }).join('; ');
    const pages = others.reduce((n, o) => n + (groups.get(o)?.length || 0), 0);
    el.textContent = `Also in ${where} (${pages} matching page${pages === 1 ? '' : 's'})`;
    const i = opts.length;
    opts.push({ el, copies: key });
    el.onclick = () => { select(i); showCopies(key); $('q').focus(); };
    g.append(el);
  };
  const topKey = copyKey(byId.get(documentOf(top.id)) || /** @type {Doc} */ ({ name: '' }));
  let topLine = true;
  let shown = 0;
  for (const [mid, hs] of groups) {
    const d = byId.get(mid);
    const key = d ? copyKey(d) : '';
    const list = byKey.get(key) || [mid];
    if (list[0] !== mid && !copies.has(key)) continue; // a copy, folded under the first
    const rest = hs.filter((h) => h !== top);
    if (!rest.length) continue;
    if (++shown > 40) break;
    const g = groupEl(d);
    addPages(mid, rest, g);
    if (list[0] === mid) { addCopies(key, g); if (key === topKey) topLine = false; }
    box.append(g);
  }
  if (topLine && byKey.get(topKey)) addCopies(topKey, tg);
  if (need.length) loadSnippets(need);
  const k = keepId ? opts.findIndex((o) => o.hit?.id === keepId) : -1;
  select(k >= 0 ? k : 0, k >= 0);
  showStatus();
}

/**
 * Buttons to narrow results to one document type, with how many documents of each matched.
 * Returns the hits for the chosen type.
 * @param {Hit[]} hits
 */
function typeButtons(hits) {
  /** @type {Map<string, Set<number>>} */
  const types = new Map();
  for (const h of hits) {
    const m = byId.get(documentOf(h.id));
    const t = m ? typeOf(m) : '';
    if (!types.has(t)) types.set(t, new Set());
    types.get(t)?.add(documentOf(h.id));
  }
  if (!types.has(typeFilter)) typeFilter = '*';
  const bar = $('types');
  bar.replaceChildren();
  if (types.size > 1) {
    const all = new Set(hits.map((h) => documentOf(h.id))).size;
    for (const [t, n] of [['*', all], ...[...types].sort((a, b) => b[1].size - a[1].size).map(([t, ms]) => [t, ms.size])]) {
      const b = document.createElement('button');
      b.textContent = `${t === '*' ? 'All' : t ? typeName(String(t)) : 'Other'} ${n}`;
      b.setAttribute('aria-pressed', String(t === typeFilter));
      b.dataset.type = String(t);
      b.onclick = () => { typeFilter = String(t); render(); $('q').focus(); };
      bar.append(b);
    }
  }
  return typeFilter === '*' ? hits : hits.filter((h) => { const m = byId.get(documentOf(h.id)); return (m ? typeOf(m) : '') === typeFilter; });
}

/** @param {number[]} ids */
async function loadSnippets(ids) {
  const r = res;
  if (!r) return;
  const byHit = new Map(r.hits.map((h) => [h.id, h]));
  const got = await call('snippets', { q: parseFilters($('q').value).text, hits: ids.map((id) => ({ id, terms: byHit.get(id)?.terms || [] })) });
  if (r !== res) return;
  Object.assign(r.snippets, got);
  for (const o of opts) {
    if (o.hit && !got[o.hit.id]) o.el.querySelector('.sn .sk-lines')?.remove();
    if (o.hit && got[o.hit.id]) { const sn = /** @type {HTMLElement} */ (o.el.querySelector('.sn')); sn.replaceChildren(); fillSnippet(sn, got[o.hit.id]); }
  }
}

/** @param {string} key */
function showCopies(key) {
  copies.add(key);
  render(opts[selected]?.hit?.id || 0);
}

/** @param {number} mid */
function expand(mid) {
  expanded.add(mid);
  render(opts[selected]?.hit?.id || 0);
  // Move to the first page that was hidden (the 3rd in the group; the Top Hit card comes first).
  const inGroup = opts.map((o, i) => (i > 0 && o.hit && documentOf(o.hit.id) === mid ? i : -1)).filter((i) => i >= 0);
  if (inGroup[PAGES_SHOWN] !== undefined) select(inGroup[PAGES_SHOWN]);
}

/** @param {number} i @param {boolean} [quiet] keep the preview if the same page */
function select(i, quiet = false) {
  if (!opts.length) return;
  selected = Math.max(0, Math.min(opts.length - 1, i));
  opts.forEach((o, k) => o.el.setAttribute('aria-selected', String(k === selected)));
  const o = opts[selected];
  $('q').setAttribute('aria-activedescendant', o.el.id);
  o.el.scrollIntoView({ block: 'nearest' });
  if (!quiet || o.hit?.id !== shownId) schedulePreview();
}

/** @param {Hit} h */
async function openHit(h) {
  const m = byId.get(documentOf(h.id));
  if (!m) return;
  trail('open result in a new tab');
  rememberSearch();
  remember2('recentDocs', m.path);
  const f = await fileOf(m);
  if (!f) return;
  const url = URL.createObjectURL(f);
  window.open(`${url}#page=${pageOf(h.id)}`, '_blank');
  setTimeout(() => URL.revokeObjectURL(url), 300000);
  call('opened', { documentId: m.id });
}

/** Lets you correct a document's name, revision and type; empty fields go back to automatic. @param {Hit} h */
function rename(h) {
  trail('edit details');
  const m = byId.get(documentOf(h.id));
  if (!m) return;
  const d = $('edit');
  const f = fixOf(m);
  $('edit-file').textContent = m.path;
  $('edit-title').value = f.title || '';
  $('edit-title').placeholder = m.title || m.name.replace(/\.pdf$/i, '');
  $('edit-rev').value = f.rev || '';
  $('edit-rev').placeholder = m.rev || 'none found';
  $('edit-type').value = f.type || '';
  $('edit-type').placeholder = autoType(m) || 'none found';
  const code = typeOf(m);
  $('edit-typename-wrap').hidden = !code;
  $('edit-typename-code').textContent = code;
  $('edit-typename').value = settings.typeNames[code] || '';
  d.returnValue = '';
  d.onclose = async () => {
    if (d.returnValue !== 'save') return;
    const fix = { title: $('edit-title').value.trim(), rev: $('edit-rev').value.trim(), type: $('edit-type').value.trim().toUpperCase() };
    const type = { code: fix.type || autoType(m), name: $('edit-typename').value.trim() };
    settings = await call('fix', { document: m, fix, typeName: type });
    pushIndex();
    render(h.id);
  };
  d.showModal();
}

// ---- Preview ----
const canvas = $('pv-canvas'), markCanvas = $('pv-marks');
/** @type {{path: string, task: any, doc: any}|null} */ let pv = null;
/** @type {any} */ let pvWorker = null;
/** @type {any} */ let renderTask = null;
let pvTimer = 0, pvSeq = 0, shownId = 0;
const schedulePreview = () => { clearTimeout(pvTimer); pvTimer = setTimeout(preview, 100); };

/** Where a document is: the source name, its folders, then the file name. @param {string} path */
function locationOf(path) {
  const id = sourceOf(path);
  return [sourceLabel(id), ...path.slice(id ? id.length + 1 : 0).split('/')];
}
