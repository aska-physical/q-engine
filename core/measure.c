/* measure.c: match architectural lettering to witnessed wall spans and a
 * graphic scale.
 *
 * A length is believed only when three things agree: the lettered value,
 * the paper distance between its witness lines, and the title scale. Paper
 * distance is counted in ticks of 1/10000 point; lengths stay exact. */

enum { TICKS = 10000, MAX_ZEROS = 64, MAX_DIMS = 1024 };

typedef struct {
    BBox bbox;
    const char *text;
    int len, angle;
    double cx, cy;
    Rat value;
    bool live;
} Label;

typedef struct { const char *text; int len, angle; BBox bbox; } Note;

typedef struct {
    Label title;
    Rat scale;
    Label *zeros;
    int nzeros;
    Label *dims;
    int ndims;
    Note *notes;
    int nnotes;
} Lettering;

typedef struct { i64 ticks; Rat value; } SpanQ;

typedef struct {
    const Label *label;
    double a, b, row, wall;
    bool overall;
} Record;

typedef struct {
    SpanQ *spans; /* overall first, then the parts */
    int nspans;
    Record *records;
    Rat *coords; /* cumulative model inches per level */
    int ncoords;
} Chain;

typedef struct {
    BBox bbox;
    double *points;
    Rat *values;
    int n;
    SpanQ *spans; /* overall first, then the parts */
} Graphic;

typedef struct { BBox box; const double *ink; int count; } TextRun;

static int run_cmp(const void *pa, const void *pb) {
    const TextRun *a = pa, *b = pb;
    const double *p = &a->box.x0, *q = &b->box.x0;
    for (int i = 0; i < 4; i++)
        if (p[i] != q[i]) return p[i] < q[i] ? -1 : 1;
    return 0;
}

static bool text_has(const char *s, int n, char c) {
    for (int i = 0; i < n; i++)
        if (s[i] == c) return true;
    return false;
}

static bool text_ends(const char *s, int n, const char *tail) {
    int m = (int)str_len(tail);
    return n >= m && mem_eq(s + n - m, tail, (size_t)m);
}

static bool same_box(BBox a, BBox b) {
    return a.x0 == b.x0 && a.y0 == b.y0 && a.x1 == b.x1 && a.y1 == b.y1;
}

/* Decode every run. Sort lettering into the title scale, zeros, dimensions
 * and notes. An undecoded run that still looks like text stops the sheet. */
static bool lettering(Ctx *c, TextRun *runs, int n, BBox page, Lettering *out) {
    *out = (Lettering){0};
    out->zeros = arena_alloc(&c->page, (MAX_ZEROS + 1) * sizeof(Label));
    out->dims = arena_alloc(&c->page, (MAX_DIMS + 2) * sizeof(Label));
    out->notes = arena_alloc(&c->page, ((size_t)n + 1) * sizeof(Note));
    if (!out->zeros || !out->dims || !out->notes) return reject(c, "out of memory");
    int scales = 0, zeros = 0, dims = 0;
    BBox last_scale = page;
    Arena scratch = {0};
    for (int i = 0; i < n; i++) {
        char word[TEXT + 1];
        BBox b = runs[i].box;
        arena_release(&scratch);
        int angle = glyph_decode(&scratch, runs[i].ink, runs[i].count, word);
        if (angle < 0) {
            double w = b.x1 - b.x0, h = b.y1 - b.y0;
            if (runs[i].count >= 9 && f_max(w, h) > 2 * f_min(w, h)) {
                arena_release(&scratch);
                return review(c, "unresolved text-like stroke cluster", b);
            }
            continue;
        }
        int len = (int)str_len(word);
        char *text = arena_alloc(&c->page, (size_t)len + 1);
        if (!text) {
            arena_release(&scratch);
            return reject(c, "out of memory");
        }
        memcpy(text, word, (size_t)len + 1);
        Label label = {b, text, len, angle, (b.x0 + b.x1) / 2, (b.y0 + b.y1) / 2, {{0}, {0}}, true};
        if ((len >= 5 && mem_eq(text, "SCALE", 5)) || text_has(text, len, '=') || text_has(text, len, ':')) {
            if (!parse_scale(text, (size_t)len, &label.value)) {
                arena_release(&scratch);
                return review(c, "invalid scale notation", b);
            }
            if (!scales++) {
                out->title = label;
                out->scale = label.value;
            }
            last_scale = b;
        } else if (len == 1 && text[0] == '0') {
            if (zeros < MAX_ZEROS + 1) out->zeros[zeros] = label;
            zeros += zeros <= MAX_ZEROS;
        } else if (text[0] >= '0' && text[0] <= '9' &&
                   (text_ends(text, len, "'") || text_ends(text, len, "\"") || text_ends(text, len, "FT") ||
                    text_ends(text, len, "IN") || text_ends(text, len, "M"))) {
            if (!parse_dimension(text, (size_t)len, &label.value)) {
                arena_release(&scratch);
                return review(c, "malformed dimension", b);
            }
            /* The reference keys dimensions by (bbox, text, angle). Runs are
             * sorted by bbox, so an equal key can only be a recent entry. */
            bool seen = false;
            for (int k = dims - 1; k >= 0 && k <= MAX_DIMS && same_box(out->dims[k].bbox, b) && !seen; k--)
                seen = out->dims[k].angle == angle && out->dims[k].len == len &&
                       mem_eq(out->dims[k].text, text, (size_t)len);
            if (!seen) {
                if (dims < MAX_DIMS + 1) out->dims[dims] = label;
                dims += dims <= MAX_DIMS;
            }
        } else
            out->notes[out->nnotes++] = (Note){text, len, angle, b};
    }
    arena_release(&scratch);
    if (scales != 1) return review(c, "missing or conflicting title scale", last_scale);
    if (zeros > MAX_ZEROS || dims > MAX_DIMS) return review(c, "ambiguous dimension set", page);
    out->nzeros = zeros;
    out->ndims = dims;
    return true;
}

