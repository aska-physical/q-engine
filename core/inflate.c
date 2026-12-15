/* inflate.c: zlib (RFC 1950) and DEFLATE (RFC 1951) decoding.
 *
 * Built for the common case of a CAD plot: megabytes of short literals and
 * short matches. A 64-bit reservoir is topped up with one unaligned load,
 * each code resolves in one table lookup that already carries its base value
 * and extra-bit count, literals are decoded three to a refill, and matches
 * are copied a word at a time. Codes longer than the table index are rare
 * and take the canonical bit-serial walk.
 *
 * The decoder is as strict as zlib: over-subscribed and incomplete code sets
 * are refused, a stream that ends early is refused, and the Adler-32 trailer
 * must verify. */

enum { MAX_CODE = 15, LIT_SYMS = 288, LIT_BITS = 11, DIST_BITS = 8, CODE_BITS = 7 };

/* Table entry: value << 16 | extra bits << 8 | kind | code length.
 * A zero entry means the code is longer than the table index. */
enum { K_LITERAL = 0, K_BASE = 1 << 4, K_END = 2 << 4, K_BAD = 3 << 4, K_MASK = 3 << 4 };
enum { FOR_CODES, FOR_LITERALS, FOR_DISTANCES };

typedef struct {
    u16 count[MAX_CODE + 1];
    u16 symbol[LIT_SYMS];
    u32 *table;
    int bits, alphabet;
} Huffman;

static const u16 length_base[29] = {3,  4,  5,  6,  7,  8,  9,  10, 11,  13,  15,  17,  19,  23, 27,
                                    31, 35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258};
static const u8 length_extra[29] = {0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2,
                                    2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0};
static const u16 dist_base[30] = {1,    2,    3,    4,    5,    7,    9,    13,    17,    25,
                                  33,   49,   65,   97,   129,  193,  257,  385,   513,   769,
                                  1025, 1537, 2049, 3073, 4097, 6145, 8193, 12289, 16385, 24577};
static const u8 dist_extra[30] = {0, 0, 0, 0, 1, 1, 2, 2,  3,  3,  4,  4,  5,  5,  6,
                                  6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13};

/* What a decoded symbol means, without its code length. */
static u32 meaning(int alphabet, int sym) {
    if (alphabet == FOR_CODES) return (u32)sym << 16;
    if (alphabet == FOR_DISTANCES) {
        if (sym > 29) return K_BAD;
        return (u32)dist_base[sym] << 16 | (u32)dist_extra[sym] << 8 | K_BASE;
    }
    if (sym < 256) return (u32)sym << 16;
    if (sym == 256) return K_END;
    if (sym > 285) return K_BAD;
    return (u32)length_base[sym - 257] << 16 | (u32)length_extra[sym - 257] << 8 | K_BASE;
}

static bool huffman_build(Huffman *h, const u8 *lengths, int n) {
    u16 offsets[MAX_CODE + 2], next[MAX_CODE + 1];
    memset(h->count, 0, sizeof h->count);
    memset(h->table, 0, sizeof(u32) << h->bits);
    for (int i = 0; i < n; i++) h->count[lengths[i]]++;
    h->count[0] = 0;
    int left = 1, longest = 0;
    for (int len = 1; len <= MAX_CODE; len++) {
        left = (left << 1) - h->count[len];
        if (left < 0) return false; /* over-subscribed */
        if (h->count[len]) longest = len;
    }
    /* Incomplete sets are refused, except the lone one-bit code zlib allows. */
    if (left > 0 && longest && (h->alphabet == FOR_CODES || longest != 1)) return false;
    offsets[1] = 0;
    for (int len = 1; len <= MAX_CODE; len++) offsets[len + 1] = (u16)(offsets[len] + h->count[len]);
    u32 code = 0;
    for (int len = 1; len <= MAX_CODE; len++) {
        next[len] = (u16)code;
        code = (code + h->count[len]) << 1;
    }
    for (int i = 0; i < n; i++) {
        int len = lengths[i];
        if (!len) continue;
        h->symbol[offsets[len]++] = (u16)i;
        u32 c = next[len]++;
        if (len > h->bits) continue;
        u32 rev = 0;
        for (int b = 0; b < len; b++) rev |= (c >> b & 1) << (len - 1 - b);
        u32 entry = meaning(h->alphabet, i) | (u32)len;
        for (u32 k = rev; k < 1u << h->bits; k += 1u << len) h->table[k] = entry;
    }
    return true;
}

