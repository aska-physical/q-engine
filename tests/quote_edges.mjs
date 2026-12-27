// The ways a day's work goes wrong, each done on purpose:
// node tests/quote_edges.mjs
//
// Needs Playwright with Chromium. Every check here is a fault once found in the
// app by someone trying to break it.
import { readFile } from 'node:fs/promises';
import { check, same, open, load, click, tool, dimension, set, calm, download, paper, settled, text, raw, put, typed, next, cottage, prices, sheet, said, answers, COLUMNS, finish } from './quote_kit.mjs';

const toast = (page) => page.evaluate(() => document.getElementById('toast').hidden ? '' : document.getElementById('toast').textContent);
const groups = (page) => page.evaluate(() => QApp.doc.sheets[QApp.state.current]?.groups.map((g) => g.name + ':' + g.shapes.length).join() || '');
const kept = (page) => page.evaluate(() => Object.keys(localStorage).filter((k) => /^qe-work-/.test(k)).map((k) => localStorage[k]).join('\n'));
const scaleUp = async (page) => { await dimension(page, '#scale-measure', [100, 170], [820, 170], "40'"); await calm(page); };
const slab = async (page, name = 'Slab') => {
  await tool(page, 'area');
  for (const c of [[100, 200], [820, 200], [820, 560], [100, 560]]) await click(page, ...c);
  await page.keyboard.press('Enter');
  await page.keyboard.type(name);
  await page.keyboard.press('Enter');
  await calm(page);
};

/* ---- Tracing ---------------------------------------------------------------- */

async function tracing() {
  const page = await open();
  await load(page, typed, 'hand');
  /* A bare number in metric could be ten or a thousand times out. */
  await page.click('#units-metric');
  await dimension(page, '#scale-measure', [100, 170], [820, 170], '12192');
  check('a bare metric number is asked for its unit', /Add the unit: 12192 mm/.test(await toast(page)), await toast(page));
  await page.fill('#tool-length', '12192 m');
  await page.keyboard.press('Enter');
  check('a slip of the unit is caught', /No drawing is made at that scale/.test(await toast(page)), await toast(page));
  await page.fill('#tool-length', '12,192 mm');
  await page.keyboard.press('Enter');
  check('nor is a comma guessed at', /without the comma/.test(await toast(page)), await toast(page));
  await page.fill('#tool-length', '12192 mm');
  await page.keyboard.press('Enter');
  check('a metric scale is described in metric', /12\.192 m dimension/.test(await text(page, 'scale-box')), await text(page, 'scale-box'));
  await page.click('#units-imperial');
  await slab(page);
  same('a room gives its floor', await page.locator('#groups b').first().innerText(), '800.0 sq ft');
  check('and its edge', (await page.locator('#groups').innerText()).includes(`Around the edge: 120'-0"`), await page.locator('#groups').innerText());

  /* A second scale would quietly change the first drawing's amounts. */
  answers.push(false);
  await dimension(page, '#scale-measure', [100, 170], [820, 170], "20'");
  check('changing the scale says what it changes', /Slab: 800\.0 sq ft becomes 200\.0 sq ft/.test(said.at(-1) || ''), said.at(-1));
  await calm(page);
  same('and no means no', await page.locator('#groups b').first().innerText(), '800.0 sq ft');

  /* Escape after three corners, then think better of it. */
  await tool(page, 'area');
  for (const c of [[200, 300], [300, 300], [300, 400]]) await click(page, ...c);
  await page.keyboard.press('Escape');
  check('a dropped trace can be taken back', /Trace dropped/.test(await toast(page)));
  await page.click('#toast button');
  await click(page, 200, 400);
  await page.keyboard.press('Enter');
  await page.keyboard.press('Enter');
  await calm(page);
  check('with its corners', /^Slab:1,.+:1$/.test(await groups(page)), await groups(page));

  /* A double click is one mark, and does not end the counting. */
  await tool(page, 'count');
  await page.mouse.dblclick(700, 400);
  check('a double click counts once', (await text(page, 'tool-hint')).startsWith('1 marked'), await text(page, 'tool-hint'));
  await page.mouse.click(760, 400, { button: 'right' });
  check('the right button marks nothing', (await text(page, 'tool-hint')).startsWith('1 marked'), await text(page, 'tool-hint'));
  await page.keyboard.press('Escape');

  /* Undo with the mouse, then Enter: the trace must finish, not lose a corner. */
  await tool(page, 'length');
  for (const c of [[100, 200], [820, 200], [700, 300]]) await click(page, ...c);
  await page.click('#tool-undo');
  await page.keyboard.press('Enter');
  await calm(page);
  same('Enter after Undo finishes the trace', await page.evaluate(() => QApp.doc.sheets[0].groups.at(-1).shapes[0].pts.length), 2);
  await page.keyboard.press('Escape');

  /* Shift near a line end: straight wins. */
  await tool(page, 'length');
  await click(page, 300, 250);
  await page.keyboard.down('Shift');
  await click(page, 818, 252);
  await page.keyboard.up('Shift');
  await page.keyboard.press('Enter');
  await calm(page);
  check('Shift keeps a line straight beside a corner', await page.evaluate(() => { const p = QApp.doc.sheets[0].groups.at(-1).shapes[0].pts; return p[0][1] === p[1][1]; }));

  /* A failed check stops new traces that could never count. */
  await dimension(page, '#scale-check', [70, 200], [70, 560], "25'");
  await tool(page, 'area');
  check('no tracing on a scale that failed its check', await page.locator('#toolbar').isHidden() && /failed its check/.test(await toast(page)), await toast(page));

  /* Another drawing mid-trace. */
  await dimension(page, '#scale-measure', [100, 170], [820, 170], "40'");
  await calm(page);
  await tool(page, 'area');
  for (const c of [[200, 300], [300, 300], [300, 400]]) await click(page, ...c);
  await load(page, next, 'hand');
  same('nothing half traced follows onto another drawing', await groups(page), '');
  check('and the tool is put away', await page.locator('#toolbar').isHidden());
  check('nor is an Undo from the last one on offer', !/dropped/.test(await toast(page)), await toast(page));
  await page.context().close();
}

