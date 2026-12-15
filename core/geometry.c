/* geometry.c: orthogonal walls and opening evidence in unrotated paper points.
 *
 * Heavy strokes are wall rails and must pair into double walls. Each wall
 * centerline becomes a grid level. A break in a wall is accepted only as a
 * door, with a leaf and a continuous quarter swing, or as a window, with
 * glazing and jambs. Anything else stops the sheet with its region. */

/* Only wall rails can use the wider snap. Measurement anchors are stricter. */
static const double SNAP = 0.085, ALIGN = 0.008;

typedef struct { double x0, y0, x1, y1; } BBox;

typedef struct {
    Arena page, tmp;
    const char *stage, *reason;
    bool boxed;
    BBox box;
} Ctx;

/* Stop with a region for the reviewer. */
static bool review(Ctx *c, const char *reason, BBox box) {
    if (!c->reason) {
        c->reason = reason;
        c->boxed = true;
        c->box = box;
    }
    return false;
}

/* Stop without a specific region. The caller's current region applies. */
static bool reject(Ctx *c, const char *reason) {
    if (!c->reason) c->reason = reason;
    return false;
}

static BBox mkbox(int axis, double a, double b, double c, double d, double pad) {
    double lo1 = (c < a ? c : a) - pad, lo2 = (d < b ? d : b) - pad;
    double hi1 = (c > a ? c : a) + pad, hi2 = (d > b ? d : b) + pad;
    return axis ? (BBox){lo2, lo1, hi2, hi1} : (BBox){lo1, lo2, hi1, hi2};
}

typedef struct { double t, a, b; } Row;
typedef struct { double a, b; } Span;
typedef struct {
    double t, h;
    Span *spans;
    int n;
} WallRow;
typedef struct { int x, y, u, v; } Wall;
typedef struct { bool door; BBox bbox; } Opening;
typedef struct { double x, y, u, v; } Stroke;

typedef struct {
    int i, j, start, count;
} GridCell;

typedef struct {
    Row *axis[2];
    int naxis[2];
    GridCell *cells;
    int cell_mask;
    Stroke *strokes;
    WallRow *pairs[2];
    int npairs[2];
    double *levels[2];
    int nlevels[2];
    BBox bbox;
    Wall *walls;
    int nwalls;
    Opening *openings;
    int nopenings;
} Plan;

static int bisect_left(const double *v, int n, double x) {
    int lo = 0, hi = n;
    while (lo < hi) {
        int mid = (lo + hi) / 2;
        if (v[mid] < x) lo = mid + 1;
        else hi = mid;
    }
    return lo;
}

/* Index of the single level within tol of p, -1 if none, -2 after refusing
 * a coordinate that two levels could claim. */
static int closest(Ctx *c, const double *values, int n, double p, double tol) {
    int i = bisect_left(values, n, p - tol);
    if (i == n || f_abs(values[i] - p) > tol) return -1;
    if (i + 1 < n && f_abs(values[i + 1] - p) <= tol) {
        reject(c, "ambiguous coordinate snap");
        return -2;
    }
    return i;
}

static int row_cmp(const void *pa, const void *pb) {
    const Row *a = pa, *b = pb;
    if (a->t != b->t) return a->t < b->t ? -1 : 1;
    if (a->a != b->a) return a->a < b->a ? -1 : 1;
    return (a->b > b->b) - (a->b < b->b);
}

static int span_cmp(const void *pa, const void *pb) {
    const Span *a = pa, *b = pb;
    if (a->a != b->a) return a->a < b->a ? -1 : 1;
    return (a->b > b->b) - (a->b < b->b);
}

/* Sort and merge intervals that touch within the rail snap, in place. */
static int span_union(Ctx *c, Span *v, int n) {
    if (!sort_stable(&c->tmp, v, (size_t)n, sizeof *v, span_cmp)) return -1;
    int m = 0;
    for (int i = 0; i < n; i++) {
        if (m && v[i].a <= v[m - 1].b + SNAP) v[m - 1].b = v[i].b > v[m - 1].b ? v[i].b : v[m - 1].b;
        else v[m++] = v[i];
    }
    return m;
}

