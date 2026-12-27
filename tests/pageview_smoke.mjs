// Draws awkward PDFs through web/pageview.js in a headless browser and measures
// where known marks land: node tests/pageview_smoke.mjs
//
// Needs Playwright with Chromium, and python3 to write the drawings
// (tools/realsheet.py). Set PAGEVIEW_SHOTS=folder to keep pictures of the views.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { extname, join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

let chromium;
try {
  ({ chromium } = createRequire(import.meta.url)('playwright'));
} catch {
  console.log('skipped: Playwright is not installed');
  process.exit(process.env.CI ? 1 : 0);
}

const root = join(dirname(fileURLToPath(import.meta.url)), '..'), web = join(root, 'web');
const shots = process.env.PAGEVIEW_SHOTS || '';
if (shots) mkdirSync(shots, { recursive: true });
const dir = mkdtempSync(join(tmpdir(), 'qe-page-'));
execFileSync(process.env.PYTHON || 'python3', ['-B', join(root, 'tools/realsheet.py'), dir]);
const index = JSON.parse(readFileSync(join(dir, 'index.json'), 'utf8'));

let failed = 0;
function check(name, ok, detail = '') {
  if (!ok) failed++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail === '' ? '' : ' (' + detail + ')'}`);
}

/* ---- The vendored files are the ones the README names --------------------- */

const vendor = join(web, 'vendor/pdfjs');
const vendored = readdirSync(vendor, { recursive: true, withFileTypes: true }).filter((e) => e.isFile())
  .map((e) => join(e.parentPath, e.name).slice(vendor.length + 1)).filter((p) => p !== 'README.md').sort();
const sums = Array.from(readFileSync(join(vendor, 'README.md'), 'utf8').matchAll(/^([0-9a-f]{64}) {2}(\S+)$/gm));
check('vendored files match their recorded sums', sums.length === vendored.length && sums.every(([, sum, path]) =>
  vendored.includes(path) && createHash('sha256').update(readFileSync(join(vendor, path))).digest('hex') === sum), vendored.length + ' files');

/* ---- What runs in the page -------------------------------------------------- */

const HELPERS = `
  // Every canvas made on this page, whoever makes it.
  var biggest = 0;
  ['width', 'height'].forEach(function (side) {
    var own = Object.getOwnPropertyDescriptor(HTMLCanvasElement.prototype, side);
    Object.defineProperty(HTMLCanvasElement.prototype, side, { configurable: true, get: own.get,
      set: function (v) { own.set.call(this, v); biggest = Math.max(biggest, this.width * this.height); } });
  });

  // The app's own matrix(), from app.js.
  var ROT = { 0: [1, 0, 0, -1, 0, 1], 90: [0, 1, 1, 0, 0, 0], 180: [-1, 0, 0, 1, 1, 0], 270: [0, -1, -1, 0, 1, 1] };
  function matrix(box, rot, v) {
    var m = ROT[rot], bw = box[2] - box[0], bh = box[3] - box[1], k = v.k;
    var e0 = m[4] * (rot === 180 ? bw : bh), f0 = m[5] * (rot === 270 ? bw : bh);
    return [k * m[0], k * m[1], k * m[2], k * m[3],
      k * (e0 - m[0] * box[0] - m[2] * box[1]) + v.tx, k * (f0 - m[1] * box[0] - m[3] * box[1]) + v.ty];
  }
  function at(m, x, y) { return [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]]; }
  function fit(s, W, H) {
    var bw = s.box[2] - s.box[0], bh = s.box[3] - s.box[1];
    if (s.rotate % 180) { var t = bw; bw = bh; bh = t; }
    var k = Math.min((W - 40) / bw, (H - 40) / bh);
    return { k: k, tx: (W - bw * k) / 2, ty: (H - bh * k) / 2 };
  }
  // The view, zoomed so that page point p sits mid-canvas.
  function zoom(s, W, H, times, p) {
    var k = fit(s, W, H).k * times, q = at(matrix(s.box, s.rotate, { k: k, tx: 0, ty: 0 }), p[0], p[1]);
    return { k: k, tx: W / 2 - q[0] + 0.37, ty: H / 2 - q[1] + 0.21 };
  }

  var canvas = document.createElement('canvas'), ctx, now = null, waiting = [];
  document.body.appendChild(canvas);
  function look(s, page, v, W, H, dpr) {
    canvas.width = Math.round(W * dpr); canvas.height = Math.round(H * dpr);
    canvas.style.width = W + 'px'; canvas.style.height = H + 'px';
    ctx = canvas.getContext('2d', { willReadFrequently: true });
    now = { page: page, m: matrix(s.box, s.rotate, v), W: W, H: H, dpr: dpr };
    return repaint();
  }
  function repaint() {
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    var painted = QPage.draw(ctx, now.page, now.m, now.W, now.H, now.dpr);
    waiting = waiting.filter(function (w) { return !w(painted); });
    return painted;
  }
  QPage.onupdate = function () { if (now) repaint(); };
  function until(test) {
    return new Promise(function (resolve, reject) {
      var timer = setTimeout(function () { reject(new Error('timed out: ' + JSON.stringify([QPage.status(now.page), QPage.held()]))); }, 40000);
      waiting.push(function (painted) { if (!test(painted)) return false; clearTimeout(timer); resolve(); return true; });
      repaint();
    });
  }
  function sharp() { return until(function () { return QPage.status(now.page).crisp; }); }
  function rough() { return until(function (painted) { return painted; }); }

  // How far, in CSS pixels, the dark middle of each stroke lies from where the
  // matrix says it should be. Strokes are level or plumb page lines.
  function offsets(strokes) {
    var W = canvas.width, H = canvas.height, d = ctx.getImageData(0, 0, W, H).data, out = [];
    var dpr = now.dpr, k = Math.max(Math.abs(now.m[0]), Math.abs(now.m[1])) * dpr;
    strokes.forEach(function (s) {
      var a = at(now.m, s[0], s[1]), b = at(now.m, s[2], s[3]), len = Math.hypot(s[2] - s[0], s[3] - s[1]);
      var level = Math.abs(a[1] - b[1]) < 1e-3, reach = Math.min(Math.max(3, len * 0.22 * k), 200);
      [0.18, 0.3, 0.7, 0.82].forEach(function (f) {
        var x = (a[0] + (b[0] - a[0]) * f) * dpr, y = (a[1] + (b[1] - a[1]) * f) * dpr;
        var along = Math.floor(level ? x : y), true_ = level ? y : x, sum = 0, mass = 0;
        var from = Math.floor(true_ - reach), to = Math.ceil(true_ + reach);
        if (along < 0 || along >= (level ? W : H) || from < 0 || to >= (level ? H : W)) return;
        for (var i = from; i <= to; i++) {
          var p = 4 * (level ? i * W + along : along * W + i), dark = 255 - d[p + 1];
          sum += dark * (i + 0.5); mass += dark;
        }
        out.push(mass > 20 ? Math.abs(sum / mass - true_) / dpr : 99);
        window.faint = Math.min(window.faint || 999, mass);
      });
    });
    return out;
  }
  function inked() {
    var d = ctx.getImageData(0, 0, canvas.width, canvas.height).data, n = 0;
    for (var i = 0; i < d.length; i += 4) if (d[i + 1] < 128) n++;
    return n;
  }
