// ---- Search scope: search everything, or only one source or folder ----
/** @type {{src: string, dir: string}|null} */ let scope = null;
const relOf = (/** @type {Doc} */ m) => m.path.slice(sourceOf(m.path) ? sourceOf(m.path).length + 1 : 0);
const inScope = (/** @type {Doc} */ m, sc = scope) => !sc || (sourceOf(m.path) === sc.src && (!sc.dir || relOf(m).startsWith(`${sc.dir}/`)));
const scopeName = (sc = scope) => !sc ? 'Everything' : sc.dir ? sc.dir.split('/').pop() || '' : sourceLabel(sc.src);

/** @param {{src: string, dir: string}|null} sc */
function setScope(sc) {
  scope = sc;
  expanded.clear();
  $('scope-name').textContent = scopeName();
  $('scope').title = scope ? `Searching only ${[sourceLabel(scope.src), ...(scope.dir ? scope.dir.split('/') : [])].join(' › ')}` : '';
  trail(scope ? 'search scoped to a folder' : 'search scope cleared');
  if (!$('scope-pop').hidden) { fillScope(); /** @type {HTMLElement|null} */ (document.querySelector('#scope-pop button[aria-current="true"]'))?.focus(); }
  runSearch();
}

/** @param {boolean} [keepFocus] keep the focused row focused when the counts change */
function fillScope(keepFocus = false) {
  const pop = $('scope-pop');
  const at = keepFocus ? [...pop.querySelectorAll('button')].indexOf(/** @type {any} */ (document.activeElement)) : -1;
  pop.replaceChildren();
  // With words or filters typed, count only the documents that match, and leave out folders with none.
  const found = res?.matched ? new Set(res.matched) : null;
  const h = document.createElement('h2');
  h.textContent = 'Search in';
  pop.append(h);
  const docsIn = (/** @type {{src: string, dir: string}|null} */ sc) => [...documents.values()].filter((m) => inScope(m, sc) && (!found || found.has(m.id))).length;
  const same = (/** @type {{src: string, dir: string}|null} */ a, /** @type {{src: string, dir: string}|null} */ b) => (a?.src ?? null) === (b?.src ?? null) && (a?.dir ?? '') === (b?.dir ?? '');
  const add = (/** @type {string} */ text, /** @type {{src: string, dir: string}|null} */ sc, /** @type {boolean} */ kid) => {
    const count = docsIn(sc);
    if (found && !count && sc && !same(sc, scope)) return;
    const b = document.createElement('button');
    b.type = 'button';
    b.className = kid ? 'item kid' : 'item';
    b.setAttribute('aria-current', String(same(sc, scope)));
    const lab = document.createElement('span');
    lab.className = 't';
    lab.textContent = text;
    b.title = text;
    b.append(lab);
    const n = document.createElement('span');
    n.className = 'n';
    n.textContent = `${count}`;
    b.append(n);
    b.onclick = () => { if (same(sc, scope)) closeScope(); else setScope(sc); };
    pop.append(b);
  };
  add('Everything', null, false);
  for (const id of sourceIds()) add(sourceLabel(id), { src: id, dir: '' }, false);
  if (scope) {
    // The chosen folder, then the folders directly inside it.
    const here = scope.dir ? scope.dir.split('/') : [];
    const kids = new Set();
    for (const m of documents.values()) {
      if (!inScope(m)) continue;
      const rest = relOf(m).slice(scope.dir ? scope.dir.length + 1 : 0).split('/');
      if (rest.length > 1) kids.add(rest[0]);
    }
    if (here.length) add(here.join(' › '), scope, true);
    for (const k of [...kids].sort((x, y) => x.localeCompare(y))) add(k, { src: scope.src, dir: scope.dir ? `${scope.dir}/${k}` : k }, true);
  }
  if (!pop.hidden) placePop(pop, $('scope'));
  if (at >= 0) (pop.querySelectorAll('button')[at] || pop.querySelector('button[aria-current="true"]'))?.focus();
}
function openScope() { closeFilterPop(false); $('recent-pop').hidden = true; fillScope(); $('scope-pop').hidden = false; placePop($('scope-pop'), $('scope')); $('scope').setAttribute('aria-expanded', 'true'); /** @type {HTMLElement|null} */ (document.querySelector('#scope-pop button[aria-current="true"]'))?.focus(); }
/** @param {boolean} [focus] */
function closeScope(focus = true) { $('scope-pop').hidden = true; $('scope').setAttribute('aria-expanded', 'false'); if (focus) $('scope').focus(); }
$('scope').onclick = () => ($('scope-pop').hidden ? openScope() : closeScope());
addEventListener('mousedown', (e) => { if (!$('scope-pop').hidden && !(/** @type {Element} */ (e.target)).closest('#scope-pop, #scope')) closeScope(false); });
addEventListener('keydown', (e) => { if (e.key === 'Escape' && !$('scope-pop').hidden) { e.preventDefault(); closeScope(); } }, true);