/* The canonical walk, one bit at a time. Returns a table-style entry, or
 * zero when the bits name no code. */
static u32 huffman_walk(const Huffman *h, u64 bits) {
    int code = 0, first = 0, index = 0;
    for (int len = 1; len <= MAX_CODE; len++) {
        code |= (int)(bits & 1);
        bits >>= 1;
        int count = h->count[len];
        if (code - count < first) return meaning(h->alphabet, h->symbol[index + (code - first)]) | (u32)len;
        index += count;
        first = (first + count) << 1;
        code <<= 1;
    }
    return 0;
}

/* The reservoir holds nbits unread bits; in points past the bytes counted
 * into it. Reading beyond the input drives nbits negative, which every
 * caller checks before it trusts what it decoded or refills again. */
typedef struct {
    const u8 *in, *end;
    u64 bits;
    int nbits;
} Bits;

static inline u64 load64(const u8 *p) {
    u64 w;
    memcpy(&w, p, 8);
#if defined(__BYTE_ORDER__) && __BYTE_ORDER__ == __ORDER_BIG_ENDIAN__
    w = __builtin_bswap64(w);
#endif
    return w;
}

static inline void refill(Bits *b) {
    if (b->end - b->in >= 8) {
        /* Bits loaded above nbits are not counted, and are loaded again
         * identically by the next refill. */
        b->bits |= load64(b->in) << b->nbits;
        b->in += (63 - b->nbits) >> 3;
        b->nbits |= 56;
        return;
    }
    while (b->nbits <= 56 && b->in < b->end) {
        b->bits |= (u64)*b->in++ << b->nbits;
        b->nbits += 8;
    }
}

/* Up to 16 bits. A short read leaves nbits negative for good. */
static inline u32 take(Bits *b, int n) {
    if (b->nbits < n) {
        if (b->nbits >= 0) refill(b);
        if (b->nbits < n) {
            b->nbits = -1;
            return 0;
        }
    }
    u32 v = (u32)(b->bits & (((u64)1 << n) - 1));
    b->bits >>= n;
    b->nbits -= n;
    return v;
}

/* One symbol of the code-length alphabet, or -1. */
static int decode(Bits *b, const Huffman *h) {
    if (b->nbits < MAX_CODE) {
        if (b->nbits < 0) return -1;
        refill(b);
    }
    u32 e = h->table[b->bits & ((1u << h->bits) - 1)];
    if (!e && !(e = huffman_walk(h, b->bits))) return -1;
    b->bits >>= e & 15;
    b->nbits -= (int)(e & 15);
    return b->nbits < 0 ? -1 : (int)(e >> 16);
}

/* Eight bytes a step: the sum of the bytes and their position-weighted sum
 * each come out of one multiplication. Same result as the byte loop. */
static u32 adler32(const u8 *p, size_t n) {
    const u64 lanes = 0x00ff00ff00ff00ffull;
    u32 a = 1, b = 0;
    while (n) {
        size_t chunk = n < 5552 ? n : 5552;
        n -= chunk;
        for (; chunk >= 8; chunk -= 8, p += 8) {
            u64 w = load64(p), even = w & lanes, odd = w >> 8 & lanes;
            b += 8 * a + (u32)(even * 0x0008000600040002ull >> 48) + (u32)(odd * 0x0007000500030001ull >> 48);
            a += (u32)((even + odd) * 0x0001000100010001ull >> 48);
        }
        while (chunk--) {
            a += *p++;
            b += a;
        }
        a %= 65521;
        b %= 65521;
    }
    return b << 16 | a;
}

/* Room kept free past the write position: three literals, the longest
 * match, and the overshoot of the word-wise copy. */