/* ---- Prices ------------------------------------------------------------------ */

async function pricing() {
  const page = await open();
  await load(page, typed, 'hand');
  await scaleUp(page);
  await slab(page);
  await page.click('#tab-quote');
  await load(page, prices, '', '#card-file');
  await page.waitForFunction(() => document.getElementById('card-name').textContent === 'Your prices');
  for (const [id, v] of [['tax', '5%'], ['overhead', '12.5'], ['profit', '10'], ['mobilization', '1,250.00']]) { await page.fill('#card-' + id, v); await page.press('#card-' + id, 'Tab'); }
  await calm(page);
  await page.fill('#card-tax', '9,975');
  await page.press('#card-tax', 'Tab');
  check('9,975 is not taken for a rate', await page.inputValue('#card-tax') === '5' && (await toast(page)) !== '', await page.inputValue('#card-tax') + ' / ' + await toast(page));
  await page.fill('#card-mobilization', '12,50');
  await page.press('#card-mobilization', 'Tab');
  check('nor 12,50 for twelve hundred', /1,?250/.test(await page.inputValue('#card-mobilization')), await page.inputValue('#card-mobilization'));

  /* The same list next month, saved by a spreadsheet, with a new price. */
  const later = await put('march.csv', 'Code,Description,Unit,Price\r\nTILE,Tile,Sq Ft,3.00\r\nBOARD,Board,Each,18.50\r\n');
  await load(page, later, '', '#card-file');
  await page.waitForFunction(() => /2 prices loaded/.test(document.getElementById('toast').textContent));
  same('new prices keep the tax and markup', await page.evaluate(() => ['tax', 'overhead', 'profit', 'mobilization'].map((k) => document.getElementById('card-' + k).value.replace(',', '')).join()), '5,12.5,10,1250.00');
  check('and say so', /Kept from before: .*overhead 12\.5%/.test(await toast(page)), await toast(page));
  check('a missing column is not silent', /no column for labour, equipment, waste/.test(await toast(page)), await toast(page));
  await load(page, await put('bad.csv', `${COLUMNS}\nAB,Tape,ea,,0,0,0,0,0\nCD,Glue,ea,1,0,0,0,0,0\nEF,Pin,ea,x,0,0,0,0,0\n`), '', '#card-file');
  await page.waitForFunction(() => /was not loaded/.test(document.getElementById('card-warn').textContent));
  check('every bad row is listed, and stays listed', /Row 2 \(AB\)[^]*Row 4 \(EF\)/.test(await text(page, 'card-warn')), await text(page, 'card-warn'));
  same('while the good list stays', await page.evaluate(() => Object.keys(QApp.card ? QApp.card().items : JSON.parse(localStorage['qe-card']).items.reduce((o, i) => ({ ...o, [i.code]: 1 }), {})).sort().join()), 'BOARD,TILE');

  /* Coverage written for boards must not price something else. */
  await page.click('#line-add');
  await set(page, 'code', 'BOARD');
  await set(page, 'source', { label: 'Slab: 800.0 sq ft, by hand' });
  await set(page, 'perAmount', '32');
  await set(page, 'per', '1');
  check('800 sq ft is 25 boards', (await page.locator('.steps').innerText()).includes('Order 25'), await page.locator('.steps').innerText());
  await page.click('#card-items');
  await page.click('#item-add');
  for (const [k, v] of [['code', 'POLY'], ['description', 'Poly roll'], ['material', '80']]) await page.fill(`#item-form [name="${k}"]`, v);
  await page.selectOption('#item-form [name="unit"]', 'ea');
  await page.locator('#item-form button[type="submit"]').click();
  await page.keyboard.press('Escape');
  await set(page, 'code', 'POLY');
  same('one per 32 sq ft is not carried to another material', await text(page, 'quote-total'), 'No total yet');
  check('and why is said', /another material/.test(await page.locator('.steps').innerText()), await page.locator('.steps').innerText());
  await page.getByRole('button', { name: 'They are right', exact: true }).click();
  await calm(page);
  check('unless a person says it holds', (await text(page, 'quote-total')).startsWith('CAD $'), await text(page, 'quote-total'));

  /* Typing in one box and pressing Tab lands in the next, not at the top of the page. */
  await page.click('[data-f="times"]');
  await page.keyboard.type('2');
  await page.keyboard.press('Tab');
  await calm(page);
  await page.keyboard.type("8'");
  same('Tab goes on to the next box', await page.locator('[data-f="by"]').inputValue(), "8'");
  await page.click('[data-f="batch"]');
  await calm(page);
  same('and a click lands where it was aimed', await page.evaluate(() => document.activeElement.dataset.f), 'batch');
  await set(page, 'by', '');

  /* First Floor and first  floor are one delivery. */
  await set(page, 'batch', 'First Floor');
  await page.click('#line-add');
  await set(page, 'code', 'TILE');
  await set(page, 'source', { label: 'Slab: 800.0 sq ft, by hand' });
  await set(page, 'batch', ' first  floor ');
  same('two spellings are one delivery', await page.locator('p.batch').count(), 1);

  /* Paper. */
  await page.locator('#details-box summary').click();
  for (const [k, v] of [['company', 'Test Co'], ['contact', '1 Main St\nLicence 42'], ['customer', 'A Customer'], ['number', '7']]) await page.fill(`[data-detail="${k}"]`, v);
  await page.press('[data-detail="number"]', 'Tab');
  const titles = await page.evaluate(() => {
    const was = document.title;
    window.dispatchEvent(new Event('beforeprint'));
    const on = document.title, head = document.getElementById('paper').textContent;
    window.dispatchEvent(new Event('afterprint'));
    return [was === document.title, on, head];
  });
  same('the PDF is named after the job', titles[1], 'Quote 7 A Customer');
  check('and the page gets its name back', titles[0]);
  check('paper says who it is from, and that it is a quote', titles[2].startsWith('Test Co1 Main St\nLicence 42Quote'), titles[2].slice(0, 80));
  await page.emulateMedia({ media: 'print', colorScheme: 'dark' });
  await page.evaluate(() => window.dispatchEvent(new Event('beforeprint')));
  same('a dark screen still prints on white', await page.evaluate(() => { document.documentElement.dataset.theme = 'dark'; return getComputedStyle(document.documentElement).getPropertyValue('--paper').trim(); }), '#fff');
  await page.evaluate(() => { window.dispatchEvent(new Event('afterprint')); delete document.documentElement.dataset.theme; });
  await page.emulateMedia({ media: 'screen' });

  /* The order list adds up. */
  const list = await readFile(await download(page, '#quote-csv'), 'utf8'), cents = (r) => Math.round(Number(r.split(',').pop()) * 100);
  const lines = list.split('\r\n'), top = lines.findIndex((r) => r.startsWith('Delivery,Code,Material')), end = lines.indexOf('', top);
  const cell = (name) => cents(lines.find((r) => r.startsWith(name + ',')) || '0');
  same('the order list adds up to the cent', lines.slice(top + 1, end).reduce((sum, r) => sum + cents(r), 0) + cell('Fixed charge') + cell('Cents from rounding each line'), cell('Direct cost'));
  check('the order list names the measurement', /,Slab,/.test(list), list);

  /* Prices survive the tab, and another tab. */
  const other = await page.context().newPage();
  await other.goto(page.url());
  await settled(other, 'ok');
  await other.fill('#card-tax', '6').catch(async () => { await other.click('#tab-quote'); await other.fill('#card-tax', '6'); });
  await other.press('#card-tax', 'Tab');
  await page.waitForFunction(() => document.getElementById('card-tax').value === '6');
  check('a price changed in one tab changes in the other', true);
  await load(other, typed, 'hand');
  await other.click('#tab-quote');
  await other.click('#line-add');
  await page.waitForFunction(() => /another tab/.test(document.getElementById('saved').textContent));
  const before = await kept(page);
  await page.click('#line-add');
  await page.waitForTimeout(600);
  same('and the older tab stops writing over the newer', await kept(page), before);
  await page.context().close();
}

