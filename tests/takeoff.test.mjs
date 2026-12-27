// Tracing, scales, recipes and project files: node --test tests/takeoff.test.mjs
// Uses build/qe on the two sample drawings when it has been built, else web/qe.wasm.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { existsSync, readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const X = require('../web/exact.js');
const T = require('../web/takeoff.js');
const at = (p) => fileURLToPath(new URL('../' + p, import.meta.url));
const s = (a) => (a === null || a === undefined ? a : X.str(a));
const L = (t) => X.parseLength(t);

function rng(seed) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const reports = {};
function report(file, page) {
  const key = file + page;
  if (reports[key]) return reports[key];
  if (existsSync(at('build/qe'))) {
    const p = spawnSync(at('build/qe'), ['takeoff', at('web/samples/' + file), '--page', String(page)], { maxBuffer: 1e8 });
    return (reports[key] = JSON.parse(p.stdout));
  }
  const x = new WebAssembly.Instance(new WebAssembly.Module(readFileSync(at('web/qe.wasm')))).exports;
  const pdf = readFileSync(at('web/samples/' + file)), ptr = x.qe_alloc(pdf.length);
  new Uint8Array(x.memory.buffer, ptr, pdf.length).set(pdf);
  x.qe_open(ptr, pdf.length);
  x.qe_takeoff(page, 0.62);
  return (reports[key] = JSON.parse(new TextDecoder().decode(new Uint8Array(x.memory.buffer, x.qe_result(), x.qe_result_len()))));
}
const cottage = () => report('cottage.pdf', 0);
const cottageSources = () => T.sources([{ page: 0, name: 'Sheet 1', report: cottage(), scale: null, groups: [] }]);

const quarter = T.printedScale('1/4" = 1\'-0"');
const box = (x, y, w, h, minus = false) => ({ pts: [[x, y], [x + w, y], [x + w, y + h], [x, y + h]], minus });
const area = (...shapes) => ({ id: 'g', name: 'Slab', kind: 'area', shapes });
const run = (...pts) => ({ pts, minus: false });
const length = (...shapes) => ({ id: 'g', name: 'Pipe', kind: 'length', shapes });

/* ---- Scale */

test('printed scales are read as written', () => {
  const ratio = { '1/4" = 1\'-0"': 48, '1/4"=1\'': 48, 'SCALE: 1/8" = 1\'-0"': 96, '3/32"=1\'-0"': 128, '1 1/2" = 1\'-0"': 8, '1" = 20\'': 240, '1" = 20\'-0"': 240,
    '\u00bc\u201d = 1\u2019-0\u201d': 48, '1\u00bd" = 1\'-0"': 8, '1:50': 50, 'Scale 1 : 100': 100, '1:1,250': 1250, '1:50 @ A1': 50, '1:75': 75, '1 cm = 1 m': 100, '1/4" = 1\' - 0"': 48 };
  for (const [text, want] of Object.entries(ratio)) {
    const got = T.printedScale(text);
    assert.ok(got, text);
    assert.ok(Math.abs(got.inchesPerPoint * 72 - want) < 1e-9, text);
    assert.deepEqual([got.how, got.check], ['printed', null]);
    assert.ok(Math.abs(T.printedScale(got.label).inchesPerPoint - got.inchesPerPoint) < 1e-12, 'label reads back: ' + got.label);
  }
  for (const bad of ['', '1/4', '1/4"', '1:0', '50:1', '1\'-0" = 1/4"', '1:50000', 'NTS', 'AS NOTED', '1:50:20', '1/4 = 1', '1/0" = 1\'', '0" = 1\'', 'x', null, 48]) assert.equal(T.printedScale(bad), null, String(bad));
  for (const label of T.SCALES) assert.equal(T.printedScale(label).label, label);
});

test('a scale never applies UserUnit, which the points already carry', () => {
  assert.equal(T.printedScale('1:50', 2).inchesPerPoint, T.printedScale('1:50').inchesPerPoint);
});

test('a scale from a known dimension, and its check', () => {
  const m = T.measuredScale([100, 100], [280, 100], L("10'"));
  assert.ok(Math.abs(m.inchesPerPoint - 120 / 180) < 1e-12);
  assert.equal(T.measuredScale([0, 0], [35, 0], L("10'")), null, 'too short');
  assert.equal(T.measuredScale([0, 0], [100, 0], X.ZERO), null);
  assert.equal(T.measuredScale([0, NaN], [100, 0], L("10'")), null);
  const good = T.checkScale(m, [0, 0], [0, 361], L("20'"));
  assert.equal(good.check.ok, true);
  assert.equal(m.check, null, 'the original is left alone');
  const off = T.checkScale(m, [0, 0], [0, 366], L("20'"));
  assert.equal(off.check.ok, false);
  assert.match(off.check.label, /1\.7% too long/);
  /* Tracing the same dimension again would always agree. */
  assert.match(T.checkScale(m, [280, 101], [100, 100], L("10'")).check.label, /different one/);
  assert.equal(T.checkScale(m, [0, 0], [10, 0], L('6"')).check.ok, false);
  const half = T.checkScale(quarter, [0, 0], [90, 0], L("10'"));
  assert.match(half.check.label, /half size/);
  assert.match(T.measure(area(box(0, 0, 100, 100)), half).problem, /failed its check/);
  assert.equal(T.measure({ kind: 'count', shapes: [run([1, 1])] }, half).value[0], 1n, 'counting needs no scale');
});

test('scales found in the lettering', () => {
  const t = (str, x = 0, y = 0) => ({ str, x, y });
  const labels = (...items) => T.findScales(items).map((f) => f.label);
  assert.deepEqual(labels(t('SCALE: 1/4" = 1\'-0"'), t('1/4"=1\'-0"', 5, 9), t('DETAIL 3  1 1/2" = 1\'-0"')), ['1/4" = 1\'-0"', '1 1/2" = 1\'-0"']);
  assert.deepEqual(labels(t('3 1/4" = 1\'-0"')), ['1/4" = 1\'-0"'], 'a detail number is not part of the scale');
  assert.deepEqual(labels(t('1:50 @ A1 / 1:100 @ A3')), ['1:50 @ A1', '1:100 @ A3']);
  assert.deepEqual(labels(t('RAMP SLOPE 1:20'), t('11:30'), t('1:37'), t('1/4" = 1\'-6"'), t('5/8" GWB'), t('MEETING 1:30')), []);
  assert.deepEqual(labels(t('SCALE'), t('1/8"', 10), t('=', 20), t('1\'-0"', 30)), ['1/8" = 1\'-0"']);
  assert.deepEqual(labels(t('1'), t(':', 5), t('100', 9)), ['1:100']);
  assert.deepEqual(labels(t('1/8"', 0, 0), t('=', 40, 80), t('1\'-0"', 90, 160)), [], 'pieces from different places');
  const nts = T.findScales([t('N.T.S.'), t('1:20')]);
  assert.deepEqual(nts.map((f) => [f.nts, !!f.scale]), [[false, true], [true, false]]);
  for (const f of T.findScales([t('SCALE 1:50 @ A1'), t('1" = 20\'')])) assert.ok(T.printedScale(f.label));
  assert.deepEqual(T.findScales([]), []);
  const many = Array.from({ length: 20000 }, (_, i) => t(['1/2"', 'x', "12'-6\"", '1', '24', '='][i % 6], i, i % 700));
  const t0 = performance.now();
  T.findScales(many);
  assert.ok(performance.now() - t0 < 1500);
});

