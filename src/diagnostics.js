// Feature check page: tries each browser feature DeskLamp could use and lists what works on this PC.
// The results text holds no file names, folder names or paths.
export {};

const W = /** @type {any} */ (window);
const N = /** @type {any} */ (navigator);
const $ = (/** @type {string} */ id) => /** @type {any} */ (document.getElementById(id));

/** @typedef {'pending'|'yes'|'partial'|'no'|'manifest'|'info'} Status */
const LABEL = { pending: 'Not tested yet', yes: 'Supported', partial: 'Partly', no: 'Not supported', manifest: 'Needs manifest', info: 'Info' };
const MARK = { pending: '○', yes: '✓', partial: '◐', no: '✕', manifest: '⚙', info: 'ℹ' };

/** Each row: id, name, and optionally a button that runs a test needing a click. */
const GROUPS = /** @type {[string, [string, string, string?][]][]} */ ([
  ['Files and folders', [
    ['fsa', 'File System Access: pick a folder and read it', 'Choose folder'],
    ['fsa-keep', 'Folder access remembered after reopening', 'Allow again'],
    ['fso-own', 'FileSystemObserver: sees changes made by this page'],
    ['fso-ext', 'FileSystemObserver: sees changes made by other apps'],
    ['fso-opfs', 'FileSystemObserver on private storage'],
    ['filehandling', 'File Handling: "Open with DeskLamp" for PDFs'],
    ['dnd', 'Drag and drop of a folder or PDF'],
    ['opfs', 'Origin Private File System'],
  ]],
  ['Storage and reliability', [
    ['persist', 'Persistent storage'],
    ['estimate', 'Storage estimate'],
    ['buckets', 'Storage Buckets'],
    ['locks', 'Web Locks'],
    ['compress', 'Compression Streams'],
  ]],
  ['App integration', [
    ['mode', 'Where this page is running'],
    ['protocol', 'Protocol handler: links that open a document'],
    ['shortcuts', 'App shortcuts (taskbar right-click)'],
    ['wco', 'Window Controls Overlay'],
    ['launch', 'Launch Handler: reuse the open window'],
    ['badging', 'Badging'],
    ['share-target', 'Share Target: share to DeskLamp'],
    ['login', 'Run on login'],
  ]],
  ['Speed and smoothness', [
    ['yield', 'scheduler.yield and postTask'],
    ['workers', 'Web Workers'],
    ['idle-cb', 'requestIdleCallback'],
    ['idle-det', 'Idle Detection', 'Allow and test'],
    ['pressure', 'Compute Pressure'],
    ['gpu', 'WebGPU'],
    ['simd', 'WebAssembly SIMD'],
    ['threads', 'Shared memory for WebAssembly threads'],
  ]],
  ['Interface', [
    ['vt', 'View Transitions'],
    ['popover', 'Popover API'],
    ['anchor', 'Anchor positioning'],
    ['cq', 'Container queries'],
    ['highlight', 'Highlight API'],
  ]],
  ['Sharing and output', [
    ['clip', 'Async Clipboard'],
    ['webshare', 'Web Share', 'Open share panel'],
    ['print', 'Print'],
  ]],
  ['Other', [
    ['bgsync', 'Background and periodic sync'],
  ]],
]);

/** @type {Map<string, {status: Status, detail: string, name: string, group: string, cell: HTMLElement, result: HTMLElement, text: HTMLElement}>} */
const rows = new Map();
/** @type {any} */
let manifest = null;

