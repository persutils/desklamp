import { test, expect } from '@playwright/test';
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { gzipSync } from 'node:zlib';
import { DOCS, makePdf, writeDocuments } from './fixtures.mjs';

const PAGE = pathToFileURL(join(import.meta.dirname, '..', 'dist', 'DeskLamp.html')).href;
const READABLE = Object.keys(DOCS).length;
/** Documents a test has added to the shared folder. */
let extraDocuments = 0;

/** @param {string} text */
function parseCsv(text) {
  const rows = [];
  for (const line of text.split(/\r?\n/).slice(1)) {
    if (!line.trim()) continue;
    const cells = [];
    let cell = '', quoted = false;
    for (let i = 0; i < line.length; i++) {
      const c = line[i];
      if (quoted) {
        if (c === '"' && line[i + 1] === '"') { cell += '"'; i++; } else if (c === '"') quoted = false; else cell += c;
      } else if (c === '"') quoted = true;
      else if (c === ',') { cells.push(cell); cell = ''; } else cell += c;
    }
    cells.push(cell);
    rows.push({ search: cells[0], document: cells[1], page: cells[2] ? Number(cells[2]) : 0 }); // blank page: any page
  }
  return rows;
}

let dir = '';
test.beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'documents-'));
  writeDocuments(join(dir, 'Documents'));
});
test.afterAll(() => rmSync(dir, { recursive: true, force: true }));

/** Reads a folder from disk as nested base64 files, for the stand-in folder picker. @param {string} folder @returns {any} */
function readTree(folder) {
  const out = { name: basename(folder), files: {}, dirs: {} };
  for (const e of readdirSync(folder, { withFileTypes: true })) {
    const p = join(folder, e.name);
    if (e.isDirectory()) out.dirs[e.name] = readTree(p);
    else out.files[e.name] = { b64: readFileSync(p).toString('base64'), t: statSync(p).mtimeMs };
  }
  return out;
}

/**
 * Stands in for the documents folder picker: serves a folder tree held in memory. window.setTree replaces the
 * tree, as if documents were changed on disk. @param {any} tree
 */
function fakeDiskFolder(tree) {
  const bytes = (b) => Uint8Array.from(atob(b), (c) => c.charCodeAt(0));
  const make = (get) => {
    const dir = {
      kind: 'directory', get name() { return get().name; },
      queryPermission: async () => 'granted', requestPermission: async () => 'granted', isSameEntry: async (o) => o === dir,
      getFileHandle: async (n) => {
        const f = get().files[n];
        if (!f) throw new DOMException('missing', 'NotFoundError');
        return { kind: 'file', name: n, getFile: async () => new File([bytes(f.b64)], n, { lastModified: f.t }) };
      },
      getDirectoryHandle: async (n) => {
        if (!get().dirs[n]) throw new DOMException('missing', 'NotFoundError');
        return make(() => get().dirs[n]);
      },
      values: async function* () {
        for (const [n, f] of Object.entries(get().files)) yield { kind: 'file', name: n, getFile: async () => new File([bytes(f.b64)], n, { lastModified: f.t }) };
        for (const n of Object.keys(get().dirs)) yield make(() => get().dirs[n]);
      },
      entries: async function* () { for await (const h of dir.values()) yield [h.name, h]; },
    };
    return dir;
  };
  let current = tree;
  window.setTree = (t) => { current = t; };
  const root = make(() => current);
  window.showDirectoryPicker = async () => root;
}

/**
 * Opens the page and chooses the documents folder with a stand-in picker.
 * @param {import('@playwright/test').Page} page @param {string} [folder]
 */
async function ready(page, folder = join(dir, 'Documents')) {
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.addInitScript(fakeDiskFolder, readTree(folder));
  await page.addInitScript(() => {
    window.copied = [];
    navigator.clipboard.writeText = async (t) => { window.copied.push(t); };
    // Record what gets opened: the test browser has no PDF viewer, so the new tab itself may stay blank.
    window.opened = [];
    const open = window.open.bind(window);
    window.open = (url, ...rest) => { window.opened.push(String(url)); return open(url, ...rest); };
    window.progress = [];
    new MutationObserver(() => window.progress.push(document.querySelector('#progress')?.textContent)).observe(document, { subtree: true, childList: true, characterData: true });
  });
  await page.goto(PAGE);
  await expect(page.locator('#setup')).toBeVisible();
  if (await page.locator('#setup').isVisible()) await page.locator('#pick').click();
  await expect(page.locator('#setup')).toBeHidden();
  await expect(page.locator('#count')).toContainText(`${READABLE + extraDocuments} documents`, { timeout: 30000 });
  await expect(page.locator('#progress')).toBeEmpty();
  return errors;
}

/** Replaces what the stand-in documents folder holds, as if files changed on disk. @param {import('@playwright/test').Page} page @param {string} folder */
const changeOnDisk = (page, folder) => page.evaluate((t) => window.setTree(t), readTree(folder));

/** Opens the Settings page. @param {import('@playwright/test').Page} page */
async function openSettings(page) {
  await page.locator('#settings-open').click();
  await expect(page.locator('#settings')).toBeVisible();
}

test('a background refresh of Settings leaves a folder control that is being used alone', async ({ page }) => {
  const errors = await ready(page);
  await openSettings(page);
  const rm = page.locator('#folders-list li').first().getByRole('button', { name: /^Remove/ });
  await rm.click();
  await expect(rm).toContainText('from the index?');
  // Let the page refresh Settings itself, as it does while documents are being read.
  await page.evaluate(() => new Promise((done) => { document.getElementById('q').dispatchEvent(new Event('input')); setTimeout(done, 1200); }));
  await expect(page.locator('#folders-list li').first().getByRole('button', { name: /from the index\?/ })).toBeFocused();
  expect(errors).toEqual([]);
});

test('the progress bar in Settings keeps filling while documents are read, and is not rebuilt', async ({ page }) => {
  const errors = await ready(page);
  await openSettings(page);
  // Slow each document down so the read lasts several refreshes of Settings.
  await page.evaluate(() => {
    const read = Blob.prototype.arrayBuffer;
    Blob.prototype.arrayBuffer = async function () { await new Promise((r) => setTimeout(r, 300)); return read.call(this); };
  });
  await page.locator('#rebuild').click();
  await page.locator('#rebuild').click();
  const bar = page.locator('#settings-waits .bar').first();
  await expect(bar).toBeVisible();
  await bar.evaluate((el) => {
    /** @type {any} */ (el).dataset.mark = '1';
    /** @type {any} */ (window).barValues = [];
    new MutationObserver(() => /** @type {any} */ (window).barValues.push(Number(el.getAttribute('aria-valuenow')))).observe(el, { attributes: true, attributeFilter: ['aria-valuenow'] });
  });
  await expect(page.locator('#progress')).toBeEmpty({ timeout: 30000 });
  const seen = await page.evaluate(() => /** @type {any} */ (window).barValues);
  expect(seen.length).toBeGreaterThan(1);
  expect(seen).toEqual([...seen].sort((a, b) => a - b));
  expect(errors).toEqual([]);
});

/** @param {import('@playwright/test').Page} page @param {string} q */
async function search(page, q) {
  await page.locator('#q').fill(q);
  await expect(page.locator('#results')).toHaveAttribute('data-q', q);
}

const topHit = (page) => page.evaluate(() => {
  const g = document.querySelector('#results .top');
  return g ? `${g.dataset.path} p${g.querySelector('.p')?.textContent?.match(/p\. (\d+)/)?.[1]}` : 'no results';
});

test('every test search finds the expected page first', async ({ page }) => {
  const errors = await ready(page);
  const rows = parseCsv(readFileSync(join(import.meta.dirname, 'searches.csv'), 'utf8'));
  expect(rows.length).toBeGreaterThan(10);
  for (const r of rows) {
    await search(page, r.search);
    const got = await topHit(page);
    expect.soft(r.page ? got : got.replace(/ p\d+$/, ' p0'), `search: ${r.search}`).toBe(`${r.document} p${r.page}`);
  }
  expect(errors).toEqual([]);
});

test('reading shows a progress bar with a count, a percentage and an accessible value, then clears', async ({ page }) => {
  await page.addInitScript(() => {
    window.bars = [];
    new MutationObserver(() => {
      const b = document.querySelector('#bar');
      if (b && !b.hidden && b.getAttribute('aria-valuenow') !== null) window.bars.push({ now: b.getAttribute('aria-valuenow'), label: b.getAttribute('aria-label') });
    }).observe(document, { subtree: true, attributes: true, childList: true, characterData: true });
  });
  await ready(page);
  const bars = await page.evaluate(() => window.bars);
  expect(bars.length).toBeGreaterThan(0);
  expect(bars.every((b) => /^Reading documents: \d+ of \d+ \(\d+%\)/.test(b.label) && Number(b.now) >= 0 && Number(b.now) <= 100)).toBe(true);
  await expect(page.locator('#boot')).toHaveCount(0);
  await expect(page.locator('#wait')).toBeHidden();
});

test('running headers and footers are not indexed, but real content is', async ({ page }) => {
  await ready(page);
  for (const q of ['uncontrolled when printed', 'property of example corporation']) {
    await search(page, q);
    expect(await topHit(page), q).not.toContain('Cooler Servicing');
  }
  await search(page, 'lid clips');
  expect(await topHit(page)).toBe('Cooler Servicing.pdf p3');
});

test('snippets show the heading above the match and keep line breaks, without footer text', async ({ page }) => {
  await ready(page);
  await search(page, 'widget cover screws');
  const hit = page.locator('#results .top .opt');
  await expect(hit.locator('.sh')).toHaveText('11.1 Widget Replacement');
  await expect(hit.locator('.sb')).toContainText('Remove the widget cover screws.');
  const text = await hit.locator('.sn').innerText();
  expect(text).not.toMatch(/strictly prohibited|authorisation/i);
  expect(await hit.locator('.sb').innerText()).toContain('\n');
});

