#!/usr/bin/env python3
"""Write drawings the way they arrive from the real world, for tests.

    python3 tools/realsheet.py OUTDIR            the whole set, plus index.json
    python3 tools/realsheet.py OUTDIR dense N    one E-size sheet with N extra lines

tools/sheetgen.py draws clean CAD sheets the engine can prove. These are the
others: typed text, scans, turned, cropped and scaled pages, mark-ups, and a
file that carries scripts. Everything is synthetic and only the Python standard
library is used. index.json gives each page's box and the true position of its
register marks, in unrotated page points already multiplied by UserUnit.
"""

import json
import random
import sys
import zlib
from pathlib import Path

ARCH_E = (3456, 2592)  # 48 x 36 in
LETTER = (792, 612)

# 5 x 7 dot letters, one byte a column, lowest bit on top. For scans only.
DOTS = {
    " ": "0000000000", '"': "0007000700", "'": "0005030000", "-": "0808080808", ".": "0060600000", "/": "2010080402",
    "0": "3E5149453E", "1": "00427F4000", "2": "4261514946", "3": "2141454B31", "4": "1814127F10", "5": "2745454539",
    "6": "3C4A494930", "7": "0171090503", "8": "3649494936", "9": "064949291E", "=": "1414141414",
    "A": "7E1111117E", "B": "7F49494936", "C": "3E41414122", "D": "7F4141221C", "E": "7F49494941", "F": "7F09090901",
    "G": "3E4149497A", "H": "7F0808087F", "I": "00417F4100", "J": "2040413F01", "K": "7F08142241", "L": "7F40404040",
    "M": "7F020C027F", "N": "7F0408107F", "O": "3E4141413E", "P": "7F09090906", "Q": "3E4151215E", "R": "7F09192946",
    "S": "4649494931", "T": "01017F0101", "U": "3F4040403F", "V": "1F2040201F", "W": "3F4038403F", "X": "6314081463",
    "Y": "0708700807", "Z": "6151494543",
}


# ---- The drawing ------------------------------------------------------------


def register_marks(w, h):
    """Crosses standing alone, the known points a test measures."""
    marks = []
    for fx in (0.04, 0.35, 0.65, 0.96):
        for fy in (0.05, 0.95):
            x, y, arm = round(w * fx, 1), round(h * fy, 1), round(min(w, h) * 0.02, 1)
            marks += [(x - arm, y, x + arm, y), (x, y - arm, x, y + arm)]
    return marks


def house(w, h):
    """Wall lines, a dimension string and labels filling the middle of a w x h page."""
    x0, y0, x1, y1 = w * 0.14, h * 0.2, w * 0.86, h * 0.84
    t = min(w, h) * 0.006
    lines, words = [], []

    def wall(ax, ay, bx, by):
        if ay == by:
            lines.extend([(ax, ay - t, bx, by - t, 0.9), (ax, ay + t, bx, by + t, 0.9)])
        else:
            lines.extend([(ax - t, ay, bx - t, by, 0.9), (ax + t, ay, bx + t, by, 0.9)])

    xs = [x0 + (x1 - x0) * f for f in (0, 0.36, 0.62, 1)]
    ys = [y0, y0 + (y1 - y0) * 0.45, y1]
    for y in ys:
        wall(x0, y, x1, y)
    for x in xs:
        wall(x, y0, x, y1)
    size = min(w, h) * 0.014
    names = ["GARAGE", "KITCHEN", "LIVING", "BED 1", "BATH", "BED 2"]
    for i in range(3):
        for j in range(2):
            cx, cy = (xs[i] + xs[i + 1]) / 2, (ys[j] + ys[j + 1]) / 2
            words.append((cx - size * 2, cy, size, names[i + 3 * j]))
            # A batt of insulation hatching: thin slanted lines.
            for k in range(24):
                hx = xs[i] + 4 * t + k * t * 1.5
                lines.append((hx, ys[j] + 3 * t, hx + 3 * t, ys[j] + 6 * t, 0.18))
    dy = y1 + (h - y1) * 0.3
    lines.append((x0, dy, x1, dy, 0.25))
    for i, x in enumerate(xs):
        lines += [(x, y1 + 3 * t, x, dy + t, 0.25), (x - t, dy - t, x + t, dy + t, 0.5)]
        if i:
            words.append(((xs[i - 1] + x) / 2 - size, dy + size * 0.4, size * 0.8, ("18'-0\"", "13'-0\"", "19'-0\"")[i - 1]))
    words.append((x0, h * 0.13, size * 1.2, "SCALE 1/4\" = 1'-0\""))
    words.append((x0, h * 0.105, size * 1.6, "GROUND FLOOR PLAN"))
    return lines, words


