/* planar.c: exact orthogonal wall arrangements, with independent chamber
 * verification.
 *
 * Every wall already sits on a surveyed level, so the arrangement is solved
 * on the level grid: at most 256 by 256 stations whose exact positions live
 * in two tables of lattice integers. Nothing is joined by tolerance, rounded
 * or gap-filled here. Rooms are traced as cycles that keep the room on the
 * left; a second, unrelated sweep floods the open space in vertical slabs
 * and must arrive at the same rooms, areas and perimeters. */

enum { EAST, NORTH, WEST, SOUTH, MAX_EDGES = 100000 };

typedef struct {
    int *points; /* vertex ids, y * nx + x, in walk order */
    int n;
    Wide area2; /* twice the signed area, lattice units squared */
    Wide perimeter;
} Face;

typedef struct { int x, y, s, t; } GridEdge;

typedef struct {
    int nx, ny;
    Wide unit;     /* lattice units per model inch */
    Wide *sx, *sy; /* lattice position of each level */
    GridEdge *edges;
    int nedges;
    Face *faces;
    int nfaces, exterior;
    Wide length; /* total wall centerline, lattice units */
} Takeoff;

typedef struct {
    Ctx *c;
    Takeoff *m;
    int nx, ny;
    u8 *ink;  /* bit 0: wall from this station east, bit 1: north, bit 2: vertex */
    int *nbr; /* neighbor vertex per direction, or -1 */
    int *owner;
} Arrangement;

static inline bool ink_at(const Arrangement *a, int x, int y, int d) {
    switch (d) {
    case EAST: return a->ink[y * a->nx + x] & 1;
    case NORTH: return a->ink[y * a->nx + x] & 2;
    case WEST: return x > 0 && (a->ink[y * a->nx + x - 1] & 1);
    default: return y > 0 && (a->ink[(y - 1) * a->nx + x] & 2);
    }
}

/* Unite collinear walls, then cut every wall at every wall it touches. */
static bool split(Arrangement *a, const Plan *plan) {
    Ctx *c = a->c;
    int nx = a->nx, ny = a->ny;
    a->ink = arena_zalloc(&c->tmp, (size_t)nx * ny);
    a->nbr = arena_alloc(&c->tmp, (size_t)nx * ny * 4 * sizeof(int));
    if (!a->ink || !a->nbr) return reject(c, "out of memory");
    for (int k = 0; k < plan->nwalls; k++) {
        Wall w = plan->walls[k];
        if (w.y == w.v && w.x < w.u)
            for (int x = w.x; x < w.u; x++) a->ink[w.y * nx + x] |= 1;
        else if (w.x == w.u && w.y < w.v)
            for (int y = w.y; y < w.v; y++) a->ink[y * nx + w.x] |= 2;
        else
            return reject(c, "zero-length or diagonal wall");
    }
    /* A station is a vertex unless a single wall runs straight through it. */
    int nedges = 0;
    for (int i = 0; i < nx * ny * 4; i++) a->nbr[i] = -1;
    for (int x = 0; x < nx; x++)
        for (int y = 0; y < ny; y++) {
            bool e = ink_at(a, x, y, EAST), n = ink_at(a, x, y, NORTH);
            bool w = ink_at(a, x, y, WEST), s = ink_at(a, x, y, SOUTH);
            if (!(e || n || w || s) || (e && w && !n && !s) || (n && s && !e && !w)) continue;
            a->ink[y * nx + x] |= 4;
            nedges += e + n;
        }
    if (nedges > MAX_EDGES) return reject(c, "wall arrangement too large");
    Takeoff *m = a->m;
    m->edges = arena_alloc(&c->page, ((size_t)nedges + 1) * sizeof *m->edges);
    if (!m->edges) return reject(c, "out of memory");
    /* Column-major, north before east: the sorted order of (x, y, s, t). */
    for (int x = 0; x < nx; x++)
        for (int y = 0; y < ny; y++) {
            int v = y * nx + x;
            if (!(a->ink[v] & 4)) continue;
            if (a->ink[v] & 2) {
                int t = y + 1;
                while (!(a->ink[t * nx + x] & 4)) t++;
                a->nbr[4 * v + NORTH] = t * nx + x;
                m->edges[m->nedges++] = (GridEdge){x, y, x, t};
            }
            if (a->ink[v] & 1) {
                int s = x + 1;
                while (!(a->ink[y * nx + s] & 4)) s++;
                a->nbr[4 * v + EAST] = y * nx + s;
                m->edges[m->nedges++] = (GridEdge){x, y, s, y};
            }
        }
    for (int k = 0; k < m->nedges; k++) {
        GridEdge e = m->edges[k];
        int from = e.y * nx + e.x, to = e.t * nx + e.s;
        if (e.x == e.s) a->nbr[4 * to + SOUTH] = from;
        else a->nbr[4 * to + WEST] = from;
    }
    return true;
}