test('an accepted sheet brings its own scale', () => {
  const scale = T.sheetScale(cottage());
  assert.ok(Math.abs(scale.inchesPerPoint - 48 / 72) < 1e-5);
  assert.deepEqual([scale.how, scale.label, scale.check.ok], ['sheet', '1/4" = 1\'-0"', true]);
  assert.equal(T.sheetScale(report('drawing-set.pdf', 2)), null);
  assert.equal(T.sheetScale(null), null);
});

/* ---- Shapes */

test('lengths, areas and counts', () => {
  /* At a quarter inch a point is two thirds of an inch: 18 points to the foot. */
  assert.equal(s(T.measure(area(box(10, 10, 180, 90)), quarter).value), String(120 * 60));
  assert.equal(s(T.measure(area(box(0, 0, 180, 180), box(18, 18, 36, 36, true)), quarter).value), String(14400 - 576));
  assert.equal(s(T.measure(length(run([0, 0], [180, 0], [180, 90]), run([300, 0], [300, 18])), quarter).value), '192');
  assert.equal(s(T.measureShape('area', box(0, 0, 18, 18, true), quarter).value), '144');
  assert.equal(s(T.measure({ kind: 'count', shapes: [run([5, 5], [50, 5]), run([50.4, 5.3], [90, 5])] }, null).value), '3', 'a double click is one mark');
});

test('area does not depend on where the trace starts, which way it goes or where it is', () => {
  const r = rng(7);
  for (let n = 0; n < 400; n++) {
    /* A star-shaped outline never crosses itself. */
    const k = 3 + Math.floor(r() * 12), cx = r() * 900, cy = r() * 900;
    const pts = Array.from({ length: k }, (_, i) => {
      const a = (i + 0.8 * r()) / k * 2 * Math.PI, d = 60 + r() * 300;
      return [cx + d * Math.cos(a), cy + d * Math.sin(a)];
    });
    const first = T.measureShape('area', run(...pts), quarter);
    if (first.problem) { assert.ok(k < 5, first.problem); continue; }
    const turn = Math.floor(r() * k), moved = pts.slice(turn).concat(pts.slice(0, turn));
    if (n % 2) moved.reverse();
    assert.equal(s(T.measureShape('area', run(...moved), quarter).value), s(first.value));
    const dx = r() * 500 - 250, dy = r() * 500 - 250;
    const there = T.measureShape('area', run(...pts.map((p) => [p[0] + dx, p[1] + dy])), quarter).value;
    assert.ok(Math.abs(Number(there[0] - first.value[0])) <= 1);
    /* Twice the scale is twice the length and four times the area. */
    const twice = { ...quarter, inchesPerPoint: 2 * quarter.inchesPerPoint };
    assert.ok(Math.abs(Number(T.measureShape('area', run(...pts), twice).value[0]) - 4 * Number(first.value[0])) <= 3);
    const one = T.measureShape('length', run(...pts), quarter).value, two = T.measureShape('length', run(...pts), twice).value;
    assert.ok(Math.abs(Number(two[0]) / Number(two[1]) - 2 * Number(one[0]) / Number(one[1])) <= 3 / 32 + 1e-9);
    assert.equal(s(T.measureShape('length', run(...pts.slice().reverse()), quarter).value), s(one));
    /* And the area itself, against a count of random dots. */
    if (n < 25) {
      let dots = 0;
      for (let i = 0; i < 40000; i++) {
        const x = cx - 360 + 720 * r(), y = cy - 360 + 720 * r();
        let hit = false;
        for (let a = 0, b = k - 1; a < k; b = a++) if ((pts[a][1] > y) !== (pts[b][1] > y) && x < (pts[b][0] - pts[a][0]) * (y - pts[a][1]) / (pts[b][1] - pts[a][1]) + pts[a][0]) hit = !hit;
        if (hit) dots++;
      }
      const want = dots / 40000 * 720 * 720 * quarter.inchesPerPoint ** 2;
      assert.ok(Math.abs(Number(first.value[0]) - want) < 0.03 * 720 * 720 * quarter.inchesPerPoint ** 2, `${first.value[0]} against ${want}`);
    }
  }
});

test('shapes that would give a believable wrong amount give none', () => {
  const no = (group, words, scale = quarter) => {
    const r = T.measure(group, scale);
    assert.equal(r.value, null, String(words));
    assert.match(r.problem, words);
  };
  no(area(run([0, 0], [100, 100], [100, 0], [0, 100])), /crosses/);
  no(area(run([0, 0], [100, 0], [100, 100], [50, 0], [0, 100])), /crosses or touches/);
  no(area(run([0, 0], [100, 0])), /three corners/);
  no(area(run([0, 0], [100, 0], [100, 0], [0, 0])), /three corners/);
  no(area(run([0, 0], [50, 0], [100, 0])), /no area|crosses/);
  no(area(box(0, 0, 100, 100), box(0, 0, 100, 100)), /overlap/);
  no(area(box(0, 0, 100, 100), box(80, 50, 100, 100)), /overlap/);
  no(area(box(0, 0, 100, 100), box(20, 20, 10, 10)), /overlap/);
  no(area(box(0, 0, 100, 100), box(80, 20, 60, 20, true)), /reaches outside/);
  no(area(box(0, 0, 100, 100), box(200, 20, 60, 20, true)), /reaches outside/);
  no(area(box(0, 0, 100, 100), box(20, 20, 40, 40, true), box(30, 30, 40, 40, true)), /cut-outs overlap/);
  no(area(box(0, 0, 100, 100), box(0, 0, 100, 100, true)), /whole area/);
  no(area(box(0, 0, 100, 100, true)), /only a cut-out/);
  no(length(run([0, 0], [100, 0]), run([20, 0.3], [70, 0.3])), /count twice/);
  no(length(run([0, 0], [100, 0], [40, 0])), /goes over itself/);
  no(length({ pts: [[0, 0], [100, 0]], minus: true }), /Only an area/);
  no(length(run([5, 5])), /two ends/);
  no(length(run([5, 5], [5, 5])), /two ends/);
  no(length(run([0, 0], [NaN, 1])), /could not be read/);
  no(area({ pts: null }), /could not be read/);
  no(area(), /Nothing is traced/);
  no({ kind: 'volume', shapes: [] }, /could not be read/);
  no(null, /could not be read/);
  no(area(box(0, 0, 10, 10)), /Set the scale/, null);
  no(length(run([0, 0], [9, 9])), /Set the scale/, { inchesPerPoint: 0 });
  no({ kind: 'count', shapes: [] }, /Nothing is traced/);
});

