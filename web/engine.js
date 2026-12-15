/* engine.js: host for qe.wasm.
 *
 * The WebAssembly module imports nothing and owns its memory. This file
 * copies a PDF in, asks for one page at a time, and copies the JSON report
 * and the stroke list back out. It runs inside worker.js, or directly on the
 * page where workers are unavailable. */
var QEngine = (function () {
  'use strict';
  var x = null, loading = null, pdf = 0, size = 0;
  var decoder = new TextDecoder();

  function load(url) {
    if (!loading) {
      loading = fetch(url)
        .then(function (r) {
          if (!r.ok) throw new Error('The measuring engine could not be loaded.');
          return r.arrayBuffer();
        })
        .then(function (bytes) { return WebAssembly.instantiate(bytes, {}); })
        .then(function (module) { x = module.instance.exports; });
    }
    return loading;
  }

  function close() {
    if (!pdf) return;
    x.qe_close();
    x.qe_free(pdf, size);
    pdf = 0;
  }

  /* Returns the page count, or 0 when the file cannot be opened. */
  function open(bytes) {
    close();
    size = Math.max(bytes.length, 1);
    pdf = x.qe_alloc(size);
    if (!pdf) throw new Error('This file is too large to open on this device.');
    new Uint8Array(x.memory.buffer, pdf, bytes.length).set(bytes);
    return x.qe_open(pdf, bytes.length);
  }

  function takeoff(page, weight) {
    var t0 = performance.now();
    x.qe_takeoff(page, weight);
    var ms = performance.now() - t0;
    var json = decoder.decode(new Uint8Array(x.memory.buffer, x.qe_result(), x.qe_result_len()));
    var n = x.qe_stroke_count();
    var strokes = new Float32Array(n * 5);
    if (n) strokes.set(new Float64Array(x.memory.buffer, x.qe_strokes(), n * 5));
    return { report: JSON.parse(json), strokes: strokes, ms: ms };
  }

  return { load: load, open: open, takeoff: takeoff, close: close };
})();
