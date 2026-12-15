#!/usr/bin/env python3
"""Parametric floor-plan plotter for tests and demo sheets.

It draws a plan the way a CAD plot does: a stroke-only vector PDF with
double-line walls, door swings, glazed windows, witnessed dimension chains,
a title scale and a graphic scale bar, all lettering as pen strokes. The
answer key is computed in model space, before anything is drawn, by flooding
grid cells; it shares no code with the engine.

    python3 tools/sheetgen.py out.pdf --seed 7
    python3 tools/sheetgen.py out.pdf --seed 7 --fault witness

Stroke fonts come from the engine binary (`qe faces`) so the plotter and the
recognizer can never drift apart.
"""

import argparse
import json
import math
import random
import subprocess
import zlib
from dataclasses import dataclass, field
from fractions import Fraction as Q
from functools import lru_cache
from itertools import accumulate, pairwise
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
QE = ROOT / "build" / "qe"

SCALES = {48: '1/4" = 1\'-0"', 96: '1/8" = 1\'-0"', 64: '3/16" = 1\'-0"', 50: "1:50"}
FACES = ("plan", "ledger", "sketch")
# One seeded defect per kind. Every one of them must make the engine abstain.
FAULTS = (
    "dimension",      # one subdivision value is wrong by an inch
    "overall",        # the overall value is wrong by an inch
    "scale",          # the title states a different scale
    "bar",            # the graphic scale bar is stretched
    "witness",        # a witness line is missing
    "mark",           # a dimension tick is missing
    "opening",        # a door has a swing but no leaf
    "rail",           # one face of a wall is missing
    "text",           # a dimension is half erased
    "baseline",       # a dimension line is missing
    "conflict",       # two different title scales
    "wall",           # a wall segment is missing
    "extra",          # a dimension that belongs to nothing
    "missing_scale",  # no title scale at all
    "shift",          # a dimension sits under the wrong span
    "closure",        # parts no longer sum to the overall
    "snap",           # a wall stops short of its corner
    "bar_tick",       # the scale bar lost a tick
)
PAGE = (2592, 1728)  # 36 x 24 in


@lru_cache(maxsize=1)
def faces():
    raw = json.loads(subprocess.run([str(QE), "faces"], check=True, capture_output=True).stdout)
    return {name: {c: (g["advance"], g["strokes"]) for c, g in glyphs.items()} for name, glyphs in raw.items()}


@dataclass
class Plan:
    """A grid of cells in exact model inches. Walls are cell sides.

    ("h", i, j) is the wall along x-interval i at y-level j, and
    ("v", j, i) is the wall along y-interval j at x-level i.
    """

    widths: list
    heights: list
    scale: int = 48
    removed: set = field(default_factory=set)
    openings: dict = field(default_factory=dict)  # wall -> (kind, inches wide, position 0..1)
    names: dict = field(default_factory=dict)  # (i, j) -> lines of lettering
    title: str = "FLOOR PLAN"
    sheet: str = "A-101"

    @property
    def walls(self):
        nx, ny = len(self.widths), len(self.heights)
        every = {("h", i, j) for i in range(nx) for j in range(ny + 1)}
        every |= {("v", j, i) for j in range(ny) for i in range(nx + 1)}
        return sorted(every - self.removed)

    def truth(self):
        """Rooms by cell union, counting solid boundaries from each side."""
        nx, ny = len(self.widths), len(self.heights)
        walls = set(self.walls)
        cells = {(i, j) for i in range(nx) for j in range(ny)}
        rooms = []
        while cells:
            todo = [min(cells)]
            cells.discard(todo[0])
            area = perimeter = Q(0)
            members = []
            while todo:
                i, j = todo.pop()
                members.append((i, j))
                area += self.widths[i] * self.heights[j]
                for wall, neighbor, length in (
                    (("h", i, j), (i, j - 1), self.widths[i]),
                    (("h", i, j + 1), (i, j + 1), self.widths[i]),
                    (("v", j, i), (i - 1, j), self.heights[j]),
                    (("v", j, i + 1), (i + 1, j), self.heights[j]),
                ):
                    if wall in walls:
                        perimeter += length
                    elif neighbor in cells:
                        cells.discard(neighbor)
                        todo.append(neighbor)
            rooms.append((area, perimeter, sorted(members)))
        length = sum(self.widths[w[1]] if w[0] == "h" else self.heights[w[1]] for w in walls)
        kinds = [k for w, (k, *_) in self.openings.items() if w in walls]
        return {
            "scale": Q(self.scale),
            "rooms": sorted((a, p) for a, p, _ in rooms),
            "area": sum(a for a, _, _ in rooms),
            "wall_length": length,
            "doors": kinds.count("door"),
            "windows": kinds.count("window"),
            "x": list(self.widths),
            "y": list(self.heights),
        }


