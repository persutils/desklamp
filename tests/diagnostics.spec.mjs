import { test, expect } from '@playwright/test';
import { readFileSync, readdirSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';

const SITE = join(import.meta.dirname, '..', 'dist', 'site');
const TYPES = { html: 'text/html', webmanifest: 'application/manifest+json', svg: 'image/svg+xml', png: 'image/png' };

/** @type {import('node:http').Server} */
let server;
let base = '';
test.beforeAll(async () => {
  server = createServer((req, res) => {
    const name = (req.url ?? '/').split('?')[0].replace(/^\/$/, '/index.html').slice(1);
    if (!readdirSync(SITE).includes(name)) { res.writeHead(404).end(); return; } // only files directly in the site folder
    res.writeHead(200, { 'content-type': TYPES[name.split('.').pop() ?? ''] ?? 'text/plain' }).end(readFileSync(join(SITE, name)));
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', () => r(0)));
  base = `http://localhost:${/** @type {any} */ (server.address()).port}`;
});
test.afterAll(() => server.close());

test('feature check page runs, reports every row and copies text without names', async ({ page, context }) => {
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: base });
    await page.goto(`${base}/diagnostics.html`);
  await expect(page.locator('#live')).toHaveText('Automatic checks finished.', { timeout: 30000 });
  const rows = await page.locator('tbody tr').count();
  expect(rows).toBeGreaterThan(30);
  // Every automatic row got a result; only rows that need a click or a later visit may stay "not tested yet".
  const pending = await page.locator('tbody tr', { hasText: 'Not tested yet' }).locator('th').allTextContents();
  const needsClick = /^(File System Access|Folder access remembered|FileSystemObserver: sees changes made by (this page|other apps)|Idle Detection|Async Clipboard)/;
  expect(pending.filter((n) => !needsClick.test(n))).toEqual([]);
  expect(await page.locator('tbody tr', { hasText: 'Needs manifest' }).count()).toBe(0); // every manifest feature is declared
  await expect(page.locator('tbody tr', { hasText: 'the manifest declares' })).not.toHaveCount(0);
  await page.getByRole('button', { name: 'Copy results' }).click();
  await expect(page.locator('#live')).toHaveText('Results copied.');
  const text = await page.locator('#out').inputValue();
  expect(text).toMatch(/^DeskLamp feature check/);
  expect(text).toContain('[Files and folders]');
  expect(text).not.toMatch(/[A-Za-z]:\\|\/Users\/|\/home\//);
  expect(errors).toEqual([]);
});

test('feature check page has no accessibility violations', async ({ page }) => {
    await page.goto(`${base}/diagnostics.html`);
  await expect(page.locator('#live')).toHaveText('Automatic checks finished.', { timeout: 30000 });
  await page.addScriptTag({ path: join(import.meta.dirname, '..', 'node_modules', 'axe-core', 'axe.min.js') });
  const found = await page.evaluate(() => window.axe.run(document, { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] }).then((r) => r.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target).join(' | ')}`)));
  expect(found).toEqual([]);
});
