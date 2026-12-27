# q-engine

Open a blueprint PDF, measure it, and get a priced material order: what to buy, in whole packs, by delivery, with markup and tax, on a quote you can print.

There are two ways to measure, and the app always says which one a number came from.

- **Verified.** On clean CAD plots the engine reads the plan by itself: floor area, walls, rooms, doors, windows. Every number is checked against the dimensions drawn on the sheet before it is shown.
- **By hand.** On everything else, scans and typed-text PDFs included, the page is shown and a person traces it. The app sets the scale from a known dimension, checks it against a second one, and does the arithmetic.

A total appears only when every line has an answer. Nothing is guessed to fill a gap.

The drawing, the prices and the quote stay on the device that opens them. Nothing is uploaded, and it keeps working with no signal.

This is an alpha. [docs/ALPHA.md](docs/ALPHA.md) is the guide for testers.

## Use it

```sh
make serve          # http://localhost:8000
```

`make dist` packs the whole app into `dist/q-engine-alpha.html`, one file that opens with a double click. That is the easiest thing to hand a tester.

`web/qe.wasm` is committed, so there is nothing to build first: `python3 -m http.server --directory web` does the same. To deploy, copy `web/` to any static host.

Open the page and a sample plan is already measured. Drop a PDF anywhere on it, or use **Open a PDF**.

- **Verified** sheets show the floor area, the summary figures and the room table. Hover or tap a room to find it on the drawing. Switch between feet-inches and metres at any time; conversions are exact, then rounded once for display.
- On a verified sheet one question is left to a person: is every wall marked? The reader finds walls drawn as two heavy lines. One drawn finer, or filled solid, is missed without a trace, so its numbers go into a quote only after someone has looked.
- **By hand** sheets open straight into the tracing tools. The reason the engine declined is given below them.
- **Review** sheets have a fault worth fixing first, such as a dimension that does not match the drawing. The app says what and circles where.
- A multi-page PDF is a drawing set: each sheet gets its own verdict.
- **Copy summary**, **Download CSV** and **Print** hand the result on. The CSV carries the exact fractions as well as the rounded figures.

## From measurement to quote

Each line of the **Quote** tab ties a measurement to a material: *outside walls × 8 ft high, 1 sheet for every 32 sq ft, second delivery*. The app works out the rest and shows every step.

1. Quantity, in exact fractions, with units checked: an area cannot buy concrete until it has a thickness.
2. Waste, then the least the supplier will sell, then up to a whole pack. Lines for the same material on the same delivery are pooled first; deliveries never share a pack.
3. Price, overhead, profit on top of overhead, tax, rounding. The money is worked out twice, two ways, and shown only if both agree to the cent.

**Price lists** are CSV or JSON. The columns are described in [docs/ALPHA.md](docs/ALPHA.md); `web/samples/price-list.json` is a made-up example. It is the format of `rate_card.py` in blueprint-quote-engine, with one addition both now share: `order_multiple`, the pack size. A price list opened from CSV has no tax rate, so the app asks for one, and keeps it when a newer list is loaded.

**Recipes** remember which materials go with which measurement, so the next drawing starts filled in. A line that cannot find its measurement asks for it.

A quote carries conditions whenever a quantity was traced or typed by hand, or a scale was never checked. The printed quote shows quantities and a price per delivery; costs and markup stay in the order list.

Work is kept in the browser and comes back when the same PDF is opened. **Save project** writes it to a file, without the drawing.

From a terminal:

```sh
make
build/qe takeoff plan.pdf            # one JSON report; exit 0 verified, 2 review
build/qe takeoff set.pdf --all       # every sheet
```

## What it can read by itself today

This is the honest boundary, and it is the same one as the engine it descends from. A sheet is measured automatically only when all of these hold:

- It is a vector PDF plotted from CAD, with lettering plotted as line work in one of the three stroke faces the engine knows. Scans, and PDFs whose text is live font text, are left to be traced by hand.
- Walls are double lines, level or plumb. Angled and curved walls stop it.
- One plan per sheet, with a room-by-room dimension string and an overall dimension along two sides.
- The sheet states one scale and carries a graphic scale bar that agrees with it.

Most drawings in the wild fail at least one of these. Of 31 pages of real and published drawings collected from public sources for this alpha, none was measured automatically, and all 31 stopped at the same first hurdle: the PDF carries typed text, pictures or shading effects the reader does not take. So plan on tracing by hand. Widening the boundary (typed text first, then pictures and effects, angled walls) is the main line of future work.

## How it is built

One freestanding C11 core, compiled twice from the same sources:

| Target | File | Size |
| --- | --- | --- |
| Native command line | `build/qe` | 160 KB |
| WebAssembly, imports nothing | `web/qe.wasm` | 205 KB (70 KB gzipped) |

The two produce byte-identical reports. No libc, no libm, no third-party code: the core brings its own PDF parser, inflate, exact arithmetic, SHA-256 and float formatting, and asks its host for nothing but memory.

```
PDF bytes
  pdf.c, inflate.c      objects, cross-references, streams
  content.c             page content to strokes; anything it cannot account for is refused
  cluster.c, glyphs.c   stroke lettering decoded by shape
  geometry.c            wall rails paired into double walls, levels, doors and windows
  measure.c, units.c    title scale, graphic scale bar, dimension chains with witness lines
  planar.c              rooms traced as faces, then again by flood fill; both must agree
  cert.c                the result written as a certificate of exact integers
  check.c               an independent checker re-derives everything from that certificate
  engine.c              stages, the JSON report, the public API in qe.h
```