def random_plan(rng, scale=None):
    """Three to five bays each way, sometimes opened into L-shaped suites."""
    scale = scale or rng.choice(list(SCALES))
    nx, ny = rng.randint(3, 5), rng.randint(3, 4)

    def bay():
        if scale == 50:  # whole 25 mm modules
            return Q(5 * rng.randrange(3600, 5201, 25), 127)
        return Q(rng.randint(13, 19) * 12 + rng.randrange(12)) + Q(rng.randrange(8), 8)

    plan = Plan([bay() for _ in range(nx)], [bay() for _ in range(ny)], scale)
    # Never the row or column beside a dimension chain: its witness needs a wall.
    for wall in (("v", 1, 1), ("h", 1, 1), ("v", ny - 1, nx - 1)):
        if rng.random() < 0.45:
            plan.removed.add(wall)
    for n, wall in enumerate(plan.walls):
        if n >= 2 and rng.random() >= 0.6:
            continue
        kind, j = wall[0], wall[2]
        outer = j == 0 or j == (ny if kind == "h" else nx)
        if outer and n:
            plan.openings[wall] = ("window", rng.choice((36, 42, 48)), rng.uniform(0.30, 0.68))
        else:
            plan.openings[wall] = ("door", rng.choice((30, 32, 36)), rng.uniform(0.30, 0.68))
    labels = ("OFFICE", "LOBBY", "STUDIO", "KITCHEN", "STORAGE", "HALL")
    for i in range(nx):
        for j in range(ny):
            plan.names[i, j] = [rng.choice(labels), f"RM {rng.randint(100, 499)}"]
    plan.sheet = f"A-{rng.randint(101, 130)}"
    return plan


def imperial(q):
    feet, inches = divmod(q, 12)
    whole, part = divmod(inches, 1)
    tail = (f"{whole} " if whole else "") + str(part) if part else str(whole)
    return f"{feet}'-{tail}\""