static inline i64 tick(double v) { return (i64)f_rint(v * TICKS); }

/* Paper span a..b against an exact length at the title scale. */
static bool span_check(Ctx *c, double a, double b, const Rat *value, const Rat *scale, BBox region, SpanQ *out) {
    i64 ticks = tick(b) - tick(a);
    if (ticks > 0) {
        Rat k, model, paper, eps;
        q_set(&k, 72 * TICKS, 1);
        q_mul(&model, value, &k);
        q_set(&k, ticks, 1);
        q_mul(&paper, &k, scale);
        q_sub(&model, &model, &paper);
        model.num.neg = false;
        q_set(&k, 80, 1);
        q_mul(&eps, &k, scale);
        if (q_cmp(&model, &eps) <= 0) {
            if (out) {
                out->ticks = ticks;
                out->value = *value;
            }
            return true;
        }
    }
    return review(c, "dimension and title scale disagree", region);
}

/* First row whose offset is not below t. Rows are sorted by offset. */
static int rows_from(const Row *v, int n, double t) {
    int lo = 0, hi = n;
    while (lo < hi) {
        int mid = (lo + hi) / 2;
        if (v[mid].t < t) lo = mid + 1;
        else hi = mid;
    }
    return lo;
}

typedef struct { const Label *label; } LabelRef;

static int center_cmp(const void *pa, const void *pb) {
    const Label *a = ((const LabelRef *)pa)->label, *b = ((const LabelRef *)pb)->label;
    if (a->cx != b->cx) return a->cx < b->cx ? -1 : 1;
    return (a->cy > b->cy) - (a->cy < b->cy);
}