function build() {
  const host = $('tables');
  host.textContent = '';
  for (const [group, list] of GROUPS) {
    const h = document.createElement('h2');
    h.textContent = group;
    const table = document.createElement('table');
    table.setAttribute('aria-label', group);
    table.innerHTML = '<thead><tr><th scope="col">Feature</th><th scope="col">Result</th><th scope="col">Details</th></tr></thead>';
    const body = document.createElement('tbody');
    for (const [id, name, action] of list) {
      const tr = document.createElement('tr');
      const th = document.createElement('th');
      th.scope = 'row';
      th.textContent = name;
      const result = document.createElement('td');
      const cell = document.createElement('td');
      const text = document.createElement('span');
      cell.append(text);
      if (action) {
        const b = document.createElement('button');
        b.textContent = action;
        b.className = 'more';
        b.onclick = async () => {
          b.disabled = true;
          try { await ACTIONS[id](); } catch (e) { fail(id, e); }
          b.disabled = false;
        };
        cell.append(b);
      }
      tr.append(th, result, cell);
      body.append(tr);
      rows.set(id, { status: 'pending', detail: '', name, group, cell, result, text });
    }
    table.append(body);
    host.append(h, table);
  }
  for (const id of rows.keys()) set(id, 'pending', action(id) ? 'Needs a click.' : id.startsWith('fso-') && id !== 'fso-opfs' ? 'Runs after a folder is chosen above.' : '');
}
const action = (/** @type {string} */ id) => GROUPS.some(([, l]) => l.some(([i, , a]) => i === id && a));

function set(/** @type {string} */ id, /** @type {Status} */ status, /** @type {string} */ detail) {
  const r = rows.get(id);
  if (!r) return;
  r.status = status;
  r.detail = detail;
  r.result.textContent = `${MARK[status]} ${LABEL[status]}`;
  r.result.className = `s-${status}`;
  r.text.textContent = detail;
  summarize();
}
const fail = (/** @type {string} */ id, /** @type {any} */ e) => set(id, 'no', `Failed: ${e && e.name ? e.name : e}${e && e.message ? ` (${String(e.message).slice(0, 80)})` : ''}`);
const live = (/** @type {string} */ t) => { $('live').textContent = t; };
const wait = (/** @type {number} */ ms) => new Promise((r) => setTimeout(r, ms));
/** Fails a check that never answers. */
const within = (/** @type {Promise<any>} */ p, /** @type {number} */ ms) => Promise.race([p, wait(ms).then(() => { throw new Error('no answer'); })]);

function summarize() {
  const n = { pending: 0, yes: 0, partial: 0, no: 0, manifest: 0, info: 0 };
  for (const r of rows.values()) n[r.status]++;
  $('summary').textContent = `${n.yes} supported, ${n.partial} partly, ${n.no} not supported, ${n.manifest} need manifest, ${n.info} info, ${n.pending} not tested yet.`;
  $('out').value = report();
}

const standalone = matchMedia('(display-mode: standalone), (display-mode: window-controls-overlay), (display-mode: minimal-ui)').matches;
function report() {
  const edge = /(Edg|Chrome)\/(\d+)/.exec(navigator.userAgent);
  const lines = [
    'DeskLamp feature check',
    `Browser: ${edge ? `${edge[1] === 'Edg' ? 'Edge' : 'Chromium'} ${edge[2]}` : 'other'} on ${/Windows/.test(navigator.userAgent) ? 'Windows' : 'other OS'}`,
    `Running as: ${standalone ? 'installed app' : 'browser tab'} (${location.protocol === 'https:' ? 'https page' : 'not an https page'})`,
    `Manifest: ${manifest ? `read, declares ${['file_handlers', 'protocol_handlers', 'shortcuts', 'display_override', 'launch_handler', 'share_target'].filter((k) => manifest[k]).length} of 6 app features` : 'not readable'}`,
    $('summary').textContent,
  ];
  for (const [group] of GROUPS) {
    lines.push('', `[${group}]`);
    for (const [id, r] of rows) if (r.group === group) lines.push(`${r.name}: ${LABEL[r.status]}${r.detail ? ` - ${r.detail}` : ''}`);
  }
  return lines.join('\n');
}

// ---- helpers ----
const idb = () => new Promise((res, rej) => {
  const r = indexedDB.open('desklamp-check', 1);
  r.onupgradeneeded = () => r.result.createObjectStore('h');
  r.onsuccess = () => res(r.result);
  r.onerror = () => rej(r.error);
});
async function idbGet(/** @type {string} */ k) {
  const d = /** @type {IDBDatabase} */ (await idb());
  return new Promise((res, rej) => { const q = d.transaction('h').objectStore('h').get(k); q.onsuccess = () => res(q.result); q.onerror = () => rej(q.error); });
}
async function idbSet(/** @type {string} */ k, /** @type {any} */ v) {
  const d = /** @type {IDBDatabase} */ (await idb());
  return new Promise((res, rej) => { const t = d.transaction('h', 'readwrite'); t.objectStore('h').put(v, k); t.oncomplete = () => res(0); t.onerror = () => rej(t.error); });
}