enum { SLACK = 3 + 258 + 8 };

/* Decode a zlib stream. Returns NULL on corrupt input, a failed checksum,
 * exhausted memory or output beyond limit. Trailing bytes are ignored. */
static u8 *inflate_zlib(Arena *arena, const u8 *src, size_t len, size_t limit, size_t *out_len) {
    if (len < 6 || (src[0] & 15) != 8 || (src[0] >> 4) > 7 || ((u32)src[0] << 8 | src[1]) % 31 ||
        (src[1] & 32))
        return NULL;
    Bits b = {.in = src + 2, .end = src + len};
    size_t cap = len * 4 < 4096 ? 4096 : len * 4, n = 0;
    if (cap > limit) cap = limit;
    if (cap < 512) cap = 512;
    u8 *out = arena_alloc(arena, cap + SLACK);
    u32 *tables = arena_alloc(arena, sizeof(u32) * ((1 << LIT_BITS) + (1 << DIST_BITS) + (1 << CODE_BITS)));
    Huffman *lit = arena_alloc(arena, 3 * sizeof(Huffman));
    if (!out || !tables || !lit) return NULL;
    Huffman *dist = lit + 1, *codes = lit + 2;
    *lit = (Huffman){.table = tables, .bits = LIT_BITS, .alphabet = FOR_LITERALS};
    *dist = (Huffman){.table = tables + (1 << LIT_BITS), .bits = DIST_BITS, .alphabet = FOR_DISTANCES};
    *codes = (Huffman){.table = dist->table + (1 << DIST_BITS), .bits = CODE_BITS, .alphabet = FOR_CODES};
    const u32 *lt = lit->table, *dt = dist->table;
    const u32 lm = (1u << LIT_BITS) - 1, dm = (1u << DIST_BITS) - 1;

    bool last = false;
    while (!last) {
        last = take(&b, 1);
        u32 type = take(&b, 2);
        if (b.nbits < 0 || type == 3) return NULL;
        if (type == 0) {
            b.nbits -= b.nbits & 7;
            const u8 *p = b.in - (b.nbits >> 3);
            if (b.end - p < 4) return NULL;
            size_t size = (size_t)p[0] | (size_t)p[1] << 8, inverse = (size_t)p[2] | (size_t)p[3] << 8;
            if ((size ^ 0xffff) != inverse || (size_t)(b.end - p - 4) < size) return NULL;
            if (size > cap - n) {
                size_t want = cap;
                while (want < n + size && want < limit) want = want * 2 > limit ? limit : want * 2;
                if (want < n + size) return NULL;
                out = arena_grow(arena, out, cap + SLACK, want + SLACK);
                if (!out) return NULL;
                cap = want;
            }
            memcpy(out + n, p + 4, size);
            n += size;
            b.in = p + 4 + size;
            b.bits = 0;
            b.nbits = 0;
            continue;
        }
        u8 lengths[LIT_SYMS + 32];
        if (type == 1) {
            int i = 0;
            for (; i < 144; i++) lengths[i] = 8;
            for (; i < 256; i++) lengths[i] = 9;
            for (; i < 280; i++) lengths[i] = 7;
            for (; i < 288; i++) lengths[i] = 8;
            for (; i < 320; i++) lengths[i] = 5;
            if (!huffman_build(lit, lengths, 288) || !huffman_build(dist, lengths + 288, 32)) return NULL;
        } else {
            static const u8 order[19] = {16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15};
            int nlit = (int)take(&b, 5) + 257, ndist = (int)take(&b, 5) + 1;
            int ncode = (int)take(&b, 4) + 4;
            if (b.nbits < 0 || nlit > 286 || ndist > 30) return NULL;
            u8 code_lengths[19] = {0};
            for (int i = 0; i < ncode; i++) code_lengths[order[i]] = (u8)take(&b, 3);
            if (b.nbits < 0 || !huffman_build(codes, code_lengths, 19)) return NULL;
            int i = 0;
            while (i < nlit + ndist) {
                int sym = decode(&b, codes);
                if (sym < 0) return NULL;
                if (sym < 16) {
                    lengths[i++] = (u8)sym;
                    continue;
                }
                int repeat, value = 0;
                if (sym == 16) {
                    if (!i) return NULL;
                    value = lengths[i - 1];
                    repeat = 3 + (int)take(&b, 2);
                } else if (sym == 17) repeat = 3 + (int)take(&b, 3);
                else repeat = 11 + (int)take(&b, 7);
                if (b.nbits < 0 || i + repeat > nlit + ndist) return NULL;
                while (repeat--) lengths[i++] = (u8)value;
            }
            if (!lengths[256] || !huffman_build(lit, lengths, nlit) ||
                !huffman_build(dist, lengths + nlit, ndist))
                return NULL;
        }
        for (;;) {
            if (n + SLACK > cap) {
                /* At the limit the slack past it absorbs one more step, and
                 * the step after that is refused here. */
                if (n > limit) return NULL;
                if (cap < limit) {
                    size_t want = cap * 2 > limit ? limit : cap * 2;
                    out = arena_grow(arena, out, cap + SLACK, want + SLACK);
                    if (!out) return NULL;
                    cap = want;
                }
            }
            if (b.nbits < 0) return NULL;
            refill(&b);
            /* Up to three literals on one refill: 45 of at least 56 bits. */
            u32 e = lt[b.bits & lm];
            if (e && !(e & K_MASK)) {
                b.bits >>= e & 15, b.nbits -= (int)(e & 15);
                out[n++] = (u8)(e >> 16);
                e = lt[b.bits & lm];
                if (e && !(e & K_MASK)) {
                    b.bits >>= e & 15, b.nbits -= (int)(e & 15);
                    out[n++] = (u8)(e >> 16);
                    e = lt[b.bits & lm];
                    if (e && !(e & K_MASK)) {
                        b.bits >>= e & 15, b.nbits -= (int)(e & 15);
                        out[n++] = (u8)(e >> 16);
                        continue;
                    }
                }
            }
            if (!e && !(e = huffman_walk(lit, b.bits))) return NULL;
            b.bits >>= e & 15, b.nbits -= (int)(e & 15);
            u32 kind = e & K_MASK;
            if (kind == K_LITERAL) {
                out[n++] = (u8)(e >> 16);
                continue;
            }
            if (kind != K_BASE) {
                if (kind == K_END) break;
                return NULL;
            }
            /* A length's extra bits, a distance code and its extra bits: 33 at most. */
            if (b.nbits < 33) {
                if (b.nbits < 0) return NULL;
                refill(&b);
            }
            u32 extra = e >> 8 & 31;
            u32 length = (e >> 16) + ((u32)b.bits & ((1u << extra) - 1));
            b.bits >>= extra, b.nbits -= (int)extra;
            e = dt[b.bits & dm];
            if (!e && !(e = huffman_walk(dist, b.bits))) return NULL;
            b.bits >>= e & 15, b.nbits -= (int)(e & 15);
            if ((e & K_MASK) != K_BASE) return NULL;
            extra = e >> 8 & 31;
            u32 distance = (e >> 16) + ((u32)b.bits & ((1u << extra) - 1));
            b.bits >>= extra, b.nbits -= (int)extra;
            if (b.nbits < 0 || distance > n) return NULL;
            u8 *to = out + n;
            const u8 *from = to - distance;
            n += length;
            if (distance >= 8) {
                const u8 *stop = to + length;
                do {
                    memcpy(to, from, 8);
                    to += 8, from += 8;
                } while (to < stop);
            } else if (distance == 1) memset(to, *from, length);
            else
                for (u32 i = 0; i < length; i++) to[i] = from[i];
        }
        if (b.nbits < 0 || n > limit) return NULL;
    }
    if (n > limit) return NULL;
    b.nbits -= b.nbits & 7;
    const u8 *p = b.in - (b.nbits >> 3);
    if (b.end - p < 4) return NULL;
    if (((u32)p[0] << 24 | (u32)p[1] << 16 | (u32)p[2] << 8 | p[3]) != adler32(out, n)) return NULL;
    *out_len = n;
    return out;
}
