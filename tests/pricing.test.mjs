// Price lists and quotes: node --test tests/pricing.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const X = require('../web/exact.js'), P = require('../web/pricing.js');
const read = (p) => readFileSync(new URL(p, import.meta.url), 'utf8');
const SAMPLE = read('../web/samples/price-list.json');
const HEAD = 'code,description,unit,material_dollars,labour_dollars,equipment_dollars,waste_factor,min_billable_qty,order_multiple\r\n';
const q = (s) => X.parse(String(s), 30);

const isFraction = (v) => Array.isArray(v) && v.length === 2 && typeof v[0] === 'bigint' && typeof v[1] === 'bigint';
function plain(v) {
  if (typeof v === 'bigint') return v.toString();
  if (isFraction(v)) return X.str(v);
  if (Array.isArray(v)) return v.map(plain);
  return v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, plain(x)])) : v;
}
function card(over = {}, items = [{}]) {
  const list = items.map((i, n) => ({ code: 'ITEM_' + n, description: 'Item ' + n, unit: 'ea', material_cents: 1000, ...i }));
  return P.parseCard(JSON.stringify({ schema_version: '1.0', source: 'TEST', currency: 'CAD', tax_rate: '0', items: list, ...over }), 'a.json').card;
}
const line = (code, qty, batch = '', unit = 'ea') => ({ code, qty: q(qty), unit, batch });
const refuses = (text, name, pattern) =>
  assert.throws(() => P.parseCard(text, name), (e) => e.constructor === Error && pattern.test(e.message), String(pattern));

test('golden vectors from the reference', () => {
  const { cases } = JSON.parse(read('./quote_vectors.json'));
  assert.ok(cases.length >= 200);
  const seen = {};
  for (const c of cases) {
    if (c.refused) { assert.throws(() => P.parseCard(c.text, c.file), Error, c.text); continue; }
    const parsed = P.parseCard(c.text, c.file).card;
    const lines = c.lines.map(([code, qty, unit, batch]) => {
      const f = qty.split('/');
      return { code, qty: [BigInt(f[0]), BigInt(f[1] || 1)], unit, batch };
    });
    const got = plain(P.quote(lines, P.forBasis(parsed, c.basis), { notes: c.notes }));
    for (const k of ['code', 'expected', 'unit']) delete got[k];
    for (const l of got.lines || []) delete l.refs;
    assert.deepEqual(got, c.want);
    seen[got.status] = (seen[got.status] || 0) + 1;
  }
  assert.ok(Object.keys(seen).length >= 5, JSON.stringify(seen));
});

test('the worked example of the reference', () => {
  const c = card({ tax_rate: '0.13', overhead_rate: '0.10', profit_rate: '0.08', mobilization_cents: 45000 }, [
    { unit: 'm3', material_cents: 21500, labour_cents: 8500, equipment_cents: 3000, waste_factor: '0.05', min_billable_qty: '1' },
    { unit: 'kg', material_cents: 240, labour_cents: 180, equipment_cents: 20, waste_factor: '0.07' }]);
  const r = P.quote([line('ITEM_0', 12, 'A', 'm3'), line('ITEM_1', 450, 'B', 'kg')], c, {});
  assert.equal(r.status, 'VERIFIED_EXACT_QUOTE');
  assert.deepEqual([r.direct_cents, r.overhead_cents, r.profit_cents, r.subtotal_cents, r.tax_cents, r.total_cents],
    [672660n, 67266n, 59194n, 799120n, 103886n, 903006n]);
  assert.equal(r.batches[0].sell_cents + r.batches[1].sell_cents, r.subtotal_cents);
  assert.deepEqual(plain(r.batches.map((b) => b.direct)), ['415800', '211860']);
});