test('symbol-font characters are mapped, and unmappable or invisible ones and the lines they leave empty are dropped', async ({ page }) => {
  await ready(page);
  const out = await page.evaluate(() => cleanText('\uF0B7 First item\n\uF0A8 Checked\n\uE000\uE001\uE002\uE003\nKeep\u00AD\u200Bme\u0001\n\n\uFFFD'));
  expect(out).toBe('\u2022 First item\n\u2610 Checked\nKeepme\n');
  expect(await page.evaluate(() => cleanText('plain\ntext'))).toBe('plain\ntext');
});

test('snippets skip safety boxes and show the matching body line', async ({ page }) => {
  await ready(page);
  await search(page, 'power supply');
  const hit = page.locator('#results .top .opt');
  await expect(hit.locator('.sb')).toContainText('Isolate the power supply.');
  expect(await hit.locator('.sb').innerText()).not.toMatch(/DANGER|approved procedure/);
});

test('every keyboard character can be typed without errors', async ({ page }) => {
  const errors = await ready(page);
  const chars = Array.from({ length: 95 }, (_, i) => String.fromCharCode(32 + i)).join('');
  for (const c of chars) {
    for (const q of [c, `unit${c}`, `${c}45`, `${c}${c}${c}`]) {
      await page.locator('#q').fill(q);
      await expect(page.locator('#results')).toHaveAttribute('data-q', q.trim() ? q : '');
    }
  }
  await search(page, chars);
  expect(errors).toEqual([]);
});

test('makes no network requests and is locked against them', async ({ page }) => {
  const requests = [];
  page.on('request', (r) => { if (!/^(file|blob|data):/.test(r.url())) requests.push(r.url()); });
  await ready(page);
  await search(page, 'oscillator');
  await expect(page.locator('meta[http-equiv="Content-Security-Policy"]')).toHaveAttribute('content', /connect-src 'self';/);
  expect(await page.evaluate(() => fetch('https://example.com/').then(() => 'sent', () => 'blocked'))).toBe('blocked');
  expect(requests).toEqual([]);
});

