// Index worker: keeps the search index, stores page text, and answers searches,
// so typing never waits on indexing. Runs after MiniSearch and search.js.

/** @type {typeof import('minisearch').default} */
// @ts-ignore MiniSearch is defined by the library loaded just before this file.
const Index = MiniSearch;

const db = openDb();
const OPTIONS = {
  fields: ['title', 'section', 'text'],
  idField: 'id',
  tokenize: indexTokens,
  processTerm: (/** @type {string} */ t) => t,
  searchOptions: { tokenize: (/** @type {string} */ s) => [s], processTerm: (/** @type {string} */ t) => t },
};
// Bump when an update changes how text is indexed; older saved indexes are then rebuilt.
// 9: the index is saved as typed arrays (see packIndex), which open without parsing; 8 saved it as gzip JSON.
// 8: one index per source folder (kv key "index:<source>"); 7 and older kept a single index for all of them.
const FORMAT = 9;
/** Source name of a document path: "name:folder/file.pdf", or '' for the first source ("folder/file.pdf"). @param {string} path */
const srcOf = (path) => { const i = path.indexOf(':'); return i < 0 ? '' : path.slice(0, i); };
const INDEX_KEYS = IDBKeyRange.bound('index:', 'index:\uffff');
/** The typed arrays of a PackedIndex, in the order they are written to an index file, and their types. */
const ARRAYS = /** @type {const} */ (['masks', 'lens', 'ids', 'freqs']);
const TYPES = [Uint8Array, Uint32Array, Uint32Array, Uint16Array];

