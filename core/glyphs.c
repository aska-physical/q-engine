/* glyphs.c: three CAD stroke faces and recognition of unordered ink.
 *
 * The faces are authored on a 40-unit cap grid. Each whitespace-separated
 * pair is an absolute grid point and a bar lifts the pen. Recognition works
 * in cap-height units on paths that may be shuffled, reversed, segmented and
 * slightly disconnected. No PDF path identity is used. */

enum { FACES = 3, ASCII = 128, TEMPLATE = 48, STROKES = 512, TEXT = 256 };

typedef struct { char c; const char *paths; } GlyphSpec;

static const GlyphSpec face_plan[] = {
    {'0', "9,0 5,1 2,5 0,11 0,29 2,35 5,39 9,40 15,40 19,39 22,35 24,29 24,11 22,5 19,1 15,0 9,0"},
    {'1', "0,32 5,35 10,40 10,0"},
    {'2', "0,31 2,36 6,39 10,40 15,40 20,38 23,35 24,30 23,25 20,21 0,0 24,0"},
    {'3', "0,40 23,40 9,24 15,24 20,22 23,19 24,14 24,10 23,6 20,2 15,0 9,0 4,2 0,7"},
    {'4', "18,0 18,40 0,12 26,12"},
    {'5', "23,40 3,40 1,22 5,25 10,26 15,26 19,24 23,20 24,15 24,11 22,5 18,1 14,0 8,0 4,2 0,7"},
    {'6', "23,34 20,38 15,40 10,40 5,38 2,33 0,25 0,14 1,8 4,3 9,0 15,0 20,2 23,6 24,12 23,17 20,21 15,23 9,23 4,21 0,16"},
    {'7', "0,40 24,40 7,0"},
    {'8', "12,21 5,23 1,27 1,34 5,38 10,40 14,40 19,38 23,34 23,27 19,23 12,21 4,18 0,13 0,7 4,2 10,0 14,0 20,2 24,7 24,13 20,18 12,21"},
    {'9', "1,6 4,2 9,0 14,0 19,2 22,7 24,15 24,26 23,32 20,37 15,40 9,40 4,38 1,34 0,28 1,23 4,19 9,17 15,17 20,19 24,24"},
    {'A', "0,0 14,40 28,0|5,14 23,14"},
    {'B', "0,0 0,40 15,40 21,38 24,34 24,27 21,23 15,21 0,21|15,21 22,19 25,14 25,7 22,2 16,0 0,0"},
    {'C', "28,32 24,38 19,40 10,40 5,37 2,32 0,25 0,15 2,8 5,3 10,0 19,0 24,2 28,8"},
    {'D', "0,0 0,40 13,40 20,38 25,33 28,25 28,15 25,7 20,2 13,0 0,0"},
    {'E', "24,40 0,40 0,0 24,0|0,21 18,21"},
    {'F', "24,40 0,40 0,0|0,21 18,21"},
    {'G', "28,32 24,38 19,40 10,40 5,37 2,32 0,25 0,15 2,8 5,3 10,0 19,0 25,2 28,6 28,17 17,17"},
    {'H', "0,40 0,0|26,40 26,0|0,21 26,21"},
    {'I', "0,40 12,40|6,40 6,0|0,0 12,0"},
    {'J', "0,9 2,4 6,1 10,0 16,0 20,2 23,7 23,40"},
    {'K', "0,0 0,40|26,40 0,14|9,23 27,0"},
    {'L', "0,40 0,0 22,0"},
    {'M', "0,0 0,40 16,0 32,40 32,0"},
    {'N', "0,0 0,40 27,0 27,40"},
    {'O', "11,0 5,3 2,8 0,15 0,25 2,32 5,37 11,40 19,40 25,37 28,32 30,25 30,15 28,8 25,3 19,0 11,0"},
    {'P', "0,0 0,40 15,40 21,38 25,33 25,26 21,21 15,19 0,19"},
    {'Q', "11,0 5,3 2,8 0,15 0,25 2,32 5,37 11,40 19,40 25,37 28,32 30,25 30,15 28,8 25,3 19,0 11,0|18,12 32,0"},
    {'R', "0,0 0,40 15,40 21,38 25,33 25,26 21,21 15,19 0,19|13,19 26,0"},
    {'S', "25,34 21,38 16,40 9,40 4,38 1,34 1,29 4,25 9,22 19,19 24,16 26,12 26,7 22,2 16,0 9,0 4,2 0,7"},
    {'T', "0,40 28,40|14,40 14,0"},
    {'U', "0,40 0,11 2,5 7,1 11,0 16,0 20,1 25,5 27,11 27,40"},
    {'V', "0,40 14,0 28,40"},
    {'W', "0,40 9,0 18,40 27,0 36,40"},
    {'X', "0,40 28,0|0,0 28,40"},
    {'Y', "0,40 14,20 28,40|14,20 14,0"},
    {'Z', "0,40 26,40 0,0 26,0"},
    {'\'', "0,30 2,40"},
    {'"', "0,30 2,40|7,30 9,40"},
    {'/', "0,0 24,40"},
    {'-', "0,17 18,17"},
    {'=', "0,24 24,24|0,13 24,13"},
    {'.', "0,1 1,2 2,1 1,0 0,1"},
    {':', "0,24 1,25 2,24 1,23 0,24|0,5 1,6 2,5 1,4 0,5"},
};