/** The location of the selected document, shown above its name. @param {Doc} m */
function crumbEl(m) {
  const parts = locationOf(m.path);
  const nav = document.createElement('nav');
  nav.className = 'crumb';
  nav.setAttribute('aria-label', 'File location');
  parts.forEach((part, i) => {
    if (i) nav.append(Object.assign(document.createElement('span'), { className: 'sep', textContent: '›' }));
    const last = i === parts.length - 1;
    const s = document.createElement(last ? 'span' : 'button');
    s.textContent = part;
    if (last) { s.className = 'cur'; s.setAttribute('aria-current', 'page'); }
    else {
      s.className = 'seg';
      s.title = `Search only in ${part}`;
      s.onclick = () => setScope({ src: sourceOf(m.path), dir: parts.slice(1, i + 1).join('/') });
    }
    nav.append(s);
  });
  return nav;
}

/** @type {Doc|null} */ let crumbFor = null;

/** @param {string} text @param {(() => void)} [action] @param {string} [label] */
function showNote(text, action, label) {
  const head = $('pv-head');
  head.textContent = '';
  if (crumbFor) {
    head.append(crumbEl(crumbFor));
    const cp = document.createElement('button');
    cp.className = 'copy-path';
    cp.textContent = 'Copy path';
    cp.title = 'Copy the document location';
    const m = crumbFor;
    cp.onclick = async () => { await copyText(locationOf(m.path).join(' › ')); cp.textContent = 'Copied'; setTimeout(() => { cp.textContent = 'Copy path'; }, 1500); };
    head.append(cp);
  }
  head.append(text);
  if (action) {
    const b = document.createElement('button');
    b.textContent = label || 'Open';
    b.onclick = action;
    head.append(b);
  }
}

/** Moves to the next or previous matching page of the document being previewed. @param {number} dir */
function stepMatch(dir) {
  const cur = opts[selected]?.hit;
  if (!cur || !res) return;
  const mid = documentOf(cur.id);
  const pages = res.hits.filter((x) => documentOf(x.id) === mid).sort((x, y) => x.id - y.id);
  const next = pages[(pages.findIndex((x) => x.id === cur.id) + dir + pages.length) % pages.length];
  if (!next || next === cur) return;
  const k = opts.findIndex((o) => o.hit?.id === next.id);
  if (k >= 0) select(k);
  else { expanded.add(mid); render(next.id); }
}

