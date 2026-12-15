# q-engine

Drop a blueprint PDF, get the measurements: floor area, wall length, every room with its area and perimeter, doors, windows, overall size and scale.

Every number is checked against the dimensions drawn on the sheet before it is shown. A sheet that cannot be proven is sent back for review with the problem circled on the drawing. It is never guessed.

It is built for contractors and foremen: one screen, one action, plain words. The drawing is measured on the device that opens it. Nothing is uploaded, and it keeps working with no signal.

## Use it

```sh
make serve          # http://localhost:8000
```

`web/qe.wasm` is committed, so there is nothing to build first: `python3 -m http.server --directory web` does the same. To deploy, copy `web/` to any static host.

Open the page and a sample plan is already measured. Drop a PDF anywhere on it, or use **Open a PDF**.

- **Verified** sheets show the floor area, the summary figures and the room table. Hover or tap a room to find it on the drawing. Switch between feet-inches and metres at any time; conversions are exact, then rounded once for display.
- **Review** sheets show what happened, what to do about it, and where on the sheet it is. No numbers are shown for them.
- A multi-page PDF is a drawing set: each sheet gets its own verdict.
- **Copy summary**, **Download CSV** and **Print** hand the result on. The CSV carries the exact fractions as well as the rounded figures.

From a terminal:

```sh
make
build/qe takeoff plan.pdf            # one JSON report; exit 0 verified, 2 review
build/qe takeoff set.pdf --all       # every sheet
```

## What it can read today

This is the honest boundary, and it is the same one as the engine it descends from. A sheet is measured only when all of these hold:

- It is a vector PDF plotted from CAD, with lettering plotted as line work in one of the three stroke faces the engine knows. Scans, and PDFs whose text is live font text, are sent to review.
- Walls are double lines, level or plumb. Angled and curved walls are sent to review.
- One plan per sheet, with a room-by-room dimension string and an overall dimension along two sides.
- The sheet states one scale and carries a graphic scale bar that agrees with it.

Most drawings in the wild fail at least one of these today and will be sent to review with an explanation. That is deliberate: the product's promise is that a number on screen is right, not that every sheet gets a number. Widening the boundary (live text, more lettering styles, angled walls) is the main line of future work.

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

The interface in `web/` is plain HTML, CSS and JavaScript with no framework and no dependencies: 24 KB gzipped, plus two self-hosted typefaces. The engine runs in a Web Worker; `sw.js` keeps the app available offline and never caches a user's drawing.

## Relationship to blueprint-quote-engine

q-engine is a standalone rewrite of the `cad_takeoff` path of [blueprint-quote-engine](https://github.com/aska-physical/blueprint-quote-engine) (Python, a PDFio-based C reader and a Lean checker) as a single C core that can run in a browser. The report keeps that engine's schema and adds what the interface needs: the page count and rotation, room corners, the level grid, the certificate text, and a line-work preview of sheets that were refused.

It is tested for exact agreement with the reference (see below). The known differences all refuse more, never less:

- Encrypted PDFs are refused.
- A damaged cross-reference table is refused rather than repaired.
- A quantity too large for 1280-bit integers is refused, where the reference has no ceiling.

Not carried over: rate cards and quote pricing, the CNN glyph decoder and the raster fallbacks. Pricing a verified takeoff is the natural next layer.

## Verification

Run on this tree before it was pushed:

| Check | Result |
| --- | --- |
| `tools/parity.py`: every field of the report against the reference engine, floats bit for bit, on generated sheets (clean, dense, and 18 kinds of seeded fault) | 12,645 sheets (2,999 accepted, 9,646 refused), 0 mismatches |
| `tools/checker_parity.py`: `check.c` against the compiled Lean checker on mutated certificates | 3,612 certificates, 0 disagreements |
| `make test`: 60 generated sheets against an independently computed answer key; 108 faulty sheets, none accepted; WebAssembly against native on 28 files, byte for byte; certificate tampering; truncated, garbage and bit-flipped files; inflate against zlib on 840 clean and damaged streams | 13 tests pass |
| AddressSanitizer and UBSan over clean, faulty and hostile inputs | 691 runs, no findings |
| `make test-ui`: the page in headless Chromium, desktop and phone | 22 checks pass |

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
tools/     sheetgen.py (test sheets with answer keys), samples.py, parity tools
tests/     unit tests, inflate fuzzer, browser smoke test
```

```sh
make            # build/qe and web/qe.wasm (cc, clang with wasm-ld)
make test       # engine tests
make test-ui    # browser test (Playwright)
make samples    # redraw web/samples
```

## Data boundary

No client drawings, quotes or rate cards belong in this repository. `.gitignore` blocks PDFs; the two tracked sample sheets are synthetic and regenerated by `make samples`.

## Credits

Typefaces: [Jost](https://github.com/indestructible-type/Jost) and [DM Mono](https://github.com/googlefonts/dm-mono), both under the SIL Open Font License 1.1 (`web/fonts/`).
