#!/usr/bin/env python3
"""Differential test: web/pricing.js against the reference pricing rules.

Development aid, not part of the product. It needs a checkout of
blueprint-quote-engine (pure Python, nothing to build) and Node. Random price
lists, some of them damaged, and random quote lines go through both. Whatever
the app accepts the reference must accept with the same values, and every
field of every quote must match, abstentions included. The delivery batch
split, which the reference does not have, is worked out again here.

    python3 tools/quote_parity.py --reference ../blueprint-quote-engine --cases 20000
    python3 tools/quote_parity.py --reference ../blueprint-quote-engine --vectors tests/quote_vectors.json
"""

import argparse
import dataclasses
import json
import multiprocessing as mp
import os
import random
import re
import subprocess
import sys
import tempfile
from fractions import Fraction
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
UNITS = ["m", "m2", "m3", "ft", "lf", "sqft", "cuft", "cy", "ea", "kg", "lb", "t", "ton", "sqyd"]
RATES = ["tax_rate", "overhead_rate", "profit_rate"]
NUMBERS = ["waste_factor", "min_billable_qty", "order_multiple"]
CENTS = ["material_cents", "labour_cents", "equipment_cents"]

DRIVER = r"""
var X = require(process.argv[1] + '/web/exact.js'), P = require(process.argv[1] + '/web/pricing.js');
function isFraction(v) { return Array.isArray(v) && v.length === 2 && typeof v[0] === 'bigint' && typeof v[1] === 'bigint'; }
function plain(v) {
  if (typeof v === 'bigint') return v.toString();
  if (isFraction(v)) return X.str(v);
  if (Array.isArray(v)) return v.map(plain);
  if (v && typeof v === 'object') { var o = {}; Object.keys(v).forEach(function (k) { o[k] = plain(v[k]); }); return o; }
  return v;
}
var out = JSON.parse(require('fs').readFileSync(0, 'utf8')).map(function (c) {
  var card;
  try { card = P.parseCard(c.text, c.file).card; } catch (e) { return { refused: e.message, plain: e.constructor === Error }; }
  var lines = c.lines.map(function (l) {
    var f = l.qty.split('/');
    return { code: l.code, qty: [BigInt(f[0]), BigInt(f[1] || 1)], unit: l.unit, batch: l.batch };
  });
  var json = P.serializeCard(card), again = P.parseCard(json, 'again.json').card;
  if (P.serializeCard(again) !== json) throw new Error('serializeCard does not round-trip');
  /* A CSV has no tax rate; the reference assumes 13%, so use that to compare. */
  var priced = card.tax_rate ? card : P.withRates(card, { tax: '13' }).card;
  return { card: plain(card), codes: P.list(card).map(function (i) { return i.code; }), json: json, csv: P.cardToCsv(card),
    quote: plain(P.quote(lines, P.forBasis(priced, c.basis), { notes: c.notes })) };
});
process.stdout.write(JSON.stringify(out));
"""


# ---- Random cases -----------------------------------------------------------


def number(rng, top=20, zero=0.3):
    """An exact number as a price list might spell it."""
    if rng.random() < zero:
        return rng.choice(["0", "0.0", "0/7"])
    if rng.random() < 0.15:
        return f"{rng.randint(1, top * 9)}/{rng.randint(1, 97)}"
    places = rng.choice([0, 1, 2, 2, 3, 6])
    return str(rng.randint(0, top)) + (f".{rng.randrange(10**places):0{places}d}" if places else "")


def rate(rng, top):
    """A rate from 0 to `top`, so most lists are valid."""
    text = number(rng, 1, 0.2)
    return text if Fraction(text) <= top else "0." + str(rng.randint(0, 999)).zfill(3)


def cents(rng):
    return rng.choice([0, 1, rng.randint(1, 99), rng.randint(1, 50000), rng.randint(1, 10**7), rng.randint(1, 10**7)])