test('keyboard: arrows move, Enter opens the page, Ctrl+C copies, Esc clears', async ({ page }) => {
  await ready(page);
  await search(page, '45-1120');
  await expect(page.locator('#results .top .opt')).toHaveAttribute('aria-selected', 'true');
  await page.keyboard.press('Control+c');
  expect(await page.evaluate(() => window.copied)).toEqual(['OU-200 Oscillator Unit Refurbishment (Oscillator Unit OU-200), page 2']);
  await Promise.all([page.waitForEvent('popup'), page.keyboard.press('Enter')]);
  expect(await page.evaluate(() => window.opened)).toEqual([expect.stringMatching(/^blob:.*#page=2$/)]);
  await search(page, 'bracket');
  await page.keyboard.press('ArrowDown');
  await expect(page.locator('.opt[aria-selected="true"]')).not.toHaveClass(/top/);
  await expect(page.locator('#q')).toHaveAttribute('aria-activedescendant', /^r\d+/);
  await page.keyboard.press('Escape');
  await expect(page.locator('#q')).toHaveValue('');
  await expect(page.locator('#results .opt')).toHaveCount(0);
});

test('shows 2 pages per document and "Show all" expands in place', async ({ page }) => {
  await ready(page);
  await search(page, 'bracket');
  const group = page.locator('.group[data-path="Shelf Bracket.pdf"]:not(.top)');
  await expect(group.locator('.opt:not(.more)')).toHaveCount(2);
  await expect(group.locator('.more')).toHaveText('Show 5 more pages');
  await group.locator('.more').click();
  await expect(group.locator('.opt:not(.more)')).toHaveCount(7);
  await expect(group.locator('.more')).toHaveCount(0);
});

test('copies of one document in another folder are folded under the first and can be shown', async ({ page }) => {
  const copy = join(dir, 'Documents', 'Older', 'Oscillator Unit OU-200.pdf');
  writeDocuments(join(dir, 'Documents'), { 'Older/Oscillator Unit OU-200.pdf': DOCS['Oscillator Unit OU-200.pdf'] });
  extraDocuments = 1;
  try {
    await ready(page);
    await search(page, '45-1120');
    await expect(page.locator('#results .group:not(.top)[data-path="Older/Oscillator Unit OU-200.pdf"]')).toHaveCount(0);
    const also = page.locator('#results .also');
    await expect(also).toHaveCount(1);
    await expect(also).toContainText('Also in');
    await expect(also).toContainText('Older');
    await also.click();
    await expect(page.locator('#results .also')).toHaveCount(0);
    await expect(page.locator('#results [data-path="Older/Oscillator Unit OU-200.pdf"]')).toHaveCount(1);
  } finally { extraDocuments = 0; rmSync(copy, { force: true }); }
});

test('the preview shows where the document is and copies that location', async ({ page }) => {
  await ready(page);
  await search(page, 'DX40112-228');
  const crumb = page.locator('#pv-head nav[aria-label="File location"]');
  await expect(crumb).toContainText('›');
  await expect(crumb.locator('[aria-current="page"]')).toHaveText(/\.pdf$/);
  await page.locator('#pv-head .copy-path').click();
  await expect(page.locator('#pv-head .copy-path')).toHaveText('Copied');
  expect(await page.evaluate(() => window.copied.at(-1))).toMatch(/ › .*\.pdf$/);
});

test('search can be limited to one folder, and the location breadcrumb sets it', async ({ page }) => {
  await ready(page);
  await search(page, 'check');
  await expect(page.locator('#results .group').first()).toBeVisible();
  await page.locator('#scope').click();
  await page.locator('#scope-pop button.item').nth(1).click();
  await search(page, 'bundle');
  await page.locator('#scope-pop button.item', { hasText: /^sub/ }).click();
  await expect(page.locator('#scope-name')).toHaveText('sub');
  await search(page, 'check');
  await expect(page.locator('#empty')).toHaveText('No results for “check” in sub.');
  await page.keyboard.press('Escape');
  await expect(page.locator('#scope-pop')).toBeHidden();
  await search(page, 'bundle');
  await expect(page.locator('#results .top')).toHaveAttribute('data-path', 'sub/Cable Layout.pdf');
  await page.locator('#scope').click();
  await page.locator('#scope-pop button.item', { hasText: /^Everything/ }).click();
  await expect(page.locator('#scope-name')).toHaveText('Everything');
  await search(page, 'check');
  await expect(page.locator('#empty')).toHaveText('');
  await search(page, 'bundle');
  await page.locator('#pv-head .crumb button.seg', { hasText: 'sub' }).click();
  await expect(page.locator('#scope-name')).toHaveText('sub');
});

test('recent searches and opened documents are offered again, and can be cleared', async ({ page }) => {
  await ready(page);
  await expect(page.locator('#start')).toBeHidden();
  await search(page, 'DX40112-228');
  await page.locator('#q').press('Enter');
  await page.locator('#q').fill('');
  await expect(page.locator('#results')).toHaveAttribute('data-q', '');
  await expect(page.locator('#start h2')).toHaveText(['Recently openedClear', 'Recent searchesClear']);
  await expect(page.locator('#start .doc')).toHaveCount(1);
  await page.locator('#q').focus();
  await expect(page.locator('#recent-pop .term')).toHaveText(['DX40112-228']);
  await page.locator('#recent-pop .term').click();
  await expect(page.locator('#q')).toHaveValue('DX40112-228');
  await expect(page.locator('#results .top')).toBeVisible();
  await page.locator('#q').fill('');
  await page.locator('#recent-pop .rm').click();
  await expect(page.locator('#start .chip')).toHaveCount(0);
});

test('each recent list on the start screen is cleared on its own', async ({ page }) => {
  await ready(page);
  await search(page, 'DX40112-228');
  await page.locator('#q').press('Enter');
  await page.getByRole('button', { name: 'Pin', exact: true }).click();
  await page.locator('#q').fill('');
  await expect(page.locator('#start h2')).toHaveText(['PinnedClear', 'Recent searchesClear']);
  await page.getByRole('button', { name: 'Clear recent searches' }).click();
  await expect(page.locator('#start h2')).toHaveText(['PinnedClear']);
  await expect(page.locator('#start .doc')).toHaveCount(1);
  await page.getByRole('button', { name: 'Clear pinned' }).click();
  await expect(page.locator('#start h2')).toHaveText(['Recently openedClear']);
  await page.getByRole('button', { name: 'Clear recently opened' }).click();
  await expect(page.locator('#start')).toBeHidden();
});

test('the search in counts follow the search words, and folders without matches are left out', async ({ page }) => {
  await ready(page);
  await page.locator('#scope').click();
  await page.locator('#scope-pop button.item').nth(1).click();
  await expect(page.locator('#scope-pop button.item', { hasText: /^sub/ })).toBeVisible();
  await search(page, 'bundle');
  await expect(page.locator('#scope-pop button.item', { hasText: /^sub/ })).toContainText('1');
  await search(page, 'zzzzqqqq');
  await expect(page.locator('#scope-pop button.item', { hasText: /^sub/ })).toHaveCount(0);
  await search(page, 'bundle');
  await expect(page.locator('#scope-pop button.item', { hasText: /^sub/ })).toBeVisible();
  await page.locator('#q').fill('');
  await expect(page.locator('#scope-pop button.item', { hasText: /^sub/ })).toBeVisible();
});

test('the filter and search in menus open under their own buttons, without scrolling sideways', async ({ page }) => {
  await ready(page);
  for (const [button, pop] of [['#addfilter', '#filter-pop'], ['#scope', '#scope-pop']]) {
    await page.locator(button).click();
    const [b, p] = await Promise.all([page.locator(button).boundingBox(), page.locator(pop).boundingBox()]);
    // Left edges line up, unless that would push the menu past the window edge.
    expect((p?.x ?? 0) <= (b?.x ?? 0) + 2 && (p?.x ?? 0) + (p?.width ?? 0) <= 1280).toBe(true);
    expect((p?.y ?? 0) >= (b?.y ?? 0) + (b?.height ?? 0)).toBe(true);
    expect(await page.locator(pop).evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
    await page.keyboard.press('Escape');
  }
});

test('opening the filter or search in menu closes the other one', async ({ page }) => {
  await ready(page);
  await page.locator('#addfilter').click();
  await expect(page.locator('#filter-pop')).toBeVisible();
  await page.locator('#scope').click();
  await expect(page.locator('#scope-pop')).toBeVisible();
  await expect(page.locator('#filter-pop')).toBeHidden();
  await expect(page.locator('#addfilter')).toHaveAttribute('aria-expanded', 'false');
  await page.locator('#addfilter').click();
  await expect(page.locator('#filter-pop')).toBeVisible();
  await expect(page.locator('#scope-pop')).toBeHidden();
  await expect(page.locator('#scope')).toHaveAttribute('aria-expanded', 'false');
  await page.keyboard.press('Escape');
  await expect(page.locator('#filter-pop')).toBeHidden();
  await expect(page.locator('#q')).toBeFocused();
});

test('Ctrl+K jumps to the search box, and an empty search suggests what to try', async ({ page }) => {
  await ready(page);
  await page.locator('#settings-open').focus();
  await page.keyboard.press('Control+k');
  await expect(page.locator('#q')).toBeFocused();
  await search(page, 'zzzzqqqq');
  await expect(page.locator('#tips')).toContainText('Check the spelling');
  await expect(page.locator('#tips')).not.toContainText('only one folder');
  await search(page, 'oscillator');
  await expect(page.locator('#tips')).toBeHidden();
});

test('a document can be pinned to the start screen, and its reference copied', async ({ page }) => {
  await ready(page);
  await search(page, 'DX40112-228');
  await page.getByRole('button', { name: 'Copy reference' }).click();
  expect(await page.evaluate(() => window.copied.at(-1))).toMatch(/, page 3$/);
  await page.getByRole('button', { name: 'Pin', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Unpin' })).toHaveAttribute('aria-pressed', 'true');
  await page.locator('#q').fill('');
  await expect(page.locator('#results')).toHaveAttribute('data-q', '');
  await expect(page.locator('#start h2').first()).toHaveText('PinnedClear');
  await expect(page.locator('#start .doc')).toHaveCount(1);
});

test('steps through the matching pages of a document with a counter', async ({ page }) => {
  await ready(page);
  await search(page, 'bracket');
  const status = page.locator('#pv-head .match-nav [role="status"]');
  await expect(status).toHaveText(/^Match 1 of \d+$/);
  const total = Number((await status.textContent()).split(' of ')[1]);
  expect(total).toBeGreaterThan(3);
  await page.getByRole('button', { name: 'Next match in this document' }).click();
  await expect(status).toHaveText(`Match 2 of ${total}`);
  await page.keyboard.press('F3');
  await page.keyboard.press('F3');
  await page.keyboard.press('F3');
  await expect(status).toHaveText(`Match 5 of ${total}`);
  await page.keyboard.press('Shift+F3');
  await expect(status).toHaveText(`Match 4 of ${total}`);
});

test('results can be sorted by name or by newest', async ({ page }) => {
  await ready(page);
  await expect(page.locator('#sortbar')).toBeHidden();
  await search(page, 'check');
  await expect(page.locator('#sortbar')).toBeVisible();
  const order = async () => page.locator('#results .group').evaluateAll((gs) => gs.map((g) => g.dataset.path));
  await page.locator('#sort').selectOption('name');
  const names = await page.locator('#results .group h2').evaluateAll((hs) => hs.map((h) => h.firstChild.textContent.trim()));
  expect(names).toEqual([...names].sort((a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' })));
  await page.locator('#sort').selectOption('best');
  await expect(page.locator('#results .top > .label')).toHaveText('Top Hit');
  expect((await order()).length).toBeGreaterThan(1);
});

test('preview draws the page and highlights the words', async ({ page }) => {
  await ready(page);
  await search(page, 'DX40112-228');
  await expect(page.locator('#pv-head')).toContainText('OU-200 Oscillator Unit Refurbishment, page 3');
  await expect(page.locator('#results .top .p')).toHaveText('p. 3');
  await expect(page.locator('#pv-canvas')).toBeVisible();
  await expect.poll(() => page.evaluate(() => {
    const c = document.querySelector('#pv-marks');
    const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
    let n = 0;
    for (let i = 3; i < d.length; i += 4) if (d[i]) n++;
    return n;
  })).toBeGreaterThan(50);
});

test('the main window is only search and one Settings button; Settings holds the statistics and controls', async ({ page }) => {
  await ready(page);
  await expect(page.locator('#settings')).toBeHidden();
  for (const id of ['#reindex', '#add-folder', '#copy-details']) await expect(page.locator(id)).toBeHidden();
  await expect(page.locator('footer button')).toHaveCount(1);
  await openSettings(page);
  await expect(page.locator('#q')).toBeHidden();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Settings');
  await expect(page.locator('#tiles-lib')).toContainText(`Documents${READABLE}`);
  await expect(page.locator('#tiles-lib')).toContainText('With problems3');
  await expect(page.locator('#tiles-pc')).toContainText('Storage used');
  await expect(page.locator('#reindex')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('#settings')).toBeHidden();
  await expect(page.locator('#q')).toBeFocused();
  await page.keyboard.press('Control+,');
  await expect(page.locator('#settings')).toBeVisible();
});

test('lists problem documents', async ({ page }) => {
  await ready(page);
  await openSettings(page);
  await expect(page.locator('#problems')).not.toHaveAttribute('open', '');
  await expect(page.locator('#problems summary')).toHaveText('Documents with problems (3)');
  await page.locator('#problems summary').click();
  await expect(page.locator('#problems-list li')).toHaveText([
    'broken.pdf: could not be read',
    'Oscillator Unit OU-200.pdf: 1 of 6 pages have no text',
    'Scanned Sheet.pdf: no searchable text (scanned images); search cannot find anything in it',
  ]);
});

/** Clicks "Copy details" and returns what was copied. @param {import('@playwright/test').Page} page */
async function copiedDetails(page) {
  await page.evaluate(() => { navigator.clipboard.writeText = async (/** @type {string} */ s) => { /** @type {any} */ (window).copied = s; }; });
  await openSettings(page);
  await page.locator('#settings details:has(#copy-details) summary').click();
  await page.locator('#copy-details').click();
  await expect(page.locator('#copy-note')).toHaveText('Copied');
  return page.evaluate(() => /** @type {any} */ (window).copied);
}

test('copied details have debug info and state, without any document words', async ({ page }) => {
  await ready(page);
  await search(page, 'oscillator');
  const report = await copiedDetails(page);
  for (const heading of ['Summary', 'Debug info', 'Timings', 'Recent actions']) expect(report).toContain(`== ${heading}`);
  expect(report).toMatch(/browser: .*Chromium/);
  expect(report).toMatch(/devicePixelRatio/);
  expect(report).toMatch(/theme (light|dark)/);
  expect(report).toMatch(/index format \d+/);
  expect(report).toMatch(/\d+ documents, \d+ pages/);
  expect(report).toMatch(/\d+ with problems, \d+ unreadable; 0 errors or warnings/);
  expect(report).not.toContain('== Errors and warnings');
  expect(report).toMatch(/startup until ready: 1x/);
  expect(report).toMatch(/search, \d+ matching pages/);
  expect(report).not.toContain('search, oscillator');
  // Neither the file names, the search word nor any document text may appear.
  expect(report).not.toMatch(/broken\.pdf|oscillator|OU-200/i);
});

test('copied details keep error types but mask error words', async ({ page }) => {
  await ready(page);
  await page.evaluate(() => {
    console.error(new TypeError('Cannot read secret-search-term of Oscillator-Unit.pdf'));
    console.warn('Warning: could not open "Oscillator Document OU-200.pdf" for term pressure');
    setTimeout(() => { throw new RangeError('Boom oscillatorword'); }, 0);
  });
  await page.waitForFunction(() => document.readyState === 'complete');
  await page.evaluate(() => new Promise((r) => setTimeout(r, 0)));
  const report = await copiedDetails(page);
  expect(report).toContain('== Errors and warnings');
  expect(report).toMatch(/error: TypeError \[Words\]/);
  expect(report).toMatch(/uncaught: RangeError \[Words\]/);
  expect(report).not.toMatch(/secret|oscillator|pressure|OU-200/i);
});

test('remembers the index after reopening, and re-reads only changed documents', async ({ page }) => {
  const folder = join(dir, 'Changing');
  writeDocuments(folder);
  await ready(page, folder);
  await page.reload();
  await expect(page.locator('#count')).toContainText(`${READABLE} documents`);
  await search(page, 'oscillator unit');
  expect(await topHit(page)).toBe('Oscillator Unit OU-200.pdf p1');

  // Change one document, remove another, add a new one, then check the folder again.
  writeFileSync(join(folder, 'Hinge Assembly.pdf'), makePdf([['Cabinet Hinge Assembly'], ['Revised spring P/N 88-4400']], 'Cabinet Hinge Assembly'));
  utimesSync(join(folder, 'Hinge Assembly.pdf'), new Date(), new Date(Date.now() + 5000));
  rmSync(join(folder, 'Shelf Bracket.pdf'));
  writeFileSync(join(folder, 'New Document.pdf'), makePdf([['Toaster lever rebuild']], 'Toasters'));
  // The stand-in folder is not remembered across a reload, so it is chosen again.
  await changeOnDisk(page, folder);
  await openSettings(page);
  await page.locator('#folders-list').getByRole('button', { name: /^Choose folder/ }).click();
  await page.keyboard.press('Escape');
  await page.locator('#q').fill('');
  await expect.poll(() => page.evaluate(() => window.progress.some((t) => t?.startsWith('Reading documents: 2 of 2 (')))).toBe(true);
  await expect(page.locator('#progress')).toBeEmpty();
  await expect(page.locator('#count')).toContainText(`${READABLE} documents, `);
  await search(page, '88-4400');
  expect(await topHit(page)).toBe('Hinge Assembly.pdf p2');
  await search(page, '77-3300');
  await expect(page.locator('#results .opt')).toHaveCount(0);
  await search(page, 'toaster');
  expect(await topHit(page)).toBe('New Document.pdf p1');
  await search(page, 'shelf');
  await expect(page.locator('.group[data-path="Shelf Bracket.pdf"]')).toHaveCount(0);
});

test('a documents folder is checked again by itself when the browser reports a change, and not for other files', async ({ page }) => {
  const folder = join(dir, 'Watched');
  writeDocuments(folder);
  await page.addInitScript(() => {
    window.watchCallbacks = [];
    window.FileSystemObserver = class { constructor(cb) { window.watchCallbacks.push(cb); } async observe() {} disconnect() {} };
  });
  const errors = await ready(page, folder);
  expect(await page.evaluate(() => window.watchCallbacks.length)).toBe(1);
  const report = (type, name) => page.evaluate(([t, n]) => window.watchCallbacks.forEach((cb) => cb([{ type: t, relativePathComponents: [n], changedHandle: { kind: 'file', name: n } }])), [type, name]);
  writeFileSync(join(folder, 'New Document.pdf'), makePdf([['Toaster lever rebuild']], 'Toasters'));
  await changeOnDisk(page, folder);
  await report('appeared', 'notes.txt'); // not a document: nothing is checked
  await page.waitForTimeout(4500);
  await expect(page.locator('#count')).toContainText(`${READABLE} documents`);
  await report('appeared', 'New Document.pdf');
  await expect(page.locator('#count')).toContainText(`${READABLE + 1} documents`, { timeout: 30000 });
  await search(page, 'toaster');
  expect(await topHit(page)).toContain('New Document.pdf');
  expect(errors).toEqual([]);
});

/** A stand-in documents folder in memory. @param {{name: string, files: Record<string, string>}[]} folders base64 PDFs by name */
function fakeDocumentFolders(folders) {
  const make = ({ name, files }) => {
    const dir = {
      kind: 'directory', name,
      queryPermission: async () => 'granted', requestPermission: async () => 'granted', isSameEntry: async (o) => o === dir,
      getFileHandle: async (n) => {
        if (!(n in files)) throw new DOMException('missing', 'NotFoundError');
        return { kind: 'file', name: n, getFile: async () => new File([Uint8Array.from(atob(files[n]), (c) => c.charCodeAt(0))], n, { lastModified: 1000 }) };
      },
      values: async function* () {
        for (const [n, b] of Object.entries(files)) {
          const blob = new Blob([Uint8Array.from(atob(b), (c) => c.charCodeAt(0))]);
          yield { kind: 'file', name: n, getFile: async () => new File([blob], n, { lastModified: 1000 }) };
        }
      },
    };
    return dir;
  };
  const queue = folders.map(make);
  window.showDirectoryPicker = async () => queue.shift();
}

test('several documents folders are searched together and can be removed', async ({ browser }) => {
  const b64 = (name) => readFileSync(join(dir, 'Documents', name)).toString('base64');
  const readable = Object.keys(DOCS).filter((n) => !n.includes('/'));
  const extra = makePdf([['Lamp shade sequence', 'Turn in a star pattern']], 'Lamp Guide').toString('base64');
  const folders = [
    { name: 'Documents', files: Object.fromEntries(readable.map((n) => [n, b64(n)])) },
    { name: 'Extra', files: { 'Lamp Guide.pdf': extra } },
  ];
  const open = async (list) => {
    const page = await (await browser.newContext()).newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.addInitScript(fakeDocumentFolders, list);
    await page.goto(PAGE);
    return { page, errors };
  };
  const { page: a, errors } = await open(folders);
  await a.locator('#pick').click();
  await expect(a.locator('#count')).toContainText(`${readable.length} documents`, { timeout: 30000 });
  await openSettings(a);
  await a.locator('#add-folder').click();
  await expect(a.locator('#folders-list li')).toHaveCount(2);
  await a.keyboard.press('Escape');
  await expect(a.locator('#count')).toContainText(`${readable.length + 1} documents`, { timeout: 30000 });
  await expect(a.locator('#progress')).toBeEmpty();
  await search(a, 'lamp shade');
  expect(await topHit(a)).toBe('Extra:Lamp Guide.pdf p1');
  await search(a, '45-1120');
  expect(await topHit(a)).toBe('Oscillator Unit OU-200.pdf p2');
  // Removing a folder drops its documents.
  await openSettings(a);
  const rm = a.locator('#folders-list li').nth(1).getByRole('button', { name: /^Remove/ });
  await rm.click();
  await rm.click();
  await expect(a.locator('#folders-list li')).toHaveCount(1);
  await a.keyboard.press('Escape');
  await search(a, 'lamp shade');
  await expect(a.locator('#results .group[data-path^="Extra:"]')).toHaveCount(0);
  await search(a, '45-1120');
  expect(await topHit(a)).toBe('Oscillator Unit OU-200.pdf p2');
  expect(errors).toEqual([]);
});

/**
 * Rewrites the saved index as an older release kept it: gzip JSON, either one index for every source (format 7) or
 * one per source (format 8). @param {import('@playwright/test').Page} page @param {boolean} real keep the real index
 * (one source) instead of a stand-in @param {number} [format]
 */
async function saveAsOldFormat(page, real, format = 7) {
  await page.evaluate(async ({ keep, format }) => {
    const db = await new Promise((resolve) => { const r = indexedDB.open('desklamp', 2); r.onsuccess = () => resolve(r.result); });
    const kv = () => db.transaction('kv', 'readwrite').objectStore('kv');
    const done = (r) => new Promise((resolve) => { r.onsuccess = () => resolve(r.result); });
    const gzip = (s) => new Response(new Blob([s]).stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer();
    // MiniSearch's own JSON, as the older releases saved it, from the typed arrays saved now.
    const toJson = (p) => {
      const index = [];
      let at = 0, pos = 0;
      p.terms.forEach((term, t) => {
        const data = {};
        for (let f = 0; f < 8; f++) {
          if (!(p.masks[t] & (1 << f))) continue;
          const m = (data[f] = {});
          for (const end = pos + p.lens[at++]; pos < end; pos++) m[p.ids[pos]] = p.freqs[pos];
        }
        index.push([term, data]);
      });
      return JSON.stringify({ ...p.meta, index });
    };
    const keys = await done(kv().getAllKeys());
    const saved = keys.filter((k) => String(k).startsWith('index:'));
    const index = await gzip(keep ? toJson(await done(kv().get(saved[0]))) : '{}');
    for (const k of saved) await done(kv().delete(k));
    await done(kv().put(index, format === 7 ? 'index' : saved[0]));
    await done(kv().put(format, 'format'));
    db.close();
  }, { keep: real, format });
}

test('an index saved before there was one per source is reused without reading documents again', async ({ page }) => {
  const folder = join(dir, 'Migrated');
  writeDocuments(folder);
  await ready(page, folder);
  await saveAsOldFormat(page, true);
  await page.reload();
  await expect(page.locator('#count')).toContainText(`${READABLE} documents`);
  expect(await page.evaluate(() => window.progress.some((p) => p.includes('Reading documents')))).toBe(false);
  await search(page, 'oscillator unit');
  expect(await topHit(page)).toBe('Oscillator Unit OU-200.pdf p1');
  const keys = await page.evaluate(async () => {
    const db = await new Promise((resolve) => { const r = indexedDB.open('desklamp', 2); r.onsuccess = () => resolve(r.result); });
    return new Promise((resolve) => { const r = db.transaction('kv').objectStore('kv').getAllKeys(); r.onsuccess = () => resolve(r.result.filter((k) => /^(index|format)/.test(k))); });
  });
  expect(keys).toEqual(['format', 'index:']);
});

test('an index saved as JSON is converted without reading documents again', async ({ page }) => {
  const folder = join(dir, 'Converted');
  writeDocuments(folder);
  await ready(page, folder);
  await saveAsOldFormat(page, true, 8);
  await page.reload();
  await expect(page.locator('#count')).toContainText(`${READABLE} documents`);
  expect(await page.evaluate(() => window.progress.some((p) => p.includes('Reading documents')))).toBe(false);
  await search(page, 'oscillator unit');
  expect(await topHit(page)).toBe('Oscillator Unit OU-200.pdf p1');
  const saved = await page.evaluate(async () => {
    const db = await new Promise((resolve) => { const r = indexedDB.open('desklamp', 2); r.onsuccess = () => resolve(r.result); });
    const kv = db.transaction('kv').objectStore('kv');
    const get = (k) => new Promise((resolve) => { const r = kv.get(k); r.onsuccess = () => resolve(r.result); });
    const index = await get('index:');
    return { format: await get('format'), packed: index?.ids instanceof Uint32Array };
  });
  expect(saved).toEqual({ format: 9, packed: true });
});

test('an index of several sources saved the old way is rebuilt from the stored text, not the documents', async ({ browser }) => {
  const readable = Object.keys(DOCS).filter((n) => !n.includes('/'));
  const b64 = (name) => readFileSync(join(dir, 'Documents', name)).toString('base64');
  const extra = makePdf([['Lamp shade sequence', 'Turn in a star pattern']], 'Lamp Guide').toString('base64');
  const folders = [
    { name: 'Documents', files: Object.fromEntries(readable.map((n) => [n, b64(n)])) },
    { name: 'Extra', files: { 'Lamp Guide.pdf': extra } },
  ];
  const page = await (await browser.newContext()).newPage();
  await page.addInitScript(fakeDocumentFolders, folders);
  await page.goto(PAGE);
  await page.locator('#pick').click();
  await expect(page.locator('#count')).toContainText(`${readable.length} documents`, { timeout: 30000 });
  await openSettings(page);
  await page.locator('#add-folder').click();
  await page.keyboard.press('Escape');
  await expect(page.locator('#count')).toContainText(`${readable.length + 1} documents`, { timeout: 30000 });
  await expect(page.locator('#progress')).toBeEmpty();
  await saveAsOldFormat(page, false);
  await page.evaluate(() => { window.progress = []; });
  const reopened = await page.context().newPage();
  await reopened.addInitScript(fakeDocumentFolders, []);
  await reopened.goto(PAGE); // same origin, same storage: starts with the older saved index
  await expect(reopened.locator('#count')).toContainText(`${readable.length + 1} documents`, { timeout: 30000 });
  await search(reopened, 'lamp shade');
  expect(await topHit(reopened)).toBe('Extra:Lamp Guide.pdf p1');
  await search(reopened, '45-1120');
  expect(await topHit(reopened)).toBe('Oscillator Unit OU-200.pdf p2');
});

test('shows the name from the first page, and corrections are kept and searchable', async ({ page }) => {
  await ready(page);
  await search(page, 'cylinder servicing');
  expect(await topHit(page)).toBe('DOC-11-GD-0008.pdf p1');
  await expect(page.locator('#results .top h2')).toHaveText('Storage Cylinder Servicing');
  await search(page, 'clean water');
  await expect(page.locator('#results .top .p')).toHaveText('p. 2');
  await expect(page.locator('#results .top .s')).toHaveText('≈ 2 Prefill');
  await expect(page.locator('#results .top .loc')).toHaveText('DOC-11-GD-0008');
  await page.keyboard.press('F2');
  await page.locator('#edit-title').fill('Cylinder prefill card');
  await page.locator('#edit-rev').fill('C');
  await page.locator('#edit-typename').fill('Document');
  await page.locator('#edit button[value="save"]').click();
  await expect(page.locator('#results .top h2')).toHaveText('Cylinder prefill card');
  await expect(page.locator('#results .top .rev')).toHaveText('Rev C');
  await search(page, 'prefill card');
  expect(await topHit(page)).toMatch(/^DOC-11-GD-0008\.pdf p/);
  await page.reload();
  await expect(page.locator('#count')).toContainText(`${READABLE} documents`);
  await search(page, 'clean water');
  await expect(page.locator('#results .top h2')).toHaveText('Cylinder prefill card');
  await expect(page.locator('#results .top .rev')).toHaveText('Rev C');
});

test('field filters narrow results and show as chips that remove them', async ({ page }) => {
  await ready(page);
  await search(page, 'widget');
  const all = await page.locator('#results .group').count();
  expect(all).toBeGreaterThan(1);
  await search(page, 'widget doc:DOC-25-GD-0101');
  await expect(page.locator('#filters .chip')).toHaveCount(1);
  await expect(page.locator('#results .top')).toHaveAttribute('data-path', 'DOC-25-GD-0101.pdf');
  expect(await page.locator('#results .group').evaluateAll((g) => g.map((x) => x.dataset.path))).toEqual(expect.arrayContaining(['DOC-25-GD-0101.pdf']));
  expect(new Set(await page.locator('#results .group').evaluateAll((g) => g.map((x) => x.dataset.path))).size).toBe(1);
  await search(page, 'widget doc:DOC-25-GD-0101 rev:B type:GD page:3');
  await expect(page.locator('#filters .chip')).toHaveCount(4);
  await expect(page.locator('#results .top .p')).toHaveText('p. 3');
  await search(page, 'widget doc:DOC-25-GD-0101 rev:Z');
  await expect(page.locator('#results .opt')).toHaveCount(0);
  await search(page, `widget modified:>${new Date().getFullYear() - 1}`);
  await expect(page.locator('#results .group').first()).toBeVisible();
  await search(page, 'widget modified:<2000');
  await expect(page.locator('#results .opt')).toHaveCount(0);
  await search(page, 'widget doc:DOC-25-GD-0101');
  await page.locator('#filters .chip').click();
  await expect(page.locator('#q')).toHaveValue('widget');
  await expect(page.locator('#filters .chip')).toHaveCount(0);
  await expect.poll(() => page.locator('#results .group').count()).toBe(all);
});

test('filters can be added from a list, their values are suggested, and filters alone list documents', async ({ page }) => {
  await ready(page);
  await page.locator('#addfilter').click();
  await expect(page.locator('#filter-pop')).toBeVisible();
  await page.locator('#filter-pop button', { hasText: 'rev:' }).click();
  await expect(page.locator('#q')).toHaveValue('rev:');
  await page.locator('#filter-pop button', { hasText: /^B/ }).first().click();
  await expect(page.locator('#q')).toHaveValue('rev:B ');
  await expect(page.locator('#filter-pop')).toBeHidden();
  await expect(page.locator('#filters .chip')).toHaveCount(1);
  await expect(page.locator('#results .top')).toHaveAttribute('data-path', 'DOC-25-GD-0101.pdf');
  await page.locator('#q').fill('type:');
  await expect(page.locator('#filter-pop')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('#filter-pop')).toBeHidden();
  await search(page, 'doc:DOC-25-GD-0101 page:2-3');
  expect(await page.locator('#results .opt:not(.more) .p').allInnerTexts()).toEqual(expect.arrayContaining(['p. 2', 'p. 3']));
  await page.locator('#q').fill('rev:Z');
  await expect(page.locator('#results .opt')).toHaveCount(0);
});

test('narrows results to one document type', async ({ page }) => {
  await ready(page);
  await search(page, 'check');
  await expect(page.locator('#types button').first()).toHaveText(/^All \d+$/);
  await expect(page.locator('#types button[data-type="FO"]')).toHaveText('FO 1');
  await page.locator('#types button[data-type="FO"]').click();
  await expect(page.locator('#results .group')).toHaveCount(1);
  await expect(page.locator('#results .top')).toHaveAttribute('data-path', 'DOC-07-FO-0004.pdf');
  await expect(page.locator('#results .top h2')).toHaveText('Daily Cleaning Check Form');
  await expect(page.locator('#results .top .rev')).toHaveText('Rev A');
});

test('shows section, revision and printed page, and finds pages by section', async ({ page }) => {
  await ready(page);
  await search(page, 'compact system removal');
  await expect(page.locator('#results .top h2')).toHaveText('Component Service Guide Complete Widget Assembly');
  await expect(page.locator('#results .top .p')).toHaveText('p. 3');
  await search(page, 'widget installation');
  expect(await topHit(page)).toBe('DOC-25-GD-0101.pdf p4');
});

test('detects headings, revision, titles and printed pages from varied layouts', async ({ page }) => {
  await ready(page);
  await search(page, 'quartz alignment');
  await expect(page.locator('#results .top h2')).toHaveText('Quartz Calibrator Guide');
  await expect(page.locator('#results .top .rev')).toHaveText('Rev D');
  await expect(page.locator('#results .top .s')).toContainText('Chapter 2 Quartz alignment');
  // A "Contents" heading is not a title, so the PDF's own title is used.
  await search(page, 'introduction reference handbook');
  await expect(page.locator('#results .top h2')).toContainText('Quartz Reference Handbook');
  // A file path in the PDF's title is ignored in favour of the file name.
  await search(page, 'appendix data tables');
  await expect(page.locator('#results .top h2')).toContainText('Path Title');
  await expect(page.locator('#results .top h2')).not.toContainText('Docs');
  // Page numbers printed alone count when they keep a steady offset from the PDF page.
  await search(page, 'gauge bravo procedure');
  await expect(page.locator('#results .top .p')).toContainText('p. 2 (4)');
  // A revision field on the cover line is not part of the title.
  await search(page, 'drawer runner realignment');
  await expect(page.locator('#results .top h2')).toContainText('Drawer Refit');
  await expect(page.locator('#results .top h2')).not.toContainText('Revision');
  // Bare numbers and bracketed labels are not headings; a number alone on its line joins the next line.
  await search(page, 'fan housing');
  await expect(page.locator('#results .top .s')).toContainText('Housing Inspection');
  await expect(page.locator('#results .top .s')).not.toContainText('NOTE');
  await search(page, 'frame clamps');
  await expect(page.locator('#results .top .s')).toContainText('3 Panel Removal');
  // "n/N" footers are used when they keep a steady offset, even if N is not the document's length.
  await search(page, 'sensor mount calibration three');
  await expect(page.locator('#results .top .p')).toContainText('p. 3 (5)');
});

for (const scheme of ['light', 'dark']) {
  test(`has no WCAG 2.2 AA problems (${scheme})`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: scheme });
    await page.goto(PAGE);
    await expect(page.locator('#setup')).toBeVisible();
    await page.addScriptTag({ path: join(import.meta.dirname, '..', 'node_modules', 'axe-core', 'axe.min.js') });
    const onWelcome = await page.evaluate(() => window.axe.run(document, { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] }).then((r) => r.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target).join(' | ')}`)));
    expect(onWelcome).toEqual([]);
    await page.reload();
    await ready(page);
    await search(page, 'weight');
    await page.addScriptTag({ path: join(import.meta.dirname, '..', 'node_modules', 'axe-core', 'axe.min.js') });
    const found = await page.evaluate(() => window.axe.run(document, { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] }).then((r) => r.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target).join(' | ')}`)));
    expect(found).toEqual([]);
    await openSettings(page);
    await page.locator('#settings details:has(#copy-details) summary').click();
    await page.locator('.subs summary').click();
    const inSettings = await page.evaluate(() => window.axe.run(document, { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] }).then((r) => r.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target).join(' | ')}`)));
    expect(inSettings).toEqual([]);
  });
}

for (const scheme of /** @type {const} */ (['light', 'dark'])) {
  test(`no blank white page box is ever shown (${scheme})`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: scheme });
    await page.addInitScript(() => {
      /** @type {any} */ (window).blankSeen = 0;
      const tick = () => {
        const c = /** @type {HTMLCanvasElement | null} */ (document.getElementById('pv-canvas'));
        if (c && c.offsetWidth > 0) {
          const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
          let any = false;
          for (let i = 3; i < d.length; i += 4) if (d[i]) { any = true; break; }
          if (!any) /** @type {any} */ (window).blankSeen++;
        }
        requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    });
    await ready(page);
    await expect(page.locator('#pv-canvas')).toBeHidden();
    await search(page, 'DX40112-228');
    await expect(page.locator('#pv-canvas')).toBeVisible();
    await search(page, 'oscillator');
    const before = await page.locator('#pv-head').textContent();
    await page.keyboard.press('ArrowDown');
    // The preview switches to the next page; then let a number of frames pass so a blank canvas would be seen.
    await expect(page.locator('#pv-head')).not.toHaveText(before ?? '');
    await page.evaluate(() => new Promise((done) => { let n = 0; const f = () => (++n < 60 ? requestAnimationFrame(f) : done(undefined)); requestAnimationFrame(f); }));
    expect(await page.evaluate(() => /** @type {any} */ (window).blankSeen)).toBe(0);
  });
}

test('Reindex reads only new or changed documents per folder, and Rebuild reads everything again', async ({ browser }) => {
  const b64 = (name) => readFileSync(join(dir, 'Documents', name)).toString('base64');
  const readable = Object.keys(DOCS).filter((n) => !n.includes('/'));
  const lamp = makePdf([['Lamp shade sequence', 'Turn in a star pattern']], 'Lamp Guide').toString('base64');
  const label = makePdf([['Label replacement kit', 'Use the orange marker']], 'Label Guide').toString('base64');
  const page = await (await browser.newContext()).newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.addInitScript((initial) => {
    // A folder whose files can be changed by the test: window.docs maps name to {b64, t}.
    window.docs = Object.fromEntries(Object.entries(initial).map(([n, b]) => [n, { b64: b, t: 1000 }]));
    const bytes = (b) => Uint8Array.from(atob(b), (c) => c.charCodeAt(0));
    const dir = {
      kind: 'directory', name: 'Documents',
      queryPermission: async () => 'granted', requestPermission: async () => 'granted', isSameEntry: async (o) => o === dir,
      getFileHandle: async (n) => {
        if (!window.docs[n]) throw new DOMException('missing', 'NotFoundError');
        return { kind: 'file', name: n, getFile: async () => new File([bytes(window.docs[n].b64)], n, { lastModified: window.docs[n].t }) };
      },
      values: async function* () {
        for (const [n, d] of Object.entries(window.docs)) yield { kind: 'file', name: n, getFile: async () => new File([bytes(d.b64)], n, { lastModified: d.t }) };
      },
    };
    window.showDirectoryPicker = async () => dir;
    window.progress = [];
    new MutationObserver(() => window.progress.push(document.querySelector('#progress')?.textContent)).observe(document, { subtree: true, childList: true, characterData: true });
  }, { ...Object.fromEntries(readable.map((n) => [n, b64(n)])), 'Lamp Guide.pdf': lamp });
  await page.goto(PAGE);
  await page.locator('#pick').click();
  await expect(page.locator('#count')).toContainText(`${readable.length + 1} documents`, { timeout: 30000 });
  await expect(page.locator('#progress')).toBeEmpty();

  // Nothing changed: nothing is read.
  await openSettings(page);
  await page.evaluate(() => { window.progress = []; });
  await page.locator('#reindex').click();
  await expect(page.locator('#reading-note')).toContainText('no changes');
  expect(await page.evaluate(() => window.progress.filter((t) => t?.startsWith('Reading')))).toEqual([]);

  // One document changed, one removed, one added: only those are read.
  await page.evaluate(([s]) => {
    window.docs['Lamp Guide.pdf'].t = 5000;
    delete window.docs['Shelf Bracket.pdf'];
    window.docs['Label Guide.pdf'] = { b64: s, t: 1000 };
  }, [label]);
  await page.locator('#folders-list li').getByRole('button', { name: /^Check for changes/ }).click();
  await expect(page.locator('#reading-note')).toContainText('1 new, 1 changed, 1 removed');
  await page.locator('#changes summary').click();
  const list = page.locator('#changes-list');
  await expect(list).toContainText('Changed (1)');
  await expect(list).toContainText('Lamp Guide.pdf');
  await expect(list).toContainText('Text unchanged');
  await expect(list).toContainText('New (1)');
  await expect(list).toContainText('Label Guide.pdf');
  await expect(list).toContainText('Removed (1)');
  await expect(list).toContainText('Shelf Bracket.pdf');
  expect(await page.evaluate(() => window.progress.some((t) => t?.startsWith('Reading documents: 2 of 2 (')))).toBe(true);
  await page.keyboard.press('Escape');
  await search(page, 'orange marker');
  expect(await topHit(page)).toBe('Label Guide.pdf p1');
  await expect(page.locator('.group[data-path="Shelf Bracket.pdf"]')).toHaveCount(0);

  // Rebuild asks first, then reads every document again.
  await openSettings(page);
  await page.evaluate(() => { window.progress = []; });
  await page.locator('#rebuild').click();
  await expect(page.locator('#rebuild')).toHaveText('Read every document again?');
  await page.locator('#rebuild').click();
  await expect.poll(() => page.evaluate(() => window.progress.some((t) => /^Reading documents: \d+ of (\d+) \(/.test(t ?? '') && Number(t.split(' of ')[1].split(' ')[0]) === Object.keys(window.docs).length))).toBe(true);
  await expect(page.locator('#progress')).toBeEmpty();
  expect(errors).toEqual([]);
});

/** A stand-in folder tree in memory. @param {{root: any, picks: string[]}} a files are base64 PDFs; picks are the paths the picker returns in turn */
function fakeTree({ root, picks }) {
  const nodes = new Map();
  const build = (name, spec, parent) => {
    const node = {
      kind: 'directory', name, parent, kids: new Map(),
      queryPermission: async () => 'granted', requestPermission: async () => 'granted',
      isSameEntry: async (o) => o === node,
      resolve: async (o) => { const p = []; for (let n = o; n; n = n.parent) { if (n === node) return p.reverse(); p.unshift(n.name); } return null; },
      getDirectoryHandle: async (n) => { const k = node.kids.get(n); if (k?.kind !== 'directory') throw new DOMException('missing', 'NotFoundError'); return k; },
      getFileHandle: async (n) => { const k = node.kids.get(n); if (k?.kind !== 'file') throw new DOMException('missing', 'NotFoundError'); return k; },
      values: async function* () { yield* node.kids.values(); },
    };
    for (const [n, v] of Object.entries(spec)) {
      if (typeof v === 'string') {
        const blob = new Blob([Uint8Array.from(atob(v), (c) => c.charCodeAt(0))]);
        node.kids.set(n, { kind: 'file', name: n, getFile: async () => new File([blob], n, { lastModified: 1000 }) });
      } else node.kids.set(n, build(n, v, node));
    }
    return node;
  };
  const top = build('Cloud', root, null);
  const find = (path) => path.split('/').filter(Boolean).reduce((n, p) => n.kids.get(p), top);
  const queue = picks.map((p) => (p ? find(p) : top));
  window.showDirectoryPicker = async () => queue.shift();
}

test('a folder that contains an existing source merges it without reading its documents again, and subfolders can be left out', async ({ page }) => {
  const b64 = (name) => readFileSync(join(dir, 'Documents', name)).toString('base64');
  const readable = Object.keys(DOCS).filter((n) => !n.includes('/'));
  const library = Object.fromEntries(readable.map((n) => [n, b64(n)]));
  const root = {
    Library: library,
    Reference: { 'Lamp Guide.pdf': makePdf([['Lamp shade sequence', 'Turn in a star pattern']], 'Lamp Guide').toString('base64') },
    Photos: { 'Toaster Notes.pdf': makePdf([['Toaster lever rebuild']], 'Toasters').toString('base64') },
  };
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.addInitScript(() => {
    window.progress = [];
    new MutationObserver(() => window.progress.push(document.querySelector('#progress')?.textContent)).observe(document, { subtree: true, childList: true, characterData: true });
  });
  await page.addInitScript(fakeTree, { root, picks: ['Library', '', 'Library'] });
  await page.goto(PAGE);
  await page.locator('#pick').click();
  await expect(page.locator('#count')).toContainText(`${readable.length} documents`, { timeout: 30000 });
  await expect(page.locator('#progress')).toBeEmpty();
  await openSettings(page);

  // Picking the folder around it asks first, then merges: one source, only the new documents are read.
  await page.locator('#add-folder').click();
  await expect(page.locator('#sources-plan')).toContainText(`${readable.length} documents already read are kept`);
  await expect(page.locator('#sources-plan')).toContainText('2 more documents will be read');
  await page.getByRole('button', { name: 'Merge and continue' }).click();
  await expect(page.locator('#folders-list > li')).toHaveCount(1);
  await expect(page.locator('#folders-list > li')).toContainText('Merged from 1 folder');
  await expect(page.locator('#sources-plan')).toBeHidden();
  await expect.poll(() => page.evaluate(() => window.progress.some((t) => t?.startsWith('Reading documents: 2 of 2 (')))).toBe(true);
  await expect(page.locator('#progress')).toBeEmpty();
  await page.keyboard.press('Escape');
  await expect(page.locator('#count')).toContainText(`${readable.length + 2} documents`);
  await search(page, '45-1120');
  expect(await topHit(page)).toBe('Cloud:Library/Oscillator Unit OU-200.pdf p2');
  await search(page, 'lamp shade');
  expect(await topHit(page)).toBe('Cloud:Reference/Lamp Guide.pdf p1');

  // Leaving a subfolder out drops its documents from search; ticking it brings them back.
  await openSettings(page);
  await page.locator('.subs summary').click();
  const photos = page.getByRole('checkbox', { name: 'Include Photos' });
  await photos.uncheck();
  await page.keyboard.press('Escape');
  await page.locator('#q').fill('');
  await expect(page.locator('#count')).toContainText(`${readable.length + 1} documents`);
  await search(page, 'toaster');
  await expect(page.locator('#results .opt')).toHaveCount(0);
  await openSettings(page);
  await page.getByRole('checkbox', { name: 'Include Photos' }).check();
  await page.keyboard.press('Escape');
  await page.locator('#q').fill('');
  await expect(page.locator('#count')).toContainText(`${readable.length + 2} documents`);
  await search(page, 'toaster');
  expect(await topHit(page)).toBe('Cloud:Photos/Toaster Notes.pdf p1');

  // A folder inside a source is already included.
  await openSettings(page);
  await page.locator('#add-folder').click();
  await expect(page.locator('#sources-note')).toContainText('is already included in "Cloud"');
  await expect(page.locator('#folders-list > li')).toHaveCount(1);
  expect(errors).toEqual([]);
});

test('a very large first read waits for a go-ahead and reads nothing until then', async ({ page }) => {
  const pdf = makePdf([['Sample page']], 'Sample').toString('base64');
  const many = Object.fromEntries(Array.from({ length: 2001 }, (_, i) => [`Document ${i}.pdf`, pdf]));
  await page.addInitScript(fakeTree, { root: { Big: many }, picks: ['Big'] });
  await page.goto(PAGE);
  await page.locator('#pick').click();
  await expect(page.locator('#sources-plan')).toContainText('Read 2,001 documents?');
  await expect(page.locator('#sources-plan')).toContainText('downloaded');
  await page.getByRole('button', { name: 'Not now' }).click();
  await expect(page.locator('#sources-plan')).toBeHidden();
  await expect(page.locator('#folders-list > li')).toContainText('0 documents');
});

test('a saved folder that is already allowed previews at once, before the folder listing finishes', async ({ page }) => {
  // A secure origin (served from memory) lets the page keep a real folder handle between visits.
  const html = readFileSync(PAGE.replace('file://', ''));
  const origin = 'http://localhost:4173';
  await page.route(`${origin}/**`, (r) => (new URL(r.request().url()).pathname === '/'
    ? r.fulfill({ contentType: 'text/html', body: html })
    : r.fulfill({ status: 404, body: '' })));
  await page.addInitScript(() => {
    // The first visit picks a folder in browser storage; later visits list it slowly.
    window.showDirectoryPicker = async () => (await navigator.storage.getDirectory()).getDirectoryHandle('documents');
    if (localStorage.getItem('slow')) {
      const values = FileSystemDirectoryHandle.prototype.values;
      FileSystemDirectoryHandle.prototype.values = async function* () {
        await new Promise((r) => setTimeout(r, 6000));
        yield* values.call(this);
      };
    }
  });
  await page.goto(origin);
  await page.evaluate(async (files) => {
    const root = await navigator.storage.getDirectory();
    const d = await root.getDirectoryHandle('documents', { create: true });
    for (const [name, b64] of Object.entries(files)) {
      const w = await (await d.getFileHandle(name, { create: true })).createWritable();
      await w.write(Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)));
      await w.close();
    }
  }, Object.fromEntries(Object.keys(DOCS).filter((n) => !n.includes('/')).map((n) => [n, readFileSync(join(dir, 'Documents', n)).toString('base64')])));
  await page.locator('#pick').click();
  await expect(page.locator('#count')).toContainText('documents', { timeout: 30000 });
  await expect(page.locator('#progress')).toBeEmpty({ timeout: 30000 });
  // Wait until the index and the folder are saved, so the next visit starts from them.
  await expect.poll(() => page.evaluate(() => new Promise((res) => {
    const r = indexedDB.open('desklamp');
    r.onsuccess = () => {
      const k = r.result.transaction('kv').objectStore('kv').getAllKeys();
      k.onsuccess = () => { r.result.close(); res(k.result.includes('folders') && k.result.some((x) => String(x).startsWith('index:'))); };
    };
  }))).toBe(true);
  await page.evaluate(() => localStorage.setItem('slow', '1'));

  await page.reload();
  await search(page, 'DX40112-228');
  await expect(page.locator('#pv-head')).not.toContainText('Reconnect the folder', { timeout: 4000 });
  await expect(page.locator('#pv-canvas')).toBeVisible({ timeout: 4000 });
  await expect(page.locator('#pv-head')).not.toContainText('Reconnect the folder');
});

test('first run shows one welcome step, with search hidden until a folder is chosen', async ({ page }) => {
  await page.goto(PAGE);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Welcome to DeskLamp');
  await expect(page.locator('#pick')).toBeVisible();
  await expect(page.locator('#q')).toBeHidden();
  await expect(page.locator('#addfilter')).toBeHidden();
  await expect(page.locator('#count')).toBeHidden();
  await expect(page.locator('#setup input')).toHaveCount(0);
});

test('first run explains when the browser cannot choose folders', async ({ page }) => {
  await page.addInitScript(() => { delete Object.getPrototypeOf(window).showDirectoryPicker; delete window.showDirectoryPicker; });
  await page.goto(PAGE);
  await expect(page.locator('#pick')).toBeHidden();
  await expect(page.locator('#pick-unsupported')).toContainText('Microsoft Edge or Google Chrome');
});

test('part numbers and groups are found from headings, with names, and filter results', async ({ page }) => {
  await ready(page);
  // Detection of part-number-like tokens and their names.
  const found = await page.evaluate(() => ({
    parts: partsIn('Clip ZP-6630 qty 1 on 2026-03-15, section 9.8.7, page 10-20, plain 1500 rpm, DOC-12-MA-0034').join(' '),
    rows: partRows('Screwdriver\nTL-2201\nMeasuring tape  TL-2202  1\nDrive belt ZP-5520 2').map((r) => `${r.name}|${r.number}`),
    flags: Array.from(pageFlags(['2 Tools\nTL-2201', 'Tape TL-2202', '3 Other\nZP-1111'], [{ words: ['tools'] }])),
  }));
  expect(found.parts).toBe('ZP-6630 DOC-12-MA-0034');
  expect(found.rows).toEqual(['Screwdriver|TL-2201', 'Measuring tape|TL-2202', 'Drive belt|ZP-5520']);
  expect(found.flags).toEqual([129, 129, 128]);
  // Set the groups in Settings.
  await openSettings(page);
  await page.locator('#groups-text').fill('Parts: spare parts\nEquipment: tools');
  await page.locator('#groups-save').click();
  await expect(page.locator('#groups-note')).toContainText('Saved 2 groups');
  await page.locator('#settings-back').click();
  await search(page, 'zephyr group:parts');
  await expect(page.locator('#filters .chip')).toHaveText(/Group.*parts/);
  await expect(page.locator('#parts')).toBeVisible();
  const rows = await page.locator('#parts li').evaluateAll((l) => l.map((x) => x.querySelector('span')?.textContent + '|' + x.querySelector('.num')?.textContent));
  expect(rows).toEqual(expect.arrayContaining(['Zephyr filter cartridge|ZP-4410-02', 'Zephyr drive belt|ZP-5520', 'Zephyr clip kit|ZP-6630']));
  expect(rows.some((r) => r.includes('TL-22'))).toBe(false);
  // Pages: spare parts page 3 and page 4 before the next numbered heading (the seal kit line); not the upkeep line.
  expect((await page.locator('#results .opt:not(.more) .p').allInnerTexts()).sort()).toEqual(['p. 3', 'p. 4']);
  await search(page, 'group:equipment');
  expect(await page.locator('#parts .num').allInnerTexts()).toEqual(['TL-2201', 'TL-2202']);
  await search(page, 'zephyr has:part');
  await expect(page.locator('#results .opt:not(.more)')).toHaveCount(3);
  await search(page, 'group:nothing');
  await expect(page.locator('#results .opt')).toHaveCount(0);
  await page.locator('#q').fill('group:');
  await expect(page.locator('#filter-pop')).toContainText('Equipment');
});

test('placeholder shapes clear once content is shown and stop animating with reduced motion', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const errors = await ready(page);
  await search(page, 'oscillator');
  await expect(page.locator('#results-sk')).toBeHidden();
  await expect(page.locator('#list')).not.toHaveAttribute('aria-busy', 'true');
  await page.locator('#settings-open').click();
  await expect(page.locator('#tiles-pc dd').first()).not.toHaveText('');
  await expect(page.locator('#settings .sk')).toHaveCount(0);
  await expect(page.locator('#tiles-pc')).not.toHaveAttribute('aria-busy', 'true');
  const anim = await page.evaluate(() => {
    const i = document.createElement('i');
    i.className = 'sk';
    document.body.append(i);
    return getComputedStyle(i).animationName;
  });
  expect(anim).toBe('none');
  expect(errors).toEqual([]);
});

test('"Open with" on a PDF searches for that document, and the new-search shortcut clears the box', async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(window, 'launchQueue', { configurable: true, value: { setConsumer: (cb) => { window.launched = cb; } } });
  });
  const errors = await ready(page);
  await page.evaluate(() => window.launched({ files: [{ kind: 'file', getFile: async () => new File([''], 'Oscillator Unit OU-200.pdf') }], targetURL: location.href }));
  await expect(page.locator('#q')).toHaveValue('Oscillator Unit OU-200');
  await expect(page.locator('#results')).toHaveAttribute('data-q', 'Oscillator Unit OU-200');
  expect(await topHit(page)).toBe('Oscillator Unit OU-200.pdf p1');
  await openSettings(page);
  await page.evaluate(() => window.launched({ files: [], targetURL: `${location.href.split('?')[0]}?new=1` }));
  await expect(page.locator('#settings')).toBeHidden();
  await expect(page.locator('#q')).toHaveValue('');
  await expect(page.locator('#q')).toBeFocused();
  expect(errors).toEqual([]);
});

test('a page opened without a launch queue (a plain tab) still starts, and "?new=1" starts a new search', async ({ page }) => {
  await page.addInitScript(() => { Object.defineProperty(window, 'launchQueue', { configurable: true, value: undefined }); });
  const errors = await ready(page);
  await page.goto(`${PAGE}?new=1`);
  await expect(page.locator('#q')).toBeFocused();
  expect(errors).toEqual([]);
});

test('Settings opens and closes with a fade, or at once when less motion is asked for', async ({ page }) => {
  const errors = await ready(page);
  await page.evaluate(() => {
    window.fades = 0;
    const start = document.startViewTransition.bind(document);
    document.startViewTransition = (f) => { window.fades++; return start(f); };
  });
  await openSettings(page);
  await page.locator('#settings-back').click();
  await expect(page.locator('#settings')).toBeHidden();
  expect(await page.evaluate(() => window.fades)).toBe(2);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await openSettings(page);
  expect(await page.evaluate(() => window.fades)).toBe(2);
  // Without View Transitions at all (an older browser) the screens still change.
  await page.locator('#settings-back').click();
  await page.evaluate(() => { document.startViewTransition = undefined; });
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await openSettings(page);
  await page.locator('#settings-back').click();
  await expect(page.locator('#settings')).toBeHidden();
  expect(errors).toEqual([]);
});


test('short steps show in Settings only, never in the footer', async ({ page }) => {
  const errors = await ready(page);
  const seen = await page.evaluate(() => window.progress.filter(Boolean));
  expect(seen.filter((t) => /Loading the index|Saving the index|documents found/.test(t))).toEqual([]);
  expect(seen.some((t) => t.startsWith('Reading'))).toBe(true);
  expect(errors).toEqual([]);
});

/**
 * Stands in for the index file pickers: one file held in memory. window.indexData holds its base64 bytes and modified
 * time, and window.setIndexFile replaces it, as if another PC saved it. @param {{b64: string, t: number}|null} seed
 */
function fakeIndexFile(seed) {
  window.indexData = seed;
  window.setIndexFile = (d) => { window.indexData = d; };
  const bytes = (b) => Uint8Array.from(atob(b), (c) => c.charCodeAt(0));
  const file = {
    kind: 'file', name: 'DeskLamp index.dlx',
    queryPermission: async () => 'granted', requestPermission: async () => 'granted', isSameEntry: async (o) => o === file,
    getFile: async () => new File(window.indexData ? [bytes(window.indexData.b64)] : [], 'DeskLamp index.dlx', { lastModified: window.indexData?.t ?? 0 }),
    createWritable: async () => {
      const parts = [];
      return {
        write: async (d) => { parts.push(d); },
        close: async () => {
          const u8 = new Uint8Array(await new Blob(parts).arrayBuffer());
          let s = '';
          for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode(...u8.subarray(i, i + 0x8000));
          window.indexData = { b64: btoa(s), t: Math.max(Date.now(), (window.indexData?.t ?? 0) + 1) };
        },
      };
    },
  };
  window.pickerOptions = [];
  window.showSaveFilePicker = async (o) => { window.pickerOptions.push(o); return file; };
  window.showOpenFilePicker = async (o) => { window.pickerOptions.push(o); return [file]; };
}

/** Opens a new PC's page with the index file stand-in. @param {import('@playwright/test').Browser} browser @param {any} seed */
async function newPc(browser, seed) {
  const page = await (await browser.newContext()).newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.addInitScript(fakeIndexFile, seed);
  await page.addInitScript(fakeDiskFolder, readTree(join(dir, 'Documents')));
  await page.addInitScript(() => {
    window.progress = [];
    new MutationObserver(() => window.progress.push(document.querySelector('#progress')?.textContent)).observe(document, { subtree: true, childList: true, characterData: true });
  });
  await page.goto(PAGE);
  return { page, errors };
}

test('the index is saved to a chosen file, and another PC opens it instead of reading every document', async ({ browser }) => {
  const { page: a, errors } = await newPc(browser, null);
  await a.locator('#pick').click();
  await expect(a.locator('#count')).toContainText(`${READABLE + extraDocuments} documents`, { timeout: 30000 });
  await openSettings(a);
  await expect(a.locator('#file-state')).toContainText('No index file');
  await expect(a.locator('#file-stop')).toBeHidden();
  await a.locator('#file-save').click();
  await expect(a.locator('#file-state')).toContainText('DeskLamp index.dlx · Up to date · saved');
  await expect(a.locator('#file-state')).toContainText('by this PC');
  await expect(a.locator('#file-open')).toHaveText('Open another index file');
  const saved = await a.evaluate(() => window.indexData);
  expect(saved.b64.length).toBeGreaterThan(1000);

  const { page: b, errors: errorsB } = await newPc(browser, saved);
  await expect(b.locator('#setup-file')).toBeVisible();
  await b.locator('#setup-open').click();
  await expect(b.locator('#setup-file-text')).toContainText(`Loaded ${READABLE + extraDocuments} documents`);
  await expect(b.locator('#setup-open')).toBeHidden();
  // Both pickers filter on the index extension only, and the suggested name has it, so a saved file shows by default.
  for (const o of [...(await a.evaluate(() => window.pickerOptions)), ...(await b.evaluate(() => window.pickerOptions))]) {
    expect(o.types).toEqual([{ description: 'DeskLamp index', accept: { 'application/x-desklamp-index': ['.dlx'] } }]);
    expect(o.excludeAcceptAllOption ?? false).toBe(false);
    if (o.suggestedName) expect(o.suggestedName).toMatch(/\.dlx$/);
  }
  await b.locator('#pick').click();
  await expect(b.locator('#setup')).toBeHidden();
  await expect(b.locator('#count')).toContainText(`${READABLE + extraDocuments} documents`);
  await search(b, 'oscillator unit');
  expect(await topHit(b)).toBe('Oscillator Unit OU-200.pdf p1');
  expect(await b.evaluate(() => window.progress.some((p) => p?.includes('Reading documents')))).toBe(false);
  await openSettings(b);
  await expect(b.locator('#file-state')).toContainText('by another PC');
  await expect(b.locator('#folders-list li')).toHaveCount(1);

  // Groups saved on one PC reach the other when it comes back to DeskLamp.
  await a.locator('#groups-text').fill('Parts: spare parts');
  await a.locator('#groups-save').click();
  await expect.poll(() => a.evaluate(() => window.indexData.t)).toBeGreaterThan(saved.t);
  const newer = await a.evaluate(() => window.indexData);
  await b.evaluate((d) => { window.setIndexFile(d); document.dispatchEvent(new Event('visibilitychange')); }, newer);
  await expect(b.locator('#groups-text')).toHaveValue('Parts: spare parts');

  await b.locator('#file-stop').click();
  await expect(b.locator('#file-state')).toContainText('No index file');
  expect([...errors, ...errorsB]).toEqual([]);
});

test('a file that is not a DeskLamp index is refused and the index on this PC is kept', async ({ browser }) => {
  const { page, errors } = await newPc(browser, { b64: Buffer.from(gzipSync(Buffer.from('not an index'))).toString('base64'), t: 5 });
  await page.locator('#pick').click();
  await expect(page.locator('#count')).toContainText(`${READABLE + extraDocuments} documents`, { timeout: 30000 });
  await openSettings(page);
  await page.locator('#file-open').click();
  await expect(page.locator('#file-state')).toContainText('could not be loaded');
  await expect(page.locator('#count')).toContainText(`${READABLE + extraDocuments} documents`);
  expect(errors).toEqual([]);
});

test('the welcome screen says what is happening and what went wrong, instead of staying silent', async ({ browser }) => {
  // An unusable file: the reason shows on the welcome screen.
  const { page: a, errors } = await newPc(browser, { b64: Buffer.from(gzipSync(Buffer.from('not an index'))).toString('base64'), t: 5 });
  await a.locator('#setup-open').click();
  await expect(a.locator('#setup-status')).toContainText('could not be loaded');
  await expect(a.locator('#setup')).toBeVisible();

  // A folder picker that fails for another reason than a cancel says so.
  await a.evaluate(() => { window.showDirectoryPicker = async () => { throw new DOMException('blocked', 'SecurityError'); }; });
  await a.locator('#pick').click();
  await expect(a.locator('#setup-status')).toContainText('That did not work (SecurityError)');
  // A cancelled picker stays quiet.
  await a.evaluate(() => { window.showDirectoryPicker = async () => { throw new DOMException('cancelled', 'AbortError'); }; });
  await a.locator('#pick').click();
  await expect(a.locator('#setup-status')).toContainText('SecurityError');

  // A question about saving that is still unanswered does not hold back the loaded index.
  const { page: pcA } = await newPc(browser, null);
  await pcA.locator('#pick').click();
  await expect(pcA.locator('#count')).toContainText(`${READABLE + extraDocuments} documents`, { timeout: 30000 });
  await openSettings(pcA);
  await pcA.locator('#file-save').click();
  await expect(pcA.locator('#file-state')).toContainText('Up to date');
  const saved = await pcA.evaluate(() => window.indexData);
  const { page: b, errors: errorsB } = await newPc(browser, saved);
  await b.evaluate(() => {
    const open = window.showOpenFilePicker;
    window.showOpenFilePicker = async (o) => { const [f] = await open(o); f.requestPermission = () => new Promise(() => {}); return [f]; };
  });
  await b.locator('#setup-open').click();
  await expect(b.locator('#setup-file-text')).toContainText(`Loaded ${READABLE + extraDocuments} documents`);
  await expect(b.locator('#setup-status')).toBeEmpty();
  expect([...errors, ...errorsB]).toEqual([]);
});
