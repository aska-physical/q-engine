/* app.js: the Q-Engine interface.
 *
 * A PDF goes to the engine (worker.js + qe.wasm) and comes back as one
 * report per sheet plus the sheet's line work. This file draws the sheet,
 * letters the results into the title block and explains refusals in plain
 * words. Model quantities arrive as exact fractions of an inch and stay
 * exact (BigInt) until the moment they are rounded for display.
 *
 * Measuring by hand lives in measure.js and the quote in quote.js. They hang
 * off QApp, which this file sets up at the end. */
var QApp = (function () {
  'use strict';

  var VERSION = '0.2.0-alpha.1';
  var $ = function (id) { return document.getElementById(id); };
  /* The one-file edition carries its parts inside itself (tools/bundle.mjs). */
  function asset(path) { return window.QAssets ? window.QAssets.url(path) : path; }
  var root = document.documentElement;
  var canvas = $('sheet');
  var ctx = canvas.getContext('2d');
  var reduceMotion = window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;

  var state = {
    sheets: [],        // prepared sheets, by page
    pages: 0,
    current: -1,
    job: 0,
    name: '',
    sample: true,
    done: false,
    units: null,       // null follows the sheet's own notation
    layers: { rooms: true, walls: true, openings: true, dims: false },
    hover: -1,         // room under the pointer
    pick: -1,          // room chosen by click or from the table
    kind: '',          // 'door' | 'window' | 'overall' emphasis from the panel
    view: { k: 1, tx: 0, ty: 0 },
    printing: false,
    userMoved: false,
    chose: false,      // the user picked a sheet tab, so stop choosing for them
    tab: 'measure',
    engineDone: false  // the engine has reported on every sheet it can see
  };

  /* What measure.js and quote.js plug in. Each is optional. */
  var hooks = {
    overlay: null,     // (sheet, matrix, colors, surface) draws over the sheet
    click: null,       // (point on screen, event) -> true when a tool used it
    move: null,        // (point on screen, event) -> true when a tool is active
    key: null,         // (event) -> true when a tool used it
    opened: null,      // (file {name, hash, sample}, bytes) a new drawing replaces the old
    busy: null,        // () -> true while a tool is in use
    left: null,        // (gone) the desk has moved to another sheet, or, if gone, another drawing
    stay: null,        // () -> true to keep the drawing that is open, whose work would be lost
    leaving: null,     // () the drawing is about to be replaced: last chance to save it
    chose: null,       // (page, weight) someone set the wall line thickness
    weight: null,      // (page) -> the wall line thickness a person chose for it, or null
    walls: null,       // (page) -> 'all' | 'missing' | '' what a person said about this reading
    sheet: null,       // (page) a sheet has been read, or read again
    shown: null,       // (page) another sheet is on the desk
    done: null,        // () every sheet has been read
    units: null,
    print: null,       // (on) -> true when the paper quote is what prints
    file: null         // (file) -> true when it was a price list or a project
  };

  /* ---- Exact numbers ----------------------------------------------------- */

  function Q(s) {
    var i = s.indexOf('/');
    return i < 0 ? [BigInt(s), 1n] : [BigInt(s.slice(0, i)), BigInt(s.slice(i + 1))];
  }
  function group(s) { return s.replace(/\B(?=(\d{3})+(?!\d))/g, ','); }

  /* q * num / den, rounded half up to a fixed number of decimals. */
  function fixed(q, num, den, digits, plain) {
    var scale = 10n ** BigInt(digits);
    var n = q[0] * num * scale, d = q[1] * den;
    var r = (2n * n + d) / (2n * d);
    var whole = (r / scale).toString(), part = (r % scale).toString().padStart(digits, '0');
    return (plain ? whole : group(whole)) + (digits ? '.' + part : '');
  }

  /* Feet and inches to the nearest sixteenth, as lettered on drawings. */
  function feetInches(q) {
    var s = (2n * q[0] * 16n + q[1]) / (2n * q[1]);
    var feet = s / 192n, rest = s % 192n, inches = rest / 16n, part = rest % 16n;
    var text = group(feet.toString()) + "'-" + inches;
    if (part) {
      var den = 16n;
      while (part % 2n === 0n) { part /= 2n; den /= 2n; }
      text += ' ' + part + '/' + den;
    }
    return text + '"';
  }

  var UNITS = {
    imperial: {
      area: function (q, plain) { return fixed(q, 1n, 144n, 1, plain); },
      areaUnit: 'sq ft',
      length: feetInches,
      lengthHead: 'ft-in'
    },
    metric: {
      area: function (q, plain) { return fixed(q, 64516n, 100000000n, 2, plain); },
      areaUnit: 'm²',
      length: function (q) { return fixed(q, 254n, 10000n, 2) + ' m'; },
      lengthHead: 'm'
    }
  };

  function units() {
    if (state.units) return state.units;
    var s = state.sheets[state.current];
    return s && s.metric ? 'metric' : 'imperial';
  }

  /* ---- Refusals in plain words ----------------------------------------- */

  var HAND = 'Use Measure by hand to trace what you need.';
  var CLEAN = 'Ask the designer for a PDF plotted straight from CAD.';
  var REASONS = {
    'Not a PDF file': ['This file is not a PDF.', 'Q-Engine reads drawings saved as PDF.',
      ['Plot or export the drawing to PDF from your CAD program, then drop it here.']],
    'Encrypted PDF is not supported': ['This PDF is locked with a password.', 'A locked file cannot be read on your device.',
      ['Ask for an unlocked copy, or print it to a new PDF and open that.']],
    'Invalid or unreadable PDF': ['This PDF is damaged or incomplete.', 'The file ends early or its contents are scrambled.',
      ['Download or export it again, then try once more.']],
    'Unsupported PDF image or XObject': ['This looks like a scan or a picture of a drawing.',
      'Q-Engine measures line work plotted from CAD. A scanned sheet is only pixels, so there is nothing exact to measure.', [CLEAN, HAND]],
    'incomplete wall rail pairs': ['No double-line walls were found.',
      'Q-Engine looks for walls drawn as two heavy parallel lines. It found none, or lines without a partner.',
      ['If the walls are drawn with a fine pen, open Technical details and lower the wall line thickness.', 'Check that this sheet is a floor plan.']],
    'inconsistent double wall': ['A wall is missing one of its two faces.', 'Every wall needs both of its lines, the same length, side by side.',
      ['Check the wall marked on the drawing.', HAND]],
    'unpaired wall endpoint': ['The two faces of a wall do not end together.', 'One line of the wall runs past the other.',
      ['Check the wall marked on the drawing.', HAND]],
    'unsupported heavy stroke': ['A heavy line runs at an angle.', 'Q-Engine measures plans with square corners. It found a thick line that is neither level nor plumb.',
      ['Trace angled walls with Measure by hand.']],
    'ambiguous wall grid': ['Some walls are too close together to tell apart.', 'Two wall lines sit almost on top of each other.', [HAND]],
    'wall starts off-grid': ['A wall stops short of its corner.', 'The marked wall does not reach the wall it should meet.',
      ['Check the corner marked on the drawing.', HAND]],
    'unanchored wall': 'wall starts off-grid',
    'unanchored wall gap': 'wall starts off-grid',
    'unresolved opening': ['A gap in a wall is not clearly a door or a window.',
      'A door needs its leaf and a full swing. A window needs its glass lines and both jambs. The marked gap has neither.',
      ['Check the opening marked on the drawing.', HAND]],
    'unsupported wall break': 'unresolved opening',
    'opening crosses a wall axis': 'unresolved opening',
    'broken door arc': ['A door swing is incomplete.', 'The arc of the marked door is broken or cut short.', ['Check the door marked on the drawing.', HAND]],
    'empty or excessive page geometry': ['This sheet is blank, or far too heavy to read.', 'There is no line work to measure, or more than a million lines.', [CLEAN]],
    'unresolved text-like stroke cluster': ['Some lettering on this sheet could not be read.',
      'Q-Engine reads standard CAD stroke lettering. The marked text is in another style, or part of it is missing.',
      ['Check the lettering marked on the drawing.', HAND]],
    'invalid scale notation': ['The scale is written in a way Q-Engine cannot read.', 'It understands scales like 1/4" = 1\'-0" and 1:50.', [HAND]],
    'malformed dimension': ['A dimension is written in a way Q-Engine cannot read.', 'It understands feet and inches such as 12\'-6 1/2" and metric such as 3800 MM.',
      ['Check the dimension marked on the drawing.', HAND]],
    'missing or conflicting title scale': ['The sheet states no scale, or two different ones.', 'Q-Engine needs exactly one written scale to check the drawing against.',
      ['Check the scale in the title block.', HAND]],
    'ambiguous dimension set': ['There are too many dimensions on this sheet to sort out.', 'Q-Engine reads one floor plan per sheet.', [HAND]],
    'missing or ambiguous graphic scale': ['The scale bar is missing.',
      'Q-Engine checks the written scale against a drawn scale bar, so a print at the wrong size cannot fool it. This sheet has no bar it can use.',
      ['Add a graphic scale bar to the sheet, or trace it with Measure by hand.']],
    'missing graphic scale tick': ['The scale bar is incomplete.', 'A mark on the scale bar is missing a tick.', ['Check the scale bar marked on the drawing.', HAND]],
    'graphic scale endpoint mismatch': 'missing graphic scale tick',
    'dimension and title scale disagree': ['A dimension does not match the drawing.',
      'The number written on the marked dimension disagrees with the distance actually drawn at the stated scale. The dimension may be wrong, or the sheet may be out of scale.',
      ['Do not price from this sheet until the designer confirms the marked dimension.']],
    'expected subdivision and overall dimension rows': ['The dimension strings are incomplete.',
      'Each measured side needs a row of room-by-room dimensions and an overall dimension beyond it.',
      ['Check the dimension strings marked on the drawing.', HAND]],
    'dimension rows on incompatible sides': 'expected subdivision and overall dimension rows',
    'gapped or ambiguous dimension baseline': 'expected subdivision and overall dimension rows',
    'witness lacks a perpendicular wall': ['A dimension is not tied to a wall.', 'The marked extension line does not lead back to a wall.',
      ['Check the dimension marked on the drawing.', HAND]],
    'missing or ambiguous witness': ['A dimension is missing its extension line.', 'Without it, Q-Engine cannot tell which wall the dimension belongs to.',
      ['Check the dimension marked on the drawing.', HAND]],
    'missing dimension tick or arrow': ['A dimension is missing its tick or arrowhead.', 'The marked dimension line has no end mark.',
      ['Check the dimension marked on the drawing.', HAND]],
    'unreadable, misplaced or ambiguous dimension': ['A dimension is missing, unreadable or under the wrong span.',
      'Q-Engine expected one clear dimension in the marked place.', ['Check the dimension marked on the drawing.', HAND]],
    'overall does not equal exact sum of parts': ['The dimensions do not add up.',
      'The room-by-room dimensions along this side do not sum to the overall dimension. One of them is wrong on the drawing.',
      ['Do not price from this sheet until the designer corrects the marked dimension string.']],
    'unassociated dimension': ['One dimension belongs to nothing.', 'The marked dimension could not be tied to the plan.',
      ['Check the dimension marked on the drawing.', HAND]],
    'dangling wall': ['A wall ends in mid-air.', 'Every wall has to meet another wall at both ends.', [HAND]],
    'open or non-simple wall boundary': ['The walls do not close into rooms.', 'Q-Engine could not walk all the way around every room.', [HAND]],
    'disconnected or inconsistent faces': 'open or non-simple wall boundary',
    'out of memory': ['This sheet is too large for this device.', 'It ran out of memory while reading the drawing.', ['Try on a computer with more memory.']]
  };
  var STAGES = {
    pdf: ['This sheet uses PDF features Q-Engine does not read.',
      'It reads plain line work. Effects such as transparency, shaped clipping or switched layers stop it.',
      ['Plot again with a plain "DWG to PDF" style driver, without transparency.', HAND]],
    certificate: ['The final cross-check did not pass.', 'An independent checker could not reproduce the totals, so nothing is reported.', [HAND]]
  };
  var DEFAULT = ['This sheet could not be verified.', 'Q-Engine only reports numbers it can prove from the drawing itself.', [HAND, CLEAN]];

  function explain(report) {
    var item = report.review[0], found = report.found || {};
    /* A scan has hardly any line work. A drawing with a logo on it has plenty. */
    if (item.stage === 'pdf' && found.images && !(found.strokes > 200)) return REASONS['Unsupported PDF image or XObject'];
    if (item.reason === 'Encrypted PDF is not supported' && state.pictures) {
      return ['This PDF is protected against changes.', 'The automatic reader does not open protected files, but it can be shown and traced.', [HAND, 'Or ask for an unprotected copy.']];
    }
    if (item.stage === 'pdf' && found.text) {
      return ['This sheet uses typed text, which Q-Engine cannot check yet.',
        'It reads drawings whose lettering is plotted as line work, the way CAD stroke fonts plot. This sheet carries ' +
        group(String(found.text)) + ' block' + (found.text === 1 ? '' : 's') + ' of live text instead.',
        [HAND, 'If you have the CAD file, plot it with text as geometry (stroke or SHX fonts) and the reader may do it all.']];
    }
    if (item.stage === 'pdf' && found.images) {
      return ['This sheet has pictures placed on it.', 'Logos, photos and shaded areas are pixels. The automatic reader stops at them, because it cannot tell what they cover.', [HAND, CLEAN]];
    }
    var entry = REASONS[item.reason];
    if (typeof entry === 'string') entry = REASONS[entry];
    return entry || STAGES[item.stage] || DEFAULT;
  }

  /* ---- Engine runner ------------------------------------------------------ */

  var runner = (function () {
    var worker = null, inline = false, handler = function () {}, last = 0;
    function start() {
      try {
        worker = new Worker(asset('worker.js'));
        worker.onmessage = function (e) { handler(e.data); };
        /* A reader that will not start has taken the file down with it. Say so,
         * so the sheet can be traced, and read the next one on this thread. */
        worker.onerror = function (e) {
          if (e && e.preventDefault) e.preventDefault();
          worker = null;
          inline = true;
          handler({ type: 'error', job: last, message: 'The reader could not start.' });
        };
      } catch (err) { inline = true; }
    }
    /* Same protocol as the worker, on this thread. */
    function direct(m) {
      Promise.resolve().then(function () { return QEngine.load(asset('qe.wasm')); }).then(function () {
        if (m.type === 'retake') return emit(m.job, m.page, m.weight);
        var pages = QEngine.open(new Uint8Array(m.bytes));
        handler({ type: 'opened', job: m.job, pages: pages });
        var page = 0;
        (function next() {
          if (m.job !== state.job) return;
          if (page >= Math.max(pages, 1)) return handler({ type: 'done', job: m.job });
          emit(m.job, page++, m.weight);
          setTimeout(next, 0);
        })();
      }).catch(function (err) { handler({ type: 'error', job: m.job, message: String(err.message || err) }); });
    }
    function emit(job, page, weight) {
      var r = QEngine.takeoff(page, weight);
      handler({ type: 'sheet', job: job, page: page, weight: weight, report: r.report, strokes: r.strokes, ms: r.ms });
    }
    return {
      on: function (fn) { handler = fn; },
      post: function (m, transfer) {
        last = m.job;
        if (!worker && !inline) start();
        if (worker) {
          try { worker.postMessage(m, transfer || []); return; } catch (err) { worker = null; inline = true; }
        }
        direct(m);
      }
    };
  })();

  /* ---- Preparing a sheet for display ---------------------------------------- */

  var CLASS_LIMIT = [0.2, 0.3, 0.42, 0.62, 1.1, 2];
  var CLASS_WIDTH = [0.14, 0.25, 0.36, 0.5, 0.85, 1.4, 2.6];
  var CLASS_FLOOR = [0.45, 0.55, 0.65, 0.8, 1.15, 1.5, 2];
  var CLASS_ALPHA = [0.5, 0.75, 0.85, 0.9, 1, 1, 1];

  function inside(pts, x, y) {
    var hit = false;
    for (var i = 0, j = pts.length - 1; i < pts.length; j = i++) {
      var a = pts[i], b = pts[j];
      if ((a[1] > y) !== (b[1] > y) && x < (b[0] - a[0]) * (y - a[1]) / (b[1] - a[1]) + a[0]) hit = !hit;
    }
    return hit;
  }

  /* The largest rectangle of grid cells inside a rectilinear room. */
  function innerRect(corners, gx, gy) {
    var xs = corners.map(function (c) { return c[0]; }), ys = corners.map(function (c) { return c[1]; });
    var x0 = Math.min.apply(null, xs), x1 = Math.max.apply(null, xs);
    var y0 = Math.min.apply(null, ys), y1 = Math.max.apply(null, ys);
    var w = x1 - x0, h = y1 - y0, best = null, bestArea = -1;
    if (w * h > 1600) return [gx[x0], gy[y0], gx[x1], gy[y1]];
    var cell = [];
    for (var j = 0; j < h; j++) {
      for (var i = 0; i < w; i++) cell.push(inside(corners, x0 + i + 0.5, y0 + j + 0.5));
    }
    for (var top = 0; top < h; top++) {
      var open = new Array(w).fill(true);
      for (var bottom = top; bottom < h; bottom++) {
        for (var i2 = 0; i2 < w; i2++) open[i2] = open[i2] && cell[bottom * w + i2];
        for (var a = 0; a < w; a++) {
          if (!open[a]) continue;
          var b = a;
          while (b + 1 < w && open[b + 1]) b++;
          var area = (gx[x0 + b + 1] - gx[x0 + a]) * (gy[y0 + bottom + 1] - gy[y0 + top]);
          if (area > bestArea) { bestArea = area; best = [gx[x0 + a], gy[y0 + top], gx[x0 + b + 1], gy[y0 + bottom + 1]]; }
          a = b;
        }
      }
    }
    return best || [gx[x0], gy[y0], gx[x1], gy[y1]];
  }

  function titleCase(s) {
    return s.toLowerCase().replace(/\b[a-z]/g, function (c) { return c.toUpperCase(); });
  }

  function prepare(msg) {
    var r = msg.report, strokes = msg.strokes, n = strokes.length / 5;
    var s = { report: r, ms: msg.ms, count: n, ok: r.status === 'ACCEPTED', rot: r.rotate || 0, rooms: [], revealed: false, strokes: strokes, page: msg.page, weight: msg.weight };
    var box = r.page_bbox;
    if (!box && n) {
      box = [Infinity, Infinity, -Infinity, -Infinity];
      for (var i = 0; i < n; i++) {
        box[0] = Math.min(box[0], strokes[5 * i], strokes[5 * i + 2]);
        box[1] = Math.min(box[1], strokes[5 * i + 1], strokes[5 * i + 3]);
        box[2] = Math.max(box[2], strokes[5 * i], strokes[5 * i + 2]);
        box[3] = Math.max(box[3], strokes[5 * i + 1], strokes[5 * i + 3]);
      }
    }
    s.box = box || [0, 0, 1224, 792];
    s.blank = !n;
    s.paths = CLASS_WIDTH.map(function () { return new Path2D(); });
    for (var k = 0; k < n; k++) {
      var w = strokes[5 * k + 4], c = 0;
      while (c < CLASS_LIMIT.length && w >= CLASS_LIMIT[c]) c++;
      s.paths[c].moveTo(strokes[5 * k], strokes[5 * k + 1]);
      s.paths[c].lineTo(strokes[5 * k + 2], strokes[5 * k + 3]);
    }
    if (!s.ok) return s;

    var gx = r.grid.x.pt, gy = r.grid.y.pt, t = r.takeoff;
    s.metric = /\d\s*(MM|CM|M)$/.test(r.dimensions.x[0].text);
    s.area = Q(t.area);
    s.walls = Q(t.wall_length);
    s.width = Q(r.dimensions.x[0].inches);
    s.depth = Q(r.dimensions.y[0].inches);
    s.rooms = t.rooms.map(function (room, index) {
      var pts = room.corners.map(function (c) { return [gx[c[0]], gy[c[1]]]; });
      var ys = room.corners.map(function (c) { return c[1]; }), xs = room.corners.map(function (c) { return c[0]; });
      return {
        index: index, pts: pts, corners: room.corners, rect: innerRect(room.corners, gx, gy),
        area: Q(room.area), perimeter: Q(room.perimeter), exactArea: room.area, exactPerimeter: room.perimeter,
        top: Math.max.apply(null, ys), left: Math.min.apply(null, xs), labels: []
      };
    });
    var at = function (axis, inches) { var i = axis.inches.indexOf(inches); return axis.pt[i]; };
    s.walled = new Path2D();
    t.edges.forEach(function (e) {
      s.walled.moveTo(at(r.grid.x, e[0]), at(r.grid.y, e[1]));
      s.walled.lineTo(at(r.grid.x, e[2]), at(r.grid.y, e[3]));
    });
    s.wallWidth = 8 * 72 / Number(r.scale) / 12 * 0.75;
    /* Lettering that sits inside a room names it. */
    r.notes.forEach(function (note) {
      var cx = (note.bbox[0] + note.bbox[2]) / 2, cy = (note.bbox[1] + note.bbox[3]) / 2;
      for (var i = 0; i < s.rooms.length; i++) {
        if (inside(s.rooms[i].pts, cx, cy)) { s.rooms[i].labels.push({ text: note.text, y: cy, x: cx, box: note.bbox }); break; }
      }
    });
    /* Reading order: top row first, then left to right. */
    s.rooms.sort(function (a, b) { return b.top - a.top || a.left - b.left; });
    s.rooms.forEach(function (room, i) {
      room.no = i + 1;
      room.labels.sort(function (a, b) { return b.y - a.y || a.x - b.x; });
      var words = room.labels.map(function (l) { return l.text; }).filter(function (text, at, all) { return all.indexOf(text) === at; });
      room.name = words.length ? titleCase(words.slice(0, 3).join(', ')) : 'Room ' + room.no;
    });
    return s;
  }

  /* ---- Drawing ---------------------------------------------------------------- */

  var ROT = { 0: [1, 0, 0, -1, 0, 1], 90: [0, 1, 1, 0, 0, 0], 180: [-1, 0, 0, 1, 1, 0], 270: [0, -1, -1, 0, 1, 1] };
  var surface = { W: 1, H: 1, dpr: 1 };
  var colors = {};
  var PRINT = { paper: '#ffffff', sheet: '#ffffff', ink: '#10283c', ink2: '#47627a', rule: '#b8c4cf', accent: '#0d6eb4', redline: '#b3301a', check: '#166445' };

  function readColors() {
    var css = getComputedStyle(root);
    ['paper', 'sheet', 'ink', 'rule', 'accent', 'redline', 'check'].forEach(function (k) { colors[k] = css.getPropertyValue('--' + k).trim(); });
    colors.ink2 = css.getPropertyValue('--ink-2').trim();
  }

  function shown(s) {
    var bw = s.box[2] - s.box[0], bh = s.box[3] - s.box[1];
    return s.rot % 180 ? [bh, bw] : [bw, bh];
  }

  /* Page points to CSS pixels: [a, b, c, d, e, f]. */
  function matrix(s, v) {
    var m = ROT[s.rot] || ROT[0], bw = s.box[2] - s.box[0], bh = s.box[3] - s.box[1], k = v.k;
    var e0 = m[4] * (s.rot === 180 ? bw : bh), f0 = m[5] * (s.rot === 270 ? bw : bh);
    return [k * m[0], k * m[1], k * m[2], k * m[3],
      k * (e0 - m[0] * s.box[0] - m[2] * s.box[1]) + v.tx,
      k * (f0 - m[1] * s.box[0] - m[3] * s.box[1]) + v.ty];
  }
  function toScreen(m, x, y) { return [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]]; }
  function toPage(m, sx, sy) {
    var det = m[0] * m[3] - m[1] * m[2], x = sx - m[4], y = sy - m[5];
    return [(m[3] * x - m[2] * y) / det, (m[0] * y - m[1] * x) / det];
  }

  function fitView(s, W, H, focus) {
    var size = shown(s), compact = W < 520;
    var pad = { l: 28, r: 28, t: compact ? 52 : 58, b: state.pages > 1 || compact ? 64 : 58 };
    if (state.printing) pad = { l: 10, r: 10, t: 10, b: 10 };
    var k = Math.min((W - pad.l - pad.r) / size[0], (H - pad.t - pad.b) / size[1]);
    var v = { k: k, tx: pad.l + (W - pad.l - pad.r - size[0] * k) / 2, ty: pad.t + (H - pad.t - pad.b - size[1] * k) / 2 };
    if (!focus) return v;
    /* Frame a region of the page with generous margin. */
    var m = matrix(s, { k: 1, tx: 0, ty: 0 });
    var p = toScreen(m, focus[0], focus[1]), q = toScreen(m, focus[2], focus[3]);
    var x0 = Math.min(p[0], q[0]), x1 = Math.max(p[0], q[0]), y0 = Math.min(p[1], q[1]), y1 = Math.max(p[1], q[1]);
    var fk = Math.min((W * 0.3) / Math.max(x1 - x0, 1), (H * 0.25) / Math.max(y1 - y0, 1), k * 3.5);
    fk = Math.max(fk, k);
    return { k: fk, tx: W / 2 - (x0 + x1) / 2 * fk, ty: H / 2 - (y0 + y1) / 2 * fk };
  }

  function polygon(pts) {
    ctx.beginPath();
    pts.forEach(function (p, i) { if (i) ctx.lineTo(p[0], p[1]); else ctx.moveTo(p[0], p[1]); });
    ctx.closePath();
  }

  /* A revision cloud, as a reviewer draws around something to fix. */
  function cloud(x0, y0, x1, y1) {
    var r = 9, pts = [];
    function side(ax, ay, bx, by) {
      var len = Math.hypot(bx - ax, by - ay), n = Math.max(2, Math.round(len / (2 * r)));
      for (var i = 0; i < n; i++) pts.push([ax + (bx - ax) * i / n, ay + (by - ay) * i / n]);
    }
    side(x0, y0, x1, y0); side(x1, y0, x1, y1); side(x1, y1, x0, y1); side(x0, y1, x0, y0);
    var cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
    ctx.beginPath();
    ctx.moveTo(pts[0][0], pts[0][1]);
    for (var i = 0; i < pts.length; i++) {
      var a = pts[i], b = pts[(i + 1) % pts.length];
      var mx = (a[0] + b[0]) / 2, my = (a[1] + b[1]) / 2;
      var dx = mx - cx, dy = my - cy;
      /* Bulge away from the middle, along the side's own normal. */
      var nx = Math.abs(b[1] - a[1]) > Math.abs(b[0] - a[0]) ? Math.sign(dx) : 0;
      var ny = nx ? 0 : Math.sign(dy);
      ctx.quadraticCurveTo(mx + nx * r * 1.5, my + ny * r * 1.5, b[0], b[1]);
    }
    ctx.closePath();
  }

  var frame = 0, anim = null, reveal = null;

  function requestDraw() {
    if (!frame) frame = requestAnimationFrame(function (now) { frame = 0; draw(now); });
  }

  function draw(now) {
    var s = state.sheets[state.current], W = surface.W, H = surface.H, dpr = surface.dpr;
    var C = state.printing ? PRINT : colors;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    if (!s) return;

    if (anim) {
      var t = Math.min(1, (now - anim.start) / anim.dur), e = 1 - Math.pow(1 - t, 3);
      state.view = { k: anim.from.k + (anim.to.k - anim.from.k) * e, tx: anim.from.tx + (anim.to.tx - anim.from.tx) * e, ty: anim.from.ty + (anim.to.ty - anim.from.ty) * e };
      if (t >= 1) anim = null; else requestDraw();
    }
    var v = state.view, m = matrix(s, v), size = shown(s);
    var px = v.tx, py = v.ty, pw = size[0] * v.k, ph = size[1] * v.k;

    /* The sheet lies on the desk. */
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    if (!state.printing) {
      ctx.shadowColor = 'rgba(7, 26, 44, .22)';
      ctx.shadowBlur = 26;
      ctx.shadowOffsetY = 8;
    }
    ctx.fillStyle = C.sheet;
    ctx.fillRect(px, py, pw, ph);
    ctx.shadowColor = 'transparent';
    ctx.strokeStyle = C.rule;
    ctx.lineWidth = 1;
    ctx.strokeRect(px + 0.5, py + 0.5, pw - 1, ph - 1);

    /* The plotter pass: line work appears behind a moving carriage. */
    var progress = 1, overlay = 1;
    if (reveal && reveal.sheet === s) {
      var rt = Math.min(1, (now - reveal.start) / reveal.dur);
      progress = 1 - Math.pow(1 - Math.min(1, rt / 0.8), 2);
      overlay = Math.max(0, (rt - 0.7) / 0.3);
      if (rt >= 1) reveal = null; else requestDraw();
    }
    /* A sheet is shown as the page itself, with its fills, pictures, typed text
     * and stamps: whatever the reader could not see, a person has to be able to.
     * Until that picture is ready the line work stands in. */
    var pictured = false, inked = s.ok && (reveal || state.printing);
    if (s.pictured && !inked) {
      ctx.save();
      ctx.beginPath();
      ctx.rect(px, py, pw, ph);
      ctx.clip();
      try { pictured = QPage.draw(ctx, s.page, m, W, H, dpr); } catch (err) { s.pictured = false; }
      ctx.restore();
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      if (pictured !== s.wasPictured) { s.wasPictured = pictured; $('preview-note').hidden = pictured || s.blank || !s.report.preview; }
    }
    ctx.save();
    ctx.beginPath();
    ctx.rect(px, py, pictured ? 0 : pw * progress, ph);
    ctx.clip();
    ctx.setTransform(dpr * m[0], dpr * m[1], dpr * m[2], dpr * m[3], dpr * m[4], dpr * m[5]);
    ctx.strokeStyle = C.ink;
    ctx.lineCap = 'round';
    var dim = !s.ok && !s.report.preview ? 0.9 : 1;
    for (var c = 0; c < s.paths.length; c++) {
      ctx.globalAlpha = CLASS_ALPHA[c] * dim;
      ctx.lineWidth = Math.max(CLASS_WIDTH[c], CLASS_FLOOR[c] / v.k);
      ctx.stroke(s.paths[c]);
    }
    ctx.restore();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.globalAlpha = 1;
    if (progress < 1 && !pictured) {
      ctx.fillStyle = C.accent;
      ctx.fillRect(px + pw * progress - 1, py, 1.5, ph);
    }
    if (s.blank && !pictured && !s.pictured) {
      ctx.fillStyle = C.ink2;
      ctx.font = '400 14px ' + getComputedStyle(root).getPropertyValue('--display');
      ctx.textAlign = 'center';
      ctx.fillText('Nothing on this sheet could be drawn.', px + pw / 2, py + ph / 2);
      return;
    }
    if (overlay <= 0) return;
    if (pictured) C = PRINT;   // the page is white in either theme
    ctx.globalAlpha = overlay;
    if (s.ok) drawTakeoff(s, m, C); else drawReview(s, m, C);
    ctx.globalAlpha = 1;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    if (hooks.overlay) hooks.overlay(ctx, s, m, C, surface);
  }

  function drawTakeoff(s, m, C) {
    var dpr = surface.dpr, r = s.report, k = state.view.k;
    var mono = getComputedStyle(root).getPropertyValue('--mono');
    if (state.layers.rooms) {
      ctx.setTransform(dpr * m[0], dpr * m[1], dpr * m[2], dpr * m[3], dpr * m[4], dpr * m[5]);
      s.rooms.forEach(function (room, i) {
        var on = i === state.hover || i === state.pick;
        polygon(room.pts);
        ctx.fillStyle = C.accent;
        var base = ctx.globalAlpha;
        ctx.globalAlpha = base * (on ? 0.24 : 0.07);
        ctx.fill();
        ctx.globalAlpha = base;
        if (on) {
          ctx.strokeStyle = C.accent;
          ctx.lineWidth = 2 / k;
          ctx.stroke();
        }
      });
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      /* Numbered tags in the upper left of each room, clear of its lettering. */
      s.rooms.forEach(function (room, i) {
        var a = toScreen(m, room.rect[0], room.rect[1]), b = toScreen(m, room.rect[2], room.rect[3]);
        var x0 = Math.min(a[0], b[0]), y0 = Math.min(a[1], b[1]), w = Math.abs(a[0] - b[0]), h = Math.abs(a[1] - b[1]);
        if (w < 30 || h < 26) return;
        var on = i === state.hover || i === state.pick, cx = x0 + 17, cy = y0 + 17;
        /* Screen boxes of the room's own lettering, which a tag must not cover. */
        var taken = room.labels.map(function (l) {
          var p = toScreen(m, l.box[0], l.box[1]), q = toScreen(m, l.box[2], l.box[3]);
          return [Math.min(p[0], q[0]) - 3, Math.min(p[1], q[1]) - 3, Math.max(p[0], q[0]) + 3, Math.max(p[1], q[1]) + 3];
        });
        var clear = function (ax, ay, bx, by) {
          return taken.every(function (t) { return bx < t[0] || ax > t[2] || by < t[1] || ay > t[3]; });
        };
        if (!clear(cx - 11, cy - 11, cx + 11, cy + 11)) {
          if (clear(x0 + w - 28, cy - 11, x0 + w - 6, cy + 11)) cx = x0 + w - 17; else return;
        }
        ctx.beginPath();
        ctx.arc(cx, cy, 9.5, 0, 6.2832);
        ctx.fillStyle = on ? C.accent : C.sheet;
        ctx.fill();
        ctx.strokeStyle = C.accent;
        ctx.lineWidth = 1.2;
        ctx.stroke();
        ctx.fillStyle = on ? C.sheet : C.accent;
        ctx.font = '400 10.5px ' + mono;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(String(room.no), cx, cy + 0.5);
        var u = UNITS[units()], label = u.area(room.area) + ' ' + u.areaUnit;
        if (cx < x0 + 20 && w > 46 + ctx.measureText(label).width && h > 34 && clear(cx + 13, cy - 8, cx + 19 + ctx.measureText(label).width, cy + 8)) {
          ctx.fillStyle = C.accent;
          ctx.textAlign = 'left';
          ctx.fillText(label, cx + 15, cy + 0.5);
        }
      });
    }
    /* What the reader took for walls, so that one it missed stands out bare. */
    if (state.layers.walls && s.walled) {
      ctx.setTransform(dpr * m[0], dpr * m[1], dpr * m[2], dpr * m[3], dpr * m[4], dpr * m[5]);
      ctx.strokeStyle = C.accent;
      ctx.lineCap = 'butt';
      ctx.lineWidth = Math.max(5 / k, s.wallWidth);
      var was = ctx.globalAlpha;
      ctx.globalAlpha = was * 0.42;
      ctx.stroke(s.walled);
      ctx.globalAlpha = was;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    }
    if (state.layers.openings || state.kind === 'door' || state.kind === 'window') {
      r.takeoff.openings.forEach(function (o) {
        var a = toScreen(m, o.bbox[0], o.bbox[1]), b = toScreen(m, o.bbox[2], o.bbox[3]);
        var cx = (a[0] + b[0]) / 2, cy = (a[1] + b[1]) / 2, strong = state.kind === o.kind;
        var size = Math.min(4, Math.max(2.2, k * 5));
        if (state.kind && !strong && (state.kind === 'door' || state.kind === 'window')) return;
        ctx.strokeStyle = C.accent;
        ctx.fillStyle = C.sheet;
        ctx.lineWidth = strong ? 2 : 1.4;
        if (strong) ctx.strokeRect(Math.min(a[0], b[0]) - 3, Math.min(a[1], b[1]) - 3, Math.abs(a[0] - b[0]) + 6, Math.abs(a[1] - b[1]) + 6);
        ctx.beginPath();
        if (o.kind === 'door') ctx.arc(cx, cy, size, 0, 6.2832); else ctx.rect(cx - size * 0.88, cy - size * 0.88, size * 1.76, size * 1.76);
        ctx.fill();
        ctx.stroke();
      });
    }
    if (state.layers.dims || state.kind === 'overall') {
      ['x', 'y'].forEach(function (axis) {
        r.dimensions[axis].forEach(function (d) {
          if (state.kind === 'overall' && !d.overall && !state.layers.dims) return;
          var a = toScreen(m, d.anchors[0][0], d.anchors[0][1]), b = toScreen(m, d.anchors[1][0], d.anchors[1][1]);
          var strong = d.overall && state.kind === 'overall';
          ctx.strokeStyle = C.accent;
          ctx.lineWidth = strong ? 2.4 : 1.4;
          ctx.beginPath();
          ctx.moveTo(a[0], a[1]);
          ctx.lineTo(b[0], b[1]);
          ctx.stroke();
          [a, b].forEach(function (p) {
            ctx.beginPath();
            ctx.arc(p[0], p[1], strong ? 3.5 : 2.5, 0, 6.2832);
            ctx.fillStyle = C.accent;
            ctx.fill();
          });
        });
      });
    }
  }

  function drawReview(s, m, C) {
    var item = s.report.review[0], box = item.bbox;
    if (!box) return;
    var whole = s.report.page_bbox && box.every(function (v, i) { return Math.abs(v - s.report.page_bbox[i]) < 1e-6; });
    if (whole) return;
    var a = toScreen(m, box[0], box[1]), b = toScreen(m, box[2], box[3]);
    var x0 = Math.min(a[0], b[0]) - 12, y0 = Math.min(a[1], b[1]) - 12, x1 = Math.max(a[0], b[0]) + 12, y1 = Math.max(a[1], b[1]) + 12;
    cloud(x0, y0, x1, y1);
    var base = ctx.globalAlpha;
    ctx.fillStyle = C.redline;
    ctx.globalAlpha = base * 0.08;
    ctx.fill();
    ctx.globalAlpha = base;
    ctx.strokeStyle = C.redline;
    ctx.lineWidth = 1.8;
    ctx.lineJoin = 'round';
    ctx.stroke();
    /* The revision triangle that tags a clouded change. */
    var tx = x1 + 14, ty = y0 - 4;
    ctx.beginPath();
    ctx.moveTo(tx, ty - 11);
    ctx.lineTo(tx + 11, ty + 8);
    ctx.lineTo(tx - 11, ty + 8);
    ctx.closePath();
    ctx.fillStyle = C.sheet;
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = C.redline;
    ctx.font = '400 10px ' + getComputedStyle(root).getPropertyValue('--mono');
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('1', tx, ty + 2.5);
  }

  function resize() {
    var rect = canvas.getBoundingClientRect();
    var dpr = Math.min(window.devicePixelRatio || 1, 3);
    surface = { W: Math.max(rect.width, 1), H: Math.max(rect.height, 1), dpr: dpr };
    canvas.width = Math.round(surface.W * dpr);
    canvas.height = Math.round(surface.H * dpr);
    var s = state.sheets[state.current];
    if (s && !state.userMoved) state.view = fitView(s, surface.W, surface.H);
    requestDraw();
  }

  function moveTo(view, instant) {
    if (instant || reduceMotion) { state.view = view; anim = null; }
    else anim = { from: state.view, to: view, start: performance.now(), dur: 320 };
    requestDraw();
  }

  function zoomAt(factor, sx, sy) {
    var s = state.sheets[state.current];
    if (!s) return;
    var v = state.view, base = fitView(s, surface.W, surface.H).k;
    var k = Math.min(Math.max(v.k * factor, base * 0.5), base * 60);
    factor = k / v.k;
    state.view = { k: k, tx: sx - (sx - v.tx) * factor, ty: sy - (sy - v.ty) * factor };
    state.userMoved = true;
    anim = null;
    requestDraw();
  }

  /* ---- Pointer, wheel and keys --------------------------------------------- */

  var pointers = new Map(), drag = null, pinch = 0, middle = null;

  function roomAt(sx, sy) {
    var s = state.sheets[state.current];
    if (!s || !s.ok || !state.layers.rooms) return -1;
    var p = toPage(matrix(s, state.view), sx, sy);
    for (var i = 0; i < s.rooms.length; i++) if (inside(s.rooms[i].pts, p[0], p[1])) return i;
    return -1;
  }
  function local(e) {
    var r = canvas.getBoundingClientRect();
    return [e.clientX - r.left, e.clientY - r.top];
  }

  /* The mouse press a browser makes up after a touch would take the cursor out
   * of a box this very tap has opened. */
  canvas.addEventListener('touchend', function (e) { e.preventDefault(); }, { passive: false });
  canvas.addEventListener('contextmenu', function (e) { if (hooks.busy && hooks.busy()) e.preventDefault(); });
  canvas.addEventListener('pointerdown', function (e) {
    if (e.pointerType === 'touch') e.preventDefault();
    canvas.setPointerCapture(e.pointerId);
    pointers.set(e.pointerId, local(e));
    if (pointers.size === 1) drag = { at: local(e), view: state.view, moved: false, button: e.button };
    else if (pointers.size === 2) {
      var p = Array.from(pointers.values());
      pinch = Math.hypot(p[0][0] - p[1][0], p[0][1] - p[1][1]);
      middle = [(p[0][0] + p[1][0]) / 2, (p[0][1] + p[1][1]) / 2];
      drag = null;
    }
  });
  canvas.addEventListener('pointermove', function (e) {
    var at = local(e);
    if (pointers.has(e.pointerId)) pointers.set(e.pointerId, at);
    if (pointers.size === 2) {
      var p = Array.from(pointers.values());
      var d = Math.hypot(p[0][0] - p[1][0], p[0][1] - p[1][1]);
      var now = [(p[0][0] + p[1][0]) / 2, (p[0][1] + p[1][1]) / 2], v = state.view;
      if (middle) state.view = { k: v.k, tx: v.tx + now[0] - middle[0], ty: v.ty + now[1] - middle[1] };
      if (pinch > 0 && d > 0) zoomAt(d / pinch, now[0], now[1]);
      pinch = d;
      middle = now;
      return;
    }
    if (drag) {
      var dx = at[0] - drag.at[0], dy = at[1] - drag.at[1];
      if (!drag.moved && Math.hypot(dx, dy) < (e.pointerType === 'touch' ? 10 : 4)) return;
      drag.moved = true;
      canvas.classList.add('grabbing');
      state.view = { k: drag.view.k, tx: drag.view.tx + dx, ty: drag.view.ty + dy };
      state.userMoved = true;
      anim = null;
      requestDraw();
      return;
    }
    if (hooks.move && hooks.move(at, e)) return;
    var hit = roomAt(at[0], at[1]);
    canvas.classList.toggle('pointing', hit >= 0);
    if (hit !== state.hover) { state.hover = hit; markRows(); requestDraw(); }
  });
  function release(e) {
    pointers.delete(e.pointerId);
    canvas.classList.remove('grabbing');
    if (drag && !drag.moved && drag.button === 0 && e.type === 'pointerup') {
      var at = local(e);
      if (!(hooks.click && hooks.click(at, e))) {
        var hit = roomAt(at[0], at[1]);
        state.pick = hit === state.pick ? -1 : hit;
        markRows(true);
        requestDraw();
      }
    }
    drag = null;
    pinch = 0;
    middle = null;
  }
  canvas.addEventListener('pointerup', release);
  canvas.addEventListener('pointercancel', release);
  canvas.addEventListener('pointerleave', function () {
    if (state.hover !== -1) { state.hover = -1; markRows(); requestDraw(); }
  });
  canvas.addEventListener('wheel', function (e) {
    e.preventDefault();
    var at = local(e), unit = e.deltaMode === 1 ? 18 : 1;
    zoomAt(Math.exp(-e.deltaY * unit * (e.ctrlKey ? 0.012 : 0.0018)), at[0], at[1]);
  }, { passive: false });
  canvas.addEventListener('keydown', function (e) {
    if (hooks.key && hooks.key(e)) { e.preventDefault(); return; }
    var step = 60, v = state.view, handled = true;
    if (e.key === '+' || e.key === '=') zoomAt(1.3, surface.W / 2, surface.H / 2);
    else if (e.key === '-' || e.key === '_') zoomAt(1 / 1.3, surface.W / 2, surface.H / 2);
    else if (e.key === '0') fit();
    else if (e.key === 'ArrowLeft') state.view = { k: v.k, tx: v.tx + step, ty: v.ty };
    else if (e.key === 'ArrowRight') state.view = { k: v.k, tx: v.tx - step, ty: v.ty };
    else if (e.key === 'ArrowUp') state.view = { k: v.k, tx: v.tx, ty: v.ty + step };
    else if (e.key === 'ArrowDown') state.view = { k: v.k, tx: v.tx, ty: v.ty - step };
    else handled = false;
    if (handled) { e.preventDefault(); if (e.key.indexOf('Arrow') === 0) state.userMoved = true; requestDraw(); }
  });

  function fit() {
    var s = state.sheets[state.current];
    if (!s) return;
    state.userMoved = false;
    moveTo(fitView(s, surface.W, surface.H));
  }
  $('zoom-in').addEventListener('click', function () { zoomAt(1.4, surface.W / 2, surface.H / 2); });
  $('zoom-out').addEventListener('click', function () { zoomAt(1 / 1.4, surface.W / 2, surface.H / 2); });
  $('zoom-fit').addEventListener('click', fit);

  /* ---- The title block -------------------------------------------------------- */

  function text(id, value) { $(id).textContent = value; }
  /* A figure, set a size smaller when it is long enough to wrap its cell. */
  function figure(id, value) {
    $(id).textContent = value;
    $(id).classList.toggle('long', value.length > 10);
  }

  function markRows(scroll) {
    var rows = $('rooms').tBodies[0].rows;
    for (var i = 0; i < rows.length; i++) {
      var on = i === state.hover || i === state.pick;
      rows[i].classList.toggle('on', on);
      if (on && scroll && i === state.pick && rows[i].scrollIntoView) rows[i].scrollIntoView({ block: 'nearest' });
    }
  }

  function scaleText(r) {
    return r.title.text.replace(/^SCALE\s*:?\s*/, '');
  }

  function renderAccepted(s) {
    var r = s.report, t = r.takeoff, u = UNITS[units()];
    var num = $('area').firstElementChild;
    num.textContent = '';
    u.area(s.area).split(/([,.])/).forEach(function (part) {
      if (!part) return;
      var span = document.createElement('span');
      span.textContent = part;
      if (part === ',' || part === '.') span.className = 'p';
      num.appendChild(span);
    });
    $('area').lastElementChild.textContent = u.areaUnit;
    figure('walls', u.length(s.walls));
    text('room-count', String(s.rooms.length));
    text('doors', String(t.doors));
    text('windows', String(t.windows));
    text('overall', u.length(s.width) + ' × ' + u.length(s.depth));
    text('scale', scaleText(r));
    var head = $('rooms').tHead.rows[0].cells;
    head[2].textContent = 'Area, ' + u.areaUnit;
    head[3].textContent = 'Perimeter';
    var body = $('rooms').tBodies[0];
    body.textContent = '';
    s.rooms.forEach(function (room, i) {
      var tr = document.createElement('tr');
      tr.tabIndex = 0;
      tr.setAttribute('role', 'button');
      tr.setAttribute('aria-label', 'Show ' + room.name + ' on the drawing');
      [[String(room.no), 'n'], [room.name, ''], [u.area(room.area), 'r'], [u.length(room.perimeter), 'r']].forEach(function (cell) {
        var td = document.createElement('td');
        td.textContent = cell[0];
        if (cell[1]) td.className = cell[1];
        tr.appendChild(td);
      });
      tr.addEventListener('mouseenter', function () { state.hover = i; markRows(); requestDraw(); });
      tr.addEventListener('mouseleave', function () { state.hover = -1; markRows(); requestDraw(); });
      var choose = function () {
        state.pick = state.pick === i ? -1 : i;
        if (!state.layers.rooms) setLayer('rooms', true);
        markRows();
        requestDraw();
      };
      tr.addEventListener('click', choose);
      tr.addEventListener('keydown', function (e) { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); choose(); } });
      body.appendChild(tr);
    });
    var dims = r.dimensions.x.length + r.dimensions.y.length;
    text('speed', 'Read ' + group(String(s.count)) + ' lines and checked ' + dims + ' dimensions in ' +
      (s.ms < 10 ? s.ms.toFixed(1) : Math.round(s.ms)) + ' ms, on this device.');
    text('cert-hash', r.certificate_sha256);
  }

  /* Anything wrong with the picture of the page is said beside it. */
  function pageNote() {
    var s = state.sheets[state.current], words = '';
    if (s && s.pictured) words = QPage.status(state.current).message || '';
    else if (s) words = s.unseen || (s.ok || s.count ? state.bookError : '');
    if (s && s.info && s.info.marks) {
      words = (words ? words + ' ' : '') + (s.info.marks === 1 ? 'There is a mark-up on this page. The' : 'There are ' + s.info.marks + ' mark-ups on this page. The') +
        ' reader does not read notes or stamps added on top of a drawing, so read them yourself.';
    }
    text('page-note', words);
    $('page-note-cell').hidden = !words;
  }

  function renderReview(s) {
    var r = s.report, item = r.review[0], words = explain(r);
    text('review-what', words[0]);
    text('review-why', words[1]);
    var list = $('review-todo');
    list.textContent = '';
    var todo = words[2].filter(function (line) { return line !== HAND || $('status').dataset.state !== 'hand'; });
    $('review-do').hidden = !todo.length;
    todo.forEach(function (line) {
      var li = document.createElement('li');
      li.textContent = line;
      list.appendChild(li);
    });
    var whole = !item.bbox || (r.page_bbox && item.bbox.every(function (v, i) { return Math.abs(v - r.page_bbox[i]) < 1e-6; }));
    $('review-find-row').hidden = whole;
    if (document.activeElement !== $('weight')) $('weight').value = s.weight || 0.62;
    text('tech-stage', item.stage);
    text('tech-reason', item.reason);
    text('tech-strokes', group(String(s.count)) + (r.preview ? ' (preview only)' : ''));
  }

  /* The drawing's own number, 'A-101', from the lower right corner of the page
   * as it is read. An index of sheets lists many, so where it stands decides. */
  function sheetNumber(info) {
    var box = info.box, m = ROT[info.rotate] || ROT[0], best = '', far = 0;
    (info.text || []).forEach(function (t) {
      var words = t.str.trim();
      if (!/^[A-Z]{1,3}[.-]?\d{1,3}(?:[.-]\d{1,3})?[A-Z]?$/.test(words)) return;
      var u = (t.x - box[0]) / (box[2] - box[0]), v = (t.y - box[1]) / (box[3] - box[1]);
      var x = m[0] * u + m[2] * v + m[4], y = m[1] * u + m[3] * v + m[5];   // across and down, 0 to 1
      if (x > 0.75 && y > 0.75 && x + y > far) { far = x + y; best = words; }
    });
    return best;
  }
  function sheetName(i) {
    var s = state.sheets[i];
    return 'Sheet ' + (i + 1) + (s && s.number ? ' (' + s.number + ')' : '');
  }

  var pressed = false, moving = false, popup = null, held = {};   // see settle()
  function renderSheets() { settle('sheets', drawSheets); }
  function drawSheets() {
    var nav = $('sheets'), had = Array.prototype.indexOf.call(nav.children, document.activeElement);
    nav.hidden = state.pages < 2;
    if (nav.hidden) return;
    nav.textContent = '';
    for (var i = 0; i < state.pages; i++) (function (i) {
      var s = state.sheets[i], b = document.createElement('button'), dot = document.createElement('i');
      b.type = 'button';
      dot.className = s ? (s.ok ? 'ok' : 'review') : '';
      b.appendChild(dot);
      b.appendChild(document.createTextNode(s && s.number ? (i + 1) + ' \u00b7 ' + s.number : 'Sheet ' + (i + 1)));
      b.setAttribute('aria-current', i === state.current ? 'true' : 'false');
      b.setAttribute('aria-label', sheetName(i) + (s ? (s.ok ? ', measured' : ', to trace by hand') : ', reading'));
      b.disabled = !s;
      b.addEventListener('click', function () { state.chose = true; show(i); });
      nav.appendChild(b);
    })(i);
    if (had >= 0 && nav.children[had]) nav.children[had].focus({ preventScroll: true });
  }

  function renderDoc() {
    var ready = state.sheets.filter(Boolean), good = ready.filter(function (s) { return s.ok; }).length;
    var line = state.name;
    if (state.pages > 1) {
      line += ' · ' + state.pages + ' sheets';
      if (state.done) line += ' · ' + good + ' measured' + (ready.length - good ? ', ' + (ready.length - good) + ' to trace' : '');
    }
    text('doc', line);
  }

  function render() {
    var s = state.sheets[state.current], status = $('status');
    $('intro').hidden = !state.sample;
    renderSheets();
    renderDoc();
    if (!s) {
      status.dataset.state = 'busy';
      text('stamp-word', 'Reading');
      text('stamp-sub', 'one moment');
      text('headline', 'Reading the sheet');
      text('subline', '');
      $('accepted').hidden = $('review').hidden = true;
      pageNote();
      if (hooks.shown) hooks.shown(state.current);
      return;
    }
    var where = state.pages > 1 ? 'Sheet ' + (state.current + 1) + ' of ' + state.pages : 'One sheet';
    $('accepted').hidden = !s.ok;
    $('review').hidden = s.ok;
    $('preview-note').hidden = !(s.report.preview && !s.blank) || !!s.wasPictured;
    document.querySelector('.layers').hidden = !s.ok;
    if (s.ok) {
      var hash = s.report.certificate_sha256.toUpperCase();
      status.dataset.state = 'ok';
      text('stamp-word', 'Verified');
      text('stamp-sub', hash.slice(0, 4) + ' ' + hash.slice(4, 8));
      text('headline', 'Measured and verified');
      text('subline', where + ' · scale ' + scaleText(s.report));
      renderAccepted(s);
    } else {
      /* Most drawings are in a form the reader does not take. Nothing is wrong
       * with them, so the tools come first. A fault in the drawing itself, or a
       * file that cannot be shown, is said first. */
      var fine = (s.report.review[0].stage === 'pdf' || s.report.review[0].stage === 'app') && state.pictures > state.current && !s.unseen;
      status.dataset.state = fine ? 'hand' : 'review';
      text('stamp-word', fine ? 'By hand' : 'Review');
      text('stamp-sub', fine ? 'ready to trace' : 'not verified');
      text('headline', fine ? 'Ready to measure by hand' : 'This one needs you');
      text('subline', where + (fine ? ' · you click, the app does the arithmetic' : ' · it could not be measured automatically'));
      text('review-label', fine ? 'Why it was not measured automatically' : 'What happened');
      renderReview(s);
    }
    /* Before the reasons when there is nothing to fix, after them otherwise. */
    /* Moved only when it has to be: moving it takes the cursor out of it. */
    var next = status.dataset.state === 'hand' ? $('review') : $('review').nextElementSibling;
    if (next !== $('hand') && next !== $('hand').nextElementSibling) $('review').parentNode.insertBefore($('hand'), next);
    $('units-imperial').setAttribute('aria-pressed', String(units() === 'imperial'));
    $('units-metric').setAttribute('aria-pressed', String(units() === 'metric'));
    markRows();
    pageNote();
    if (hooks.shown) hooks.shown(state.current);
  }

  function show(i, quiet) {
    var s = state.sheets[i];
    if (!s) return;
    var moved = state.current !== i;
    state.current = i;
    if (moved && hooks.left) hooks.left();
    state.hover = state.pick = -1;
    state.kind = kept = '';
    ['cell-doors', 'cell-windows', 'cell-overall'].forEach(function (id) { $(id).setAttribute('aria-pressed', 'false'); });
    state.userMoved = false;
    anim = null;
    state.view = fitView(s, surface.W, surface.H);
    if (!s.revealed && !reduceMotion && !quiet) reveal = { sheet: s, start: performance.now(), dur: Math.min(1100, 520 + s.count / 40) };
    s.revealed = true;
    picture(s, i);
    render();
    requestDraw();
  }

  /* ---- Layers, units, theme --------------------------------------------------- */

  function setLayer(name, on) {
    state.layers[name] = on;
    $('layer-' + name).setAttribute('aria-pressed', String(on));
    requestDraw();
  }
  ['rooms', 'walls', 'openings', 'dims'].forEach(function (name) {
    $('layer-' + name).addEventListener('click', function () { setLayer(name, !state.layers[name]); });
  });
  /* Doors, windows and overall size light up on the drawing: on hover for a
   * look, on click to keep. */
  var kept = '';
  [['cell-doors', 'door'], ['cell-windows', 'window'], ['cell-overall', 'overall']].forEach(function (pair) {
    var el = $(pair[0]);
    var set = function (kind) { state.kind = kind; requestDraw(); };
    el.addEventListener('mouseenter', function () { set(pair[1]); });
    el.addEventListener('mouseleave', function () { set(kept); });
    el.addEventListener('click', function () {
      kept = kept === pair[1] ? '' : pair[1];
      ['cell-doors', 'cell-windows', 'cell-overall'].forEach(function (id) { $(id).setAttribute('aria-pressed', 'false'); });
      el.setAttribute('aria-pressed', String(kept === pair[1]));
      set(kept);
    });
    el.setAttribute('aria-pressed', 'false');
  });
  ['imperial', 'metric'].forEach(function (name) {
    $('units-' + name).addEventListener('click', function () { state.units = name; render(); requestDraw(); if (hooks.units) hooks.units(); });
  });

  function store(key, value) {
    try {
      if (value === undefined) return localStorage.getItem(key);
      localStorage.setItem(key, value);
    } catch (err) { /* private mode: carry on without it */ }
    return null;
  }
  function dark() {
    var t = root.getAttribute('data-theme');
    return t ? t === 'dark' : !!(window.matchMedia && matchMedia('(prefers-color-scheme: dark)').matches);
  }
  $('theme').addEventListener('click', function () {
    var next = dark() ? 'light' : 'dark';
    root.setAttribute('data-theme', next);
    store('qe-theme', next);
    readColors();
    requestDraw();
  });
  if (!root.getAttribute('data-theme')) {
    var saved = store('qe-theme');
    if (saved === 'dark' || saved === 'light') root.setAttribute('data-theme', saved);
  }
  if (window.matchMedia) {
    var scheme = matchMedia('(prefers-color-scheme: dark)');
    var again = function () { readColors(); requestDraw(); };
    if (scheme.addEventListener) scheme.addEventListener('change', again);
  }
  new MutationObserver(function () { readColors(); requestDraw(); }).observe(root, { attributes: true, attributeFilter: ['data-theme'] });

  /* ---- Copy, CSV, print ------------------------------------------------------- */

  var toastTimer = 0;
  /* A note inside a dialog that closes comes out with it: its Undo still counts. */
  Array.prototype.forEach.call(document.querySelectorAll('dialog'), function (d) {
    d.addEventListener('close', function () { if (d.contains($('toast'))) document.body.appendChild($('toast')); });
  });
  function hush() { clearTimeout(toastTimer); $('toast').hidden = true; }
  /* A passing note, with one thing to press if it can be taken back. */
  function toast(message, action, fn) {
    var el = $('toast'), top = document.querySelector('dialog[open]'), wide = window.innerWidth > 860 && !top, v = $('viewer').getBoundingClientRect();
    /* On top of an open dialog, or over the drawing and clear of the buttons. */
    if (el.parentNode !== (top || document.body)) (top || document.body).appendChild(el);
    el.style.left = wide ? v.left + v.width / 2 + 'px' : '';
    el.style.maxWidth = wide ? Math.min(620, v.width - 32) + 'px' : '';
    el.textContent = message;
    el.hidden = false;
    clearTimeout(toastTimer);
    if (action) {
      var b = document.createElement('button');
      b.type = 'button';
      b.textContent = action;
      b.addEventListener('click', function () { el.hidden = true; fn(); });
      el.appendChild(b);
    }
    toastTimer = setTimeout(function () { el.hidden = true; }, action ? 8000 : Math.max(2200, message.length * 55));
  }
  function copy(value, done) {
    var ok = function () { toast(done); }, fail = function () { toast('Copying is blocked here. Select the text instead.'); };
    try { navigator.clipboard.writeText(value).then(ok, fail); } catch (err) { fail(); }
  }
  function save(name, value, type) {
    var a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([value], { type: type }));
    a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(function () { URL.revokeObjectURL(a.href); }, 4000);
  }
  function stem() {
    return state.name.replace(/\.pdf$/i, '').replace(/[^\w.-]+/g, '-') + (state.pages > 1 ? '-sheet-' + (state.current + 1) : '');
  }

  /* One spreadsheet cell. Lettering comes off a stranger's drawing, so a cell
   * that a spreadsheet would run as a formula is kept as plain text. */
  function csvCell(v) {
    v = String(v);
    if (/^[=+\-@\t\r]/.test(v) && !/^[+-]?[\d.,]+$/.test(v)) v = "'" + v;
    return /[",\r\n]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v;
  }

  /* Nothing leaves here called verified while a person has said, or has not yet
   * been asked, that a wall is missing from it. */
  function doubt() {
    if (state.sample || !hooks.walls) return '';
    var said = hooks.walls(state.current);
    return said === 'missing' ? 'NOT COMPLETE: a person reported that the reader missed a wall.' : said ? '' : 'Not yet confirmed by a person: that every wall was found.';
  }

  function summary(s) {
    var r = s.report, t = r.takeoff, i = UNITS.imperial, m = UNITS.metric;
    var lines = [
      state.name + (state.pages > 1 ? ', sheet ' + (state.current + 1) + ' of ' + state.pages : '')
    ].concat(doubt() ? [doubt()] : [], [
      'Floor area: ' + i.area(s.area) + ' sq ft (' + m.area(s.area) + ' m²), to wall centerlines',
      'Wall length: ' + i.length(s.walls) + ' (' + m.length(s.walls) + ')',
      'Rooms: ' + s.rooms.length + '   Doors: ' + t.doors + '   Windows: ' + t.windows,
      'Overall: ' + i.length(s.width) + ' x ' + i.length(s.depth),
      'Scale: ' + scaleText(r),
      ''
    ]);
    s.rooms.forEach(function (room) {
      lines.push(room.no + '. ' + room.name + ': ' + i.area(room.area) + ' sq ft, perimeter ' + i.length(room.perimeter));
    });
    lines.push('', (doubt() ? 'Read by ' : 'Verified by ') + r.engine + ', certificate ' + r.certificate_sha256);
    return lines.join('\n');
  }

  function csv(s) {
    var r = s.report, t = r.takeoff, i = UNITS.imperial, m = UNITS.metric;
    var q = csvCell;
    var rows = [
      ['Q-Engine takeoff'], ['File', state.name], ['Sheet', state.current + 1]].concat(doubt() ? [['Warning', doubt()]] : [], [['Scale', scaleText(r)],
      ['Floor area (sq ft)', i.area(s.area, true)], ['Floor area (m2)', m.area(s.area, true)],
      ['Wall length (ft)', fixed(s.walls, 1n, 12n, 3, true)], ['Wall length (m)', fixed(s.walls, 254n, 10000n, 3, true)],
      ['Rooms', s.rooms.length], ['Doors', t.doors], ['Windows', t.windows],
      ['Overall width (in)', r.dimensions.x[0].inches], ['Overall depth (in)', r.dimensions.y[0].inches],
      ['Certificate SHA-256', r.certificate_sha256], [],
      ['No.', 'Room', 'Area (sq ft)', 'Area (m2)', 'Perimeter (ft)', 'Perimeter (m)', 'Exact area (sq in)', 'Exact perimeter (in)']
    ]);
    s.rooms.forEach(function (room) {
      rows.push([room.no, room.name, i.area(room.area, true), m.area(room.area, true), fixed(room.perimeter, 1n, 12n, 3, true),
        fixed(room.perimeter, 254n, 10000n, 3, true), room.exactArea, room.exactPerimeter]);
    });
    return rows.map(function (row) { return row.map(q).join(','); }).join('\r\n') + '\r\n';
  }

  function current() { return state.sheets[state.current]; }
  $('copy').addEventListener('click', function () { copy(summary(current()), 'Summary copied'); });
  $('csv').addEventListener('click', function () { save(stem() + '-takeoff.csv', csv(current()), 'text/csv'); });
  $('cert-copy').addEventListener('click', function () { copy(current().report.certificate, 'Certificate copied'); });
  $('cert-save').addEventListener('click', function () { save(stem() + '-certificate.txt', current().report.certificate + '\n', 'text/plain'); });
  $('print').addEventListener('click', function () { window.print(); });
  window.addEventListener('beforeprint', function () {
    var s = current();
    if (hooks.print && hooks.print(true)) return;
    if (!s) return;
    state.printing = true;
    state.saved = { view: state.view, surface: surface, moved: state.userMoved };
    surface = { W: 900, H: 525, dpr: 2 };
    canvas.width = 1800;
    canvas.height = 1050;
    state.view = fitView(s, 900, 525);
    reveal = anim = null;
    draw(performance.now());
  });
  window.addEventListener('afterprint', function () {
    if (hooks.print) hooks.print(false);
    if (!state.printing) return;
    state.printing = false;
    if (state.saved) { state.userMoved = state.saved.moved; state.view = state.saved.view; }
    resize();
  });

  $('review-find').addEventListener('click', function () {
    var s = current();
    if (!s || s.ok || !s.report.review[0].bbox) return;
    state.userMoved = true;
    moveTo(fitView(s, surface.W, surface.H, s.report.review[0].bbox));
  });
  $('retake').addEventListener('click', function () {
    var weight = parseFloat($('weight').value);
    if (!(weight >= 0.05 && weight <= 5)) return toast('Enter a line thickness from 0.05 to 5 points.');
    var page = state.current;
    state.sheets[page] = null;
    render();
    requestDraw();
    if (hooks.left) hooks.left();
    if (hooks.chose) hooks.chose(page, weight);
    runner.post({ type: 'retake', job: state.job, page: page, weight: weight });
  });
  /* A project can bring its own wall line thickness for a sheet already read. */
  function reread() {
    state.sheets.forEach(function (s, page) {
      var want = s && hooks.weight && hooks.weight(page);
      if (!s || s.weight === undefined || s.weight === (want || 0.62)) return;
      state.sheets[page] = null;
      runner.post({ type: 'retake', job: state.job, page: page, weight: want || 0.62 });
    });
  }

  /* ---- Lists that redraw themselves ------------------------------------------------- */

  /* A list drawn again while a finger is down, or while the cursor is on its way
   * to the next box, takes that box away: the click is lost and so is whatever is
   * typed next. So a redraw waits until the press and the move are over. */
  function settle(key, fn) {
    if (pressed || moving || popup) { held[key] = fn; return; }
    delete held[key];
    fn();
  }
  function flush() {
    if (pressed || moving || popup) return;
    var due = held;
    held = {};
    Object.keys(due).forEach(function (k) { due[k](); });
  }
  function later() { setTimeout(flush, 0); }
  window.addEventListener('pointerdown', function (e) {
    pressed = true;
    popup = e.target && e.target.tagName === 'SELECT' ? e.target : null;   // its list may be open until it changes or is left
  }, true);
  ['pointerup', 'pointercancel', 'blur'].forEach(function (name) {
    window.addEventListener(name, function (e) { if (name === 'blur' && e.target !== window) return; pressed = false; later(); }, true);
  });
  window.addEventListener('pointermove', function (e) { if (pressed && e.pointerType === 'mouse' && !e.buttons) { pressed = false; later(); } }, true);
  document.addEventListener('change', function (e) {
    if (e.target === popup) popup = null;
    moving = true;
    setTimeout(function () { moving = false; flush(); }, 0);
  }, true);
  document.addEventListener('focusout', function (e) { if (e.target === popup) { popup = null; later(); } }, true);

  /* ---- Files -------------------------------------------------------------------- */

  /* A short name for a file's contents, so work done on a drawing comes back
   * when the same drawing is opened again. */
  function fingerprint(bytes) {
    var weak = function () {
      var v = new Uint8Array(bytes), a = 0x811c9dc5, b = 0x01000193;
      for (var i = 0; i < v.length; i++) { a = Math.imul(a ^ v[i], 16777619); b = Math.imul(b + v[i], 2654435761) ^ (b >>> 13); }
      return 'w' + v.length.toString(16) + '-' + (a >>> 0).toString(16) + (b >>> 0).toString(16);
    };
    try {
      return crypto.subtle.digest('SHA-256', bytes).then(function (d) {
        return Array.prototype.map.call(new Uint8Array(d), function (x) { return x.toString(16).padStart(2, '0'); }).join('');
      }).catch(weak);
    } catch (err) { return Promise.resolve(weak()); }
  }

  /* Whatever was chosen last is what opens, however long each file takes. */
  var asked = 0;
  function measure(bytes, name, sample, turn) {
    if (turn !== asked) return Promise.resolve();
    return fingerprint(bytes).then(function (hash) {
      if (turn !== asked) return;
      if (hooks.stay && hooks.stay()) return;
      if (hooks.left) hooks.left(true);
      if (hooks.leaving) hooks.leaving();
      hush();
      state.job++;
      state.sheets = [];
      state.pages = 1;
      state.current = 0;
      state.done = state.engineDone = false;
      state.name = name;
      state.sample = !!sample;
      state.chose = false;
      state.userMoved = false;
      state.hover = state.pick = -1;
      reveal = anim = null;
      $('weight').value = '0.62';
      /* The engine takes the bytes away with it, so the page view gets a copy. */
      var copy = bytes.slice(0), job = state.job;
      if (hooks.opened) hooks.opened({ name: name, hash: hash, sample: !!sample });
      render();
      requestDraw();
      runner.post({ type: 'open', job: job, bytes: bytes, weight: 0.62 }, [bytes]);
      state.pictures = 0;
      state.bookError = '';
      state.book = QPage.open(copy).then(function (d) {
        if (job !== state.job) return 0;
        state.pictures = d.pages;
        render();
        return d.pages;
      }, function (err) {
        if (job === state.job && err.code !== 'replaced') { state.bookError = err.message; render(); }
        return 0;
      });
    });
  }

  /* A page the engine never reached is still a page someone can trace. */
  function unread(page, reason) {
    return { type: 'sheet', page: page, ms: 0, strokes: new Float32Array(0),
      report: { status: 'ABSTAIN_NEEDS_REVIEW', page: page, pages: 0, rotate: 0, page_bbox: null, stats: {}, preview: false, found: {},
        review: [{ stage: 'app', reason: reason, bbox: null }] } };
  }

  /* The page view knows the size, turn and typed text of any page. */
  function picture(s, page) {
    if (s.asked) return Promise.resolve();
    s.asked = true;
    var job = state.job;
    return state.book.then(function (pages) {
      if (job !== state.job || page >= pages) return null;
      return QPage.info(page);
    }).then(function (info) {
      if (!info || job !== state.job || state.sheets[page] !== s) return;
      s.info = info;
      s.number = sheetNumber(info);
      s.pictured = true;
      if (!s.ok) {
        s.box = info.box;
        s.rot = info.rotate;
        if (state.current === page && !state.userMoved) state.view = fitView(s, surface.W, surface.H);
      }
      if (hooks.sheet) hooks.sheet(page);
      if (state.current === page) render(); else renderSheets();
      requestDraw();
    }).catch(function (err) {
      if (job !== state.job || state.sheets[page] !== s) return;
      s.unseen = String((err && err.message) || err);
      if (state.current === page) render();
      if (hooks.sheet) hooks.sheet(page);
    });
  }

  function place(m) {
    /* Someone chose a wall line thickness for this sheet before. */
    var want = hooks.weight && hooks.weight(m.page);
    if (want && m.weight !== undefined && m.weight !== want) {
      state.sheets[m.page] = null;
      runner.post({ type: 'retake', job: state.job, page: m.page, weight: want });
      return;
    }
    var s = state.sheets[m.page] = prepare(m);
    if (hooks.sheet) hooks.sheet(m.page);
    /* Land on the first sheet, then prefer the first one that measured. */
    var landed = state.sheets[state.current];
    if (m.page === state.current) show(m.page);
    else if (landed && !landed.ok && s.ok && !state.userMoved && !state.chose && !(hooks.busy && hooks.busy())) show(m.page);
    else render();
  }

  function finish() {
    state.engineDone = true;
    var job = state.job;
    state.book.then(function (pages) {
      if (job !== state.job) return;
      /* The engine gave up on the file as a whole, but it can still be shown. */
      if (pages > state.pages) {
        var first = state.sheets[0], why = first && !first.ok ? first.report.review[0].reason : 'unread';
        state.pages = pages;
        for (var i = 0; i < pages; i++) if (!state.sheets[i]) place(unread(i, why));
      }
      state.done = true;
      render();
      if (hooks.done) hooks.done();
      lookAhead(job, 0);
    });
  }
  /* The other sheets' numbers and mark-ups, one page at a time, once there is
   * nothing better to do. */
  function lookAhead(job, page) {
    if (job !== state.job || page >= state.pages) return;
    var s = state.sheets[page], next = function () { setTimeout(function () { lookAhead(job, page + 1); }, 0); };
    if (s) picture(s, page).then(next, next); else next();
  }

  runner.on(function (m) {
    if (m.job !== state.job) return;
    if (m.type === 'opened') {
      state.pages = Math.max(m.pages, 1);
      render();
    } else if (m.type === 'sheet') {
      if (m.report.engine) text('version', 'Q-Engine ' + VERSION + ', reader ' + m.report.engine.replace(/^q-engine\s*/i, '') + '. Runs entirely on this device; nothing is uploaded.');
      place(m);
    } else if (m.type === 'done') {
      finish();
    } else if (m.type === 'error') {
      REASONS[m.message] = ['The automatic reader stopped.', m.message, [HAND, 'If it keeps happening, use Report a problem at the bottom.']];
      for (var i = 0; i < state.pages; i++) if (!state.sheets[i]) place(unread(i, m.message));
      finish();
    }
  });

  function openFile(file) {
    if (!file) return;
    if (hooks.file && hooks.file(file)) return;
    var turn = ++asked;
    file.arrayBuffer().then(function (bytes) { measure(bytes, file.name || 'drawing.pdf', false, turn); },
      function () { if (turn === asked) toast('That file could not be read.'); });
  }
  function openSample(url, name) {
    var turn = ++asked;
    fetch(asset(url)).then(function (r) {
      if (!r.ok) throw new Error('missing');
      return r.arrayBuffer();
    }).then(function (bytes) { measure(bytes, name, true, turn); }, function () {
      if (turn !== asked) return;
      state.sheets = [];
      text('headline', 'Open a PDF to begin');
      text('subline', 'The sample plan is not available here.');
      $('status').dataset.state = '';
      text('stamp-word', 'Ready');
      text('stamp-sub', 'no sheet yet');
    });
  }

  $('open').addEventListener('click', function () { $('file').click(); });
  $('file').addEventListener('change', function () { openFile(this.files[0]); this.value = ''; });
  Array.prototype.forEach.call(document.querySelectorAll('[data-sample]'), function (b) {
    b.addEventListener('click', function () { openSample(b.dataset.sample, b.dataset.name); });
  });

  var depth = 0;
  function hasFiles(e) { return e.dataTransfer && Array.prototype.indexOf.call(e.dataTransfer.types || [], 'Files') >= 0; }
  window.addEventListener('dragenter', function (e) { if (hasFiles(e)) { depth++; $('drop').hidden = false; e.preventDefault(); } });
  window.addEventListener('dragover', function (e) { if (hasFiles(e)) e.preventDefault(); });
  window.addEventListener('dragleave', function (e) { if (hasFiles(e) && --depth <= 0) { depth = 0; $('drop').hidden = true; } });
  window.addEventListener('drop', function (e) {
    if (!hasFiles(e)) return;
    e.preventDefault();
    depth = 0;
    $('drop').hidden = true;
    openFile(e.dataTransfer.files[0]);
  });
  window.addEventListener('paste', function (e) {
    var files = e.clipboardData && e.clipboardData.files;
    if (files && files.length) openFile(files[0]);
  });

  /* ---- Start ---------------------------------------------------------------------- */

  function start() {
    readColors();
    if (window.ResizeObserver) new ResizeObserver(resize).observe(canvas); else window.addEventListener('resize', resize);
    resize();
    if (document.fonts && document.fonts.ready) document.fonts.ready.then(requestDraw);
    text('version', 'Q-Engine ' + VERSION + '. Runs entirely on this device; nothing is uploaded.');
    QPage.onupdate = function () { pageNote(); requestDraw(); };
    render();
    openSample('samples/cottage.pdf', 'Sample cottage plan');
    if ('serviceWorker' in navigator && !window.QAssets && /^https?:$/.test(location.protocol) && root.getAttribute('data-host') !== 'artifact') {
      navigator.serviceWorker.register('sw.js').catch(function () {});
    }
  }

  return {
    VERSION: VERSION, $: $, state: state, hooks: hooks, canvas: canvas, start: start, asset: asset, sheet: current,
    render: render, requestDraw: requestDraw, show: show, units: units, UNITS: UNITS, scaleText: scaleText,
    matrix: function (s) { return matrix(s, state.view); }, toScreen: toScreen, toPage: toPage,
    toast: toast, hush: hush, settle: settle, sheetName: sheetName, reread: reread, picture: function (page) { var s = state.sheets[page]; if (s) picture(s, page); }, copy: copy, save: save, store: store, csvCell: csvCell, text: text, stem: stem, openFile: openFile
  };
})();