/* Pair consecutive rail rows into double walls. */
static bool pair_rails(Ctx *c, Plan *plan, Row *rails, int n, int axis) {
    if (!sort_stable(&c->tmp, rails, (size_t)n, sizeof *rails, row_cmp)) return reject(c, "out of memory");
    int rows = 0;
    int *first = arena_alloc(&c->tmp, ((size_t)n + 2) * sizeof *first);
    Span *spans = arena_alloc(&c->tmp, ((size_t)n + 1) * sizeof *spans);
    if (!first || !spans) return reject(c, "out of memory");
    for (int i = 0; i < n; i++) {
        if (!rows || rails[i].t - rails[first[rows - 1]].t > ALIGN) first[rows++] = i;
        spans[i] = (Span){rails[i].a, rails[i].b};
    }
    first[rows] = n;
    if (rows < 4 || rows % 2) return reject(c, "incomplete wall rail pairs");
    WallRow *out = arena_alloc(&c->page, (size_t)(rows / 2) * sizeof *out);
    if (!out) return reject(c, "out of memory");
    for (int r = 0; r < rows; r += 2) {
        double lo_t = rails[first[r]].t, hi_t = rails[first[r + 1]].t;
        Span *lower = spans + first[r], *upper = spans + first[r + 1];
        int nl = span_union(c, lower, first[r + 1] - first[r]);
        int nu = span_union(c, upper, first[r + 2] - first[r + 1]);
        if (nl < 0 || nu < 0) return reject(c, "out of memory");
        BBox region = mkbox(axis, f_min(lower[0].a, upper[0].a), lo_t, f_max(lower[nl - 1].b, upper[nu - 1].b),
                            hi_t, 0);
        if (!(1 <= hi_t - lo_t && hi_t - lo_t <= 30) || nl != nu) return review(c, "inconsistent double wall", region);
        Span *merged = arena_alloc(&c->page, (size_t)nl * sizeof *merged);
        if (!merged) return reject(c, "out of memory");
        for (int k = 0; k < nl; k++) {
            double a = lower[k].a, b = lower[k].b, s = upper[k].a, t = upper[k].b;
            if (f_max(f_abs(a - s), f_abs(b - t)) > SNAP)
                return review(c, "unpaired wall endpoint", mkbox(axis, f_min(a, s), lo_t, f_max(b, t), hi_t, 0));
            merged[k] = (Span){(a + s) / 2, (b + t) / 2};
        }
        out[r / 2] = (WallRow){(lo_t + hi_t) / 2, (hi_t - lo_t) / 2, merged, nl};
    }
    plan->pairs[axis] = out;
    plan->npairs[axis] = rows / 2;
    return true;
}

static inline u32 grid_hash(int i, int j) {
    u32 h = (u32)i * 0x9e3779b1u ^ (u32)j * 0x85ebca6bu;
    return h ^ h >> 15;
}

static GridCell *grid_find(const Plan *plan, int i, int j) {
    for (u32 k = grid_hash(i, j) & (u32)plan->cell_mask;; k = (k + 1) & (u32)plan->cell_mask) {
        GridCell *cell = &plan->cells[k];
        if (!cell->count && cell->start < 0) return cell;
        if (cell->i == i && cell->j == j) return cell;
    }
}

/* Strokes whose midpoint cell meets the box, oriented along the axis. */
static int around(Ctx *c, const Plan *plan, int axis, double a, double b, double d, double e, Stroke **out) {
    BBox q = mkbox(axis, a, b, d, e, 0);
    int i0 = (int)f_floordiv(q.x0, 24), i1 = (int)f_floordiv(q.x1, 24);
    int j0 = (int)f_floordiv(q.y0, 24), j1 = (int)f_floordiv(q.y1, 24);
    if ((i64)(i1 - i0 + 1) * (j1 - j0 + 1) > 1 << 16) return -1;
    int total = 0;
    for (int i = i0; i <= i1; i++)
        for (int j = j0; j <= j1; j++) total += grid_find(plan, i, j)->count;
    Stroke *list = arena_alloc(&c->tmp, ((size_t)total + 1) * sizeof *list);
    if (!list) return -1;
    int n = 0;
    for (int i = i0; i <= i1; i++)
        for (int j = j0; j <= j1; j++) {
            GridCell *cell = grid_find(plan, i, j);
            for (int k = 0; k < cell->count; k++) {
                Stroke s = plan->strokes[cell->start + k];
                list[n++] = axis ? (Stroke){s.y, s.x, s.v, s.u} : s;
            }
        }
    *out = list;
    return n;
}

