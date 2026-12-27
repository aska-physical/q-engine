// Drives the real page in a headless browser: node tests/ui_smoke.mjs
//
// Needs Playwright with Chromium. Serves web/ itself, then checks the sample,
// the units switch, a multi-sheet set with a sheet sent to review, hostile
// uploads, the room table and keyboard zoom, at desktop and phone sizes.
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { readFile, writeFile, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { extname, join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

// require() rather than import: it also finds a globally installed Playwright.
let chromium;
try {
  ({ chromium } = createRequire(import.meta.url)('playwright'));
} catch {
  console.log('skipped: Playwright is not installed');
  process.exit(process.env.CI ? 1 : 0);
}

const web = join(dirname(fileURLToPath(import.meta.url)), '..', 'web');
const types = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.wasm': 'application/wasm', '.json': 'application/json',
  '.pdf': 'application/pdf', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.webmanifest': 'application/manifest+json' };
const server = createServer(async (req, res) => {
  const path = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  try {
    const body = await readFile(join(web, path.endsWith('/') ? path + 'index.html' : path));
    res.writeHead(200, { 'content-type': types[extname(path)] || (path.endsWith('/') ? 'text/html' : 'application/octet-stream') });
    res.end(body);
  } catch {
    res.writeHead(404);
    res.end();
  }
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const url = `http://127.0.0.1:${server.address().port}/`;

let failed = 0;
function check(name, ok, detail = '') {
  if (!ok) failed++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : ' ' + detail}`);
}

const browser = await chromium.launch();
const problems = [];
async function open(options) {
  const context = await browser.newContext({ serviceWorkers: 'block', ...options });
  const page = await context.newPage();
  page.on('pageerror', (e) => problems.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error') problems.push(m.text()); });
  await page.goto(url);
  await page.waitForFunction(() => document.getElementById('status').dataset.state === 'ok');
  return page;
}
const settled = (page, state) => page.waitForFunction((s) => document.getElementById('status').dataset.state === s, state);
const text = (page, id) => page.textContent('#' + id);

const page = await open({ viewport: { width: 1440, height: 900 } });
check('sample is measured on arrival', (await text(page, 'area')).startsWith('1,306.5'), await text(page, 'area'));
check('wall length', (await text(page, 'walls')) === `254'-0"`);
check('six rooms listed', (await page.locator('#rooms tbody tr').count()) === 6);
check('rooms are named from the sheet', (await page.locator('#rooms tbody tr').first().innerText()).includes('Kitchen'));
check('overall size', (await text(page, 'overall')) === `39'-0" × 33'-6"`);
await page.click('#units-metric');
check('metric area is exact', (await text(page, 'area')).startsWith('121.38'), await text(page, 'area'));
check('metric wall length', (await text(page, 'walls')) === '77.42 m');
await page.click('#units-imperial');

await page.locator('#rooms tbody tr').nth(2).click();
check('clicking a room marks its row', (await page.locator('#rooms tbody tr.on').count()) === 1);
await page.focus('#sheet');
await page.keyboard.press('+');
await page.keyboard.press('0');
check('the drawing was painted', await page.evaluate(() => {
  const c = document.getElementById('sheet'), d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
  const seen = new Set();
  for (let i = 0; i < d.length; i += 4 * 97) seen.add(d[i] << 16 | d[i + 1] << 8 | d[i + 2]);
  return seen.size > 4;
}));

await page.click('[data-sample="samples/drawing-set.pdf"]');
await page.waitForFunction(() => document.querySelectorAll('#sheets button:not([disabled])').length === 3);
check('a set lists its sheets', (await text(page, 'doc')).includes('3 sheets'));
await page.waitForFunction(() => document.getElementById('doc').textContent.includes('to trace'));
check('the set is summarised', (await text(page, 'doc')).includes('2 measured, 1 to trace'), await text(page, 'doc'));
await page.locator('#sheets button').nth(2).click();
await settled(page, 'review');
check('a wrong dimension is explained in plain words', (await text(page, 'review-what')) === 'A dimension does not match the drawing.');
check('no numbers are shown for a refused sheet', await page.locator('#accepted').isHidden());
check('the problem can be located', await page.locator('#review-find').isVisible());
await page.click('#review-find');

const dir = await mkdtemp(join(tmpdir(), 'qe-ui-'));
const cases = [
  ['garbage.pdf', Buffer.from(Array.from({ length: 4000 }, (_, i) => (i * 7919 + 13) % 256)), 'This file is not a PDF.'],
  ['empty.pdf', Buffer.alloc(0), 'This file is not a PDF.'],
  ['cut.pdf', (await readFile(join(web, 'samples/cottage.pdf'))).subarray(0, 9000), 'This PDF is damaged or incomplete.'],
];
for (const [name, bytes, want] of cases) {
  await writeFile(join(dir, name), bytes);
  await page.setInputFiles('#file', join(dir, name));
  await page.waitForFunction((n) => document.getElementById('doc').textContent.startsWith(n), name);
  await settled(page, 'review');
  check(`${name}: ${want}`, (await text(page, 'review-what')) === want, await text(page, 'review-what'));
}
check('the intro steps aside for a user file', await page.locator('#intro').isHidden());
await page.setInputFiles('#file', join(web, 'samples/cottage.pdf'));
await settled(page, 'ok');
check('a good file after a bad one is measured', (await text(page, 'area')).startsWith('1,306.5'));
await page.context().close();

const phone = await open({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
check('phone layout has no sideways scroll', await phone.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
check('phone shows the result', (await text(phone, 'area')).startsWith('1,306.5'));
await phone.context().close();

check('no script errors', problems.length === 0, problems.join(' | '));
await browser.close();
server.close();
await rm(dir, { recursive: true, force: true });
console.log(failed ? `${failed} check(s) failed` : 'all checks passed');
process.exit(failed ? 1 : 0);
