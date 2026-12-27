# q-engine: one freestanding C core, two targets.
#
#   make            native CLI (build/qe) and the WebAssembly module (web/qe.wasm)
#   make test       engine, checker, decompressor and WebAssembly tests
#   make test-ui    the interface, driven in a headless browser (needs Playwright)
#   make dist       the whole app as one HTML file, dist/q-engine-alpha.html
#   make samples    regenerate the demo sheets under web/samples
#   make serve      serve the app at http://localhost:8000
#
# No -march and no fast-math anywhere: the native and WebAssembly builds are
# required to produce bit-identical reports.

CC      ?= cc
CLANG   ?= clang
PYTHON  ?= python3
CFLAGS  := -std=c11 -O2 -Wall -Wextra -fno-strict-aliasing -ffp-contract=off -fno-math-errno
WFLAGS  := --target=wasm32 $(CFLAGS) -ffreestanding -nostdlib -fvisibility=hidden \
           -mbulk-memory -msign-ext -mnontrapping-fptoint -mmutable-globals
WLINK   := -Wl,--no-entry -Wl,--export-dynamic -Wl,--stack-first -Wl,-z,stack-size=1048576 \
           -Wl,--strip-all -Wl,--gc-sections
CORE    := $(wildcard core/*.c core/*.h)

all: build/qe web/qe.wasm

build/qe: cli/main.c $(CORE)
	@mkdir -p build
	$(CC) $(CFLAGS) -D_POSIX_C_SOURCE=200809L cli/main.c -o $@

build/wasm_rt.o: core/wasm_rt.c
	@mkdir -p build
	$(CLANG) $(WFLAGS) -c $< -o $@

web/qe.wasm: $(CORE) build/wasm_rt.o
	$(CLANG) $(WFLAGS) $(WLINK) core/qe.c build/wasm_rt.o -o $@

samples: build/qe
	$(PYTHON) tools/samples.py web/samples

test: all
	$(PYTHON) -m unittest discover -s tests -v
	node --test tests/exact.test.mjs tests/pricing.test.mjs tests/takeoff.test.mjs

test-ui: all dist
	node tests/ui_smoke.mjs
	node tests/pageview_smoke.mjs
	node tests/quote_ui.mjs
	node tests/quote_edges.mjs

# One file a tester can open with a double click.
dist: all
	node tools/bundle.mjs dist/q-engine-alpha.html

serve: all
	$(PYTHON) -m http.server 8000 --directory web

clean:
	rm -rf build dist web/qe.wasm

.PHONY: all samples test test-ui dist serve clean