/* ---- Recipes, saving and opening ------------------------------------------------ */

async function keeping() {
  const page = await open();
  await load(page, typed, 'hand');
  await load(page, prices, '', '#card-file');
  await page.waitForFunction(() => document.getElementById('card-name').textContent === 'Your prices');
  await page.fill('#card-tax', '5');
  await page.press('#card-tax', 'Tab');
  await page.click('#tab-measure');
  await scaleUp(page);
  await slab(page);
  await page.click('#tab-quote');
  await page.click('#line-add');
  await set(page, 'code', 'TILE');
  await set(page, 'source', { label: 'Slab: 800.0 sq ft, by hand' });
  same('priced', await text(page, 'quote-total'), 'CAD $1,890.00');
  await page.click('#recipe-save');
  await page.click('#recipe-apply');
  await calm(page);
  same('the same recipe twice does not order twice', await text(page, 'quote-total'), 'CAD $1,890.00');
  check('and says so', /Nothing added/.test(await toast(page)), await toast(page));
  /* Closing the tab the moment a word is typed. */
  await page.locator('#details-box summary').click();
  await page.locator('[data-detail="customer"]').pressSequentially('Half typ');
  const file = await download(page, '#project-save');
  await page.evaluate(() => window.dispatchEvent(new Event('pagehide')));
  check('a half typed box is already kept', (await kept(page)).includes('Half typ'));

  /* The recipe first, the tracing after. */
  await load(page, next, 'hand');
  await page.click('#tab-quote');
  await page.click('#recipe-apply');
  same('a recipe waits for what it wants', await text(page, 'quote-total'), 'No total yet');
  await page.click('#tab-measure');
  await scaleUp(page);
  await slab(page, 'slab');
  check('and takes it once it is traced', /recipe line was waiting/.test(await toast(page)), await toast(page));
  await page.click('#tab-quote');
  same('so the job is priced', await text(page, 'quote-total'), 'CAD $1,890.00');

  /* A project over newer work: the work can be had back. */
  await load(page, typed, 'hand');
  await page.click('#tab-quote');
  await page.locator('.line-head').first().click();
  await set(page, 'times', '2');
  same('work moved on', await text(page, 'quote-total'), 'CAD $3,780.00');
  await load(page, file, '', '#project-file');
  await page.waitForFunction(() => /replaced the work/.test(document.getElementById('toast').textContent));
  same('an older project opens', await text(page, 'quote-total'), 'CAD $1,890.00');
  await page.click('#toast button');
  await calm(page);
  same('and Undo brings the newer work back', await text(page, 'quote-total'), 'CAD $3,780.00');

  /* Clear means clear, for the rest of the visit too. */
  await page.click('#clear-all');
  await page.click('#line-add');
  await page.waitForTimeout(600);
  same('nothing is kept after clearing', await page.evaluate(() => Object.keys(localStorage).filter((k) => /^qe-(work|card|recipe|company)/.test(k)).join()), '');
  check('and it says so', /Not being kept/.test(await text(page, 'saved')), await text(page, 'saved'));

  /* The last file chosen is the one that opens. */
  await page.evaluate(() => {
    const slow = File.prototype.arrayBuffer;
    File.prototype.arrayBuffer = function () { return this.name.startsWith('typed') ? new Promise((r) => setTimeout(r, 500)).then(() => slow.call(this)) : slow.call(this); };
  });
  await page.setInputFiles('#file', typed);
  await page.setInputFiles('#file', next);
  await page.waitForTimeout(900);
  check('the last file chosen wins', (await raw(page, 'doc')).startsWith('next job'), await raw(page, 'doc'));
  await page.context().close();
}