def random_card(rng):
    items = []
    for n in range(rng.randint(1, 6)):
        code = rng.choice(["AB", "X.Y-Z", "SHEET", "CONC", "10", "2026", "__PROTO__"]) + rng.choice(["", f"_{n}", str(n)])
        if rng.random() < 0.97 and any(i["code"] == code for i in items):
            code += f"-{n}X"
        item = {"code": code, "description": rng.choice(["Drywall", '1/2" board', "Mortar, grey", "Béton m³", "  Stud ", '"A" grade']), "unit": rng.choice(UNITS)}
        item.update({k: cents(rng) for k in CENTS})
        if not any(item[k] for k in CENTS) and rng.random() < 0.95:
            item["material_cents"] = 5
        item["waste_factor"] = rate(rng, 1)
        item["min_billable_qty"] = number(rng)
        item["order_multiple"] = rng.choice(["0", "1", "0.25", "16", "1/3", "4.71", "1000", number(rng)])
        items.append(item)
    card = {"schema_version": "1.0", "source": rng.choice(["TEST", "SYNTHETIC_EXAMPLE_DO_NOT_BID"]), "currency": rng.choice(["CAD", "usd"])}
    card.update(tax_rate=rate(rng, 1), overhead_rate=rate(rng, 2), profit_rate=rate(rng, 2))
    card["mobilization_cents"] = rng.choice([0, 0, cents(rng)])
    card["rounding"] = rng.choice(["half_up_cent", "ceil_cent", "ceil_dollar"])
    card["items"] = items
    return card


BAD = [0.5, 1.0, -1, "-1", "", " ", None, True, "1e3", "1/0", "0.1234567", "x", [], {}, "1,000", "\ufeff1", "\u00a01", 2, 3, "2", "12.50", 10**40, 9007199254740993, "0x1", "1 / 3", "+1", ".5", "5."]


def damage_card(rng, card):
    group = rng.choice([card, rng.choice(card["items"])])
    key = rng.choice(list(group))
    how = rng.random()
    if how < 0.2:
        del group[key]
    elif how < 0.25:
        group["order_multipel"] = "1"
    elif how < 0.3:
        card["items"].append(dict(card["items"][0]))
    else:
        group[key] = rng.choice(BAD)


def fuzz(rng, text):
    for _ in range(rng.randint(1, 3)):
        at = rng.randrange(len(text))
        how = rng.random()
        put = rng.choice(list(',"\'\n\r\t ;$0159.-/#eE[]{}:\\\ufeff\u00a0\x1c\x85')) if how < 0.7 else ""
        text = text[:at] + put + text[at + (how > 0.35):]
    return text


def json_text(rng, card):
    return json.dumps(card, indent=rng.choice([None, 2]), ensure_ascii=rng.random() < 0.5)


def csv_text(rng, card, clean=False):
    columns = ["code", "description", "unit", "material_dollars", "labour_dollars", "equipment_dollars", "waste_factor", "min_billable_qty"]
    if rng.random() < 0.8:
        columns.append("order_multiple")
    if rng.random() < 0.2:
        columns.insert(rng.randrange(len(columns)), "supplier")
    if rng.random() < 0.1:
        rng.shuffle(columns)

    def cell(v):
        text = str(v)
        if any(c in text for c in ',\r\n') or text.startswith('"') or rng.random() < 0.1:
            return '"' + text.replace('"', '""') + '"'
        return text

    def money(v):
        c = int(v) if isinstance(v, int) and v >= 0 else 0
        text = f"{c // 100:,}.{c % 100:02d}" if rng.random() < 0.4 else f"{c // 100}.{c % 100:02d}"
        return rng.choice(["", "", "$", "$ ", " "]) + text

    rows = [columns]
    for item in card["items"]:
        row = {k: item.get(k, "") for k in ["code", "description", "unit"] + NUMBERS}
        row.update({k.replace("cents", "dollars"): money(item.get(k)) for k in CENTS}, supplier=rng.choice(["", "Yard 4", '"Q", Inc.']))
        rows.append([row[c] for c in columns])
        if rng.random() < 0.15:
            rows.append([rng.choice(["", "# a note", "#"])] + [""] * (len(columns) - 1))
    if not clean and rng.random() < 0.15:
        victim = rng.choice(rows)
        if rng.random() < 0.5:
            victim.pop()
        else:
            victim.insert(rng.randrange(len(victim) + 1), rng.choice(["", "", "7"]))
    end = rng.choice(["\n", "\r\n", "\r"])
    lines = [",".join(cell(v) for v in row) for row in rows]
    if rng.random() < 0.1:
        lines.insert(rng.randint(1, len(lines)), "")
    return rng.choice(["", "\ufeff"]) + end.join(lines) + rng.choice(["", end])


