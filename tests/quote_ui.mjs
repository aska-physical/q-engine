// From a drawing to a printed quote, by the clicks a tester makes:
// node tests/quote_ui.mjs
//
// Needs Playwright with Chromium. The sheet it traces is written here, with
// typed text the engine refuses and a 40 x 20 ft outline at 1/4" = 1'-0", so
// every amount and price below can be worked out on paper.
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import { readFile, writeFile, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { extname, join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

let chromium;
try {
  ({ chromium } = createRequire(import.meta.url)('playwright'));
} catch {
  console.log('skipped: Playwright is not installed');
  process.exit(0);
}

const root = join(dirname(fileURLToPath(import.meta.url)), '..'), web = join(root, 'web');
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
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : ' (' + detail + ')'}`);
}
function same(name, got, want) { check(name, got === want, `got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`); }

/* ---- Things to open ------------------------------------------------------- */

// 18 points to the foot. The outline runs 100..820 by 200..560.
function sheet(note, pages = 1) {
  const ops = `1.2 w 100 200 720 360 re S 0.4 w 100 170 m 820 170 l S 70 200 m 70 560 l S
BT /F 12 Tf 430 176 Td (40'-0") Tj ET BT /F 12 Tf 30 380 Td (20'-0") Tj ET BT /F 14 Tf 900 100 Td (SCALE: 1/4" = 1'-0") Tj ET BT /F 14 Tf 900 80 Td (${note}) Tj ET`;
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
const dir = await mkdtemp(join(tmpdir(), 'qe-quote-'));
const put = async (name, body) => { await writeFile(join(dir, name), body); return join(dir, name); };
const typed = await put('typed.pdf', sheet('A-100')), next = await put('next job.pdf', sheet('A-200'));
const cottage = await put('cottage copy.pdf', await readFile(join(web, 'samples/cottage.pdf')));
const COLUMNS = 'code,description,unit,material_dollars,labour_dollars,equipment_dollars,waste_factor,min_billable_qty,order_multiple';
// 800 sq ft + 10% = 880, sold in boxes of 50, so 900 at $2.00 is $1,800.00.
const prices = await put('my prices.csv', `${COLUMNS}\r\nTILE,"=HYPERLINK(""http://x"",""tile"")",sqft,2.00,1.00,0,0.10,0,50\r\nEDGE,"Edge strip, 10 ft",ea,"$1,200.50",0,0,0,0,1\r\n`);

/* ---- Helpers ---------------------------------------------------------------- */

const browser = await chromium.launch();
const problems = [], away = [];
async function open(options = {}, where = url) {
  const context = await browser.newContext({ serviceWorkers: 'block', viewport: { width: 1440, height: 900 }, acceptDownloads: true, ...options });
  const page = await context.newPage();
  page.on('pageerror', (e) => problems.push(e.stack));
  page.on('console', (m) => { if (m.type() === 'error') problems.push(m.text()); });
  page.on('request', (r) => { if (!/^(data|blob|file):/.test(r.url()) && !r.url().startsWith(url)) away.push(r.url()); });
  page.on('dialog', (d) => d.accept());
  await page.goto(where);
  await settled(page, 'ok');
  return page;
}
const settled = (page, state) => page.waitForFunction((s) => document.getElementById('status').dataset.state === s, state);
const text = (page, id) => page.locator('#' + id).innerText();
const raw = (page, id) => page.textContent('#' + id);
async function load(page, file, state, input = '#file') {
  await page.setInputFiles(input, file);
  if (!state) return;
  await page.waitForFunction((n) => document.getElementById('doc').textContent.startsWith(n), file.split('/').pop());
  await settled(page, state);
  await page.waitForFunction(() => { const s = QApp.sheet(); return QApp.state.done && s && s.info && QPage.status(QApp.state.current).state === 'ready'; });
}
async function click(page, x, y) {
  const at = await page.evaluate(([px, py]) => {
    const p = QApp.toScreen(QApp.matrix(QApp.sheet()), px, py), box = document.getElementById('sheet').getBoundingClientRect();
    return [p[0] + box.left, p[1] + box.top];
  }, [x, y]);
  await page.mouse.move(...at);
  await page.mouse.click(...at);
}
const tool = (page, name) => page.click(`[data-tool="${name}"]`);
async function dimension(page, button, a, b, words) {
  await page.click(button);
  await click(page, ...a);
  await click(page, ...b);
  await page.keyboard.type(words);
  await page.keyboard.press('Enter');
}
async function set(page, field, value) {
  const box = page.locator(`[data-line] [data-f="${field}"]`);
  if (await box.evaluate((e) => e.tagName) === 'SELECT') await box.selectOption(value);
  else { await box.fill(value); await box.press('Tab'); }
}
async function download(page, button) {
  const [got] = await Promise.all([page.waitForEvent('download'), page.click(button)]);
  const path = join(dir, 'got-' + got.suggestedFilename());
  await got.saveAs(path);
  return path;
}
const paper = (page) => page.evaluate(() => {
  window.dispatchEvent(new Event('beforeprint'));
  const out = { kind: document.body.dataset.print, words: document.getElementById('paper').textContent };
  window.dispatchEvent(new Event('afterprint'));
  return out;
});

/* ---- The sample ----------------------------------------------------------------- */

const page = await open();
await page.click('#tab-quote');
same('the sample arrives priced', await text(page, 'quote-total'), 'CAD $22,586.28');
same('and says its prices are not real', (await raw(page, 'quote-stamp')).toLowerCase(), 'sample');
await page.click('#basis-installed');
same('supply and install', await text(page, 'quote-total'), 'CAD $41,391.15');
await page.click('#basis-material');
let sheetOfPaper = await paper(page);
check('the paper quote carries the sample warning', sheetOfPaper.kind === 'quote' && sheetOfPaper.words.includes('Not a real quote'));
check('the paper quote keeps markup private', !/overhead|profit|waste/i.test(sheetOfPaper.words), sheetOfPaper.words);

/* ---- A sheet the engine refuses, traced by hand ------------------------------------ */

await page.click('#tab-measure');
await load(page, typed, 'hand');
check('a readable sheet goes straight to the tools', await page.evaluate(() => {
  return document.getElementById('hand').compareDocumentPosition(document.getElementById('review')) & Node.DOCUMENT_POSITION_FOLLOWING;
}));
await tool(page, 'area');
check('no measuring without a scale', await page.locator('#toolbar').isHidden() && await page.locator('#scale-form').isVisible());
check('the scale written on the sheet is offered', (await page.locator('#scale-pick optgroup').first().innerText()).includes(`1/4" = 1'-0"`));
await dimension(page, '#scale-measure', [100, 170], [820, 170], "40'");
check('an unchecked scale says so', (await text(page, 'scale-note')).startsWith('Not checked'), await text(page, 'scale-note'));
await tool(page, 'area');
for (const corner of [[100, 200], [820, 200], [820, 560], [100, 560]]) await click(page, ...corner);
await page.keyboard.press('Enter');
await page.keyboard.type('Slab');
await page.keyboard.press('Enter');
same('the name typed after tracing is kept', await page.locator('#groups input').first().inputValue(), 'Slab');
same('40 x 20 ft is 800 sq ft', await page.locator('#groups b').first().innerText(), '800.0 sq ft');
await tool(page, 'count');
for (const spot of [[300, 300], [400, 300], [500, 300]]) await click(page, ...spot);
await click(page, 600, 300);
await page.click('#tool-undo');
await page.click('#tool-done');
same('counting, with one taken back', await page.locator('#groups b').nth(1).innerText(), '3');

/* ---- Someone's own prices ------------------------------------------------------------- */

await load(page, prices, '', '#card-file');
await page.waitForFunction(() => document.getElementById('card-name').textContent === 'Your prices');
check('a price list without tax asks for it', (await text(page, 'quote-todo')).includes('Type the tax rate'), await text(page, 'quote-todo'));
await page.click('#line-add');
await set(page, 'code', 'TILE');
await set(page, 'source', { label: 'Slab: 800.0 sq ft, by hand' });
same('still no total without tax', await text(page, 'quote-total'), 'No total yet');
await page.fill('#card-tax', '5');
await page.press('#card-tax', 'Tab');
same('$1,800.00 and 5% tax', await text(page, 'quote-total'), 'CAD $1,890.00');
check('the working is shown', (await page.locator('.steps').innerText()).includes('Order 900 sq ft'), await page.locator('.steps').innerText());
check('the unchecked scale is a condition of the quote', (await text(page, 'sums-note')).includes('was not checked'), await text(page, 'sums-note'));
await page.fill('#card-overhead', '10');
await page.press('#card-overhead', 'Tab');
await page.fill('#card-profit', '10');
await page.press('#card-profit', 'Tab');
// 1800 + 180 = 1980, + 198 = 2178, + 5% = 2286.90
same('overhead, then profit on top, then tax', await text(page, 'quote-total'), 'CAD $2,286.90');

await page.click('#tab-measure');
await dimension(page, '#scale-check', [70, 200], [70, 560], "25'");
await page.click('#tab-quote');
same('two dimensions that disagree stop the quote', await text(page, 'quote-total'), 'No total yet');
await page.click('#tab-measure');
await dimension(page, '#scale-check', [70, 200], [70, 560], "20'");
await page.click('#tab-quote');
same('two that agree bring it back', await text(page, 'quote-total'), 'CAD $2,286.90');
check('and the condition is gone', !(await text(page, 'sums-note')).includes('was not checked'));

await page.locator('#details-box summary').click();
await page.fill('[data-detail="customer"]', '<img src=x onerror=alert(1)>');
await page.press('[data-detail="customer"]', 'Tab');
sheetOfPaper = await paper(page);
check('the paper quote', /2,286\.90/.test(sheetOfPaper.words) && !/sample/i.test(sheetOfPaper.words) && !/overhead|profit/i.test(sheetOfPaper.words), sheetOfPaper.words);
check('what a person types is only ever words', sheetOfPaper.words.includes('<img src=x') && await page.locator('#paper img').count() === 0);
const order = await readFile(await download(page, '#quote-csv'), 'utf8');
check('the order list has the costs', /TILE,.*,800,10,900,sq ft,2\.00,1800\.00/.test(order), order);
check('nothing in it can run as a formula', !/(^|,)"?=/m.test(order), order);

/* ---- Coming back to it ------------------------------------------------------------------ */

await page.click('#recipe-save');
await page.waitForFunction(() => Object.keys(localStorage).some((k) => /^qe-work-/.test(k)));
await page.waitForTimeout(600);
const saved = await download(page, '#project-save');
await page.reload();
await settled(page, 'ok');
await load(page, typed, 'hand');
same('the same drawing brings the work back', await page.locator('#tab-total').textContent(), '$2,286.90');
await load(page, next, 'hand');
await page.click('#tab-quote');
same('another drawing starts empty', await page.locator('[data-line]').count(), 0);
await page.click('#recipe-apply');
check('a recipe asks for what it cannot find', (await text(page, 'quote-todo')).includes('Slab'), await text(page, 'quote-todo'));
await page.click('#clear-all');
await page.reload();
await settled(page, 'ok');
await page.click('#tab-quote');
same('clear everything means everything', await text(page, 'card-name'), 'Sample prices');
await load(page, saved, '', '#project-file');
await page.waitForFunction(() => !document.getElementById('waiting').hidden);
check('a project asks for its drawing', (await text(page, 'waiting-what')).includes('typed.pdf'));
await load(page, next, 'hand');
check('and not just any drawing', await page.locator('#waiting').isVisible());
await load(page, typed, 'hand');
await page.click('#tab-quote');
same('a project carries prices and all', await text(page, 'quote-total'), 'CAD $2,286.90');
same('borrowed prices are labelled', await text(page, 'card-name'), 'Prices from the project file');
const bad = JSON.parse(await readFile(saved, 'utf8'));
bad.lines[0].id = '__proto__';
await load(page, await put('bad.qproject.json', JSON.stringify(bad)), '', '#project-file');
await page.waitForFunction(() => document.getElementById('toast').textContent.includes('not opened'));
same('a damaged project changes nothing', await text(page, 'quote-total'), 'CAD $2,286.90');
await load(page, await put('bad.csv', 'code,description\nA,B\n'), '', '#card-file');
await page.waitForFunction(() => document.getElementById('toast').textContent.includes('not loaded'));
same('nor does a damaged price list', await text(page, 'quote-total'), 'CAD $2,286.90');
await page.context().close();

/* ---- A sheet the engine reads, from a person ------------------------------------------------ */

const own = await open();
await load(own, cottage, 'ok');
await own.click('#tab-quote');
await own.click('#recipe-apply');
same('no total until someone has looked at the walls', await text(own, 'quote-total'), 'No total yet');
await own.locator('#quote-todo button').first().click();
await own.click('#walls-no');
same('a missed wall takes the verified stamp away', (await raw(own, 'stamp-word')).toLowerCase(), 'review');
await own.click('#tab-quote');
same('and keeps the numbers out of the quote', await text(own, 'quote-total'), 'No total yet');
await own.click('#tab-measure');
await own.click('#walls-yes');
await own.click('#tab-quote');
same('every wall confirmed', await text(own, 'quote-total'), 'CAD $22,586.28');
await own.context().close();

/* ---- Phone ------------------------------------------------------------------------------------- */

const phone = await open({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
await phone.tap('#tab-quote');
await phone.locator('.line-head').first().tap();
check('the quote fits a phone', await phone.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
await phone.context().close();

/* ---- One file, opened from a folder ---------------------------------------------------------------- */

const one = join(dir, 'q-engine alpha.html');
execFileSync(process.execPath, [join(root, 'tools/bundle.mjs'), one]);
const alone = await open({}, pathToFileURL(one).href);
await alone.click('#tab-quote');
same('one file: the sample is priced', await text(alone, 'quote-total'), 'CAD $22,586.28');
await alone.click('#tab-measure');
await load(alone, typed, 'hand');
await alone.click('#scale-change');
await dimension(alone, '#scale-measure', [100, 170], [820, 170], "40'");
await tool(alone, 'length');
await click(alone, 100, 200);
await click(alone, 820, 200);
await alone.keyboard.press('Enter');
same('one file: a length is traced', await alone.locator('#groups b').first().innerText(), `40'-0"`);
await alone.context().close();

same('nothing was asked of any other server', away.join(' '), '');
same('no script errors', problems.join(' | '), '');
await browser.close();
server.close();
await rm(dir, { recursive: true, force: true });
console.log(failed ? `${failed} check(s) failed` : 'all checks passed');
process.exit(failed ? 1 : 0);