/** @param {string} s @returns {Promise<ArrayBuffer>} gzip-compressed text */
const gzip = (s) => new Response(new Blob([s]).stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer();
/** @param {ArrayBuffer|Blob} b @returns {Promise<string>} */
const gunzip = (b) => new Response(new Blob([b]).stream().pipeThrough(new DecompressionStream('gzip'))).text();
/**
 * The fields of one term in a loaded index, turned into maps only when a search or a change first touches the term.
 * Building every map of a big index takes seconds, while a search touches a few terms, so opening does not wait for it.
 */
class LazyTerm extends Map {
  /** @param {PackedIndex} p @param {number} mask fields that have the term @param {number} at first entry in p.lens @param {number} pos first posting */
  constructor(p, mask, at, pos) {
    super();
    /** @type {{p: PackedIndex, mask: number, at: number, pos: number} | null} */
    this.raw = { p, mask, at, pos };
  }
  /** Builds the maps, once. */
  fill() {
    const r = this.raw;
    if (!r) return;
    this.raw = null;
    let { at, pos } = r;
    for (let f = 0; f < 8; f++) {
      if (!(r.mask & (1 << f))) continue;
      const m = new Map();
      for (const end = pos + r.p.lens[at++]; pos < end; pos++) m.set(r.p.ids[pos], r.p.freqs[pos]);
      super.set(f, m);
    }
  }
  get size() { this.fill(); return super.size; }
  /** @param {any} k */ get(k) { this.fill(); return super.get(k); }
  /** @param {any} k */ has(k) { this.fill(); return super.has(k); }
  /** @param {any} k @param {any} v */ set(k, v) { this.fill(); return super.set(k, v); }
  /** @param {any} k */ delete(k) { this.fill(); return super.delete(k); }
  clear() { this.raw = null; super.clear(); }
  keys() { this.fill(); return super.keys(); }
  values() { this.fill(); return super.values(); }
  entries() { this.fill(); return super.entries(); }
  [Symbol.iterator]() { return this.entries(); }
  /** @param {(v: any, k: any, m: Map<any, any>) => void} fn */ forEach(fn) { this.fill(); super.forEach(fn); }
}

/**
 * A saved index: MiniSearch's own JSON without the terms, which are kept in flat typed arrays instead. For each term
 * in `terms`, `masks` has a bit per field that has it, and `lens` the number of pages for each of those fields; `ids`
 * and `freqs` list those pages (MiniSearch's short ids) and how often the term is on them.
 * @typedef {{meta: any, terms: string[], masks: Uint8Array, lens: Uint32Array, ids: Uint32Array, freqs: Uint16Array}} PackedIndex
 */

/** @param {any} ms MiniSearch @returns {PackedIndex} */
function packIndex(ms) {
  const meta = ms.toJSON.call({ ...ms, _index: [] });
  /** @type {string[]} */
  const terms = [];
  /** @type {number[]} */
  const masks = [], lens = [];
  let total = 0;
  /** @type {[any, number, number][]} what to copy: a field map, or a packed term not yet turned into maps */
  const parts = [];
  for (const [term, data] of ms._index) {
    let mask = 0;
    if (data instanceof LazyTerm && data.raw) {
      const { p, at, pos } = data.raw;
      mask = data.raw.mask;
      let n = 0;
      for (let f = 0, i = at; f < 8; f++) if (mask & (1 << f)) { lens.push(p.lens[i]); n += p.lens[i++]; }
      parts.push([p, pos, n]);
      total += n;
    } else {
      for (const [f, m] of data) { if (!m.size) continue; mask |= 1 << f; lens.push(m.size); parts.push([m, 0, m.size]); total += m.size; }
    }
    if (!mask) continue;
    terms.push(term);
    masks.push(mask);
  }
  const ids = new Uint32Array(total), freqs = new Uint16Array(total);
  let o = 0;
  for (const [src, pos, n] of parts) {
    if (src instanceof Map) for (const [id, fr] of src) { ids[o] = id; freqs[o++] = Math.min(fr, 65535); }
    else { ids.set(src.ids.subarray(pos, pos + n), o); freqs.set(src.freqs.subarray(pos, pos + n), o); o += n; }
  }
  return { meta, terms, masks: Uint8Array.from(masks), lens: Uint32Array.from(lens), ids, freqs };
}

/** @param {PackedIndex} p @returns {any} MiniSearch */
function unpackIndex(p) {
  const ms = /** @type {any} */ (Index.loadJS({ ...p.meta, index: [] }, OPTIONS));
  let at = 0, pos = 0;
  for (let t = 0; t < p.terms.length; t++) {
    const lazy = new LazyTerm(p, p.masks[t], at, pos);
    for (let f = 0; f < 8; f++) if (p.masks[t] & (1 << f)) pos += p.lens[at++];
    ms._index.set(p.terms[t], lazy);
  }
  return ms;
}

/** One search index per source, so a big source is stored and loaded apart from a small one. @type {Map<string, any>} */
let indexes = new Map();
/** Sources whose index changed since it was saved. @type {Set<string>} */
const dirty = new Set();
/** The index of a source, created when first needed. @param {string} id */
const indexOf = (id) => { let i = indexes.get(id); if (!i) indexes.set(id, (i = new Index(OPTIONS))); return i; };
/** The search entries for a document's pages. @param {any} document @param {string[]} pages */
const entries = (document, pages) => {
  const title = `${settings.fixes[document.path]?.title || ''} ${document.title} ${document.name}`;
  return pages.map((text, i) => ({ id: document.id * PAGE_ID + i + 1, title, section: sectionAt(document.sections, i + 1), text }));
};
/** @type {Map<number, number>} document id -> times opened */
let opens = new Map();
/** Your corrections, which always win over what was worked out from the PDF. */
/** sources: names of the documents folders (see the page). */
/** @type {{fixes: Record<string, {title?: string, rev?: string, type?: string}>, typeNames: Record<string, string>, sources?: string[], exclude?: Record<string, string[]>, merged?: Record<string, string[]>}} */
let settings = { fixes: {}, typeNames: {} };
const saveSettings = () => tx(db, 'kv', 'readwrite', (t) => t.objectStore('kv').put(settings, 'settings'));

/** @param {any} m document record: discard its pages from the index */
function discard(m) {
  const ms = indexes.get(srcOf(m.path));
  if (!ms) return;
  for (let p = 1; p <= m.pages; p++) {
    const id = m.id * PAGE_ID + p;
    if (ms.has(id)) ms.discard(id);
  }
}

/**
 * Builds the per-source indexes from the stored page text, for a saved index from before there was one per source.
 * With one source its old index is simply reused (see init); this is for several.
 * @param {any[]} docs
 */
async function rebuildFromText(docs) {
  indexes = new Map();
  for (const document of docs) {
    const t = await texts(Array.from({ length: document.pages }, (_, i) => document.id * PAGE_ID + i + 1));
    indexOf(srcOf(document.path)).addAll(entries(document, [...t.values()]));
    docCache.clear();
  }
  for (const id of indexes.keys()) dirty.add(id);
}

/**
 * Takes a single index that covered every source (formats 7 and older): with one source it is that source's index,
 * with several the indexes are rebuilt from the stored text, so no document has to be read again.
 * @param {string} json the old index @param {any[]} docs @returns {Promise<boolean>}
 */
async function adopt(json, docs) {
  const ids = new Set(docs.map((d) => srcOf(d.path)));
  if (!ids.size) return false;
  if (ids.size === 1) indexes = new Map([[[...ids][0], Index.loadJSON(json, OPTIONS)]]);
  else await rebuildFromText(docs);
  for (const id of indexes.keys()) dirty.add(id);
  await handlers.save();
  return true;
}

/** Moves a saved index from format 7 to one per source. @returns {Promise<boolean>} false if there is nothing to move */
async function migrateSingle() {
  const packed = await tx(db, 'kv', 'readonly', (t) => t.objectStore('kv').get('index'));
  if (!packed) return false;
  const docs = await tx(db, 'documents', 'readonly', (t) => t.objectStore('documents').getAll());
  if (!(await adopt(await gunzip(packed), docs))) return false;
  await tx(db, 'kv', 'readwrite', (t) => t.objectStore('kv').delete('index'));
  return true;
}

/** Moves the saved indexes from gzip JSON (format 8) to typed arrays. @returns {Promise<boolean>} false if there is nothing to move */
async function migrateJson() {
  /** @type {[string, ArrayBuffer][]} */
  const saved = [];
  await tx(db, 'kv', 'readonly', (t) => {
    const s = t.objectStore('kv');
    s.getAllKeys(INDEX_KEYS).onsuccess = (e) => {
      for (const k of /** @type {string[]} */ (/** @type {IDBRequest} */ (e.target).result)) s.get(k).onsuccess = (g) => saved.push([k.slice(6), /** @type {IDBRequest} */ (g.target).result]);
    };
  });
  if (!saved.length) return false;
  indexes = new Map();
  for (const [id, packed] of saved) { indexes.set(id, Index.loadJSON(await gunzip(packed), OPTIONS)); dirty.add(id); }
  await handlers.save();
  return true;
}

/** Number of pages searchable now. */
const pageCount = () => [...indexes.values()].reduce((n, i) => n + i.documentCount, 0);

/**
 * Page text is stored as one gzip block per document (a JSON array of its pages), so it takes a
 * fraction of the space. Page ids are document id * PAGE_ID + page number.
 * @param {number[]} ids @returns {Promise<Map<number, string>>}
 */
async function texts(ids) {
  const need = [...new Set(ids.map((id) => Math.floor(id / PAGE_ID)))].filter((m) => !docCache.has(m));
  if (need.length) {
    /** @type {Map<number, ArrayBuffer>} */
    const raw = new Map();
    await tx(db, 'pages', 'readonly', (t) => {
      const s = t.objectStore('pages');
      for (const m of need) s.get(m).onsuccess = (e) => { const r = /** @type {IDBRequest} */ (e.target).result; if (r) raw.set(m, r); };
    });
    for (const m of need) {
      const b = raw.get(m);
      docCache.set(m, b ? JSON.parse(await gunzip(b)) : []);
    }
  }
  /** @type {Map<number, string>} */
  const out = new Map();
  for (const id of ids) {
    const m = Math.floor(id / PAGE_ID);
    const doc = docCache.get(m);
    out.set(id, doc?.[id - m * PAGE_ID - 1] ?? '');
  }
  // Most recently used last, so the oldest documents are the ones dropped.
  for (const m of new Set(ids.map((id) => Math.floor(id / PAGE_ID)))) {
    const doc = docCache.get(m);
    if (doc) { docCache.delete(m); docCache.set(m, doc); }
  }
  while (docCache.size > 150) docCache.delete(/** @type {number} */ (docCache.keys().next().value));
  return out;
}
/** Groups of pages by heading, set in Settings. Kept on this PC only. @type {{name: string, words: string[]}[]} */
let groups = [];
/** Per document, the group flags of its pages (see pageFlags). Rebuilt from the stored text when missing. @type {Map<number, Uint8Array>} */
const flagCache = new Map();
/** Makes sure the flags of these documents are worked out. @param {number[]} ids */
async function ensureFlags(ids) {
  for (const d of ids) {
    if (flagCache.has(d)) continue;
    await texts([d * PAGE_ID + 1]);
    flagCache.set(d, pageFlags(docCache.get(d) || [], groups));
  }
}
/**
 * Whether a page passes the group filters: any of the named groups, and a part number if asked.
 * @param {number} id @param {{groups: string[], part: boolean}} pf
 */
function pagePasses(id, pf) {
  const m = Math.floor(id / PAGE_ID);
  const f = flagCache.get(m)?.[id - m * PAGE_ID - 1] ?? 0;
  const mask = pf.groups.reduce((a, n) => a | (1 << groups.findIndex((g) => g.name.toLowerCase().startsWith(n.toLowerCase()))), 0);
  return (!pf.groups.length || (f & mask & 127) !== 0) && (!pf.part || (f & PART_BIT) !== 0);
}
/** The part numbers with names on the first pages of the hits. @param {number[]} ids @returns {Promise<{name: string, number: string, id: number}[]>} */
async function partsOn(ids) {
  const t = await texts(ids.slice(0, 40));
  /** @type {Map<string, {name: string, number: string, id: number}>} */
  const out = new Map();
  for (const id of ids.slice(0, 40)) for (const r of partRows(t.get(id) ?? '')) if (out.size < 100 && !out.has(`${r.number}|${r.name}`)) out.set(`${r.number}|${r.name}`, { ...r, id });
  return [...out.values()];
}
/** Recently read documents (their page text), so typing another letter does not read them again. @type {Map<number, string[]>} */
const docCache = new Map();

const handlers = {
  async init() {
    opens = new Map((await tx(db, 'kv', 'readonly', (t) => t.objectStore('kv').get('opens'))) || []);
    settings = { fixes: {}, typeNames: {}, ...(await tx(db, 'kv', 'readonly', (t) => t.objectStore('kv').get('settings'))) };
    groups = (await tx(db, 'kv', 'readonly', (t) => t.objectStore('kv').get('groups'))) || [];
    const format = await tx(db, 'kv', 'readonly', (t) => t.objectStore('kv').get('format'));
    await tx(db, 'kv', 'readwrite', (t) => t.objectStore('kv').delete('changelog')); // left by older versions
    try {
      if (format === FORMAT) {
        /** @type {[string, PackedIndex][]} */
        const saved = [];
        await tx(db, 'kv', 'readonly', (t) => {
          const s = t.objectStore('kv');
          s.getAllKeys(INDEX_KEYS).onsuccess = (e) => {
            for (const k of /** @type {string[]} */ (/** @type {IDBRequest} */ (e.target).result)) s.get(k).onsuccess = (g) => saved.push([k.slice(6), /** @type {IDBRequest} */ (g.target).result]);
          };
        });
        indexes = new Map();
        for (const [id, packed] of saved) indexes.set(id, unpackIndex(packed));
        return { pages: pageCount(), settings, groups, format: FORMAT };
      }
      if (format === 8 && (await migrateJson())) return { pages: pageCount(), settings, groups, format: FORMAT };
      if (format === 7 && (await migrateSingle())) return { pages: pageCount(), settings, groups, format: FORMAT };
    } catch { /* rebuild below */ }
    await handlers.reset();
    return { pages: 0, settings, groups, format: FORMAT };
  },

  /**
   * Adds or replaces a document. For a replaced one, returns a rough count of pages whose text differs (pages are
   * matched by their text, so an inserted page does not mark every later page as changed).
   * @param {{document: any, pages: string[]}} a @returns {Promise<{changedPages: number}|null>}
   */
  async add({ document, pages }) {
    const old = await tx(db, 'documents', 'readonly', (t) => t.objectStore('documents').get(document.path));
    /** @type {{changedPages: number}|null} */
    let diff = null;
    if (old) {
      if (old.pages && old.id === document.id) {
        const before = new Set((await texts(Array.from({ length: old.pages }, (_, i) => old.id * PAGE_ID + i + 1))).values());
        const now = new Set(pages);
        diff = { changedPages: Math.max(pages.filter((t) => !before.has(t)).length, [...before].filter((t) => !now.has(t)).length) };
      }
      discard(old);
    }
    docCache.clear();
    flagCache.delete(document.id);
    if (old) flagCache.delete(old.id);
    const packed = await gzip(JSON.stringify(pages));
    await tx(db, ['pages', 'documents'], 'readwrite', (t) => {
      const s = t.objectStore('pages');
      if (old && old.id !== document.id) s.delete(old.id);
      s.put(packed, document.id);
      t.objectStore('documents').put(document, document.path);
    });
    indexOf(srcOf(document.path)).addAll(entries(document, pages));
    dirty.add(srcOf(document.path));
    return diff;
  },

  /** @param {{document: any}} a */
  async remove({ document }) {
    discard(document);
    docCache.clear();
    flagCache.delete(document.id);
    await tx(db, ['pages', 'documents'], 'readwrite', (t) => {
      t.objectStore('pages').delete(document.id);
      t.objectStore('documents').delete(document.path);
    });
    dirty.add(srcOf(document.path));
  },

  async reset() {
    indexes = new Map();
    docCache.clear();
    flagCache.clear();
    await tx(db, ['pages', 'documents', 'kv'], 'readwrite', (t) => {
      t.objectStore('pages').clear();
      t.objectStore('documents').clear();
      t.objectStore('kv').delete(INDEX_KEYS);
      t.objectStore('kv').delete('index'); // left by older versions
    });
    dirty.clear();
  },

  /** Saves each changed source's index on its own; a source with no documents left has its index deleted. */
  async save() {
    const ids = [...dirty];
    dirty.clear();
    for (const id of ids) {
      const ms = indexes.get(id);
      const packed = ms?.documentCount ? packIndex(ms) : null;
      if (!ms?.documentCount) indexes.delete(id);
      await tx(db, 'kv', 'readwrite', (t) => {
        if (packed) t.objectStore('kv').put(packed, `index:${id}`);
        else t.objectStore('kv').delete(`index:${id}`);
        t.objectStore('kv').put(FORMAT, 'format');
      });
    }
  },

  /**
   * Everything another PC needs, as one gzip file: a length-prefixed JSON header (settings, groups, documents, and each
   * index without its typed arrays), then the typed arrays of each index, then each document's stored page text.
   */
  async exportBlob() {
    await handlers.save();
    /** @type {any[]} */ let documents = [];
    /** @type {number[]} */ let keys = [];
    /** @type {ArrayBuffer[]} */ let blocks = [];
    /** @type {string[]} */ let indexKeys = [];
    /** @type {PackedIndex[]} */ let packed = [];
    await tx(db, ['documents', 'pages', 'kv'], 'readonly', (t) => {
      const res = (/** @type {Event} */ e) => /** @type {IDBRequest} */ (e.target).result;
      t.objectStore('documents').getAll().onsuccess = (e) => { documents = res(e); };
      t.objectStore('pages').getAllKeys().onsuccess = (e) => { keys = res(e); };
      t.objectStore('pages').getAll().onsuccess = (e) => { blocks = res(e); };
      t.objectStore('kv').getAllKeys(INDEX_KEYS).onsuccess = (e) => { indexKeys = res(e); };
      t.objectStore('kv').getAll(INDEX_KEYS).onsuccess = (e) => { packed = res(e); };
    });
    const header = new TextEncoder().encode(JSON.stringify({
      kind: 'desklamp-index', format: FORMAT, settings, groups, opens: [...opens], documents,
      indexes: indexKeys.map((k, i) => ({ id: k.slice(6), meta: packed[i].meta, terms: packed[i].terms, sizes: ARRAYS.map((a) => packed[i][a].length) })),
      pages: keys, pageBytes: blocks.map((b) => b.byteLength),
    }));
    /** @type {BlobPart[]} */
    const parts = [new Uint32Array([header.length]), header];
    for (const p of packed) for (const a of ARRAYS) parts.push(/** @type {ArrayBufferView<ArrayBuffer>} */ (p[a]));
    parts.push(...blocks);
    return new Response(new Blob(parts).stream().pipeThrough(new CompressionStream('gzip'))).blob();
  },

  /**
   * Replaces this PC's index with one saved by exportBlob. Returns what the page needs, or null if the file is not an
   * index this version can use. @param {{blob: Blob}} a
   */
  async importBlob({ blob }) {
    const buf = await new Response(blob.stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer();
    const size = new DataView(buf).getUint32(0, true);
    const meta = JSON.parse(new TextDecoder().decode(new Uint8Array(buf, 4, size)));
    if (meta.kind !== 'desklamp-index' || meta.format !== FORMAT) return null;
    let at = 4 + size;
    /** @param {number} bytes */
    const take = (bytes) => { const b = buf.slice(at, at + bytes); at += bytes; return b; };
    /** @type {[string, PackedIndex][]} */
    const saved = meta.indexes.map((/** @type {any} */ x) => {
      const [masks, lens, ids, freqs] = ARRAYS.map((a, i) => new TYPES[i](take(x.sizes[i] * TYPES[i].BYTES_PER_ELEMENT)));
      return [x.id, { meta: x.meta, terms: x.terms, masks, lens, ids, freqs }];
    });
    await handlers.reset();
    for (let i = 0; i < meta.pages.length; i += 200) {
      const batch = meta.pages.slice(i, i + 200).map((/** @type {number} */ id, /** @type {number} */ k) => [id, take(meta.pageBytes[i + k])]);
      await tx(db, 'pages', 'readwrite', (t) => { for (const [id, b] of batch) t.objectStore('pages').put(b, id); });
    }
    settings = { fixes: {}, typeNames: {}, ...meta.settings };
    groups = meta.groups || [];
    opens = new Map(meta.opens || []);
    await tx(db, ['documents', 'kv'], 'readwrite', (t) => {
      for (const m of meta.documents) t.objectStore('documents').put(m, m.path);
      const kv = t.objectStore('kv');
      for (const [id, p] of saved) kv.put(p, `index:${id}`);
      kv.put(settings, 'settings');
      kv.put(groups, 'groups');
      kv.put([...opens], 'opens');
      kv.put(FORMAT, 'format');
    });
    indexes = new Map(saved.map(([id, p]) => [id, unpackIndex(p)]));
    return { documents: meta.documents, settings, groups };
  },

  /**
   * Saves your corrections for a document (empty fields go back to automatic) and, optionally, a
   * plain name for a document type. A corrected name becomes searchable.
   * @param {{document: any, fix: {title?: string, rev?: string, type?: string}, typeName?: {code: string, name: string}}} a
   */
  async fix({ document, fix, typeName: type }) {
    const clean = Object.fromEntries(Object.entries(fix).filter(([, v]) => v));
    if (Object.keys(clean).length) settings.fixes[document.path] = clean;
    else delete settings.fixes[document.path];
    if (type?.code) {
      if (type.name) settings.typeNames[type.code] = type.name;
      else delete settings.typeNames[type.code];
    }
    await saveSettings();
    const ids = Array.from({ length: document.pages }, (_, i) => document.id * PAGE_ID + i + 1);
    const t = await texts(ids);
    await handlers.add({ document, pages: ids.map((id) => t.get(id) ?? '') });
    await handlers.save();
    return settings;
  },

  /**
   * Saves the list of documents folders, the subfolders left out of each, and the folders merged into each.
   * @param {{sources: string[], exclude?: Record<string, string[]>, merged?: Record<string, string[]>}} a
   */
  async setSources({ sources, exclude, merged }) {
    settings.sources = sources;
    if (exclude) settings.exclude = exclude;
    if (merged) settings.merged = merged;
    await saveSettings();
    return settings;
  },

  /**
   * Gives documents new paths (when folders merge into one source) and moves their pages to that source's index,
   * from the stored page text, so no document is read again.
   * @param {{moves: {document: any, path: string}[]}} a
   * @returns {Promise<any[]>} the documents with their new paths
   */
  async moveDocuments({ moves }) {
    /** @type {any[]} */ const out = [];
    for (const { document: old, path } of moves) {
      discard(old);
      dirty.add(srcOf(old.path));
      const document = { ...old, path };
      if (settings.fixes[old.path]) { settings.fixes[path] = settings.fixes[old.path]; delete settings.fixes[old.path]; }
      const t = await texts(Array.from({ length: document.pages }, (_, i) => document.id * PAGE_ID + i + 1));
      docCache.clear();
      indexOf(srcOf(path)).addAll(entries(document, [...t.values()]));
      dirty.add(srcOf(path));
      await tx(db, 'documents', 'readwrite', (tr) => { tr.objectStore('documents').delete(old.path); tr.objectStore('documents').put(document, path); });
      out.push(document);
    }
    await saveSettings();
    return out;
  },


  /** Saves the groups (see parseGroups). @param {{groups: {name: string, words: string[]}[]}} a */
  async setGroups({ groups: g }) {
    groups = g;
    flagCache.clear();
    await tx(db, 'kv', 'readwrite', (t) => t.objectStore('kv').put(g, 'groups'));
    return groups;
  },

  /** Works out the group flags of some documents ahead of a search, so the page can show progress. @param {{ids: number[]}} a */
  async prepare({ ids }) { await ensureFlags(ids); },

  /**
   * Pages in the given documents that pass the group filters, for a search with no words.
   * @param {{pf: {groups: string[], part: boolean}, docs: number[], limit?: number}} a
   */
  async groupPages({ pf, docs, limit = 300 }) {
    await ensureFlags(docs);
    const hits = [];
    for (const d of docs) {
      const n = flagCache.get(d)?.length ?? 0;
      for (let p = 1; p <= n && hits.length < limit; p++) if (pagePasses(d * PAGE_ID + p, pf)) hits.push({ id: d * PAGE_ID + p, tier: 3, terms: /** @type {string[]} */ ([]) });
    }
    return { hits, snippets: {}, pq: { slots: [], words: [], phrase: '' }, total: hits.length, parts: await partsOn(hits.map((h) => h.id)) };
  },

  /** @param {{documentId: number}} a */
  async opened({ documentId }) {
    opens.set(documentId, (opens.get(documentId) || 0) + 1);
    await tx(db, 'kv', 'readwrite', (t) => t.objectStore('kv').put([...opens], 'opens'));
  },

  /**
   * Ranks pages: exact phrase first, then pages with every word, then any word.
   * Within a tier: MiniSearch's score (rare words and title matches count more),
   * nudged up for documents opened often.
   * @param {{q: string, limit?: number, docs?: number[], scoped?: number[], pf?: {groups: string[], part: boolean}}} a
   */
  async search({ q, limit = 300, docs, scoped, pf }) {
    const allowed = docs && new Set(docs);
    const pq = parseQuery(q);
    if (!pq.slots.length) return { hits: [], pq };
    const last = pq.slots.length - 1;
    const typingLast = !/\s$/.test(q);
    /** @type {Map<number, {id: number, score: number, slots: number, terms: Set<string>, tier: number}>} */
    const acc = new Map();
    pq.slots.forEach((slot, i) => {
      const options = {
        prefix: (/** @type {string} */ term) => i === last && typingLast && term.length >= 3,
        fuzzy: (/** @type {string} */ term) => (/\d/.test(term) ? false : term.length >= 7 ? 2 : term.length >= 5 ? 1 : false),
        boost: { title: 3, section: 2 },
        ...(allowed && { filter: (/** @type {{id: number}} */ r) => allowed.has(Math.floor(r.id / PAGE_ID)) }),
      };
      // A page is in one source only, so the sources' results never overlap.
      const res = [...indexes.values()].flatMap((ms) => ms.search(slot, options));
      for (const r of res) {
        let a = acc.get(r.id);
        if (!a) acc.set(r.id, (a = { id: r.id, score: 0, slots: 0, terms: new Set(), tier: 1 }));
        a.score += r.score;
        a.slots++;
        for (const t of r.terms) a.terms.add(t);
      }
    });
    const n = pq.slots.length;
    // Every document with a match, before the search is narrowed to a folder, for the folder counts.
    const matched = [...new Set([...acc.keys()].map((id) => Math.floor(id / PAGE_ID)))];
    if (scoped) {
      const inFolder = new Set(scoped);
      for (const id of [...acc.keys()]) if (!inFolder.has(Math.floor(id / PAGE_ID))) acc.delete(id);
    }
    let list = [...acc.values()].sort((a, b) => b.slots - a.slots || b.score - a.score);
    if (pf) {
      await ensureFlags([...new Set(list.map((h) => Math.floor(h.id / PAGE_ID)))]);
      list = list.filter((h) => pagePasses(h.id, pf));
    }
    const top = list.slice(0, 200);
    const tx1 = await texts(top.map((h) => h.id));
    const literal = n > 1 || pq.phrase !== pq.words[0];
    for (const h of list) {
      const text = tx1.get(h.id);
      h.tier = text !== undefined && literal && fold(text).replace(/\s+/g, ' ').includes(pq.phrase) ? 3 : h.slots === n ? 2 : 1;
      h.score *= 1 + 0.15 * Math.log2(1 + (opens.get(Math.floor(h.id / PAGE_ID)) || 0));
    }
    list.sort((a, b) => b.tier - a.tier || b.score - a.score);
    // Rank whole documents: their best page's match type, then the strength of their best pages
    // together, so a document that covers the subject throughout beats one stray page.
    // Rank whole documents: first by their best match type (exact phrase, all words, some words),
    // then by how many strong pages they have of that type, so a document that covers the subject
    // throughout beats one with a single passing mention.
    /** @type {Map<number, {tier: number, score: number, n: number}>} */
    const man = new Map();
    for (const h of list) {
      const id = Math.floor(h.id / PAGE_ID);
      const m = man.get(id) || { tier: h.tier, score: 0, n: 0 };
      if (h.tier === m.tier && m.n < 5) m.score += h.score / ++m.n;
      man.set(id, m);
    }
    const rank = (/** @type {{id: number}} */ h) => /** @type {{tier: number, score: number}} */ (man.get(Math.floor(h.id / PAGE_ID)));
    list.sort((a, b) => {
      const ma = rank(a), mb = rank(b);
      return mb.tier - ma.tier || mb.score - ma.score || Math.floor(a.id / PAGE_ID) - Math.floor(b.id / PAGE_ID) || b.tier - a.tier || b.score - a.score;
    });
    const hits = list.slice(0, limit).map((h) => ({ id: h.id, tier: h.tier, terms: [...h.terms] }));
    // Snippets for what the page shows first: up to 3 pages for each of the first 40 documents.
    /** @type {Map<number, number>} */
    const perDocument = new Map();
    const want = hits.filter((h) => {
      const m = Math.floor(h.id / PAGE_ID);
      const c = perDocument.get(m) || 0;
      if (perDocument.size >= 40 && !c) return false;
      perDocument.set(m, c + 1);
      return c < 3;
    });
    const missing = want.filter((h) => !tx1.has(h.id)).map((h) => h.id);
    const tx2 = missing.length ? await texts(missing) : new Map();
    /** @type {Record<number, {h: string, hm: number[][], t: string, m: number[][]}>} */
    const snippets = {};
    for (const h of want) snippets[h.id] = snippet(tx1.get(h.id) ?? tx2.get(h.id) ?? '', { ...pq, terms: h.terms });
    return { hits, snippets, pq, total: list.length, matched, ...(pf && { parts: await partsOn(hits.map((h) => h.id)) }) };
  },

  /** @param {{q: string, hits: {id: number, terms: string[]}[]}} a */
  async snippets({ q, hits }) {
    const pq = parseQuery(q);
    const t = await texts(hits.map((h) => h.id));
    /** @type {Record<number, {h: string, hm: number[][], t: string, m: number[][]}>} */
    const out = {};
    for (const h of hits) out[h.id] = snippet(t.get(h.id) ?? '', { ...pq, terms: h.terms });
    return out;
  },
};

onmessage = async ({ data }) => {
  try {
    const result = await handlers[/** @type {keyof typeof handlers} */ (data.type)](data);
    postMessage({ id: data.id, result });
  } catch (e) {
    postMessage({ id: data.id, error: String(/** @type {any} */ (e)?.stack || e) });
  }
};