def random_lines(rng, card):
    lines = []
    for _ in range(rng.choice([0, 1, 2, 3, 4, 6, 9]) if rng.random() < 0.3 else rng.randint(1, 7)):
        item = rng.choice(card["items"])
        qty = Fraction(rng.randint(1, 10**rng.randint(1, 9)), rng.choice([1, 1, 2, 3, 16, 144, 1000, rng.randint(1, 10**7)]))
        if rng.random() < 0.2:
            qty = Fraction(rng.randint(1, 40))
        code, unit = item["code"], item["unit"]
        roll = rng.random()
        if roll < 0.01:
            qty = rng.choice([Fraction(0), -qty])
        elif roll < 0.02:
            unit = rng.choice(UNITS)
        elif roll < 0.03:
            code = rng.choice(["", "NOPE", "constructor", "__proto__"])
        elif roll < 0.06:
            unit = f" {unit.upper()} "
        lines.append({"code": code, "qty": str(qty), "unit": unit, "batch": rng.choice(["Foundation", "Framing", "Finishes", ""])})
    return lines


def make_case(seed, clean=False):
    rng = random.Random(seed)
    card = random_card(rng)
    lines = random_lines(rng, card)
    if not clean and rng.random() < 0.15:
        damage_card(rng, card)
    use_csv = rng.random() < 0.35
    try:
        text = csv_text(rng, card, clean) if use_csv else json_text(rng, card)
    except (AttributeError, KeyError, TypeError):  # damaged beyond what a CSV can hold
        text, use_csv = json_text(rng, card), False
    if not clean and rng.random() < 0.15:
        text = fuzz(rng, text)
    return {"seed": seed, "file": "prices.csv" if use_csv else "prices.json", "text": text,
            "lines": lines, "basis": rng.choice(["installed", "installed", "installed", "material"]),
            "notes": rng.choice([[], [], ["Allow for delivery"]])}


# ---- The reference ----------------------------------------------------------


def load(text, file, folder):
    from blueprint_engine.rate_card import load_rate_card

    path = Path(folder) / file
    path.write_bytes(text.encode("utf-8", "surrogatepass"))
    return load_rate_card(path)


def card_fields(card, with_tax=True):
    out = {f.name: getattr(card, f.name) for f in dataclasses.fields(card) if f.name != "items"}
    out = {k: str(v) for k, v in out.items() if with_tax or k not in ("tax_rate", "source")}
    out["items"] = {c: {f.name: str(getattr(i, f.name)) for f in dataclasses.fields(i)} for c, i in card.items.items()}
    return out


