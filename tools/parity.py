#!/usr/bin/env python3
"""Differential test: the C engine against the reference Python/C/Lean engine.

Development aid, not part of the product. It needs a built checkout of the
reference engine (blueprint-quote-engine) and drives both engines over
generated sheets: clean, dense, and one of every seeded fault. Every field
the reference reports must match exactly, floats bit for bit, including the
abstain stage, reason and review box, and the certificate hash.

    python3 tools/parity.py --reference ../blueprint-quote-engine --seeds 200
"""

import argparse
import json
import multiprocessing as mp
import os
import subprocess
import sys
import tempfile
from fractions import Fraction
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
EXTRA = {"engine", "pages", "rotate", "preview", "found", "grid", "certificate"}
EXTRA_TAKEOFF = {"exterior_corners"}


def plain(value):
    """Reference result as JSON-shaped data: fractions to strings, tuples to lists."""
    if isinstance(value, Fraction):
        return str(value)
    if isinstance(value, dict):
        return {k: plain(v) for k, v in value.items()}
    if isinstance(value, (list, tuple)):
        return [plain(v) for v in value]
    return value


def strip(ours):
    ours = {k: v for k, v in ours.items() if k not in EXTRA}
    if "takeoff" in ours:
        t = {k: v for k, v in ours["takeoff"].items() if k not in EXTRA_TAKEOFF}
        t["rooms"] = [{k: v for k, v in r.items() if k != "corners"} for r in t["rooms"]]
        ours["takeoff"] = t
    return ours


def diff(a, b, path=""):
    if type(a) is not type(b) and not (isinstance(a, (int, float)) and isinstance(b, (int, float))):
        return f"{path}: {a!r} != {b!r}"
    if isinstance(a, dict):
        for k in sorted(set(a) | set(b)):
            if k not in a or k not in b:
                return f"{path}/{k}: only in {'reference' if k in a else 'ours'}"
            if d := diff(a[k], b[k], f"{path}/{k}"):
                return d
        return None
    if isinstance(a, list):
        if len(a) != len(b):
            return f"{path}: length {len(a)} != {len(b)}"
        for i, (x, y) in enumerate(zip(a, b)):
            if d := diff(x, y, f"{path}[{i}]"):
                return d
        return None
    return None if a == b else f"{path}: {a!r} != {b!r}"


def run(case):
    seed, scale, fault, dense, page, weight = case
    from cad_takeoff import extract
    from cad_takeoff.synthetic import generate

    with tempfile.TemporaryDirectory() as tmp:
        pdf = os.path.join(tmp, "sheet.pdf")
        generate(pdf, seed, scale, fault, dense)
        ref = plain(extract(pdf, page, wall_weight=weight))
        out = subprocess.run(
            [QE, "takeoff", pdf, "--page", str(page), "--wall-weight", repr(weight)],
            capture_output=True,
        )
        try:
            ours = strip(json.loads(out.stdout))
        except ValueError:
            return case, ref["status"], f"unparseable output, exit {out.returncode}: {out.stderr[:200]!r}"
        return case, ref["status"], diff(ref, ours)


def cases(seeds, start):
    from cad_takeoff.synthetic import FAULTS, SCALES

    for seed in range(start, start + seeds):
        yield (seed, None, None, False, 0, 0.62)
        yield (seed, SCALES[(seed + 1) % 4], None, seed % 3 == 0, 0, 0.62)
        for k, fault in enumerate(FAULTS):
            if (seed + k) % 3 == 0:
                yield (seed, None, fault, (seed + k) % 5 == 0, 0, 0.62)
        if seed % 7 == 0:
            yield (seed, None, None, False, 1, 0.62)  # page out of range
            yield (seed, None, None, False, 0, 0.3)  # lineweight threshold too low
            yield (seed, None, None, False, 0, 1.4)  # and too high


def main():
    global QE
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--reference", required=True, type=Path)
    ap.add_argument("--qe", default=str(ROOT / "build" / "qe"))
    ap.add_argument("--seeds", type=int, default=100)
    ap.add_argument("--start", type=int, default=0)
    ap.add_argument("--jobs", type=int, default=os.cpu_count())
    args = ap.parse_args()
    QE = args.qe
    sys.path.insert(0, str(args.reference.resolve()))
    work = list(cases(args.seeds, args.start))
    tally, failures = {}, []
    with mp.Pool(args.jobs) as pool:
        for case, status, problem in pool.imap_unordered(run, work, chunksize=4):
            tally[status] = tally.get(status, 0) + 1
            if problem:
                failures.append((case, problem))
                print("MISMATCH", case, problem, flush=True)
    print(json.dumps({"cases": len(work), "reference_status": tally, "mismatches": len(failures)}))
    return 1 if failures else 0


QE = None
if __name__ == "__main__":
    sys.exit(main())
