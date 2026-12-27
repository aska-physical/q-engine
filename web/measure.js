/* measure.js: measuring by hand.
 *
 * When a sheet cannot prove itself, or something on it was never drawn as a
 * room or a wall, a person traces it: set the scale, click the corners, and
 * the amount goes on the same list as the automatic ones, marked as traced.
 * The arithmetic is in takeoff.js. This file is the clicking and drawing. */
(function () {
  'use strict';

  var A = QApp, $ = A.$, T = QTakeoff, X = QExact, state = A.state;
  var canvas = A.canvas;

  /* Everything a person has done to the open drawing. quote.js fills in the
   * rest of it and keeps it saved. */
  var doc = A.doc = { file: { name: '', hash: '', pages: 0 }, sheets: {}, lines: [], details: {}, basis: 'material' };
  A.changed = function () { /* quote.js saves and reprices */ };

  var tool = null;   // {kind, pts, group, minus, at, snap, page, job}
  var editing = false;  // the scale form is open
  var SNAP = 7;      // how close, in screen pixels, counts as "on" a line end
  var snaps = true;  // corners jump to line ends
  var touch = window.matchMedia('(pointer: coarse)').matches; // the last pointer on the drawing was a finger
  var INKS = ['#c2571f', '#7a3fb0', '#1d7a55', '#b0296b', '#8a6a00', '#0d6eb4'];

  function page() { return state.current; }
  function mine(i) {
    if (!doc.sheets[i]) doc.sheets[i] = { scale: null, groups: [], name: '' };
    return doc.sheets[i];
  }
  /* A verified sheet brings its own scale. Anything set by hand comes first
   * only where the engine has none. */
  function scaleOf(i) {
    var s = state.sheets[i];
    if (s && s.ok) return s.scale || (s.scale = T.sheetScale(s.report));
    return doc.sheets[i] ? doc.sheets[i].scale : null;
  }
  A.scaleOf = scaleOf;

  var made = 0;
  function id() { return 'g' + Date.now().toString(36) + (made++).toString(36) + Math.floor(Math.random() * 1296).toString(36); }

  /* ---- Units ---------------------------------------------------------------- */

  function show(kind, value) {
    var u = A.UNITS[A.units()];
    if (kind === 'count') return X.str(value);
    return kind === 'area' ? u.area(value) + ' ' + u.areaUnit : u.length(value);
  }
  A.amount = show;

  /* ---- Tool --------------------------------------------------------------- */

  function start(kind, group, minus) {
    var s = A.sheet();
    if (!s) return;
    var scale = scaleOf(page()), failed = scale && scale.check && !scale.check.ok;
    if ((kind === 'length' || kind === 'area') && (!scale || failed)) {
      editing = true;
      render();
      $('scale-box').scrollIntoView({ block: 'nearest' });
      A.toast(failed ? 'The scale failed its check. Set it again first, or nothing you trace will count.' : 'Set the scale first. Then lengths and areas mean something.');
      return;
    }
    /* Setting or checking the scale in the middle of a trace: the trace waits. */
    var aside = null, short = kind === 'scale' || kind === 'check';
    if (tool && tool.aside) aside = tool.aside; else if (tool && tool.kind !== 'scale' && tool.kind !== 'check' && tool.pts.length) aside = tool;
    if (short) tool = null; else { if (aside) tool = aside; aside = null; drop(); }
    state.chose = true;   // the person is at work here, so no other sheet may take over
    tool = { aside: aside, kind: kind, pts: [], group: group || null, minus: !!minus, at: null, snap: null, page: page(), job: state.job };
    if (kind !== 'count' && kind !== 'scale' && kind !== 'check') hold();
    canvas.classList.add('tracing');
    toolbar();
    canvas.focus({ preventScroll: true });
    if (window.innerWidth <= 860) window.scrollTo(0, 0);   // the drawing sits right under the header
    A.requestDraw();
  }
  /* Line ends and crossings are found once per sheet, on the first tool. */
  function hold() {
    var s = A.sheet();
    if (s && s.snapper === undefined) s.snapper = s.strokes && s.strokes.length ? T.makeSnapper(s.strokes) : null;
    return s && s.snapper;
  }
  /* Corners take minutes to click and one slip to lose. */
  function drop() {
    var was = tool;
    tool = null;
    if (!was || was.job !== state.job || was.pts.length < 2 || was.kind === 'scale' || was.kind === 'check') return;
    A.toast('Trace dropped.', 'Undo', function () {
      if (was.job !== state.job || !state.sheets[was.page]) return;
      if (tool) { if (tool.aside) tool = tool.aside; drop(); }   // what is being traced now can be had back in turn
      A.show(was.page);
      resume(was);
    });
  }
  function resume(was) {
    tool = was;
    tool.at = tool.snap = null;
    canvas.classList.add('tracing');
    render();
    toolbar();
    canvas.focus({ preventScroll: true });
    A.requestDraw();
  }
  function cancel() { if (!tool.aside) drop(); stop(); }
  function stop() {
    var after = tool && tool.aside;
    tool = null;
    if (after && after.job === state.job && after.page === page()) { resume(after); return; }
    /* Hiding the box the cursor is in would send it to the top of the page. */
    if ($('toolbar').contains(document.activeElement)) canvas.focus({ preventScroll: true });
    canvas.classList.remove('tracing');
    $('toolbar').hidden = true;
    $('tool-form').hidden = true;
    render();
    A.requestDraw();
  }

  var HINTS = {
    length: ['Click along the line, corner by corner.', 'Finish when you reach the end.'],
    area: ['Click each corner, going around the edge.', 'Finish, or click the first corner again, to close it.'],
    count: ['Click each one.', 'Finish when you have them all.'],
    scale: ['Zoom in and click one end of a dimension you can read.', 'Drag the sheet if you need to, then click the other end.'],
    check: ['Pick a different dimension, best one running the other way. Zoom in and click one end.', 'Now click the other end.']
  };

  function toolbar() {
    if (!tool) return;
    var bar = $('toolbar'), n = tool.pts.length, two = tool.kind === 'scale' || tool.kind === 'check';
    bar.hidden = false;
    var asking = two && n === 2;
    $('tool-form').hidden = !asking;
    var hint = asking ? '' : HINTS[tool.kind][n && (two || n > 1 || tool.kind === 'length') ? 1 : 0];
    if (tool.minus && !n) hint = 'Click each corner of the part to leave out.';
    var scale = scaleOf(page());
    if (tool.kind === 'count' && n) hint = n + ' marked. ' + hint;
    if (!asking && !n && two) hint += touch ? ' Pinch to zoom.' : ' Scroll to zoom.';
    if (!asking && n && tool.kind !== 'count' && !touch) hint += ' Hold Shift for a straight line.';
    if (!asking && scale && !two && tool.kind !== 'count' && !n) {
      /* What one pixel is worth: the honest limit on a click. */
      var px = scale.inchesPerPoint / state.view.k;
      if (px > 1.5) hint += ' Zoom in for a closer trace: one pixel is ' + show('length', X.near(px, 16) || X.ZERO) + ' here.';
    }
    A.text('tool-hint', hint);
    $('tool-hint').hidden = !hint;
    $('tool-done').hidden = two;
    $('tool-done').disabled = n < (tool.kind === 'area' ? 3 : tool.kind === 'length' ? 2 : 1);
    $('tool-undo').disabled = !n;
    $('tool-snap').hidden = tool.kind === 'count' || asking;
    $('tool-snap').setAttribute('aria-pressed', String(snaps));
    $('tool-length').placeholder = A.units() === 'metric' ? '3800 mm or 3.8 m' : '12\'-6" or 3800 mm';
    if (asking && document.activeElement !== $('tool-length')) { $('tool-length').value = ''; $('tool-length').focus(); }
  }

  /* Where a click lands: on a line end if one is close, else as clicked. */
  function land(at, e) {
    var s = A.sheet(), m = A.matrix(s), p = A.toPage(m, at[0], at[1]);
    tool.snap = null;
    if (tool.kind !== 'count') {
      var snapper = snaps && hold();
      var hit = snapper && snapper.near(p[0], p[1], SNAP / state.view.k);
      if (e && e.shiftKey && tool.pts.length) {
        /* Straight comes first. A line end nearby only says how far to go. */
        var from = tool.pts[tool.pts.length - 1], to = T.ortho(from, p), dx = to[0] - from[0], dy = to[1] - from[1], len = dx * dx + dy * dy;
        if (!hit || !len) return to;
        var t = ((hit[0] - from[0]) * dx + (hit[1] - from[1]) * dy) / len;
        tool.snap = [from[0] + t * dx, from[1] + t * dy];
        return tool.snap;
      }
      if (hit) { tool.snap = [hit[0], hit[1]]; return tool.snap; }
    }
    return p;
  }

  /* A double click is one mark, however the hand shook. */
  function add(p, at) {
    var last = tool.pts[tool.pts.length - 1], now = Date.now();
    var twice = tool.last && now - tool.last.when < 450 && Math.hypot(tool.last.at[0] - at[0], tool.last.at[1] - at[1]) < 4.5;
    tool.twice = !!last && (twice || tool.kind !== 'count' && Math.hypot(last[0] - p[0], last[1] - p[1]) * state.view.k < 2);
    tool.last = { when: now, at: at };
    if (tool.twice) return;
    tool.pts.push([p[0], p[1]]);
    toolbar();
    A.requestDraw();
  }

  A.hooks.click = function (at, e) {
    if (!tool || !A.sheet()) return false;
    touch = e.pointerType === 'touch';
    var two = tool.kind === 'scale' || tool.kind === 'check';
    if (two && tool.pts.length >= 2) return true;
    var p = land(at, e);
    if (tool.kind === 'area' && tool.pts.length > 2) {
      /* Closed by the first corner itself. The far corner of a narrow strip can
       * be as near on screen, and leaving it out would halve the area. */
      var m = A.matrix(A.sheet()), first = A.toScreen(m, tool.pts[0][0], tool.pts[0][1]), here = A.toScreen(m, p[0], p[1]);
      var off = Math.hypot(first[0] - here[0], first[1] - here[1]);
      if (Math.min(off, Math.hypot(first[0] - at[0], first[1] - at[1])) < (touch ? 8 : 5)) {
        /* Near but not on it: the click counts as a corner as well, unless the
         * outline would then cross itself. */
        var whole = off > 2 && { pts: tool.pts.concat([[p[0], p[1]]]), minus: tool.minus };
        if (whole && !T.measureShape('area', whole, scaleOf(page())).problem) tool.pts = whole.pts;
        finish();
        return true;
      }
    }
    add(p, at);
    return true;
  };
  A.hooks.move = function (at, e) {
    if (!tool || !A.sheet()) return false;
    if (e.pointerType === 'mouse') { tool.at = land(at, e); A.requestDraw(); }
    return true;
  };
  A.hooks.busy = function () { return !!tool; };
  /* Another sheet, or `gone`: another drawing, where these corners mean nothing. */
  A.hooks.left = function (gone) { editing = false; if (!tool) return; if (tool.aside) tool = tool.aside; if (!gone) drop(); tool = null; stop(); };
  A.hooks.key = function (e) {
    if (!tool) return false;
    if (e.key === 'Enter') finish();
    else if (e.key === 'Escape') cancel();
    else if (e.key === 'Backspace' || e.key === 'Delete' || (e.key === 'z' && (e.ctrlKey || e.metaKey))) undo();
    else return false;
    return true;
  };
  function undo() {
    if (!tool) return;
    tool.pts.pop();
    tool.last = null;
    toolbar();
    canvas.focus({ preventScroll: true });   // so that Enter finishes, and does not press Undo again
    A.requestDraw();
  }
  canvas.addEventListener('dblclick', function (e) {
    if (!tool) return;
    e.preventDefault();
    if (!touch && tool.twice && (tool.kind === 'length' || tool.kind === 'area')) finish();
  });
  /* The box asking for the length keeps the cursor through a second click or a
   * drag to read the number again. The name box keeps it through a double click. */
  var closed = 0;
  canvas.addEventListener('pointerup', function () {
    if (tool && !$('tool-form').hidden) setTimeout(function () { if (tool && !$('tool-form').hidden) $('tool-length').focus({ preventScroll: true }); }, 0);
  });
  canvas.addEventListener('mousedown', function (e) { if (Date.now() - closed < 450) e.preventDefault(); });
  /* Zooming to read a number, then typing it: the cursor comes back. */
  ['zoom-in', 'zoom-out', 'zoom-fit', 'units-imperial', 'units-metric'].forEach(function (name) {
    $(name).addEventListener('click', function (e) { if (tool && e.detail) ($('tool-form').hidden ? canvas : $('tool-length')).focus({ preventScroll: true }); });
  });
  $('viewer').addEventListener('keydown', function (e) { if (tool && e.key === 'Escape' && e.target !== canvas) { e.preventDefault(); cancel(); } });
  canvas.addEventListener('pointerleave', function () { if (tool) { tool.at = tool.snap = null; A.requestDraw(); } });

  function finish() {
    if (!tool || $('tool-done').hidden || $('tool-done').disabled) return;
    var kind = tool.kind, sheet = mine(page()), group = sheet.groups.indexOf(tool.group) >= 0 ? tool.group : null, more = !!group;
    var shape = { pts: tool.pts, minus: tool.minus };
    var problem = T.measureShape(kind, shape, scaleOf(page())).problem;
    if (problem) { A.toast(problem); return; }
    if (!group) {
      var n = sheet.groups.filter(function (g) { return g.kind === kind; }).length + 1, word = { length: 'Length ', area: 'Area ', count: 'Count ' }[kind];
      while (sheet.groups.some(function (g) { return g.name === word + n; })) n++;
      group = { id: id(), name: word + n, kind: kind, shapes: [] };
      sheet.groups.push(group);
    }
    group.shapes.push(shape);
    var called = more ? '' : group.id;
    closed = Date.now();
    stop();
    fresh = called;
    A.changed();
  }
  var fresh = '';

  $('tool-done').addEventListener('click', finish);
  $('tool-undo').addEventListener('click', undo);
  $('tool-cancel').addEventListener('click', cancel);
  $('tool-snap').addEventListener('click', function () { snaps = !snaps; toolbar(); canvas.focus({ preventScroll: true }); });

  $('tool-form').addEventListener('submit', function (e) {
    e.preventDefault();
    if (!tool || tool.pts.length !== 2) return;
    var words = $('tool-length').value.trim(), length = X.parseLength(words), metric = /(m|met(er|re)s?)$/i.test(words);
    if (!length || X.cmp(length, X.ZERO) <= 0) {
      /* A bare number is never given a unit: ten or a thousand times out, the
       * check would still agree. */
      A.toast(/^\d+(\.\d+)?$/.test(words) ? 'Add the unit: ' + (A.units() === 'metric' ? words + ' mm, ' + words + ' cm or ' + words + ' m.' : words + '\' or ' + words + '". Metric works too, like 3800 mm.')
        : /\d,\d/.test(words) ? 'Write it without the comma, like 3800 mm or 3.8 m.' : 'Type a length with its unit, like 12\'-6" or 3800 mm.');
      return;
    }
    var sheet = mine(page()), a = tool.pts[0], b = tool.pts[1];
    if (tool.kind === 'scale') {
      var fresher = T.measuredScale(a, b, length, metric);
      if (!fresher) {
        A.toast(Math.hypot(a[0] - b[0], a[1] - b[1]) < T.MIN_LINE ? 'Those two clicks are too close together. Pick a longer dimension.'
          : 'No drawing is made at that scale. Check the unit of ' + words + '.');
        return;
      }
      stop();
      if (!setScale(sheet, fresher)) return;
      A.toast('Scale set. Now check it against a second dimension.');
    } else {
      var next = T.checkScale(sheet.scale, a, b, length, metric);
      stop();
      /* Clicks that prove nothing either way leave an earlier check standing. */
      if (next.check.error === null) { A.toast(next.check.label); return; }
      sheet.scale = next;
      A.toast(T.oneWay(sheet.scale) ? 'They agree. Now check one running the other way.' : sheet.scale.check.ok ? 'The two dimensions agree.' : 'The two dimensions do not agree. Look at the scale box.');
    }
    A.changed();
  });

  /* Every length and area on the sheet follows its scale. That is what you want
   * when the scale was wrong, and not when the new one is for another detail. */
  function setScale(sheet, next) {
    var moved = [];
    sheet.groups.forEach(function (g) {
      if (g.kind === 'count') return;
      var was = T.measure(g, sheet.scale).value, now = T.measure(g, next).value;
      if (was && now && Math.abs(Number(now[0]) / Number(now[1]) / (Number(was[0]) / Number(was[1])) - 1) > 0.0005) moved.push(g.name + ': ' + show(g.kind, was) + ' becomes ' + show(g.kind, now));
    });
    if (moved.length && !window.confirm('This changes what you have already traced on this sheet:\n\n' + moved.slice(0, 8).join('\n') + (moved.length > 8 ? '\nand ' + (moved.length - 8) + ' more' : '') +
      '\n\nOK if the old scale was wrong.\nCancel if this scale is for another drawing on the same sheet. A sheet holds one scale, so type those amounts on the Quote tab.')) return false;
    sheet.scale = next;
    state.chose = true;
    editing = false;
    return true;
  }

  /* ---- Drawing over the sheet ------------------------------------------------ */

  function path(ctx, m, pts, close) {
    ctx.beginPath();
    pts.forEach(function (p, i) {
      var q = A.toScreen(m, p[0], p[1]);
      if (i) ctx.lineTo(q[0], q[1]); else ctx.moveTo(q[0], q[1]);
    });
    if (close) ctx.closePath();
  }
  function tag(ctx, C, x, y, words, ink) {
    ctx.font = '500 12px ' + getComputedStyle(document.documentElement).getPropertyValue('--display');
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    var w = ctx.measureText(words).width + 12;
    ctx.fillStyle = C.sheet;
    ctx.strokeStyle = ink;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.rect(x - w / 2, y - 10, w, 20);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = C.ink;
    ctx.fillText(words, x, y + 0.5);
  }
  function dot(ctx, p, r, fill, ink) {
    ctx.beginPath();
    ctx.arc(p[0], p[1], r, 0, 6.2832);
    ctx.fillStyle = fill;
    ctx.fill();
    ctx.strokeStyle = ink;
    ctx.lineWidth = 1.6;
    ctx.stroke();
  }

  A.hooks.overlay = function (ctx, s, m, C) {
    var sheet = doc.sheets[page()], base = ctx.globalAlpha;
    (sheet ? sheet.groups : []).forEach(function (g, i) {
      /* While tracing, finished work stays out of the way of the drawing. */
      var ink = INKS[i % INKS.length], best = null, bestLen = -1, quiet = tool && tool.group !== g;
      g.shapes.forEach(function (shape) {
        ctx.strokeStyle = ink;
        ctx.lineWidth = 2.4;
        ctx.lineJoin = 'round';
        if (g.kind === 'count') {
          shape.pts.forEach(function (p) { dot(ctx, A.toScreen(m, p[0], p[1]), 6, C.sheet, ink); });
        } else {
          path(ctx, m, shape.pts, g.kind === 'area');
          if (g.kind === 'area') {
            ctx.fillStyle = shape.minus ? C.sheet : ink;
            ctx.globalAlpha = base * (shape.minus ? 0.55 : 0.16);
            if (!quiet) ctx.fill();
            ctx.globalAlpha = base;
            if (shape.minus) ctx.setLineDash([6, 4]);
          }
          ctx.stroke();
          ctx.setLineDash([]);
        }
        if (shape.minus || g.kind === 'count') return;
        /* The name goes on the group's largest shape. */
        var q = shape.pts.map(function (p) { return A.toScreen(m, p[0], p[1]); });
        var len = q.reduce(function (sum, p, k) { return k ? sum + Math.hypot(p[0] - q[k - 1][0], p[1] - q[k - 1][1]) : 0; }, 0);
        if (len > bestLen) {
          bestLen = len;
          best = g.kind === 'area'
            ? [q.reduce(function (a, p) { return a + p[0]; }, 0) / q.length, q.reduce(function (a, p) { return a + p[1]; }, 0) / q.length]
            : [(q[0][0] + q[1][0]) / 2, (q[0][1] + q[1][1]) / 2 - 15];
        }
      });
      if (best && bestLen > 40 && !quiet) {
        var r = T.measure(g, scaleOf(page()));
        tag(ctx, C, best[0], best[1], g.name + (r.value ? '  ' + show(g.kind, r.value) : ''), ink);
      }
    });
    if (!tool) return;

    var ink2 = tool.kind === 'scale' || tool.kind === 'check' ? C.redline : C.accent;
    var pts = tool.pts.slice(), live = tool.at && !((tool.kind === 'scale' || tool.kind === 'check') && pts.length >= 2);
    if (live) pts.push(tool.at);
    ctx.strokeStyle = ink2;
    ctx.lineWidth = 2;
    if (tool.kind !== 'count' && pts.length > 1) {
      path(ctx, m, pts, false);
      ctx.stroke();
      if (tool.kind === 'area' && pts.length > 2) {
        path(ctx, m, pts, true);
        ctx.fillStyle = ink2;
        ctx.globalAlpha = 0.12;
        ctx.fill();
        ctx.globalAlpha = base;
      }
    }
    tool.pts.forEach(function (p, i) {
      dot(ctx, A.toScreen(m, p[0], p[1]), tool.kind === 'count' ? 6 : i === 0 && tool.kind === 'area' && tool.pts.length > 2 ? 6 : 3.5, C.sheet, ink2);
    });
    if (tool.snap && live) {
      var q = A.toScreen(m, tool.snap[0], tool.snap[1]);
      ctx.strokeStyle = C.redline;
      ctx.lineWidth = 1.6;
      ctx.strokeRect(q[0] - 6, q[1] - 6, 12, 12);
    }
    var scale = scaleOf(page());
    if (scale && live && tool.pts.length && (tool.kind === 'length' || tool.kind === 'area')) {
      var here = A.toScreen(m, tool.at[0], tool.at[1]);
      var leg = T.measureShape('length', { pts: pts.slice(-2), minus: false }, scale);
      if (leg.value) tag(ctx, C, here[0], here[1] - 24, show('length', leg.value), ink2);
    }
  };

  /* ---- The panel ------------------------------------------------------------- */

  function el(name, cls, words) {
    var e = document.createElement(name);
    if (cls) e.className = cls;
    if (words !== undefined) e.textContent = words;
    if (name === 'button') e.type = 'button';
    return e;
  }

  var listed = -1, listedJob = -1;
  function scalePicker(s) {
    /* Scales written on this very sheet come first. */
    var key = page() + (s.info ? 'i' : ''), pick = $('scale-pick');
    if (listed === key && listedJob === state.job) return;
    listed = key;
    listedJob = state.job;
    pick.textContent = '';
    pick.appendChild(new Option('Choose a scale', ''));
    var found = s.info ? T.findScales(s.info.text || []).filter(function (f) { return f.scale; }) : [];
    if (found.length) {
      var g = document.createElement('optgroup');
      g.label = 'Written on this sheet';
      found.slice(0, 8).forEach(function (f) { g.appendChild(new Option(f.label, f.label)); });
      pick.appendChild(g);
    }
    var all = document.createElement('optgroup');
    all.label = 'Common scales';
    T.SCALES.forEach(function (label) { all.appendChild(new Option(label, label)); });
    pick.appendChild(all);
    pick.appendChild(new Option('Another scale\u2026', 'other'));
    $('scale-other').hidden = true;
  }

  function renderScale(s) {
    var scale = scaleOf(page());
    $('scale-box').dataset.state = !scale ? 'none' : s.ok ? 'ok' : !scale.check ? 'unchecked' : scale.check.ok ? 'ok' : 'bad';
    A.text('scale-now', scale ? 'Scale: ' + (s.ok ? A.scaleText(s.report) : scale.label) : 'No scale yet');
    A.text('scale-note', !scale ? 'Lengths and areas need one. Counting does not.'
      : s.ok ? 'Proven from the drawing.'
      : !scale.check ? 'Not checked. Measure a second dimension to be sure.'
      : scale.check.label);
    $('scale-actions').hidden = !!s.ok;
    $('scale-change').textContent = scale ? 'Change' : editing ? 'Close' : 'Set the scale';
    $('scale-check').hidden = !scale;
    $('scale-check').className = scale && !(scale.check && scale.check.ok) ? 'primary' : 'ghost';
    $('scale-form').hidden = s.ok || !editing;
    if (!$('scale-form').hidden) scalePicker(s);
    var warn = s.ok ? '' : scaleTrouble(s);
    A.text('scale-warn', warn);
    $('scale-warn').hidden = !warn;
  }

  /* A printed scale can be wrong for this page in two ways that show. */
  var SIZES = { A0: [2384, 3370], A1: [1684, 2384], A2: [1191, 1684], A3: [842, 1191], A4: [595, 842] };
  function scaleTrouble(s) {
    if (!s.info) return '';
    var words = (s.info.text || []).map(function (t) { return t.str; }).join(' '), at = /1\s*:\s*[\d,]+\s*(?:@|at\b|on\b|\()\s*\(?(A[0-4])\b(?![.-]?\d)/i.exec(words);   // 'see A4.1' is a sheet, not a paper size
    var box = s.info.box, w = Math.min(box[2] - box[0], box[3] - box[1]), h = Math.max(box[2] - box[0], box[3] - box[1]);
    if (at) {
      var name = at[1].toUpperCase(), want = SIZES[name];
      if (Math.abs(w / want[0] - 1) > 0.03 || Math.abs(h / want[1] - 1) > 0.03) {
        return 'This sheet gives its scale for ' + name + ' paper, but this PDF page is ' + (w / 72).toFixed(1) + ' \u00d7 ' + (h / 72).toFixed(1) +
          ' inches, which is not ' + name + '. The printed scale will be wrong. Click a known dimension instead.';
      }
    }
    var seen = T.findScales(s.info.text || []).filter(function (f) { return f.scale; });
    if (seen.length > 1) {
      return 'This sheet has drawings at different scales (' + seen.slice(0, 3).map(function (f) { return f.label; }).join(', ') + (seen.length > 3 ? ' and more' : '') +
        '). A sheet holds one scale here: use the one written under the drawing you trace, and type amounts from the others on the Quote tab.';
    }
    return '';
  }

  /* The answer is about one reading of the sheet. A different one asks again. */
  function wallsOf(i) {
    var d = doc.sheets[i], s = state.sheets[i];
    return d && d.walls && s && s.ok && d.proof === s.report.certificate_sha256 ? d.walls : '';
  }
  A.wallsOf = A.hooks.walls = wallsOf;
  A.hooks.chose = function (i, weight) { mine(i).weight = weight === 0.62 ? null : weight; A.changed(); };
  A.hooks.weight = function (i) { return doc.sheets[i] ? doc.sheets[i].weight || null : null; };

  /* The reader cannot know what it did not see. A person can. */
  function renderWalls(s) {
    var said = wallsOf(page());
    $('walls-check').hidden = !s.ok || state.sample;
    $('walls-check').classList.toggle('warn', !said);
    $('walls-yes').setAttribute('aria-pressed', String(said === 'all'));
    $('walls-no').setAttribute('aria-pressed', String(said === 'missing'));
    $('walls-yes').className = said === 'missing' ? 'ghost' : 'primary';
    $('walls-why').hidden = !!said;
    A.text('walls-ask', said === 'all' ? 'You confirmed that every wall is marked.' : said === 'missing' ? 'You said the reader missed a wall.' : 'Is every wall on the drawing blue?');
    if (s.ok && said === 'missing') {
      $('status').dataset.state = 'review';
      A.text('stamp-word', 'Review');
      A.text('stamp-sub', 'wall missed');
      A.text('headline', 'Measured, but not all of it');
      A.text('subline', 'The numbers below leave out what the reader missed. They are not used in the quote. Trace what you need by hand.');
    }
  }
  function sayWalls(answer) {
    var sheet = mine(page()), s = A.sheet();
    if (!s || !s.ok) return;
    sheet.walls = wallsOf(page()) === answer ? '' : answer;
    sheet.proof = sheet.walls ? s.report.certificate_sha256 : '';
    if (answer === 'all' && !state.layers.walls) $('layer-walls').click();
    A.render();
    A.changed();
  }
  $('walls-yes').addEventListener('click', function () { sayWalls('all'); });
  $('walls-no').addEventListener('click', function () { sayWalls('missing'); });

  function renderGroups() {
    var list = $('groups'), sheet = doc.sheets[page()], focus = null;
    /* A sheet arriving in the background must not eat a name being typed. */
    var typing = !fresh && document.activeElement && document.activeElement.tagName === 'INPUT' && list.contains(document.activeElement) && document.activeElement.dataset.id;
    var half = typing ? { id: typing, words: document.activeElement.value, at: document.activeElement.selectionStart, to: document.activeElement.selectionEnd } : null;
    list.textContent = '';
    (sheet ? sheet.groups : []).forEach(function (g, i) {
      var li = el('li'), key = el('i', 'swatch'), name = el('input'), r = T.measure(g, scaleOf(page()));
      key.style.background = INKS[i % INKS.length];
      name.type = 'text';
      name.value = g.name;
      name.maxLength = 80;
      name.dataset.id = g.id;
      name.setAttribute('aria-label', 'Name of this measurement');
      name.addEventListener('change', function () { g.name = name.value.trim() || g.name; name.value = g.name; A.changed(); A.requestDraw(); });
      name.addEventListener('blur', function () { if (name.dataset.half) { delete name.dataset.half; if (name.value.trim() && name.value.trim() !== g.name) name.dispatchEvent(new Event('change')); } });
      name.addEventListener('keydown', function (e) { if (e.key === 'Enter') name.blur(); });
      li.appendChild(key);
      li.appendChild(name);
      li.appendChild(el('b', r.value ? '' : 'bad', r.value ? show(g.kind, r.value) : 'no amount'));
      var row = el('p', 'mini'), more = el('button', 'link', 'Add more');
      more.addEventListener('click', function () { start(g.kind, g, false); });
      row.appendChild(more);
      if (g.kind === 'area') {
        var cut = el('button', 'link', 'Cut out');
        cut.addEventListener('click', function () { start('area', g, true); });
        row.appendChild(cut);
      }
      if (g.shapes.length > 1) {
        var back = el('button', 'link', 'Remove last piece');
        back.addEventListener('click', function () {
          var lost = g.shapes.pop(), n = lost.pts.length, redraw = function () { A.changed(); render(); A.requestDraw(); };
          redraw();
          A.toast((g.kind === 'count' ? n + (n === 1 ? ' mark' : ' marks') : 'The last piece') + ' removed from ' + g.name + '.', 'Undo', function () {
            if (sheet.groups.indexOf(g) >= 0) g.shapes.push(lost);
            redraw();
          });
        });
        row.appendChild(back);
      }
      var gone = el('button', 'link', 'Delete');
      gone.addEventListener('click', function () {
        var at = sheet.groups.indexOf(g);
        sheet.groups.splice(at, 1);
        A.changed();
        render();
        A.requestDraw();
        A.toast(g.name + ' deleted.', 'Undo', function () { sheet.groups.splice(at, 0, g); A.changed(); render(); A.requestDraw(); });
      });
      row.appendChild(gone);
      li.appendChild(row);
      var edge = g.kind === 'area' && r.value ? T.around(g, scaleOf(page())).value : null;
      if (edge) row.appendChild(el('span', '', 'Around the edge: ' + show('length', edge)));
      if (r.problem) li.appendChild(el('p', 'problem', r.problem));
      list.appendChild(li);
      if (g.id === fresh) focus = name;
    });
    fresh = '';
    if (half) Array.prototype.forEach.call(list.querySelectorAll('input'), function (i) {
      if (i.dataset.id !== half.id) return;
      if (i.value !== half.words) { i.value = half.words; i.dataset.half = '1'; }
      i.focus({ preventScroll: true });
      i.setSelectionRange(half.at, half.to);
    });
    if (focus) { focus.focus({ preventScroll: true }); focus.select(); focus.scrollIntoView({ block: 'nearest' }); }
  }

  function render() {
    var s = A.sheet();
    $('hand').hidden = !s;
    if (!s) { $('walls-check').hidden = true; return; }
    A.text('hand-intro', s.ok
      ? 'Need something the reader does not list, such as a footing or a patio? Trace it here.'
      : 'Set the scale, then trace what you need on the drawing. The amounts go straight to the quote.');
    renderWalls(s);
    renderScale(s);
    A.settle('groups', renderGroups);
    Array.prototype.forEach.call(document.querySelectorAll('[data-tool]'), function (b) {
      b.setAttribute('aria-pressed', String(!!tool && tool.kind === b.dataset.tool && !tool.group));
    });
  }
  A.renderHand = render;

  Array.prototype.forEach.call(document.querySelectorAll('[data-tool]'), function (b) {
    b.addEventListener('click', function () { start(b.dataset.tool); render(); });
  });
  $('scale-change').addEventListener('click', function () { editing = !editing; state.chose = true; render(); });
  $('scale-check').addEventListener('click', function () { start('check'); });
  $('scale-measure').addEventListener('click', function () { start('scale'); });
  $('scale-pick').addEventListener('change', function () { $('scale-other').hidden = this.value !== 'other'; if (this.value === 'other') $('scale-other').focus(); });
  $('scale-use').addEventListener('click', function () {
    var s = A.sheet(), pick = $('scale-pick').value, words = pick === 'other' ? $('scale-other').value : pick;
    if (!words) { A.toast('Choose a scale from the list first.'); return; }
    var next = T.printedScale(words);
    if (!next) { A.toast('That scale could not be read. Try 1/4" = 1\'-0" or 1:50.'); return; }
    if (!setScale(mine(page()), next)) return;
    render();
    A.requestDraw();
    A.changed();
    A.toast('Scale set. Now check it against a dimension you can read.');
  });

  A.hooks.shown = render;
  A.hooks.units = function () { render(); A.repaint(); };
  A.repaint = function () {};
})();