test('packs: waste, then the minimum, then up to a whole pack', () => {
  const one = (qty, item) => {
    const l = P.quote([line('ITEM_0', qty)], card({}, [item]), {}).lines[0];
    return [X.str(l.billable), l.rounded_up, l.line_cents];
  };
  assert.deepEqual(one('12.33', { waste_factor: '0.05', order_multiple: '0.25' }), ['13', true, 13000n]);
  assert.deepEqual(one('5', { order_multiple: '1' }), ['5', false, 5000n]);
  assert.deepEqual(one('5.000001', { order_multiple: '1' }), ['6', true, 6000n]);
  assert.deepEqual(one('0.1', { min_billable_qty: '1', order_multiple: '0.75' }), ['3/2', true, 1500n]);
  assert.deepEqual(one('0.1', { min_billable_qty: '1' }), ['1', false, 1000n]);
});

test('a pack is shared inside a delivery, never across', () => {
  const c = card({}, [{ order_multiple: '1' }]);
  const same = P.quote([{ ...line('ITEM_0', '0.5', 'A'), refs: ['x'] }, { ...line('ITEM_0', '0.5', ' A '), refs: ['y'] }], c, {});
  assert.deepEqual([same.lines.length, same.total_cents, same.lines[0].refs], [1, 1000n, ['x', 'y']]);
  assert.equal(P.quote([line('ITEM_0', '0.5', 'A'), line('ITEM_0', '0.5', 'B')], c, {}).total_cents, 2000n);
});

test('batches always add up to the subtotal', () => {
  const c = card({ overhead_rate: '0.1', mobilization_cents: 1 }, [{ material_cents: 1 }]);
  const r = P.quote(['A', 'B', 'C'].map((b) => line('ITEM_0', 33, b)), c, {});
  assert.equal(r.subtotal_cents, 110n);
  assert.deepEqual(r.batches.map((b) => b.sell_cents), [37n, 37n, 36n]);
});

test('no total when anything is missing', () => {
  const c = card({}, [{}, { material_cents: 0, labour_cents: 500 }]);
  const cases = [
    [[], c, 'ABSTAIN_EMPTY_TAKEOFF'],
    [[line('NOPE', 1)], c, 'ABSTAIN_UNPRICED_ITEM', 0],
    [[line('', 1)], c, 'ABSTAIN_UNPRICED_ITEM', 0],
    [[line('constructor', 1)], c, 'ABSTAIN_UNPRICED_ITEM', 0],
    [[line('ITEM_0', 1), line('ITEM_1', 1)], P.forBasis(c, 'material'), 'ABSTAIN_UNPRICED_ITEM', 1],
    [[line('ITEM_0', 1, '', 'm2')], c, 'ABSTAIN_UNIT_MISMATCH', 0],
    [[line('ITEM_0', 0)], c, 'ABSTAIN_INVALID_QUANTITY', 0],
    // A bad line must not hide inside a good one it would be pooled with.
    [[line('ITEM_0', 5), { ...line('ITEM_0', 1), qty: [-1n, 1n] }], c, 'ABSTAIN_INVALID_QUANTITY', 1],
    [[{ ...line('ITEM_0', 1), qty: null }], c, 'ABSTAIN_INVALID_QUANTITY', 0],
    [[{ ...line('ITEM_0', 1), qty: 1.5 }], c, 'ABSTAIN_INVALID_QUANTITY', 0],
    [[line('ITEM_0', 1)], card({ tax_rate: undefined }), 'ABSTAIN_TAX_NOT_SET'],
    [[line('ITEM_0', 1)], null, 'ABSTAIN_NO_PRICE_LIST'],
    [[line('ITEM_0', 1)], { ...c, overhead_rate: 0.1 }, 'ABSTAIN_BAD_PRICE_LIST'],
    [[line('ITEM_0', 1)], { ...c, items: { ITEM_0: { ...c.items.ITEM_0, labour_cents: -5n } } }, 'ABSTAIN_BAD_PRICE_LIST', 0]];
  for (const [lines, k, status, index] of cases) {
    const r = P.quote(lines, k, { notes: ['x'] });
    assert.equal(r.status, status);
    assert.equal(r.line_index, index);
    assert.deepEqual(Object.keys(r).filter((key) => /cents|lines|batches/.test(key)), []);
    const e = P.explain(r, k);
    assert.ok(e.title && e.detail && !/undefined|null|ABSTAIN|_q\b/.test(e.title + e.detail), JSON.stringify(e));
  }
});