static const GlyphSpec face_ledger[] = {
    {'1', "1,34 7,36 11,40 11,0|0,0 22,0"},
    {'4', "18,0 18,40 0,12 26,12|12,0 24,0"},
    {'7', "0,33 1,40 26,40 10,0"},
    {'A', "0,0 14,40 28,0|5,14 23,14|-4,0 5,0|23,0 32,0"},
    {'L', "-5,40 5,40|0,40 0,0|-5,0 22,0 23,6"},
    {'T', "0,34 0,40 30,40 30,34|15,40 15,0|9,0 21,0"},
    {'\'', "0,30 3,37 1,40 0,37 3,37"},
    {'"', "0,30 3,37 1,40 0,37 3,37|8,30 11,37 9,40 8,37 11,37"},
};

static const GlyphSpec face_sketch[] = {
    {'0', "8,0 3,2 0,8 0,31 3,38 8,40 16,40 21,38 24,31 24,8 21,2 16,0 8,0|2,5 22,35"},
    {'1', "3,31 11,40 11,0|0,0 20,0"},
    {'4', "1,40 0,15 26,15|18,29 18,0"},
    {'7', "0,38 24,40 7,0|5,20 23,20"},
    {'A', "0,0 14,40 28,0|-1,14 27,16"},
    {'E', "26,40 0,38 0,0 25,2|-2,19 18,22"},
    {'I', "0,40 0,0"},
    {'R', "0,0 0,40 17,40 24,35 24,27 18,21 0,19 27,0"},
    {'T', "0,38 30,40|15,40 14,0"},
};

typedef struct {
    i16 advance, n;
    i16 strokes[TEMPLATE][4];
} FaceGlyph;

typedef struct { double x, y; } GPoint;
typedef struct { GPoint a, b; } Edge;
typedef struct {
    double width, low, high, length, hist[8];
    int ends, junctions, euler, loops;
    u64 ink[64];
} Features;
typedef struct { int n; Features f; } Model;

static FaceGlyph face_glyphs[FACES][ASCII];
static Model bank[FACES][ASCII];
static bool bank_ready;

static double distance2(GPoint a, GPoint b) {
    double x = a.x - b.x, y = a.y - b.y;
    return x * x + y * y;
}

/* The maximum glyph width is < 1.08 caps. Rasterize in a 64x64 local
 * window at 56 samples per cap. Ink stays away from the frame. */
