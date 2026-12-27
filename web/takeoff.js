/* takeoff.js: from marks on a drawing to order quantities.
 *
 * Scales, shapes traced by hand, the list of amounts a quote can draw on,
 * the arithmetic that turns an amount into sheets, bags or cubic metres, and
 * the saved forms of all of it. No page, no drawing, no money in here.
 *
 * Points are page points as floats, in the frame the engine and pageview.js
 * share: a page's UserUnit is already multiplied in, so 72 of them are always
 * one inch of paper. They become exact fractions (exact.js)
 * once, when a shape is measured: lengths to 1/16 inch, areas to 1 square
 * inch. Anything that could give a believable wrong amount, such as a shape
 * traced twice, gets a sentence saying what to fix and no amount. */
var QTakeoff = (function () {
  'use strict';
  var X = typeof QExact !== 'undefined' ? QExact : require('./exact.js');

  function num(a) { return Number(a[0]) / Number(a[1]); }
  function finite(n) { return typeof n === 'number' && isFinite(n); }
  function isPoint(p) { return Array.isArray(p) && p.length === 2 && finite(p[0]) && finite(p[1]) && Math.abs(p[0]) <= 1e6 && Math.abs(p[1]) <= 1e6; }
  function gap(a, b) { return Math.hypot(a[0] - b[0], a[1] - b[1]); }
  function squash(s) { return String(s).trim().replace(/\s+/g, ' ').toLowerCase(); }

  /* ---- Scale ----------------------------------------------------------------- */

  var MIN_LINE = 36;       // half an inch of paper: any shorter and a click is worth too much
  var AGREE = 0.01;        // two dimensions agree when they are this close

  /* For a picker. Every entry can be handed to printedScale. */
  var SCALES = ['1/16" = 1\'-0"', '3/32" = 1\'-0"', '1/8" = 1\'-0"', '3/16" = 1\'-0"', '1/4" = 1\'-0"', '3/8" = 1\'-0"', '1/2" = 1\'-0"',
    '3/4" = 1\'-0"', '1" = 1\'-0"', '1 1/2" = 1\'-0"', '3" = 1\'-0"',
    '1" = 10\'-0"', '1" = 20\'-0"', '1" = 30\'-0"', '1" = 40\'-0"', '1" = 50\'-0"', '1" = 60\'-0"', '1" = 100\'-0"',
    '1:5', '1:10', '1:20', '1:25', '1:50', '1:75', '1:100', '1:125', '1:150', '1:200', '1:250', '1:500', '1:1000'];
  var USUAL = null;

  function plain(text) {
    var glyph = { '\u00bc': '1/4', '\u00bd': '1/2', '\u00be': '3/4', '\u215b': '1/8', '\u215c': '3/8', '\u215d': '5/8', '\u215e': '7/8' };
    return String(text).replace(/(\d?)([\u00bc\u00bd\u00be\u215b-\u215e])/g, function (all, whole, g) { return (whole ? whole + ' ' : '') + glyph[g]; })
      .replace(/[\u2018\u2019\u2032]/g, "'").replace(/[\u201c\u201d\u2033]|''/g, '"').replace(/[\u2013\u2014\u2212]/g, '-')
      .replace(/[\u2236\uff1a]/g, ':').replace(/[\u2044\u2215]/g, '/').replace(/\s+/g, ' ').trim();
  }
  function mixed(a) {
    var whole = a[0] / a[1], rest = a[0] % a[1];
    return (whole || !rest ? whole + (rest ? ' ' : '') : '') + (rest ? rest + '/' + a[1] : '') + '"';
  }

  /* 'SCALE: 1/4" = 1\'-0"' or '1:50 @ A1' as {ratio, label}, or null. */
  function ratioOf(text) {
    var s = plain(text).replace(/^scale\s*[:=]?\s*/i, ''), m, ratio, label;
    m = /^1 ?: ?(\d{1,5}|\d{1,2},\d{3})(?: ?(?:@|at|on)? ?\(?(a[0-4])\)?)?$/i.exec(s);
    if (m) {
      ratio = X.q(BigInt(m[1].replace(',', '')));
      label = '1:' + ratio[0] + (m[2] ? ' @ ' + m[2].toUpperCase() : '');
    } else {
      var side = s.split('=');
      if (side.length !== 2) return null;
      var paper = X.parseLength(side[0].trim()), real = X.parseLength(side[1].trim());
      if (!paper || !real || X.cmp(paper, X.ZERO) <= 0) return null;
      /* 1' = 20' and 1/4" = 1" are slips for 1" = 20' and 1/4" = 1': twelve
       * times too small. Paper is never lettered in feet, nor a building in
       * inches alone. */
      if (/'|f/i.test(side[0]) || X.cmp(paper, X.q(12)) > 0 || (/"|in/i.test(side[1]) && !/'|f/i.test(side[1]))) return null;
      ratio = X.div(real, paper);
      /* Tidied only when that loses nothing, so a label always reads back. */
      label = /"|in/i.test(side[0]) && 64n % paper[1] === 0n && 16n % real[1] === 0n
        ? mixed(paper) + ' = ' + X.feetInches(real).replace(/,/g, '') : side[0].trim() + ' = ' + side[1].trim();
    }
    /* Full size to 1" = 1000'. Outside that it was not a drawing scale. */
    if (X.cmp(ratio, X.ONE) < 0 || X.cmp(ratio, X.q(12000)) > 0) return null;
    return { ratio: ratio, label: label };
  }

  /* No UserUnit here on purpose: the points already carry it, and applying it
   * twice would double every length. */
  function printedScale(text) {
    var r = typeof text === 'string' ? ratioOf(text) : null;
    if (!r) return null;
    return { inchesPerPoint: num(r.ratio) / 72, how: 'printed', label: r.label, check: null };
  }

  function inchesOf(length) {
    var n = Array.isArray(length) ? num(length) : length;
    return finite(n) && n > 0 ? n : 0;
  }
  /* In the units it was typed in, so a slip of the unit shows. */
  function lengthText(inches, metric) {
    if (metric) { var mm = X.near(inches * 25.4, 1); return mm ? X.tidy(X.div(mm, X.q(1000)), 3) + ' m' : 'far too long'; }
    var a = X.near(inches, 16);
    return a ? X.feetInches(a) : 'far too long';
  }

  /* From two clicks on a dimension somebody can read. Null when the clicks are
   * too close together to be worth anything, or the length would make a drawing
   * bigger than life or smaller than any map: that is a slip of the unit. */
  function measuredScale(p1, p2, length, metric) {
    var want = inchesOf(length);
    if (!isPoint(p1) || !isPoint(p2) || !want || gap(p1, p2) < MIN_LINE) return null;
    var per = want / gap(p1, p2);
    if (per * 72 < 0.9 || per * 72 > 13000) return null;
    var scale = { inchesPerPoint: per, how: 'measured', label: 'set from a ' + lengthText(want, metric) + ' dimension', check: null,
      line: [[p1[0], p1[1]], [p2[0], p2[1]]] };
    return usable(scale) ? scale : null;
  }
  function usable(scale) { return !!scale && finite(scale.inchesPerPoint) && scale.inchesPerPoint > 1e-4 && scale.inchesPerPoint < 1e4; }

  /* The same scale with `check` filled in. A failed check stops measuring. */
  /* Which way a line runs. Paper is squeezed along one side or the other. */
  function way(a, b) { return Math.abs(a[0] - b[0]) >= Math.abs(a[1] - b[1]) ? 'x' : 'y'; }
  function oneWay(scale) { return !!scale && !!scale.line && !!scale.check && scale.check.ok && scale.check.way === way(scale.line[0], scale.line[1]); }

  function checkScale(scale, p1, p2, length, metric) {
    var before = scale && scale.check;
    function mark(ok, error, label) {
      var out = { inchesPerPoint: scale.inchesPerPoint, how: scale.how, label: scale.label, check: { ok: ok, error: error, label: label } };
      if (error !== null) out.check.way = way(p1, p2);
      if (scale.line) out.line = scale.line;
      return out;
    }
    if (!usable(scale)) return null;
    var want = inchesOf(length);
    if (!isPoint(p1) || !isPoint(p2) || !want) return mark(false, null, 'That check could not be read. Check again against a dimension you can read.');
    if (gap(p1, p2) < MIN_LINE) return mark(false, null, 'That dimension is too short to check with. Pick a longer one.');
    var l = scale.line;
    if (l && Math.min(Math.max(gap(l[0], p1), gap(l[1], p2)), Math.max(gap(l[0], p2), gap(l[1], p1))) < 6) {
      return mark(false, null, 'That is the dimension the scale was set from, so it proves nothing. Pick a different one.');
    }
    var got = gap(p1, p2) * scale.inchesPerPoint, error = got / want - 1;
    var says = 'The drawing says ' + lengthText(want, metric) + ' and this scale gives ' + lengthText(got, metric);
    if (Math.abs(error) <= AGREE) {
      var same = scale.line && way(scale.line[0], scale.line[1]) === way(p1, p2), out;
      /* A dimension across says nothing about one that failed going up. */
      if (before && !before.ok && before.way && before.way !== way(p1, p2)) {
        var also = ' A dimension running the other way does agree, so the sheet may be squeezed one way. Areas and lengths from it would be wrong.';
        out = mark(false, before.error, before.label.replace(also, '') + also);
        out.check.way = before.way;
        return out;
      }
      /* Nor does it take back one that already passed. */
      if (same && before && before.ok && before.way && before.way !== way(p1, p2)) { out = mark(true, before.error, before.label); out.check.way = before.way; return out; }
      return mark(true, error, 'Checked. ' + says + '.' + (same ? ' Both dimensions run the same way. Check one running the other way too, in case the sheet was squeezed.' : ''));
    }
    var times = want / got, hint = '';
    [[2, 'half size'], [Math.SQRT2, 'one paper size smaller'], [0.5, 'double size'], [Math.SQRT1_2, 'one paper size larger']].forEach(function (k) {
      if (Math.abs(times / k[0] - 1) < 0.02) hint = ' The sheet may have been printed at ' + k[1] + '.';
    });
    var off = Math.abs(error) * 100;
    return mark(false, error, says + ', which is ' + (off >= 1000 ? 'nowhere near' : off.toFixed(off < 10 ? 1 : 0) + '% too ' + (error > 0 ? 'long' : 'short')) + '.' + hint +
      ' Do not measure with this scale. Zoom in and click closer to the ends, or set it again from another dimension.');
  }

  function accepted(report) { return !!report && report.status === 'ACCEPTED' && !!report.takeoff && !!report.grid; }

  /* The engine has already proven both directions. This only reads it off. */
  function sheetScale(report) {
    if (!accepted(report)) return null;
    try {
      var per = ['x', 'y'].map(function (axis) {
        var g = report.grid[axis], n = g.pt.length - 1;
        return num(X.sub(big(g.inches[n]), big(g.inches[0]))) / (g.pt[n] - g.pt[0]);
      });
      var mean = (per[0] + per[1]) / 2;
      if (!(mean > 0) || Math.abs(per[0] - per[1]) > 0.005 * mean) return null;
      var words = ratioOf(report.title.text);
      return { inchesPerPoint: mean, how: 'sheet', label: words ? words.label : String(report.title.text),
        check: { ok: true, error: 0, label: 'Proven from the dimensions on the drawing.' } };
    } catch (e) { return null; }
  }

  /* Scales lettered on the page, most often seen first. These are only offered
   * to a person: a sheet of details has several, and one picks by eye. */
  function findScales(items) {
    if (!USUAL) {
      USUAL = {};
      SCALES.concat('1:1', '1:2', '1" = 200\'').forEach(function (s) { USUAL[X.str(ratioOf(s).ratio)] = true; });
    }
    var found = [], at = {};
    function put(key, make, item) {
      if (at[key]) { at[key].seen++; return; }
      at[key] = make();
      at[key].seen = 1;
      at[key].x = item.x;
      at[key].y = item.y;
      found.push(at[key]);
    }
    function offer(words, item) {
      var r = ratioOf(words);
      if (!r || !USUAL[X.str(r.ratio)]) return false;
      put(r.label, function () { return { label: r.label, scale: printedScale(r.label), nts: false }; }, item);
      return true;
    }
    var FEET = /(^|[^\d\/.])(?:(\d{1,2})[ -])?(\d{1,2}(?:\/\d{1,2})?) ?(?:"|in\b|inch\b) ?= ?(\d{1,4}) ?(?:'|ft\b|feet\b|foot\b)(?: ?-? ?0 ?"?)?(?! ?-? ?[\d\/])/gi;
    var RATIO = /(^|[^\d:.\/])1 ?: ?(\d{1,2},\d{3}|\d{1,5})(?![\d:.\/]|,\d\d)(?: ?@? ?\(?(a[0-4])\b)?/gi;
    var SLOPE = /slope|ramp|grade|gradient|fall|pitch|mix|batter/i;
    function look(text, item, near) {
      var hit = false, m;
      FEET.lastIndex = RATIO.lastIndex = 0;
      while ((m = FEET.exec(text))) {
        /* '3 1/4" = 1\'-0"' is detail 3 at a quarter inch, not 3 1/4 inches. */
        var right = '" = ' + m[4] + "'-0\"";
        if ((m[2] && m[3].indexOf('/') > 0 && offer(m[2] + ' ' + m[3] + right, item)) || offer(m[3] + right, item)) hit = true;
      }
      while ((m = RATIO.exec(text))) {
        if (SLOPE.test(near) && !/scale/i.test(near)) continue;
        if (offer('1:' + m[2] + (m[3] ? ' @ ' + m[3] : ''), item)) hit = true;
      }
      return hit;
    }
    var list = (items || []).filter(function (t) { return t && typeof t.str === 'string' && t.str.trim(); });
    var text = list.map(function (t) { return plain(t.str.slice(0, 400)); });
    var whole = list.map(function (t, i) {
      if (/\bn\.? ?t\.? ?s\b|not to scale/i.test(text[i])) put('nts', function () { return { label: 'Not to scale', scale: null, nts: true }; }, t);
      return look(text[i], t, (text[i - 1] || '') + ' ' + text[i]);
    });
    /* Lettering often arrives in pieces: '1/4"', '=', '1\'-0"'. */
    var BIT = /^[\d \/'"=:.@a-]{1,14}$/i;
    for (var i = 0; i < list.length; i++) {
      if (whole[i] || !/^\d/.test(text[i]) || !BIT.test(text[i])) continue;
      for (var j = i + 1, tight = text[i], loose = text[i]; j < list.length && j < i + 10; j++) {
        var level = Math.abs(list[j].y - list[j - 1].y) < 2 || Math.abs(list[j].x - list[j - 1].x) < 2;
        if (whole[j] || !level || !BIT.test(text[j])) break;
        tight += text[j];
        loose += ' ' + text[j];
        if (look(loose, list[i], (text[i - 1] || '') + ' ' + loose) || look(tight, list[i], (text[i - 1] || '') + ' ' + tight)) break;
      }
    }
    return found.sort(function (a, b) { return a.nts - b.nts || b.seen - a.seen; });
  }

  /* ---- Shapes traced by hand ------------------------------------------------- */

  var CLICK = 1.5;         // page points: as closely as a corner can be clicked

  /* Corners without repeats closer than half a point. */
  function corners(pts, loop) {
    var out = [];
    pts.forEach(function (p) { if (!out.length || gap(out[out.length - 1], p) > 0.5) out.push(p); });
    while (loop && out.length > 1 && gap(out[0], out[out.length - 1]) <= 0.5) out.pop();
    return out;
  }

  function side(a, b, p) { return (b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]); }
  function within(a, b, p) {
    return Math.min(a[0], b[0]) <= p[0] && p[0] <= Math.max(a[0], b[0]) && Math.min(a[1], b[1]) <= p[1] && p[1] <= Math.max(a[1], b[1]);
  }
  /* Whether two closed segments touch at all. */
  function meet(a, b, c, d) {
    if (Math.max(a[0], b[0]) < Math.min(c[0], d[0]) || Math.max(c[0], d[0]) < Math.min(a[0], b[0]) ||
        Math.max(a[1], b[1]) < Math.min(c[1], d[1]) || Math.max(c[1], d[1]) < Math.min(a[1], b[1])) return false;
    var s1 = side(a, b, c), s2 = side(a, b, d), s3 = side(c, d, a), s4 = side(c, d, b);
    if (((s1 > 0 && s2 < 0) || (s1 < 0 && s2 > 0)) && ((s3 > 0 && s4 < 0) || (s3 < 0 && s4 > 0))) return true;
    return (s1 === 0 && within(a, b, c)) || (s2 === 0 && within(a, b, d)) || (s3 === 0 && within(c, d, a)) || (s4 === 0 && within(c, d, b));
  }
  function crossesItself(c) {
    var n = c.length;
    for (var i = 0; i < n; i++) {
      for (var j = i + 2; j < n; j++) {
        if (i === 0 && j === n - 1) continue;
        if (meet(c[i], c[i + 1], c[j], c[(j + 1) % n])) return true;
      }
    }
    return false;
  }

  /* Square points, the same to the last bit wherever the trace began and
   * whichever way it went round. */
  function shoelace(pts) {
    var n = pts.length, first = 0, i, sum = 0;
    for (i = 1; i < n; i++) if (pts[i][0] < pts[first][0] || (pts[i][0] === pts[first][0] && pts[i][1] < pts[first][1])) first = i;
    var next = pts[(first + 1) % n], prev = pts[(first + n - 1) % n];
    var step = next[0] < prev[0] || (next[0] === prev[0] && next[1] < prev[1]) ? 1 : n - 1, o = pts[first];
    for (i = 1; i < n - 1; i++) {
      var a = pts[(first + i * step) % n], b = pts[(first + (i + 1) * step) % n];
      sum += (a[0] - o[0]) * (b[1] - o[1]) - (b[0] - o[0]) * (a[1] - o[1]);
    }
    return Math.abs(sum) / 2;
  }

  /* Kept on the array: every pair of shapes asks for it. */
  function bounds(pts) {
    if (pts.box) return pts.box;
    var b = [Infinity, Infinity, -Infinity, -Infinity];
    pts.forEach(function (p) {
      b[0] = Math.min(b[0], p[0]); b[1] = Math.min(b[1], p[1]);
      b[2] = Math.max(b[2], p[0]); b[3] = Math.max(b[3], p[1]);
    });
    return (pts.box = b);
  }

  /* The area two outlines share. Cut both into level strips at every corner
   * and crossing: inside a strip every edge is straight and none cross, so the
   * shared width halfway up, times the height, is the shared area. */
  function shared(P, Q) {
    var a = bounds(P), b = bounds(Q);
    if (a[2] <= b[0] || b[2] <= a[0] || a[3] <= b[1] || b[3] <= a[1]) return 0;
    var low = Math.max(a[1], b[1]), high = Math.min(a[3], b[3]), cuts = [low, high];
    function cut(y) { if (y > low && y < high) cuts.push(y); }
    P.concat(Q).forEach(function (p) { cut(p[1]); });
    P.forEach(function (p, i) {
      var p2 = P[(i + 1) % P.length], dx = p2[0] - p[0], dy = p2[1] - p[1];
      Q.forEach(function (q, j) {
        var q2 = Q[(j + 1) % Q.length], ex = q2[0] - q[0], ey = q2[1] - q[1], det = dx * ey - dy * ex;
        if (!det) return;
        var t = ((q[0] - p[0]) * ey - (q[1] - p[1]) * ex) / det, u = ((q[0] - p[0]) * dy - (q[1] - p[1]) * dx) / det;
        if (t >= 0 && t <= 1 && u >= 0 && u <= 1) cut(p[1] + t * dy);
      });
    });
    function across(R, y) {
      var xs = [];
      R.forEach(function (r, i) {
        var s = R[(i + 1) % R.length];
        if ((r[1] > y) !== (s[1] > y)) xs.push(r[0] + (s[0] - r[0]) * (y - r[1]) / (s[1] - r[1]));
      });
      return xs.sort(function (m, n) { return m - n; });
    }
    cuts.sort(function (m, n) { return m - n; });
    var area = 0;
    for (var k = 1; k < cuts.length; k++) {
      var h = cuts[k] - cuts[k - 1];
      if (h < 1e-9) continue;
      var y = cuts[k - 1] + h / 2, u = across(P, y), v = across(Q, y), width = 0;
      for (var i = 0, j = 0; i + 1 < u.length && j + 1 < v.length;) {
        width += Math.max(0, Math.min(u[i + 1], v[j + 1]) - Math.max(u[i], v[j]));
        if (u[i + 1] < v[j + 1]) i += 2; else j += 2;
      }
      area += width * h;
    }
    return area;
  }
  /* The sliver that careful clicking along a shared edge can leave. */
  function sliver(pts) {
    var b = bounds(pts);
    return Math.max(0.01 * shoelace(pts), CLICK * Math.max(b[2] - b[0], b[3] - b[1]));
  }

  function overlap(P, Q) {
    var area = shared(P, Q);
    return area > 0 && area > Math.min(sliver(P), sliver(Q));
  }

  /* Whether any stretch of line has been traced over twice: 6 points
   * in one go, or enough short steps of a curve to matter. The small overlaps
   * where lines join are let through. */
  function doubled(runs) {
    var segs = [], all = 0, twice = 0;
    runs.forEach(function (c, run) {
      for (var i = 1; i < c.length; i++) {
        var a = c[i - 1], b = c[i], len = gap(a, b);
        all += len;
        segs.push({ run: run, at: i, a: a, b: b, len: len, x: (b[0] - a[0]) / len, y: (b[1] - a[1]) / len, lo: Math.min(a[0], b[0]), hi: Math.max(a[0], b[0]) });
      }
    });
    segs.sort(function (s, t) { return s.lo - t.lo; });
    for (var i = 0; i < segs.length; i++) {
      var s = segs[i];
      for (var j = i + 1; j < segs.length && segs[j].lo <= s.hi + CLICK; j++) {
        var t = segs[j], along = s.x * t.x + s.y * t.y;
        if (Math.abs(along) < 0.97) continue;      // about 14 degrees apart: they only cross
        var cx = t.a[0] - s.a[0], cy = t.a[1] - s.a[1], from = cx * s.x + cy * s.y, to = from + along * t.len;
        var lo = Math.max(0, Math.min(from, to)), hi = Math.min(s.len, Math.max(from, to));
        if (hi <= lo || (hi - lo <= 6 && s.run === t.run && Math.abs(s.at - t.at) === 1)) continue;
        var off = cy * s.x - cx * s.y, lean = (s.x * t.y - s.y * t.x) / along;
        if (Math.abs(off + lean * (lo - from)) > CLICK || Math.abs(off + lean * (hi - from)) > CLICK) continue;
        if (hi - lo > 6) return true;
        twice += hi - lo;
      }
    }
    return twice > Math.max(6, 0.02 * all);
  }

  var NO_SCALE = 'Set the scale of this sheet first.';
  function no(problem) { return { value: null, problem: problem }; }
  function yes(value) { return value ? { value: value, problem: null } : no('This is too large to be right. Check the scale.'); }
  function scaleProblem(scale) {
    if (!usable(scale)) return NO_SCALE;
    if (scale.check && !scale.check.ok) return 'The scale failed its check, so nothing is measured with it. Set the scale again.';
    return null;
  }
  function readable(pts) { return Array.isArray(pts) && pts.every(isPoint); }

  /* Marks closer than this are one mark clicked twice. */
  function marks(pts) {
    var cell = {}, kept = 0;
    pts.forEach(function (p) {
      var cx = Math.floor(p[0] / 2), cy = Math.floor(p[1] / 2), i, j;
      for (i = -1; i <= 1; i++) {
        for (j = -1; j <= 1; j++) {
          var there = cell[(cx + i) + ',' + (cy + j)];
          if (there && there.some(function (o) { return gap(o, p) < 2; })) return;
        }
      }
      (cell[cx + ',' + cy] = cell[cx + ',' + cy] || []).push(p);
      kept++;
    });
    return kept;
  }

  /* One shape on its own. A cut-out gives the size of the hole. */
  function measureShape(kind, shape, scale) {
    var pts = shape && shape.pts, c;
    if (!readable(pts)) return no('This shape could not be read. Delete it and trace it again.');
    if (shape.minus && kind !== 'area') return no('Only an area can have a cut-out.');
    if (kind === 'count') return pts.length ? yes(X.q(marks(pts))) : no('Nothing is marked yet.');
    if (kind !== 'length' && kind !== 'area') return no('This shape could not be read. Delete it and trace it again.');
    var bad = scaleProblem(scale);
    if (bad) return no(bad);
    if (kind === 'length') {
      if (corners(pts, false).length < 2) return no('A line needs two ends. Finish it or delete it.');
      if (doubled([corners(pts, false)])) return no('Part of this line goes over itself, so it would count twice. Trace each stretch once.');
      /* Sorted, so the sum is the same traced from either end. */
      var legs = [];
      for (var i = 1; i < pts.length; i++) legs.push(gap(pts[i - 1], pts[i]));
      var sum = legs.sort(function (a, b) { return a - b; }).reduce(function (a, b) { return a + b; }, 0);
      var long = X.near(sum * scale.inchesPerPoint, 16);
      return long && long[0] === 0n ? no('This line is too short to measure.') : yes(long);
    }
    c = corners(pts, true);
    if (c.length < 3) return no('An area needs at least three corners. Finish it or delete it.');
    if (crossesItself(c)) return no('The outline crosses or touches itself, so its area would be wrong. While tracing, Undo takes back the last corner.');
    var area = X.near(shoelace(pts) * scale.inchesPerPoint * scale.inchesPerPoint, 1);
    return area && area[0] === 0n ? no('This outline has no area. Trace it again.') : yes(area);
  }

  /* The whole measurement: every shape added up, cut-outs taken away. */
  function measure(group, scale) {
    var kind = group && group.kind, shapes = group && group.shapes;
    if (['length', 'area', 'count'].indexOf(kind) < 0 || !Array.isArray(shapes)) return no('This measurement could not be read. Delete it and trace it again.');
    shapes = shapes.filter(function (s) { return !(s && Array.isArray(s.pts) && !s.pts.length); });
    if (!shapes.length) return no('Nothing is traced yet.');
    var total = X.ZERO, i, j;
    for (i = 0; i < shapes.length; i++) {
      var one = measureShape(kind, shapes[i], scale);
      if (!one.value) return one;
      total = shapes[i].minus ? X.sub(total, one.value) : X.add(total, one.value);
    }
    if (kind === 'count') return yes(X.q(marks([].concat.apply([], shapes.map(function (s) { return s.pts; })))));
    var lines = shapes.map(function (s) { return corners(s.pts, kind === 'area'); });
    if (kind === 'length') {
      return doubled(lines) ? no('Two of these lines run over each other, so that stretch would count twice. Delete one.') : yes(total);
    }
    var solid = lines.filter(function (c, k) { return !shapes[k].minus; }), holes = lines.filter(function (c, k) { return shapes[k].minus; });
    if (!solid.length) return no('There is only a cut-out here. Trace the area it is cut from.');
    for (i = 0; i < solid.length; i++) {
      for (j = i + 1; j < solid.length; j++) {
        if (overlap(solid[i], solid[j])) return no('Two of these areas overlap, so the overlap would count twice. Delete one and trace it again.');
      }
    }
    for (i = 0; i < holes.length; i++) {
      for (j = i + 1; j < holes.length; j++) {
        if (overlap(holes[i], holes[j])) return no('Two cut-outs overlap, so the overlap would come off twice. Delete one and trace it again.');
      }
      var covered = solid.reduce(function (sum, c) { return sum + shared(holes[i], c); }, 0);
      if (shoelace(holes[i]) - covered > sliver(holes[i])) return no('A cut-out reaches outside the area it is cut from. Delete it and trace it inside.');
    }
    return X.cmp(total, X.ZERO) > 0 ? yes(total) : no('The cut-outs take away the whole area.');
  }

  /* Once around the outside of a traced area, for a wall or a baseboard. Pieces
   * that share a side would count it twice, so then there is no answer. */
  function around(group, scale) {
    var whole = measure(group, scale);
    if (!whole.value) return whole;
    var loops = group.shapes.filter(function (s) { return !s.minus && s.pts.length; }).map(function (s) {
      var c = corners(s.pts, true);
      return { pts: c.concat([c[0]]), minus: false };
    });
    var r = measure({ kind: 'length', shapes: loops }, scale);
    return r.value ? r : no('Pieces of this area share a side, which would count twice. Trace this length by itself.');
  }

  /* ---- Snapping --------------------------------------------------------------- */

  /* near(x, y, radius) is the closest line end or crossing as [x, y], or null. */
  function makeSnapper(strokes) {
    var n = Math.floor(strokes.length / 5), i, k, x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity, run = 0, ok = new Uint8Array(n);
    for (i = 0; i < n; i++) {
      k = 5 * i;
      var a = strokes[k], b = strokes[k + 1], c = strokes[k + 2], d = strokes[k + 3];
      if (!isFinite(a + b + c + d)) continue;
      ok[i] = 1;
      if (a < x0) x0 = a; if (a > x1) x1 = a; if (c < x0) x0 = c; if (c > x1) x1 = c;
      if (b < y0) y0 = b; if (b > y1) y1 = b; if (d < y0) y0 = d; if (d > y1) y1 = d;
      run += Math.abs(c - a) + Math.abs(d - b);
    }
    if (!(x1 >= x0)) return { near: function () { return null; } };
    /* Cells small enough to search quickly, large enough that long hatching
     * does not fill the table. */
    var w = x1 - x0, h = y1 - y0;
    var size = Math.max(4, run / (4 * n + 4000), Math.sqrt(w * h / 400000), w / 4000, h / 4000);
    var cols = Math.floor(w / size) + 1, rows = Math.floor(h / size) + 1;
    var start = new Int32Array(cols * rows + 1), list = null;
    function col(x) { return Math.min(cols - 1, Math.max(0, Math.floor((x - x0) / size))); }
    function row(y) { return Math.min(rows - 1, Math.max(0, Math.floor((y - y0) / size))); }
    /* Every cell a stroke passes through, a column at a time. */
    function fill(put) {
      for (var i = 0; i < n; i++) {
        if (!ok[i]) continue;
        var k = 5 * i, ax = strokes[k], ay = strokes[k + 1], bx = strokes[k + 2], by = strokes[k + 3], t;
        if (ax > bx) { t = ax; ax = bx; bx = t; t = ay; ay = by; by = t; }
        var c0 = col(ax), c1 = col(bx), slope = bx > ax ? (by - ay) / (bx - ax) : 0;
        for (var c = c0; c <= c1; c++) {
          var ya = c === c0 ? ay : ay + slope * (x0 + c * size - ax), yb = c === c1 ? by : ay + slope * (x0 + (c + 1) * size - ax);
          var r0 = row(Math.min(ya, yb) - 1e-3), r1 = row(Math.max(ya, yb) + 1e-3);
          for (var r = r0; r <= r1; r++) put(r * cols + c, i);
        }
      }
    }
    fill(function (cell) { start[cell + 1]++; });
    for (i = 0; i < cols * rows; i++) start[i + 1] += start[i];
    list = new Int32Array(start[cols * rows]);
    var at = start.slice(0, cols * rows);
    fill(function (cell, i) { list[at[cell]++] = i; });
    var seen = new Int32Array(n), turn = 0;

    function near(x, y, radius) {
      if (!isFinite(x + y) || !(radius > 0)) return null;
      if (x + radius < x0 || x - radius > x1 || y + radius < y0 || y - radius > y1) return null;
      turn++;
      var best = radius * radius, hit = null, close = [], c0 = col(x - radius), c1 = col(x + radius), r0 = row(y - radius), r1 = row(y + radius);
      function end(ex, ey) {
        var d = (ex - x) * (ex - x) + (ey - y) * (ey - y);
        if (d <= best) { best = d; hit = [ex, ey]; }
      }
      for (var r = r0; r <= r1; r++) {
        for (var c = c0; c <= c1; c++) {
          for (var p = start[r * cols + c], q = start[r * cols + c + 1]; p < q; p++) {
            var i = list[p], k = 5 * i;
            if (seen[i] === turn) continue;
            seen[i] = turn;
            end(strokes[k], strokes[k + 1]);
            end(strokes[k + 2], strokes[k + 3]);
            close.push(i);
          }
        }
      }
      /* A crossing nearer than the best end needs both its lines nearer too. */
      var pass = [];
      close.forEach(function (i) {
        var k = 5 * i, ax = strokes[k], ay = strokes[k + 1], dx = strokes[k + 2] - ax, dy = strokes[k + 3] - ay, len = dx * dx + dy * dy;
        if (!len) return;
        var t = Math.min(1, Math.max(0, ((x - ax) * dx + (y - ay) * dy) / len));
        var ex = ax + t * dx - x, ey = ay + t * dy - y, d = ex * ex + ey * ey;
        if (d < best) pass.push([d, ax, ay, dx, dy]);
      });
      pass.sort(function (a, b) { return a[0] - b[0]; });
      var most = Math.min(pass.length, 400);
      for (var m = 1; m < most && pass[m][0] < best; m++) {
        for (var o = 0; o < m; o++) {
          var s = pass[m], u = pass[o], det = s[3] * u[4] - s[4] * u[3];
          /* Lines within a degree or so of parallel cross nowhere useful. */
          if (det * det < 4e-4 * (s[3] * s[3] + s[4] * s[4]) * (u[3] * u[3] + u[4] * u[4])) continue;
          var ts = ((u[1] - s[1]) * u[4] - (u[2] - s[2]) * u[3]) / det, tu = ((u[1] - s[1]) * s[4] - (u[2] - s[2]) * s[3]) / det;
          if (ts < 0 || ts > 1 || tu < 0 || tu > 1) continue;
          var gx = s[1] + ts * s[3], gy = s[2] + ts * s[4], dd = (gx - x) * (gx - x) + (gy - y) * (gy - y);
          if (dd < best) { best = dd; hit = [gx, gy]; }
        }
      }
      return hit;
    }
    return { near: near };
  }

  /* `to`, moved onto the nearest level, plumb or 45 degree line from `from`. */
  function ortho(from, to) {
    var dx = to[0] - from[0], dy = to[1] - from[1], way = ((Math.round(Math.atan2(dy, dx) / (Math.PI / 4)) % 4) + 4) % 4;
    if (way === 0) return [to[0], from[1]];
    if (way === 2) return [from[0], to[1]];
    var s = way === 1 ? 1 : -1, d = (dx + s * dy) / 2;
    return [from[0] + d, from[1] + s * d];
  }

  /* ---- Amounts a quote can use -------------------------------------------------- */

  /* Engine figures can run past the 30 digits exact.js reads. */
  function big(s) {
    var m = /^(\d{1,400})(?:\/(\d{1,400}))?$/.exec(s);
    if (!m) throw new Error('unreadable figure');
    return X.q(BigInt(m[1]), BigInt(m[2] || '1'));
  }
  function total(list) { return list.reduce(X.add, X.ZERO); }
  function apart(a, b) { var d = X.sub(a, b); return d[0] < 0n ? X.sub(b, a) : d; }

  function inside(pts, x, y) {
    var hit = false;
    for (var i = 0, j = pts.length - 1; i < pts.length; j = i++) {
      var a = pts[i], b = pts[j];
      if ((a[1] > y) !== (b[1] > y) && x < (b[0] - a[0]) * (y - a[1]) / (b[1] - a[1]) + a[0]) hit = !hit;
    }
    return hit;
  }
  function titleCase(s) { return s.toLowerCase().replace(/\b[a-z]/g, function (c) { return c.toUpperCase(); }); }

  /* Room names in the order the report lists rooms, worded and numbered the
   * way the room table does it: lettering inside the room, else reading order. */
  function roomNames(report) {
    var gx = report.grid.x.pt, gy = report.grid.y.pt;
    var rooms = report.takeoff.rooms.map(function (room, i) {
      return { i: i, labels: [], pts: room.corners.map(function (c) { return [gx[c[0]], gy[c[1]]]; }),
        top: Math.max.apply(null, room.corners.map(function (c) { return c[1]; })), left: Math.min.apply(null, room.corners.map(function (c) { return c[0]; })) };
    });
    (report.notes || []).forEach(function (note) {
      var x = (note.bbox[0] + note.bbox[2]) / 2, y = (note.bbox[1] + note.bbox[3]) / 2;
      rooms.some(function (r) { return inside(r.pts, x, y) && r.labels.push({ text: note.text, x: x, y: y }); });
    });
    var names = [];
    rooms.sort(function (a, b) { return b.top - a.top || a.left - b.left; }).forEach(function (r, at) {
      var words = r.labels.sort(function (a, b) { return b.y - a.y || a.x - b.x; }).map(function (l) { return l.text; })
        .filter(function (t, i, all) { return all.indexOf(t) === i; });
      names[r.i] = words.length ? titleCase(words.slice(0, 3).join(', ')) : 'Room ' + (at + 1);
    });
    return names;
  }

  /* How many doors stand in the outside walls. A door's box has the wall line
   * for one side, so a door on both kinds of wall, or neither, means it cannot
   * be told, and then neither count is offered. */
  function outsideDoors(report) {
    var t = report.takeoff, gx = report.grid.x, gy = report.grid.y, ring = t.exterior_corners;
    function onRing(i0, j0, i1, j1) {
      return ring.some(function (a, k) {
        var b = ring[(k + 1) % ring.length];
        return a[0] === b[0] ? i0 === a[0] && i1 === a[0] && Math.min(j0, j1) >= Math.min(a[1], b[1]) && Math.max(j0, j1) <= Math.max(a[1], b[1])
          : j0 === a[1] && j1 === a[1] && Math.min(i0, i1) >= Math.min(a[0], b[0]) && Math.max(i0, i1) <= Math.max(a[0], b[0]);
      });
    }
    var walls = t.edges.map(function (e) {
      var i0 = gx.inches.indexOf(e[0]), j0 = gy.inches.indexOf(e[1]), i1 = gx.inches.indexOf(e[2]), j1 = gy.inches.indexOf(e[3]);
      if (Math.min(i0, j0, i1, j1) < 0) throw new Error('wall off the grid');
      return { plumb: i0 === i1, at: i0 === i1 ? gx.pt[i0] : gy.pt[j0], lo: i0 === i1 ? Math.min(gy.pt[j0], gy.pt[j1]) : Math.min(gx.pt[i0], gx.pt[i1]),
        hi: i0 === i1 ? Math.max(gy.pt[j0], gy.pt[j1]) : Math.max(gx.pt[i0], gx.pt[i1]), out: onRing(i0, j0, i1, j1) };
    });
    var out = 0, sure = true;
    t.openings.forEach(function (o) {
      if (o.kind !== 'door') return;
      var b = o.bbox, on = { yes: false, no: false };
      walls.forEach(function (w) {
        var near = w.plumb ? Math.min(Math.abs(b[0] - w.at), Math.abs(b[2] - w.at)) : Math.min(Math.abs(b[1] - w.at), Math.abs(b[3] - w.at));
        var lo = w.plumb ? b[1] : b[0], hi = w.plumb ? b[3] : b[2];
        if (near < 0.05 && lo > w.lo - 0.05 && hi < w.hi + 0.05) on[w.out ? 'yes' : 'no'] = true;
      });
      if (on.yes === on.no) sure = false;
      else if (on.yes) out++;
    });
    return sure ? out : null;
  }

  function verified(sheet, put) {
    var r = sheet.report, t = r.takeoff, rooms = t.rooms;
    var area = big(t.area), walls = big(t.wall_length), around = rooms.map(function (room) { return big(room.perimeter); }), areas = rooms.map(function (room) { return big(room.area); });
    /* The report has to add up here too before any of it reaches an order. */
    var edges = total(t.edges.map(function (e) { return X.add(apart(big(e[0]), big(e[2])), apart(big(e[1]), big(e[3]))); }));
    if (X.cmp(total(areas), area) || X.cmp(edges, walls)) throw new Error('report does not add up');
    /* An inside wall borders two rooms and an outside wall one, so twice the
     * walls less every room's outline is the outside. Then walk the outline. */
    var outside = X.sub(X.mul(X.q(2), walls), total(around));
    var ring = total(t.exterior.map(function (a, i) {
      var b = t.exterior[(i + 1) % t.exterior.length];
      return X.add(apart(big(a[0]), big(b[0])), apart(big(a[1]), big(b[1])));
    }));
    function overall(axis) { return big(r.dimensions[axis].filter(function (d) { return d.overall; })[0].inches); }
    function auto(name, label, kind, value, problem) { put('auto:' + sheet.page + ':' + name, label, kind, value, problem, { how: 'auto', kind: name }); }
    auto('floor_area', 'Floor area', 'area', area);
    auto('wall_length', 'All walls', 'length', walls);
    if (X.cmp(outside, ring)) {
      auto('outside_wall_length', 'Outside walls', 'length', null, 'The outside walls of this sheet could not be proven. Trace them by hand.');
    } else {
      auto('outside_wall_length', 'Outside walls', 'length', outside);
      if (X.cmp(walls, outside) > 0) auto('inside_wall_length', 'Inside walls', 'length', X.sub(walls, outside));
    }
    auto('overall_width', 'Overall width', 'length', overall('x'));
    auto('overall_depth', 'Overall depth', 'length', overall('y'));
    auto('doors', 'Doors', 'count', X.q(t.doors));
    var out = null;
    try { out = outsideDoors(r); } catch (e) { /* the split is not offered */ }
    if (out !== null && t.doors) {
      auto('doors_inside', 'Inside doors', 'count', X.q(t.doors - out));
      auto('doors_outside', 'Outside doors', 'count', X.q(out));
    }
    auto('windows', 'Windows', 'count', X.q(t.windows));
    auto('room_count', 'Rooms', 'count', X.q(rooms.length));
    /* Shown as the app words them, but remembered by the drawing's own names. */
    var own = roomNames(r), names = sheet.roomNames && sheet.roomNames.length === rooms.length ? sheet.roomNames : own;
    function twins(list, i) { return list.filter(function (n) { return squash(n) === squash(list[i]); }).length > 1; }
    rooms.forEach(function (room, i) {
      var shown = names[i] + (twins(names, i) ? ' (' + (i + 1) + ')' : '');
      var role = function (kind) { return twins(own, i) || /^room \d+$/i.test(own[i]) ? null : { how: 'auto', kind: kind, name: own[i] }; };
      put('auto:' + sheet.page + ':room:' + i + ':area', shown + ', floor area', 'area', areas[i], undefined, role('room_area'));
      put('auto:' + sheet.page + ':room:' + i + ':perimeter', shown + ', around the walls', 'length', around[i], undefined, role('room_perimeter'));
    });
  }

  var MISSED = 'You said the reader missed a wall on this sheet, so its own numbers are not used. Trace what you need by hand.';

  /* 'Area 2' says nothing about what was traced, so it is never matched. */
  function unnamed(name) { return !name.trim() || /^(length|area|count) ?\d*$/i.test(name.trim()); }

  /* Everything measured, for the quote to pick from. role is how a recipe
   * finds the same thing on the next drawing. */
  function sources(sheets) {
    var list = [];
    (sheets || []).forEach(function (sheet) {
      if (!sheet) return;
      var name = sheet.name || 'Sheet ' + (sheet.page + 1), how = 'verified', scale = sheet.scale, note = null;
      function put(key, label, kind, value, problem, role) {
        var s = { key: key, label: label, sheet: sheet.page, name: name, kind: kind, value: value, how: how, role: role || null };
        if (problem) s.problem = problem;
        if (note && kind !== 'count') s.note = note;
        list.push(s);
      }
      if (accepted(sheet.report)) {
        var before = list.length;
        try { verified(sheet, put); } catch (e) { list.length = before; }
        /* The reader sees walls drawn as two heavy lines and nothing else. When a
         * person says it missed some, none of its numbers can be trusted. */
        if (sheet.walls === 'missing') list.slice(before).forEach(function (s) { s.value = null; s.problem = MISSED; });
        scale = sheetScale(sheet.report);
      } else if (scale && scale.how === 'sheet') scale = null;
      how = 'hand';
      if (scale && !scale.check) note = 'The scale of ' + name + ' was not checked against a second dimension.';
      (sheet.groups || []).forEach(function (g) {
        var m = measure(g, scale), label = String(g.name || '').trim() || 'Unnamed measurement';
        put('hand:' + sheet.page + ':' + g.id, label, g.kind, m.value, m.problem, unnamed(label) ? null : { how: 'hand', kind: g.kind, name: label });
        if (g.kind !== 'area') return;
        var edge = around(g, scale);
        put('hand:' + sheet.page + ':' + g.id + ':edge', label + ', around the edge', 'length', edge.value, edge.problem, unnamed(label) ? null : { how: 'hand', kind: 'edge', name: label });
      });
    });
    return list;
  }

  /* ---- Recipes: from an amount to an order ----------------------------------- */

  var DEGREE = { count: 0, length: 1, area: 2, volume: 3 }, KINDS = ['count', 'length', 'area', 'volume'];
  var A_KIND = { count: 'a count', length: 'a length', area: 'an area', volume: 'a volume', weight: 'a weight' };
  var SHOW = { count: ['ea', 'ea'], length: ['ft', 'm'], area: ['sqft', 'm2'], volume: ['cuft', 'm3'], weight: ['kg', 'kg'] };

  function unitOf(name) { return typeof name === 'string' && Object.prototype.hasOwnProperty.call(X.UNITS, name) ? X.UNITS[name] : null; }
  function positive(text) { var a = X.parse(text); return a && a[0] > 0n ? a : null; }
  function figure(a) { return X.tidy(a, X.cmp(a, X.ONE) < 0 ? 4 : 2); }
  function piece(unit) { return unit === 'ea' ? 'piece' : X.UNITS[unit].name; }
  function withUnit(a, unit) { return figure(a) + ' ' + X.UNITS[unit].name; }

  /* What to add to get from one kind to a bigger one. */
  function missing(have, need) {
    if (have === 'length' && need === 'area') return 'Add a height or a width.';
    if (have === 'length' && need === 'volume') return 'Add a width and a depth.';
    if (have === 'area' && need === 'volume') return 'Add a thickness.';
    if (have === 'count' && need === 'length') return 'Add the length of each one.';
    if (have === 'count' && need === 'area') return 'Add the width and height of each one.';
    return 'Add the width, length and depth of each one.';
  }

  /* line + the sources above + the price list item -> an exact order quantity
   * and the arithmetic in words, or the one thing that has to be fixed. */
  function resolve(line, all, item) {
    function stop(field, problem) { return { ok: false, field: field, problem: problem }; }
    var sold = unitOf(item && item.unit), amount, kind, words, how, metric = false, start, i;
    if (!sold) return stop('code', 'Pick an item from the price list.');

    if (line.source === 'typed') {
      var t = line.typed || {}, tu = unitOf(t.unit), typed = String(t.amount === undefined || t.amount === null ? '' : t.amount).trim();
      if (!typed) return stop('typed', 'Type an amount.');
      if (!tu) return stop('typed', 'Pick a unit for the amount.');
      var n = X.parse(typed);
      if (n) { amount = X.from(n, t.unit); words = typed + ' ' + tu.name; }
      else if (tu.kind === 'length' && (amount = X.parseLength(typed))) words = typed;
      else return stop('typed', /^\d[\d ,]*(\.\d+)?$/.test(typed) ? 'Type the amount without commas or spaces, like 1250.5.' : 'Type the amount as a plain number, like 12 or 7.5.');
      kind = tu.kind;
      how = 'typed';
      metric = /^m|^kg$|^t$/.test(t.unit);
      if (amount[0] <= 0n) return stop('typed', 'The amount is zero. Type an amount or remove this line.');
    } else {
      if (!line.source) return stop('source', 'Pick a measurement.');
      var found = (all || []).filter(function (s) { return s.key === line.source; });
      if (found.length !== 1) return stop('source', 'That measurement is no longer on the drawing. Pick another.');
      var s = found[0];
      if (s.problem || !s.value) return stop('source', s.label + ': ' + (s.problem || 'it has no amount. Pick another.'));
      if (s.value[0] <= 0n) return stop('source', s.label + ' is zero on this sheet. Pick another measurement or remove this line.');
      amount = s.value;
      kind = s.kind;
      how = s.how;
    }

    var times = positive(line.times);
    if (!times) return stop('times', 'Type how many times to count it. Use 1 for once.');
    var by = [];
    /* An empty box is no factor. That is safe: every factor changes the kind,
     * so one left out by mistake cannot pass the checks below. */
    for (i = 0; i < (line.by || []).length; i++) {
      var text = String(line.by[i]).trim();
      if (!text) continue;
      var len = X.parseLength(text);
      if (!len && /\d,\d/.test(text)) return stop('by', 'Write ' + text + ' without the comma, like 3800 mm or 3.8 m.');
      if (!len) return stop('by', /^[\d.\/ -]+$/.test(text) ? 'Say what ' + text + ' is measured in, like ' + text + '" or ' + text + "'." : 'This length could not be read: ' + text + '. Write it like 8\', 4" or 100 mm.');
      if (len[0] <= 0n) return stop('by', 'A length of zero leaves nothing to order.');
      by.push({ text: text, value: len });
      if (/(m|met(er|re)s?)$/i.test(text)) metric = true;
    }
    var per = line.per || null, each = per && unitOf(per.unit);
    if (per) {
      if (!each) return stop('per', 'Pick what one covers: square feet, feet, or something else.');
      if (!String(per.count).trim() || !String(per.amount).trim()) return stop('per', 'Fill in both numbers, like 1 for every 32 sq ft.');
      var odd = [per.count, per.amount].filter(function (n) { return !positive(n); })[0];
      if (odd !== undefined) return stop('per', 'This number could not be used: ' + String(odd).trim() + '. Write it plainly and above zero, like 32 or 0.0165, with at most 6 decimals.');
      /* '1 for every 32 sq ft' was true of the sheet it was written for. It says
       * nothing about a different material, or the same one sold another way. */
      if ((per.item && item.code && per.item !== item.code) || (per.sold && per.sold !== item.unit)) {
        var stale = stop('per', per.item && item.code && per.item !== item.code ? 'These numbers were written for another material. Check that they are right for this one.'
          : 'These numbers were written when it was sold by the ' + (unitOf(per.sold) ? piece(per.sold) : per.sold) + '. It is now sold by the ' + piece(item.unit) + '. Check them.');
        stale.stale = true;
        return stale;
      }
      metric = /^m|^kg$|^t$/.test(per.unit);
    }

    if (by.length && DEGREE[kind] === undefined) return stop('by', 'A weight cannot be multiplied by a length.');
    if (by.length && DEGREE[kind] + by.length > 3) {
      return stop('by', 'That is one length too many: ' + A_KIND[kind] + ' takes ' + ['three more at most.', 'two more at most.', 'only a thickness.', 'no more.'][DEGREE[kind]]);
    }

    var base = kind, warning = null;
    function show(k, a) { var u = k === 'length' && !metric && item.unit === 'lf' ? 'lf' : SHOW[k][metric ? 1 : 0]; return { unit: u, text: withUnit(X.to(a, u), u) }; }
    start = words || show(kind, amount).text;
    var line1 = start;
    by.forEach(function (b, at) {
      amount = X.mul(amount, b.value);
      kind = KINDS[DEGREE[kind] + 1];
      line1 += ' x ' + b.text + (base === 'area' ? ' thick' : '');
      if (base === 'area' && X.cmp(b.value, X.q(36)) >= 0) warning = X.feetInches(b.value) + ' is very thick. Check that it is not meant to be inches.';
    });
    if (X.cmp(times, X.ONE)) { amount = X.mul(amount, times); line1 += ' x ' + String(line.times).trim(); }
    var here = show(kind, amount);
    if (by.length || X.cmp(times, X.ONE)) line1 += ' = ' + here.text;
    var steps = [line1], qty;

    if (per) {
      if (each.kind !== kind) {
        var small = DEGREE[kind] < DEGREE[each.kind];
        return stop(small || by.length ? 'by' : 'per', 'This gives ' + A_KIND[kind] + ', but the usage is for every ' + each.name + ', which is ' + A_KIND[each.kind] + '. ' +
          (small ? missing(kind, each.kind) : 'Change what one covers, or pick another measurement.'));
      }
      qty = X.div(X.mul(X.to(amount, per.unit), positive(per.count)), positive(per.amount));
      steps.push(per.count.trim() + ' ' + sold.name + ' for every ' + per.amount.trim() + ' ' + each.name + ' = ' + withUnit(qty, item.unit));
    } else {
      if (sold.kind !== kind) {
        var says = 'This gives ' + A_KIND[kind] + ', but the item is sold ';
        if (sold.kind === 'count') return stop('per', says + 'by the piece. Say how much one covers, like 1 for every ' + (kind === 'area' ? '32 sq ft.' : kind === 'length' ? '16 ft.' : 'so many ' + here.text.replace(/^\S+ /, '') + '.'));
        if (sold.kind === 'weight') return stop('per', says + 'by weight. Say how many ' + sold.name + ' for every ' + X.UNITS[here.unit].name + '.');
        says += 'by ' + sold.kind + ' (' + sold.name + '). ';
        if (DEGREE[kind] < DEGREE[sold.kind]) return stop('by', says + missing(kind, sold.kind));
        return stop(by.length ? 'by' : 'source', says + (by.length ? 'Take out a length.' : 'Pick another measurement.'));
      }
      qty = X.to(amount, item.unit);
      var last = words && !by.length && !X.cmp(times, X.ONE) ? line.typed.unit : here.unit;
      if (last !== item.unit) steps.push('= ' + withUnit(qty, item.unit));
    }
    var out = { ok: true, qty: qty, unit: item.unit, steps: steps, how: how };
    if (warning) out.warning = warning;
    return out;
  }

  /* ---- Reading files that could hold anything ------------------------------------ */

  var ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/, CODE = /^[A-Z0-9_.-]{2,64}$/;
  var AUTO = ['floor_area', 'wall_length', 'outside_wall_length', 'inside_wall_length', 'overall_width', 'overall_depth', 'doors', 'doors_inside', 'doors_outside', 'windows', 'room_count'];
  var KEY = new RegExp('^(?:|typed|auto:\\d{1,4}:(?:' + AUTO.join('|') + '|room:\\d{1,5}:(?:area|perimeter))|hand:\\d{1,4}:[A-Za-z0-9][A-Za-z0-9_-]{0,63}(?::edge)?)$');

  function bad(what) { throw new Error('This file cannot be used: ' + what + '.'); }
  function has(o, k) { return Object.prototype.hasOwnProperty.call(o, k); }
  function object(o, what, keys) {
    if (!o || typeof o !== 'object' || Array.isArray(o)) bad(what + ' is missing or damaged');
    if (keys) Object.keys(o).forEach(function (k) { if (keys.indexOf(k) < 0) bad(what + ' has a part this version does not know (' + k.slice(0, 40) + ')'); });
    return o;
  }
  function array(a, what, most) {
    if (!Array.isArray(a)) bad(what + ' is missing or damaged');
    if (a.length > most) bad(what + ' is too long');
    return a;
  }
  function string(s, what, most) {
    if (typeof s !== 'string') bad(what + ' is missing or damaged');
    if (s.length > most) bad(what + ' is too long');
    return s;
  }
  function one(v, list, what) { if (list.indexOf(v) < 0) bad(what + ' is not one this version knows'); return v; }
  function match(s, pattern, what) { if (!pattern.test(string(s, what, 200))) bad(what + ' is damaged'); return s; }
  function read(text, what, most) {
    if (typeof text !== 'string' || !text.trim()) throw new Error('This file is empty.');
    if (text.length > most) throw new Error('This file is too large to be ' + what + '.');
    try { return JSON.parse(text.replace(/^\ufeff/, '')); } catch (e) { throw new Error('This file is not ' + what + ', or it is damaged.'); }
  }

  /* How a line uses its amount. Every field is kept as typed. */
  function usage(raw, what) {
    var per = null;
    if (raw.per !== null && raw.per !== undefined) {
      object(raw.per, what + ', what one covers', ['count', 'amount', 'unit', 'item', 'sold']);
      per = { count: string(raw.per.count, what + ', what one covers', 200), amount: string(raw.per.amount, what + ', what one covers', 200), unit: string(raw.per.unit, what + ', what one covers', 12) };
      if (per.unit && !unitOf(per.unit)) bad(what + ' has a unit this version does not know');
      if (raw.per.item !== undefined) per.item = match(raw.per.item, CODE, what + ', what one covers');
      if (raw.per.sold !== undefined) { per.sold = string(raw.per.sold, what, 12); if (!unitOf(per.sold)) bad(what + ' has a unit this version does not know'); }
    }
    var code = string(raw.code, what + ', item code', 64);
    if (code && !CODE.test(code)) bad(what + ', item code is damaged');
    return {
      code: code,
      batch: string(raw.batch, what + ', delivery', 1000),
      times: string(raw.times, what + ', times', 200),
      by: array(raw.by, what + ', lengths', 8).map(function (b) { return string(b, what + ', lengths', 200); }),
      per: per,
      note: string(raw.note === undefined ? '' : raw.note, what + ', note', 20000)
    };
  }
  function typedOf(t, what) {
    if (t === null || t === undefined) return { amount: '', unit: '' };
    object(t, what + ', typed amount', ['amount', 'unit']);
    var unit = string(t.unit, what + ', typed amount', 12);
    if (unit && !unitOf(unit)) bad(what + ' has a unit this version does not know');
    return { amount: string(t.amount, what + ', typed amount', 200), unit: unit };
  }

  /* ---- Recipes that move from drawing to drawing ------------------------------- */

  var TEMPLATE = 'q-engine-recipes';

  /* Lines remembered by what they measure, not by where. A typed amount
   * belongs to the job it was typed for, so only its unit is kept. */
  function toTemplate(lines, all, name) {
    return { format: TEMPLATE, version: 1, name: String(name || 'My recipe').slice(0, 200), lines: (lines || []).map(function (line, i) {
      var u = usage(line, 'line ' + (i + 1)), s = (all || []).filter(function (o) { return o.key === line.source; })[0];
      u.role = line.source === 'typed' ? { how: 'typed', unit: typedOf(line.typed, 'line ' + (i + 1)).unit } : s ? s.role || null : line.role || null;
      u.wanted = (s ? s.label : line.wanted || '').slice(0, 200);
      /* Not to find it again, only to tell one floor's lines from another's. */
      var from = s ? s.sheet : line.page;
      if (Number.isInteger(from)) u.sheet = from;
      return u;
    }) };
  }

  /* What a line measures, in words that hold on any drawing. */
  function checkRole(raw, what) {
    if (raw === null || raw === undefined) return null;
    var r = object(raw, what, ['how', 'kind', 'name', 'unit']);
    one(r.how, ['auto', 'hand', 'typed'], what);
    if (r.how === 'typed') return { how: 'typed', unit: typedOf({ amount: '', unit: r.unit }, what).unit };
    var role = { how: r.how, kind: one(r.kind, r.how === 'hand' ? ['length', 'area', 'count', 'edge'] : AUTO.concat('room_area', 'room_perimeter'), what) };
    if (r.how === 'hand' || /^room_[ap]/.test(r.kind)) role.name = string(r.name, what, 200);
    return role;
  }

  function checkTemplate(raw) {
    object(raw, 'the recipe', ['format', 'version', 'name', 'lines']);
    if (raw.format !== TEMPLATE) throw new Error('This file is not a recipe.');
    if (raw.version !== 1) throw new Error('This recipe was saved by a newer version of the app.');
    return { format: TEMPLATE, version: 1, name: string(raw.name, 'the recipe name', 200), lines: array(raw.lines, 'the recipe', 2000).map(function (line, i) {
      var what = 'line ' + (i + 1);
      object(line, what, ['code', 'batch', 'times', 'by', 'per', 'note', 'role', 'wanted', 'sheet']);
      var u = usage(line, what);
      u.role = checkRole(line.role, what + ', measurement');
      u.wanted = string(line.wanted === undefined ? '' : line.wanted, what + ', measurement', 200);
      if (line.sheet !== undefined) { if (!Number.isInteger(line.sheet) || line.sheet < 0) bad(what + ' is damaged'); u.sheet = line.sheet; }
      return u;
    }) };
  }
  function parseTemplate(text) { return checkTemplate(read(text, 'a recipe', 2e6)); }

  var count = 0;
  function newId(letter) { return letter + Date.now().toString(36) + (count++).toString(36) + Math.floor(Math.random() * 46656).toString(36); }
  function newLine() { return { id: newId('l'), code: '', batch: '', source: '', typed: { amount: '', unit: '' }, times: '1', by: [], per: null, note: '' }; }

  /* The one thing on a sheet a remembered measurement can mean, or ''. */
  function find(r, wanted, all, page) {
    if (!r) return '';
    var here = (all || []).filter(function (s) { return page === undefined || page === null || s.sheet === page; });
    function named(kind, name) { return here.filter(function (s) { return s.role && s.role.how === 'hand' && s.role.kind === kind && squash(s.role.name) === squash(name); }); }
    var hits = here.filter(function (s) { return s.role && s.role.how === r.how && s.role.kind === r.kind && squash(s.role.name || '') === squash(r.name || ''); });
    /* On a sheet traced by hand, a shape given the same name stands in. */
    if (!hits.length && r.how === 'auto') {
      if (r.kind === 'room_area') hits = named('area', r.name);
      else if (r.kind === 'room_perimeter') hits = named('edge', r.name);
      if (!hits.length && wanted) hits = named(/area$/.test(r.kind) ? 'area' : /length$|perimeter$|^overall/.test(r.kind) ? 'length' : 'count', wanted);
    }
    return hits.length === 1 ? hits[0].key : '';
  }

  /* The recipe applied to a sheet. A line finds its amount when exactly one
   * thing on the sheet is that kind of thing. Otherwise it comes back with no
   * source, and `wanted` says what to look for.
   *
   * A recipe saved from two floors says 'tile on Floor' twice. On one sheet
   * that is one floor, so what a second sheet repeats is left out, and counted
   * in `merged`. What one sheet says twice it meant twice. */
  function fromTemplate(template, all, page) {
    var first = Object.create(null), merged = 0;
    var lines = checkTemplate(template).lines.filter(function (u) {
      if (u.sheet === undefined || !u.role) return true;
      var key = JSON.stringify([u.code, String(u.times).trim(), u.by, u.per && [u.per.count, u.per.amount, u.per.unit], u.role.how, u.role.kind, squash(u.role.name || '')]);
      if (first[key] === undefined) first[key] = u.sheet;
      if (first[key] === u.sheet) return true;
      merged++;
      return false;
    }).map(function (u) {
      var line = newLine(), r = u.role;
      ['code', 'batch', 'times', 'by', 'per', 'note'].forEach(function (k) { line[k] = u[k]; });
      if (r && r.how === 'typed') { line.source = 'typed'; line.typed.unit = r.unit; return line; }
      line.source = find(r, u.wanted, all, page);
      /* It waits for this sheet. Another floor's slab is not the one it wants. */
      if (!line.source) { line.wanted = u.wanted; line.role = r; if (Number.isInteger(page)) line.page = page; }
      return line;
    });
    lines.merged = merged;
    return lines;
  }

  /* ---- Project files --------------------------------------------------------------- */

  var FORMAT = 'q-engine-project', DETAILS = ['company', 'contact', 'customer', 'project', 'number', 'date', 'validDays', 'notes'];

  function checkScaleData(s, what) {
    if (s === null || s === undefined) return null;
    object(s, what, ['inchesPerPoint', 'how', 'label', 'check', 'line']);
    if (!usable(s)) bad(what + ' is damaged');
    var out = { inchesPerPoint: s.inchesPerPoint, how: one(s.how, ['sheet', 'printed', 'measured'], what), label: string(s.label, what, 200), check: null };
    /* The words on screen have to be the scale that is used. */
    var says = out.how === 'printed' ? printedScale(out.label) : null;
    if (out.how === 'printed' && !(says && Math.abs(says.inchesPerPoint / out.inchesPerPoint - 1) < 1e-9)) bad(what + ' does not match its label');
    if (s.check !== null) {
      object(s.check, what, ['ok', 'error', 'label', 'way']);
      if (typeof s.check.ok !== 'boolean' || (s.check.error !== null && !finite(s.check.error)) || (s.check.ok && !(finite(s.check.error) && Math.abs(s.check.error) <= AGREE))) bad(what + ' is damaged');
      out.check = { ok: s.check.ok, error: s.check.error, label: string(s.check.label, what, 1000) };
      if (s.check.way !== undefined) out.check.way = one(s.check.way, ['x', 'y'], what);
    }
    if (s.line !== undefined) {
      if (!Array.isArray(s.line) || s.line.length !== 2 || !s.line.every(isPoint)) bad(what + ' is damaged');
      out.line = s.line.map(function (p) { return [p[0], p[1]]; });
    }
    return out;
  }

  /* A price list travels as plain data. pricing.js reads it properly. */
  function checkCard(v, depth) {
    if (v === null || typeof v === 'boolean') return v;
    if (typeof v === 'string') return string(v, 'the price list', 4000);
    if (typeof v === 'number') { if (!Number.isSafeInteger(v)) bad('the price list has a number that is not exact'); return v; }
    if (typeof v !== 'object' || depth > 5) bad('the price list is damaged');
    if (Array.isArray(v)) return array(v, 'the price list', 20000).map(function (o) { return checkCard(o, depth + 1); });
    var out = {};
    Object.keys(v).forEach(function (k) {
      if (!/^[A-Za-z$][A-Za-z0-9_.$ -]{0,63}$/.test(k) || k === 'constructor' || k === 'prototype') bad('the price list is damaged');
      out[k] = checkCard(v[k], depth + 1);
    });
    return out;
  }

  function checkProject(raw) {
    object(raw, 'the project');
    if (raw.format !== FORMAT) throw new Error('This file is not a Q-Engine project.');
    if (raw.version !== 1) throw new Error('This project was saved by a newer version of the app.');
    object(raw, 'the project', ['format', 'version', 'file', 'sheets', 'lines', 'details', 'basis', 'card', 'savedAt']);
    var file = object(raw.file, 'the drawing', ['name', 'hash', 'pages']), points = 0, ids = {};
    if (!Number.isInteger(file.pages) || file.pages < 0 || file.pages > 10000) bad('the number of sheets is damaged');
    var out = { format: FORMAT, version: 1, file: { name: string(file.name, 'the drawing name', 1000), hash: match(file.hash, /^[A-Za-z0-9-]{0,128}$/, 'the drawing'), pages: file.pages }, sheets: {} };
    Object.keys(object(raw.sheets, 'the list of sheets')).forEach(function (page) {
      if (!/^(?:0|[1-9]\d{0,3})$/.test(page)) bad('the list of sheets is damaged');
      var what = 'sheet ' + (Number(page) + 1), sheet = object(raw.sheets[page], what, ['scale', 'groups', 'name', 'walls', 'proof', 'weight']), used = {};
      out.sheets[page] = {
        scale: checkScaleData(sheet.scale, 'the scale of ' + what),
        groups: array(sheet.groups, what, 2000).map(function (g) {
          object(g, 'a measurement on ' + what, ['id', 'name', 'kind', 'shapes']);
          match(g.id, ID, 'a measurement on ' + what);
          if (has(used, g.id)) bad('two measurements on ' + what + ' have the same name tag');
          used[g.id] = true;
          return { id: g.id, name: string(g.name, 'a measurement on ' + what, 200), kind: one(g.kind, ['length', 'area', 'count'], 'a measurement on ' + what),
            shapes: array(g.shapes, 'a measurement on ' + what, 5000).map(function (s) {
              object(s, 'a shape on ' + what, ['pts', 'minus']);
              if (typeof s.minus !== 'boolean') bad('a shape on ' + what + ' is damaged');
              points += array(s.pts, 'a shape on ' + what, 5000).length;
              if (points > 500000) bad('it has too many traced points');
              if (!s.pts.every(isPoint)) bad('a shape on ' + what + ' is damaged');
              return { pts: s.pts.map(function (p) { return [p[0], p[1]]; }), minus: s.minus };
            }) };
        }),
        name: string(sheet.name, 'the name of ' + what, 200),
        walls: one(sheet.walls === undefined ? '' : sheet.walls, ['', 'all', 'missing'], 'the wall check of ' + what)
      };
      /* Which reading the answer about the walls was for, and the wall line
       * thickness that gave it, so the same drawing reads the same next time. */
      if (sheet.proof) out.sheets[page].proof = match(sheet.proof, /^[0-9a-f]{64}$/, 'the wall check of ' + what);
      if (sheet.weight !== undefined && sheet.weight !== null) {
        if (!finite(sheet.weight) || sheet.weight < 0.05 || sheet.weight > 5) bad('the wall line thickness of ' + what + ' is damaged');
        out.sheets[page].weight = sheet.weight;
      }
    });
    out.lines = array(raw.lines, 'the list of materials', 5000).map(function (line, i) {
      var what = 'line ' + (i + 1);
      object(line, what, ['id', 'code', 'batch', 'source', 'typed', 'times', 'by', 'per', 'note', 'wanted', 'role', 'page']);
      match(line.id, ID, what);
      if (has(ids, line.id)) bad('two lines have the same name tag');
      ids[line.id] = true;
      var u = usage(line, what);
      var made = { id: line.id, code: u.code, batch: u.batch, source: match(line.source, KEY, what + ', measurement'), typed: typedOf(line.typed, what), times: u.times, by: u.by, per: u.per, note: u.note };
      if (line.wanted !== undefined) made.wanted = string(line.wanted, what + ', measurement', 200);
      if (line.page !== undefined) { if (!Number.isInteger(line.page) || line.page < 0 || line.page > 9999) bad(what + ' is damaged'); made.page = line.page; }
      if (line.role) made.role = checkRole(line.role, what + ', measurement');
      return made;
    });
    object(raw.details, 'the quote details', DETAILS);
    out.details = {};
    DETAILS.forEach(function (k) { out.details[k] = has(raw.details, k) ? string(raw.details[k], 'the quote details', 20000) : ''; });
    out.basis = one(raw.basis, ['material', 'installed'], 'supply only or installed');
    out.card = raw.card === null ? null : checkCard(object(raw.card, 'the price list'), 0);
    out.savedAt = match(raw.savedAt, /^(?:|\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,6})?Z)$/, 'the date it was saved');
    return out;
  }

  function parseProject(text) { return checkProject(read(text, 'a project', 5e7)); }

  /* Only what the file format holds is written, and it is read back by the
   * same rules, so a file that saves is a file that opens. */
  function serializeProject(p) {
    function pick(o, keys) { var out = {}; keys.forEach(function (k) { if (o[k] !== undefined) out[k] = o[k]; }); return out; }
    var sheets = {}, file = p.file || {};
    Object.keys(p.sheets || {}).forEach(function (page) {
      var s = p.sheets[page];
      if (!s) return;
      sheets[page] = {
        scale: s.scale ? pick(s.scale, ['inchesPerPoint', 'how', 'label', 'check', 'line']) : null,
        groups: (s.groups || []).map(function (g) {
          return { id: g.id, name: g.name || '', kind: g.kind, shapes: g.shapes.map(function (h) { return { pts: h.pts, minus: !!h.minus }; }) };
        }),
        name: s.name || '',
        walls: s.walls || '', proof: s.proof || '', weight: s.weight || null
      };
    });
    return JSON.stringify(checkProject({
      format: FORMAT, version: 1, file: { name: file.name || '', hash: file.hash || '', pages: file.pages || 0 }, sheets: sheets,
      lines: (p.lines || []).map(function (l) { return pick(l, ['id', 'code', 'batch', 'source', 'typed', 'times', 'by', 'per', 'note', 'wanted', 'role', 'page']); }),
      details: pick(p.details || {}, DETAILS), basis: p.basis,
      card: typeof p.card === 'string' ? JSON.parse(p.card) : p.card || null, savedAt: p.savedAt || ''
    }));
  }

  return { MIN_LINE: MIN_LINE, SCALES: SCALES, printedScale: printedScale, measuredScale: measuredScale, checkScale: checkScale, oneWay: oneWay, sheetScale: sheetScale, findScales: findScales,
    around: around, find: find, measure: measure, measureShape: measureShape, makeSnapper: makeSnapper, ortho: ortho,
    roomNames: roomNames, sources: sources, newLine: newLine, resolve: resolve,
    toTemplate: toTemplate, parseTemplate: parseTemplate, fromTemplate: fromTemplate,
    serializeProject: serializeProject, parseProject: parseProject };
})();
if (typeof module !== 'undefined') module.exports = QTakeoff;
