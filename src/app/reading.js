// ---- Reading PDFs ----
/** Saves the index on this PC, with a notice if it takes a moment. */
const saveIndex = async () => {
  setWait('store', 'Saving the index on this PC…', undefined, { quick: true, settingsOnly: true });
  try { return await call('save'); } finally { endWait('store'); }
};

/** @param {Entry[]} todo @param {number} g */
async function readAll(todo, g) {
  if (!todo.length) { await saveIndex(); showStatus(); return; }
  const st = reading = { done: 0, total: todo.length, bytes: 0, totalBytes: todo.reduce((s, e) => s + e.size, 0), start: performance.now() };
  const readers = Math.min(4, Math.max(1, (navigator.hardwareConcurrency || 2) - 1));
  let next = 0;
  let saved = performance.now();
  showStatus();
  await Promise.all(Array.from({ length: readers }, async () => {
    const w = newPdfWorker();
    while (next < todo.length && g === gen) {
      const e = todo[next++];
      await readOne(e, w, g);
      st.done++;
      st.bytes += e.size;
      showStatus();
      refreshSoon();
      if (performance.now() - saved > 120000) { saved = performance.now(); await saveIndex(); }
    }
    w.destroy();
  }));
  if (g !== gen) return;
  timed(`read ${todo.length} documents`, performance.now() - st.start);
  trail(`finished reading ${todo.length} documents`);
  reading = null;
  await saveIndex();
  showStatus();
  refreshSoon(true);
}

