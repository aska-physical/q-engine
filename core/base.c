/* base.c: types, arenas, deterministic math, stable sort, output buffer.
 *
 * The core is freestanding C11. It uses no libc, no libm and no OS service,
 * so the same source runs natively and as WebAssembly with bit-identical
 * results. The host supplies two functions: qe_sys_alloc and qe_sys_free.
 * Every transcendental function used by the engine is defined here. */
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

typedef uint8_t u8;
typedef uint16_t u16;
typedef uint32_t u32;
typedef uint64_t u64;
typedef int16_t i16;
typedef int32_t i32;
typedef int64_t i64;

void *qe_sys_alloc(size_t size);
void qe_sys_free(void *ptr, size_t size);

/* Provided by libc natively, and by wasm_rt.c or bulk-memory in WebAssembly. */
void *memcpy(void *restrict dst, const void *restrict src, size_t n);
void *memmove(void *dst, const void *src, size_t n);
void *memset(void *dst, int c, size_t n);

#define COUNT(a) (sizeof(a) / sizeof((a)[0]))
#define INF (__builtin_inf())

static bool mem_eq(const void *a, const void *b, size_t n) {
    const u8 *p = a, *q = b;
    for (size_t i = 0; i < n; i++)
        if (p[i] != q[i]) return false;
    return true;
}

static size_t str_len(const char *s) {
    size_t n = 0;
    while (s[n]) n++;
    return n;
}

static bool str_eq(const char *a, const char *b) {
    while (*a && *a == *b) a++, b++;
    return *a == *b;
}

/* ---- Arena ------------------------------------------------------------- */

typedef struct Block {
    struct Block *next;
    size_t size;
} Block;

typedef struct {
    Block *head;
    u8 *cur, *end;
    size_t total, limit;
} Arena;

enum { ARENA_ALIGN = 16, ARENA_BLOCK = 256 * 1024 };

static void *arena_alloc(Arena *a, size_t n) {
    if (n > (size_t)1 << 30) return NULL;
    n = (n + ARENA_ALIGN - 1) & ~(size_t)(ARENA_ALIGN - 1);
    if ((size_t)(a->end - a->cur) < n) {
        size_t head = (sizeof(Block) + ARENA_ALIGN - 1) & ~(size_t)(ARENA_ALIGN - 1);
        size_t size = n + head;
        size_t want = a->total < ARENA_BLOCK ? ARENA_BLOCK : a->total;
        if (want > 16u * 1024 * 1024) want = 16u * 1024 * 1024;
        if (size < want) size = want;
        if (a->limit && a->total + size > a->limit) {
            size = n + head;
            if (a->total + size > a->limit) return NULL;
        }
        Block *b = qe_sys_alloc(size);
        if (!b) return NULL;
        b->next = a->head;
        b->size = size;
        a->head = b;
        a->total += size;
        a->cur = (u8 *)b + head;
        a->end = (u8 *)b + size;
    }
    void *p = a->cur;
    a->cur += n;
    return p;
}

static void *arena_zalloc(Arena *a, size_t n) {
    void *p = arena_alloc(a, n);
    if (p) memset(p, 0, n);
    return p;
}

/* Grow the most recent allocation in place when possible, else move it. */
static void *arena_grow(Arena *a, void *ptr, size_t old, size_t size) {
    size_t held = (old + ARENA_ALIGN - 1) & ~(size_t)(ARENA_ALIGN - 1);
    size_t want = (size + ARENA_ALIGN - 1) & ~(size_t)(ARENA_ALIGN - 1);
    if (ptr && (u8 *)ptr + held == a->cur && (size_t)(a->end - (u8 *)ptr) >= want) {
        a->cur = (u8 *)ptr + want;
        return ptr;
    }
    void *p = arena_alloc(a, size);
    if (p && ptr) memcpy(p, ptr, old < size ? old : size);
    return p;
}

/* Remember the arena's extent, then later drop everything allocated since. */
typedef struct {
    Block *head;
    u8 *cur, *end;
    size_t total;
} Mark;

static Mark arena_mark(const Arena *a) { return (Mark){a->head, a->cur, a->end, a->total}; }

static void arena_rewind(Arena *a, Mark m) {
    while (a->head != m.head) {
        Block *b = a->head;
        a->head = b->next;
        qe_sys_free(b, b->size);
    }
    a->cur = m.cur;
    a->end = m.end;
    a->total = m.total;
}