/** Observes a folder, runs trigger, and resolves with the first batch of changes, null on timeout, or {error}. */
function watch(/** @type {any} */ root, /** @type {(() => Promise<void>)|null} */ trigger, /** @type {number} */ ms) {
  return new Promise((resolve) => {
    let done = false;
    const t0 = performance.now();
    const finish = (/** @type {any} */ v) => { if (done) return; done = true; try { obs.disconnect(); } catch {} resolve(v); };
    const obs = new W.FileSystemObserver((/** @type {any[]} */ recs) => finish({ types: [...new Set(recs.map((r) => r.type))], ms: Math.round(performance.now() - t0) }));
    (async () => {
      try { await obs.observe(root, { recursive: true }); if (trigger) await trigger(); } catch (e) { finish({ error: /** @type {any} */ (e)?.name || String(e) }); }
    })();
    setTimeout(() => finish(null), ms);
  });
}
const writeTemp = (/** @type {any} */ dir, /** @type {string} */ name) => async () => {
  const f = await dir.getFileHandle(name, { create: true });
  const w = await f.createWritable();
  await w.write('x');
  await w.close();
};

/** Row result for a feature that is declared in the manifest. */
function declared(/** @type {boolean} */ apiOk, /** @type {string} */ key, /** @type {string} */ api, /** @type {(m: any) => boolean} */ test = (m) => !!m[key], /** @type {string} */ how = 'Try it from the installed app to confirm.') {
  if (!apiOk) return /** @type {[Status, string]} */ (['no', `${api} is missing in this browser.`]);
  if (!manifest) return /** @type {[Status, string]} */ (['partial', `${api} exists. The manifest could not be read here, so open this page from the https site.`]);
  if (!test(manifest)) return /** @type {[Status, string]} */ (['manifest', `${api} exists. Add "${key}" to the manifest to test it.`]);
  return /** @type {[Status, string]} */ (['partial', `${api} exists and the manifest declares "${key}". ${how}`]);
}