test('rounding modes and notes', () => {
  const lines = [line('ITEM_0', '1.0005')];
  const r = P.quote(lines, card({ rounding: 'ceil_dollar', tax_rate: '0.13' }), { notes: ['Subject to site visit'] });
  assert.deepEqual([r.status, r.subtotal_cents, r.tax_cents, r.rounding_cents, r.total_cents],
    ['VERIFIED_QUOTE_WITH_CONDITIONS', 1001n, 130n, 69n, 1200n]);
  assert.equal(P.quote(lines, card({ rounding: 'ceil_cent' }), {}).total_cents, 1001n);
});

test('JSON price lists are read strictly', () => {
  const swap = (a, b) => { assert.ok(SAMPLE.includes(a), a); return SAMPLE.replace(a, b); };
  refuses(swap('"0.13"', '0.13'), 'a.json', /tax_rate.*0\.13.*quotes/);
  refuses(swap('21000', '21000.0'), 'a.json', /Item 1, material_cents/);
  refuses(swap('21000', '21e3'), 'a.json', /21e3/);
  refuses(swap('21000', '"210.00"'), 'a.json', /Item 1 \(CONC_FOOTING_M3\), material_cents.*cents/);
  refuses(swap('21000', '-1'), 'a.json', /negative/);
  refuses(swap('"material_cents": 21000,', '"material_cents": 21000, "material_cents": 1,'), 'a.json', /twice/);
  refuses(swap('"order_multiple": "0.25"', '"order_multipel": "0.25"'), 'a.json', /order_multipel/);
  refuses(swap('CONC_SLAB_M3', 'CONC_FOOTING_M3'), 'a.json', /already in the list/);
  refuses(swap('"unit": "m3"', '"unit": "yards"'), 'a.json', /unit.*yards/);
  refuses('{"schema_version": "2.0"}', 'a.json', /version 1\.0/);
  refuses('{"schema_version": 1.0}', 'a.json', /schema_version/);
  refuses('['.repeat(50) + ']'.repeat(50), 'a.json', /nested/);
  refuses('{', 'a.json', /not readable/);
  // Above 2^53 a price must not lose its last digit.
  assert.equal(P.parseCard(swap('21000', '9007199254740993'), 'a.json').card.items.CONC_FOOTING_M3.material_cents, 9007199254740993n);
  assert.deepEqual(P.parseCard(swap('"tax_rate": "0.13",', ''), 'a.json').needs, ['tax_rate']);
});

