// Exact numbers, units and lengths as people type them: node --test tests/exact.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const X = createRequire(import.meta.url)('../web/exact.js');
const s = (a) => (a === null ? null : X.str(a));

test('fractions', () => {
  assert.equal(s(X.add(X.parse('0.1'), X.parse('0.2'))), '3/10');
  assert.equal(s(X.sub(X.q(1), X.q(3))), '-2');
  assert.equal(s(X.div(X.q(1), X.q(-3, 4))), '-4/3');
  assert.equal(X.ceil(X.q(7, 2)), 4n);
  assert.equal(X.ceil(X.q(-7, 2)), -3n);
  assert.equal(X.ceil(X.q(4)), 4n);
  assert.equal(X.halfUp(X.q(5, 2)), 3n);
  assert.throws(() => X.q(1, 0), RangeError);
});

test('numbers are read strictly', () => {
  assert.equal(X.str(X.parse('.0165')), '33/2000');
  for (const bad of ['', ' ', '-1', '+1', '1e3', '1.', '.', '.5.', '1/0', '1,000', 'x', '0.1234567', '1/2/3', '0x10']) assert.equal(X.parse(bad), null, bad);
  assert.equal(X.parse(0.13), null);
  assert.equal(s(X.parse(' 13 / 100 ')), '13/100');
  assert.equal(X.parse('1.005', 2), null);
});

test('unit factors are the legal definitions', () => {
  const as = (n, u, v) => s(X.to(X.from(X.parse(n), u), v));
  assert.equal(as('1', 'm', 'mm'), '1000');
  assert.equal(as('1', 'ft', 'mm'), '1524/5');
  assert.equal(as('1', 'm2', 'sqft'), s(X.div(X.q(1), X.mul(X.parse('0.3048'), X.parse('0.3048')))));
  assert.equal(as('1', 'cy', 'cuft'), '27');
  assert.equal(as('1', 'cuft', 'm3'), s(X.mul(X.mul(X.parse('0.3048'), X.parse('0.3048')), X.parse('0.3048'))));
  assert.equal(as('1', 't', 'lb'), s(X.div(X.q(1000), X.q(45359237, 100000000))));
});

test('lengths as people write them', () => {
  const good = { '4"': '4', "8'": '96', "12'-6 1/2\"": '301/2', "12' 6\"": '150', "12'6\"": '150', '1/2"': '1/2', "10'-0\"": '120',
    '3.5 in': '7/2', '4 1/2"': '9/2', '4-1/2"': '9/2', '100 mm': '500/127', '2.4m': '12000/127', '10 cm': '500/127', '8 ft': '96', '8.5 ft': '102',
    '12\u2019-6\u201d': '150', "0'-6\"": '6', "9'-3-1/4\"": '445/4', "5' 1/2\"": '121/2' };
  for (const [text, want] of Object.entries(good)) assert.equal(s(X.parseLength(text)), want, text);
  for (const bad of ['', '4', 'four', "12'-13\"", '-4"', '4 1/0"', '4 5/4"', '4""', "4'5'", '1.5 1/2"', '4 km', '1e3 mm']) assert.equal(X.parseLength(bad), null, bad);
  assert.deepEqual([".25'", '.5"', '.5 m', "5'-.5\""].map((t) => s(X.parseLength(t))), ['3', '1/2', '2500/127', '121/2']);
  assert.equal(X.parseLength("12'.5"), null, 'half an inch or half a foot');
  assert.equal(s(X.parseLength('4', 'in')), '4');
  assert.equal(s(X.parseLength('100', 'mm')), '500/127');
  assert.equal(X.parseLength('4', 'sqft'), null);
});

test('display', () => {
  assert.equal(X.fixed(X.q(1234567, 100), 1), '12,345.7');
  assert.equal(X.fixed(X.q(-1, 3), 2), '-0.33');
  assert.equal(X.tidy(X.q(5, 2)), '2.5');
  assert.equal(X.tidy(X.q(1200)), '1,200');
  assert.equal(X.money(903006n), '9,030.06');
  assert.equal(X.feetInches(X.parseLength("33'-6 1/2\"")), "33'-6 1/2\"");
  assert.equal(X.feetInches(X.q(192 * 16 - 1, 16 * 16)), "1'-0\"");
  assert.equal(s(X.near(12.34, 16)), '197/16');
  assert.equal(X.near(NaN, 16), null);
});

test('metric lengths the way people write them', () => {
  const mm = (text) => X.str(X.mul(X.parseLength(text), X.q(127, 5)));
  assert.deepEqual([mm('2,4 m'), mm('2.4 metres'), mm('3800mm'), mm('12,50 cm'), mm('1 meter')], ['2400', '2400', '3800', '125', '1000']);
  // Thousands or decimals? Nobody can say, so it is not guessed at.
  assert.deepEqual(['3,800 mm', '3,8', '1,5\'', '16 310 mm'].map((t) => X.parseLength(t)), [null, null, null, null]);
});
