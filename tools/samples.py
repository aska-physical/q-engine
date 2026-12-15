#!/usr/bin/env python3
"""Write the demo sheets the app offers under "Try a sample".

    python3 tools/samples.py web/samples

The sheets are drawn by tools/sheetgen.py from the plans below. They are
synthetic: no client drawing is ever stored in this repository.
"""

import sys
from fractions import Fraction as Q
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from sheetgen import Plan, draw_sheet, pdf_document  # noqa: E402


def feet(ft, inches=0):
    return Q(12 * ft) + Q(inches)


def mm(value):
    return Q(5 * value, 127)


def cottage():
    plan = Plan(
        widths=[feet(13, 6), feet(11), feet(14, 6)],
        heights=[feet(12), feet(8, 6), feet(13)],
        scale=48,
        title="COTTAGE FLOOR PLAN",
        sheet="A-101",
    )
    plan.removed = {("v", 1, 1), ("v", 2, 2), ("h", 2, 2)}
    plan.names = {
        (0, 0): ["BED 2"],
        (1, 0): ["BATH"],
        (2, 0): ["BED 1"],
        (0, 1): ["HALL"],
        (0, 2): ["KITCHEN"],
        (2, 2): ["LIVING"],
    }
    plan.openings = {
        ("h", 0, 0): ("window", 48, 0.50),
        ("h", 2, 0): ("window", 48, 0.50),
        ("h", 0, 3): ("window", 42, 0.55),
        ("h", 2, 3): ("window", 48, 0.40),
        ("v", 0, 0): ("window", 36, 0.50),
        ("v", 2, 3): ("window", 48, 0.50),
        ("v", 1, 3): ("door", 36, 0.42),
        ("h", 0, 1): ("door", 32, 0.62),
        ("h", 1, 1): ("door", 30, 0.50),
        ("h", 2, 1): ("door", 32, 0.34),
        ("h", 0, 2): ("door", 32, 0.60),
    }
    return plan


def office():
    plan = Plan(
        widths=[feet(24), feet(18), feet(18), feet(21, 6)],
        heights=[feet(20), feet(12), feet(22, 6)],
        scale=96,
        title="OFFICE SUITE PLAN",
        sheet="A-201",
    )
    plan.removed = {("v", 1, 1), ("v", 1, 2), ("v", 1, 3), ("v", 2, 2)}
    plan.names = {
        (0, 0): ["OFFICE"],
        (1, 0): ["OFFICE"],
        (2, 0): ["MEETING"],
        (3, 0): ["STORAGE"],
        (1, 1): ["HALL"],
        (0, 2): ["KITCHEN"],
        (1, 2): ["STUDIO"],
        (3, 2): ["LOBBY"],
    }
    plan.openings = {
        ("h", 0, 0): ("window", 48, 0.50),
        ("h", 1, 0): ("window", 48, 0.50),
        ("h", 2, 0): ("window", 48, 0.50),
        ("h", 1, 3): ("window", 48, 0.35),
        ("h", 2, 3): ("window", 48, 0.60),
        ("h", 3, 3): ("door", 36, 0.50),
        ("h", 0, 1): ("door", 36, 0.62),
        ("h", 1, 1): ("door", 36, 0.40),
        ("h", 2, 1): ("door", 36, 0.55),
        ("h", 3, 1): ("door", 36, 0.40),
        ("h", 0, 2): ("door", 36, 0.60),
        ("h", 3, 2): ("door", 36, 0.45),
        ("v", 2, 0): ("window", 48, 0.50),
    }
    return plan


def flat(broken=False):
    plan = Plan(
        widths=[mm(4200), mm(3600), mm(3050)],
        heights=[mm(3900), mm(4350)],
        scale=50,
        title="FLAT TYPE B",
        sheet="A-301",
    )
    plan.removed = {("v", 1, 2)}
    plan.names = {
        (0, 0): ["BED 1"],
        (1, 0): ["BATH"],
        (2, 0): ["BED 2"],
        (0, 1): ["KITCHEN"],
        (1, 1): ["LIVING"],
    }
    plan.openings = {
        ("h", 0, 0): ("window", 48, 0.50),
        ("h", 2, 0): ("window", 42, 0.50),
        ("h", 1, 2): ("window", 48, 0.50),
        ("h", 0, 1): ("door", 32, 0.60),
        ("h", 1, 1): ("door", 30, 0.50),
        ("h", 2, 1): ("door", 32, 0.40),
        ("v", 1, 1): ("door", 32, 0.50),
    }
    return plan


ARCH_B = (1296, 864)  # 18 x 12 in
A3 = (1191, 842)


def main():
    out = Path(sys.argv[1] if len(sys.argv) > 1 else "web/samples")
    out.mkdir(parents=True, exist_ok=True)
    house = draw_sheet(cottage(), seed=11, face=0, clutter=False, page=ARCH_B, strip=330)
    (out / "cottage.pdf").write_bytes(pdf_document([house], [ARCH_B]))
    # A drawing set: two good sheets, and a revision with one dimension typed wrong.
    revised = cottage()
    revised.title, revised.sheet = "COTTAGE PLAN REV B", "A-102"
    sheets = [
        draw_sheet(office(), seed=5, face=1, hatch=700, clutter=False, page=ARCH_B, strip=330),
        draw_sheet(flat(), seed=3, face=0, clutter=False, page=A3, strip=330),
        draw_sheet(revised, seed=8, face=2, fault="dimension", clutter=False, page=ARCH_B, strip=330),
    ]
    (out / "drawing-set.pdf").write_bytes(pdf_document(sheets, [ARCH_B, A3, ARCH_B]))
    for name in ("cottage.pdf", "drawing-set.pdf"):
        print(name, (out / name).stat().st_size, "bytes")


if __name__ == "__main__":
    main()
