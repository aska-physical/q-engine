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

  var tool = null;   // {kind, pts, group, minus, at, snap}
  var editing = false;  // the scale form is open
  var SNAP = 9;      // how close, in screen pixels, counts as "on" a line end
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

  function id() { return 'g' + Date.now().toString(36) + Math.floor(Math.random() * 1296).toString(36); }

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
    if ((kind === 'length' || kind === 'area') && !scaleOf(page())) {
      editing = true;
      render();
      $('scale-box').scrollIntoView({ block: 'nearest' });
      A.toast('Set the scale first. Then lengths and areas mean something.');
      return;
    }
    tool = { kind: kind, pts: [], group: group || null, minus: !!minus, at: null, snap: null, page: page() };
    if (kind !== 'count' && kind !== 'scale' && kind !== 'check') hold();
    canvas.classList.add('tracing');
    toolbar();
    canvas.focus({ preventScroll: true });
    if (window.innerWidth <= 860) $('viewer').scrollIntoView({ block: 'start' });
    A.requestDraw();
  }
  /* Line ends and crossings are found once per sheet, on the first tool. */
  function hold() {
    var s = A.sheet();
    if (s && s.snapper === undefined) s.snapper = s.strokes && s.strokes.length ? T.makeSnapper(s.strokes) : null;
    return s && s.snapper;
  }
  function stop() {
    tool = null;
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
    scale: ['Click one end of a dimension you can read.', 'Now click the other end.'],
    check: ['Pick a different dimension, best one running the other way. Click one end.', 'Now click the other end.']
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
    if (!asking && n && tool.kind !== 'count') hint += ' Hold Shift for a straight line.';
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
    if (asking && document.activeElement !== $('tool-length')) { $('tool-length').value = ''; $('tool-length').focus(); }
  }

  /* Where a click lands: on a line end if one is close, else as clicked. */
  function land(at, e) {
    var s = A.sheet(), m = A.matrix(s), p = A.toPage(m, at[0], at[1]);
    tool.snap = null;
    if (tool.kind !== 'count') {
      var snapper = hold();
      var hit = snapper && snapper.near(p[0], p[1], SNAP / state.view.k);
      if (hit) { tool.snap = [hit[0], hit[1]]; return tool.snap; }
      if (e && e.shiftKey && tool.pts.length) return T.ortho(tool.pts[tool.pts.length - 1], p);
    }
    return p;
  }

  function add(p) {
    var last = tool.pts[tool.pts.length - 1];
    if (last && Math.hypot(last[0] - p[0], last[1] - p[1]) * state.view.k < 2 && tool.kind !== 'count') return;
    tool.pts.push([p[0], p[1]]);
    toolbar();
    A.requestDraw();
  }

  A.hooks.click = function (at, e) {
    if (!tool) return false;
    var two = tool.kind === 'scale' || tool.kind === 'check';
    if (two && tool.pts.length >= 2) return true;
    if (tool.kind === 'area' && tool.pts.length > 2) {
      var m = A.matrix(A.sheet()), first = A.toScreen(m, tool.pts[0][0], tool.pts[0][1]);
      if (Math.hypot(first[0] - at[0], first[1] - at[1]) < 11) { finish(); return true; }
    }
    add(land(at, e));
    return true;
  };
  A.hooks.move = function (at, e) {
    if (!tool) return false;
    if (e.pointerType === 'mouse') { tool.at = land(at, e); A.requestDraw(); }
    return true;
  };
  A.hooks.busy = function () { return !!tool; };
  A.hooks.left = function () { editing = false; if (tool) stop(); };
  A.hooks.key = function (e) {
    if (!tool) return false;
    if (e.key === 'Enter') finish();
    else if (e.key === 'Escape') stop();
    else if (e.key === 'Backspace' || e.key === 'Delete' || (e.key === 'z' && (e.ctrlKey || e.metaKey))) undo();
    else return false;
    return true;
  };
  function undo() {
    if (!tool) return;
    tool.pts.pop();
    toolbar();
    A.requestDraw();
  }
  canvas.addEventListener('dblclick', function (e) { if (tool) { e.preventDefault(); finish(); } });
  canvas.addEventListener('pointerleave', function () { if (tool) { tool.at = tool.snap = null; A.requestDraw(); } });

  function finish() {
    if (!tool || $('tool-done').hidden || $('tool-done').disabled) return;
    var kind = tool.kind, sheet = mine(page()), group = tool.group;
    var shape = { pts: tool.pts, minus: tool.minus };
    var problem = T.measureShape(kind, shape, scaleOf(page())).problem;
    if (problem) { A.toast(problem); return; }
    if (!group) {
      var n = sheet.groups.filter(function (g) { return g.kind === kind; }).length + 1;
      group = { id: id(), name: { length: 'Length ', area: 'Area ', count: 'Count ' }[kind] + n, kind: kind, shapes: [] };
      sheet.groups.push(group);
    }
    group.shapes.push(shape);
    var made = group === tool.group ? '' : group.id;
    stop();
    fresh = made;
    A.changed();
  }
  var fresh = '';

  $('tool-done').addEventListener('click', finish);
  $('tool-undo').addEventListener('click', undo);
  $('tool-cancel').addEventListener('click', stop);

  $('tool-form').addEventListener('submit', function (e) {
    e.preventDefault();
    if (!tool || tool.pts.length !== 2) return;
    var length = X.parseLength($('tool-length').value, A.units() === 'metric' ? 'mm' : undefined);
    if (!length || X.cmp(length, X.ZERO) <= 0) { A.toast('Type a length with its unit, like 12\'-6" or 3800 mm.'); return; }
    var sheet = mine(page()), a = tool.pts[0], b = tool.pts[1];
    if (tool.kind === 'scale') {
      var made = T.measuredScale(a, b, length);
      if (!made) { A.toast('Those two clicks are too close together. Pick a longer dimension.'); return; }
      sheet.scale = made;
      editing = false;
      stop();
      A.toast('Scale set. Now check it against a second dimension.');
    } else {
      sheet.scale = T.checkScale(sheet.scale, a, b, length);
      stop();
      A.toast(sheet.scale.check.ok ? 'The two dimensions agree.' : 'The two dimensions do not agree. Look at the scale box.');
    }
    A.changed();
  });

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
      var ink = INKS[i % INKS.length], best = null, bestLen = -1;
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
            ctx.fill();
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
      if (best && bestLen > 40) {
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
    var words = (s.info.text || []).map(function (t) { return t.str; }).join(' '), at = /(?:@|\bat|\bon)\s*(A[0-4])\b/i.exec(words);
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
        '). Use the one written under the drawing you are tracing, and trace only that drawing with it.';
    }
    return '';
  }

  /* The reader cannot know what it did not see. A person can. */
  function renderWalls(s) {
    var said = doc.sheets[page()] ? doc.sheets[page()].walls || '' : '';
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
    var sheet = mine(page());
    sheet.walls = sheet.walls === answer ? '' : answer;
    if (answer === 'all' && !state.layers.walls) $('layer-walls').click();
    A.render();
    A.changed();
  }
  $('walls-yes').addEventListener('click', function () { sayWalls('all'); });
  $('walls-no').addEventListener('click', function () { sayWalls('missing'); });

  function renderGroups() {
    var list = $('groups'), sheet = doc.sheets[page()], focus = null;
    /* A sheet arriving in the background must not eat a name being typed. */
    var typing = !fresh && document.activeElement && list.contains(document.activeElement) && document.activeElement.dataset.id;
    var half = typing ? { id: typing, words: document.activeElement.value, at: document.activeElement.selectionStart } : null;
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
        var back = el('button', 'link', 'Undo last');
        back.addEventListener('click', function () { g.shapes.pop(); A.changed(); render(); A.requestDraw(); });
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
      if (r.problem) li.appendChild(el('p', 'problem', r.problem));
      list.appendChild(li);
      if (g.id === fresh) focus = name;
    });
    fresh = '';
    if (half) Array.prototype.forEach.call(list.querySelectorAll('input'), function (i) {
      if (i.dataset.id !== half.id) return;
      i.value = half.words;
      i.focus({ preventScroll: true });
      i.setSelectionRange(half.at, half.at);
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
    renderGroups();
    Array.prototype.forEach.call(document.querySelectorAll('[data-tool]'), function (b) {
      b.setAttribute('aria-pressed', String(!!tool && tool.kind === b.dataset.tool && !tool.group));
    });
  }
  A.renderHand = render;

  Array.prototype.forEach.call(document.querySelectorAll('[data-tool]'), function (b) {
    b.addEventListener('click', function () { start(b.dataset.tool); render(); });
  });
  $('scale-change').addEventListener('click', function () { editing = !editing; render(); });
  $('scale-check').addEventListener('click', function () { start('check'); });
  $('scale-measure').addEventListener('click', function () { start('scale'); });
  $('scale-pick').addEventListener('change', function () { $('scale-other').hidden = this.value !== 'other'; if (this.value === 'other') $('scale-other').focus(); });
  $('scale-use').addEventListener('click', function () {
    var s = A.sheet(), pick = $('scale-pick').value, words = pick === 'other' ? $('scale-other').value : pick;
    if (!words) { A.toast('Choose a scale from the list first.'); return; }
    var made = T.printedScale(words);
    if (!made) { A.toast('That scale could not be read. Try 1/4" = 1\'-0" or 1:50.'); return; }
    mine(page()).scale = made;
    editing = false;
    render();
    A.requestDraw();
    A.changed();
    A.toast('Scale set. Now check it against a dimension you can read.');
  });

  A.hooks.shown = render;
  A.hooks.units = function () { render(); A.repaint(); };
  A.repaint = function () {};
})();
