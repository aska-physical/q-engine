/* exact.js: numbers that never drift.
 *
 * A quantity is a fraction: a pair of whole numbers [top, bottom], as BigInt,
 * in lowest terms with bottom > 0. Adding a tenth and two tenths gives three
 * tenths, not 0.30000000000000004. A figure is rounded once, when it is shown.
 *
 * Lengths are held in inches, areas in square inches, volumes in cubic
 * inches, weights in kilograms. Works in a page, a worker and Node. */
var QExact = (function () {
  'use strict';

  function gcd(a, b) {
    if (a < 0n) a = -a;
    while (b) { var t = a % b; a = b; b = t; }
    return a;
  }
  /* q(3, 4) or q(6n, 8n): the fraction in lowest terms. */
  function q(n, d) {
    n = BigInt(n);
    d = d === undefined ? 1n : BigInt(d);
    if (d === 0n) throw new RangeError('division by zero');
    if (d < 0n) { n = -n; d = -d; }
    var g = gcd(n < 0n ? -n : n, d) || 1n;
    return [n / g, d / g];
  }
  var ZERO = q(0), ONE = q(1);
  function add(a, b) { return q(a[0] * b[1] + b[0] * a[1], a[1] * b[1]); }
  function sub(a, b) { return q(a[0] * b[1] - b[0] * a[1], a[1] * b[1]); }
  function mul(a, b) { return q(a[0] * b[0], a[1] * b[1]); }
  function div(a, b) { return q(a[0] * b[1], a[1] * b[0]); }
  function cmp(a, b) { var d = a[0] * b[1] - b[0] * a[1]; return d > 0n ? 1 : d < 0n ? -1 : 0; }
  function floorDiv(n, d) { var r = n / d; return n % d !== 0n && (n < 0n) !== (d < 0n) ? r - 1n : r; }
  function ceil(a) { return -floorDiv(-a[0], a[1]); }
  function halfUp(a) { return floorDiv(2n * a[0] + a[1], 2n * a[1]); }

  /* 'n' or 'n/d', the way Python prints a Fraction. */
  function str(a) { return a[1] === 1n ? a[0].toString() : a[0] + '/' + a[1]; }

  /* '12', '0.05', '.05', '13/100'. Null for anything else: no signs, no exponents,
   * no more than `places` decimals (6 unless told otherwise). */
  function parse(text, places) {
    if (typeof text !== 'string') return null;
    var s = text.trim(), m = /^(\d{1,30})\s*\/\s*(\d{1,30})$/.exec(s);
    if (m) return BigInt(m[2]) === 0n ? null : q(BigInt(m[1]), BigInt(m[2]));
    m = /^(\d{1,30}|(?=\.))(?:\.(\d+))?$/.exec(s);
    if (!m) return null;
    var part = m[2] || '';
    if (part.length > (places === undefined ? 6 : places)) return null;
    return q(BigInt('0' + m[1] + part), 10n ** BigInt(part.length));
  }

  /* A measured (floating) number, held to the nearest 1/den. */
  function near(x, den) {
    if (!isFinite(x) || Math.abs(x) * den > 9e15) return null;
    return q(BigInt(Math.round(x * den)), BigInt(den));
  }

  function group(s) { return s.replace(/\B(?=(\d{3})+(?!\d))/g, ','); }
  /* Rounded half up to a fixed number of decimals, with thousands commas
   * unless plain. */
  function fixed(a, digits, plain) {
    var scale = 10n ** BigInt(digits || 0), r = halfUp([a[0] * scale, a[1]]), sign = r < 0n ? '-' : '';
    if (r < 0n) r = -r;
    var whole = (r / scale).toString(), part = (r % scale).toString().padStart(digits || 0, '0');
    return sign + (plain ? whole : group(whole)) + (digits ? '.' + part : '');
  }
  /* As short as it can be while staying within `digits` decimals. */
  function tidy(a, digits, plain) {
    var s = fixed(a, digits === undefined ? 2 : digits, plain);
    return s.indexOf('.') < 0 ? s : s.replace(/\.?0+$/, '');
  }
  /* Whole cents to '1,234.50'. */
  function money(cents, plain) { return fixed(q(BigInt(cents), 100n), 2, plain); }

  /* kind: what is being counted. per: how many base units one of them is. */
  var UNITS = {
    ft: { kind: 'length', per: q(12), name: 'ft' },
    lf: { kind: 'length', per: q(12), name: 'lin ft' },
    m: { kind: 'length', per: q(5000, 127), name: 'm' },
    'in': { kind: 'length', per: q(1), name: 'in' },
    mm: { kind: 'length', per: q(5, 127), name: 'mm' },
    sqft: { kind: 'area', per: q(144), name: 'sq ft' },
    sqyd: { kind: 'area', per: q(1296), name: 'sq yd' },
    m2: { kind: 'area', per: q(25000000, 16129), name: 'm²' },
    cuft: { kind: 'volume', per: q(1728), name: 'cu ft' },
    cy: { kind: 'volume', per: q(46656), name: 'cu yd' },
    m3: { kind: 'volume', per: q(125000000000n, 2048383n), name: 'm³' },
    ea: { kind: 'count', per: q(1), name: 'each' },
    kg: { kind: 'weight', per: q(1), name: 'kg' },
    lb: { kind: 'weight', per: q(45359237, 100000000), name: 'lb' },
    ton: { kind: 'weight', per: q(45359237, 50000), name: 'US ton' },   // 2,000 lb
    t: { kind: 'weight', per: q(1000), name: 'tonne' }
  };
  /* A base quantity (square inches, say) as a number of `unit`. */
  function to(base, unit) { return div(base, UNITS[unit].per); }
  function from(amount, unit) { return mul(amount, UNITS[unit].per); }

  /* A length as people write it, in inches: 4", 8', 12'-6 1/2", 3.5 in, 100 mm,
   * 2.4m, 2,4 m, 10 cm. A bare number takes `unit` when one is given. Null if
   * unclear: 3,800 mm could be 3800 or 3.8, so it is not guessed at. */
  function parseLength(text, unit) {
    if (typeof text !== 'string') return null;
    var s = text.trim().replace(/[\u2018\u2019\u2032]/g, "'").replace(/[\u201c\u201d\u2033]|''/g, '"')
      .replace(/[\u2013\u2014]/g, '-').replace(/\s+/g, ' ').toLowerCase();
    var NUM = '(\\d{1,9}(?:\\.\\d{1,6})?|\\.\\d{1,6})', FRAC = '(\\d{1,3})\\/(\\d{1,3})', m;
    function frac(n, d) { return BigInt(d) === 0n || BigInt(n) >= BigInt(d) ? null : q(BigInt(n), BigInt(d)); }
    function sum(a, b) { return a && b ? add(a, b) : null; }
    function inches(whole, n, d) {
      var base = whole === undefined ? ZERO : parse(whole);
      if (n === undefined) return base;
      if (whole !== undefined && whole.indexOf('.') >= 0) return null;
      return sum(base, frac(n, d));
    }
    m = /^(\d{1,9}|(?=\.))(?:\.(\d{1,6})|,(\d{1,2}))? ?(mm|cm|m|met(?:er|re)s?)$/.exec(s);
    if (m) return mul(parse(m[1] + (m[2] || m[3] ? '.' + (m[2] || m[3]) : '')), { mm: q(5, 127), cm: q(50, 127) }[m[4]] || q(5000, 127));
    /* Feet, then optional inches. */
    m = new RegExp('^' + NUM + " ?(?:'|ft|feet|foot)$").exec(s);
    if (m) return mul(parse(m[1]), q(12));
    m = new RegExp("^(\\d{1,7}) ?(?:'|ft|feet|foot) ?-? ?(?:" + NUM + '(?:[ -]' + FRAC + ')?|' + FRAC + ') ?(?:"|in|inch|inches)?$').exec(s);
    if (m && !/(?:'|t) ?\.\d+$/.test(s)) {   // 12'.5 could be half an inch or half a foot
      var rest = m[2] !== undefined ? inches(m[2], m[3], m[4]) : inches(undefined, m[5], m[6]);
      if (!rest || cmp(rest, q(12)) >= 0) return null;
      return add(q(BigInt(m[1]) * 12n), rest);
    }
    m = new RegExp('^(?:' + NUM + '(?:[ -]' + FRAC + ')?|' + FRAC + ') ?(?:"|in|inch|inches)$').exec(s);
    if (m) return m[1] !== undefined ? inches(m[1], m[2], m[3]) : inches(undefined, m[4], m[5]);
    if (unit && UNITS[unit] && UNITS[unit].kind === 'length') {
      var bare = parse(s);
      if (bare) return from(bare, unit);
    }
    return null;
  }

  /* Feet and inches to the nearest sixteenth, as lettered on drawings. */
  function feetInches(a) {
    var s = halfUp(mul(a, q(16))), sign = s < 0n ? '-' : '';
    if (s < 0n) s = -s;
    var feet = s / 192n, rest = s % 192n, whole = rest / 16n, part = rest % 16n;
    var text = sign + group(feet.toString()) + "'-" + whole;
    if (part) {
      var den = 16n;
      while (part % 2n === 0n) { part /= 2n; den /= 2n; }
      text += ' ' + part + '/' + den;
    }
    return text + '"';
  }

  return { q: q, ZERO: ZERO, ONE: ONE, add: add, sub: sub, mul: mul, div: div, cmp: cmp, ceil: ceil, halfUp: halfUp,
    str: str, parse: parse, near: near, group: group, fixed: fixed, tidy: tidy, money: money,
    UNITS: UNITS, to: to, from: from, parseLength: parseLength, feetInches: feetInches };
})();
if (typeof module !== 'undefined') module.exports = QExact;
