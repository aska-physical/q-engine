#!/usr/bin/env python3
"""Differential test: core/check.c against the Lean checker it transliterates.

Development aid. It needs a built checkout of the reference engine, whose
build/check.so is formal/Check.lean compiled by Lean. Certificates from
generated sheets are mutated thousands of ways; both checkers must return the
same verdict on every one.

    python3 tools/checker_parity.py --reference ../blueprint-quote-engine --seeds 40
"""

import argparse
import json
import random
import subprocess
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "tools"))
import sheetgen  # noqa: E402


def mutations(rng, payload, count):
    rows = [row.split(" ") for row in payload.split("\n")]
    yield payload
    for _ in range(count):
        new = [list(row) for row in rows]
        kind = rng.randrange(12)
        i = rng.randrange(len(new))
        j = rng.randrange(len(new[i]))
        if kind <= 3:
            token = new[i][j]
            if token.lstrip("-").isdigit():
                new[i][j] = str(int(token) + rng.choice((-2, -1, 1, 2, 10, -int(token), int(token))))
            else:
                new[i][j] = rng.choice("XYBF")
        elif kind == 4:
            del new[i]
        elif kind == 5:
            new.insert(i, list(new[rng.randrange(len(new))]))
        elif kind == 6:
            k = rng.randrange(len(new))
            new[i], new[k] = new[k], new[i]
        elif kind == 7:
            del new[i][j]
        elif kind == 8:
            new[i].insert(j, rng.choice(("0", "1", "-1", "", " ", "x", "+3", "007", "1e3", "٣")))
        elif kind == 9:
            new[i][j] = rng.choice(("", "-", "+1", "01", "1.0", " 1", "１", "-0", str(10**40), str(-(10**40))))
        elif kind == 10 and len(new[i]) > 3:
            a, b = rng.sample(range(1, len(new[i])), 2)
            new[i][a], new[i][b] = new[i][b], new[i][a]
        else:
            # Scale the whole certificate: a different, internally consistent claim.
            new = [[str(int(t) * 2) if t.lstrip("-").isdigit() and rng.random() < 0.9 else t for t in row] for row in new]
        text = "\n".join(" ".join(row) for row in new)
        if rng.random() < 0.05:
            text += rng.choice(("\n", " ", "\n\n", "\r\n", "\t"))
        yield text


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--reference", required=True, type=Path)
    ap.add_argument("--seeds", type=int, default=20)
    ap.add_argument("--each", type=int, default=400)
    ap.add_argument("--qe", default=str(ROOT / "build/qe"))
    args = ap.parse_args()
    sys.path.insert(0, str(args.reference.resolve()))
    from cad_takeoff import certificate  # noqa: E402

    def lean(text):
        try:
            certificate.verify(text.encode("utf-8"))
            return True
        except ValueError:
            return False

    def ours(text):
        return subprocess.run([args.qe, "check"], input=text.encode("utf-8"), capture_output=True).returncode == 0

    rng = random.Random(5)
    cases = accepted = 0
    disagreements = []
    with tempfile.TemporaryDirectory() as tmp:
        for seed in range(args.seeds):
            path = Path(tmp) / "sheet.pdf"
            sheetgen.generate(path, seed)
            report = json.loads(subprocess.run([args.qe, "takeoff", str(path)], capture_output=True).stdout)
            if report["status"] != "ACCEPTED":
                continue
            for text in mutations(rng, report["certificate"], args.each):
                a, b = lean(text), ours(text)
                cases += 1
                accepted += a
                if a != b:
                    disagreements.append({"lean": a, "ours": b, "certificate": text})
    print(json.dumps({"cases": cases, "accepted_by_lean": accepted, "disagreements": len(disagreements)}))
    for d in disagreements[:5]:
        print(json.dumps(d))
    sys.exit(1 if disagreements else 0)


if __name__ == "__main__":
    main()
