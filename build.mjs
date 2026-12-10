// Builds DeskLamp.html: one self-contained page with the libraries inlined.
import { readFileSync, writeFileSync, mkdirSync, cpSync } from 'node:fs';

const read = (p) => readFileSync(new URL(p, import.meta.url), 'utf8');
const lib = (p) => {
  const s = read(`node_modules/${p}`).replace(/\/\/# sourceMappingURL=\S*\s*$/, '');
  if (/<\/script|<!--/i.test(s)) throw new Error(`${p} contains text that would break the page`);
  return s;
};
const swap = (s, from, to, what) => {
  const out = s.replace(from, to);
  if (out === s) throw new Error(`build: could not ${what}`);
  return out;
};

// A page opened from a file can only start classic (non-module) workers, so unwrap the module syntax.
let pdfWorker = lib('pdfjs-dist/build/pdf.worker.min.mjs').replaceAll('import.meta.url', 'self.location.href');
pdfWorker = swap(pdfWorker, /export\s*\{\s*WorkerMessageHandler\s*\};?\s*$/, '', 'unwrap the PDF worker');
const miniSearch = swap(lib('minisearch/dist/es/index.js'), /export\s*\{\s*MiniSearch as default\s*\};?\s*$/, '', 'unwrap MiniSearch');
for (const [name, code] of [['PDF worker', pdfWorker], ['MiniSearch', miniSearch]]) {
  if (/\bimport\.meta\b|^\s*(import|export)\s/m.test(code)) throw new Error(`build: ${name} still has module syntax`);
}

// The Pages build passes VERSION and DATE; local builds show "dev".
const esc = (t) => t.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]);
const VERSION = process.env.VERSION ? esc(process.env.VERSION + (process.env.DATE ? ` \u00b7 ${process.env.DATE}` : '')) : 'dev';

// The page script is these files joined in this order, so what one file defines is ready for the next.
const APP_PARTS = ['core', 'folders', 'reading', 'filters', 'results', 'recents', 'scope', 'sources', 'progress', 'settings', 'start'];
const parts = {
  VERSION,
  STYLES: read('src/styles.css'),
  PDFJS: lib('pdfjs-dist/build/pdf.min.mjs'),
  PDFJS_WORKER: pdfWorker,
  INDEX_WORKER: `${miniSearch}\n${read('src/search.js')}\n${read('src/worker.js')}`,
  SEARCH: read('src/search.js'),
  DEBUG: read('src/debug.js'),
  APP: APP_PARTS.map((n) => read(`src/app/${n}.js`)).join('\n'),
};
let html = read('src/index.html');
for (const [k, v] of Object.entries(parts)) {
  const mark = `/*${k}*/`;
  if (html.split(mark).length !== 2) throw new Error(`build: expected one ${mark}`);
  html = html.split(mark).join(v);
}
mkdirSync(new URL('dist/', import.meta.url), { recursive: true });
writeFileSync(new URL('dist/DeskLamp.html', import.meta.url), html);
console.log(`dist/DeskLamp.html ${(html.length / 1048576).toFixed(2)} MB`);

// The same page as a small website (installable app files beside it), for hosting over https.
mkdirSync(new URL('dist/site/', import.meta.url), { recursive: true });
cpSync(new URL('public/', import.meta.url), new URL('dist/site/', import.meta.url), { recursive: true });
writeFileSync(new URL('dist/site/index.html', import.meta.url), html);
// The feature check page, beside the app so it runs on the same address.
const check = swap(read('src/diagnostics.html'), '/*DIAGNOSTICS*/', () => read('src/diagnostics.js').replace(/^export \{\};\n/m, ''), 'add the feature check script');
writeFileSync(new URL('dist/site/diagnostics.html', import.meta.url), check);