typedef struct { double k0, x0, k1, x1; } Arc;

static int arc_cmp(const void *pa, const void *pb) {
    const double *a = pa, *b = pb;
    for (int i = 0; i < 4; i++)
        if (a[i] != b[i]) return a[i] < b[i] ? -1 : 1;
    return 0;
}

/* A bridge requires a leaf plus a quarter swing, or glazing plus jambs. */
static bool opening_at(Ctx *ctx, Plan *plan, int axis, double a, double b, double c, double h, Opening *out) {
    double w = b - a;
    BBox region = mkbox(axis, a, c - h, b, c + h, 0);
    if (!(10 < w && w < 138)) return review(ctx, "unsupported wall break", region);
    Stroke *strokes;
    int n = around(ctx, plan, axis, a - 2, c - w - 2, b + 2, c + w + 2, &strokes);
    if (n < 0) return reject(ctx, "out of memory");
    double panes[4];
    int npanes = 0, jambs = 0, leaves = 0;
    for (int i = 0; i < n; i++) {
        double x = strokes[i].x, y = strokes[i].y, u = strokes[i].u, v = strokes[i].v;
        if (f_abs(y - v) < ALIGN && f_abs(y - c) < h && f_abs((u < x ? u : x) - a) < SNAP &&
            f_abs((u > x ? u : x) - b) < SNAP) {
            if (npanes < 4) panes[npanes] = y;
            npanes++;
        }
        if (f_abs(x - u) > ALIGN) continue;
        for (int side = 0; side < 2; side++) {
            double at = side ? b : a;
            if (f_abs(at - x) > SNAP) continue;
            if (f_abs((v < y ? v : y) - (c - h)) < SNAP && f_abs((v > y ? v : y) - (c + h)) < SNAP)
                jambs |= 1 << side;
            if (f_min(f_abs(y - c), f_abs(v - c)) < SNAP && f_abs(f_abs(y - v) - w) < 2 * SNAP)
                leaves |= 1 << (2 * side + (y + v > 2 * c ? 1 : 0));
        }
    }
    if (npanes == 3 && jambs == 3 && !leaves) {
        sort_insert((u8 *)panes, 3, sizeof *panes, cmp_f64, (u8 *)&panes[3]);
        double lo = panes[0], mid = panes[1], hi = panes[2];
        if (lo < c - 0.25 * h && hi > c + 0.25 * h && f_abs(mid - c) < SNAP && f_abs(lo + hi - 2 * c) < SNAP) {
            *out = (Opening){false, region};
            return true;
        }
    }
    if (leaves && !(leaves & (leaves - 1)) && !npanes && !jambs) {
        int bit = __builtin_ctz((unsigned)leaves);
        double hinge = bit >= 2 ? b : a, sign = bit & 1 ? 1 : -1;
        double opposite = hinge == a ? b : a;
        BBox swing = mkbox(axis, a, c, b, c + sign * w, 0);
        /* Check a continuous chain on a single radius, not just the leaf. */
        Arc *arcs = arena_alloc(&ctx->tmp, ((size_t)n + 1) * sizeof *arcs);
        if (!arcs) return reject(ctx, "out of memory");
        int narcs = 0;
        for (int i = 0; i < n; i++) {
            double x = strokes[i].x, y = strokes[i].y, u = strokes[i].u, v = strokes[i].v;
            if ((u < x ? u : x) < a - SNAP || (u > x ? u : x) > b + SNAP ||
                f_min(sign * (y - c), sign * (v - c)) < -SNAP)
                continue;
            if (f_abs(f_hypot(x - hinge, y - c) - w) < 0.16 && f_abs(f_hypot(u - hinge, v - c) - w) < 0.16 &&
                f_hypot(u - x, v - y) < w * 0.35) {
                double k0 = sign * (y - c), k1 = sign * (v - c);
                bool swap = k1 < k0 || (k1 == k0 && u < x);
                arcs[narcs++] = swap ? (Arc){k1, u, k0, x} : (Arc){k0, x, k1, u};
            }
        }
        if (!sort_stable(&ctx->tmp, arcs, (size_t)narcs, sizeof *arcs, arc_cmp)) return reject(ctx, "out of memory");
        double last0 = 0, last1 = opposite;
        for (int i = 0; i < narcs; i++) {
            if (f_hypot(arcs[i].k0 - last0, arcs[i].x0 - last1) > 0.16) return review(ctx, "broken door arc", swing);
            last0 = arcs[i].k1;
            last1 = arcs[i].x1;
        }
        if (narcs >= 5 && f_hypot(last0 - w, last1 - hinge) < 0.16) {
            *out = (Opening){true, swing};
            return true;
        }
    }
    return review(ctx, "unresolved opening", region);
}