/* ---- Sheets the engine reads ------------------------------------------------------ */

async function reading() {
  const page = await open();
  await load(page, cottage, 'ok');
  await page.click('#walls-yes');
  const words = () => page.evaluate(async () => { let got = ''; navigator.clipboard.writeText = (t) => { got = t; return Promise.resolve(); }; document.getElementById('copy').click(); await new Promise((r) => setTimeout(r, 50)); return got; });
  check('a confirmed sheet copies as verified', /Verified by/.test(await words()), await words());
  await page.click('#walls-no');
  const doubt = await words();
  check('a missed wall goes along with the numbers', /NOT COMPLETE/.test(doubt) && !/Verified by/.test(doubt), doubt);
  /* A different wall line thickness is a different reading. */
  await page.click('#walls-yes');
  await page.evaluate(() => { for (const d of document.querySelectorAll('details')) d.open = true; });
  same('the thickness shown is the one in use', await page.inputValue('#weight'), '0.62');
  await page.waitForTimeout(500);
  await page.evaluate(() => { const i = document.getElementById('weight'); i.value = '0.3'; document.getElementById('retake').click(); });
  await page.waitForFunction(() => QApp.sheet() && QApp.sheet().weight === 0.3);
  const outcome = await page.evaluate(() => [QApp.sheet().ok, QApp.wallsOf(0)].join());
  await page.waitForTimeout(600);
  await page.reload();
  await settled(page, 'ok');
  await page.setInputFiles('#file', cottage);
  await page.waitForFunction(() => document.getElementById('doc').textContent.startsWith('cottage') && QApp.sheet() && QApp.sheet().weight === 0.3);
  same('a chosen thickness comes back with the drawing', await page.evaluate(() => [QApp.sheet().ok, QApp.wallsOf(0)].join()), outcome);
  await page.context().close();
}

