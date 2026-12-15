// Runs web/qe.wasm the way the browser does and prints one report per page,
// so the tests can compare it byte for byte with the native build.
//
//   node tests/wasm_takeoff.mjs web/qe.wasm sheet.pdf [sheet.pdf ...]
import { readFileSync } from 'node:fs';

const [wasmPath, ...files] = process.argv.slice(2);
const { instance } = await WebAssembly.instantiate(readFileSync(wasmPath), {});
const x = instance.exports;
const decoder = new TextDecoder();
for (const file of files) {
  const pdf = readFileSync(file);
  const size = Math.max(pdf.length, 1);
  const at = x.qe_alloc(size);
  new Uint8Array(x.memory.buffer, at, pdf.length).set(pdf);
  const pages = x.qe_open(at, pdf.length);
  for (let page = 0; page < Math.max(pages, 1); page++) {
    x.qe_takeoff(page, 0.62);
    process.stdout.write(decoder.decode(new Uint8Array(x.memory.buffer, x.qe_result(), x.qe_result_len())) + '\n');
  }
  x.qe_close();
  x.qe_free(at, size);
}