def dense(w, h, count):
    rng = random.Random(4)
    out = []
    for _ in range(count):
        x, y = rng.uniform(w * 0.15, w * 0.85), rng.uniform(h * 0.21, h * 0.83)
        out.append((x, y, x + rng.uniform(-9, 9), y + rng.uniform(-9, 9), 0.2))
    return out


# ---- PDF ---------------------------------------------------------------------


def num(v):
    return ("%.4f" % v).rstrip("0").rstrip(".") if v % 1 else str(int(v))


def nums(*values):
    return " ".join(num(v) for v in values)


def stream(data, extra="", flate=True):
    if flate:
        data, extra = zlib.compress(data, 6), extra + "/Filter/FlateDecode"
    return ("<<%s/Length %d>>\nstream\n" % (extra, len(data))).encode() + data + b"\nendstream"


def pdf(objects):
    """objects[0] is the catalog; each is bytes or str, numbered from 1."""
    out = bytearray(b"%PDF-1.7\n%\xe2\xe3\xcf\xd3\n")
    at = []
    for i, body in enumerate(objects, 1):
        at.append(len(out))
        out += b"%d 0 obj\n" % i + (body.encode("latin-1") if isinstance(body, str) else body) + b"\nendobj\n"
    start = len(out)
    out += b"xref\n0 %d\n0000000000 65535 f \n" % (len(at) + 1)
    for offset in at:
        out += b"%010d 00000 n \n" % offset
    out += b"trailer\n<</Size %d/Root 1 0 R>>\nstartxref\n%d\n%%%%EOF\n" % (len(at) + 1, start)
    return bytes(out)


def line_ops(lines):
    out = ["1 J 0 G"]
    for x0, y0, x1, y1, w in lines:
        out.append("%s w %s m %s l S" % (num(w), nums(x0, y0), nums(x1, y1)))
    return out


def text_ops(words):
    out = ["0 g"]
    for x, y, size, text in words:
        out.append("BT /F1 %s Tf %s Td (%s) Tj ET" % (num(size), nums(x, y), text.replace("\\", "\\\\").replace("(", "\\(").replace(")", "\\)")))
    return out


def page_set(pages, catalog=""):
    """pages: dicts of attrs (page dictionary entries), ops, xobject, annots (object bodies)."""
    objects = [None, None, "<</Type/Font/Subtype/Type1/BaseFont/Helvetica/Encoding/WinAnsiEncoding>>"]
    kids = []
    for p in pages:
        extra = ""
        if p.get("xobject"):
            objects.append(p["xobject"])
            extra = "/XObject<</Im0 %d 0 R>>" % len(objects)
        refs = []
        for body in p.get("annots", []):
            if isinstance(body, tuple):  # an annotation and the picture that shows it
                objects.append(body[1])
                body = body[0] % len(objects)
            objects.append(body)
            refs.append("%d 0 R" % len(objects))
        objects.append(stream("\n".join(p["ops"]).encode("latin-1")))
        objects.append("<</Type/Page/Parent 2 0 R%s/Resources<</Font<</F1 3 0 R>>%s>>/Contents %d 0 R%s>>"
                       % (p["attrs"], extra, len(objects), "/Annots[%s]" % " ".join(refs) if refs else ""))
        kids.append(len(objects))
    objects[0] = "<</Type/Catalog/Pages 2 0 R%s>>" % catalog
    objects[1] = "<</Type/Pages/Count %d/Kids[%s]>>" % (len(kids), " ".join("%d 0 R" % k for k in kids))
    return pdf(objects)


# ---- Vector sheets --------------------------------------------------------------