test('careful tracing is not refused', () => {
  const ok = (g) => assert.equal(T.measure(g, quarter).problem, null);
  ok(area(box(0, 0, 100, 100), box(100, 0, 50, 100)));                 // rooms sharing a wall line
  ok(area(box(0, 0, 100, 100), box(99, 0, 50, 100)));                  // clicked a pixel over
  ok(area(box(0, 0, 100, 100), box(0, 0, 40, 40, true)));              // a cut-out in the corner
  ok(area(box(0, 0, 100, 100), box(-1, 30, 40, 40, true)));
  ok(area(box(0, 0, 100, 100), box(100, 0, 100, 100), box(80, 20, 40, 40, true)));  // a hole across two rooms
  ok(area(run([0, 0], [100, 0], [100, 100], [0, 100], [0, 100.2], [0, 0])));        // double click at the end
  ok(length(run([0, 0], [100, 0], [100, 100], [0, 100], [0, 0])));     // all the way round
  ok(length(run([0, 0], [100, 0]), run([98, 0], [200, 0]), run([50, 0], [50, 90]), run([0, 9], [100, 9])));
  const arc = Array.from({ length: 200 }, (_, i) => [300 + 100 * Math.cos(i / 40), 300 + 100 * Math.sin(i / 40)]);
  ok(length(run(...arc.slice(0, 180))));
});

test('traced rooms agree with the rooms the engine proved', () => {
  const r = cottage(), scale = T.sheetScale(r);
  const rooms = r.takeoff.rooms.map((room) => run(...room.corners.map((c) => [r.grid.x.pt[c[0]], r.grid.y.pt[c[1]]])));
  const got = Number(T.measure(area(...rooms), scale).value[0]);
  assert.ok(Math.abs(got / Number(r.takeoff.area) - 1) < 1e-4, String(got));
});

/* ---- Snapping */

test('snapping finds line ends and crossings', () => {
  const lines = Float32Array.from([0, 0, 100, 0, 1, 50, -50, 50, 50, 1, 200, 200, 300, 200, 1, 10, 10, 10, 10, 1, NaN, 0, 1, 1, 1]);
  const snap = T.makeSnapper(lines);
  assert.deepEqual(snap.near(1, 1, 5), [0, 0]);
  assert.deepEqual(snap.near(52, 2, 5), [50, 0]);
  assert.equal(snap.near(25, 0, 5), null, 'the middle of a line is nothing special');
  assert.equal(snap.near(52, 9, 5), null);
  assert.equal(snap.near(NaN, 0, 5), null);
  assert.equal(T.makeSnapper(new Float32Array(0)).near(0, 0, 9), null);
});

test('snapping agrees with checking every line', () => {
  const r = rng(3), n = 220, d = new Float32Array(n * 5);
  for (let i = 0; i < n; i++) {
    const x = r() * 300, y = r() * 300, a = r() * 7, l = r() < 0.2 ? 300 : 30 * r();
    d.set([x, y, i % 3 ? x + l * Math.cos(a) : x + l, i % 3 ? y + l * Math.sin(a) : y, 1], 5 * i);
  }
  const spots = [];
  for (let i = 0; i < n; i++) {
    const p = d.subarray(5 * i, 5 * i + 4), ux = p[2] - p[0], uy = p[3] - p[1];
    spots.push([p[0], p[1]], [p[2], p[3]]);
    for (let j = 0; j < i; j++) {
      const q = d.subarray(5 * j, 5 * j + 4), vx = q[2] - q[0], vy = q[3] - q[1], det = ux * vy - uy * vx;
      if (Math.abs(det) < 0.02 * Math.hypot(ux, uy) * Math.hypot(vx, vy)) continue;
      const t = ((q[0] - p[0]) * vy - (q[1] - p[1]) * vx) / det, u = ((q[0] - p[0]) * uy - (q[1] - p[1]) * ux) / det;
      if (t >= 0 && t <= 1 && u >= 0 && u <= 1) spots.push([p[0] + t * ux, p[1] + t * uy]);
    }
  }
  const snap = T.makeSnapper(d);
  for (let k = 0; k < 3000; k++) {
    const x = r() * 320 - 10, y = r() * 320 - 10, radius = 1 + r() * 12;
    const best = Math.min(...spots.map((p) => Math.hypot(p[0] - x, p[1] - y))), hit = snap.near(x, y, radius);
    if (Math.abs(best - radius) < 1e-3) continue;
    if (best > radius) assert.equal(hit, null);
    else assert.ok(hit && Math.abs(Math.hypot(hit[0] - x, hit[1] - y) - best) < 1e-3, `${hit} ${best}`);
  }
});

test('snapping stays quick on a very heavy sheet', () => {
  const r = rng(9), n = 300000, d = new Float32Array(n * 5);
  for (let i = 0; i < n; i++) {
    const x = r() * 3000, y = r() * 2000, a = r() * 7, l = i % 10 ? 12 * r() : 300 * r();
    d.set([x, y, x + l * Math.cos(a), y + l * Math.sin(a), 1], 5 * i);
  }
  let t0 = performance.now();
  const snap = T.makeSnapper(d), build = performance.now() - t0;
  t0 = performance.now();
  for (let k = 0; k < 500; k++) snap.near(r() * 3000, r() * 2000, 10);
  const query = (performance.now() - t0) / 500;
  /* Loose limits: a busy machine must not fail the build. */
  assert.ok(build < 1500, `built in ${build.toFixed(0)} ms`);
  assert.ok(query < 5, `${query.toFixed(2)} ms each`);
});

test('straight lines', () => {
  assert.deepEqual(T.ortho([10, 10], [100, 14]), [100, 10]);
  assert.deepEqual(T.ortho([10, 10], [12, -80]), [10, -80]);
  assert.deepEqual(T.ortho([0, 0], [50, 40]), [45, 45]);
  assert.deepEqual(T.ortho([0, 0], [-50, 40]), [-45, 45]);
  assert.deepEqual(T.ortho([0, 0], [-40, -50]), [-45, -45]);
  assert.deepEqual(T.ortho([3, 4], [3, 4]), [3, 4]);
});

/* ---- Amounts */

test('what a verified sheet offers', () => {
  const all = Object.fromEntries(cottageSources().map((x) => [x.key, x]));
  const v = (k) => s(all['auto:0:' + k].value);
  assert.equal(v('floor_area'), String(39 * 12 * 33.5 * 12));
  assert.equal(v('wall_length'), String(254 * 12));
  assert.equal(v('outside_wall_length'), String(2 * (39 + 33.5) * 12));
  assert.equal(v('inside_wall_length'), String(109 * 12));
  assert.deepEqual([v('overall_width'), v('overall_depth')], ['468', '402']);
  assert.deepEqual([v('doors'), v('doors_inside'), v('doors_outside'), v('windows'), v('room_count')], ['5', '4', '1', '6', '6']);
  assert.equal(all['auto:0:room:0:area'].label, 'Bed 2, floor area');
  assert.equal(v('room:0:area'), String(162 * 144));
  assert.equal(v('room:0:perimeter'), '612');
  assert.ok(Object.values(all).every((x) => x.how === 'verified' && x.sheet === 0 && !x.problem));
});