def split(cents_total, weights):
    """Largest remainder, by repeated awards instead of one sort."""
    whole = sum(weights, Fraction(0))
    exact = [cents_total * w / whole for w in weights]
    parts = [e.numerator // e.denominator for e in exact]
    for _ in range(cents_total - sum(parts)):
        best = max(range(len(parts)), key=lambda i: (exact[i] - parts[i], -i))
        parts[best] += 1
    return parts


def reference_quote(card, case):
    from blueprint_engine.quote_engine import compute_verified_quote

    if case["basis"] == "material":
        card = dataclasses.replace(card, items={c: dataclasses.replace(i, labour_cents=0, equipment_cents=0) for c, i in card.items.items()})
    raw = [{"code": n["code"], "qty_q": Fraction(n["qty"]), "unit": n["unit"]} for n in case["lines"]]
    first = compute_verified_quote(raw, card, conditional_notes=case["notes"])
    if "total_cents" not in first:
        return {"status": first["quote_status"], "reason": first["reason"], **({"line_index": first["line_index"]} if "line_index" in first else {})}
    pools = {}
    for line, entry in zip(case["lines"], raw):
        pool = pools.setdefault((line["batch"], line["code"]), {"code": line["code"], "qty_q": Fraction(0), "unit": card.items[line["code"]].unit})
        pool["qty_q"] += entry["qty_q"]
    got = compute_verified_quote(list(pools.values()), card, conditional_notes=case["notes"])
    lines, direct = [], {}
    for (batch, _), row in zip(pools, got["line_items"]):
        lines.append({"code": row["code"], "description": row["description"], "unit": row["unit"], "batch": batch, "net": row["net_qty_q"],
                      "waste": row["waste_factor_q"], "billable": row["billable_qty_q"], "rounded_up": row["rounded_up"],
                      "unit_rate_cents": str(row["unit_rate_cents"]), "line_cents": str(row["line_cents_exact_round"])})
        direct[batch] = direct.get(batch, Fraction(0)) + Fraction(row["billable_qty_q"]) * row["unit_rate_cents"]
    sell = split(got["pre_tax_subtotal_cents"], list(direct.values()))
    return {"status": got["quote_status"], "currency": got["currency"], "source": got["rate_card_source"], "rounding": got["rounding"], "lines": lines,
            "mobilization_cents": str(card.mobilization_cents), "direct_cents": str(got["direct_cost_cents"]), "overhead_cents": str(got["overhead_cents"]),
            "profit_cents": str(got["profit_cents"]), "subtotal_cents": str(got["pre_tax_subtotal_cents"]), "tax_rate": got["tax_rate_q"],
            "tax_cents": str(got["tax_cents"]), "rounding_cents": str(got["total_cents"] - got["pre_tax_subtotal_cents"] - got["tax_cents"]),
            "total_cents": str(got["total_cents"]),
            "batches": [{"name": b, "direct": str(d), "sell_cents": str(s)} for (b, d), s in zip(direct.items(), sell)], "notes": got["conditional_notes"]}


# ---- Comparing --------------------------------------------------------------


def diff(want, got, path=""):
    if isinstance(want, dict) and isinstance(got, dict):
        for k in sorted(set(want) | set(got)):
            if k not in want or k not in got:
                return f"{path}/{k}: only in {'reference' if k in want else 'ours'}"
            if d := diff(want[k], got[k], f"{path}/{k}"):
                return d
        return None
    if isinstance(want, list) and isinstance(got, list):
        if len(want) != len(got):
            return f"{path}: length {len(want)} != {len(got)}"
        return next((d for i, (a, b) in enumerate(zip(want, got)) if (d := diff(a, b, f"{path}[{i}]"))), None)
    return None if type(want) is type(got) and want == got else f"{path}: {want!r} != {got!r}"


def ours_quote(quote):
    """Drop what only the interface uses."""
    quote = {k: v for k, v in quote.items() if k not in ("code", "expected", "unit")}
    if "lines" in quote:
        quote["lines"] = [{k: v for k, v in line.items() if k != "refs"} for line in quote["lines"]]
    return quote


def compare(case, got, folder):
    """(outcome, problem or None)"""
    is_csv = case["file"].endswith(".csv")
    try:
        ref = load(case["text"], case["file"], folder)
    except Exception as e:  # any refusal counts
        if "refused" not in got and str(e).startswith("tax_rate:") and got["card"]["tax_rate"] is None:
            return "tax rate null: refused there, asked for here", None
        if "refused" not in got:
            return "refused", f"accepted a price list the reference refuses: {e}"
        return "refused by both", None if got["plain"] else f"crashed: {got['refused']}"
    if "refused" in got:
        return "refused only here", None if got["plain"] else f"crashed: {got['refused']}"
    tax_unset = got["card"]["tax_rate"] is None
    ours = {k: v for k, v in got["card"].items() if k != "order" and not (tax_unset and k == "tax_rate")}
    want = card_fields(ref)
    if is_csv:  # the app names the file; the reference has a fixed name
        ours.pop("source"), want.pop("source")
    if tax_unset:
        want.pop("tax_rate")
        if not is_csv:
            ref = dataclasses.replace(ref, tax_rate=Fraction(13, 100))
    if d := diff(want, ours, "card"):
        return "card", d
    if got["codes"] != list(ref.items):
        return "card", "item order"
    # What the app writes, the reference must read back the same.
    if not tax_unset and (d := diff(got["card"] | {"order": None}, card_fields(load(got["json"], "out.json", folder)) | {"order": None}, "saved json")):
        return "card", d
    back = card_fields(load(got["csv"], "out.csv", folder))["items"]
    if d := diff(ours["items"], back, "saved csv"):
        return "card", d
    if is_csv:
        ref = dataclasses.replace(ref, source=got["quote"].get("source", ""))
    want = reference_quote(ref, case)
    return want["status"], diff(want, ours_quote(got["quote"]), "quote")


def run_js(cases):
    out = subprocess.run(["node", "-e", DRIVER, str(ROOT)], input=json.dumps(cases).encode(), capture_output=True)
    if out.returncode:
        raise RuntimeError(out.stderr.decode()[-2000:])
    return json.loads(out.stdout)


def chunk(seeds):
    cases = [make_case(s) for s in seeds]
    results = run_js(cases)
    tally, problems, only_here = {}, [], {}
    with tempfile.TemporaryDirectory() as folder:
        for case, got in zip(cases, results):
            outcome, problem = compare(case, got, folder)
            tally[outcome] = tally.get(outcome, 0) + 1
            if outcome == "refused only here":
                reason = re.sub(r'\(.*?\)|".*?"|\d+', "~", got["refused"].split(". ")[0])
                only_here.setdefault(reason, case["seed"])
            if problem:
                problems.append((case["seed"], problem))
    return tally, problems, only_here


# ---- Golden vectors ---------------------------------------------------------


def vectors(path):
    """Cases with the reference's answers, replayed by tests/pricing.test.mjs."""
    out, seen, seed = [], {}, 0
    with tempfile.TemporaryDirectory() as folder:
        while len(out) < 200:
            seed += 1
            case = make_case(seed, clean=len(out) < 170)
            if case["file"].endswith(".csv") and len(out) < 170:
                continue
            try:
                ref = load(case["text"], case["file"], folder)
            except Exception:
                if len(out) >= 170 and "refused" in run_js([case])[0]:
                    seen["refused"] = seen.get("refused", 0) + 1
                    out.append({"file": case["file"], "text": case["text"], "refused": True})
                continue
            if len(out) >= 170:
                continue
            want = reference_quote(ref, case)
            if want["status"].startswith("ABSTAIN") and seen.get(want["status"], 0) >= 12:
                continue
            seen[want["status"]] = seen.get(want["status"], 0) + 1
            compact = json.dumps(json.loads(case["text"]), ensure_ascii=False, separators=(",", ":"))
            out.append({"file": case["file"], "text": compact, "basis": case["basis"], "notes": case["notes"],
                        "lines": [[n["code"], n["qty"], n["unit"], n["batch"]] for n in case["lines"]], "want": want})
    rows = ",\n".join(json.dumps(c, ensure_ascii=True, separators=(",", ":")) for c in out)
    Path(path).write_text('{"note":"Synthetic. Written by tools/quote_parity.py --vectors from the Python reference.","cases":[\n' + rows + "\n]}\n")
    print(json.dumps({"vectors": len(out), "outcomes": seen}))


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--reference", required=True, type=Path)
    ap.add_argument("--cases", type=int, default=20000)
    ap.add_argument("--start", type=int, default=0)
    ap.add_argument("--jobs", type=int, default=os.cpu_count())
    ap.add_argument("--vectors", help="write golden vectors to this file instead")
    args = ap.parse_args()
    sys.path.insert(0, str(args.reference.resolve()))
    sys.dont_write_bytecode = True
    if args.vectors:
        return vectors(args.vectors)
    work = [range(s, min(s + 250, args.start + args.cases)) for s in range(args.start, args.start + args.cases, 250)]
    tally, count, only_here = {}, 0, {}
    with mp.Pool(args.jobs) as pool:
        for part, problems, stricter in pool.imap_unordered(chunk, work):
            for k, v in part.items():
                tally[k] = tally.get(k, 0) + v
            for k, v in stricter.items():
                only_here.setdefault(k, v)
            count += len(problems)
            for seed, problem in problems[:3]:
                print("MISMATCH seed", seed, problem, flush=True)
    print(json.dumps({"cases": args.cases, "outcomes": tally, "mismatches": count}))
    print("refused here, accepted by the reference (reason: example seed)")
    for reason, seed in sorted(only_here.items())[:60]:
        print("  ", seed, reason)
    return 1 if count else 0


if __name__ == "__main__":
    sys.exit(main())