static void lattice_delta(Wide *r, const Takeoff *m, int from, int to) {
    int nx = m->nx;
    if (from % nx != to % nx) w_sub(r, &m->sx[to % nx], &m->sx[from % nx]);
    else w_sub(r, &m->sy[to / nx], &m->sy[from / nx]);
}

/* Trace every face with the room kept on the left of each directed wall. */
static bool cycles(Arrangement *a) {
    Ctx *c = a->c;
    Takeoff *m = a->m;
    int nx = a->nx, ny = a->ny, vertices = 0;
    for (int v = 0; v < nx * ny; v++) {
        int degree = 0;
        for (int d = 0; d < 4; d++) degree += a->nbr[4 * v + d] >= 0;
        if (degree == 1) return reject(c, "dangling wall");
        vertices += degree > 0;
    }
    int darts = 2 * m->nedges;
    a->owner = arena_alloc(&c->tmp, (size_t)nx * ny * 4 * sizeof(int));
    int *stamp = arena_zalloc(&c->tmp, (size_t)nx * ny * sizeof(int));
    int *points = arena_alloc(&c->page, ((size_t)darts + 1) * sizeof(int));
    /* Faces never outnumber darts / 4 on an orthogonal arrangement. */
    m->faces = arena_alloc(&c->page, ((size_t)darts / 4 + 2) * sizeof(Face));
    if (!a->owner || !stamp || !points || !m->faces) return reject(c, "out of memory");
    for (int i = 0; i < nx * ny * 4; i++) a->owner[i] = -1;
    static const int order[4] = {WEST, SOUTH, NORTH, EAST};
    Wide total, step, term;
    w_set_u64(&total, 0);
    int negative = 0, used = 0;
    for (int x = 0; x < nx; x++)
        for (int y = 0; y < ny; y++)
            for (int k = 0; k < 4; k++) {
                int v = y * nx + x, d = order[k];
                if (a->nbr[4 * v + d] < 0 || a->owner[4 * v + d] >= 0) continue;
                if (m->nfaces >= darts / 4 + 1) return reject(c, "open or non-simple wall boundary");
                Face *face = &m->faces[m->nfaces];
                face->points = points + used;
                face->n = 0;
                w_set_u64(&face->area2, 0);
                w_set_u64(&face->perimeter, 0);
                bool simple = true;
                while (a->owner[4 * v + d] < 0) {
                    int to = a->nbr[4 * v + d];
                    a->owner[4 * v + d] = m->nfaces;
                    face->points[face->n++] = v;
                    simple &= stamp[v] != m->nfaces + 1;
                    stamp[v] = m->nfaces + 1;
                    /* x*t - s*y collapses to one product along an axis wall. */
                    lattice_delta(&step, m, v, to);
                    if (d == EAST || d == WEST) {
                        w_mul(&term, &step, &m->sy[v / nx]);
                        w_sub(&face->area2, &face->area2, &term);
                    } else {
                        w_mul(&term, &step, &m->sx[v % nx]);
                        w_add(&face->area2, &face->area2, &term);
                    }
                    step.neg = false;
                    w_add(&face->perimeter, &face->perimeter, &step);
                    /* At the arrival vertex take the wall just clockwise of the twin. */
                    int back = (d + 2) & 3;
                    do back = (back + 3) & 3;
                    while (a->nbr[4 * to + back] < 0);
                    v = to;
                    d = back;
                }
                used += face->n;
                if (v != y * nx + x || d != order[k] || !simple || w_zero(&face->area2))
                    return reject(c, "open or non-simple wall boundary");
                if (face->area2.neg) {
                    negative++;
                    m->exterior = m->nfaces;
                }
                w_add(&total, &total, &face->area2);
                m->nfaces++;
            }
    /* One connected component, one clockwise exterior and E - V + 1 rooms.
     * The two sides of every wall cancel in the signed sum of boundaries. */
    if (m->nfaces != m->nedges - vertices + 2 || negative != 1 || !w_zero(&total))
        return reject(c, "disconnected or inconsistent faces");
    return true;
}

typedef struct {
    Wide area, rim;
    int label, parent;
} Fragment;

static void tag(int *label, int face) {
    if (face == -1) return;
    if (*label == -1) *label = face;
    else if (*label != face) *label = -2;
}

static int fragment_root(Fragment *f, int i) {
    while (f[i].parent != i) {
        f[i].parent = f[f[i].parent].parent;
        i = f[i].parent;
    }
    return i;
}