/** @param {Entry} e @param {any} w @param {number} g */
async function readOne(e, w, g) {
  const old = documents.get(e.path);
  /** @type {Doc} */
  const m = { id: old?.id ?? nextId++, path: e.path, name: e.name, title: '', size: e.size, modified: e.modified, pages: 0, empty: 0 };
  /** @type {string[]} */
  const pages = [];
  /** @type {Diag} */
  const diag = m.diag = { empty: [], ts: 'file name', sz: [0, 0], pr: [0, 0], bm: 0, hd: 0, rv: 0 };
  /** @type {string[]} Page numbers printed alone ("7", "Page 7", "- 7 -"), per page. */
  const bare = [];
  let task = null;
  try {
    task = pdfjs.getDocument({ data: await (await e.file()).arrayBuffer(), worker: w, ...DOC_OPTS });
    const doc = await task.promise;
    const info = /** @type {any} */ (await doc.getMetadata().catch(() => null))?.info;
    const [marks, dropped] = await sectionsOf(doc);
    m.sections = marks;
    diag.jk = dropped;
    m.detected = !m.sections.length;
    diag.bm = m.sections.length;
    m.printed = [];
    for (let p = 1; p <= doc.numPages && g === gen; p++) {
      const page = await doc.getPage(p);
      const tc = await page.getTextContent();
      const t = pageText(tc.items);
      if (p === 1) {
        const raw = titleOf(tc.items, info?.Title);
        m.title = cleanTitle(raw);
        if (m.title !== raw) diag.tr = 1;
        const hs = /** @type {any[]} */ (tc.items).filter((i) => i.str?.trim()).map((i) => Math.round(Math.hypot(i.transform[2], i.transform[3]))).sort((a, b) => a - b);
        diag.sz = [hs[Math.floor(hs.length / 10)] || 0, hs[hs.length - 1] || 0];
        const meta = typeof info?.Title === 'string' ? info.Title.trim().slice(0, 120) : '';
        diag.ts = !m.title ? 'file name' : m.title === meta ? 'metadata' : 'heading';
      }
      if (p <= 2 && !m.rev) {
        m.rev = revisionOf(t, e.name);
        if (m.rev && !diag.rl) diag.rl = edgeOf(t, /\b(?:rev|revision)\b|\b[A-Z0-9]{1,3}\s+\d+\s*\/\s*\d+/i) || 'x';
      }
      if (!diag.pp && /\b\d{1,4}\s*(?:of|\/)\s*\d{1,4}\b/i.test(t) && printedPage(t, doc.numPages)) diag.pp = edgeOf(t, /\b\d{1,4}\s*(?:of|\/)\s*\d{1,4}\b/i) || 'x';
      const of = printedPage(t, doc.numPages);
      m.printed.push(of);
      const alone = of ? '' : bareNumber(t) || edgeCount(t);
      bare.push(alone);
      if (alone && !diag.pp) diag.pp = edgeOf(t, BARE_PAGE) || 'x';
      if (m.detected && m.sections.length < 500) {
        const [found, junk] = headingsOf(tc.items);
        diag.jk = (diag.jk || 0) + junk;
        for (const [depth, title] of found) m.sections.push([p, depth, title]);
      }
      page.cleanup();
      if (t.trim().length < 20) { m.empty++; if (diag.empty.length < 40) diag.empty.push(p); }
      pages.push(t);
    }
  } catch (err) {
    m.error = /** @type {any} */ (err)?.name === 'PasswordException' ? 'password protected' : 'could not be read';
    diag.err = `${/** @type {any} */ (err)?.name || 'Error'}: ${String(/** @type {any} */ (err)?.message || '').slice(0, 100)}`;
  } finally {
    task?.destroy();
  }
  if (g !== gen) return;
  m.pages = pages.length;
  if (m.detected) { diag.hd = m.sections?.length || 0; diag.bm = 0; }
  diag.pr[0] = (m.printed || []).filter(Boolean).length;
  diag.rv = m.rev ? 1 : 0;
  if (!m.sections?.length) { delete m.sections; delete m.detected; }
  // Trust printed page numbers only when most pages show them with the same total.
  const totals = (m.printed || []).map((x) => x.split(' of ')[1]).filter(Boolean);
  const total = totals.sort((a, b) => totals.filter((t) => t === b).length - totals.filter((t) => t === a).length)[0];
  if (total && totals.filter((t) => t === total).length >= Math.max(2, m.pages / 2)) {
    m.printed = (m.printed || []).map((x) => (x.endsWith(` of ${total}`) ? x : ''));
    diag.pr[1] = 1;
  } else {
    // Numbers printed alone are trusted when they keep a steady offset from the PDF page: the most
    // common offset across the document, or the offset of a neighbouring page (numbering may restart
    // per chapter, and cover and front matter may be unnumbered).
    const offsets = bare.map((x, i) => (x ? Number(x) - (i + 1) : NaN));
    const found = offsets.filter((o) => !Number.isNaN(o));
    const best = found.sort((a, b) => found.filter((o) => o === b).length - found.filter((o) => o === a).length)[0];
    const near = (/** @type {number} */ i) => {
      for (let d = 1; d <= 3; d++) if (offsets[i - d] === offsets[i] || offsets[i + d] === offsets[i]) return true;
      return false;
    };
    const fits = bare.map((x, i) => (x && (offsets[i] === best || near(i)) ? x : ''));
    if (fits.filter(Boolean).length >= Math.max(3, m.pages / 3)) {
      m.printed = fits;
      diag.pr[1] = 1;
      diag.pi = 1;
    } else delete m.printed;
  }
  const kept = stripRepeats(pages);
  diag.edge = edgePatterns(pages);
  diag.rm = pages.reduce((n, t, i) => n + t.split('\n').length - kept[i].split('\n').length, 0);
  const diff = await call('add', { document: m, pages: kept });
  if (!m.error) batch.push({ path: m.path, status: old ? 'changed' : 'new', pages: m.pages, ...(old && { before: { size: old.size, modified: old.modified, pages: old.pages, title: old.title, rev: old.rev || '' }, after: { size: m.size, modified: m.modified, pages: m.pages, title: m.title, rev: m.rev || '' }, changedPages: diff?.changedPages ?? 0 }) });
  remember(m);
}

/**
 * A friendly name from the first page: the text set clearly larger than the rest (a heading),
 * skipping a short banner above it, else the PDF's own title if it looks like a real one,
 * else '' (the file name is used).
 * @param {any[]} items @param {unknown} meta
 */
function titleOf(items, meta) {
  const runs = items.filter((i) => i.str?.trim()).map((i) => ({ s: i.str.trim(), h: Math.round(Math.hypot(i.transform[2], i.transform[3])) }));
  const sizes = runs.map((r) => r.h).sort((a, b) => a - b);
  const typical = sizes[Math.floor(sizes.length / 10)] || 0; // body text: near the small end
  const groups = [...new Set(sizes)].filter((h) => h > typical * 1.25).sort((a, b) => b - a)
    .map((h) => runs.filter((r) => r.h === h).map((r) => r.s).join(' ').replace(/\s+/g, ' ').trim())
    .filter((t) => /\p{L}{2}/u.test(t) && !/^(confidential|restricted|proprietary)\b/i.test(t) && !NOT_TITLE.test(t));
  const words = (/** @type {string} */ t) => t.split(' ').length;
  const t = groups.length > 1 && words(groups[0]) <= 3 ? groups[1] : groups[0];
  if (t && t.length > 3) return t.slice(0, 120);
  const m = typeof meta === 'string' ? meta.trim() : '';
  return m.length > 3 && !/^(microsoft|untitled)|\.(docx?|pdf|xlsx?)$/i.test(m) && !NOT_TITLE.test(m) && !PATHLIKE.test(m) ? m.slice(0, 120) : '';
}

