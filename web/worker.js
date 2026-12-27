/* worker.js: measures sheets off the main thread, one page per turn of the
 * event loop so a newer file can interrupt an older one. */
importScripts('engine.js');

var ready = QEngine.load('qe.wasm');
var latest = 0;

function pause() {
  return new Promise(function (resolve) { setTimeout(resolve, 0); });
}

function send(job, page, weight) {
  var r = QEngine.takeoff(page, weight);
  postMessage({ type: 'sheet', job: job, page: page, weight: weight, report: r.report, strokes: r.strokes, ms: r.ms }, [r.strokes.buffer]);
}

async function run(m) {
  await ready;
  if (m.type === 'retake') return send(m.job, m.page, m.weight);
  latest = m.job;
  var pages = QEngine.open(new Uint8Array(m.bytes));
  postMessage({ type: 'opened', job: m.job, pages: pages });
  /* An unreadable file still gets one report, saying why. */
  for (var page = 0; page < Math.max(pages, 1); page++) {
    if (latest !== m.job) return;
    send(m.job, page, m.weight);
    await pause();
  }
  postMessage({ type: 'done', job: m.job });
}

onmessage = function (e) {
  run(e.data).catch(function (err) {
    postMessage({ type: 'error', job: e.data.job, message: String((err && err.message) || err) });
  });
};
