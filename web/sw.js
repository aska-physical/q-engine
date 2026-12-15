/* sw.js: keeps the app usable on a job site with no signal.
 *
 * The shell is fetched fresh whenever the network answers and falls back to
 * the last good copy when it does not. Nothing a user opens is ever cached:
 * drawings never leave the page's memory. */
var CACHE = 'q-engine-1';
var SHELL = ['./', 'index.html', 'app.css', 'app.js', 'engine.js', 'worker.js', 'qe.wasm', 'icon.svg',
  'manifest.webmanifest', 'fonts/jost.woff2', 'fonts/dm-mono-300.woff2', 'fonts/dm-mono-400.woff2',
  'samples/cottage.pdf', 'samples/drawing-set.pdf'];

self.addEventListener('install', function (e) {
  e.waitUntil(caches.open(CACHE).then(function (c) { return c.addAll(SHELL); }).then(function () { return self.skipWaiting(); }));
});

self.addEventListener('activate', function (e) {
  e.waitUntil(caches.keys().then(function (keys) {
    return Promise.all(keys.filter(function (k) { return k !== CACHE; }).map(function (k) { return caches.delete(k); }));
  }).then(function () { return self.clients.claim(); }));
});

self.addEventListener('fetch', function (e) {
  var url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== self.location.origin) return;
  e.respondWith(fetch(e.request).then(function (r) {
    if (r.ok) {
      var copy = r.clone();
      caches.open(CACHE).then(function (c) { c.put(e.request, copy); });
    }
    return r;
  }, function () {
    return caches.match(e.request, { ignoreSearch: true }).then(function (hit) { return hit || caches.match('index.html'); });
  }));
});