test('nothing automatic comes from a sheet that was not accepted', () => {
  const group = { id: 'g1', name: 'Slab', kind: 'area', shapes: [box(0, 0, 180, 180)] };
  const sheet = { page: 2, name: 'Sheet 3', report: report('drawing-set.pdf', 2), scale: quarter, groups: [group] };
  const got = T.sources([sheet]);
  assert.deepEqual(got.map((x) => [x.key, x.how, s(x.value)]), [['hand:2:g1', 'hand', '14400'], ['hand:2:g1:edge', 'hand', '480']]);
  assert.match(got[0].note, /not checked/);
  assert.equal(T.sources([{ ...sheet, report: { ...cottage(), status: 'ABSTAIN_NEEDS_REVIEW' } }]).length, 2);
  /* A saved file cannot claim a proven scale for it either. */
  assert.match(T.sources([{ ...sheet, scale: { ...quarter, how: 'sheet' } }])[0].problem, /Set the scale/);
  assert.match(T.sources([{ ...sheet, scale: null }])[0].problem, /Set the scale/);
  /* On an accepted sheet the proven scale wins. */
  const both = T.sources([{ page: 0, name: 'A', report: cottage(), scale: T.printedScale('1:500'), groups: [group] }]).filter((x) => x.key === 'hand:0:g1')[0];
  assert.ok(Math.abs(Number(both.value[0]) - 14400) < 2);
});

test('a report that does not add up offers nothing', () => {
  const twist = (change) => {
    const r = structuredClone(cottage());
    change(r);
    return T.sources([{ page: 0, name: '', report: r, scale: null, groups: [] }]);
  };
  assert.deepEqual(twist((r) => { r.takeoff.area = '188137'; }), []);
  assert.deepEqual(twist((r) => { r.takeoff.wall_length = '3049'; }), []);
  assert.deepEqual(twist((r) => { r.takeoff.rooms[0].area = 'NaN'; }), []);
  const outside = twist((r) => { r.takeoff.rooms[0].perimeter = '613'; }).find((x) => x.key.endsWith(':outside_wall_length'));
  assert.equal(outside.value, null);
  assert.match(outside.problem, /could not be proven/);
  const doors = twist((r) => { r.takeoff.openings.find((o) => o.kind === 'door').bbox = [0, 0, 1, 1]; });
  assert.ok(doors.some((x) => x.key.endsWith(':doors')) && !doors.some((x) => x.key.endsWith(':doors_inside')));
});

/* ---- Recipes */

const line = (o) => ({ ...T.newLine(), ...o });
const floor = { key: 'auto:0:floor_area', label: 'Floor area', sheet: 0, kind: 'area', value: X.q(188136), how: 'verified' };
const wall = { key: 'auto:0:wall_length', label: 'All walls', sheet: 0, kind: 'length', value: X.q(3048), how: 'verified' };
const doors = { key: 'auto:0:doors', label: 'Doors', sheet: 0, kind: 'count', value: X.q(5), how: 'verified' };
const use = (o, unit) => T.resolve(line(o), [floor, wall, doors], { unit });

test('recipes against answers worked by hand', () => {
  const slab = use({ source: floor.key, by: ['4"'] }, 'm3');
  assert.deepEqual(slab.steps, ['1,306.5 sq ft x 4" thick = 435.5 cu ft', '= 12.33 m\u00b3']);
  assert.equal(s(slab.qty), s(X.to(X.from(X.q(4355, 10), 'cuft'), 'm3')));
  assert.deepEqual([slab.unit, slab.how], ['m3', 'verified']);
  const sheets = use({ source: wall.key, by: ["8'"], times: '2', per: { count: '1', amount: '32', unit: 'sqft' } }, 'ea');
  assert.equal(s(sheets.qty), '127');
  assert.deepEqual(sheets.steps, ['254 ft x 8\' x 2 = 4,064 sq ft', '1 each for every 32 sq ft = 127 each']);
  assert.equal(s(use({ source: wall.key, times: '3' }, 'lf').qty), '762');
  assert.equal(s(use({ source: wall.key }, 'ft').qty), '254');
  assert.equal(s(use({ source: wall.key, by: ['24"', '6"'] }, 'cy').qty), s(X.q(254, 27)));
  assert.equal(s(use({ source: doors.key }, 'ea').qty), '5');
  assert.equal(s(use({ source: doors.key, by: ["2'", "2'", "4'"] }, 'cuft').qty), '80', 'five piers');
  assert.equal(s(use({ source: floor.key, per: { count: '3.925', amount: '1', unit: 'm2' } }, 'kg').qty), s(X.mul(X.to(X.q(188136), 'm2'), X.q(3925, 1000))));
  assert.equal(use({ source: floor.key, per: { count: '3.925', amount: '1', unit: 'm2' } }, 'kg').steps[1], '3.925 kg for every 1 m\u00b2 = 476.41 kg', 'rates are shown as typed');
  const typed = (amount, unit, more, sold) => use({ source: 'typed', typed: { amount, unit }, ...more }, sold);
  assert.equal(s(typed('12', 'ea', {}, 'ea').qty), '12');
  assert.equal(s(typed("12'-6\"", 'ft', {}, 'lf').qty), '25/2');
  assert.equal(s(typed('1', 't', {}, 'kg').qty), '1000');
  assert.equal(s(typed('100', 'sqft', { by: ['100 mm'] }, 'm3').qty), s(X.to(X.mul(X.q(14400), L('100 mm')), 'm3')));
  assert.equal(typed('12', 'ea', {}, 'ea').how, 'typed');
  assert.match(use({ source: floor.key, by: ["4'"] }, 'm3').warning, /inches/);
});