/* ---- Many sheets, and a phone -------------------------------------------------------- */

async function sheets() {
  const page = await open();
  await load(page, await put('set.pdf', sheet('A-101', 4)), 'hand');
  await page.waitForFunction(() => document.querySelectorAll('#sheets button').length === 4);
  check('tabs show the number on the drawing', await page.waitForFunction(() => [...document.querySelectorAll('#sheets button')].every((b) => /A-101/.test(b.textContent)), null, { timeout: 5000 }).then(() => true, () => false), await page.locator('#sheets').innerText());
  await scaleUp(page);
  await tool(page, 'area');
  for (const c of [[200, 300], [300, 300], [300, 400]]) await click(page, ...c);
  await page.locator('#sheets button').nth(2).click();
  await page.click('#toast button');
  same('Undo goes back to the sheet it was on', await page.evaluate(() => QApp.state.current), 0);
  await page.keyboard.press('Enter');
  await calm(page);
  check('and finishes there', await page.evaluate(() => QApp.doc.sheets[0].groups[0].shapes[0].pts.length === 3));
  await page.context().close();

  const phone = await open({ viewport: { width: 390, height: 664 }, isMobile: true, hasTouch: true });
  await phone.setInputFiles('#file', typed);
  await settled(phone, 'hand');
  await phone.waitForFunction(() => QApp.sheet()?.info);
  if (await phone.locator('#scale-form').isHidden()) await phone.tap('#scale-change');
  await phone.locator('#scale-pick').selectOption({ index: 1 });
  await phone.click('#scale-use');
  await calm(phone);
  await phone.locator('[data-tool="count"]').tap();
  await calm(phone);
  check('on a phone the drawing and its tools are both in sight', await phone.evaluate(() => {
    const bar = document.querySelector('.bar').getBoundingClientRect(), t = document.getElementById('toolbar').getBoundingClientRect(), v = document.getElementById('viewer').getBoundingClientRect();
    return t.top >= bar.bottom - 1 && t.bottom <= innerHeight && v.top < innerHeight / 2;
  }), JSON.stringify(await phone.evaluate(() => ['.bar', '#toolbar', '#viewer'].map((q) => document.querySelector(q).getBoundingClientRect()))));
  const spot = await phone.evaluate(() => { const b = document.getElementById('sheet').getBoundingClientRect(); return [b.left + b.width / 2, b.bottom - 60]; });
  await phone.touchscreen.tap(...spot);
  check('a tap marks once', (await text(phone, 'tool-hint')).startsWith('1 marked'), await text(phone, 'tool-hint'));
  check('hints for a finger do not mention Shift', !/Shift/.test(await text(phone, 'tool-hint')));
  await phone.context().close();
}