static void arena_release(Arena *a) {
    for (Block *b = a->head; b;) {
        Block *next = b->next;
        qe_sys_free(b, b->size);
        b = next;
    }
    size_t limit = a->limit;
    *a = (Arena){.limit = limit};
}

/* ---- Deterministic math ------------------------------------------------ */

static inline double f_abs(double x) { return __builtin_fabs(x); }
static inline double f_sqrt(double x) { return __builtin_sqrt(x); }

/* Nearest integer, ties to even. Adding 2^52 leaves no room for a fraction,
 * so the default rounding mode does the work without any library call. */
static inline double f_rint(double x) {
    double a = f_abs(x);
    if (!(a < 0x1p52)) return x;
    a = (a + 0x1p52) - 0x1p52;
    return x < 0 ? -a : a;
}

static inline double f_floor(double x) {
    double r = f_rint(x);
    return r > x ? r - 1 : r;
}
static inline double f_min(double a, double b) { return b < a ? b : a; }
static inline double f_max(double a, double b) { return b > a ? b : a; }
static inline bool f_finite(double x) { return x - x == 0; }

/* sqrt(x^2 + y^2) with one correction step, so the result is the correctly
 * rounded value in all but vanishingly rare cases. The door-swing and curve
 * tests compare this against fixed tolerances. */
static double f_hypot(double x, double y) {
    double ax = f_abs(x), ay = f_abs(y);
    if (ax < ay) {
        double t = ax;
        ax = ay;
        ay = t;
    }
    if (ay == 0 || !f_finite(ax)) return ax;
    double scale = 1;
    if (ax > 0x1p500) {
        ax *= 0x1p-600;
        ay *= 0x1p-600;
        scale = 0x1p600;
    } else if (ay < 0x1p-500) {
        ax *= 0x1p600;
        ay *= 0x1p600;
        scale = 0x1p-600;
    }
    double h = f_sqrt(ax * ax + ay * ay), t1, t2;
    if (h <= 2 * ay) {
        double delta = h - ay;
        t1 = ax * (2 * delta - ax);
        t2 = (delta - 2 * (ax - ay)) * delta;
    } else {
        double delta = h - ax;
        t1 = 2 * delta * (ax - 2 * ay);
        t2 = (4 * delta - ay) * ay + delta * delta;
    }
    h -= (t1 + t2) / (2 * h);
    return h * scale;
}

/* Round half away from zero, as C round(). */
static double f_round(double x) {
    double a = f_abs(x), r = f_floor(a);
    if (a - r >= 0.5) r += 1;
    return x < 0 ? -r : r;
}

/* Exact IEEE remainder with the sign of x. Requires finite x and y != 0. */
static double f_fmod(double x, double y) {
    union { double f; u64 i; } ux = {x}, uy = {y};
    int ex = (int)(ux.i >> 52 & 0x7ff), ey = (int)(uy.i >> 52 & 0x7ff);
    u64 sign = ux.i & (u64)1 << 63;
    u64 mx = ux.i << 1, my = uy.i << 1;
    if (my == 0 || ex == 0x7ff || my > (u64)0x7ff << 53) return (x * y) / (x * y);
    if (mx <= my) return mx == my ? 0 * x : x;
    mx = ux.i & (((u64)1 << 52) - 1);
    my = uy.i & (((u64)1 << 52) - 1);
    if (ex) mx |= (u64)1 << 52;
    else {
        while (!(mx >> 52)) mx <<= 1, ex--;
        ex++;
    }
    if (ey) my |= (u64)1 << 52;
    else {
        while (!(my >> 52)) my <<= 1, ey--;
        ey++;
    }
    for (; ex > ey; ex--) {
        if (mx >= my) {
            mx -= my;
            if (!mx) return 0 * x;
        }
        mx <<= 1;
    }
    if (mx >= my) {
        mx -= my;
        if (!mx) return 0 * x;
    }
    while (!(mx >> 52)) mx <<= 1, ex--;
    if (ex > 0) mx = (mx - ((u64)1 << 52)) | (u64)ex << 52;
    else mx >>= 1 - ex;
    ux.i = mx | sign;
    return ux.f;
}

/* Python float floor division for a positive divisor. */
static double f_floordiv(double x, double y) {
    double mod = f_fmod(x, y), div = (x - mod) / y;
    if (mod != 0 && mod < 0) div -= 1.0;
    if (div == 0) return 0;
    double fl = f_floor(div);
    if (div - fl > 0.5) fl += 1.0;
    return fl;
}