/* Independently flood open space in sparse vertical slabs.
 *
 * Each live band is bounded by consecutive horizontal walls or frame edges.
 * A chamber fragment starts immediately to the right of each vertical
 * barrier. Fragments link wherever bands meet past a wall end. No rotation
 * ordering or polygon area formula is used here. */
static bool verify_chambers(Arrangement *a) {
    Ctx *c = a->c;
    Takeoff *m = a->m;
    int nx = a->nx, ny = a->ny, barriers = 0;
    for (int k = 0; k < m->nedges; k++) barriers += m->edges[k].x == m->edges[k].s;
    /* Rows and columns shift by one so that the frame sits at 0 and n + 1. */
    Wide *ex = arena_alloc(&c->tmp, ((size_t)nx + 2) * sizeof(Wide));
    Wide *ey = arena_alloc(&c->tmp, ((size_t)ny + 2) * sizeof(Wide));
    Fragment *f = arena_alloc(&c->tmp, ((size_t)barriers + 1) * sizeof *f);
    int *band = arena_alloc(&c->tmp, ((size_t)ny + 2) * sizeof(int));
    int *since = arena_alloc(&c->tmp, ((size_t)ny + 2) * sizeof(int));
    u8 *active = arena_zalloc(&c->tmp, (size_t)ny + 2);
    u8 *matched = arena_zalloc(&c->tmp, (size_t)m->nfaces + 1);
    if (!ex || !ey || !f || !band || !since || !active || !matched) return reject(c, "out of memory");
    Wide one, dx, dy, term;
    w_set_u64(&one, 1);
    w_sub(&ex[0], &m->sx[0], &one);
    w_add(&ex[nx + 1], &m->sx[nx - 1], &one);
    for (int i = 0; i < nx; i++) ex[i + 1] = m->sx[i];
    w_sub(&ey[0], &m->sy[0], &one);
    w_add(&ey[ny + 1], &m->sy[ny - 1], &one);
    for (int i = 0; i < ny; i++) ey[i + 1] = m->sy[i];
    int count = 1;
    f[0] = (Fragment){.label = -1, .parent = 0};
    active[0] = active[ny + 1] = 1;
    band[0] = 0;
    since[0] = 0;
#define BELOW(r, y) for (r = (y) - 1; !active[r]; r--)
#define ABOVE(r, y) for (r = (y) + 1; !active[r]; r++)
#define SPAN(out, table, lo, hi) w_sub(&out, &table[hi], &table[lo])
    for (int x = 0; x < nx; x++) {
        int col = x + 1, lo, hi;
        /* Split left bands to align the two partitions at every corner. */
        for (int y = 0; y < ny; y++) {
            int v = y * nx + x, row = y + 1;
            if (a->nbr[4 * v + EAST] < 0 || a->nbr[4 * v + WEST] >= 0) continue;
            BELOW(lo, row);
            band[row] = band[lo];
            since[row] = since[lo];
            active[row] = 1;
        }
        for (int y = 0; y < ny; y++) {
            int v = y * nx + x, row = y + 1, prev = a->nbr[4 * v + WEST];
            if (prev < 0) continue;
            BELOW(lo, row);
            int north = band[row], south = band[lo];
            w_sub(&dx, &m->sx[x], &m->sx[prev % nx]);
            w_add(&f[north].rim, &f[north].rim, &dx);
            w_add(&f[south].rim, &f[south].rim, &dx);
            tag(&f[north].label, a->owner[4 * prev + EAST]);
            tag(&f[south].label, a->owner[4 * v + WEST]);
        }
        for (int y = 0; y < ny; y++) {
            int v = y * nx + x, row = y + 1, top = a->nbr[4 * v + NORTH];
            if (top < 0) continue;
            ABOVE(hi, row);
            if (!active[row] || hi != top / nx + 1) return reject(c, "unsplit wall intersection");
            int west = band[row], east = count++;
            SPAN(dx, ex, since[row], col);
            SPAN(dy, ey, row, hi);
            w_mul(&term, &dx, &dy);
            w_add(&f[west].area, &f[west].area, &term);
            w_add(&f[west].rim, &f[west].rim, &dy);
            tag(&f[west].label, a->owner[4 * v + NORTH]);
            f[east] = (Fragment){.rim = dy, .label = a->owner[4 * top + SOUTH], .parent = east};
            band[row] = east;
            since[row] = col;
        }
        for (int y = 0; y < ny; y++) {
            int v = y * nx + x, row = y + 1;
            if (a->nbr[4 * v + WEST] < 0 || a->nbr[4 * v + EAST] >= 0) continue;
            BELOW(lo, row);
            ABOVE(hi, row);
            int below = band[lo], above = band[row];
            SPAN(dx, ex, since[lo], col);
            SPAN(dy, ey, lo, row);
            w_mul(&term, &dx, &dy);
            w_add(&f[below].area, &f[below].area, &term);
            SPAN(dx, ex, since[row], col);
            SPAN(dy, ey, row, hi);
            w_mul(&term, &dx, &dy);
            w_add(&f[above].area, &f[above].area, &term);
            int p = fragment_root(f, below), q = fragment_root(f, above);
            if (p != q) f[p < q ? q : p].parent = p < q ? p : q;
            active[row] = 0;
            since[lo] = col;
        }
    }
    Wide frame;
    SPAN(dx, ex, 0, nx + 1);
    SPAN(dy, ey, 0, ny + 1);
    w_mul(&frame, &dx, &dy);
    SPAN(dx, ex, since[0], nx + 1);
    w_mul(&term, &dx, &dy);
    w_add(&f[band[0]].area, &f[band[0]].area, &term);
#undef BELOW
#undef ABOVE
#undef SPAN
    /* The smallest member of each chamber is its root, so roots come up in
     * the order the reference seeds its flood. */
    for (int i = 0; i < count; i++) {
        int r = fragment_root(f, i);
        if (r == i) continue;
        w_add(&f[r].area, &f[r].area, &f[i].area);
        w_add(&f[r].rim, &f[r].rim, &f[i].rim);
        if (f[i].label == -2 || (f[i].label >= 0 && f[r].label >= 0 && f[r].label != f[i].label)) f[r].label = -2;
        else if (f[r].label == -1) f[r].label = f[i].label;
    }
    int found = 0;
    for (int i = 0; i < count; i++) {
        if (f[i].parent != i) continue;
        int id = f[i].label;
        if (id < 0 || matched[id]) return reject(c, "chamber and cycle boundaries disagree");
        matched[id] = 1;
        found++;
        if (i == 0) w_sub(&f[i].area, &f[i].area, &frame);
        w_add(&term, &f[i].area, &f[i].area);
        if (!w_eq(&m->faces[id].area2, &term) || !w_eq(&m->faces[id].perimeter, &f[i].rim))
            return reject(c, "chamber and cycle measurements disagree");
    }
    if (found != m->nfaces) return reject(c, "missing chamber");
    return true;
}

