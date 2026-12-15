"""Engine tests: python3 -m unittest discover -s tests

Everything here runs against the built artifacts (build/qe, web/qe.wasm) and
sheets drawn on the spot by tools/sheetgen.py, whose answer key is computed
without any of the engine's code.
"""

import json
import random
import shutil
import subprocess
import sys
import tempfile
import unittest
from fractions import Fraction as Q
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
QE = str(ROOT / "build/qe")
WASM = ROOT / "web/qe.wasm"
sys.path.insert(0, str(ROOT / "tools"))
sys.path.insert(0, str(ROOT / "tests"))
import inflate_fuzz  # noqa: E402
import sheetgen  # noqa: E402


def takeoff(path, *args):
    """(exit code, report)"""
    proc = subprocess.run([QE, "takeoff", str(path), *args], capture_output=True)
    return proc.returncode, json.loads(proc.stdout)


def checker(text):
    return subprocess.run([QE, "check"], input=text.encode(), capture_output=True).returncode == 0


class Sheets(unittest.TestCase):
    """Generated sheets with a known answer."""

    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.TemporaryDirectory()
        cls.dir = Path(cls.tmp.name)

    @classmethod
    def tearDownClass(cls):
        cls.tmp.cleanup()

    def sheet(self, seed, **options):
        path = self.dir / f"sheet-{seed}-{'-'.join(f'{k}{v}' for k, v in options.items())}.pdf"
        return path, sheetgen.generate(path, seed, **options)

    def test_clean_sheets_match_the_answer_key(self):
        for seed in range(60):
            path, truth = self.sheet(seed, dense=seed % 7 == 0)
            code, r = takeoff(path)
            with self.subTest(seed=seed):
                self.assertEqual((code, r["status"]), (0, "ACCEPTED"), r.get("review"))
                t = r["takeoff"]
                self.assertEqual(Q(r["scale"]), truth["scale"])
                self.assertEqual(Q(t["area"]), truth["area"])
                self.assertEqual(Q(t["wall_length"]), truth["wall_length"])
                self.assertEqual((t["doors"], t["windows"]), (truth["doors"], truth["windows"]))
                self.assertEqual(sorted((Q(x["area"]), Q(x["perimeter"])) for x in t["rooms"]), truth["rooms"])
                for axis in "xy":
                    parts = [Q(d["inches"]) for d in r["dimensions"][axis] if not d["overall"]]
                    overall = [Q(d["inches"]) for d in r["dimensions"][axis] if d["overall"]]
                    self.assertEqual(parts, truth[axis])
                    self.assertEqual(overall, [sum(truth[axis])])
                self.assertTrue(checker(r["certificate"]))

    def test_every_scale_is_read(self):
        for scale in sheetgen.SCALES:
            path, truth = self.sheet(900 + scale, scale=scale)
            code, r = takeoff(path)
            with self.subTest(scale=scale):
                self.assertEqual(code, 0, r.get("review"))
                self.assertEqual(Q(r["scale"]), scale)
                self.assertEqual(Q(r["takeoff"]["area"]), truth["area"])

    def test_no_faulty_sheet_is_accepted(self):
        for fault in sheetgen.FAULTS:
            for seed in range(6):
                path, _ = self.sheet(seed, fault=fault)
                code, r = takeoff(path)
                with self.subTest(fault=fault, seed=seed):
                    self.assertEqual((code, r["status"]), (2, "ABSTAIN_NEEDS_REVIEW"))
                    self.assertNotIn("takeoff", r)
                    self.assertTrue(r["review"][0]["stage"] and r["review"][0]["reason"])

    def test_missing_page_and_bad_weight_are_refused(self):
        path, _ = self.sheet(1)
        self.assertEqual(takeoff(path, "--page", "3")[0], 2)
        self.assertEqual(takeoff(path, "--page", "-1")[0], 2)
        self.assertEqual(takeoff(path, "--wall-weight", "0")[0], 2)
        self.assertEqual(takeoff(path, "--wall-weight", "nan")[0], 2)

    @unittest.skipUnless(shutil.which("node") and WASM.exists(), "needs node and web/qe.wasm")
    def test_webassembly_matches_native_byte_for_byte(self):
        files = [self.sheet(seed, dense=seed == 2)[0] for seed in range(8)]
        files += [self.sheet(seed, fault=fault)[0] for seed, fault in enumerate(sheetgen.FAULTS)]
        files += sorted((ROOT / "web/samples").glob("*.pdf"))
        native = b""
        for f in files:
            out = subprocess.run([QE, "takeoff", str(f), "--all", "--lines"], capture_output=True).stdout
            native += out
        wasm = subprocess.run(["node", str(ROOT / "tests/wasm_takeoff.mjs"), str(WASM), *map(str, files)], capture_output=True)
        self.assertEqual(wasm.returncode, 0, wasm.stderr.decode()[-500:])
        self.assertEqual(wasm.stdout, native)