/* Find a horizontal bar with a zero and at least two marked cumulative lengths. */
static bool graphic(Ctx *c, const Plan *plan, Lettering *text, Graphic *out) {
    const Rat *scale = &text->scale;
    int matches = 0, nbest = 0;
    const Label *zero = NULL;
    LabelRef *best = NULL;
    double t = 0, a = 0, b = 0;
    LabelRef *labels = arena_alloc(&c->tmp, ((size_t)text->ndims + 1) * sizeof *labels);
    if (!labels) return reject(c, "out of memory");
    for (int z = 0; z < text->nzeros; z++) {
        const Label *zl = &text->zeros[z];
        double start = zl->cx, y = zl->cy;
        int n = 0;
        for (int i = 0; i < text->ndims; i++) {
            const Label *p = &text->dims[i];
            if (p->cx > start && f_abs(p->cy - y) < 0.25 && p->angle % 180 == 0) labels[n++].label = p;
        }
        if (n < 2) continue;
        Mark mark = arena_mark(&c->tmp);
        if (!sort_stable(&c->tmp, labels, (size_t)n, sizeof *labels, center_cmp)) return reject(c, "out of memory");
        arena_rewind(&c->tmp, mark);
        double end = labels[n - 1].label->cx;
        const Row *rows = plan->axis[0];
        int count = plan->naxis[0];
        for (int side = 0; side < 2; side++) {
            double lo = side ? y + 5 : y - 40, hi = side ? y + 40 : y - 5;
            for (int i = rows_from(rows, count, lo - 0.01); i < count && rows[i].t <= hi + 0.01; i++) {
                double d = f_abs(rows[i].t - y);
                if (5 < d && d < 40 && f_abs(rows[i].a - start) < 0.25 && f_abs(rows[i].b - end) < 0.25) {
                    if (!matches++) {
                        zero = zl;
                        t = rows[i].t;
                        a = rows[i].a;
                        b = rows[i].b;
                        nbest = n;
                        best = arena_alloc(&c->tmp, (size_t)n * sizeof *best);
                        if (!best) return reject(c, "out of memory");
                        memcpy(best, labels, (size_t)n * sizeof *best);
                    }
                }
            }
        }
    }
    if (matches != 1)
        return review(c, "missing or ambiguous graphic scale", text->nzeros ? text->zeros[0].bbox : text->title.bbox);
    BBox region = mkbox(0, a, t, b, zero->cy, 8);
    int n = nbest + 1;
    out->bbox = region;
    out->n = n;
    out->points = arena_alloc(&c->page, (size_t)n * sizeof(double));
    out->values = arena_alloc(&c->page, (size_t)n * sizeof(Rat));
    out->spans = arena_alloc(&c->page, (size_t)n * sizeof(SpanQ));
    if (!out->points || !out->values || !out->spans) return reject(c, "out of memory");
    const Row *posts = plan->axis[1];
    int nposts = plan->naxis[1];
    for (int k = 0; k < n; k++) {
        const Label *label = k ? best[k - 1].label : zero;
        double x = label->cx, found = 0;
        int ticks = 0;
        for (int i = rows_from(posts, nposts, x - 0.26); i < nposts && posts[i].t <= x + 0.26; i++)
            if (f_abs(x - posts[i].t) < 0.25 && posts[i].a < t - 1 && posts[i].b > t + 1) {
                found = posts[i].t;
                ticks++;
            }
        if (ticks != 1) return review(c, "missing graphic scale tick", label->bbox);
        out->points[k] = found;
    }
    if (f_max(f_abs(out->points[0] - a), f_abs(out->points[n - 1] - b)) > ALIGN)
        return review(c, "graphic scale endpoint mismatch", region);
    q_set(&out->values[0], 0, 1);
    for (int k = 1; k < n; k++) {
        Label *label = (Label *)best[k - 1].label;
        out->values[k] = label->value;
        label->live = false;
    }
    if (!span_check(c, a, b, &out->values[n - 1], scale, region, &out->spans[0])) return false;
    for (int k = 1; k < n; k++) {
        Rat step;
        q_sub(&step, &out->values[k], &out->values[k - 1]);
        if (!span_check(c, out->points[k - 1], out->points[k], &step, scale, region, &out->spans[k])) return false;
    }
    return true;
}

typedef struct { i64 x, y; } Centi;

static int centi_cmp(const void *pa, const void *pb) {
    const Centi *a = pa, *b = pb;
    if (a->x != b->x) return a->x < b->x ? -1 : 1;
    return (a->y > b->y) - (a->y < b->y);
}