`;

/* ---- Two ways to serve it ------------------------------------------------------ */

const types = { '.html': 'text/html', '.js': 'text/javascript', '.wasm': 'application/wasm', '.pdf': 'application/pdf' };
const PAGE = `<!DOCTYPE html><meta charset="utf-8"><body style="margin:0"><script src="engine.js"></script><script src="pageview.js"></script><script>${HELPERS}</script>`;
const asked = [];
const server = createServer((req, res) => {
  const path = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  asked.push(path);
  try {
    const body = path === '/test.html' ? PAGE : readFileSync(path.startsWith('/pdf/') ? join(dir, path.slice(5)) : join(web, path));
    res.writeHead(200, { 'content-type': types[extname(path)] || 'application/octet-stream' });
    res.end(body);
  } catch {
    res.writeHead(404);
    res.end();
  }
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const origin = `http://127.0.0.1:${server.address().port}`;

const browser = await chromium.launch();
const problems = [], outside = [];
async function visit(url, before) {
  const context = await browser.newContext({ viewport: { width: 1200, height: 800 }, serviceWorkers: 'block' });
  const page = await context.newPage();
  page.on('pageerror', (e) => problems.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error') problems.push(m.text()); });
  page.on('dialog', (d) => { problems.push('dialog: ' + d.message()); d.dismiss(); });
  page.on('request', (r) => { if (!r.url().startsWith(origin) && !/^(blob|data):/.test(r.url()) && r.url() !== url) outside.push(r.url()); });
  if (before) await page.addInitScript(before);
  await page.goto(url);
  return page;
}
const load = (page, name) => page.evaluate(async (n) => {
  const bytes = await (await fetch('/pdf/' + n)).arrayBuffer();
  const pending = QPage.open(bytes);
  // The app hands the same buffer to the engine's worker without waiting.
  await QEngine.load('qe.wasm');
  window.enginePages = QEngine.open(new Uint8Array(bytes));
  return (await pending).pages;
}, name);
const shot = async (page, name) => { if (shots) await page.locator('canvas').screenshot({ path: join(shots, name + '.png') }); };
const worst = (list) => list.reduce((a, b) => Math.max(a, b), 0);

const page = await visit(origin + '/test.html');

/* ---- Alignment with the engine's strokes ------------------------------------------- */

for (const name of ['e-size.pdf', 'turned.pdf', 'cropped.pdf', 'moved.pdf', 'unit.pdf', 'scan-ccitt.pdf', 'scan-gray.pdf', 'scan-e-size.pdf', 'marked-up.pdf']) {
  const truth = index[name], count = await load(page, name);
  check(`${name}: page count`, count === truth.length);
  for (let i = 0; i < truth.length; i++) {
    const t = truth[i], label = `${name} sheet ${i + 1}, turned ${t.rotate}`;
    const info = await page.evaluate((n) => QPage.info(n), i);
    check(`${label}: box, rotation and unit`, info.rotate === t.rotate && info.userUnit === t.userUnit &&
      info.box.every((v, j) => Math.abs(v - t.box[j]) < 1e-3), JSON.stringify(info.box));
    check(`${label}: typed text is found where it was put`, info.hasText === (t.words.length > 0) && info.text.length === t.words.length &&
      t.words.every(([str, x, y]) => info.text.some((w) => w.str === str && Math.hypot(w.x - x, w.y - y) < 0.01)), info.text.length + ' words');

    // The marks as the engine reads them; a scan has no strokes, so the generator's record stands in.
    const marks = await page.evaluate(([n, known, scan]) => {
      if (scan) return known;
      const { report, strokes } = QEngine.takeoff(n, 0.62), found = [];
      window.engineBox = report.page_bbox;
      for (const k of known) for (let j = 0; j < strokes.length; j += 5) {
        const s = Array.from(strokes.subarray(j, j + 4));
        const same = (a) => a.every((v, q) => Math.abs(v - k[q]) < 0.01);
        if (same(s) || same([s[2], s[3], s[0], s[1]])) { found.push(s); break; }
      }
      return found;
    }, [i, t.marks, !!t.scan]);
    check(`${label}: the engine sees every mark`, marks.length === t.marks.length, `${marks.length} of ${t.marks.length}`);
    if (!t.scan) check(`${label}: the engine agrees on the box`, await page.evaluate((b) => engineBox.every((v, j) => Math.abs(v - b[j]) < 1e-3), info.box));

    for (const [times, dpr] of [[1, 1], [7.3, 1.5], [40, 2]]) {
      const got = await page.evaluate(async ([s, n, z, ratio, list]) => {
        const mark = list[2], mid = [(list[2][0] + list[2][2]) / 2, (list[3][1] + list[3][3]) / 2];
        const v = z === 1 ? fit(s, 1100, 760) : zoom(s, 1100, 760, z, mid);
        look(s, n, v, 1100, 760, ratio);
        await rough();
        const first = z === 1 ? offsets(list) : [];
        await sharp();
        return { first, last: offsets(list), held: QPage.held() };
      }, [t, i, times, dpr, marks]);
      if (times === 1) check(`${label}: first picture lines up`, got.first.length >= 32 && worst(got.first) < 0.5, 'worst ' + worst(got.first).toFixed(3) + ' px');
      check(`${label}: ${times}x at ${dpr} dpr lines up`, got.last.length >= 8 && worst(got.last) < 0.5,
        `worst ${worst(got.last).toFixed(3)} px over ${got.last.length}, crisp ${got.held.crisp.w} x ${got.held.crisp.h}`);
      check(`${label}: ${times}x canvases stay small`, got.held.whole.every((w) => w.w * w.h <= 4.01e6) &&
        got.held.crisp.w <= 1100 * dpr + 1 && got.held.crisp.h <= 760 * dpr + 1);
      if (i === 0 || times === 1) await shot(page, `${name.replace('.pdf', '')}-${i + 1}-${times}x`);
    }
  }
}

/* ---- Deep zoom on a large sheet ------------------------------------------------------- */

await load(page, 'e-size.pdf');
const deep = await page.evaluate(async (s) => {
  biggest = 0;
  const word = s.words.find((w) => w[0] === 'KITCHEN');
  look(s, 0, zoom(s, 1100, 760, 40, [word[1] + 60, word[2] + 15]), 1100, 760, 2);
  await rough();
  const blurred = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
  await sharp();
  const d = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
  // An edge is crisp when it goes from black to white within two pixels.
  const soft = (p) => { let n = 0, m = 0; for (let i = 1; i < p.length; i += 4) { if (p[i] < 250) m++; if (p[i] > 5 && p[i] < 250) n++; } return n / m; };
  const mine = d.slice();
  // The same region straight from pdf.js with nothing skipped.
  const lib = await import('/vendor/pdfjs/pdf.min.js');
  lib.GlobalWorkerOptions.workerSrc = '/vendor/pdfjs/pdf.worker.min.js';
  const doc = await lib.getDocument({ url: '/pdf/e-size.pdf', standardFontDataUrl: '/vendor/pdfjs/standard_fonts/', useSystemFonts: false, disableWorkerRendering: true }).promise;
  const p = await doc.getPage(1), k = now.m[0] * 2, c = document.createElement('canvas');
  c.width = canvas.width; c.height = canvas.height;
  const view = p.getViewport({ scale: k }), corner = at(now.m, s.box[0], s.box[3]);
  await p.render({ canvas: c, viewport: view, transform: [1, 0, 0, 1, corner[0] * 2, corner[1] * 2] }).promise;
  const ref = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
  let differ = 0;
  for (let i = 0; i < ref.length; i++) if (Math.abs(ref[i] - mine[i]) > 8) differ++;
  await doc.loadingTask.destroy();
  return { soft: soft(d), blurred: soft(blurred), differ, biggest, page: Math.round((s.box[2] - s.box[0]) * k) };
}, index['e-size.pdf'][0]);
check('40x on an E-size sheet: edges are sharp', deep.soft < 0.05 && deep.blurred > 0.2, `${(100 * deep.soft).toFixed(1)}% soft pixels, ${(100 * deep.blurred).toFixed(1)}% before`);
check('40x on an E-size sheet: same pixels as an unabridged drawing', deep.differ === 0, deep.differ + ' differ');
check('40x on an E-size sheet: no canvas above 4 megapixels', deep.biggest <= 4.01e6,
  `largest ${(deep.biggest / 1e6).toFixed(2)} MP; the page itself would be ${deep.page} px wide`);
await shot(page, 'deep-zoom');

/* ---- Moving, switching and memory --------------------------------------------------------- */

const moving = await page.evaluate(async (s) => {
  const v = fit(s, 1100, 760);
  look(s, 0, v, 1100, 760, 1);
  await sharp();
  let started = 0;
  for (let i = 0; i < 40; i++) {
    look(s, 0, { k: v.k * (1 + i / 10), tx: v.tx - 9 * i, ty: v.ty - 7 * i }, 1100, 760, 1);
    if (QPage.held().busy) started++;
    await new Promise(requestAnimationFrame);
  }
  const still = QPage.status(0).crisp;
  await sharp();
  // A pan by whole pixels that shows nothing new must not draw again.
  const wide = { k: v.k * 0.5, tx: 200, ty: 100 };
  look(s, 0, wide, 1100, 760, 1);
  await sharp();
  look(s, 0, { k: wide.k, tx: 260, ty: 90 }, 1100, 760, 1);
  return { started, still, reused: QPage.status(0).crisp };
}, index['e-size.pdf'][0]);
check('nothing is redrawn while the view moves', moving.started === 0 && !moving.still, moving.started + ' starts');
check('a sharp picture is reused after a plain pan', moving.reused);

await load(page, 'many.pdf');
const many = await page.evaluate(async (list) => {
  for (let i = 0; i < list.length; i++) { look(list[i], i, fit(list[i], 1100, 760), 1100, 760, 1); await sharp(); }
  const pages = QPage.held().whole.map((w) => w.page);
  look(list[0], 0, fit(list[0], 1100, 760), 1100, 760, 1);
  const back = repaint();
  look(list[8], 8, fit(list[8], 1100, 760), 1100, 760, 1);
  const kept = repaint();
  // Flicking through sheets: only the last one matters.
  for (let i = 0; i < list.length; i++) { look(list[i], i, fit(list[i], 1100, 760), 1100, 760, 1); await new Promise(requestAnimationFrame); }
  await sharp();
  const ink = inked();
  QPage.close();
  return { pages, back, kept, ink, held: QPage.held(), closed: repaint() };
}, index['many.pdf']);
check('six whole pictures are kept at most', many.pages.length === 6 && many.pages.join() === '3,4,5,6,7,8', many.pages.join());
check('a dropped picture is redrawn, a kept one is ready at once', !many.back && many.kept);
check('flicking through sheets ends on the right one', many.ink > 1000);
check('closing lets everything go', !many.closed && !many.held.whole.length && !many.held.crisp && !many.held.busy);

/* ---- Mark-ups are shown, scripts are not run ------------------------------------------------- */

await load(page, 'marked-up.pdf');
const red = await page.evaluate(async (s) => {
  look(s, 0, fit(s, 1100, 760), 1100, 760, 1);
  await sharp();
  const a = at(now.m, s.markup[0], (s.markup[1] + s.markup[3]) / 2), p = ctx.getImageData(Math.round(a[0]) + 2, Math.round(a[1]), 3, 1).data;
  return [p[4], p[5], p[6]];
}, index['marked-up.pdf'][0]);
check('a reviewer\'s mark-up is drawn', red[0] > 200 && red[1] < 90 && red[2] < 90, red.join());
await shot(page, 'marked-up');

/* ---- Files that cannot be opened ----------------------------------------------------------------- */

const spoil = (from, to, find, put) => writeFileSync(join(dir, to), Buffer.from(readFileSync(join(dir, from), 'latin1').replace(find, put), 'latin1'));
spoil('turned.pdf', 'locked.pdf', '/Root 1 0 R', `/Root 1 0 R/ID[<00><00>]/Encrypt<</Filter/Standard/V 1/R 2/P -4/O(${'o'.repeat(32)})/U(${'u'.repeat(32)})>>`);
spoil('scan-ccitt.pdf', 'unreadable.pdf', '/CCITTFaxDecode', '/JPXDecode     ');
spoil('turned.pdf', 'torn.pdf', /stream\n[^]{40}/, 'stream\n' + '?'.repeat(40));
const bad = await page.evaluate(async () => {
  const say = (p) => p.then(() => 'opened', (e) => e.code + ': ' + e.message);
  const good = await (await fetch('/pdf/turned.pdf')).arrayBuffer();
  const garbage = await say(QPage.open(new Uint8Array(4000).map((_, i) => i * 7919 + 13).buffer));
  const empty = await say(QPage.open(new ArrayBuffer(0)));
  const lock = await say(QPage.open(await (await fetch('/pdf/locked.pdf')).arrayBuffer()));
  const first = say(QPage.open(good)), second = QPage.open(good);
  const raced = [await first, (await second).pages];
  const beyond = await say(QPage.info(99));
  const s = { box: [0, 0, 792, 612], rotate: 0 };
  const notes = {};
  for (const n of ['turned', 'unreadable', 'torn']) {
    now = null;
    await QPage.open(await (await fetch('/pdf/' + n + '.pdf')).arrayBuffer());
    look(s, 0, fit(s, 1100, 760), 1100, 760, 1);
    await rough();
    notes[n] = QPage.status(0);
  }
  return { garbage, empty, lock, raced, beyond, notes, intact: good.byteLength > 0 };
});
check('garbage is refused in plain words', bad.garbage.startsWith('damaged: This file is damaged'), bad.garbage);
check('an empty file is refused in plain words', bad.empty.startsWith('damaged: '), bad.empty);
check('a locked file says so', bad.lock.startsWith('locked: This PDF is locked'), bad.lock);
check('opening a second file replaces the first', bad.raced[0].startsWith('replaced: ') && bad.raced[1] === 4, bad.raced.join(' / '));
check('a page that does not exist is an error, not a crash', bad.beyond.startsWith('failed: '), bad.beyond);
check('a good page has nothing to own up to', bad.notes.turned.state === 'ready' && bad.notes.turned.message === null);
check('an image that cannot be read is owned up to', bad.notes.unreadable.state === 'ready' && /could not be read/.test(bad.notes.unreadable.message), String(bad.notes.unreadable.message));
check('a page that comes out blank is owned up to', bad.notes.torn.state === 'ready' && /came out blank/.test(bad.notes.torn.message), String(bad.notes.torn.message));
check('the caller keeps its bytes', bad.intact);
await page.context().close();

/* ---- Browsers without module workers ------------------------------------------------------------------ */

const scanned = index['scan-ccitt.pdf'][0];
const drawOne = (p, s) => p.evaluate(async (t) => {
  look(t, 0, zoom(t, 1100, 760, 5, [t.marks[0][0] + 12, t.marks[0][1]]), 1100, 760, 1);
  await sharp();
  return offsets(t.marks);
}, s);
for (const [name, trick] of [
  ['workers missing', () => { delete window.Worker; }],
  ['workers that fail to start', () => {
    window.Worker = function () { const t = new EventTarget(); t.postMessage = t.terminate = () => {}; setTimeout(() => t.dispatchEvent(new Event('error')), 5); return t; };
  }],
]) {
  const p = await visit(origin + '/test.html', trick);
  await load(p, 'scan-ccitt.pdf');
  const off = await drawOne(p, scanned);
  check(`${name}: the page is drawn anyway`, off.length >= 4 && worst(off) < 0.5, `worst ${worst(off).toFixed(3)} px`);
  await p.context().close();
}

/* ---- One inlined file, opened from disk ------------------------------------------------------------------- */

const files = Object.fromEntries(vendored.filter((p) => !/LICENSE/.test(p)).map((p) => ['vendor/pdfjs/' + p, readFileSync(join(vendor, p)).toString('base64')]));
const drawings = Object.fromEntries(['e-size.pdf', 'scan-ccitt.pdf'].map((n) => [n, readFileSync(join(dir, n)).toString('base64')]));
const inline = (code) => `<script>${code.replace(/<\/script/gi, '<\\/script')}</script>`;
const single = join(dir, 'single.html');
writeFileSync(single, '<!DOCTYPE html><meta charset="utf-8"><body style="margin:0">' + inline(`
  var FILES = ${JSON.stringify(files)}, DRAWINGS = ${JSON.stringify(drawings)}, urls = {}, given = [];
  function unpack(b) { return Uint8Array.from(atob(b), function (c) { return c.charCodeAt(0); }); }
  window.QAssets = {
    bytes: function (p) { if (!FILES[p]) throw new Error('not packed: ' + p); given.push(p); return unpack(FILES[p]); },
    url: function (p) { return urls[p] || (urls[p] = URL.createObjectURL(new Blob([this.bytes(p)], { type: 'text/javascript' }))); }
  };`) + inline(readFileSync(join(web, 'pageview.js'), 'utf8')) + inline(HELPERS));
const before = asked.length;
for (const [name, trick] of [['', null], [', without workers', () => { delete window.Worker; }]]) {
  const p = await visit(pathToFileURL(single).href, trick);
  await p.evaluate(() => QPage.open(unpack(DRAWINGS['scan-ccitt.pdf']).buffer));
  const off = await drawOne(p, scanned);
  check(`single file${name}: a scan is drawn`, off.length >= 4 && worst(off) < 0.5, `worst ${worst(off).toFixed(3)} px`);
  await p.evaluate(() => QPage.open(unpack(DRAWINGS['e-size.pdf']).buffer));
  const typed = await p.evaluate(async (s) => {
    const word = s.words.find((w) => w[0] === 'KITCHEN');
    look(s, 0, zoom(s, 1100, 760, 40, [word[1] + 60, word[2] + 15]), 1100, 760, 1);
    await sharp();
    return { ink: inked(), given: given.map((f) => f.split('/').pop()) };
  }, index['e-size.pdf'][0]);
  check(`single file${name}: typed text is drawn`, typed.ink > 20000, typed.ink + ' dark pixels');
  check(`single file${name}: decoder and letters came from the file itself`, ['jbig2.wasm', 'LiberationSans-Regular.ttf'].every((f) => typed.given.includes(f)), typed.given.join());
  await shot(p, 'single-file' + (name ? '-no-worker' : ''));
  await p.context().close();
}
check('single file: nothing was asked of a server', asked.length === before);

check('no request left the app', outside.length === 0, outside.join(' | '));
check('no script errors, dialogs or warnings', problems.length === 0, problems.join(' | '));
await browser.close();
server.close();
rmSync(dir, { recursive: true, force: true });
console.log(failed ? `${failed} check(s) failed` : 'all checks passed');
process.exit(failed ? 1 : 0);