/** A revision or date field that the cover form puts on the same line as the title. */
const TITLE_FIELDS = /\s+(?:[-\u2013\u2014:|,]\s*)?(?:revision|rev\.?|issue|edition|date\s+of\s+(?:issue|revision)|revision\s+date|effective\s+date)\b.*$/i;

/** A title without trailing revision/date fields; '' when nothing meaningful is left. @param {string} t */
function cleanTitle(t) {
  const c = t.replace(TITLE_FIELDS, '').replace(/[\s\-\u2013\u2014:|,]+$/, '').trim();
  return /\p{L}{2}/u.test(c) && c.length > 3 ? c : '';
}

/** Words that head a page but do not name the document. */
const NOT_TITLE = /^(?:(?:table\s+of\s+)?contents?|index|list\s+of\s+(?:figures|tables|effective\s+pages)|record\s+of\s+revisions?|revision\s+(?:history|record)|page\s+\d+)\s*$/i;
/** A file path left in the PDF's title by the program that made it. */
const PATHLIKE = /^(?:[A-Za-z]:[\\/]|\\\\|\/|~\/)|[\\/][^\\/]+\.\w{2,5}$/;

/**
 * The document's bookmarks as [page, depth, title], in page order (up to 500), and how many
 * were dropped because they are not headings (a bare number, a bracketed label like "[NOTE]").
 * @param {any} doc @returns {Promise<[any[][], number]>}
 */
async function sectionsOf(doc) {
  /** @type {any[][]} */
  const out = [];
  let dropped = 0;
  /** @param {any[]} items @param {number} depth */
  const walk = async (items, depth) => {
    for (const it of items || []) {
      if (out.length >= 500) return;
      try {
        const dest = typeof it.dest === 'string' ? await doc.getDestination(it.dest) : it.dest;
        const ref = Array.isArray(dest) ? dest[0] : null;
        const page = ref === null ? 0 : typeof ref === 'number' ? ref + 1 : (await doc.getPageIndex(ref)) + 1;
        const title = String(it.title || '').trim().replace(/\s+/g, ' ');
        if (page && title) { if (junkHeading(title)) dropped++; else out.push([page, depth, title]); }
      } catch { /* bookmark without a usable page */ }
      if (depth < 3) await walk(it.items, depth + 1);
    }
  };
  await walk(await doc.getOutline().catch(() => null), 0);
  return [out.sort((a, b) => a[0] - b[0]), dropped];
}

/** A "heading" that is only a number or a bracketed label such as "[NOTE]". @param {string} t */
const junkHeading = (t) => /^[\d\s.()\-\u2013]*$/.test(t) || /^[[(][^\])]{1,30}[\])]:?$/.test(t) || !/\p{L}/u.test(t);

/** A page number or fraction at the very end of one of the first or last two lines ("CODE B 1/5", "Page 3 of 9"). @param {string} text */
function edgeCount(text) {
  const lines = text.split('\n').map((l) => l.trim()).filter(Boolean);
  for (const l of [...lines.slice(-2).reverse(), ...lines.slice(0, 2)]) {
    const m = l.match(/(?:\bpage\s*)?\b(\d{1,4})\s*(?:of|\/)\s*(\d{1,4})$/i);
    if (m && Number(m[1]) >= 1 && Number(m[1]) <= Number(m[2])) return String(Number(m[1]));
  }
  return '';
}

/**
 * Numbered headings on a page ("3.4 Removal") set larger than its body text, as [depth, title].
 * Used for documents without bookmarks. A number set alone on its line ("3.") is joined with the
 * heading text on the next line; other numbers and bracketed labels are left out, and counted.
 * @param {any[]} items @returns {[[number, string][], number]}
 */
