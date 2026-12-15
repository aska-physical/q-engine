/* cluster.c: geometric stroke partition. No PDF tags, colors or path order.
 *
 * A uniform spatial hash over small stroke midpoints. Neighboring occupied
 * cells are united once, independent of how many pen fragments overlap in a
 * cell. The output is compact ink per text-like run and a separate stream of
 * structural and annotation candidates. */

typedef struct { double x0, y0, x1, y1, w; } Segment;
typedef struct { double l, b, r, t; } Box;
typedef struct {
    int x, y, parent, weight, next, count;
    Box bounds;
} Cell;
typedef struct { Box box; int start, count; } Run;

static int cell_root(Cell *c, int i) {
    while (c[i].parent != i) {
        c[i].parent = c[c[i].parent].parent;
        i = c[i].parent;
    }
    return i;
}

static void cell_merge(Cell *c, int i, int j) {
    i = cell_root(c, i);
    j = cell_root(c, j);
    if (i == j) return;
    if (c[i].weight < c[j].weight) {
        int t = i;
        i = j;
        j = t;
    }
    c[j].parent = i;
    c[i].weight += c[j].weight;
}

static int cell_slot(int x, int y, int mask) {
    u32 h = (u32)x * 0x8da6b343u ^ (u32)y * 0xd8163841u;
    return (int)((h ^ (h >> 16)) & (u32)mask);
}

static int cell_lookup(Cell *c, int *hash, int key, int x, int y) {
    for (int k = hash[key]; k; k = c[k].next)
        if (c[k].x == x && c[k].y == y) return k;
    return 0;
}

static void box_expand(Box *a, Box v) {
    a->l = f_min(a->l, v.l);
    a->b = f_min(a->b, v.b);
    a->r = f_max(a->r, v.r);
    a->t = f_max(a->t, v.t);
}

static int diagonal(Segment s) {
    double x = s.x1 - s.x0, y = s.y1 - s.y0;
    if (f_abs(x) < 0.03 || f_abs(y) < 0.03) return 0;
    return 1 + (x * y > 0 ? 2049 : 0) + (int)f_round(2048 * f_abs(x) / (f_abs(x) + f_abs(y)));
}

/* ink holds 4 doubles per clustered stroke, runs and aux hold n entries. */
static bool cluster(Arena *scratch, const Segment *src, int n, double weight, double *ink, Run *runs,
                    Segment *aux, int counts[3]) {
    if (n <= 0 || n > 1000000) return false;
    int cap = 16;
    while (cap < 2 * n) cap *= 2;
    int *hash = arena_zalloc(scratch, (size_t)cap * sizeof(int));
    int *cell = arena_zalloc(scratch, (size_t)n * sizeof(int));
    int *angles = arena_zalloc(scratch, 4099 * sizeof(int));
    Cell *c = arena_zalloc(scratch, ((size_t)n + 1) * sizeof(Cell));
    if (!hash || !cell || !c || !angles) return false;
    Box walls = {1e8, 1e8, -1e8, -1e8};
    int nc = 0, na = 0, nr = 0, ni = 0, nh = 0;
    for (int i = 0; i < n; i++) {
        Segment s = src[i];
        if (!(f_abs(s.x0) < 1e7 && f_abs(s.y0) < 1e7 && f_abs(s.x1) < 1e7 && f_abs(s.y1) < 1e7 &&
              s.w >= 0 && s.w < 1e6))
            return false;
        if (s.w < weight) {
            if (s.w < 0.2) angles[diagonal(s)]++;
        } else
            box_expand(&walls, (Box){f_min(s.x0, s.x1), f_min(s.y0, s.y1), f_max(s.x0, s.x1), f_max(s.y0, s.y1)});
    }
    for (int i = 0; i < n; i++) {
        Segment s = src[i];
        int angle = s.w < 0.2 ? diagonal(s) : 0;
        double dx = f_abs(s.x1 - s.x0), dy = f_abs(s.y1 - s.y0);
        /* Repeated thin, oblique lines at a common angle are hatch candidates.
           Keep medium-weight arrowheads and ticks even at the same slope. */
        if (s.w < 0.2 && angle && angles[angle] >= 80) {
            nh++;
            continue;
        }
        if (s.w >= weight || dx > 16 || dy > 16) {
            aux[na++] = s;
            continue;
        }
        int x = (int)f_floor((s.x0 + s.x1) / 16), y = (int)f_floor((s.y0 + s.y1) / 16);
        int key = cell_slot(x, y, cap - 1);
        int id = cell_lookup(c, hash, key, x, y);
        Box box = {f_min(s.x0, s.x1), f_min(s.y0, s.y1), f_max(s.x0, s.x1), f_max(s.y0, s.y1)};
        if (!id) {
            id = ++nc;
            c[id] = (Cell){x, y, id, 1, hash[key], 0, box};
            hash[key] = id;
        } else box_expand(&c[id].bounds, box);
        cell[i] = id;
    }
    for (int i = 1; i <= nc; i++) {
        Box a = c[i].bounds;
        for (int dx = -3; dx <= 3; dx++)
            for (int dy = -3; dy <= 3; dy++) {
                if (dx > 0 || (dx == 0 && dy >= 0)) continue;
                int x = c[i].x + dx, y = c[i].y + dy;
                int j = cell_lookup(c, hash, cell_slot(x, y, cap - 1), x, y);
                if (!j) continue;
                Box b = c[j].bounds;
                if (a.l <= b.r + 8.5 && b.l <= a.r + 8.5 && a.b <= b.t + 8.5 && b.b <= a.t + 8.5)
                    cell_merge(c, i, j);
            }
    }
    for (int i = 1; i <= nc; i++) {
        int r = cell_root(c, i);
        c[i].parent = r;
        if (i != r) box_expand(&c[r].bounds, c[i].bounds);
    }
    for (int i = 0; i < n; i++)
        if (cell[i]) {
            cell[i] = c[cell[i]].parent;
            c[cell[i]].count++;
        }
    for (int i = 1; i <= nc; i++)
        if (c[i].count) {
            runs[nr] = (Run){c[i].bounds, ni, 0};
            c[i].next = nr++;
            ni += c[i].count;
        }
    for (int i = 0; i < n; i++)
        if (cell[i]) {
            Run *r = &runs[c[cell[i]].next];
            Segment s = src[i];
            /* Outside the walls a compact multi-stroke run cannot be a door swing.
             * Keep all small clusters there for dimension marks and scale ticks. */
            if ((c[cell[i]].count <= 8 || (s.x0 >= walls.l - 140 && s.x0 <= walls.r + 140 &&
                                           s.y0 >= walls.b - 140 && s.y0 <= walls.t + 140)) &&
                (f_abs(s.x0 - s.x1) > 1.2 || f_abs(s.y0 - s.y1) > 1.2))
                aux[na++] = s;
            memcpy(ink + 4 * (r->start + r->count++), src + i, 4 * sizeof(double));
        }
    counts[0] = nr;
    counts[1] = na;
    counts[2] = nh;
    return true;
}