/* Correctly rounded half-even of x * 100, as an integer. This is the
 * equivalence class of Python round(x, 2). Magnitudes here stay far below 2^40. */
static i64 f_centi(double x) {
    union { double f; u64 i; } u = {x};
    int e = (int)(u.i >> 52 & 0x7ff);
    u64 m = u.i & (((u64)1 << 52) - 1);
    bool neg = u.i >> 63;
    if (e) m |= (u64)1 << 52;
    else e = 1;
    e -= 1075;
    u64 p = m * 100, q;
    if (e >= 0) q = e > 3 ? ((u64)1 << 62) : p << e;
    else if (-e >= 64) q = 0;
    else {
        int s = -e;
        u64 rem = p & (((u64)1 << s) - 1), half = (u64)1 << (s - 1);
        q = p >> s;
        if (rem > half || (rem == half && (q & 1))) q++;
    }
    return neg ? -(i64)q : (i64)q;
}

static const double F_PI = 3.14159265358979323846;

/* atan2 by argument reduction to |t| <= 1/16 about a table of atan(i/8),
 * then the odd Maclaurin series. Truncation error is below 2^-60. */
static double f_atan2(double y, double x) {
    static const double table[9] = {
        0.0, 0.12435499454676144, 0.24497866312686414, 0.35877067027057225,
        0.4636476090008061, 0.5585993153435624, 0.6435011087932844,
        0.7188299996216245, 0.7853981633974483,
    };
    double ax = f_abs(x), ay = f_abs(y);
    if (ax == 0 && ay == 0) return 0;
    bool swap = ay > ax;
    double z = swap ? ax / ay : ay / ax;
    int i = (int)(z * 8 + 0.5);
    double c = i * 0.125;
    double t = (z - c) / (1 + z * c), s = t * t;
    double p = t * (1 + s * (-1.0 / 3 + s * (1.0 / 5 + s * (-1.0 / 7 + s * (1.0 / 9 +
               s * (-1.0 / 11 + s * (1.0 / 13 + s * (-1.0 / 15))))))));
    double r = table[i] + p;
    if (swap) r = F_PI / 2 - r;
    if (x < 0) r = F_PI - r;
    return y < 0 ? -r : r;
}

/* ---- Stable merge sort -------------------------------------------------- */

typedef int (*Compare)(const void *, const void *);

static void sort_insert(u8 *base, size_t n, size_t size, Compare cmp, u8 *tmp) {
    for (size_t i = 1; i < n; i++) {
        size_t j = i;
        if (cmp(base + (j - 1) * size, base + j * size) <= 0) continue;
        memcpy(tmp, base + i * size, size);
        while (j && cmp(base + (j - 1) * size, tmp) > 0) {
            memcpy(base + j * size, base + (j - 1) * size, size);
            j--;
        }
        memcpy(base + j * size, tmp, size);
    }
}

/* tmp must hold n elements. */
static void sort_merge(u8 *base, size_t n, size_t size, Compare cmp, u8 *tmp) {
    if (n <= 12) {
        sort_insert(base, n, size, cmp, tmp);
        return;
    }
    size_t half = n / 2;
    sort_merge(base, half, size, cmp, tmp);
    sort_merge(base + half * size, n - half, size, cmp, tmp);
    if (cmp(base + (half - 1) * size, base + half * size) <= 0) return;
    memcpy(tmp, base, half * size);
    u8 *a = tmp, *aend = tmp + half * size;
    u8 *b = base + half * size, *bend = base + n * size, *out = base;
    while (a < aend && b < bend) {
        if (cmp(b, a) < 0) {
            memcpy(out, b, size);
            b += size;
        } else {
            memcpy(out, a, size);
            a += size;
        }
        out += size;
    }
    if (a < aend) memcpy(out, a, (size_t)(aend - a));
}

static bool sort_stable(Arena *scratch, void *base, size_t n, size_t size, Compare cmp) {
    if (n < 2) return true;
    u8 *tmp = arena_alloc(scratch, n * size);
    if (!tmp) return false;
    sort_merge(base, n, size, cmp, tmp);
    return true;
}

static int cmp_f64(const void *a, const void *b) {
    double x = *(const double *)a, y = *(const double *)b;
    return (x > y) - (x < y);
}