static bool opening(Ctx *ctx, Plan *plan, int axis, double a, double b, double c, double h, Opening *out) {
    Mark mark = arena_mark(&ctx->tmp);
    bool ok = opening_at(ctx, plan, axis, a, b, c, h, out);
    arena_rewind(&ctx->tmp, mark);
    return ok;
}

static bool reconstruct(Ctx *c, Plan *plan) {
    size_t cap = 0;
    for (int axis = 0; axis < 2; axis++)
        for (int j = 0; j < plan->npairs[axis]; j++) cap += (size_t)plan->pairs[axis][j].n;
    plan->walls = arena_alloc(&c->page, (cap + 1) * sizeof *plan->walls);
    plan->openings = arena_alloc(&c->page, (cap + 1) * sizeof *plan->openings);
    if (!plan->walls || !plan->openings) return reject(c, "out of memory");
    for (int axis = 0; axis < 2; axis++) {
        const double *levels = plan->levels[axis];
        int nlevels = plan->nlevels[axis];
        for (int j = 0; j < plan->npairs[axis]; j++) {
            WallRow *row = &plan->pairs[axis][j];
            double t = row->t, h = row->h;
            int start = closest(c, levels, nlevels, row->spans[0].a, SNAP);
            if (start == -2) return false;
            if (start < 0)
                return review(c, "wall starts off-grid", mkbox(axis, row->spans[0].a, t, row->spans[0].b, t, h));
            for (int k = 0; k < row->n; k++) {
                double a = row->spans[k].a, b = row->spans[k].b;
                int end = closest(c, levels, nlevels, b, SNAP);
                if (end == -2) return false;
                if (end < 0 && k + 1 < row->n) {
                    double next_a = row->spans[k + 1].a;
                    int anchored = closest(c, levels, nlevels, next_a, SNAP);
                    if (anchored == -2) return false;
                    if (anchored >= 0 || bisect_left(levels, nlevels, b) != bisect_left(levels, nlevels, next_a))
                        return review(c, "opening crosses a wall axis", mkbox(axis, b, t, next_a, t, h));
                    if (!opening(c, plan, axis, b, next_a, t, h, &plan->openings[plan->nopenings])) return false;
                    plan->nopenings++;
                    continue;
                }
                if (end < 0 || end <= start) return review(c, "unanchored wall", mkbox(axis, a, t, b, t, h));
                plan->walls[plan->nwalls++] = axis ? (Wall){j, start, j, end} : (Wall){start, j, end, j};
                if (k + 1 < row->n) {
                    start = closest(c, levels, nlevels, row->spans[k + 1].a, SNAP);
                    if (start == -2) return false;
                    if (start < 0)
                        return review(c, "unanchored wall gap", mkbox(axis, b, t, row->spans[k + 1].a, t, h));
                }
            }
        }
    }
    return true;
}

