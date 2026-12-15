#!/usr/bin/env python3
"""Differential test of core/inflate.c against zlib.

    python3 tests/inflate_fuzz.py [--qe build/qe] [--rounds 400] [--seed 1]

Valid streams must decode to the same bytes. Damaged streams must be refused
whenever zlib refuses them, and must never decode to different bytes.
"""

import argparse
import random
import struct
import subprocess
import sys
import zlib


def corpus(rng):
    kind = rng.randrange(7)
    n = rng.choice((0, 1, 2, 7, 64, 300, 5000, 70000, 300000))
    if kind == 0:
        return rng.randbytes(n)
    if kind == 1:
        return bytes(rng.choice(b"0123456789. -mlSwn\n") for _ in range(n))
    if kind == 2:
        return (b"%.3f %.3f m %.3f %.3f l S\n" % (1.5, 2.25, 300.125, 4.0)) * (n // 24 + 1)
    if kind == 3:
        return bytes([rng.randrange(4)]) * n
    if kind == 4:
        word = rng.randbytes(rng.randrange(1, 40))
        return word * (n // len(word) + 1)
    if kind == 5:
        return b"".join(b"%d.%02d %d.%02d l\n" % (rng.randrange(2500), rng.randrange(100), rng.randrange(1600), rng.randrange(100)) for _ in range(n // 16 + 1))
    out = bytearray()
    while len(out) < n:
        out += rng.randbytes(rng.randrange(1, 300)) if rng.random() < 0.5 else bytes(rng.randrange(1, 600))
    return bytes(out)


def pack(rng, data):
    level = rng.choice((0, 1, 1, 6, 6, 9))
    strategy = rng.choice((zlib.Z_DEFAULT_STRATEGY, zlib.Z_DEFAULT_STRATEGY, zlib.Z_FILTERED, zlib.Z_HUFFMAN_ONLY, zlib.Z_RLE, zlib.Z_FIXED))
    c = zlib.compressobj(level, zlib.DEFLATED, rng.choice((9, 12, 15, 15)), rng.choice((1, 8, 9)), strategy)
    out, at = bytearray(), 0
    while at < len(data):
        step = rng.choice((len(data), 1 + len(data) // 3, 1 + rng.randrange(len(data))))
        out += c.compress(data[at : at + step])
        at += step
        if rng.random() < 0.3:
            out += c.flush(rng.choice((zlib.Z_SYNC_FLUSH, zlib.Z_FULL_FLUSH)))
    return bytes(out + c.flush())


def reference(stream):
    """zlib's verdict: the bytes, or None when it refuses the stream."""
    d = zlib.decompressobj()
    try:
        out = d.decompress(stream) + d.flush()
    except zlib.error:
        return None
    return out if d.eof else None


def damage(rng, stream):
    s = bytearray(stream)
    kind = rng.randrange(5)
    if kind == 0 and len(s) > 1:
        return bytes(s[: rng.randrange(len(s))])
    if kind == 1 and s:
        s[rng.randrange(len(s))] ^= 1 << rng.randrange(8)
    elif kind == 2 and s:
        at = rng.randrange(len(s))
        s[at : at + rng.randrange(1, 9)] = rng.randbytes(rng.randrange(0, 9))
    elif kind == 3:
        s += rng.randbytes(rng.randrange(1, 9))
    else:
        s = bytearray(rng.randbytes(rng.randrange(0, 200)))
    return bytes(s)


def run(qe, streams):
    feed = b"".join(struct.pack("<I", len(s)) + s for s in streams)
    proc = subprocess.run([qe, "inflate"], input=feed, capture_output=True)
    if proc.returncode:
        raise SystemExit(f"decoder crashed: exit {proc.returncode}\n{proc.stderr.decode()[-2000:]}")
    out, at, results = proc.stdout, 0, []
    for _ in streams:
        (n,) = struct.unpack_from("<I", out, at)
        at += 4
        if n == 0xFFFFFFFF:
            results.append(None)
        else:
            results.append(out[at : at + n])
            at += n
    return results


def fuzz(qe, rounds, seed):
    """Returns (cases, failures)."""
    rng = random.Random(seed)
    streams = []
    for _ in range(rounds):
        good = pack(rng, corpus(rng))
        streams.append(good)
        streams.extend(damage(rng, good) for _ in range(6))
    failures = []
    for stream, ours in zip(streams, run(qe, streams)):
        theirs = reference(stream)
        if ours != theirs:
            failures.append((len(stream), None if theirs is None else len(theirs), None if ours is None else len(ours)))
    return len(streams), failures


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--qe", default="build/qe")
    ap.add_argument("--rounds", type=int, default=400)
    ap.add_argument("--seed", type=int, default=1)
    args = ap.parse_args()
    cases, failures = fuzz(args.qe, args.rounds, args.seed)
    print(f"{cases} streams, {len(failures)} disagreements with zlib")
    for f in failures[:20]:
        print("  stream bytes %s: zlib %s, ours %s" % f)
    sys.exit(1 if failures else 0)


if __name__ == "__main__":
    main()