/* ---- Growable output buffer --------------------------------------------- */

typedef struct {
    Arena *arena;
    char *data;
    size_t size, capacity;
    bool failed;
} Buf;

static bool buf_reserve(Buf *b, size_t extra) {
    if (b->failed) return false;
    if (b->size + extra <= b->capacity) return true;
    size_t cap = b->capacity ? b->capacity * 2 : 4096;
    while (cap < b->size + extra) cap *= 2;
    char *p = arena_grow(b->arena, b->data, b->capacity, cap);
    if (!p) {
        b->failed = true;
        return false;
    }
    b->data = p;
    b->capacity = cap;
    return true;
}

static void buf_put(Buf *b, const char *s, size_t n) {
    if (!buf_reserve(b, n)) return;
    memcpy(b->data + b->size, s, n);
    b->size += n;
}

static void buf_putc(Buf *b, char c) {
    if (buf_reserve(b, 1)) b->data[b->size++] = c;
}

static void buf_puts(Buf *b, const char *s) { buf_put(b, s, str_len(s)); }

static void buf_u64(Buf *b, u64 v) {
    char tmp[20];
    int n = 0;
    do tmp[n++] = (char)('0' + v % 10);
    while (v /= 10);
    if (!buf_reserve(b, (size_t)n)) return;
    while (n) b->data[b->size++] = tmp[--n];
}

static void buf_i64(Buf *b, i64 v) {
    if (v < 0) {
        buf_putc(b, '-');
        buf_u64(b, (u64)0 - (u64)v);
    } else buf_u64(b, (u64)v);
}

/* ---- SHA-256 ------------------------------------------------------------ */

static void sha256(const u8 *data, size_t len, char hex[65]) {
    static const u32 k[64] = {
        0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4,
        0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe,
        0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f,
        0x4a7484aa, 0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7,
        0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc,
        0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b,
        0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070, 0x19a4c116,
        0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
        0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7,
        0xc67178f2,
    };
    u32 h[8] = {0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
                0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19};
    u8 tail[128] = {0};
    size_t rest = len % 64, blocks = len / 64;
    memcpy(tail, data + blocks * 64, rest);
    tail[rest] = 0x80;
    size_t extra = rest < 56 ? 1 : 2;
    u64 bits = (u64)len * 8;
    for (int i = 0; i < 8; i++) tail[extra * 64 - 1 - i] = (u8)(bits >> (8 * i));
    for (size_t block = 0; block < blocks + extra; block++) {
        const u8 *p = block < blocks ? data + block * 64 : tail + (block - blocks) * 64;
        u32 w[64], s[8];
        for (int i = 0; i < 16; i++)
            w[i] = (u32)p[4 * i] << 24 | (u32)p[4 * i + 1] << 16 | (u32)p[4 * i + 2] << 8 | p[4 * i + 3];
        #define ROR(x, n) ((x) >> (n) | (x) << (32 - (n)))
        for (int i = 16; i < 64; i++) {
            u32 a = ROR(w[i - 15], 7) ^ ROR(w[i - 15], 18) ^ w[i - 15] >> 3;
            u32 c = ROR(w[i - 2], 17) ^ ROR(w[i - 2], 19) ^ w[i - 2] >> 10;
            w[i] = w[i - 16] + a + w[i - 7] + c;
        }
        memcpy(s, h, sizeof s);
        for (int i = 0; i < 64; i++) {
            u32 e = s[4], a = s[0];
            u32 t1 = s[7] + (ROR(e, 6) ^ ROR(e, 11) ^ ROR(e, 25)) + ((e & s[5]) ^ (~e & s[6])) + k[i] + w[i];
            u32 t2 = (ROR(a, 2) ^ ROR(a, 13) ^ ROR(a, 22)) + ((a & s[1]) ^ (a & s[2]) ^ (s[1] & s[2]));
            memmove(s + 1, s, 7 * sizeof *s);
            s[4] += t1;
            s[0] = t1 + t2;
        }
        #undef ROR
        for (int i = 0; i < 8; i++) h[i] += s[i];
    }
    for (int i = 0; i < 32; i++) {
        u8 v = (u8)(h[i / 4] >> (24 - 8 * (i % 4)));
        hex[2 * i] = "0123456789abcdef"[v >> 4];
        hex[2 * i + 1] = "0123456789abcdef"[v & 15];
    }
    hex[64] = 0;
}