function headingsOf(items) {
  /** @type {Map<number, {h: number, t: string}>} */
  const lines = new Map();
  /** @type {Map<number, number>} */
  const chars = new Map();
  for (const it of items) {
    if (!it.str?.trim()) continue;
    const h = Math.round(Math.hypot(it.transform[2], it.transform[3]));
    chars.set(h, (chars.get(h) || 0) + it.str.length);
    const y = Math.round(it.transform[5] / 2);
    const l = lines.get(y) || { h: 0, t: '' };
    l.h = Math.max(l.h, h);
    l.t += `${l.t ? ' ' : ''}${it.str.trim()}`;
    lines.set(y, l);
  }
  const body = [...chars].sort((a, b) => b[1] - a[1])[0]?.[0] || 0;
  /** @type {[number, string][]} */
  const out = [];
  let junk = 0;
  const rows = [...lines].sort((a, b) => b[0] - a[0]).map((r) => r[1]).filter((l) => l.h >= body * 1.15);
  for (let i = 0; i < rows.length; i++) {
    let text = rows[i].t;
    if (/^\d{1,2}(?:\.\d{1,2}){0,3}\.?$/.test(text) && rows[i + 1]) text += ` ${rows[++i].t}`;
    const h = headingLine(text);
    if (h) out.push(h);
    else if (junkHeading(text)) junk++;
  }
  return [out, junk];
}

/**
 * Reads one line as a heading, as [depth, title]: "3.4 Removal", "3. Removal", or a keyword form
 * such as "Chapter 3: Removal", "Section 2 - Removal", "Appendix B Data". Else null.
 * @param {string} text @returns {[number, string] | null}
 */
function headingLine(text) {
  const t = text.replace(/\s+/g, ' ').trim();
  const title = "(\\p{Lu}[\\p{L}\\p{N} ,&/()'-]{2,80})";
  const num = t.match(new RegExp(`^((\\d{1,2})(\\.\\d{1,2}){0,3})\\.?\\s+${title}$`, 'u'));
  if (num) return [num[1].split('.').length - 1, `${num[1]} ${num[4].trim()}`];
  const word = t.match(new RegExp(`^((?:chapter|section|part|appendix|annex)\\s+(?:\\d{1,2}|[A-Z]|[IVXL]{1,5}))\\s*[:.\\u2013\\u2014-]?\\s*${title}?$`, 'iu'));
  if (word) return [0, `${word[1]}${word[2] ? ` ${word[2].trim()}` : ''}`];
  return null;
}

/**
 * The revision, from the footer ("<document number> B 1/5") or a "Revision"/"Version" label.
 * @param {string} text @param {string} file
 */