static void raster(Features *f, Edge e) {
    double dx = (e.b.x - e.a.x) * 56, dy = (e.b.y - e.a.y) * 56;
    double x = 1.5 + e.a.x * 56, y = 1.5 + e.a.y * 56;
    int steps = 1 + (int)f_max(dx, f_abs(dy));
    dx /= steps;
    dy /= steps;
    for (int i = 0; i <= steps; ++i, x += dx, y += dy) {
        if (x >= 0 && x < 64 && y >= 0 && y < 64) f->ink[(int)y] |= (u64)1 << (int)x;
    }
}

static int find_root(int *parent, int i) {
    while (parent[i] != i) {
        parent[i] = parent[parent[i]];
        i = parent[i];
    }
    return i;
}

/* Build the snapped endpoint multigraph. Splitting a stroke introduces a
 * degree-two vertex, leaving Euler characteristic and cycle rank unchanged.
 * Treat a crossing with no shared endpoint as two pen strokes. The graph is
 * auxiliary evidence since gaps can break connections. */
static void topology(Features *f, const Edge *e, int n) {
    int parent[2 * STROKES], degree[2 * STROKES];
    int vertex[2 * STROKES];
    GPoint p[2 * STROKES];
    int vertices = 0;
    for (int i = 0; i < 2 * n; ++i) {
        GPoint q = i % 2 ? e[i / 2].b : e[i / 2].a;
        int j = 0;
        while (j < vertices && distance2(q, p[j]) > 0.027 * 0.027) ++j;
        if (j == vertices) {
            p[j] = q;
            parent[j] = j;
            degree[j] = 0;
            ++vertices;
        }
        vertex[i] = j;
        ++degree[j];
    }
    int components = vertices;
    for (int i = 0; i < n; ++i) {
        int u = find_root(parent, vertex[2 * i]), v = find_root(parent, vertex[2 * i + 1]);
        if (u != v) {
            --components;
            parent[u] = v;
        }
    }
    for (int i = 0; i < vertices; ++i) {
        f->ends += degree[i] == 1;
        f->junctions += degree[i] >= 3;
    }
    f->euler = vertices - n;
    f->loops = components - f->euler;
}

/* Ink extents and length-weighted unsigned direction histogram. Linear
 * interpolation avoids hard bin boundaries for horizontal and vertical ink. */
static int describe(Features *f, Edge *e, int n, double left) {
    *f = (Features){.low = 1};
    for (int i = 0; i < n; ++i) {
        Edge *s = e + i;
        s->a.x -= left;
        s->b.x -= left;
        f->width = f_max(f->width, s->b.x);
        f->low = f_min(f->low, f_min(s->a.y, s->b.y));
        f->high = f_max(f->high, f_max(s->a.y, s->b.y));
        double dx = s->b.x - s->a.x, dy = s->b.y - s->a.y;
        double len = f_sqrt(dx * dx + dy * dy);
        if (len == 0) continue;
        raster(f, *s);
        double bin = f_atan2(dy, dx) * (8 / 3.14159265358979323846) + 8;
        int k = (int)bin;
        f->hist[k % 8] += len * (1 - (bin - k));
        f->hist[(k + 1) % 8] += len * (bin - k);
        f->length += len;
    }
    if (f->length <= 0) return 0;
    for (int k = 0; k < 8; ++k) f->hist[k] /= f->length;
    topology(f, e, n);
    return 1;
}

static Edge ordered(GPoint a, GPoint b) {
    if (b.x < a.x || (b.x == a.x && b.y < a.y)) return (Edge){b, a};
    return (Edge){a, b};
}

static bool glyph_add(int face, int c, const i16 strokes[][4], int n) {
    if (n < 1 || n > TEMPLATE) return false;
    Model *m = &bank[face][c];
    m->n = n;
    Edge edges[TEMPLATE];
    double left = INF;
    for (int i = 0; i < n; ++i) {
        for (int j = 0; j < 4; ++j)
            if (strokes[i][j] < 0 || strokes[i][j] > 64) return false;
        edges[i] = ordered((GPoint){strokes[i][0] / 40.0, strokes[i][1] / 40.0},
                           (GPoint){strokes[i][2] / 40.0, strokes[i][3] / 40.0});
        left = f_min(left, edges[i].a.x);
    }
    return describe(&m->f, edges, n, left);
}