/* ---- Clicks that went missing ------------------------------------------------------------ */

async function clicks() {
  const page = await open();
  await load(page, typed, 'hand');
  await scaleUp(page);
  /* A strip so narrow that its last corner is beside its first. 720 x 9 points is 40 x 0.5 ft. */
  await tool(page, 'area');
  for (const c of [[100, 600], [820, 600], [820, 609], [100, 609]]) await click(page, ...c);
  check('the fourth corner of a narrow strip is a corner', await page.locator('#toolbar').isVisible());
  await page.keyboard.press('Enter');
  await page.keyboard.press('Enter');
  await calm(page);
  same('and the strip is 20 sq ft, not 10', await page.locator('#groups b').first().innerText(), '20.0 sq ft');
  /* Closing on the first corner still works, and a double click there keeps the name. */
  await tool(page, 'area');
  for (const c of [[100, 200], [820, 200], [820, 560], [100, 560], [100, 200]]) await click(page, ...c);
  check('clicking the first corner closes it', await page.locator('#toolbar').isHidden());
  await click(page, 100, 200);
  await page.keyboard.type('Kitchen');
  await page.keyboard.press('Enter');
  await calm(page);
  check('and a second click there does not take the name box away', (await groups(page)).includes('Kitchen:1'), await groups(page));
  /* The note at the bottom lies over the drawing. */
  await page.evaluate(() => QApp.toast('A note that lies over the drawing.', 'Undo', () => {}));
  const under = await page.evaluate(() => { const b = document.getElementById('toast').getBoundingClientRect(); return document.elementFromPoint(b.left + 12, b.top + 12).id; });
  same('a click meant for the drawing goes through a note', under, 'sheet');
  /* Names already taken. */
  for (let i = 0; i < 2; i++) { await tool(page, 'count'); await click(page, 300 + i * 50, 300); await page.keyboard.press('Enter'); await page.keyboard.press('Enter'); await calm(page); }
  await page.evaluate(() => { const g = QApp.doc.sheets[0].groups; g.splice(g.findIndex((x) => x.name === 'Count 1'), 1); QApp.changed(); });
  await tool(page, 'count'); await click(page, 450, 300); await page.keyboard.press('Enter'); await page.keyboard.press('Enter'); await calm(page);
  const names = (await groups(page)).split(',');
  same('no two measurements get the same name', new Set(names).size, names.length);
  /* The same dimension proves nothing, and undoes nothing. */
  await dimension(page, '#scale-check', [70, 200], [70, 560], "20'");
  await dimension(page, '#scale-check', [100, 170], [820, 170], "40'");
  await calm(page);
  check('a check that proves nothing leaves the earlier one', /proves nothing/.test(await toast(page)) && await page.evaluate(() => QApp.doc.sheets[0].scale.check.ok), await toast(page));
  /* Dragging to read the number again. */
  await page.click('#scale-check');
  await click(page, 70, 200);
  await click(page, 70, 560);
  await page.mouse.move(400, 600); await page.mouse.down(); await page.mouse.move(430, 640, { steps: 4 }); await page.mouse.up();
  await page.waitForTimeout(30);
  await page.keyboard.type("20'");
  same('the length box keeps the cursor through a drag', await page.inputValue('#tool-length'), "20'");
  await page.keyboard.press('Escape');
  /* A sheet arriving while a name is typed. */
  await tool(page, 'length');
  await click(page, 100, 200); await click(page, 820, 200);
  await page.keyboard.press('Enter');
  await page.evaluate(() => QApp.render());
  await page.keyboard.type('North');
  await page.evaluate(() => QApp.render());
  await page.keyboard.type(' wall');
  await page.keyboard.press('Enter');
  await calm(page);
  check('a name survives sheets arriving behind it', (await groups(page)).includes('North wall:1'), await groups(page));
  /* An Undo pressed in the middle of the next trace. */
  await tool(page, 'area');
  for (const c of [[200, 300], [300, 300], [300, 400]]) await click(page, ...c);
  await page.keyboard.press('Escape');
  await tool(page, 'length');
  for (const c of [[400, 300], [500, 300], [500, 400]]) await click(page, ...c);
  await page.click('#toast button');
  check('Undo offers the trace it interrupts in turn', /Trace dropped/.test(await toast(page)), await toast(page));
  await page.context().close();
}