def vector_page(size, origin=(0, 0), crop=None, rotate=0, unit=1, extra=0):
    """One page of line work and typed text, and what is true about it."""
    w, h = size
    ox, oy = origin
    lines, words = house(w, h)
    marks = register_marks(w, h)
    lines += [m + (0.5,) for m in marks] + dense(w, h, extra)
    lines = [(a + ox, b + oy, c + ox, d + oy, e) for a, b, c, d, e in lines]
    words = [(x + ox, y + oy, s, t) for x, y, s, t in words]
    box = [ox, oy, ox + w, oy + h]
    attrs = "/MediaBox[%s]" % nums(*box)
    if crop:
        box = [ox + crop[0], oy + crop[1], ox + w - crop[2], oy + h - crop[3]]
        attrs += "/CropBox[%s]" % nums(*box)
    if rotate:
        attrs += "/Rotate %d" % rotate
    if unit != 1:
        attrs += "/UserUnit %s" % num(unit)
    truth = {
        "box": [v * unit for v in box], "rotate": rotate % 360, "userUnit": unit,
        "marks": [[(a + ox) * unit, (b + oy) * unit, (c + ox) * unit, (d + oy) * unit] for a, b, c, d in marks],
        "words": [[t, x * unit, y * unit] for x, y, s, t in words],
    }
    return {"attrs": attrs, "ops": line_ops(lines) + text_ops(words)}, truth


# ---- Scans -------------------------------------------------------------------------


class Raster:
    """A black and white picture held as the black spans of each row."""

    def __init__(self, width, height):
        self.width, self.height = width, height
        self.rows = [[] for _ in range(height)]

    def rect(self, x0, y0, x1, y1):
        x0, x1 = max(0, x0), min(self.width, x1)
        if x0 < x1:
            for y in range(max(0, y0), min(self.height, y1)):
                self.rows[y].append((x0, x1))

    def edges(self, y):
        """Where the row changes colour, starting from white."""
        out = []
        for a, b in sorted(self.rows[y]):
            if out and a <= out[-1]:
                out[-1] = max(out[-1], b)
            else:
                out += [a, b]
        return out


def scan(size, dpi):
    """Rasterise the drawing. Returns it with the true places of the marks."""
    w, h = size
    k = dpi / 72
    pic = Raster(round(w * k), round(h * k))
    lines, words = house(w, h)

    def stroke(x0, y0, x1, y1, width):
        n = max(1, round(width * k))
        if y0 == y1:
            top = round((h - y0) * k - n / 2)
            left, right = round(x0 * k), round(x1 * k)
            pic.rect(left, top, right, top + n)
            y = h - (top + n / 2) / k
            return [left / k, y, right / k, y]
        if x0 == x1:
            left = round(x0 * k - n / 2)
            top, bottom = round((h - max(y0, y1)) * k), round((h - min(y0, y1)) * k)
            pic.rect(left, top, left + n, bottom)
            x = (left + n / 2) / k
            return [x, h - bottom / k, x, h - top / k]
        steps = max(1, round(abs(y1 - y0) * k))
        for i in range(steps):
            x, y = x0 + (x1 - x0) * (i + 0.5) / steps, y0 + (y1 - y0) * (i + 0.5) / steps
            left = round(x * k - n / 2)
            pic.rect(left, round((h - y) * k), left + n, round((h - y) * k) + 1)
        return None

    for line in lines:
        stroke(*line)
    marks = [stroke(*(m + (0.72,))) for m in register_marks(w, h)]
    for x, y, tall, text in words:
        dot = max(1, round(tall * k / 7))
        for i, ch in enumerate(text):
            for col in range(5):
                bits = int(DOTS[ch][2 * col:2 * col + 2], 16)
                for row in range(7):
                    if bits >> row & 1:
                        px, py = round(x * k) + (6 * i + col) * dot, round((h - y) * k) - (7 - row) * dot
                        pic.rect(px, py, px + dot, py + dot)
    return pic, marks