test('CSV price lists, the way spreadsheets write them', () => {
  const { card: c, needs } = P.parseCard('\ufeff' + HEAD + '100,1/2" drywall,EA,"$1,200.50",$ 3,0,0.1,,1\r\n,,,,,,,,\r\n' +
    '# note,,,,,,,,\r\n\r\nAB,"Tape, 2""",ea,1,0,0,0,0,\r\n20,Last,ea,1,0,0,0,0,0', 'yard.csv');
  assert.deepEqual(needs, ['tax_rate']);
  assert.equal(c.tax_rate, null);
  assert.equal(c.source, 'yard.csv');
  assert.deepEqual(P.list(c).map((i) => i.code), ['100', 'AB', '20']);
  assert.deepEqual(plain(c.items['100']), { code: '100', description: '1/2" drywall', unit: 'ea', material_cents: '120050',
    labour_cents: '300', equipment_cents: '0', waste_factor: '1/10', min_billable_qty: '0', order_multiple: '1' });
  assert.equal(c.items.AB.description, 'Tape, 2"');

  const row = (r) => HEAD + r + '\n';
  refuses(row('AB,Tape,ea,1,200.50,0,0,0,0,1'), 'a.csv', /Row 2 \(AB\).*more cells.*"1,200\.50"/);
  refuses(row('AB,Tape,ea,1,0,0,0'), 'a.csv', /7 cells.*9 columns/);
  refuses(row('AB,Tape,ea,,0,0,0,0,0'), 'a.csv', /material_dollars is blank/);
  refuses(row('AB,Tape,ea,1.234,0,0,0,0,0'), 'a.csv', /material_dollars is "1\.234"/);
  refuses(row('AB,Tape,ea,0,0,0,0,0,0'), 'a.csv', /no price/);
  refuses(row('ab,Tape,ea,1,0,0,0,0,0'), 'a.csv', /capital/);
  refuses(row(',Tape,ea,1,0,0,0,0,0'), 'a.csv', /no code/);
  refuses(row('AB,Tape,ea,1,0,0,5,0,0'), 'a.csv', /waste_factor.*0\.05/);
  refuses(row('AB,"Tape,ea,1,0,0,5,0,0'), 'a.csv', /never closed/);
  refuses(row('AB,m\ufffd,ea,1,0,0,0,0,0'), 'a.csv', /CSV UTF-8/);
  refuses(HEAD, 'a.csv', /no items/);
  refuses(HEAD.replace(/,/g, ';'), 'a.csv', /semicolons.*comma/i);
  refuses(HEAD.replace(/,/g, '\t'), 'a.csv', /tabs/);
  refuses('sep=,\n' + HEAD, 'a.csv', /first line/);
  refuses(HEAD.replace('order_multiple', 'Order Multiple') + 'AB,Tape,ea,1,0,0,0,0,0', 'a.csv', /Rename.*order_multiple/);
  refuses(HEAD.replace('waste_factor,', ''), 'a.csv', /missing the column waste_factor/);
  refuses('PK\u0003\u0004', 'prices.xlsx', /spreadsheet/);
  refuses('', 'a.csv', /empty/);
});

test('the app reads what a person plainly meant', () => {
  const loose = (text) => P.parseCard(text, 'yard.csv', true);
  const got = loose('Code,Description,Unit,Material Dollars,Labor,Equipment_Dollars,Waste,Min Billable Qty,Order Multiple\r\n' +
    'dry wall 4x8,Board,Each,18.50,,$ -,5%,"1,000",1\r\nTAPE,Tape,Sq. Ft,2,1,0,0.05,,\r\n');
  assert.deepEqual(plain(got.card.items.DRY_WALL_4X8), { code: 'DRY_WALL_4X8', description: 'Board', unit: 'ea', material_cents: '1850', labour_cents: '0',
    equipment_cents: '0', waste_factor: '1/20', min_billable_qty: '1000', order_multiple: '1' });
  assert.equal(got.card.items.TAPE.unit, 'sqft');
  const short = loose('code,description,unit,price\nAB,Tape,roll,4\nCD,Glue,ea,5\n');
  assert.deepEqual(short.filled, ['labour_dollars', 'equipment_dollars', 'waste_factor', 'min_billable_qty']);
  assert.equal(plain(short.card.items.AB.material_cents), '400');
  // A missing price is never free, and an odd row is still a fault.
  const says = (text, pattern) => assert.throws(() => loose(text), pattern);
  says(HEAD + 'AB,Tape,ea,,1,0,0,0,0', /material_dollars is blank/);
  says(HEAD + 'AB,Tape,ea,1,0,0,5,0,0', /waste_factor/);
  says(HEAD + 'AB,Tape,ea,"12,50",0,0,0,0,0', /12,50/);
  says(HEAD + 'AB,Tape,barrow,1,0,0,0,0,0', /barrow/);
  says(HEAD + 'A B,Tape,ea,1,0,0,0,0,0\nA_B,Tape,ea,1,0,0,0,0,0', /already in the list/);
  says('code,description,unit,price\nAB,Tape,ea,4\nCD,Glue,5\n', /Row 3 \(CD\) has 3 cells but there are 4 columns/);
  says('code,description,unit,price\nAB,Tape,ea,1,200.50\n', /more cells/);
  says('code,description,unit\nAB,Tape,ea\n', /missing the column material_dollars/);
});