/* Bucket short detail strokes and keep both axis projections. */
static bool plan_build(Ctx *c, Plan *plan, const Segment *lines, int n, double weight) {
    *plan = (Plan){0};
    Row *rail[2];
    int nrail[2] = {0, 0}, kept = 0;
    for (int k = 0; k < 2; k++) {
        rail[k] = arena_alloc(&c->tmp, ((size_t)n + 1) * sizeof(Row));
        plan->axis[k] = arena_alloc(&c->page, ((size_t)n + 1) * sizeof(Row));
        if (!rail[k] || !plan->axis[k]) return reject(c, "out of memory");
    }
    int cap = 16;
    while (cap < 2 * n + 2) cap *= 2;
    plan->cells = arena_alloc(&c->page, (size_t)cap * sizeof *plan->cells);
    plan->strokes = arena_alloc(&c->page, ((size_t)n + 1) * sizeof *plan->strokes);
    int *owner = arena_alloc(&c->tmp, ((size_t)n + 1) * sizeof *owner);
    int *index = arena_alloc(&c->tmp, ((size_t)n + 1) * sizeof *index);
    if (!plan->cells || !plan->strokes || !owner || !index) return reject(c, "out of memory");
    plan->cell_mask = cap - 1;
    for (int k = 0; k < cap; k++) plan->cells[k] = (GridCell){0, 0, -1, 0};
    for (int i = 0; i < n; i++) {
        double x = lines[i].x0, y = lines[i].y0, u = lines[i].x1, v = lines[i].y1, w = lines[i].w;
        double dx = f_abs(x - u), dy = f_abs(y - v);
        int vertical = dy > dx;
        double a = vertical ? y : x, cc = vertical ? x : y, b = vertical ? v : u, d = vertical ? u : v;
        double lo = dx < dy ? dx : dy, hi = dx > dy ? dx : dy;
        Row row = {(cc + d) / 2, b < a ? b : a, b > a ? b : a};
        if (w >= weight) {
            if (lo > ALIGN || hi < 1) return review(c, "unsupported heavy stroke", mkbox(0, x, y, u, v, w));
            rail[vertical][nrail[vertical]++] = row;
        } else {
            if (lo <= 0.0005 && hi > 6) plan->axis[vertical][plan->naxis[vertical]++] = row;
            if (hi <= 140) {
                int ci = (int)f_floordiv(x + u, 48), cj = (int)f_floordiv(y + v, 48);
                GridCell *cell = grid_find(plan, ci, cj);
                if (cell->start < 0) *cell = (GridCell){ci, cj, 0, 0};
                cell->count++;
                owner[kept] = (int)(cell - plan->cells);
                index[kept++] = i;
            }
        }
    }
    int total = 0;
    for (int k = 0; k < cap; k++)
        if (plan->cells[k].count) {
            plan->cells[k].start = total;
            total += plan->cells[k].count;
            plan->cells[k].count = 0;
        }
    for (int k = 0; k < kept; k++) {
        GridCell *cell = &plan->cells[owner[k]];
        const Segment *s = &lines[index[k]];
        plan->strokes[cell->start + cell->count++] = (Stroke){s->x0, s->y0, s->x1, s->y1};
    }
    /* Thin axis rows are only ever searched by offset, so keep them sorted. */
    for (int k = 0; k < 2; k++)
        if (!sort_stable(&c->tmp, plan->axis[k], (size_t)plan->naxis[k], sizeof(Row), row_cmp))
            return reject(c, "out of memory");
    for (int k = 0; k < 2; k++)
        if (!pair_rails(c, plan, rail[k], nrail[k], k)) return false;
    for (int k = 0; k < 2; k++) {
        int m = plan->npairs[1 - k];
        plan->levels[k] = arena_alloc(&c->page, (size_t)m * sizeof(double));
        if (!plan->levels[k]) return reject(c, "out of memory");
        for (int i = 0; i < m; i++) plan->levels[k][i] = plan->pairs[1 - k][i].t;
        plan->nlevels[k] = m;
    }
    double gap = INF;
    for (int k = 0; k < 2; k++)
        for (int i = 1; i < plan->nlevels[k]; i++) gap = f_min(gap, plan->levels[k][i] - plan->levels[k][i - 1]);
    if (plan->nlevels[0] > 256 || plan->nlevels[1] > 256 || gap < 8) return reject(c, "ambiguous wall grid");
    const double *xs = plan->levels[0], *ys = plan->levels[1];
    plan->bbox = (BBox){xs[0], ys[0], xs[plan->nlevels[0] - 1], ys[plan->nlevels[1] - 1]};
    return reconstruct(c, plan);
}
