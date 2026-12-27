// What the quote checks share: a small server, sheets drawn here, and the clicks.
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { readFile, writeFile, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { extname, join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

let chromium;
try {
  ({ chromium } = createRequire(import.meta.url)('playwright'));
} catch {
  console.log('skipped: Playwright is not installed');
  process.exit(process.env.CI ? 1 : 0);
}

export const root = join(dirname(fileURLToPath(import.meta.url)), '..'), web = join(root, 'web');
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
export const url = `http://127.0.0.1:${server.address().port}/`;

let failed = 0;
export function check(name, ok, detail = '') {
  if (!ok) failed++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : ' (' + detail + ')'}`);
}
export function same(name, got, want) { check(name, got === want, `got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`); }

/* ---- Things to open ------------------------------------------------------- */

// 18 points to the foot. The outline runs 100..820 by 200..560.
export function sheet(note, pages = 1) {
  const ops = `1.2 w 100 200 720 360 re S 0.4 w 100 170 m 820 170 l S 70 200 m 70 560 l S
BT /F 12 Tf 430 176 Td (40'-0") Tj ET BT /F 12 Tf 30 380 Td (20'-0") Tj ET BT /F 14 Tf 900 100 Td (SCALE: 1/4" = 1'-0") Tj ET BT /F 14 Tf 1120 60 Td (${note}) Tj ET`;
  const objects = ['<< /Type /Catalog /Pages 2 0 R >>',
    `<< /Type /Pages /Count ${pages} /Kids [${Array.from({ length: pages }, (_, i) => `${5 + i} 0 R`).join(' ')}] >>`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>', `<< /Length ${ops.length} >>\nstream\n${ops}\nendstream`,
    ...Array.from({ length: pages }, () => '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 1224 792] /Contents 4 0 R /Resources << /Font << /F 3 0 R >> >> >>')];
  let out = '%PDF-1.4\n';
  const at = objects.map((body, i) => { const here = out.length; out += `${i + 1} 0 obj\n${body}\nendobj\n`; return here; });
  const xref = out.length;
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${at.map((n) => String(n).padStart(10, '0') + ' 00000 n \n').join('')}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}
export const dir = await mkdtemp(join(tmpdir(), 'qe-quote-'));
export const put = async (name, body) => { await writeFile(join(dir, name), body); return join(dir, name); };
export const typed = await put('typed.pdf', sheet('A-100')), next = await put('next job.pdf', sheet('A-200'));
export const cottage = await put('cottage copy.pdf', await readFile(join(web, 'samples/cottage.pdf')));
export const COLUMNS = 'code,description,unit,material_dollars,labour_dollars,equipment_dollars,waste_factor,min_billable_qty,order_multiple';
// 800 sq ft + 10% = 880, sold in boxes of 50, so 900 at $2.00 is $1,800.00.
export const prices = await put('my prices.csv', `${COLUMNS}\r\nTILE,"=HYPERLINK(""http://x"",""tile"")",sqft,2.00,1.00,0,0.10,0,50\r\nEDGE,"Edge strip, 10 ft",ea,"$1,200.50",0,0,0,0,1\r\n`);

/* ---- Helpers ---------------------------------------------------------------- */

export const browser = await chromium.launch();
export const problems = [], away = [];
export const said = [], answers = [];   // what the app asked, and what to answer (yes, unless told otherwise)
export async function open(options = {}, where = url) {
  const context = await browser.newContext({ serviceWorkers: 'block', viewport: { width: 1440, height: 900 }, acceptDownloads: true, ...options });
  const page = await context.newPage();
  page.on('pageerror', (e) => problems.push(e.stack));
  page.on('console', (m) => { if (m.type() === 'error') problems.push(m.text()); });
  page.on('request', (r) => { if (!/^(data|blob|file):/.test(r.url()) && !r.url().startsWith(url)) away.push(r.url()); });
  page.on('dialog', (d) => { said.push(d.message()); if (answers.length ? answers.shift() : true) d.accept(); else d.dismiss(); });
  await page.goto(where);
  await settled(page, 'ok');
  return page;
}
export const settled = (page, state) => page.waitForFunction((s) => document.getElementById('status').dataset.state === s, state);
export const text = (page, id) => page.locator('#' + id).innerText();
export const raw = (page, id) => page.textContent('#' + id);
export async function load(page, file, state, input = '#file') {
  await page.setInputFiles(input, file);
  if (!state) return;
  await page.waitForFunction((n) => document.getElementById('doc').textContent.startsWith(n), file.split('/').pop());
  await settled(page, state);
  await page.waitForFunction(() => { const s = QApp.sheet(); return QApp.state.done && s && s.info && QPage.status(QApp.state.current).state === 'ready'; });
}
export async function click(page, x, y) {
  const at = await page.evaluate(([px, py]) => {
    const p = QApp.toScreen(QApp.matrix(QApp.sheet()), px, py), box = document.getElementById('sheet').getBoundingClientRect();
    return [p[0] + box.left, p[1] + box.top];
  }, [x, y]);
  await page.mouse.move(...at);
  await page.mouse.click(...at);
}
// Lists redraw a moment after the press that changed them.
export const calm = (page) => page.evaluate(() => new Promise((done) => setTimeout(done, 40)));
export const tool = (page, name) => page.click(`[data-tool="${name}"]`);
export async function dimension(page, button, a, b, words) {
  if (button === '#scale-measure' && await page.locator(button).isHidden()) await page.click('#scale-change');
  await page.click(button);
  await click(page, ...a);
  await click(page, ...b);
  await page.keyboard.type(words);
  await page.keyboard.press('Enter');
}
export async function set(page, field, value) {
  const box = page.locator(`[data-line] [data-f="${field}"]`);
  if (await box.evaluate((e) => e.tagName) === 'SELECT') await box.selectOption(value);
  else { await box.fill(value); await box.press('Tab'); }
  await calm(page);
}
export async function download(page, button) {
  const [got] = await Promise.all([page.waitForEvent('download'), page.click(button)]);
  const path = join(dir, 'got-' + got.suggestedFilename());
  await got.saveAs(path);
  return path;
}
export const paper = (page) => page.evaluate(() => {
  window.dispatchEvent(new Event('beforeprint'));
  const out = { kind: document.body.dataset.print, words: document.getElementById('paper').textContent };
  window.dispatchEvent(new Event('afterprint'));
  return out;
});

export async function finish() {
  same('nothing was asked of any other server', away.join(' '), '');
  same('no script errors', problems.join(' | '), '');
  await browser.close();
  server.close();
  await rm(dir, { recursive: true, force: true });
  console.log(failed ? `${failed} check(s) failed` : 'all checks passed');
  process.exit(failed ? 1 : 0);
}