test('lists as other people lay them out', () => {
  const loose = (text) => P.parseCard(text, 'yard.csv', true).card, codes = (c) => Object.keys(c.items).join();
  assert.equal(codes(loose(HEAD + 'AB,Tape,ea,1,,,,,\r\n,,,,,,,,\r\nCD,Glue,ea,1,0,0,0,0,0\r\n,,,,,,,,\r\n')), 'AB,CD', 'a gap between groups');
  assert.equal(codes(loose('code,description,unit,price\nAB,Tape,ea,4\n,,,\nCD,Glue,ea,5\n')), 'AB,CD');
  assert.throws(() => loose('code,description,unit,price\nAB,Tape,ea,4\n,,,5\n'), /has a price but no code/);
  const named = loose('Code,Material,Unit,Price\nTILE,Tile,ea,12.50\n').items.TILE;
  assert.deepEqual([named.description, String(named.material_cents)], ['Tile', '1250']);
  assert.equal(String(loose('Code,Description,Unit,Material\nTILE,Tile,ea,12.50\n').items.TILE.material_cents), '1250');
  assert.throws(() => loose('Code,Description,Unit,Price,Material\nTILE,Tile,ea,12.50,1\n'), /"Price" and "Material" both read as/);
  // Nothing goes missing without a word, and no comma is taken for another.
  assert.throws(() => loose(HEAD + '#4 REBAR,No 4 bar,ea,9,0,0,0,0,0\nTIE,Tie wire,ea,3,0,0,0,0,0'), /Row 2 has the code "#4 REBAR".*read as a note.*NO_4 REBAR/);
  assert.equal(codes(loose(HEAD + '# my yard,,,,,,,,\nTIE,Tie wire,ea,3,0,0,0,0,0')), 'TIE');
  assert.throws(() => loose('Code,Description,Unit,Price,Order multiple\nREBAR,Rebar,kg,"0,950",1\n'), /0,950/);
  assert.throws(() => loose('Code,Description,Unit,Price,Order multiple\nREBAR,Rebar,kg,9.50,"0,250"\n'), /0,250/);
  assert.throws(() => loose('Code,Description,Unit,Price,Labour\nTILE,Tile,ea,12,50,\n'), /more cells/);
  for (const [head, row] of [['Code;Description;Unit;Price', 'A;B;ea;12,50'], ['SKU;Name;Unit;Price', 'A;B;ea;12,50']]) assert.throws(() => loose(head + '\n' + row), /separated by semicolons.*Do not swap/);
});

test('every bad row is named at once', () => {
  assert.throws(() => P.parseCard(HEAD + 'AB,Tape,ea,,0,0,0,0,0\nCD,Glue,ea,1,0,0,0,0,0\nEF,,ea,1,0,0,0,0,0\n', 'a.csv'), (e) => /Row 2 \(AB\)/.test(e.message) && /Row 4 \(EF\)/.test(e.message));
  assert.throws(() => P.parseCard(HEAD + Array.from({ length: 30 }, (_, i) => `AB${i},Tape,ea,,0,0,0,0,0`).join('\n'), 'a.csv'), /and 22 more rows/);
});