# CCITT Group 4 (ITU-T T.6), the usual form of a scanned drawing. Run lengths as
# (code, bits): 0-63 by index, then multiples of 64 from 64 to 1728.
WHITE = """00110101 000111 0111 1000 1011 1100 1110 1111 10011 10100 00111 01000 001000 000011 110100 110101
101010 101011 0100111 0001100 0001000 0010111 0000011 0000100 0101000 0101011 0010011 0100100 0011000 00000010
00000011 00011010 00011011 00010010 00010011 00010100 00010101 00010110 00010111 00101000 00101001 00101010
00101011 00101100 00101101 00000100 00000101 00001010 00001011 01010010 01010011 01010100 01010101 00100100
00100101 01011000 01011001 01011010 01011011 01001010 01001011 00110010 00110011 00110100
11011 10010 010111 0110111 00110110 00110111 01100100 01100101 01101000 01100111 011001100 011001101 011010010
011010011 011010100 011010101 011010110 011010111 011011000 011011001 011011010 011011011 010011000 010011001
010011010 011000 010011011""".split()
BLACK = """0000110111 010 11 10 011 0011 0010 00011 000101 000100 0000100 0000101 0000111 00000100 00000111
000011000 0000010111 0000011000 0000001000 00001100111 00001101000 00001101100 00000110111 00000101000
00000010111 00000011000 000011001010 000011001011 000011001100 000011001101 000001101000 000001101001
000001101010 000001101011 000011010010 000011010011 000011010100 000011010101 000011010110 000011010111
000001101100 000001101101 000011011010 000011011011 000001010100 000001010101 000001010110 000001010111
000001100100 000001100101 000001010010 000001010011 000000100100 000000110111 000000111000 000000100111
000000101000 000001011000 000001011001 000000101011 000000101100 000001011010 000001100110 000001100111
0000001111 000011001000 000011001001 000001011011 000000110011 000000110100 000000110101 0000001101100
0000001101101 0000001001010 0000001001011 0000001001100 0000001001101 0000001110010 0000001110011 0000001110100
0000001110101 0000001110110 0000001110111 0000001010010 0000001010011 0000001010100 0000001010101 0000001011010
0000001011011 0000001100100 0000001100101""".split()
LONG = """00000001000 00000001100 00000001101 000000010010 000000010011 000000010100 000000010101 000000010110
000000010111 000000011100 000000011101 000000011110 000000011111""".split()  # 1792 to 2560, either colour
VERTICAL = {0: "1", 1: "011", 2: "000011", 3: "0000011", -1: "010", -2: "000010", -3: "0000010"}