test('recipes that do not work out say what is missing', () => {
  const no = (o, unit, field, words) => {
    const r = use(o, unit);
    assert.deepEqual([r.ok, r.field, 'qty' in r], [false, field, false], r.problem);
    assert.match(r.problem, words);
  };
  no({ source: floor.key }, 'm3', 'by', /gives an area, but the item is sold by volume.*Add a thickness/);
  no({ source: wall.key }, 'm3', 'by', /Add a width and a depth/);
  no({ source: wall.key, per: { count: '1', amount: '32', unit: 'sqft' } }, 'ea', 'by', /gives a length.*Add a height/);
  no({ source: floor.key }, 'ea', 'per', /how much one covers/);
  no({ source: floor.key }, 'kg', 'per', /how many kg for every sq ft/);
  no({ source: floor.key }, 'lf', 'source', /Pick another/);
  no({ source: wall.key, by: ["8'"] }, 'lf', 'by', /Take out a length/);
  no({ source: floor.key, by: ['4"', '4"'] }, 'm3', 'by', /too many/);
  no({ source: floor.key, by: ['4'] }, 'm3', 'by', /Say what 4 is measured in/);
  no({ source: floor.key, by: ['thick'] }, 'm3', 'by', /could not be read/);
  no({ source: floor.key, by: ['0"'] }, 'm3', 'by', /zero/);
  for (const times of ['', '0', '-1', '2x', '1,000', undefined]) no({ source: wall.key, times }, 'lf', 'times', /how many times/);
  no({ source: floor.key, per: { count: '1', amount: '', unit: 'sqft' } }, 'ea', 'per', /both numbers/);
  no({ source: floor.key, per: { count: '1', amount: '0', unit: 'sqft' } }, 'ea', 'per', /could not be used: 0\. .*above zero/);
  no({ source: floor.key, per: { count: '1', amount: '32', unit: 'yards' } }, 'ea', 'per', /what one covers/);
  no({ source: '' }, 'ea', 'source', /Pick a measurement/);
  no({ source: 'auto:9:doors' }, 'ea', 'source', /no longer/);
  no({ source: 'typed', typed: { amount: '', unit: 'ea' } }, 'ea', 'typed', /Type an amount/);
  no({ source: 'typed', typed: { amount: '3,500', unit: 'ea' } }, 'ea', 'typed', /without commas/);
  no({ source: 'typed', typed: { amount: '0', unit: 'ea' } }, 'ea', 'typed', /zero/);
  no({ source: 'typed', typed: { amount: '5', unit: 'constructor' } }, 'ea', 'typed', /unit/);
  no({ source: 'typed', typed: { amount: '5', unit: 'kg' }, by: ["8'"] }, 'kg', 'by', /weight/);
  assert.equal(T.resolve(line({ source: floor.key }), [floor], null).field, 'code');
  assert.equal(T.resolve(line({ source: floor.key }), [floor, floor], { unit: 'sqft' }).ok, false, 'an ambiguous source');
  assert.match(T.resolve(line({ source: 'x' }), [{ ...doors, key: 'x', value: X.ZERO }], { unit: 'ea' }).problem, /zero on this sheet/);
  assert.match(T.resolve(line({ source: 'x' }), [{ ...doors, key: 'x', value: null, problem: 'Set the scale of this sheet first.' }], { unit: 'ea' }).problem, /Doors: Set the scale/);
});

test('an empty length box can never change an answer unnoticed', () => {
  for (const source of [floor.key, wall.key, doors.key]) {
    for (const unit of Object.keys(X.UNITS)) {
      for (const by of [["8'"], ["8'", '4"'], ["8'", '4"', '2"']]) {
        for (const per of [null, { count: '1', amount: '3', unit: 'sqft' }]) {
          if (use({ source, by, per }, unit).ok) assert.equal(use({ source, by: by.slice(1).concat(' '), per }, unit).ok, false);
        }
      }
    }
  }
});

test('the sample recipe orders sensible amounts for the cottage', () => {
  const card = JSON.parse(readFileSync(at('web/samples/price-list.json'), 'utf8'));
  const unit = Object.fromEntries(card.items.map((i) => [i.code, i.unit]));
  const all = cottageSources(), lines = T.fromTemplate(T.parseTemplate(readFileSync(at('web/samples/recipes.json'), 'utf8')), all, 0);
  const sum = {};
  for (const l of lines) {
    assert.ok(unit[l.code], l.code);
    const r = T.resolve(l, all, { unit: unit[l.code] });
    assert.ok(r.ok, l.code + ': ' + r.problem);
    assert.equal(r.warning, undefined);
    const key = l.batch + ' ' + l.code;
    sum[key] = (sum[key] || 0) + Number(r.qty[0]) / Number(r.qty[1]);
  }
  /* Worked out separately: 39 x 33.5 ft, 145 ft of outside and 109 ft of inside wall, 8 ft high. */
  const m = 0.3048, faces = 145 * 8 + 109 * 8 * 2, want = {
    'Foundation CONC_FOOTING_M3': 145 * (20 / 12) * (8 / 12) * m ** 3,
    'Foundation CONC_SLAB_M3': 39 * 33.5 / 3 * m ** 3,
    'Foundation REBAR_10M_KG': 0.785 * (2 * 145 * m + 5 * 39 * 33.5 * m * m),
    'Foundation POLY_6MIL_ROLL': 1.3065,
    'Framing PLATE_2X4_LF': 762, 'Framing STUD_2X4X8': 254, 'Framing SHEATH_OSB_4X8': 36.25, 'Framing WINDOW_EA': 6,
    'Finishes POLY_6MIL_ROLL': (1160 + 1306.5) / 1000, 'Finishes INSUL_R20_BAG': 1306.5 / 80,
    'Finishes DRYWALL_4X8': (faces + 1306.5) / 32, 'Finishes COMPOUND_PAIL': (faces + 1306.5) / 450,
    'Finishes DOOR_INT_EA': 4, 'Finishes BASEBOARD_LF': 145 + 218
  };
  assert.deepEqual(Object.keys(sum).sort(), Object.keys(want).sort());
  for (const k of Object.keys(want)) assert.ok(Math.abs(sum[k] / want[k] - 1) < 1e-9, `${k}: ${sum[k]} against ${want[k]}`);
});

test('a recipe finds the same things on the next drawing', () => {
  const traced = (page, groups) => T.sources([{ page, name: '', report: null, scale: quarter, groups }]);
  const group = (id, name, kind = 'area') => ({ id, name, kind, shapes: [kind === 'area' ? box(0, 0, 50, 50) : run([0, 0], [50, 0])] });
  const all = cottageSources().concat(traced(1, [group('p', 'Patio'), group('a', 'Area 1')]));
  const lines = [
    line({ code: 'CONC_SLAB_M3', batch: 'One', source: 'auto:0:floor_area', by: ['4"'], note: 'n' }),
    line({ code: 'CONC_SLAB_M3', source: 'hand:1:p', by: ['5"'] }),
    line({ code: 'CONC_SLAB_M3', source: 'hand:1:a', by: ['5"'] }),
    line({ code: 'DOOR_INT_EA', source: 'typed', typed: { amount: '12', unit: 'ea' } }),
    line({ code: 'BASEBOARD_LF', source: 'auto:0:room:0:perimeter' })
  ];
  const t = T.parseTemplate(JSON.stringify(T.toTemplate(lines, all, 'Mine')));
  const same = T.fromTemplate(t, cottageSources(), 0);
  assert.deepEqual(same.map((l) => l.source), ['auto:0:floor_area', '', '', 'typed', 'auto:0:room:0:perimeter']);
  assert.deepEqual([same[0].by, same[0].batch, same[0].note, same[1].wanted], [['4"'], 'One', 'n', 'Patio']);
  assert.deepEqual(same[3].typed, { amount: '', unit: 'ea' }, 'an amount typed for one job is not carried to the next');
  assert.equal(new Set(same.map((l) => l.id)).size, 5);
  /* A sheet traced by hand, with shapes named the same way. */
  const next = traced(4, [group('x', 'floor  AREA'), group('y', 'Patio'), group('z', 'Area 1')]);
  assert.deepEqual(T.fromTemplate(t, next, 4).map((l) => l.source), ['hand:4:x', 'hand:4:y', '', 'typed', '']);
  assert.deepEqual(T.fromTemplate(t, next, 0).map((l) => l.source), ['', '', '', 'typed', ''], 'another sheet is left alone');
  const twice = traced(4, [group('x', 'Patio'), group('y', 'Patio'), group('z', 'Floor area', 'length')]);
  assert.deepEqual(T.fromTemplate(t, twice, 4).map((l) => l.source), ['', '', '', 'typed', ''], 'two of a name, or the wrong kind, is not a match');
});