class Plotter:
    """Collects stroked paths, then writes them shuffled into one content stream."""

    def __init__(self, rng, face=0, dense=False):
        self.rng, self.face, self.dense = rng, FACES[face], dense
        self.paths, self.count = [], 0

    def draw(self, width, lines, batch=1):
        chunk = []
        for x, y, u, v in lines:
            if self.rng.randrange(2):
                x, y, u, v = u, v, x, y
            chunk.append(f"{x:.4f} {y:.4f} m {u:.4f} {v:.4f} l")
            self.count += 1
            if len(chunk) == batch:
                self.paths.append(f"{width:.3f} w " + " ".join(chunk) + " S\n")
                chunk = []
        if chunk:
            self.paths.append(f"{width:.3f} w " + " ".join(chunk) + " S\n")

    def line(self, width, x, y, u, v):
        self.draw(width, [(x, y, u, v)])

    def polyline(self, width, points, batch=1):
        self.draw(width, ((*p, *q) for p, q in pairwise(points)), batch)

    def text(self, s, cx, cy, h=7, angle=0, damage=False):
        """Lettering centered on (cx, cy), with pen lifts, jitter and split strokes."""
        u, v = {0: (1, 0), 90: (0, 1), 180: (-1, 0), 270: (0, -1)}[angle]
        font, k = faces()[self.face], h / 40
        length = sum(font[c][0] for c in s) * k
        x, y = cx - (u * length - v * h) / 2, cy - (v * length + u * h) / 2
        jitter = h * 0.0038
        ink = []
        for c in s:
            step, strokes = font[c]
            for a, b, d, e in strokes:
                p = (x + (u * a - v * b) * k, y + (v * a + u * b) * k)
                q = (x + (u * d - v * e) * k, y + (v * d + u * e) * k)
                n = 1 + (self.rng.random() < 0.28)
                if self.dense:
                    n = 3 if math.dist(p, q) > h * 0.27 else 2
                for i in range(n):
                    t0, t1 = i / n, (i + 1) / n
                    ink.append(
                        tuple(
                            p[m] + (q[m] - p[m]) * t + self.rng.uniform(-jitter, jitter)
                            for t in (t0, t1)
                            for m in (0, 1)
                        )
                    )
            x, y = x + step * u * k, y + step * v * k
        if damage:
            ink = ink[: len(ink) // 2]
        self.rng.shuffle(ink)
        batch = self.rng.choice((18, 28, 40) if self.dense else (1, 3, 7))
        self.draw(self.rng.choice((0.21, 0.28, 0.35, 0.40)), ink, batch)

    def content(self):
        """The page content stream: round caps and joins, then every path."""
        self.rng.shuffle(self.paths)
        return ("1 J 1 j\n" + "".join(self.paths)).encode("ascii")


def pdf_document(contents, pages=None):
    """A minimal PDF with one page per content stream."""
    pages = pages or [PAGE] * len(contents)
    n = len(contents)
    kids = " ".join(f"{3 + 2 * k} 0 R" for k in range(n))
    objects = [b"<< /Type /Catalog /Pages 2 0 R >>", f"<< /Type /Pages /Count {n} /Kids [{kids}] >>".encode()]
    for k, content in enumerate(contents):
        packed = zlib.compress(content, 9)
        w, h = pages[k]
        objects.append(
            f"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 {w} {h}] /Resources << >> "
            f"/Contents {4 + 2 * k} 0 R >>".encode()
        )
        objects.append(
            f"<< /Length {len(packed)} /Filter /FlateDecode >>\nstream\n".encode() + packed + b"\nendstream"
        )
    out = bytearray(b"%PDF-1.6\n%\xe2\xe3\xcf\xd3\n")
    offsets = []
    for number, body in enumerate(objects, 1):
        offsets.append(len(out))
        out += f"{number} 0 obj\n".encode() + body + b"\nendobj\n"
    xref = len(out)
    out += f"xref\n0 {len(objects) + 1}\n0000000000 65535 f \n".encode()
    out += b"".join(f"{off:010d} 00000 n \n".encode() for off in offsets)
    out += f"trailer\n<< /Size {len(objects) + 1} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n".encode()
    return bytes(out)


def swap(axis, a, b):
    return (b, a) if axis else (a, b)


def draw_walls(plot, plan, xs, ys, factor, fault, hatch):
    rng = plot.rng
    half = rng.choice((2.5, 3, 3.5)) * factor
    weight = rng.uniform(0.74, 1.1)
    bands = []
    for n, (kind, i, j) in enumerate(plan.walls):
        axis = kind == "v"
        along, across = (ys, xs) if axis else (xs, ys)
        a, b, c = along[i], along[i + 1], across[j]

        def line(w, s, t, u, v):
            plot.line(w, *swap(axis, s, t), *swap(axis, u, v))

        spans = [(a, b)]
        if (kind, i, j) in plan.openings:
            what, inches, where = plan.openings[kind, i, j]
            size = inches * factor
            mid = a + (b - a) * where
            left, right = mid - size / 2, mid + size / 2
            spans = [(a, left), (right, b)]
            if what == "window":
                for off in (-0.68 * half, 0, 0.68 * half):
                    line(0.35, left, c + off, right, c + off)
                for s in (left, right):
                    line(0.39, s, c - half, s, c + half)
            else:
                sign = -1 if j + 1 == len(across) else 1
                if n or fault != "opening":
                    line(0.42, left, c, left, c + sign * size)
                swing = [
                    (left + size * math.cos(k * math.pi / 32), c + sign * size * math.sin(k * math.pi / 32))
                    for k in range(17)
                ]
                for p, q in pairwise(swing):
                    line(0.24, *p, *q)
        for z, (start, end) in enumerate(spans):
            bands.append((axis, start, end, c, half))
            for side in (-1, 1):
                if n == z == 0 and (fault == "wall" or (fault == "rail" and side == 1)):
                    continue
                # CAD snap gaps, and the occasional rail split at an unmatched vertex.
                pieces = 2 if rng.random() < 0.19 else 1
                for k in range(pieces):
                    s = start + (end - start) * k / pieces + rng.uniform(0, 0.032)
                    if fault == "snap" and n == z == k == 0:
                        s += 0.3
                    e = start + (end - start) * (k + 1) / pieces - rng.uniform(0, 0.032)
                    t = c + side * half + rng.uniform(-0.001, 0.001)
                    line(weight, s, t, e, t)
    if hatch:
        # Poche: parallel diagonals clipped to each wall band.
        total = sum(e - s for _, s, e, _, _ in bands)
        pitch = total / max(hatch, 200)
        for axis, s, e, c, r in bands:
            count = max(1, math.ceil((e - s) / pitch))
            sign = rng.choice((-1, 1))
            for k in range(count):
                at = s + (e - s) * (k + 0.5) / count
                d = min(r, at - s, e - at)
                plot.line(0.14, *swap(axis, at - d, c - sign * d), *swap(axis, at + d, c + sign * d))


def draw_chain(plot, levels, axis, wall, values, scale, fault, upright=False):
    """Subdivision row near the wall, overall row beyond it, with witness lines."""
    rng = plot.rng
    height = rng.uniform(6.1, 8.2)
    near, far = wall - rng.uniform(42, 50), wall - rng.uniform(86, 98)

    def line(a, b, c, d):
        plot.line(0.24, *swap(axis, a, b), *swap(axis, c, d))

    for i, p in enumerate(levels):
        if i == 1 and fault == "witness":
            continue
        line(p, wall - 1.8, p, (far if i in (0, len(levels) - 1) else near) - 4)
    for k, (s, t) in enumerate([*pairwise(levels), (levels[0], levels[-1])]):
        outer = k == len(values)
        row = far if outer else near
        if k or fault != "baseline":
            line(s, row, t, row)
        arrows = rng.randrange(2)
        for at, direction in ((s, 1), (t, -1)):
            if at == levels[0] and fault == "mark" and not outer:
                continue
            if arrows:
                for d in (-1, 1):
                    line(at, row, at + direction * 4, row + 1.4 * d)
            else:
                line(at - 2.4, row - 2.4, at + 2.4, row + 2.4)
        value = sum(values) if outer else values[k]
        if (k == 0 and fault == "dimension") or (outer and fault == "overall"):
            value += 1 if scale != 50 else Q(125, 127)
        if k == 0 and fault == "closure":
            # Inside the geometric tolerance, but the exact sum no longer closes.
            value += Q(1, 256) if scale != 50 else Q(1, 2540)
        text = imperial(value) if scale != 50 else f"{value * 127 / 5} MM"
        if k == 0 and fault == "closure" and scale == 50:
            text = f"{int(value * 127 / 5)}.01 MM"
        angle = (90 if k % 2 == 0 else 270) if axis else (180 if rng.randrange(4) == 0 else 0)
        if upright:
            angle = 90 if axis else 0
        center = (s + t) / 2 + (30 if fault == "shift" and not k else 0)
        plot.text(text, *swap(axis, center, row + 17.5), height, angle, fault == "text" and not k)


def draw_sheet(plan, seed=0, fault=None, dense=False, hatch=0, face=None, clutter=True, page=None, strip=453):
    """Plot the plan. Returns the page content stream.

    With a page size, the plan and its dimension rows are centred in the
    drawing area left of a title strip of the given width."""
    if fault is not None and fault not in FAULTS:
        raise ValueError("unknown fault")
    rng = random.Random(seed)
    plot = Plotter(rng, rng.randrange(3) if face is None else face, dense)
    scale, factor = plan.scale, 72 / plan.scale
    w, h = page or PAGE
    x = list(accumulate(plan.widths, initial=Q(0)))
    y = list(accumulate(plan.heights, initial=Q(0)))
    ox, oy = rng.uniform(179, 206), rng.uniform(182, 209)
    if page:
        rows = 104  # depth of the two dimension rows beside the plan
        ox = 32 + (w - 64 - strip - float(x[-1]) * factor - rows) / 2 + rows
        oy = 32 + (h - 64 - float(y[-1]) * factor - rows) / 2 + rows
    xs = [ox + float(q) * factor for q in x]
    ys = [oy + float(q) * factor for q in y]

    draw_walls(plot, plan, xs, ys, factor, fault, hatch)
    for (i, j), lines in plan.names.items():
        cx, cy = (xs[i] + xs[i + 1]) / 2, (ys[j] + ys[j + 1]) / 2
        for n, s in enumerate(lines):
            plot.text(s, cx, cy + 18 - 18 * n, 6.6 if n == 0 else 6)
    draw_chain(plot, xs, 0, ys[0], plan.widths, scale, fault, bool(page))
    draw_chain(plot, ys, 1, xs[0], plan.heights, scale, None, bool(page))

    title = SCALES[scale if fault != "scale" else (96 if scale == 48 else 48)]
    tx, ty = (w - 32 - strip / 2 if page else w - 254), rng.uniform(130, 193)
    if fault != "missing_scale":
        plot.text("SCALE: " + title, tx, ty, 10)
    if fault == "conflict":
        plot.text("SCALE: 1:100", tx, ty + 47, 9)
    if fault == "extra":
        plot.text("16'-8\"", tx, ty + 47, 9)
    # A calibrated graphic scale, independent of the title.
    unit = float(Q(10000, 127)) if scale == 50 else 96
    step = unit * factor + (1.5 if fault == "bar" else 0)
    for k in range(3):
        s = tx + (k - 1) * step
        if k != 1 or fault != "bar_tick":
            plot.line(0.43, s, ty - 77, s, ty - 67)
        plot.text((f"{2 * k} M" if scale == 50 else f"{8 * k} FT") if k else "0", s, ty - 50, 7)
    plot.line(0.48, tx - step, ty - 72, tx + step, ty - 72)
    # Border, title-block ruling and sheet lettering.
    for a, b, c, d in (
        (32, 32, w - 32, 32),
        (w - 32, 32, w - 32, h - 32),
        (32, 32, 32, h - 32),
        (32, h - 32, w - 32, h - 32),
        (w - 32 - strip, 32, w - 32 - strip, h - 32),
    ):
        plot.line(0.37, a, b, c, d)
    plot.text(plan.title, tx, ty + 93, 10)
    plot.text(plan.sheet, tx, ty + 144, 14)
    if clutter:
        # Grid bubbles above the plan and typical-detail callouts in the title strip.
        for a in xs:
            plot.line(0.22, a, ys[-1] + 8, a, ys[-1] + 60)
            ring = [
                (a + 11 * math.cos(i * math.pi / 12), ys[-1] + 71 + 11 * math.sin(i * math.pi / 12))
                for i in range(25)
            ]
            plot.polyline(0.3, ring, 6)
        for j in range(8):
            cx, cy = (tx - 140 + (j % 4) * 107, 415 + (j // 4) * 75) if dense else (tx, 500 + 120 * j)
            plot.line(0.24, cx - 36, cy, cx - 60, cy)
            plot.line(0.24, cx - 60, cy, cx - 74, cy - 21)
            plot.text("TYP WALL", cx, cy + 9, 7)
            plot.text(f"SEE DETAIL {j + 1}", cx, cy - 13, 6.5)
        if dense:
            for k in range(132):
                col, row = divmod(k, 44)
                plot.text(f"SECTION {k + 1} SEE NOTE {k % 9 + 1}", w - 415 + 138 * col, 1650 - row * 25, 6.3)
    return plot.content()


def generate(path, seed=0, scale=None, fault=None, dense=False, hatch=None):
    """Write a random sheet. Returns its exact answer key."""
    rng = random.Random(seed * 7919 + 17)
    plan = random_plan(rng, scale)
    if hatch is None:
        hatch = rng.choice((0, 0, 900, 4000))
    Path(path).write_bytes(pdf_document([draw_sheet(plan, seed, fault, dense, hatch)]))
    return plan.truth()


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("path", type=Path)
    ap.add_argument("--seed", type=int, default=0)
    ap.add_argument("--scale", type=int, choices=list(SCALES))
    ap.add_argument("--fault", choices=FAULTS)
    ap.add_argument("--dense", action="store_true")
    ap.add_argument("--hatch", type=int)
    args = ap.parse_args()
    truth = generate(args.path, args.seed, args.scale, args.fault, args.dense, args.hatch)
    print(json.dumps(truth, default=str, indent=1))


if __name__ == "__main__":
    main()