def run_code(length, black):
    table, out = BLACK if black else WHITE, ""
    while length > 2623:
        out += LONG[12]
        length -= 2560
    if length >= 1792:
        out += LONG[(length - 1792) // 64]
        length %= 64
    elif length >= 64:
        out += table[63 + length // 64]
        length %= 64
    return out + table[length]


def group4(width, rows):
    """rows yields the colour changes of each row (Raster.edges)."""
    bits, out, above = "", bytearray(), []
    for row in rows:
        if row == above:  # most of a drawing repeats the row before
            bits += "1" * (len(row) + 1 - (1 if row and row[-1] == width else 0))
        else:
            a0, black, i, j = -1, 0, 0, 0
            while a0 < width:
                while i < len(row) and (row[i] <= a0 or i % 2 != black):
                    i += 1
                a1 = row[i] if i < len(row) else width
                j = max(0, j - 2)
                while j < len(above) and (above[j] <= a0 or j % 2 != black):
                    j += 1
                b1 = above[j] if j < len(above) else width
                b2 = above[j + 1] if j + 1 < len(above) else width
                if b2 < a1:
                    bits += "0001"
                    a0 = b2
                elif abs(a1 - b1) <= 3:
                    bits += VERTICAL[a1 - b1]
                    a0, black = a1, black ^ 1
                    i = max(0, i - 1)
                else:
                    a2 = row[i + 1] if i + 1 < len(row) else width
                    bits += "001" + run_code(a1 - max(a0, 0), black) + run_code(a2 - a1, black ^ 1)
                    a0 = a2
        above = row
        if len(bits) > 4096:
            whole = len(bits) // 8 * 8
            out += int(bits[:whole], 2).to_bytes(whole // 8, "big")
            bits = bits[whole:]
    bits += "000000000001" * 2
    bits += "0" * (-len(bits) % 8)
    return bytes(out) + int(bits, 2).to_bytes(len(bits) // 8, "big")


def packed(pic, gray):
    """The picture as plain bytes, a bit or a byte to the pixel, white high."""
    out = []
    for y in range(pic.height):
        e = pic.edges(y)
        if gray:
            row = bytearray(b"\xff" * pic.width)
            for a, b in zip(e[::2], e[1::2]):
                row[a:b] = b"\x10" * (b - a)
        else:
            full, bits = (1 << pic.width) - 1, 0
            for a, b in zip(e[::2], e[1::2]):
                bits |= (1 << pic.width - a) - (1 << pic.width - b)
            pad = -pic.width % 8
            row = ((full ^ bits) << pad).to_bytes((pic.width + 7) // 8, "big")
        out.append(bytes(row))
    return b"".join(out)


def scan_page(size, dpi, form, rotate=0):
    w, h = size
    pic, marks = scan(size, dpi)
    head = "/Type/XObject/Subtype/Image/Width %d/Height %d/ColorSpace/DeviceGray" % (pic.width, pic.height)
    if form == "ccitt":
        data = group4(pic.width, (pic.edges(y) for y in range(pic.height)))
        image = stream(data, head + "/BitsPerComponent 1/Filter/CCITTFaxDecode/DecodeParms<</K -1/Columns %d/Rows %d>>"
                       % (pic.width, pic.height), flate=False)
    else:
        image = stream(packed(pic, form == "gray"), head + "/BitsPerComponent %d" % (8 if form == "gray" else 1))
    attrs = "/MediaBox[0 0 %s]" % nums(w, h) + ("/Rotate %d" % rotate if rotate else "")
    page = {"attrs": attrs, "ops": ["q %s 0 0 %s 0 0 cm /Im0 Do Q" % (num(w), num(h))], "xobject": image}
    return page, {"box": [0, 0, w, h], "rotate": rotate, "userUnit": 1, "marks": marks, "words": [], "scan": True}


# ---- The set --------------------------------------------------------------------------


def marked_up():
    """A reviewed sheet: a red box drawn as an annotation, a web link, and scripts that must not run."""
    page, truth = vector_page(LETTER)
    form = stream(b"1 0 0 RG 3 w 2 2 96 56 re S", "/Type/XObject/Subtype/Form/BBox[0 0 100 60]")
    page["annots"] = [
        ("<</Type/Annot/Subtype/Square/Rect[300 300 400 360]/F 4/C[1 0 0]/AP<</N %d 0 R>>>>", form),
        "<</Type/Annot/Subtype/Link/Rect[100 100 200 200]/Border[0 0 0]/A<</S/URI/URI(https://example.com/)>>>>",
        "<</Type/Annot/Subtype/Link/Rect[200 100 300 200]/Border[0 0 0]/A<</S/JavaScript/JS(app.alert\\('no'\\);)>>>>",
    ]
    truth["markup"] = [300, 300, 400, 360]
    return page_set([page], "/OpenAction<</S/JavaScript/JS(app.alert\\('no'\\);)>>"), [truth]


def everything():
    """name -> (bytes, truth for each page)."""
    out = {}

    def add(name, *pages):
        out[name] = (page_set([p for p, _ in pages]), [t for _, t in pages])

    add("e-size.pdf", vector_page(ARCH_E))
    add("turned.pdf", *[vector_page(LETTER, rotate=r) for r in (0, 90, 180, 270)])
    add("cropped.pdf", *[vector_page(LETTER, crop=(11.5, 7.25, 14.75, 9.5), rotate=r) for r in (0, 90, 180, 270)])
    add("moved.pdf", *[vector_page(LETTER, origin=(-300.5, 120.25), rotate=r) for r in (0, 90, 180, 270)])
    add("unit.pdf", *[vector_page(LETTER, origin=(-40, 55.5), crop=(11.5, 7.25, 14.75, 9.5), rotate=r, unit=2.5) for r in (0, 90, 180, 270)])
    add("scan-ccitt.pdf", *[scan_page(LETTER, 300, "ccitt", r) for r in (0, 90, 180, 270)])
    add("scan-gray.pdf", scan_page(LETTER, 150, "gray"), scan_page(LETTER, 200, "bits"))
    add("scan-e-size.pdf", scan_page(ARCH_E, 200, "ccitt"))
    add("many.pdf", *[vector_page(LETTER) for _ in range(9)])
    out["marked-up.pdf"] = marked_up()
    return out


def main():
    if len(sys.argv) not in (2, 4) or (len(sys.argv) == 4 and sys.argv[2] != "dense"):
        sys.exit(__doc__)
    folder = Path(sys.argv[1])
    folder.mkdir(parents=True, exist_ok=True)
    if len(sys.argv) == 4:
        page, truth = vector_page(ARCH_E, extra=int(sys.argv[3]))
        files = {"dense.pdf": (page_set([page]), [truth])}
    else:
        files = everything()
    index = {}
    for name, (data, truth) in files.items():
        (folder / name).write_bytes(data)
        index[name] = truth
    (folder / ("dense.json" if len(sys.argv) == 4 else "index.json")).write_text(json.dumps(index))


if __name__ == "__main__":
    main()