/* ---- Project files */

const project = () => ({
  file: { name: 'plan.pdf', hash: 'ab12', pages: 2 },
  sheets: { 0: { scale: T.checkScale(T.measuredScale([0, 0.1], [180, 0.1], L("10'")), [0, 0], [0, 180], L("10'")), name: 'A', groups: [{ id: 'g1', name: 'Slab', kind: 'area', shapes: [{ pts: [[0.1, 1 / 3], [50, 0], [50, 50]], minus: false }], color: 'red' }] },
    1: { scale: null, groups: [], name: '' } },
  lines: [line({ id: 'l1', code: 'CONC_SLAB_M3', batch: 'One', source: 'hand:0:g1', by: ['4"'], per: { count: '1', amount: '32', unit: 'sqft' } }), line({ id: 'l2', wanted: 'Patio' })],
  details: { customer: 'Somebody', notes: 'x\ny' }, basis: 'installed', card: { schema_version: '1.0', mobilization_cents: 100, items: [{ code: 'AA', waste_factor: '0.05' }] }, savedAt: '2026-01-02T03:04:05.678Z'
});

test('a project comes back as it was saved', () => {
  const text = T.serializeProject(project()), back = T.parseProject(text), was = project();
  assert.deepEqual(back.sheets[0].groups[0].shapes, was.sheets[0].groups[0].shapes);
  assert.deepEqual(back.sheets[0].scale, JSON.parse(JSON.stringify(was.sheets[0].scale)));
  assert.deepEqual([back.lines[0].by, back.lines[0].per, back.lines[1].wanted], [['4"'], was.lines[0].per, 'Patio']);
  assert.deepEqual([back.card, back.basis, back.savedAt, back.details.customer, back.details.company], [was.card, 'installed', was.savedAt, 'Somebody', '']);
  assert.equal(T.serializeProject(back), text);
  assert.deepEqual(T.parseProject('\ufeff' + text), back);
  assert.ok(T.serializeProject({ file: {}, sheets: {}, lines: [], details: {}, basis: 'material' }));
});

test('a damaged or hostile project is refused in plain words', () => {
  const twist = (change) => { const p = JSON.parse(T.serializeProject(project())); change(p); return JSON.stringify(p); };
  const bad = [
    '', '{', '[]', 'null', '{"format":"other"}', twist((p) => { p.version = 2; }), twist((p) => { p.extra = 1; }), twist((p) => { delete p.lines; }),
    twist((p) => { p.sheets['-1'] = p.sheets[0]; }), twist((p) => { p.sheets.x = p.sheets[0]; }), twist((p) => { p.sheets[0] = null; }),
    twist((p) => { p.sheets[0].scale.inchesPerPoint = '1'; }), twist((p) => { p.sheets[0].scale.inchesPerPoint = -1; }), twist((p) => { p.sheets[0].scale.how = 'guess'; }),
    twist((p) => { p.sheets[0].scale.check = { ok: true, error: 0.5, label: '' }; }), twist((p) => { p.sheets[0].scale.check.ok = 1; }),
    twist((p) => { p.sheets[0].groups[0].id = 'a:b'; }), twist((p) => { p.sheets[0].groups[0].id = '<img>'; }), twist((p) => { p.sheets[0].groups[0].kind = 'volume'; }),
    twist((p) => { p.sheets[0].groups.push(p.sheets[0].groups[0]); }), twist((p) => { p.sheets[0].groups[0].shapes[0].pts[0] = [1]; }),
    twist((p) => { p.sheets[0].groups[0].shapes[0].pts[0] = [1, null]; }), twist((p) => { p.sheets[0].groups[0].shapes[0].pts[0] = [1, 1e9]; }),
    twist((p) => { p.sheets[0].groups[0].shapes[0].minus = 'no'; }), twist((p) => { p.lines[1].id = 'l1'; }), twist((p) => { p.lines[0].source = 'auto:0:volume'; }),
    twist((p) => { p.lines[0].by = '4"'; }), twist((p) => { p.lines[0].times = 2; }), twist((p) => { p.lines[0].per.unit = 'toString'; }), twist((p) => { p.lines[0].code = 'x'; }),
    twist((p) => { p.details.notes = 5; }), twist((p) => { p.details.other = ''; }), twist((p) => { p.basis = 'free'; }), twist((p) => { p.card = 'x'; }), twist((p) => { p.card.rate = 0.5; }),
    twist((p) => { p.savedAt = 'yesterday'; }), twist((p) => { p.file.pages = 1.5; }), twist((p) => { p.file.hash = '../x'; }),
    T.serializeProject(project()).replace('"schema_version"', '"__proto__":{"polluted":"yes"},"schema_version"'),
    T.serializeProject(project()).replace('"sheets":{', '"sheets":{"__proto__":{"scale":null,"groups":[],"name":""},'),
    twist((p) => { p.card = { constructor: { prototype: {} } }; })
  ];
  for (const text of bad) assert.throws(() => T.parseProject(text), (e) => e instanceof Error && e.constructor === Error && /^This (file|project)/.test(e.message), text.slice(0, 80));
  assert.equal({}.polluted, undefined);
  assert.throws(() => T.parseTemplate('{"format":"q-engine-project"}'), Error);
  assert.throws(() => T.fromTemplate({ format: 'q-engine-recipes', version: 1, name: '', lines: [{ code: 'AA', batch: '', times: '1', by: [], per: null, role: { how: 'auto', kind: '__proto__' } }] }, []), Error);
});

/* ---- Found by testing against independent answers */

test('a scale typed with feet and inches mixed up is not read as twelve times smaller', () => {
  for (const slip of ['1\' = 20\'', '1 ft = 20 ft', '1/4" = 1"', '1" = 20"', '1 in = 20 in', '1m = 50m']) assert.equal(T.printedScale(slip), null, slip);
  for (const [text, want] of [['12" = 1\'-0"', 1], ['3/16 IN = 1 FT', 64], ['10mm = 1m', 100], ['1\'\' = 20\'', 240]]) {
    assert.ok(Math.abs(T.printedScale(text).inchesPerPoint * 72 - want) < 1e-9, text);
  }
});

test('a fraction slash is a slash, and a thousands comma is not the end of the number', () => {
  assert.equal(T.printedScale('1\u20444" = 1\'-0"').label, '1/4" = 1\'-0"');
  const labels = (str) => T.findScales([{ str, x: 0, y: 0 }]).map((f) => f.label);
  assert.deepEqual(labels('3\u20444" = 1\'-0"'), ['3/4" = 1\'-0"']);
  assert.deepEqual(labels('SITE PLAN 1:1,000'), ['1:1000'], 'was read as full size, 1:1');
  assert.deepEqual(labels('1:2,500'), []);
  assert.deepEqual(labels('1:50,1:100'), ['1:50', '1:100']);
});