Model quantities are exact rationals over 1280-bit integers. Floating point is used only to read coordinates off the page. If a computation would exceed the integer width, the sheet is refused.

`core/check.c` shares no arithmetic with the rest of the core. It is a line-by-line port of `formal/Check.lean`, the Lean 4 specification, with its own big integers.

The app in `web/` is plain HTML, CSS and JavaScript with no framework:

```
exact.js      fractions of whole numbers, units, and lengths as people write them
pricing.js    price lists and the money
takeoff.js    scales, traced shapes, recipes, project files
pageview.js   draws any PDF page, scans included, in the engine's coordinates
app.js        the desk: opening files, the sheet, the engine's results
measure.js    tracing by hand
quote.js      the quote, the paper copy, keeping the work
```

Pages are drawn by [pdf.js](https://github.com/mozilla/pdf.js), vendored in `web/vendor/pdfjs`. It is used for the picture and for suggesting the scales written on a sheet. No automatic quantity comes from it. The engine and pdf.js run in Web Workers; `sw.js` keeps the app available offline and never caches a user's drawing.

## Relationship to blueprint-quote-engine

q-engine is a standalone rewrite of the `cad_takeoff` path of [blueprint-quote-engine](https://github.com/aska-physical/blueprint-quote-engine) (Python, a PDFio-based C reader and a Lean checker) as a single C core that can run in a browser. The report keeps that engine's schema and adds what the interface needs: the page count and rotation, room corners, the level grid, the certificate text, and a line-work preview of sheets that were refused.

It is tested for exact agreement with the reference (see below). The known differences all refuse more, never less:

- Encrypted PDFs are refused.
- A damaged cross-reference table is refused rather than repaired.
- A quantity too large for 1280-bit integers is refused, where the reference has no ceiling.

`web/pricing.js` follows `rate_card.py` and `quote_engine.py`, and is held to them by `tools/quote_parity.py`. Where they differ the app refuses more, for example a price list with an unknown or repeated field name.

Not carried over: the CNN glyph decoder, the raster fallbacks, and the guard rail, riser and fixture calculators.

## Verification

Run on this tree before it was pushed:

| Check | Result |
| --- | --- |
| `tools/parity.py`: every field of the report against the reference engine, floats bit for bit, on generated sheets (clean, dense, and 18 kinds of seeded fault) | 12,645 sheets (2,999 accepted, 9,646 refused), 0 mismatches |
| `tools/checker_parity.py`: `check.c` against the compiled Lean checker on mutated certificates | 3,612 certificates, 0 disagreements |
| `make test`: 60 generated sheets against an independently computed answer key; 108 faulty sheets, none accepted; WebAssembly against native on 28 files, byte for byte; certificate tampering; truncated, garbage and bit-flipped files; inflate against zlib on 840 clean and damaged streams | 13 tests pass |
| AddressSanitizer and UBSan over clean, faulty and hostile inputs | 691 runs, no findings |
| `tools/quote_parity.py`: the app's prices against `quote_engine.py` on random price lists and orders, to the cent | 40,000 cases, 0 mismatches |
| Pricing, scale, tracing and recipe rules, each on numbers worked out by hand | 68 tests pass |
| `make test-ui`: the page in headless Chromium by real clicks and keys, desktop and phone: opening and drawing PDF pages, tracing to a printed quote, and the faults three rounds of hostile testing found | 518 checks pass |

Not tried yet: Firefox, Safari, and a real phone. A price list has been through LibreOffice but not through Excel itself.

The parity tools need a built checkout of the reference and are development aids. `make test` needs only Python 3 and Node. CI builds both targets and runs `make test` on every pull request.

All test sheets are synthetic, drawn by `tools/sheetgen.py`. Agreement with the reference on generated sheets does not show how the engine fares on real project drawings; expect most of those to be sent to review until the reading boundary above is widened.

## Speed

One 15,000-stroke sheet (252 KB PDF), PDF bytes to verified report, best run on a 4-core cloud VM:

| Engine | Time |
| --- | --- |
| q-engine, native | 4.9 ms |
| q-engine, WebAssembly (Node 22) | 7.0 ms |
| reference (Python + C + Lean) | 6.2 ms |

The reference already does its heavy lifting in C, so the gain is modest; the point of the rewrite is that the same engine now runs in a browser tab with nothing installed. A 40-sheet, 2.9 MB set is measured in 0.11 s natively. The inflate in `core/inflate.c` decodes the sheet's plot stream 1.6 times as fast as zlib 1.3.

## Layout

```
core/      the engine (C11, freestanding); qe.h is its public API
cli/       build/qe
web/       the app: index.html, app.css, app.js, engine.js, worker.js, sw.js, qe.wasm
formal/    Check.lean, the checker's specification
docs/      ALPHA.md, the guide for testers
tools/     sheetgen.py (test sheets with answer keys), samples.py, parity tools, bundle.mjs (the one-file app)
tests/     unit tests, inflate fuzzer, browser tests (quote_ui is the plain path, quote_edges the ways it goes wrong)
```

```sh
make            # build/qe and web/qe.wasm (cc, clang with wasm-ld)
make test       # engine, pricing and takeoff tests
make test-ui    # browser tests (Playwright)
make dist       # dist/q-engine-alpha.html
make samples    # redraw web/samples
```

## Data boundary

No client drawings, quotes or rate cards belong in this repository. `.gitignore` blocks PDFs; the two tracked sample sheets are synthetic and regenerated by `make samples`.

## Credits

Typefaces: [Jost](https://github.com/indestructible-type/Jost) and [DM Mono](https://github.com/googlefonts/dm-mono), both under the SIL Open Font License 1.1 (`web/fonts/`).
