// Packs web/ into one HTML file that opens with a double click, for handing to
// a tester: node tools/bundle.mjs [out.html]
//
// A page opened from a folder may not fetch the files beside it, so every part
// travels inside: styles and scripts as they are, everything else as base64.
// The app asks window.QAssets for a part wherever it would have used a path.
import { readFileSync, writeFileSync, readdirSync, statSync, mkdirSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const web = join(dirname(fileURLToPath(import.meta.url)), '..', 'web');
const out = process.argv[2] || join(web, '..', 'dist', 'q-engine-alpha.html');
const read = (p) => readFileSync(join(web, p), 'utf8');
const b64 = (p) => readFileSync(join(web, p)).toString('base64');
const walk = (dir) => readdirSync(join(web, dir)).flatMap((f) => {
  const p = `${dir}/${f}`;
  return statSync(join(web, p)).isDirectory() ? walk(p) : [p];
});

let html = read('index.html');
const swap = (from, to) => {
  if (html.split(from).length !== 2) throw new Error(`index.html: expected exactly one ${from}`);
  html = html.replace(from, () => to);
};

const css = read('app.css').replace(/url\("(fonts\/[^"]+)"\)/g, (_, f) => `url("data:font/woff2;base64,${b64(f)}")`);
swap('<link rel="stylesheet" href="app.css">', `<style>\n${css}\n</style>`);
swap('<link rel="icon" href="icon.svg" type="image/svg+xml">', `<link rel="icon" href="data:image/svg+xml;base64,${b64('icon.svg')}">`);
swap('<link rel="manifest" href="manifest.webmanifest">\n', '');
html = html.replace(/<link rel="preload"[^>]*>\n/, '');

const parts = {};
for (const p of ['qe.wasm', 'engine.js', 'worker.js', ...walk('samples'), ...walk('vendor')]) {
  if (!/(LICENSE|README)/.test(p)) parts[p] = b64(p);
}
const licences = walk('vendor').filter((p) => /LICENSE/.test(p)).concat(walk('fonts').filter((p) => /LICENSE/.test(p)));

const assets = `window.QAssets = (function () {
  'use strict';
  var parts = JSON.parse(document.getElementById('parts').textContent), urls = {};
  var types = { js: 'text/javascript', wasm: 'application/wasm', json: 'application/json', pdf: 'application/pdf' };
  function clean(p) { return p.replace(/^\\.\\//, ''); }
  function bytes(p) {
    var s = parts[clean(p)];
    if (s === undefined) throw new Error('missing part: ' + p);
    var raw = atob(s), out = new Uint8Array(raw.length);
    for (var i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
    return out;
  }
  function url(p) {
    p = clean(p);
    if (urls[p]) return urls[p];
    var body = bytes(p), type = types[p.split('.').pop()] || 'application/octet-stream';
    if (p === 'worker.js') {
      /* The worker cannot look beside itself either: hand it both its parts. */
      var text = new TextDecoder();
      body = text.decode(body).replace("importScripts('engine.js');", function () { return text.decode(bytes('engine.js')); })
        .replace("'qe.wasm'", "'data:application/wasm;base64," + parts['qe.wasm'] + "'");
    }
    return (urls[p] = URL.createObjectURL(new Blob([body], { type: type })));
  }
  return { url: url, bytes: bytes };
})();`;

const scripts = [];
html = html.replace(/<script src="([^"]+)"><\/script>\n?/g, (_, src) => { scripts.push(src); return ''; });
const inline = [assets, ...scripts.map(read)].map((text) => {
  if (/<\/script/i.test(text)) throw new Error('a script holds a closing tag');
  return `<script>\n${text}\n</script>`;
}).join('\n');
swap('</body>', `<script type="application/json" id="parts">${JSON.stringify(parts)}</script>\n${inline}\n<!--\nThird-party parts and their licences:\n\n${
  licences.map((p) => `== ${p}\n${read(p)}`).join('\n\n').replace(/--+>?/g, (m) => '='.repeat(m.length))}\n-->\n</body>`);

mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, html);
console.log(`${relative(process.cwd(), out)}: ${(html.length / 1e6).toFixed(1)} MB, ${scripts.length} scripts, ${Object.keys(parts).length} parts`);