test('every scale label reads back as the same scale', () => {
  for (const text of ['1" = 1000\'', '1" = 20.3 ft', '0.3" = 1\'', '5/32" = 1\'', '1 1/2" = 1\'-0 1/2"', '1 cm = 1 m', '1:1,250 @ A1']) {
    const one = T.printedScale(text), two = T.printedScale(one.label);
    assert.ok(two && Math.abs(two.inchesPerPoint / one.inchesPerPoint - 1) < 1e-12, text + ' -> ' + one.label);
  }
});

test('a line traced twice is caught when it is a curve in short steps or clicked by eye', () => {
  const curve = (step) => Array.from({ length: Math.floor(300 / step) }, (_, i) => [300 + 60 * Math.cos(i * step / 60), 300 + 60 * Math.sin(i * step / 60)]);
  const twice = (...shapes) => assert.match(T.measure(length(...shapes), quarter).problem || 'an amount', /over each other|over itself/);
  twice(run(...curve(4)), run(...curve(4)));
  twice(run(...curve(4)), run(...curve(4).reverse()));
  twice(run(...curve(5)), run(...curve(3)));
  twice(run(...curve(4), ...curve(4).reverse().slice(1)));
  twice(run([0, 0], [200, 0]), run([0, 1.2], [200, 1.1]));
  const fine = (...shapes) => assert.equal(T.measure(length(...shapes), quarter).problem, null);
  fine(run(...curve(4)));
  fine(run([0, 0], [200, 0]), run([0, 3], [200, 3]));
  /* Joints that overlap by a point, and a double click a hair back. */
  fine(...Array.from({ length: 40 }, (_, i) => run([i * 60, 0], [i * 60 + 61, 0])));
  fine(...Array.from({ length: 40 }, (_, i) => run([i * 60, 0], [i * 60 + 60, 0], [i * 60 + 59.2, 0.1])));
});

test('a project whose scale does not match its own label is refused', () => {
  const p = (scale) => JSON.stringify({ format: 'q-engine-project', version: 1, file: { name: 'a.pdf', hash: 'a', pages: 1 }, sheets: { 0: { scale, groups: [], name: '' } },
    lines: [], details: {}, basis: 'material', card: null, savedAt: '' });
  assert.ok(T.parseProject(p(quarter)));
  assert.throws(() => T.parseProject(p({ ...quarter, inchesPerPoint: 2 * quarter.inchesPerPoint })), /does not match its label/);
  assert.throws(() => T.parseProject(p({ ...quarter, label: 'about a quarter' })), /does not match its label/);
  assert.throws(() => T.parseProject(p({ ...quarter, check: { ok: true, error: null, label: 'Checked.' } })), /damaged/);
  const named = JSON.parse(p(null));
  named.sheets[0].groups = [{ id: '__proto__', name: 'x', kind: 'count', shapes: [] }];
  assert.throws(() => T.parseProject(JSON.stringify(named)), /damaged/);
});

/* ---- What only a person can see */

test('a sheet someone says has a missed wall offers no automatic amounts', () => {
  const sheet = { page: 0, name: 'Sheet 1', report: cottage(), scale: null, walls: 'missing',
    groups: [area(box(300, 300, 90, 90))] };
  const all = T.sources([sheet]), auto = all.filter((o) => o.key.startsWith('auto:')), hand = all.filter((o) => o.how === 'hand');
  assert.ok(auto.length > 10);
  assert.ok(auto.every((o) => o.value === null && /missed a wall/.test(o.problem)));
  assert.equal(hand.length, 2);
  assert.ok(hand[0].value, 'what was traced by hand still counts');
  const line = { ...T.newLine(), code: 'A', source: 'auto:0:floor_area' };
  assert.match(T.resolve(line, all, { code: 'A', unit: 'sqft' }).problem, /missed a wall/);
  assert.ok(T.sources([{ ...sheet, walls: 'all' }]).every((o) => o.value));
});

test('the answer about the walls is kept, and only the known answers are', () => {
  const p = { file: { name: 'a.pdf', hash: 'a', pages: 1 }, sheets: { 0: { scale: null, groups: [], name: '', walls: 'missing' } }, lines: [], details: {}, basis: 'material', card: null, savedAt: '' };
  const text = T.serializeProject(p);
  assert.equal(T.parseProject(text).sheets[0].walls, 'missing');
  assert.throws(() => T.parseProject(text.replace('"missing"', '"fine"')), /cannot be used/);
});

test('a recipe line that found nothing still knows what it wants when saved again', () => {
  const all = T.sources([{ page: 0, name: 'Sheet 1', report: null, scale: quarter, groups: [area(box(0, 0, 90, 90))] }]);
  const recipe = T.toTemplate([{ ...T.newLine(), code: 'TILE', source: 'hand:0:g' }], all);
  const lost = T.fromTemplate(recipe, [], 0);
  assert.equal(lost[0].source, '');
  const kept = T.parseProject(T.serializeProject({ file: {}, sheets: {}, lines: lost, details: {}, basis: 'material' })).lines;
  assert.equal(T.fromTemplate(T.toTemplate(kept, []), all, 0)[0].source, 'hand:0:g');
});

test('one trace of a room gives its floor and its walls', () => {
  const at = (shapes, scale = quarter) => T.sources([{ page: 0, name: 'Sheet 1', report: null, scale, groups: [{ id: 'g', name: 'Kitchen', kind: 'area', shapes }] }]).pop();
  // 180 points at 1/4" = 1' is 10 ft.
  assert.deepEqual([s(at([box(0, 0, 180, 180)]).value), at([box(0, 0, 180, 180)]).kind, at([box(0, 0, 180, 180)]).label], ['480', 'length', 'Kitchen, around the edge']);
  assert.equal(s(at([box(0, 0, 180, 180), box(300, 0, 180, 180)]).value), '960', 'two rooms apart add up');
  assert.equal(s(at([box(0, 0, 180, 180), { ...box(20, 20, 30, 30), minus: true }]).value), '480', 'a cut-out is not a wall');
  assert.match(at([box(0, 0, 180, 180), box(180, 0, 180, 180)]).problem, /share a side/);
  assert.match(at([box(0, 0, 180, 180)], null).problem, /Set the scale/);
  // A recipe finds it by name, and stands a traced room in for a read one.
  const all = T.sources([{ page: 0, name: 'Sheet 1', report: null, scale: quarter, groups: [{ id: 'g', name: 'Kitchen', kind: 'area', shapes: [box(0, 0, 180, 180)] }] }]);
  const again = T.fromTemplate(T.parseTemplate(JSON.stringify(T.toTemplate([{ ...T.newLine(), code: 'BASE', source: 'hand:0:g:edge' }], all))), all, 0);
  assert.equal(again[0].source, 'hand:0:g:edge');
  assert.equal(T.find({ how: 'auto', kind: 'room_perimeter', name: 'KITCHEN' }, '', all, 0), 'hand:0:g:edge');
  assert.equal(T.find({ how: 'auto', kind: 'room_area', name: 'Kitchen' }, '', all, 0), 'hand:0:g');
  const kept = T.serializeProject({ file: {}, sheets: {}, lines: again, details: {}, basis: 'material' });
  assert.equal(T.parseProject(kept).lines[0].source, 'hand:0:g:edge');
});

