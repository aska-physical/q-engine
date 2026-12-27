/* pageview.js: the picture of the page itself.
 *
 * The measuring engine only sees line work. People also need to see scans,
 * typed text, hatching and mark-ups, so this file draws the whole PDF page
 * under the measuring layer with the vendored pdf.js (vendor/pdfjs).
 *
 * Page points here are the engine's: unrotated, and already multiplied by the
 * page's UserUnit, so 72 of them are always one inch of paper.
 *
 * draw() never waits. It paints the best picture there is and asks for a
 * better one: first the whole page at a modest size, then, once the view has
 * stopped moving, just the part in view at the screen's own resolution. No
 * canvas made here grows with the zoom. */
var QPage = (function () {
  'use strict';

  var DIR = 'vendor/pdfjs/';
  var WHOLE_PIXELS = 4e6, WHOLE_KEPT = 6;
  var CRISP_PIXELS = 16e6;   // more than a 4K screen; larger windows get a slightly soft picture
  var MAX_SIDE = 8192;       // every browser allows a canvas this long
  var STILL = 150;           // ms without movement before the crisp picture starts

  var loading = null;        // pdf.js itself, fetched on first use
  var opened = 0;            // counts files, so answers about an older one are dropped
  var task = null, doc = null;
  var pages = new Map();     // page -> Promise of { proxy, box, rotate, unit }
  var texts = new Map();     // page -> Promise for info()
  var wholes = new Map();    // page -> picture, least recently used first
  var failures = new Map();  // page -> Error
  var crisp = null;          // the sharp picture of the last still view
  var active = null;         // page whose decoded contents pdf.js is holding
  var filter = null;         // where each drawing operation of that page lands
  var view = null;           // what draw() was last asked for
  var job = null;            // the one picture being made
  var timer = 0;

  function asset(p) { return window.QAssets ? window.QAssets.url(p) : p; }
  /* import() and workers resolve against their own address, so be explicit. */
  function address(p) { return new URL(p, document.baseURI).href; }

  function problem(code, message) {
    var e = new Error(message);
    e.code = code;
    return e;
  }

  /* ---- pdf.js -------------------------------------------------------------- */

  /* pdf.js asks for fonts and image decoders by file name. Answering here,
   * rather than letting it fetch, also works from one inlined file. */
  function Files() {}
  Files.prototype.fetch = function (want) {
    var dir = { wasmUrl: 'wasm/', standardFontDataUrl: 'standard_fonts/' }[want.kind];
    if (!dir) return Promise.reject(new Error('not included: ' + want.filename));
    var path = DIR + dir + want.filename;
    if (window.QAssets) return Promise.resolve(window.QAssets.bytes(path));
    return fetch(path).then(function (r) {
      if (!r.ok) throw new Error('missing: ' + path);
      return r.arrayBuffer();
    }).then(function (b) { return new Uint8Array(b); });
  };

  function load() {
    if (!loading) {
      loading = import(address(asset(DIR + 'pdf.min.js'))).then(function (lib) {
        /* pdf.js runs this in a module worker, or on the page if it cannot. */
        lib.GlobalWorkerOptions.workerSrc = address(asset(DIR + 'pdf.worker.min.js'));
        return lib;
      });
      loading.catch(function () { loading = null; });
    }
    return loading;
  }

  function explain(err) {
    if (err && err.code && err.name === 'Error') return err;
    var name = (err && err.name) || '';
    if (name === 'PasswordException') {
      return problem('locked', 'This PDF is locked with a password. Save a copy without the password and open that.');
    }
    if (name === 'InvalidPDFException') return problem('damaged', 'This file is damaged or is not a PDF.');
    return problem('failed', 'The page could not be drawn. ' + ((err && err.message) || ''));
  }

  /* ---- Opening and closing --------------------------------------------------- */

  function close() {
    opened++;
    stop();
    clearTimeout(timer);
    timer = 0;
    wholes.forEach(release);
    release(crisp);
    pages = new Map();
    texts = new Map();
    wholes = new Map();
    failures = new Map();
    crisp = view = active = filter = null;
    var old = task;
    task = doc = null;
    if (old) old.destroy().catch(function () {});
  }

  /* The bytes are copied before this returns, so the caller may hand the same
   * buffer to the measuring worker straight away. */
  function open(buffer) {
    var bytes;
    close();
    var mine = opened;
    try { bytes = new Uint8Array(buffer).slice(); } catch (err) { return Promise.reject(explain(err)); }
    return load().catch(function () {
      throw problem('viewer', 'The page viewer could not be loaded. Reload the page, or try a current version of Chrome, Edge, Firefox or Safari.');
    }).then(function (lib) {
      if (mine !== opened) throw problem('replaced', 'Another file was opened.');
      task = lib.getDocument({
        data: bytes,
        BinaryDataFactory: Files,
        useWorkerFetch: false,
        wasmUrl: address(DIR + 'wasm/'),
        standardFontDataUrl: address(DIR + 'standard_fonts/'),
        useSystemFonts: false,        // the same letters on every machine
        enableXfa: false,             // no form scripting; the sandbox is not even shipped
        isEvalSupported: false,
        disableWorkerRendering: true,
        verbosity: lib.VerbosityLevel.ERRORS
      });
      return task.promise;
    }).then(function (d) {
      if (mine !== opened) throw problem('replaced', 'Another file was opened.');
      doc = d;
      if (view) pump();
      return { pages: d.numPages };
    }).catch(function (err) {
      if (mine !== opened) throw problem('replaced', 'Another file was opened.');
      throw explain(err);
    });
  }

  function getPage(page) {
    if (!pages.has(page)) {
      if (!doc) return Promise.reject(problem('closed', 'No file is open.'));
      pages.set(page, doc.getPage(page + 1).then(function (proxy) {
        var unit = proxy.userUnit;
        return { proxy: proxy, unit: unit, rotate: proxy.rotate, box: proxy.view.map(function (v) { return v * unit; }) };
      }));
    }
    return pages.get(page);
  }

  function info(page) {
    if (!texts.has(page)) {
      texts.set(page, getPage(page).then(function (p) {
        return p.proxy.getTextContent().then(function (content) {
          return content.items;
        }, function () {
          return [];   // unreadable text only costs the scale hint
        }).then(function (items) {
          var text = [];
          items.forEach(function (it) {
            if (!it.str || !it.str.trim()) return;
            text.push({ str: it.str, x: it.transform[4] * p.unit, y: it.transform[5] * p.unit });
          });
          /* Notes and stamps laid over the page. The engine does not see them. */
          return p.proxy.getAnnotations().then(function (list) {
            return list.filter(function (a) { return a.subtype !== 'Link' && a.subtype !== 'Popup' && a.subtype !== 'Widget'; }).length;
          }, function () { return 0; }).then(function (marks) {
            return { box: p.box.slice(), rotate: p.rotate, userUnit: p.unit, text: text, hasText: text.length > 0, marks: marks };
          });
        });
      }).catch(function (err) { throw explain(err); }));
    }
    return texts.get(page);
  }

  /* ---- Matrices: [a, b, c, d, e, f], as canvas has them ------------------------ */

  function times(p, q) {   // q first, then p
    return [p[0] * q[0] + p[2] * q[1], p[1] * q[0] + p[3] * q[1], p[0] * q[2] + p[2] * q[3], p[1] * q[2] + p[3] * q[3],
      p[0] * q[4] + p[2] * q[5] + p[4], p[1] * q[4] + p[3] * q[5] + p[5]];
  }
  function inverse(m) {
    var det = m[0] * m[3] - m[1] * m[2];
    return [m[3] / det, -m[1] / det, -m[2] / det, m[0] / det,
      (m[2] * m[5] - m[3] * m[4]) / det, (m[1] * m[4] - m[0] * m[5]) / det];
  }
  /* The rectangle a page rectangle covers after m. */
  function bounds(m, r) {
    var x = [m[0] * r[0], m[0] * r[2]], y = [m[1] * r[0], m[1] * r[2]];
    var u = [m[2] * r[1], m[2] * r[3]], v = [m[3] * r[1], m[3] * r[3]];
    return [Math.min(x[0], x[1]) + Math.min(u[0], u[1]) + m[4], Math.min(y[0], y[1]) + Math.min(v[0], v[1]) + m[5],
      Math.max(x[0], x[1]) + Math.max(u[0], u[1]) + m[4], Math.max(y[0], y[1]) + Math.max(v[0], v[1]) + m[5]];
  }
  /* Quarter turns only, evenly scaled: { turn, scale }, or null. */
  function pose(m) {
    var s = Math.max(Math.abs(m[0]), Math.abs(m[1])), e = s * 1e-6;
    if (!(s > 0) || !m.every(isFinite)) return null;
    var near = function (a, b, c, d) {
      return Math.abs(m[0] - a * s) < e && Math.abs(m[1] - b * s) < e && Math.abs(m[2] - c * s) < e && Math.abs(m[3] - d * s) < e;
    };
    var turn = near(1, 0, 0, -1) ? 0 : near(0, 1, 1, 0) ? 90 : near(-1, 0, 0, 1) ? 180 : near(0, -1, -1, 0) ? 270 : -1;
    return turn < 0 ? null : { turn: turn, scale: s };
  }

  /* ---- Pictures ------------------------------------------------------------------ */

  /* A picture is { canvas, m, box, ... } where m takes page points to its pixels. */
  function release(pic) {
    if (pic) pic.canvas.width = pic.canvas.height = 0;   // gives the memory back at once
  }

  function stop() {
    if (!job) return;
    var old = job;
    job = null;
    if (old.task) old.task.cancel();
    release(old);
  }

  /* pdf.js keeps a page's decoded images and operations until told otherwise.
   * One page at a time is enough. */
  function hold(p) {
    if (active === p) return;
    if (active) active.proxy.cleanup();
    active = p;
    filter = null;
  }

  function render(kind, v, p, turn, scale, w, h, dx, dy, only, done) {
    var page = v.page;
    var canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    var port = p.proxy.getViewport({ scale: scale, rotation: turn }), t = port.transform;
    var mine = job = {
      kind: kind, page: page, canvas: canvas, box: p.box, scale: scale, turn: turn, task: null,
      m: [t[0] / p.unit, t[1] / p.unit, t[2] / p.unit, t[3] / p.unit, t[4] + dx, t[5] + dy]
    };
    var fail = function (err) {
      if (job !== mine) return;   // replaced on purpose
      job = null;
      release(mine);
      if (kind === 'whole') failures.set(page, explain(err));
      else v.crispFailed = true;   // the whole picture stays; do not try this view again
      tell();
    };
    try {
      mine.task = p.proxy.render({
        canvas: canvas, viewport: port, transform: [1, 0, 0, 1, dx, dy], background: '#ffffff',
        recordOperations: kind === 'whole', operationsFilter: only
      });
    } catch (err) { return fail(err); }
    mine.task.promise.then(function () {
      if (job !== mine) return;
      job = null;
      mine.task = null;
      done(mine);
      tell();
      pump();
    }, fail);
  }

  function tell() { if (typeof api.onupdate === 'function') api.onupdate(); }

  function blank(canvas) {
    var d = new Uint32Array(canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data.buffer);
    for (var i = 0; i < d.length; i++) if (d[i] !== 0xffffffff) return false;
    return true;
  }

  function drawWhole(v, p) {
    var page = v.page;
    hold(p);
    var size = p.proxy.getViewport({ scale: 1 });
    var scale = Math.min(Math.sqrt(WHOLE_PIXELS / (size.width * size.height)), MAX_SIDE / Math.max(size.width, size.height), 8);
    var w = Math.max(1, Math.ceil(size.width * scale - 1e-6)), h = Math.max(1, Math.ceil(size.height * scale - 1e-6));
    render('whole', v, p, p.rotate, scale, w, h, 0, 0, null, function (pic) {
      wholes.set(page, pic);
      /* pdf.js leaves out what it cannot read and says nothing, so look. */
      if (Array.from(p.proxy.objs || []).some(function (o) { return o[1] === null; })) {
        pic.note = 'Part of this page is an image that could not be read, so something may be missing here. Check it against the original drawing.';
      } else if (blank(pic.canvas)) {
        pic.note = 'This page came out blank. If the original drawing is not blank, the file is damaged: export or scan it again.';
      }
      if (p.proxy.recordedBBoxes) filter = { where: p.proxy.recordedBBoxes, m: pic.m, w: w, h: h };
      while (wholes.size > WHOLE_KEPT) {
        var oldest = wholes.keys().next().value;
        release(wholes.get(oldest));
        wholes.delete(oldest);
      }
    });
  }

  /* The device pixels of the view that show the page, and the matrix to them. */
  function target(v, box) {
    var W = v.W * v.dpr, H = v.H * v.dpr;
    var shrink = Math.min(1, Math.sqrt(CRISP_PIXELS / (W * H)), MAX_SIDE / Math.max(W, H));
    var k = v.dpr * shrink, m = v.m.map(function (x) { return x * k; });
    var at = pose(m);
    if (!at) return null;
    var b = bounds(m, box);
    var r = [Math.max(0, Math.floor(b[0])), Math.max(0, Math.floor(b[1])),
      Math.min(Math.ceil(W * shrink), Math.ceil(b[2])), Math.min(Math.ceil(H * shrink), Math.ceil(b[3]))];
    if (!(r[2] > r[0] && r[3] > r[1])) return null;
    return { m: m, turn: at.turn, scale: at.scale, corner: b, rect: r };
  }

  /* Whether a sharp picture still shows this view pixel for pixel: same size,
   * moved by whole pixels at most, and nothing new has come into sight. */
  function serves(pic, page, t) {
    if (!pic || pic.page !== page || pic.turn !== t.turn || Math.abs(pic.scale / t.scale - 1) > 1e-9) return false;
    var x = t.m[4] - pic.m[4], y = t.m[5] - pic.m[5];
    return Math.abs(x - Math.round(x)) < 0.02 && Math.abs(y - Math.round(y)) < 0.02 &&
      t.rect[0] >= Math.round(x) && t.rect[1] >= Math.round(y) &&
      t.rect[2] <= Math.round(x) + pic.canvas.width && t.rect[3] <= Math.round(y) + pic.canvas.height;
  }

  /* Skips what lies outside the view, so a dense sheet zooms quickly. The
   * recorded places are rounded outward to 1/256 of the page. */
  function inView(m, w, h) {
    if (!filter) return null;
    var r = bounds(times(filter.m, inverse(m)), [0, 0, w, h]), where = filter.where, pad = 1 / 256;
    var x0 = r[0] / filter.w - pad, y0 = r[1] / filter.h - pad, x1 = r[2] / filter.w + pad, y1 = r[3] / filter.h + pad;
    return function (i) {
      return !where.isEmpty(i) && where.minX(i) <= x1 && where.maxX(i) >= x0 && where.minY(i) <= y1 && where.maxY(i) >= y0;
    };
  }

  function drawCrisp(v, p, t) {
    hold(p);
    var w = t.rect[2] - t.rect[0], h = t.rect[3] - t.rect[1];
    var dx = t.corner[0] - t.rect[0], dy = t.corner[1] - t.rect[1];
    var m = [t.m[0], t.m[1], t.m[2], t.m[3], t.m[4] - t.rect[0], t.m[5] - t.rect[1]];
    render('crisp', v, p, t.turn, t.scale, w, h, dx, dy, inView(m, w, h), function (pic) {
      release(crisp);
      crisp = pic;
    });
  }

  /* Starts whatever the current view lacks. Safe to call at any time. */
  function pump() {
    if (!view || !doc) return;
    var v = view, mine = opened;
    if (job && job.page !== v.page) stop();
    if (failures.has(v.page)) return;
    getPage(v.page).then(function (p) {
      if (mine !== opened || v !== view) return;
      if (!wholes.has(v.page)) {
        if (!job) drawWhole(v, p);
        return;
      }
      if (v.crispFailed) return;
      var t = target(v, p.box);
      if (!t || serves(crisp, v.page, t)) return stop();
      if (job) {
        if (serves(job, v.page, t)) return;
        stop();
      }
      var wait = v.since + STILL - performance.now();
      if (wait <= 0) return drawCrisp(v, p, t);
      if (!timer) timer = setTimeout(function () { timer = 0; pump(); }, wait);
    }).catch(function (err) {
      if (mine !== opened) return;
      failures.set(v.page, explain(err));
      tell();
    });
  }

  function paint(ctx, pic, m) {
    var x = times(m, inverse(pic.m));
    ctx.save();
    /* The last row and column of a picture can hang over the page's edge. */
    ctx.setTransform(m[0], m[1], m[2], m[3], m[4], m[5]);
    ctx.beginPath();
    ctx.rect(pic.box[0], pic.box[1], pic.box[2] - pic.box[0], pic.box[3] - pic.box[1]);
    ctx.clip();
    var same = Math.abs(x[0] - 1) < 1e-9 && Math.abs(x[3] - 1) < 1e-9 && Math.abs(x[1]) < 1e-9 && Math.abs(x[2]) < 1e-9 &&
      Math.abs(x[4] - Math.round(x[4])) < 0.02 && Math.abs(x[5] - Math.round(x[5])) < 0.02;
    if (same) ctx.setTransform(1, 0, 0, 1, Math.round(x[4]), Math.round(x[5]));
    else ctx.setTransform(x[0], x[1], x[2], x[3], x[4], x[5]);
    ctx.imageSmoothingEnabled = !same;
    ctx.imageSmoothingQuality = 'medium';
    ctx.drawImage(pic.canvas, 0, 0);
    ctx.restore();
  }

  function draw(ctx, page, m, W, H, dpr) {
    if (!task || !(W > 0 && H > 0 && dpr > 0)) return false;
    var same = view && view.page === page && view.W === W && view.H === H && view.dpr === dpr &&
      view.m.every(function (v, i) { return v === m[i]; });
    if (!same) view = { page: page, m: m.slice(), W: W, H: H, dpr: dpr, since: performance.now(), crispFailed: false };
    pump();
    var device = m.map(function (v) { return v * dpr; });
    if (!pose(device) && !(Math.abs(m[0] * m[3] - m[1] * m[2]) > 0)) return false;
    var whole = wholes.get(page), sharp = crisp && crisp.page === page ? crisp : null;
    if (whole) {
      wholes.delete(page);        // to the young end of the queue
      wholes.set(page, whole);
    }
    var t = sharp && target(view, sharp.box);
    if (whole && !(t && serves(sharp, page, t))) paint(ctx, whole, device);
    if (sharp) paint(ctx, sharp, device);
    return !!(whole || sharp);
  }

  /* What the reader should be told about a page: 'ready' once a picture can be
   * painted, 'failed' with a message, else 'waiting'. A ready page has a message
   * when something on it may be missing. crisp says whether the last view asked for
   * is on screen at full resolution. */
  function status(page) {
    var err = failures.get(page), have = wholes.has(page), sharp = false;
    if (have && view && view.page === page && crisp) {
      var t = target(view, crisp.box);
      sharp = !!t && serves(crisp, page, t);
    }
    return { state: have ? 'ready' : err ? 'failed' : 'waiting', message: (have ? wholes.get(page).note : err && err.message) || null, crisp: sharp };
  }

  /* Pixel sizes of every picture held, for the tests. */
  function held() {
    var size = function (pic) { return { page: pic.page, w: pic.canvas.width, h: pic.canvas.height }; };
    return { whole: Array.from(wholes.values()).map(size), crisp: crisp ? size(crisp) : null, busy: job ? job.kind : null };
  }

  var api = { open: open, close: close, info: info, draw: draw, status: status, held: held, onupdate: null };
  return api;
})();
if (typeof module !== 'undefined') module.exports = QPage;