/* A slash tick through the point, or a mirrored pair of arrow barbs at it. */
static bool marked(Ctx *c, const Plan *plan, int axis, double a, double b) {
    Mark mark = arena_mark(&c->tmp);
    Stroke *s;
    int n = around(c, plan, axis, a - 7, b - 7, a + 7, b + 7, &s), count = 0;
    Centi *arrows = n > 0 ? arena_alloc(&c->tmp, 2 * (size_t)n * sizeof *arrows) : NULL;
    bool found = false;
    for (int i = 0; arrows && i < n && !found; i++) {
        double x = s[i].x, y = s[i].y, u = s[i].u, v = s[i].v;
        double dx = f_abs(x - u), dy = f_abs(y - v);
        if (f_min(dx, dy) < 0.7 || f_max(dx, dy) > 12) continue;
        if (f_abs(x + u - 2 * a) < 0.12 && f_abs(y + v - 2 * b) < 0.12) found = true;
        if (f_abs(x - a) + f_abs(y - b) < 0.08) arrows[count++] = (Centi){f_centi(u - a), f_centi(v - b)};
        if (f_abs(u - a) + f_abs(v - b) < 0.08) arrows[count++] = (Centi){f_centi(x - a), f_centi(y - b)};
    }
    if (!found && count && sort_stable(&c->tmp, arrows, (size_t)count, sizeof *arrows, centi_cmp))
        for (int i = 0; i < count && !found; i++) {
            Centi want = {arrows[i].x, -arrows[i].y};
            int lo = 0, hi = count;
            while (lo < hi) {
                int mid = (lo + hi) / 2;
                if (centi_cmp(&arrows[mid], &want) < 0) lo = mid + 1;
                else hi = mid;
            }
            found = lo < count && !centi_cmp(&arrows[lo], &want);
        }
    arena_rewind(&c->tmp, mark);
    return found;
}

typedef struct { int i, j; } Link;

static int link_cmp(const void *pa, const void *pb) {
    const Link *a = pa, *b = pb;
    if (a->i != b->i) return a->i < b->i ? -1 : 1;
    return (a->j > b->j) - (a->j < b->j);
}

typedef struct {
    double near, far, wall;
    double *witness;
} DimRows;

/* The two dimension rows outside one side of the plan, and the witness line
 * that carries each wall level out to them. */
static bool dimension_rows(Ctx *c, const Plan *plan, int axis, DimRows *out) {
    const double *levels = plan->levels[axis], *other = plan->levels[1 - axis];
    int n = plan->nlevels[axis], m = plan->nlevels[1 - axis];
    const Row *rows = plan->axis[axis];
    int count = plan->naxis[axis];
    Link *links = arena_alloc(&c->tmp, ((size_t)count + 1) * sizeof *links);
    if (!links) return reject(c, "out of memory");
    /* Rows are sorted by offset, so each distinct offset is one contiguous group. */
    double first = 0, last = 0;
    int groups = 0, split = 0, nlinks = 0;
    for (int k = 0; k < count; k++) {
        double t = rows[k].t;
        if (other[0] <= t && t <= other[m - 1]) continue;
        int i = closest(c, levels, n, rows[k].a, ALIGN);
        if (i == -2) return false;
        int j = closest(c, levels, n, rows[k].b, ALIGN);
        if (j == -2) return false;
        if (i < 0 || j < 0 || i >= j) continue;
        if (!groups || t != last) {
            if (!groups) first = t;
            if (groups == 1) split = nlinks;
            last = t;
            groups++;
        }
        if (groups <= 2) links[nlinks++] = (Link){i, j};
    }
    if (groups != 2)
        return review(c, "expected subdivision and overall dimension rows",
                      mkbox(axis, levels[0], groups ? first : other[0], levels[n - 1],
                            groups ? last : other[m - 1], 20));
    double lo = first, hi = last, wall, near, far;
    int edge;
    Link *nl, *fl;
    int nn, nf;
    if (hi < other[0]) {
        wall = other[0], near = hi, far = lo, edge = 0;
        nl = links + split, nn = nlinks - split, fl = links, nf = split;
    } else if (lo > other[m - 1]) {
        wall = other[m - 1], near = lo, far = hi, edge = m - 1;
        nl = links, nn = split, fl = links + split, nf = nlinks - split;
    } else
        return review(c, "dimension rows on incompatible sides", plan->bbox);
    if (!sort_stable(&c->tmp, nl, (size_t)nn, sizeof *nl, link_cmp)) return reject(c, "out of memory");
    bool parts = nn == n - 1, whole = nn == 1 && nl[0].i == 0 && nl[0].j == n - 1;
    for (int k = 0; k < nn && parts; k++) parts = nl[k].i == k && nl[k].j == k + 1;
    if (!(parts || whole) || nf != 1 || fl[0].i != 0 || fl[0].j != n - 1)
        return review(c, "gapped or ambiguous dimension baseline", mkbox(axis, levels[0], near, levels[n - 1], far, 4));
    out->witness = arena_alloc(&c->page, (size_t)n * sizeof(double));
    if (!out->witness) return reject(c, "out of memory");
    const Row *posts = plan->axis[1 - axis];
    int nposts = plan->naxis[1 - axis];
    /* Every witness must reach the measured level at a perpendicular wall end. */
    for (int i = 0; i < n; i++) {
        double s = levels[i], t = i == 0 || i == n - 1 ? far : near;
        BBox region = mkbox(axis, s, wall, s, t, 4);
        bool anchored = false;
        for (int k = 0; k < plan->nwalls && !anchored; k++) {
            const int *w = &plan->walls[k].x;
            anchored = w[axis] == i && w[axis + 2] == i && (w[1 - axis] == edge || w[3 - axis] == edge);
        }
        if (!anchored) return review(c, "witness lacks a perpendicular wall", region);
        int found = 0;
        double at = 0;
        for (int k = rows_from(posts, nposts, s - 2 * ALIGN); k < nposts && posts[k].t <= s + 2 * ALIGN; k++) {
            double p = posts[k].t, a = posts[k].a, b = posts[k].b;
            if (f_abs(p - s) <= ALIGN && a <= f_min(t, wall) + 6 && b >= f_max(t, wall) - 6 &&
                f_min(f_abs(a - wall), f_abs(b - wall)) <= 6 && a <= t && t <= b) {
                at = p;
                found++;
            }
        }
        if (found != 1) return review(c, "missing or ambiguous witness", region);
        out->witness[i] = at;
        if (!marked(c, plan, axis, s, near) || (t == far && !marked(c, plan, axis, s, far)))
            return review(c, "missing dimension tick or arrow", region);
    }
    out->near = near;
    out->far = far;
    out->wall = wall;
    return true;
}