// ---- automatic checks ----
/** @type {Record<string, () => Promise<[Status, string]|void>>} */
const AUTO = {
  async 'fso-opfs'() {
    if (!W.FileSystemObserver) return ['no', 'FileSystemObserver is missing in this browser.'];
    const root = await N.storage.getDirectory();
    const r = await watch(root, async () => { await writeTemp(root, 'desklamp-check-obs')(); }, 4000);
    await root.removeEntry('desklamp-check-obs').catch(() => {});
    if (!r) return ['partial', 'Observer created, but no change was reported within 4 s.'];
    if (r.error) return ['partial', `Observer failed: ${r.error}.`];
    return ['yes', `Reported ${r.types.join(', ')} after ${r.ms} ms.`];
  },
  async 'filehandling'() { return declared('launchQueue' in window, 'file_handlers', 'launchQueue', undefined, 'In File Explorer, right-click a PDF, choose Open with, then DeskLamp. This page opens and shows the result.'); },
  async dnd() {
    const ok = 'getAsFileSystemHandle' in DataTransferItem.prototype;
    return ok ? ['partial', 'Browser supports reading dropped folders. Drop something on the box at the bottom to confirm.'] : ['no', 'Dropped items cannot give folder handles here.'];
  },
  async opfs() {
    if (!N.storage?.getDirectory) return ['no', 'Private storage is missing.'];
    const root = await N.storage.getDirectory();
    const f = await root.getFileHandle('desklamp-check-file', { create: true });
    const w = await f.createWritable();
    await w.write('desklamp');
    await w.close();
    const text = await (await f.getFile()).text();
    await root.removeEntry('desklamp-check-file');
    if (text !== 'desklamp') return ['no', 'Read back different data than written.'];
    const src = "onmessage=async()=>{try{const r=await navigator.storage.getDirectory();const h=await r.getFileHandle('desklamp-check-sync',{create:true});const a=await h.createSyncAccessHandle();const b=new Uint8Array(1<<20);const t=performance.now();a.write(b,{at:0});a.flush();const ms=performance.now()-t;a.close();await r.removeEntry('desklamp-check-sync');postMessage({ok:true,ms})}catch(e){postMessage({ok:false,e:String(e&&e.name||e)})}}";
    const url = URL.createObjectURL(new Blob([src], { type: 'text/javascript' }));
    const w2 = new Worker(url);
    try {
      const res = await within(new Promise((r) => { w2.onmessage = (e) => r(e.data); w2.postMessage(0); }), 5000);
      return res.ok ? ['yes', `Write and read worked. Fast worker access wrote 1 MB in ${Math.round(res.ms)} ms.`] : ['partial', `Write and read worked, but fast worker access failed: ${res.e}.`];
    } finally { w2.terminate(); URL.revokeObjectURL(url); }
  },
  async persist() {
    if (!N.storage?.persist) return ['no', 'storage.persist is missing.'];
    const before = await N.storage.persisted();
    const granted = before || await N.storage.persist();
    const after = await N.storage.persisted();
    if (after) return ['yes', `Persistent storage is on${before ? ' already' : ' after asking'}.`];
    return ['partial', `Edge declined (${granted ? 'inconsistent answer' : 'asked once'}). Try again in the installed app.`];
  },
  async estimate() {
    if (!N.storage?.estimate) return ['no', 'storage.estimate is missing.'];
    const e = await N.storage.estimate();
    return ['yes', `Using ${(e.usage / 1048576).toFixed(1)} MB of ${(e.quota / 1073741824).toFixed(1)} GB allowed.`];
  },
  async buckets() {
    if (!N.storageBuckets) return ['no', 'Storage Buckets are missing in this browser.'];
    const b = await N.storageBuckets.open('desklamp-check', { persisted: false });
    const e = await b.estimate();
    await N.storageBuckets.delete('desklamp-check');
    return ['yes', `Opened and removed a separate store (${e.quota > 0 ? 'has its own quota' : 'no quota reported'}).`];
  },
  async locks() {
    if (!N.locks) return ['no', 'Web Locks are missing.'];
    let second = 'unknown';
    await N.locks.request('desklamp-check', async () => {
      await N.locks.request('desklamp-check', { ifAvailable: true }, async (/** @type {any} */ l) => { second = l ? 'granted' : 'refused'; });
    });
    return second === 'refused' ? ['yes', 'A second request was refused while the first held the lock.'] : ['no', 'The second request was not refused.'];
  },
  async compress() {
    if (typeof CompressionStream === 'undefined') return ['no', 'Compression Streams are missing.'];
    const input = new TextEncoder().encode(Array.from({ length: 20000 }, (_, i) => `word${(i * 7919) % 1000} `).join(''));
    const out = [];
    for (const fmt of ['gzip', 'deflate-raw']) {
      const packed = new Uint8Array(await new Response(new Blob([input]).stream().pipeThrough(new CompressionStream(/** @type {any} */ (fmt)))).arrayBuffer());
      const back = new Uint8Array(await new Response(new Blob([packed]).stream().pipeThrough(new DecompressionStream(/** @type {any} */ (fmt)))).arrayBuffer());
      if (back.length !== input.length || back.some((v, i) => v !== input[i])) return ['no', `${fmt} did not round-trip.`];
      out.push(`${fmt} ${Math.round(100 * packed.length / input.length)}%`);
    }
    return ['yes', `Round trip worked (size after packing: ${out.join(', ')}).`];
  },
  async mode() {
    const m = ['standalone', 'window-controls-overlay', 'minimal-ui', 'browser'].find((x) => matchMedia(`(display-mode: ${x})`).matches);
    return ['info', standalone ? `Installed app (display mode ${m}).` : 'Browser tab. Run this page in the installed app too.'];
  },
  async protocol() { return declared(typeof N.registerProtocolHandler === 'function', 'protocol_handlers', 'registerProtocolHandler', undefined, 'The link scheme is web+desklamp. Needs a link in another app to confirm; Edge asks once to allow it.'); },
  async shortcuts() {
    if (!manifest) return ['partial', 'The manifest could not be read here, so open this page from the https site.'];
    return manifest.shortcuts?.length ? ['partial', `The manifest declares ${manifest.shortcuts.length} shortcut(s). Right-click the installed app on the taskbar, then choose Feature check.`] : ['manifest', 'Add "shortcuts" to the manifest to test it. Needs the installed app.'];
  },
  async wco() {
    if (!N.windowControlsOverlay) return ['no', 'Window Controls Overlay is missing in this browser.'];
    if (N.windowControlsOverlay.visible) return ['yes', 'The overlay is active in this window.'];
    return declared(true, 'display_override', 'The API', (m) => Array.isArray(m.display_override) && m.display_override.includes('window-controls-overlay'), 'Reopen the installed app; use the toggle button next to the window buttons if it is off.');
  },
  async launch() { return declared('launchQueue' in window, 'launch_handler', 'launchQueue', undefined, 'With the app open, use a taskbar shortcut or Open with on a PDF: the open window should be reused, with no second window.'); },
  async badging() {
    if (!N.setAppBadge) return ['no', 'Badging is missing in this browser.'];
    try { await N.setAppBadge(1); await N.clearAppBadge(); return ['yes', 'Set and cleared the icon badge without an error.']; } catch (e) { return ['partial', `The badge call failed (${/** @type {any} */ (e)?.name}). It usually works only in the installed app.`]; }
  },
  async 'share-target'() { return declared(true, 'share_target', 'The feature', undefined, 'In another app, use Share and choose DeskLamp.'); },
  async login() { return ['info', 'Not a web feature. Turned on in Edge: Apps, Manage apps, DeskLamp, "Start app on sign-in".']; },
  async yield() {
    const s = W.scheduler;
    if (!s) return ['no', 'The scheduler is missing in this browser.'];
    const parts = [];
    if (s.yield) { const t = performance.now(); for (let i = 0; i < 50; i++) await s.yield(); parts.push(`yield x50 took ${Math.round(performance.now() - t)} ms`); }
    if (s.postTask) { const t = performance.now(); await s.postTask(() => 0, { priority: 'background' }); parts.push(`background task ran after ${Math.round(performance.now() - t)} ms`); }
    return [s.yield && s.postTask ? 'yes' : 'partial', `${s.yield ? '' : 'yield missing. '}${s.postTask ? '' : 'postTask missing. '}${parts.join('; ')}.`];
  },
  async workers() {
    const url = URL.createObjectURL(new Blob(['onmessage=e=>postMessage(e.data*2)'], { type: 'text/javascript' }));
    const w = new Worker(url);
    try { const v = await within(new Promise((r) => { w.onmessage = (e) => r(e.data); w.postMessage(21); }), 3000); return v === 42 ? ['yes', `A background worker answered; ${navigator.hardwareConcurrency} processor threads reported.`] : ['no', 'The worker answered wrongly.']; } finally { w.terminate(); URL.revokeObjectURL(url); }
  },
  async 'idle-cb'() {
    if (!W.requestIdleCallback) return ['no', 'requestIdleCallback is missing.'];
    const left = await within(new Promise((r) => W.requestIdleCallback((/** @type {any} */ d) => r(Math.round(d.timeRemaining())), { timeout: 2000 })), 3000);
    return ['yes', `Ran in an idle moment with ${left} ms to spare.`];
  },
  async pressure() {
    if (!W.PressureObserver) return ['no', 'Compute Pressure is missing in this browser.'];
    const sources = W.PressureObserver.knownSources || [];
    const rec = await within(new Promise((resolve, reject) => {
      const o = new W.PressureObserver((/** @type {any[]} */ r) => { o.disconnect(); resolve(r[0]); });
      o.observe('cpu', { sampleInterval: 1000 }).catch(reject);
    }), 5000).catch((e) => ({ error: e?.name || e?.message }));
    return rec?.error ? ['partial', `The API exists but gave no CPU reading (${rec.error}). Sources: ${sources.join(', ') || 'unknown'}.`] : ['yes', `CPU pressure reading: ${rec.state}.`];
  },
  async gpu() {
    if (!N.gpu) return ['no', 'WebGPU is missing in this browser.'];
    const a = await N.gpu.requestAdapter();
    if (!a) return ['no', 'WebGPU exists but no graphics adapter is available.'];
    const d = await a.requestDevice();
    d.createBuffer({ size: 1024, usage: 0x80 });
    const fallback = a.isFallbackAdapter ? 'software fallback' : 'hardware';
    d.destroy();
    return ['yes', `Got a ${fallback} adapter and a working device.`];
  },
  async simd() {
    const ok = WebAssembly.validate(new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0, 1, 5, 1, 96, 0, 1, 123, 3, 2, 1, 0, 10, 10, 1, 8, 0, 65, 0, 253, 15, 253, 98, 11]));
    return ok ? ['yes', 'SIMD instructions are accepted.'] : ['no', 'SIMD instructions are rejected.'];
  },
  async threads() {
    const iso = W.crossOriginIsolated;
    return iso ? ['yes', 'Shared memory is available.'] : ['info', `Not available (cross-origin isolation is off${typeof SharedArrayBuffer === 'undefined' ? '' : '; SharedArrayBuffer exists but cannot be shared with workers'}). Single-thread WebAssembly still works.`];
  },
  async vt() {
    if (!document.startViewTransition) return ['no', 'View Transitions are missing.'];
    const el = $('lab-text');
    const vt = document.startViewTransition(() => { el.textContent = 'changed'; });
    await within(vt.finished, 3000);
    return ['yes', 'A transition ran and finished.'];
  },
  async popover() {
    if (!('popover' in HTMLElement.prototype)) return ['no', 'The Popover API is missing.'];
    const p = $('lab-pop');
    p.showPopover();
    const open = p.matches(':popover-open');
    p.hidePopover();
    return open ? ['yes', 'A popover opened and closed.'] : ['no', 'The popover did not open.'];
  },
  async anchor() {
    if (!CSS.supports('anchor-name', '--a')) return ['no', 'Anchor positioning is missing.'];
    const a = document.querySelector('#lab .anc')?.getBoundingClientRect();
    const p = document.querySelector('#lab .pos')?.getBoundingClientRect();
    return a && p && Math.abs(p.top - a.bottom) < 1 && Math.abs(p.left - a.left) < 1 ? ['yes', 'An element placed itself below its anchor.'] : ['partial', 'The property exists but the element did not land at the anchor.'];
  },
  async cq() {
    const w = /** @type {HTMLElement} */ (document.querySelector('#lab .cq > div')).offsetWidth;
    return w === 50 ? ['yes', 'A container query changed the layout.'] : CSS.supports('container-type', 'inline-size') ? ['partial', 'The property exists but the query did not apply.'] : ['no', 'Container queries are missing.'];
  },
  async highlight() {
    if (!W.CSS?.highlights || !W.Highlight) return ['no', 'The Highlight API is missing.'];
    const r = new Range();
    r.selectNodeContents($('lab-text'));
    W.CSS.highlights.set('desklamp-check', new W.Highlight(r));
    const ok = W.CSS.highlights.has('desklamp-check');
    W.CSS.highlights.delete('desklamp-check');
    return ok ? ['yes', 'A text range was highlighted without changing the page.'] : ['no', 'The highlight was not stored.'];
  },
  async clip() {
    if (!N.clipboard?.writeText) return ['no', 'The clipboard API is missing.'];
    return ['pending', 'Confirmed by pressing Copy results.'];
  },
  async webshare() {
    if (!N.share) return ['no', 'Web Share is missing in this browser.'];
    return ['partial', `Browser supports it${N.canShare?.({ text: 'x' }) ? ' (text can be shared)' : ''}. Press the button to confirm the Windows share panel opens.`];
  },
  async print() { return typeof W.print === 'function' ? ['yes', 'Printing is available through the browser.'] : ['no', 'Printing is missing.']; },
  async bgsync() {
    const reg = W.ServiceWorkerRegistration?.prototype;
    return ['info', `Background sync ${reg && 'sync' in reg ? 'exists' : 'is missing'}, periodic sync ${reg && 'periodicSync' in reg ? 'exists' : 'is missing'}. Both need a network, so they do not fit offline use.`];
  },
  async 'fsa-keep'() {
    if (!W.showDirectoryPicker) return ['no', 'Folder picking is missing in this browser.'];
    const h = await idbGet('dir');
    const visits = `This page has been opened ${visitCount} time(s) on this PC.`;
    if (!h) return ['pending', `No folder is stored yet. Choose one in the first row, then reopen. ${visits}`];
    const state = await h.queryPermission({ mode: 'readwrite' });
    return state === 'granted' ? ['yes', `The folder chosen earlier is still allowed with no click. ${visits}`] : ['partial', `The folder is stored but needs a click to allow it again (state: ${state}). Use Allow again and look for an "every visit" choice. ${visits}`];
  },
};