test('a description cannot run as a formula in a spreadsheet, and comes back as it was', () => {
  const c = P.parseCard(HEAD + 'AB,x,ea,1,0,0,0,0,0', 'a.csv').card;
  for (const words of ['=1+1', '+A1', '-10M bar', '@x', "'quoted", '=HYPERLINK("http://x","y")']) {
    c.items.AB.description = words;
    const out = P.cardToCsv(c);
    assert.ok(!/(^|,)"?[=+@-]/m.test(out), out);
    assert.equal(P.parseCard(out, 'a.csv').card.items.AB.description, words);
  }
});

test('amounts too long to add up are refused at once', () => {
  const c = card({}, [{}, {}]), started = Date.now();
  const lines = Array.from({ length: 1000 }, (_, i) => ({ ...line('ITEM_' + (i % 2), 1, 'B' + i % 7), qty: X.q(1n, 10n ** 29n + BigInt(2 * i + 1)) }));
  const r = P.quote(lines, c, {});
  assert.equal(r.status, 'ABSTAIN_UNWORKABLE');
  assert.ok(P.explain(r, c).detail);
  assert.ok(Date.now() - started < 3000);
});

test('Excel leaves off blank last columns 16 rows at a time', () => {
  // 40 lines with the header. Lines 17 to 32 have no pack size and no note.
  const file = (short) => HEAD.replace('\r\n', ',notes\r\n') + Array.from({ length: 39 }, (_, i) =>
    'I' + (i + 2) + ',Tape,ea,1,0,0,0.05,2' + (short(i + 2) ? '' : ',4,') + '\r\n').join('');
  const { card: c } = P.parseCard(file((n) => n > 16 && n <= 32), 'a.csv');
  assert.equal(P.list(c).length, 39);
  assert.deepEqual(plain([c.items.I16.order_multiple, c.items.I17.order_multiple, c.items.I17.min_billable_qty]), ['4', '0', '2']);
  // One short row is a lost cell, and a shifted price must not get through.
  refuses(file((n) => n === 20), 'a.csv', /Row 20 \(I20\) has 8 cells/);
  refuses(file((n) => n <= 16), 'a.csv', /Row 2 \(I2\) has 8 cells/);
});

test('number formats a spreadsheet writes out', () => {
  const row = (r) => HEAD + r + '\r\n';
  const hint = /General format/;
  refuses(row('AB,Tape,ea," $1,200.50 "," $-   ",0,0,0,0'), 'a.csv', hint);
  refuses(row('AB,Tape,ea,1, -   ,0,0,0,0'), 'a.csv', hint);
  refuses(row('AB,Tape,ea,1,0,0,5%,0,0'), 'a.csv', hint);
  refuses(row('AB,Tape,ea,1,0,0,0,0,"1,000"'), 'a.csv', hint);
  refuses(HEAD.replace('order_multiple', 'OrderMultiple') + 'AB,Tape,ea,1,0,0,0,0,1', 'a.csv', /Rename.*order_multiple/);
});

test('whatever the editor accepts can be saved and opened again', () => {
  const raw = { code: 'AB', description: 'Tape', unit: 'ea', material_dollars: '1', labour_dollars: '0', equipment_dollars: '0' };
  // Text copied out of a PDF often brings one of these along.
  for (const bad of ['1/2\ufffd drywall', 'a\0b', 'a\ufeffb', 'a\ud800']) {
    assert.equal(P.checkItem({ ...raw, description: bad }).field, 'description', JSON.stringify(bad));
  }
  assert.equal(P.checkItem({ ...raw, material_dollars: '9'.repeat(30) }).field, 'material_dollars');
  for (const over of [{ description: 'Emoji \ud83d\ude00, "x"\nand 1/2"' }, { material_dollars: '9'.repeat(28) }]) {
    const { item } = P.checkItem({ ...raw, ...over }), c = { ...card(), items: { AB: item }, order: ['AB'] };
    for (const [text, name] of [[P.serializeCard(c), 'a.json'], [P.cardToCsv(c), 'a.csv']]) {
      assert.deepEqual(P.parseCard(text, name).card.items, c.items);
    }
  }
  assert.equal(P.parseCard(HEAD + 'AB,Tape,ea,1,0,0,0,0,0', 'pr\ufffdce.csv').card.source, 'prce.csv');
});

test('saving and reading back', () => {
  const c = P.parseCard(SAMPLE, 'price-list.json').card;
  assert.deepEqual(P.parseCard(P.serializeCard(c), 'x.json').card, c);
  const back = P.parseCard(P.cardToCsv(c), 'mine.csv').card;
  assert.deepEqual(back.items, c.items);
  assert.ok(P.isSample(back), 'a sample stays marked after a trip through a spreadsheet');
  assert.match(P.serializeCard(back), /"tax_rate": null/);
  assert.deepEqual(P.parseCard(P.serializeCard(back), 'x.json').needs, ['tax_rate']);
});

test('sample price list', () => {
  const { card: c, needs } = P.parseCard(SAMPLE, 'price-list.json');
  assert.deepEqual(needs, []);
  assert.ok(P.isSample(c) && !P.isSample(card()));
  assert.deepEqual(P.list(c).map((i) => i.code).sort(), ['BASEBOARD_LF', 'COMPOUND_PAIL', 'CONC_FOOTING_M3', 'CONC_SLAB_M3',
    'DOOR_INT_EA', 'DRYWALL_4X8', 'INSUL_R20_BAG', 'PLATE_2X4_LF', 'POLY_6MIL_ROLL', 'REBAR_10M_KG', 'SHEATH_OSB_4X8',
    'STUD_2X4X8', 'SUBFLOOR_4X8', 'WINDOW_EA']);
  assert.ok(P.list(P.forBasis(c, 'material')).every((i) => P.unitRate(i) > 0n && i.labour_cents === 0n));
  assert.ok(P.list(c).every((i) => i.labour_cents > 0n), 'the original is untouched');
});

test('the item editor', () => {
  const raw = { code: ' tape-1 ', description: 'Tape', unit: 'EA', material_dollars: '$1,000.5', labour_dollars: '0',
    equipment_dollars: '0', waste_percent: '7.5%', min_billable_qty: '', order_multiple: '1' };
  const { item } = P.checkItem(raw);
  assert.deepEqual(plain(item), { code: 'TAPE-1', description: 'Tape', unit: 'ea', material_cents: '100050', labour_cents: '0',
    equipment_cents: '0', waste_factor: '3/40', min_billable_qty: '0', order_multiple: '1' });
  assert.deepEqual(P.checkItem(P.rawItem(item)), { item });
  for (const [k, v] of [['code', 'a b'], ['code', ''], ['description', ' '], ['unit', 'box'], ['material_dollars', ''],
    ['labour_dollars', '-1'], ['waste_percent', '101'], ['waste_percent', '0.05'], ['min_billable_qty', 'x'], ['order_multiple', '-1']]) {
    const r = P.checkItem({ ...raw, [k]: v });
    assert.equal(r.field, k, v);
    assert.ok(r.error && !r.item);
  }
  assert.equal(P.checkItem({ ...raw, material_dollars: '0' }).field, 'material_dollars');
});

test('job rates as typed', () => {
  const c = card({ tax_rate: undefined });
  const { card: set } = P.withRates(c, { tax: '14.975', overhead: '10%', profit: '0', mobilization: '$350', currency: 'usd' });
  assert.deepEqual(plain([set.tax_rate, set.overhead_rate, set.profit_rate, set.mobilization_cents, set.currency]),
    ['599/4000', '1/10', '0', '35000', 'USD']);
  assert.equal(c.tax_rate, null);
  assert.equal(P.withRates(c, { tax: '0' }).card.tax_rate[0], 0n);
  for (const [k, v] of [['tax', ''], ['tax', '0.13'], ['tax', '101'], ['overhead', '201'], ['profit', '-1'], ['mobilization', ''],
    ['currency', 'dollars']]) assert.equal(P.withRates(c, { [k]: v }).field, k, v);
});

test('the units of a US price list, and amounts below one', () => {
  const got = P.parseCard('code,description,unit,price,waste\nASPH,Hot mix,TON,110,.05\nSOD,Sod,SY,.85,\nBASE,Base,sq yd,$.50,\n', 'us.csv', true).card.items;
  assert.deepEqual(['ASPH', 'SOD', 'BASE'].map((c) => got[c].unit), ['ton', 'sqyd', 'sqyd']);
  assert.deepEqual(['ASPH', 'SOD', 'BASE'].map((c) => got[c].material_cents), [11000n, 85n, 50n]);
  assert.equal(X.str(got.ASPH.waste_factor), '1/20');
  assert.throws(() => P.parseCard('code,description,unit,price\nAB,Tile,ea,\n', 'a.csv', true), /is blank\. Type the price, or 0 if only/);
  assert.throws(() => P.parseCard('code,description,unit,price\nAB,Tile,ea,.\n', 'a.csv', true), /dollars and cents/);
});