test('what one covers belongs to the material it was written for', () => {
  const all = T.sources([{ page: 0, name: 'Sheet 1', report: null, scale: quarter, groups: [area(box(0, 0, 180, 180))] }]);
  const per = { count: '1', amount: '32', unit: 'sqft', item: 'BOARD', sold: 'ea' };
  const line = { ...T.newLine(), code: 'BOARD', source: 'hand:0:g', per };
  assert.ok(T.resolve(line, all, { code: 'BOARD', unit: 'ea' }).ok);
  const other = T.resolve(line, all, { code: 'POLY', unit: 'ea' }), unit = T.resolve(line, all, { code: 'BOARD', unit: 'sqft' });
  assert.deepEqual([other.ok, other.field, other.stale], [false, 'per', true]);
  assert.match(other.problem, /another material/);
  assert.match(unit.problem, /sold by the piece\. It is now sold by the sq ft/);
  // Work and recipes from before this was kept still open.
  assert.ok(T.resolve({ ...line, per: { count: '1', amount: '32', unit: 'sqft' } }, all, { code: 'POLY', unit: 'ea' }).ok);
  const p = { file: {}, sheets: {}, lines: [line], details: {}, basis: 'material' };
  assert.deepEqual(T.parseProject(T.serializeProject(p)).lines[0].per, per);
  assert.throws(() => T.parseProject(T.serializeProject(p).replace('"sold":"ea"', '"sold":"box"')), /unit/);
});

test('a slip of the unit does not make a scale', () => {
  assert.equal(T.measuredScale([0, 0], [500, 0], X.parseLength('16.31 mm'), true), null, 'bigger than life');
  assert.equal(T.measuredScale([0, 0], [40, 0], X.parseLength('900000 m'), true), null);
  const m = T.measuredScale([0, 0], [500, 0], X.parseLength('16.31 m'), true);
  assert.equal(m.label, 'set from a 16.31 m dimension');
  assert.match(T.checkScale(m, [0, 0], [0, 250], X.parseLength('8155 mm'), true).check.label, /says 8\.155 m and this scale gives 8\.155 m/);
});

test('the reading a person looked at is kept with the answer', () => {
  const proof = 'ab'.repeat(32), sheet = { scale: null, groups: [], name: '', walls: 'all', proof, weight: 0.3 };
  const text = T.serializeProject({ file: {}, sheets: { 0: sheet }, lines: [], details: { contact: '1 Main St' }, basis: 'material' });
  const back = T.parseProject(text);
  assert.deepEqual([back.sheets[0].proof, back.sheets[0].weight, back.details.contact], [proof, 0.3, '1 Main St']);
  assert.throws(() => T.parseProject(text.replace('"weight":0.3', '"weight":99')), /thickness/);
  assert.throws(() => T.parseProject(text.replace(proof, 'zz')), /damaged/);
});

test('a waiting recipe line remembers which sheet it waits for', () => {
  const recipe = T.toTemplate([{ ...T.newLine(), code: 'TILE', source: 'hand:0:g' }], T.sources([{ page: 0, name: 'Sheet 1', report: null, scale: quarter, groups: [{ id: 'g', name: 'Slab', kind: 'area', shapes: [box(0, 0, 90, 90)] }] }]));
  const line = T.fromTemplate(recipe, [], 3)[0];
  assert.equal(line.page, 3);
  const file = T.serializeProject({ file: {}, sheets: {}, lines: [line], details: {}, basis: 'material' });
  assert.equal(T.parseProject(file).lines[0].page, 3);
  assert.throws(() => T.parseProject(file.replace('"page":3', '"page":-1')), /damaged/);
});

test('a sheet squeezed one way stays failed until that way agrees', () => {
  const across = T.measuredScale([0, 0], [180, 0], L("10'"));
  const up = T.checkScale(across, [0, 0], [0, 342], L("20'"));
  assert.equal(up.check.ok, false);
  const again = T.checkScale(up, [0, 50], [360, 50], L("20'"));
  assert.equal(again.check.ok, false, 'agreeing across says nothing about up');
  assert.match(again.check.label, /5\.0% too short.*running the other way does agree/);
  assert.equal(T.checkScale(again, [0, 60], [360, 60], L("20'")).check.label, again.check.label, 'said once');
  assert.equal(T.checkScale(again, [0, 0], [0, 360], L("20'")).check.ok, true, 'a misplaced click can be put right');
  const same = T.checkScale(across, [0, 50], [360, 50], L("20'"));
  assert.deepEqual([same.check.ok, T.oneWay(same)], [true, true]);
  assert.match(same.check.label, /running the other way too/);
  const both = T.checkScale(same, [0, 0], [0, 360], L("20'"));
  assert.equal(T.oneWay(both), false);
  assert.equal(T.oneWay(T.checkScale(both, [0, 70], [360, 70], L("20'"))), false, 'and it stays checked both ways');
});

test('a recipe from two floors is one floor on one sheet', () => {
  const traced = (pages) => T.sources(pages.map((page) => ({ page, name: '', report: null, scale: quarter, groups: [{ id: 'g' + page, name: 'Floor', kind: 'area', shapes: [box(0, 0, 90, 90)] }] })));
  const two = traced([0, 1]), of = (o) => ({ ...T.newLine(), code: 'TILE', ...o });
  const save = (lines) => T.parseTemplate(JSON.stringify(T.toTemplate(lines, two, 'Mine')));
  const floors = T.fromTemplate(save([of({ source: 'hand:0:g0', batch: 'First' }), of({ source: 'hand:1:g1', batch: 'Second' })]), traced([0]), 0);
  assert.deepEqual([floors.length, floors.merged], [1, 1]);
  const twice = T.fromTemplate(save([of({ source: 'hand:0:g0' }), of({ source: 'hand:0:g0' })]), traced([0]), 0);
  assert.deepEqual([twice.length, twice.merged], [2, 0], 'what one sheet says twice was meant');
  const differ = T.fromTemplate(save([of({ source: 'hand:0:g0' }), of({ source: 'hand:1:g1', times: '2' })]), traced([0]), 0);
  assert.equal(differ.length, 2);
});

test('US tons and square yards are not tonnes', () => {
  const typed = (amount, unit, sold) => X.str(T.resolve({ ...T.newLine(), code: 'A', source: 'typed', typed: { amount, unit } }, [], { code: 'A', unit: sold }).qty);
  assert.equal(typed('2000', 'lb', 'ton'), '1');
  assert.equal(typed('1', 'ton', 't'), '45359237/50000000');
  assert.equal(typed('90', 'sqft', 'sqyd'), '10');
});