// ---- checks that need a click ----
/** @type {Record<string, () => Promise<void>>} */
const ACTIONS = {
  async fsa() {
    if (!W.showDirectoryPicker) { set('fsa', 'no', 'Folder picking is missing in this browser.'); return; }
    const dir = await W.showDirectoryPicker({ id: 'desklamp-check', mode: 'readwrite' });
    const t0 = performance.now();
    let count = 0, pdfs = 0;
    for await (const e of dir.values()) { count++; if (e.kind === 'file' && /\.pdf$/i.test(e.name)) pdfs++; if (count >= 100000) break; }
    set('fsa', 'yes', `Chose a folder with write access and listed ${count} entries (${pdfs} PDF files) in ${Math.round(performance.now() - t0)} ms.`);
    await idbSet('dir', dir).then(() => set('fsa-keep', 'pending', 'Stored the folder. Reload this page, or close and reopen the app, then look here.'), (e) => set('fsa-keep', 'no', `Could not store the folder: ${e?.name}.`));
    if (!W.FileSystemObserver) { set('fso-own', 'no', 'FileSystemObserver is missing in this browser.'); set('fso-ext', 'no', 'FileSystemObserver is missing in this browser.'); return; }
    set('fso-own', 'pending', 'Testing...');
    const own = await watch(dir, async () => { await writeTemp(dir, 'desklamp-check.tmp')(); }, 5000);
    await dir.removeEntry('desklamp-check.tmp').catch(() => {});
    if (!own) set('fso-own', 'no', 'No change was reported within 5 s of a file being written.');
    else if (own.error) set('fso-own', 'no', `Observer failed: ${own.error}.`);
    else set('fso-own', 'yes', `Reported ${own.types.join(', ')} after ${own.ms} ms (temporary file removed again).`);
    set('fso-ext', 'pending', 'Waiting 30 s. Now add, rename or delete any file in the chosen folder using File Explorer.');
    live('Waiting 30 seconds. Change a file in the chosen folder using File Explorer.');
    const ext = await watch(dir, null, 30000);
    live('');
    if (!ext) set('fso-ext', 'partial', 'No change from other apps was reported within 30 s. Either nothing was changed, or Edge does not report outside changes.');
    else if (ext.error) set('fso-ext', 'no', `Observer failed: ${ext.error}.`);
    else set('fso-ext', 'yes', `Reported ${ext.types.join(', ')} after ${ext.ms} ms.`);
  },
  async 'fsa-keep'() {
    const h = await idbGet('dir');
    if (!h) { set('fsa-keep', 'pending', 'No folder is stored yet. Choose one in the first row.'); return; }
    const before = await h.queryPermission({ mode: 'readwrite' });
    const after = await h.requestPermission({ mode: 'readwrite' });
    set('fsa-keep', after === 'granted' ? 'partial' : 'no', `Asked to allow the stored folder: was ${before}, now ${after}. Close and reopen the app, then check whether it says Supported without a click.`);
  },
  async 'idle-det'() {
    if (!W.IdleDetector) { set('idle-det', 'no', 'Idle Detection is missing in this browser.'); return; }
    const p = await W.IdleDetector.requestPermission();
    if (p !== 'granted') { set('idle-det', 'partial', `The API exists but permission was ${p}.`); return; }
    const d = new W.IdleDetector();
    const ac = new AbortController();
    const first = new Promise((r) => d.addEventListener('change', () => r(`${d.userState}, screen ${d.screenState}`), { once: true }));
    await d.start({ threshold: 60000, signal: ac.signal });
    const state = await within(first, 4000).catch(() => null);
    ac.abort();
    set('idle-det', state ? 'yes' : 'partial', state ? `Permission granted; reading: ${state}.` : 'Permission granted, but no reading arrived within 4 s.');
  },
  async webshare() {
    try { await N.share({ text: 'DeskLamp feature check' }); set('webshare', 'yes', 'The Windows share panel opened and the share completed.'); } catch (e) {
      const n = /** @type {any} */ (e)?.name;
      set('webshare', n === 'AbortError' ? 'yes' : 'no', n === 'AbortError' ? 'The Windows share panel opened and was closed without sharing.' : `Share failed: ${n}.`);
    }
  },
};