/* ---- Prices and floors that got mixed up ----------------------------------------------------- */

async function mixing() {
  const page = await open();
  await load(page, prices, '', '#card-file');
  await page.waitForFunction(() => document.getElementById('card-name').textContent === 'Your prices');
  await page.fill('#card-tax', '0');
  await page.press('#card-tax', 'Tab');
  await load(page, await put('two floors.pdf', sheet('A-101', 2)), 'hand');
  await page.click('#tab-measure');
  await scaleUp(page);
  await slab(page);
  await page.click('#tab-quote');
  await page.click('#line-add');
  await set(page, 'code', 'TILE');
  await set(page, 'source', { label: 'Slab: 800.0 sq ft, by hand' });
  same('one floor', await text(page, 'quote-total'), 'CAD $1,800.00');
  await page.click('#recipe-save');
  await page.locator('#sheets button').nth(1).click();
  await page.click('#recipe-apply');
  await page.locator('#sheets button').nth(0).click();
  await page.click('#basis-installed');
  await page.click('#basis-material');
  same('a line waiting for the second floor does not take the first', await text(page, 'quote-total'), 'No total yet');
  check('and says which sheet it waits for', /sheet 2/.test(await text(page, 'quote-todo')), await text(page, 'quote-todo'));
  await page.locator('#quote-todo button').first().press('Enter');
  same('its link puts the cursor in the box that needs an answer', await page.evaluate(() => document.activeElement.dataset.f), 'source');
  await page.locator('#sheets button').nth(1).click();
  await page.click('#tab-measure');
  await scaleUp(page);
  await slab(page);
  await page.click('#tab-quote');
  // 1,600 sq ft + 10% = 1,760, in boxes of 50: 1,800 at $2.00.
  same('two floors, each once', await text(page, 'quote-total'), 'CAD $3,600.00');

  /* The unit picked before the numbers. */
  await page.click('#card-items');
  await page.click('#item-add');
  for (const [k, v] of [['code', 'BOARD'], ['description', 'Board'], ['material', '10']]) await page.fill(`#item-form [name="${k}"]`, v);
  await page.locator('#item-form button[type="submit"]').click();
  /* One Undo per removal, on top of the list it belongs to. */
  await page.getByRole('button', { name: 'Remove Board' }).click();
  await page.click('#toast button');
  await calm(page);
  check('a removed price can be put back', await page.getByRole('button', { name: 'Remove Board' }).isVisible());
  /* Editing something just removed. */
  await page.getByRole('button', { name: 'Edit Board' }).click();
  await page.getByRole('button', { name: 'Remove Board' }).click();
  check('removing what is being edited closes the form', await page.locator('#item-form').isHidden());
  await page.click('#toast button');
  await page.keyboard.press('Escape');
  await page.click('#line-add');
  await set(page, 'source', { index: 1 });
  await set(page, 'perUnit', 'm2');
  await set(page, 'per', '1');
  await set(page, 'perAmount', '3');
  same('a unit picked first stays picked', await page.locator('[data-line] [data-f="perUnit"]').inputValue(), 'm2');
  await set(page, 'code', 'BOARD');
  same('and what one covers belongs to the material picked after it', await page.evaluate(() => { const l = QApp.doc.lines.at(-1); return [l.per.item, l.per.sold].join(); }), 'BOARD,ea');
  await page.context().close();
}