/* Read one side's overall and subdivision dimensions into exact stations. */
static bool chain(Ctx *c, const Plan *plan, int axis, Lettering *text, Chain *out) {
    const Rat *scale = &text->scale;
    DimRows rows;
    if (!dimension_rows(c, plan, axis, &rows)) return false;
    int n = plan->nlevels[axis];
    const double *w = rows.witness, *t = plan->levels[axis];
    out->nspans = n;
    out->ncoords = n;
    out->spans = arena_alloc(&c->page, (size_t)n * sizeof(SpanQ));
    out->records = arena_alloc(&c->page, (size_t)n * sizeof(Record));
    out->coords = arena_alloc(&c->page, (size_t)n * sizeof(Rat));
    if (!out->spans || !out->records || !out->coords) return reject(c, "out of memory");
    for (int k = 0; k < n; k++) {
        double a = k ? w[k - 1] : w[0], b = k ? w[k] : w[n - 1];
        double row = k ? rows.near : rows.far;
        BBox region = mkbox(axis, a, row, b, row, 24);
        Label *label = NULL;
        int options = 0;
        for (int i = 0; i < text->ndims; i++) {
            Label *p = &text->dims[i];
            if (!p->live) continue;
            double along = axis ? p->cy : p->cx, normal = axis ? p->cx : p->cy;
            if (p->angle % 180 == 90 * axis && f_abs(along - (a + b) / 2) < f_min(8, (b - a) * 0.08) &&
                f_abs(normal - row) < f_min(25, f_abs(rows.near - rows.far) * 0.61)) {
                label = p;
                options++;
            }
        }
        if (options != 1) return review(c, "unreadable, misplaced or ambiguous dimension", region);
        label->live = false;
        if (!span_check(c, a, b, &label->value, scale, label->bbox, &out->spans[k])) return false;
        if (!span_check(c, k ? t[k - 1] : t[0], k ? t[k] : t[n - 1], &label->value, scale, label->bbox, NULL))
            return false;
        out->records[k] = (Record){label, a, b, row, rows.wall, k == 0};
    }
    q_set(&out->coords[0], 0, 1);
    for (int k = 1; k < n; k++) q_add(&out->coords[k], &out->coords[k - 1], &out->spans[k].value);
    if (!q_eq(&out->coords[n - 1], &out->spans[0].value))
        return review(c, "overall does not equal exact sum of parts", out->records[0].label->bbox);
    for (int k = 1; k < n; k++)
        if (!span_check(c, w[0], w[k], &out->coords[k], scale, plan->bbox, NULL)) return false;
    return true;
}