// ---- drop box ----
const drop = $('drop');
drop.ondragover = (/** @type {DragEvent} */ e) => { e.preventDefault(); drop.classList.add('over'); };
drop.ondragleave = () => drop.classList.remove('over');
drop.ondrop = async (/** @type {DragEvent} */ e) => {
  e.preventDefault();
  drop.classList.remove('over');
  try {
    const kinds = [];
    for (const item of e.dataTransfer?.items || []) {
      const h = await /** @type {any} */ (item).getAsFileSystemHandle?.();
      kinds.push(h ? h.kind : 'plain file (no handle)');
    }
    set('dnd', kinds.some((k) => k === 'directory') || kinds.some((k) => k === 'file') ? 'yes' : 'partial', `Dropped: ${kinds.join(', ') || 'nothing'}. Handles can be kept for reading.`);
  } catch (err) { fail('dnd', err); }
};

// ---- run ----
let visitCount = 0;
async function runAuto() {
  visitCount = ((await idbGet('visits').catch(() => 0)) || 0) + 1;
  await idbSet('visits', visitCount).catch(() => {});
  const note = document.querySelector('link[rel=manifest]');
  manifest = null;
  try { manifest = await (await fetch(/** @type {HTMLLinkElement} */ (note).href, { cache: 'no-store' })).json(); } catch { manifest = null; }
  await Promise.all(Object.entries(AUTO).map(async ([id, fn]) => {
    try {
      const r = await within(fn(), 12000);
      if (r) set(id, r[0], r[1]);
    } catch (e) { fail(id, e); }
  }));
  live('Automatic checks finished.');
  // Results of opening the app through a PDF, a link, a shortcut or Share (counts and kinds only).
  W.launchQueue?.setConsumer((/** @type {any} */ params) => {
    const q = new URLSearchParams(location.search);
    const files = params.files?.length || 0;
    if (files) set('filehandling', 'yes', `Opened with Open with, ${files} file(s) received.`);
    if (q.has('link')) set('protocol', 'yes', 'Opened from a web+desklamp link.');
    if (q.has('shortcut')) set('shortcuts', 'yes', 'Opened from a taskbar shortcut.');
    if (q.has('text') || q.has('title') || q.has('url')) set('share-target', 'yes', 'Opened with shared content.');
    set('launch', 'yes', 'A launch reached this page. Check that no second window opened when the app was already open.');
  });
}

$('copy').onclick = async () => {
  const clip = N.clipboard;
  try {
    await clip.writeText(report());
    set('clip', 'yes', 'Copy worked from a button press; reading back needs a separate permission.');
    live('Results copied.');
  } catch (e) {
    set('clip', 'partial', `Copy was blocked (${/** @type {any} */ (e)?.name}). Select the results text instead.`);
    live('Copy was blocked. Select the results text below and copy it by hand.');
  }
};
$('rerun').onclick = () => { for (const id of Object.keys(AUTO)) if (id !== 'clip') set(id, 'pending', ''); void runAuto(); };
$('forget').onclick = async () => {
  indexedDB.deleteDatabase('desklamp-check');
  set('fsa-keep', 'pending', 'Test data removed.');
  live('Test data removed.');
};

build();
void runAuto();