/* Exact centerline takeoff for one connected orthogonal plan. Cycles start
 * at the lexicographically smallest vertex. Rooms run counterclockwise, the
 * exterior clockwise. */
static bool analyze(Ctx *c, const Plan *plan, const Rat *xs, const Rat *ys, Takeoff *m) {
    *m = (Takeoff){.nx = plan->nlevels[0], .ny = plan->nlevels[1], .exterior = -1};
    int nx = m->nx, ny = m->ny;
    m->sx = arena_alloc(&c->page, (size_t)nx * sizeof(Wide));
    m->sy = arena_alloc(&c->page, (size_t)ny * sizeof(Wide));
    if (!m->sx || !m->sy) return reject(c, "out of memory");
    w_set_u64(&m->unit, 1);
    for (int axis = 0; axis < 2; axis++)
        for (int i = 0; i < (axis ? ny : nx); i++) {
            w_lcm(&m->unit, &m->unit, &(axis ? ys : xs)[i].den);
            if (wide_overflow || w_bits(&m->unit) > 512) return reject(c, "excessive wall coordinate precision");
        }
    for (int axis = 0; axis < 2; axis++)
        for (int i = 0; i < (axis ? ny : nx); i++) {
            const Rat *q = &(axis ? ys : xs)[i];
            Wide k;
            w_divmod(&k, NULL, &m->unit, &q->den);
            w_mul(&(axis ? m->sy : m->sx)[i], &q->num, &k);
        }
    Arrangement a = {.c = c, .m = m, .nx = nx, .ny = ny};
    if (!split(&a, plan) || !cycles(&a) || !verify_chambers(&a)) return false;
    Wide step, twice;
    w_set_u64(&m->length, 0);
    w_set_u64(&twice, 0);
    for (int k = 0; k < m->nedges; k++) {
        GridEdge e = m->edges[k];
        lattice_delta(&step, m, e.y * nx + e.x, e.t * nx + e.s);
        w_add(&m->length, &m->length, &step);
    }
    for (int k = 0; k < m->nfaces; k++) w_add(&twice, &twice, &m->faces[k].perimeter);
    w_add(&step, &m->length, &m->length);
    if (!w_eq(&step, &twice)) return reject(c, "wall length conservation failed");
    return true;
}