/* Compile one face. Later tables override the base alphabet. The ledger face
 * is condensed and the sketch face is extended and slanted. */
static bool face_compile(int face) {
    static const GlyphSpec *const override[FACES] = {NULL, face_ledger, face_sketch};
    static const int override_n[FACES] = {0, COUNT(face_ledger), COUNT(face_sketch)};
    face_glyphs[face][' '].advance = 22;
    for (size_t g = 0; g < COUNT(face_plan); g++) {
        char c = face_plan[g].c;
        const char *spec = face_plan[g].paths;
        for (int k = 0; k < override_n[face]; k++)
            if (override[face][k].c == c) spec = override[face][k].paths;
        int points[2 * TEMPLATE + 16][3], count = 0, lo = 1 << 20, hi = -(1 << 20);
        bool lift = true;
        for (const char *s = spec; *s;) {
            if (*s == ' ') {
                s++;
                continue;
            }
            if (*s == '|') {
                lift = true;
                s++;
                continue;
            }
            int v[2];
            for (int k = 0; k < 2; k++) {
                bool neg = *s == '-';
                if (neg) s++;
                int value = 0;
                while ((unsigned)(*s - '0') < 10) value = value * 10 + (*s++ - '0');
                v[k] = neg ? -value : value;
                if (k == 0) s++; /* comma */
            }
            int x = v[0], y = v[1];
            if (face == 1) x = (int)f_rint(x * 0.86);
            else if (face == 2) x = (int)f_rint(x * 1.05 + y * 0.09);
            if (count == (int)COUNT(points)) return false;
            points[count][0] = x;
            points[count][1] = y;
            points[count++][2] = lift;
            lift = false;
            if (x < lo) lo = x;
            if (x > hi) hi = x;
        }
        FaceGlyph *out = &face_glyphs[face][(int)c];
        int left = 4 - lo, x = 0, y = 0;
        for (int i = 0; i < count; i++) {
            int a = points[i][0] + left, b = points[i][1];
            if (!points[i][2] && (a != x || b != y)) {
                if (out->n == TEMPLATE) return false;
                i16 *s = out->strokes[out->n++];
                s[0] = (i16)x, s[1] = (i16)y, s[2] = (i16)a, s[3] = (i16)b;
            }
            x = a;
            y = b;
        }
        out->advance = (i16)(hi + left + 4);
        if (!glyph_add(face, c, (const i16(*)[4])out->strokes, out->n)) return false;
    }
    return true;
}

static bool bank_init(void) {
    if (bank_ready) return true;
    memset(face_glyphs, 0, sizeof face_glyphs);
    memset(bank, 0, sizeof bank);
    for (int face = 0; face < FACES; face++)
        if (!face_compile(face)) return false;
    bank_ready = true;
    return true;
}

/* Exact symmetric chamfer for a Chebyshev distance transform on ink cells,
 * rejecting any distance above two cells. The distance of a point equals
 * the number of successive dilations that fail to cover it. Bit parallel
 * rows make both directed passes inexpensive. */
static inline u64 dilate(u64 x) { return x | (x << 1) | (x >> 1); }

/* Population count without a library call on targets that lack the instruction. */
static inline int pop(u64 x) {
    x -= x >> 1 & 0x5555555555555555ull;
    x = (x & 0x3333333333333333ull) + (x >> 2 & 0x3333333333333333ull);
    return (int)(((x + (x >> 4)) & 0x0f0f0f0f0f0f0f0full) * 0x0101010101010101ull >> 56);
}