function revisionOf(text, file) {
  const code = file.replace(/\.pdf$/i, '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const foot = text.match(new RegExp(`${code}\\s+([A-Z0-9]{1,3})\\s+\\d+\\s*/\\s*\\d+`));
  // Values are capitals/digits only, so "revision is ..." in a sentence is not read as a revision.
  const value = '([A-Z]{1,2}\\d{0,2}|\\d{1,3}(?:\\.\\d{1,2})?)\\b';
  const rev = '(?:[Rr]ev(?:ision)?|REV(?:ISION)?)\\b\\.?';
  const label = text.match(new RegExp(`${rev}\\s*(?:[Nn]o\\.?|[Nn]umber|[Ll]evel|[Ll]etter)?\\s*[:.]?\\s*${value}`)) ||
    text.match(new RegExp(`\\b(?:[Vv]ersion|VERSION|[Ii]ssue|ISSUE|[Ee]dition|EDITION|[Aa]mendment|AMENDMENT)\\s*(?:[Nn]o\\.?|[Nn]umber)?\\s*[:.]?\\s*${value}`));
  return (foot?.[1] || label?.[1] || '').toUpperCase();
}

/**
 * The page number printed on the page ("3 of 10", "3/10"), if it fits the document's length.
 * @param {string} text @param {number} pages
 */
function printedPage(text, pages) {
  const ends = `${text.slice(0, 300)}\n${text.slice(-400)}`;
  for (const m of ends.matchAll(/\b(?:page\s*)?(\d{1,4})\s*(?:of|\/)\s*(\d{1,4})\b/gi)) {
    const x = Number(m[1]), y = Number(m[2]);
    if (x >= 1 && x <= y && Math.abs(y - pages) <= Math.max(5, pages * 0.2)) return `${x} of ${y}`;
  }
  return '';
}

/** A line that is only a page number: "7", "Page 7", "- 7 -". */
const BARE_PAGE = /^[ \t]*(?:(?:page|pg\.?|p\.?)[ \t]*)?[-\u2013\u2014][ \t]*\d{1,4}[ \t]*[-\u2013\u2014]?[ \t]*$|^[ \t]*(?:(?:page|pg\.?|p\.?)[ \t]*)?\d{1,4}[ \t]*$/im;

/**
 * A page number printed alone on one of the first or last two lines of the page, else ''.
 * @param {string} text
 */
function bareNumber(text) {
  const lines = text.split('\n').map((l) => l.trim()).filter(Boolean);
  for (const l of [...lines.slice(-2).reverse(), ...lines.slice(0, 2)]) {
    const m = l.match(/^(?:(?:page|pg\.?|p\.?)\s*)?[-\u2013\u2014]?\s*(\d{1,4})\s*[-\u2013\u2014]?$/i);
    if (m && Number(m[1]) > 0) return String(Number(m[1]));
  }
  return '';
}

/**
 * Drops lines that repeat across many pages of one document while sitting at the top or bottom of
 * the page: running headers, footers, banners and legal notices. Digits, case and punctuation are
 * ignored when comparing, so "page 3" and "page 4" count as the same line. The first 5 lines at
 * each edge qualify on their own; a longer wrapped notice is followed up to 15 lines in as long as
 * the lines stay repeated, and a line that is only a piece of a repeated notice (wrapped
 * differently on another page) goes too. Revision and page numbers are read from the full text
 * before this runs.
 * @param {string[]} pages @returns {string[]}
 */
function stripRepeats(pages) {
  const EDGE = 5, REACH = 15;
  const key = (/** @type {string} */ l) => l.toLowerCase().replace(/\d+/g, '#').replace(/[^\p{L}\p{N}#]/gu, '');
  const split = pages.map((t) => t.split('\n'));
  /** The line numbers from the top (dir 1) or bottom (dir -1) that are in reach, nearest first. */
  const reach = (/** @type {string[]} */ lines, /** @type {number} */ dir) => {
    const out = [];
    for (let i = dir > 0 ? 0 : lines.length - 1; i >= 0 && i < lines.length && out.length < REACH; i += dir) if (key(lines[i])) out.push(i);
    return out;
  };
  const zones = split.map((lines) => [reach(lines, 1), reach(lines, -1)]);
  /** @type {Map<string, number>} */
  const seen = new Map();
  split.forEach((lines, p) => {
    for (const k of new Set(zones[p].flat().map((i) => key(lines[i])))) seen.set(k, (seen.get(k) || 0) + 1);
  });
  const need = Math.max(2, Math.ceil(pages.length * 0.3));
  /** Walks one edge; returns the lines to drop. @param {string[]} lines @param {number[]} order @param {(k: string) => boolean} isRepeat */
  const walk = (lines, order, isRepeat) => {
    /** @type {number[]} */
    const out = [];
    let last = -3;
    for (let n = 0; n < order.length; n++) {
      if (n >= EDGE && n - last > 2) break;
      if (isRepeat(key(lines[order[n]]))) { out.push(order[n]); last = n; }
    }
    return out;
  };
  const exact = (/** @type {string} */ k) => (seen.get(k) || 0) >= need;
  // Pieces of repeated notices, to recognise the same notice wrapped differently on another page.
  const blobs = new Set();
  split.forEach((lines, p) => {
    for (const order of zones[p]) {
      const run = walk(lines, order, exact).sort((a, b) => a - b).map((i) => key(lines[i])).join('');
      if (run.length >= 12 && blobs.size < 20) blobs.add(run);
    }
  });
  const piece = (/** @type {string} */ k) => exact(k) || (k.length >= 12 && [...blobs].some((b) => b.includes(k)));
  return split.map((lines, p) => {
    const drop = new Set(zones[p].flatMap((order) => walk(lines, order, piece)));
    return lines.filter((_, i) => !drop.has(i)).join('\n');
  });
}

/** Page text, with spaces where the PDF leaves gaps and line breaks where lines end. @param {any[]} items */
function pageText(items) {
  let out = '';
  /** @type {any} */ let prev = null;
  for (const it of items) {
    if (!('str' in it)) continue;
    if (prev && !prev.hasEOL && out && !/\s$/.test(out) && !/^\s/.test(it.str)) {
      const h = Math.hypot(it.transform[2], it.transform[3]) || 10;
      const gap = it.transform[4] - (prev.transform[4] + prev.width);
      if (Math.abs(it.transform[5] - prev.transform[5]) > h / 2 || gap > h * 0.15) out += ' ';
    }
    out += it.str + (it.hasEOL ? '\n' : '');
    prev = it;
  }
  return cleanText(out);
}