/* ---- Prices and work that got lost -------------------------------------------------------------- */

async function losing() {
  const page = await open();
  const mine = () => page.evaluate(() => { const c = localStorage['qe-card']; return c ? JSON.parse(c).items.map((i) => i.code).sort().join() : ''; });
  await load(page, prices, '', '#card-file');
  await page.waitForFunction(() => document.getElementById('card-name').textContent === 'Your prices');
  check('made-up amounts that go are named', /from the sample/.test(await toast(page)) || /does not say/.test(await toast(page)), await toast(page));
  await page.fill('#card-tax', '5');
  await page.press('#card-tax', 'Tab');
  check('an Undo for the list is gone once something is typed over it', !/Undo/.test(await toast(page)), await toast(page));
  await load(page, typed, 'hand');
  await page.click('#tab-quote');
  await page.click('#line-add');
  await set(page, 'code', 'TILE');
  await set(page, 'source', 'typed');
  await set(page, 'typed', '100');
  const theirs = JSON.parse(await readFile(await download(page, '#project-save'), 'utf8'));
  theirs.card.items = theirs.card.items.filter((i) => i.code === 'TILE').map((i) => ({ ...i, material_cents: 700 }));
  const project = await put('theirs.qproject.json', JSON.stringify(theirs));
  const before = await text(page, 'quote-total');
  await load(page, project, '', '#project-file');
  await page.waitForFunction(() => document.getElementById('card-name').textContent === 'Prices from the project file');
  check('prices that change under the same work are said', /Its prices replaced/.test(await toast(page)), await toast(page));
  await page.click('#toast button');
  await calm(page);
  same('and can be put back', await text(page, 'quote-total'), before);
  await load(page, project, '', '#project-file');
  await page.waitForFunction(() => document.getElementById('card-name').textContent === 'Prices from the project file');
  await load(page, await put('wrong.csv', 'code,description,unit,price\nXX,Wrong,ea,1\n'), '', '#card-file');
  await page.waitForFunction(() => /1 prices loaded/.test(document.getElementById('toast').textContent));
  await page.click('#toast button');
  await calm(page);
  same('undoing a wrong list leaves the own one on the device', await mine(), 'EDGE,TILE');
  await page.click('#card-items');
  await page.click('#card-forget');
  same('forgetting works', await mine(), '');
  await page.click('#toast button');
  await calm(page);
  same('and can be undone', await mine(), 'EDGE,TILE');
  await page.keyboard.press('Escape');

  /* A box still being typed in when the page goes. */
  await load(page, next, 'hand');
  await page.click('#tab-quote');
  await page.click('#line-add');
  await set(page, 'code', 'TILE');
  await set(page, 'source', 'typed');
  await page.click('[data-line] [data-f="typed"]');
  await page.keyboard.type('250');
  await page.reload();
  await settled(page, 'ok');
  await load(page, next, 'hand');
  same('a number not yet left is kept', await page.evaluate(() => QApp.doc.lines[0]?.typed.amount), '250');

  /* A browser that will not keep anything says so where it is seen, and asks. */
  await page.evaluate(() => { Storage.prototype.setItem = () => { throw new Error('full'); }; });
  await page.click('#tab-measure');
  await scaleUp(page);
  await page.waitForTimeout(600);
  check('work that is not being kept is said at the top', await page.locator('#keep-warn').isVisible() && await page.evaluate(() => document.getElementById('keep-warn').getBoundingClientRect().bottom < innerHeight / 2));
  answers.push(false);
  await page.setInputFiles('#file', typed);
  await page.waitForTimeout(500);
  check('and another drawing does not replace it unasked', /not keeping your work/.test(said.at(-1)) && (await raw(page, 'doc')).startsWith('next job'), said.at(-1));
  await page.context().close();
}

const parts = { tracing, pricing, keeping, reading, sheets, clicks, mixing, losing }, only = process.argv[2];
for (const name of Object.keys(parts)) {
  if (only && only !== name) continue;
  try { await parts[name](); } catch (e) { check(name + ' ran to the end', false, String(e.stack).slice(0, 700)); }
}
await finish();