static double chamfer(const u64 *a, const u64 *b) {
    int count = 0, cost = 0;
    for (int i = 1; i <= 57; ++i) {
        u64 mask = a[i] ^ b[i];
        count += pop(a[i]) + pop(b[i]);
        if (mask == 0) continue;
        cost += pop(mask);
        u64 aa = dilate(a[i - 1] | a[i] | a[i + 1]);
        u64 bb = dilate(b[i - 1] | b[i] | b[i + 1]);
        u64 miss_a = a[i] & ~bb, miss_b = b[i] & ~aa;
        if (miss_a | miss_b) {
            u64 a2 = dilate(dilate((i > 1 ? a[i - 2] : 0) | a[i + 2]) | aa);
            u64 b2 = dilate(dilate((i > 1 ? b[i - 2] : 0) | b[i + 2]) | bb);
            if ((miss_a & ~b2) || (miss_b & ~a2)) return INF;
            cost += pop(miss_a | miss_b);
        }
    }
    return count ? (double)cost / (56 * count) : INF;
}

static double glyph_match(const Features *a, const Model *m) {
    const Features *b = &m->f;
    double width_error = f_abs(a->width - b->width);
    if (width_error > 0.037 || f_abs(a->low - b->low) > 0.032 || f_abs(a->high - b->high) > 0.032)
        return INF;
    double length_error = f_abs(a->length / b->length - 1);
    if (length_error > 0.28) return INF;
    double hist = 0;
    for (int k = 0; k < 8; ++k) hist += f_abs(a->hist[k] - b->hist[k]);
    /* A 1-unit dot in a 40-unit cap can have large angular noise. */
    if (b->width < 0.125 && b->length < 0.40) hist *= 0.2;
    if (hist > 0.80) return INF;
    double d = chamfer(a->ink, b->ink);
    int graph = a->ends - b->ends, t;
    graph = graph < 0 ? -graph : graph;
    t = a->junctions - b->junctions, graph += t < 0 ? -t : t;
    t = a->euler - b->euler, graph += t < 0 ? -t : t;
    t = a->loops - b->loops, graph += t < 0 ? -t : t;
    return d + 0.1 * width_error + 0.012 * length_error + 0.005 * hist + 0.0006 * (graph > 5 ? 5 : graph);
}

static int edge_cmp(const void *va, const void *vb) {
    const Edge *a = va, *b = vb;
    if (a->a.x != b->a.x) return a->a.x < b->a.x ? -1 : 1;
    if (a->a.y != b->a.y) return a->a.y < b->a.y ? -1 : 1;
    if (a->b.x != b->b.x) return a->b.x < b->b.x ? -1 : 1;
    return (a->b.y > b->b.y) - (a->b.y < b->b.y);
}

typedef struct {
    int first, n;
    double left, right;
} Group;

/* Sweep the projected spans to find character and word boundaries.
 * A zero-length group records a space. One sort serves both directions. */
static int segment(Edge *e, int n, Group *groups, u8 *scratch) {
    int len = 0;
    double right = 0;
    sort_merge((u8 *)e, (size_t)n, sizeof *e, edge_cmp, scratch);
    for (int i = 0; i < n;) {
        double left = e[i].a.x;
        double gap = left - right;
        if (i && gap > 0.40) {
            if (gap < 0.55 || gap > 1.02 || len >= TEXT) return 0;
            groups[len++] = (Group){0};
        }
        int j = i + 1;
        right = e[i].b.x;
        while (j < n && e[j].a.x - right < 0.16) {
            right = f_max(right, e[j].b.x);
            ++j;
        }
        if (len >= TEXT || j - i > STROKES || right - left > 1.10) return 0;
        groups[len++] = (Group){i, j - i, left, right};
        i = j;
    }
    return len;
}

/* Try every supported face for this run, but require a single face for all
 * letters. A line is evidence only if every observed stroke is explained. */