class Samples(unittest.TestCase):
    def test_cottage(self):
        code, r = takeoff(ROOT / "web/samples/cottage.pdf")
        self.assertEqual(code, 0)
        self.assertEqual(r["takeoff"]["area"], "188136")  # 1,306.5 sq ft
        self.assertEqual(r["takeoff"]["wall_length"], "3048")  # 254 ft
        self.assertEqual((len(r["takeoff"]["rooms"]), r["takeoff"]["doors"], r["takeoff"]["windows"]), (6, 5, 6))

    def test_drawing_set(self):
        proc = subprocess.run([QE, "takeoff", str(ROOT / "web/samples/drawing-set.pdf"), "--all"], capture_output=True)
        reports = json.loads(proc.stdout)
        self.assertEqual([r["status"] for r in reports], ["ACCEPTED", "ACCEPTED", "ABSTAIN_NEEDS_REVIEW"])
        self.assertEqual(reports[2]["review"][0]["reason"], "dimension and title scale disagree")
        self.assertTrue(all(r["pages"] == 3 for r in reports))


class Certificates(unittest.TestCase):
    """The independent checker must refuse every altered certificate."""

    @classmethod
    def setUpClass(cls):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "sheet.pdf"
            sheetgen.generate(path, 4)
            cls.payload = takeoff(path)[1]["certificate"]

    def test_the_engine_certificate_is_accepted(self):
        self.assertTrue(checker(self.payload))

    def test_any_changed_exact_number_is_refused(self):
        """Every exact quantity is pinned. Measured tick positions (the odd
        fields of the X, Y and B rows) are evidence with a stated tolerance,
        so a nudge of one tick is legitimate there and a gross change is not."""
        rows = [row.split(" ") for row in self.payload.split("\n")]
        exact = measured = 0
        for i, row in enumerate(rows):
            for j, token in enumerate(row):
                if not token.isdigit():
                    continue
                tick = row[0] in "XYB" and j % 2 == 1
                for change in ((lambda v: v * 2 + 1000,) if tick else (lambda v: v + 1, lambda v: v - 1)):
                    changed = [list(r) for r in rows]
                    changed[i][j] = str(change(int(token)))
                    text = "\n".join(" ".join(r) for r in changed)
                    self.assertFalse(checker(text), f"row {i} field {j}: {token} -> {changed[i][j]}")
                exact += not tick
                measured += tick
        self.assertGreater(exact, 60)
        self.assertGreater(measured, 8)

    def test_structural_damage_is_refused(self):
        rows = self.payload.split("\n")
        for i in range(len(rows)):
            self.assertFalse(checker("\n".join(rows[:i] + rows[i + 1 :])), f"dropped row {i}")
            self.assertFalse(checker("\n".join(rows[:i] + [rows[i]] + rows[i:])), f"repeated row {i}")
        for text in ("", "\n", self.payload + "\n", " " + self.payload, self.payload.replace(" ", "  ", 1),
                     self.payload.replace("\n", "\r\n"), self.payload + "\nF 0 0 0 0 0 0"):
            self.assertFalse(checker(text), repr(text[-30:]))


class Robustness(unittest.TestCase):
    """Hostile input: the engine must answer, never crash, never accept nonsense."""

    def run_bytes(self, data, tmp):
        path = Path(tmp) / "case.pdf"
        path.write_bytes(data)
        proc = subprocess.run([QE, "takeoff", str(path), "--all"], capture_output=True)
        self.assertIn(proc.returncode, (0, 2), proc.stderr.decode()[-300:])
        return proc.returncode, json.loads(proc.stdout)

    def test_garbage_empty_and_truncated_files(self):
        good = (ROOT / "web/samples/cottage.pdf").read_bytes()
        rng = random.Random(3)
        with tempfile.TemporaryDirectory() as tmp:
            for data in (b"", b"%PDF-", b"%PDF-1.7\n", rng.randbytes(4000), b"%PDF-1.4\n" + rng.randbytes(4000)):
                code, reports = self.run_bytes(data, tmp)
                self.assertEqual((code, reports[0]["status"]), (2, "ABSTAIN_NEEDS_REVIEW"))
            for cut in sorted(rng.sample(range(len(good)), 60)):
                code, reports = self.run_bytes(good[:cut], tmp)
                self.assertEqual(code, 2, f"accepted a file cut at byte {cut}")

    def test_bit_flips_never_change_an_accepted_answer(self):
        good = (ROOT / "web/samples/cottage.pdf").read_bytes()
        rng = random.Random(9)
        with tempfile.TemporaryDirectory() as tmp:
            want = self.run_bytes(good, tmp)[1][0]["takeoff"]
            for _ in range(250):
                data = bytearray(good)
                for _ in range(rng.choice((1, 1, 1, 3))):
                    data[rng.randrange(len(data))] ^= 1 << rng.randrange(8)
                code, reports = self.run_bytes(bytes(data), tmp)
                for r in reports:
                    if r["status"] == "ACCEPTED":
                        self.assertEqual(r["takeoff"], want)

    def test_inflate_agrees_with_zlib(self):
        cases, failures = inflate_fuzz.fuzz(QE, rounds=120, seed=11)
        self.assertGreater(cases, 800)
        self.assertEqual(failures, [])


if __name__ == "__main__":
    unittest.main()