async function preview() {
  const my = ++pvSeq;
  const h = opts[selected]?.hit;
  crumbFor = null;
  if (!h || !res) {
    shownId = 0;
    $('pv-head').textContent = '';
    canvas.hidden = markCanvas.hidden = true;
    return;
  }
  const m = byId.get(documentOf(h.id));
  if (!m) return;
  shownId = h.id;
  crumbFor = m;
  showNote(`${display(m)}, page ${pageOf(h.id)}`, () => openHit(h), 'Open in Edge');
  const rb = document.createElement('button');
  rb.textContent = 'Edit details';
  rb.title = 'Correct the name, revision or type (F2)';
  rb.onclick = () => rename(h);
  $('pv-head').append(rb);
  const ref = document.createElement('button');
  ref.textContent = 'Copy reference';
  ref.title = 'Copy the document name and page number, to share with a colleague (Ctrl+C in the results)';
  ref.onclick = async () => { await copyText(`${display(m)} (${m.name.replace(/\.pdf$/i, '')}), page ${pageOf(h.id)}`); ref.textContent = 'Copied'; setTimeout(() => { ref.textContent = 'Copy reference'; }, 1500); };
  const pin = document.createElement('button');
  const isPinned = () => recents('pinnedDocs').includes(m.path);
  const pinLabel = () => { pin.textContent = isPinned() ? 'Unpin' : 'Pin'; pin.setAttribute('aria-pressed', String(isPinned())); };
  pin.title = 'Keep this document on the start screen';
  pin.onclick = () => { saveRecents('pinnedDocs', isPinned() ? recents('pinnedDocs').filter((p) => p !== m.path) : [m.path, ...recents('pinnedDocs')], 20); pinLabel(); };
  pinLabel();
  $('pv-head').append(ref, pin);
  const same = res.hits.filter((x) => documentOf(x.id) === documentOf(h.id)).sort((x, y) => x.id - y.id);
  if (same.length > 1) {
    const nav = document.createElement('span');
    nav.className = 'match-nav';
    const prev = document.createElement('button');
    prev.textContent = '‹';
    prev.title = 'Previous matching page in this document (Shift+F3)';
    prev.setAttribute('aria-label', 'Previous match in this document');
    prev.onclick = () => stepMatch(-1);
    const next = document.createElement('button');
    next.textContent = '›';
    next.title = 'Next matching page in this document (F3)';
    next.setAttribute('aria-label', 'Next match in this document');
    next.onclick = () => stepMatch(1);
    const count = document.createElement('span');
    count.setAttribute('role', 'status');
    count.textContent = `Match ${same.findIndex((x) => x.id === h.id) + 1} of ${same.length}`;
    nav.append(prev, count, next);
    $('pv-head').append(nav);
  }
  const e = files.get(m.path);
  const src = sourceOf(m.path), root = folders.get(src);
  // The list of files may not be ready yet, so a document is also found by its path in a folder that is already allowed.
  const readable = !!e || (!!root && (await granted(root, 'read')));
  if (my !== pvSeq) return;
  if (!readable) {
    if (root) showNote(`${display(m)}, page ${pageOf(h.id)}. Reconnect the folder to see the page.`, async () => { await fileOf(m); schedulePreview(); }, 'Reconnect');
    canvas.hidden = markCanvas.hidden = true;
    return;
  }
  const slow = window.setTimeout(() => { if (my === pvSeq) { $('pv-wait').hidden = false; $('pv-body').setAttribute('aria-busy', 'true'); } }, 300);
  try {
    if (pv?.path !== m.path) {
      pv?.task.destroy();
      pv = null;
      pvWorker ??= newPdfWorker();
      const file = await (e ? e.file() : fileOf(m, false));
      if (!file) throw new Error('document not found');
      const task = pdfjs.getDocument({ data: await file.arrayBuffer(), worker: pvWorker, ...DOC_OPTS });
      pv = { path: m.path, task, doc: await task.promise };
    }
    if (my !== pvSeq) return;
    const page = await pv.doc.getPage(pageOf(h.id));
    const width = $('pv-body').clientWidth - 12;
    const vp = page.getViewport({ scale: width / page.getViewport({ scale: 1 }).width });
    const dpr = window.devicePixelRatio || 1;
    renderTask?.cancel();
    // Draw off-screen, then swap in at once, so a half-drawn (blank white) page is never visible.
    const buf = document.createElement('canvas');
    buf.width = Math.floor(vp.width * dpr);
    buf.height = Math.floor(vp.height * dpr);
    const t0 = performance.now();
    renderTask = page.render({ canvas: buf, viewport: vp, transform: dpr === 1 ? undefined : [dpr, 0, 0, dpr, 0, 0] });
    await renderTask.promise;
    if (my !== pvSeq) return;
    timed('page preview', performance.now() - t0);
    for (const c of [canvas, markCanvas]) {
      c.width = buf.width;
      c.height = buf.height;
      c.style.width = `${vp.width}px`;
      c.style.height = `${vp.height}px`;
    }
    canvas.getContext('2d').drawImage(buf, 0, 0);
    canvas.hidden = markCanvas.hidden = false;
    await highlight(page, vp, dpr, h);
  } catch (err) {
    if (/** @type {any} */ (err)?.name !== 'RenderingCancelledException' && my === pvSeq) showNote(`${display(m)}: the page could not be shown.`);
  } finally {
    clearTimeout(slow);
    if (my === pvSeq) { $('pv-wait').hidden = true; $('pv-body').removeAttribute('aria-busy'); }
  }
}

/** Yellow boxes over the words that matched. @param {any} page @param {any} vp @param {number} dpr @param {Hit} h */
async function highlight(page, vp, dpr, h) {
  const ctx = markCanvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, vp.width, vp.height);
  if (!res) return;
  const pq = { ...res.pq, terms: h.terms };
  ctx.fillStyle = matchMedia('(forced-colors: active)').matches ? 'Mark' : 'rgba(255, 214, 0, 0.5)';
  for (const it of (await page.getTextContent()).items) {
    if (!it.str) continue;
    const ranges = marks(it.str, pq);
    if (!ranges.length) continue;
    const t = pdfjs.Util.transform(vp.transform, it.transform);
    const fh = Math.hypot(t[2], t[3]);
    const cw = (it.width * vp.scale) / it.str.length;
    for (const [a, b] of ranges) ctx.fillRect(t[4] + a * cw - 1, t[5] - fh * 0.95, (b - a) * cw + 2, fh * 1.25);
  }
}