static int read_run(const Edge *e, const Group *groups, int len, int reverse, char *result) {
    char words[FACES][TEXT + 1];
    int alive[FACES] = {1, 1, 1};
    Edge ink[STROKES];
    memset(words, 0, sizeof words);
    for (int k = 0; k < len; ++k) {
        Group g = groups[reverse ? len - 1 - k : k];
        if (!g.n) {
            for (int f = 0; f < FACES; ++f) words[f][k] = ' ';
            continue;
        }
        if (reverse) {
            for (int i = 0; i < g.n; ++i) {
                Edge z = e[g.first + i];
                ink[i] = (Edge){{g.right - z.b.x, 1 - z.b.y}, {g.right - z.a.x, 1 - z.a.y}};
            }
        } else memcpy(ink, e + g.first, (size_t)g.n * sizeof *ink);
        Features a;
        if (!describe(&a, ink, g.n, reverse ? 0 : g.left)) return 0;
        int any = 0;
        for (int f = 0; f < FACES; ++f) {
            if (!alive[f]) continue;
            double best = INF, second = INF;
            int chosen = 0;
            for (int c = 1; c < ASCII; ++c) {
                const Model *m = &bank[f][c];
                if (!m->n) continue;
                double score = glyph_match(&a, m);
                if (score < best) {
                    second = best;
                    best = score;
                    chosen = c;
                } else if (score < second) second = score;
            }
            if (best > 0.026 || second - best < 0.004) alive[f] = 0;
            else {
                words[f][k] = (char)chosen;
                any = 1;
            }
        }
        if (!any) return 0;
    }
    result[0] = 0;
    for (int f = 0; f < FACES; ++f) {
        if (alive[f]) {
            if (*result && !str_eq(words[f], result)) return 0;
            memcpy(result, words[f], (size_t)len + 1);
        }
    }
    return *result != 0;
}

/* Lines are x0,y0,x1,y1 in y-up PDF points. Returns the reading angle, or -1
 * on missing or conflicting evidence. Equivalent rotations of symmetric
 * glyphs use the first canonical angle. out holds TEXT + 1 bytes. */
static int glyph_decode(Arena *scratch, const double *p, int n, char *out) {
    if (n <= 0 || n > 16384) return -1;
    double minx = INF, miny = INF, maxx = -INF, maxy = -INF;
    for (int i = 0; i < 2 * n; ++i) {
        double x = p[2 * i], y = p[2 * i + 1];
        if (!f_finite(x) || !f_finite(y) || f_abs(x) > 1e9 || f_abs(y) > 1e9) return -1;
        minx = f_min(minx, x);
        miny = f_min(miny, y);
        maxx = f_max(maxx, x);
        maxy = f_max(maxy, y);
    }
    double total = 0;
    for (int i = 0; i < n; ++i) {
        double dx = p[4 * i + 2] - p[4 * i], dy = p[4 * i + 3] - p[4 * i + 1];
        if (dx == 0 && dy == 0) return -1;
        total += f_sqrt(dx * dx + dy * dy);
    }
    Edge *e = arena_alloc(scratch, 2 * (size_t)n * sizeof *e);
    Group *groups = arena_alloc(scratch, TEXT * sizeof *groups);
    if (!e || !groups) return -1;
    int angle = -1;
    for (int r = 0; r < 2; ++r) {
        double w = r % 2 ? maxy - miny : maxx - minx;
        double h = r % 2 ? maxx - minx : maxy - miny;
        if (h < 1e-6 || w > 384 * h) continue;
        /* In these faces a cap-spanning run narrower than 0.265 cap can
         * only be a single I or 1. Both have <1.3 caps of ink. */
        if (w < 0.265 * h && total > 1.65 * h) continue;
        for (int i = 0; i < n; ++i) {
            GPoint q[2];
            for (int j = 0; j < 2; ++j) {
                double x = p[4 * i + 2 * j], y = p[4 * i + 2 * j + 1];
                if (r) q[j] = (GPoint){(y - miny) / h, (maxx - x) / h};
                else q[j] = (GPoint){(x - minx) / h, (y - miny) / h};
            }
            e[i] = ordered(q[0], q[1]);
        }
        int len = segment(e, n, groups, (u8 *)(e + n));
        if (!len) continue;
        for (int reverse = 0; reverse < 2; ++reverse) {
            char trial[TEXT + 1];
            if (read_run(e, groups, len, reverse, trial)) {
                int rotation = 90 * r + 180 * reverse;
                if (angle >= 0 && !str_eq(out, trial)) return -1;
                if (angle < 0 || rotation < angle) angle = rotation;
                memcpy(out, trial, str_len(trial) + 1);
            }
        }
    }
    return angle;
}
