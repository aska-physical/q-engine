/* check.c: independent acceptance check of a measurement certificate.
 *
 * This is the last gate before a takeoff is reported. It reads only the
 * certificate text and shares no arithmetic, geometry or parsing with the
 * engine that produced it: integers here are decimal limbs with their own
 * add, multiply and compare. The checks are a line-for-line transcription
 * of formal/Check.lean, whose soundness theorems are machine-checked:
 *
 *   chain     every span agrees with the title scale within 80 ticks, and
 *             the parts sum exactly to the overall span
 *   room      a closed rectilinear walk whose shoelace sum and step lengths
 *             equal the stated doubled area and perimeter
 *   aligned   every corner sits on stations of the measured X and Y chains
 *   building  room areas sum to the exterior's area, and all perimeters sum
 *             to exactly twice the wall length (each wall has two sides)
 *
 * Anything malformed, oversized or merely unusual is refused. */

enum { BIG_LIMBS = 144, BIG_BASE = 1000000000 };

typedef struct {
    int n;    /* limbs in use, zero for the value zero */
    int sign; /* -1, 0 or 1 */
    u32 d[BIG_LIMBS];
} Big;

typedef struct {
    bool bad; /* an integer outgrew its limbs: refuse */
    Big num_grid, eps, den_inch;
    Big *xs, *ys;
    int nxs, nys;
} Checker;

static void big_small(Big *r, u32 v) {
    r->n = 0;
    r->sign = v ? 1 : 0;
    while (v) {
        r->d[r->n++] = v % BIG_BASE;
        v /= BIG_BASE;
    }
}

static int big_cmp_mag(const Big *a, const Big *b) {
    if (a->n != b->n) return a->n < b->n ? -1 : 1;
    for (int i = a->n - 1; i >= 0; i--)
        if (a->d[i] != b->d[i]) return a->d[i] < b->d[i] ? -1 : 1;
    return 0;
}

static int big_cmp(const Big *a, const Big *b) {
    if (a->sign != b->sign) return a->sign < b->sign ? -1 : 1;
    return a->sign < 0 ? -big_cmp_mag(a, b) : big_cmp_mag(a, b);
}

/* r = a + sign_b * |b| treated as signed values. r may alias a or b. */
static void big_combine(Checker *k, Big *r, const Big *a, const Big *b, int sign_b) {
    if (!sign_b || !b->sign) {
        *r = *a;
        return;
    }
    if (!a->sign) {
        *r = *b;
        r->sign = sign_b;
        return;
    }
    if (a->sign == sign_b) {
        const Big *x = a->n >= b->n ? a : b, *y = a->n >= b->n ? b : a;
        Big t;
        u32 carry = 0;
        t.n = x->n;
        t.sign = a->sign;
        for (int i = 0; i < x->n; i++) {
            u32 v = x->d[i] + (i < y->n ? y->d[i] : 0) + carry;
            carry = v >= BIG_BASE;
            t.d[i] = carry ? v - BIG_BASE : v;
        }
        if (carry) {
            if (t.n == BIG_LIMBS) {
                k->bad = true;
                t.n = 0;
                t.sign = 0;
            } else
                t.d[t.n++] = 1;
        }
        *r = t;
        return;
    }
    int order = big_cmp_mag(a, b);
    if (!order) {
        r->n = 0;
        r->sign = 0;
        return;
    }
    const Big *x = order > 0 ? a : b, *y = order > 0 ? b : a;
    Big t;
    u32 borrow = 0;
    t.n = x->n;
    t.sign = order > 0 ? a->sign : sign_b;
    for (int i = 0; i < x->n; i++) {
        u32 sub = (i < y->n ? y->d[i] : 0) + borrow;
        borrow = x->d[i] < sub;
        t.d[i] = borrow ? x->d[i] + BIG_BASE - sub : x->d[i] - sub;
    }
    while (t.n && !t.d[t.n - 1]) t.n--;
    *r = t;
}

static void big_add(Checker *k, Big *r, const Big *a, const Big *b) { big_combine(k, r, a, b, b->sign); }
static void big_sub(Checker *k, Big *r, const Big *a, const Big *b) { big_combine(k, r, a, b, -b->sign); }

static void big_mul(Checker *k, Big *r, const Big *a, const Big *b) {
    Big t;
    t.n = 0;
    t.sign = a->sign * b->sign;
    if (t.sign) {
        if (a->n + b->n > BIG_LIMBS) {
            k->bad = true;
            r->n = 0;
            r->sign = 0;
            return;
        }
        t.n = a->n + b->n;
        for (int i = 0; i < t.n; i++) t.d[i] = 0;
        for (int i = 0; i < a->n; i++) {
            u64 carry = 0;
            for (int j = 0; j < b->n; j++) {
                u64 v = (u64)a->d[i] * b->d[j] + t.d[i + j] + carry;
                t.d[i + j] = (u32)(v % BIG_BASE);
                carry = v / BIG_BASE;
            }
            t.d[i + b->n] = (u32)carry;
        }
        while (t.n && !t.d[t.n - 1]) t.n--;
    }
    *r = t;
}

static void big_abs_diff(Checker *k, Big *r, const Big *a, const Big *b) {
    big_sub(k, r, a, b);
    if (r->sign < 0) r->sign = 1;
}

/* Decimal digits only, as Lean's String.toNat?. */
static bool big_nat(Checker *k, const char *s, size_t len, Big *r) {
    if (!len) return false;
    for (size_t i = 0; i < len; i++)
        if (s[i] < '0' || s[i] > '9') return false;
    r->n = 0;
    for (size_t end = len; end > 0;) {
        size_t start = end > 9 ? end - 9 : 0;
        u32 v = 0;
        for (size_t i = start; i < end; i++) v = v * 10 + (u32)(s[i] - '0');
        if (r->n == BIG_LIMBS) {
            /* Leading zeros may run on; anything else is too large. */
            if (v) {
                k->bad = true;
                return false;
            }
        } else
            r->d[r->n++] = v;
        end = start;
    }
    while (r->n && !r->d[r->n - 1]) r->n--;
    r->sign = r->n ? 1 : 0;
    return true;
}

/* An optional leading minus, as Lean's String.toInt?. */
static bool big_int(Checker *k, const char *s, size_t len, Big *r) {
    bool minus = len && s[0] == '-';
    if (!big_nat(k, s + minus, len - minus, r)) return false;
    if (minus && r->sign) r->sign = -1;
    return true;
}

/* Fields are split on single spaces, lines on single newlines. An empty
 * field is still a field, exactly as String.splitOn yields it. */
typedef struct { const char *p, *end; } Fields;

static bool next_field(Fields *f, char separator, const char **s, size_t *len) {
    if (!f->p) return false;
    const char *start = f->p;
    while (f->p < f->end && *f->p != separator) f->p++;
    *s = start;
    *len = (size_t)(f->p - start);
    f->p = f->p < f->end ? f->p + 1 : NULL;
    return true;
}

static bool next_nat(Checker *k, Fields *f, Big *r) {
    const char *s;
    size_t len;
    return next_field(f, ' ', &s, &len) && big_nat(k, s, len, r);
}

static bool next_int(Checker *k, Fields *f, Big *r) {
    const char *s;
    size_t len;
    return next_field(f, ' ', &s, &len) && big_int(k, s, len, r);
}

static bool expect(Fields *f, char label) {
    const char *s;
    size_t len;
    return next_field(f, ' ', &s, &len) && len == 1 && s[0] == label;
}

/* Tick = 1/10000 paper point. Length = 1/grid model inch. */
static bool agrees(Checker *k, const Big *ticks, const Big *length) {
    Big u, v, t;
    if (ticks->sign <= 0 || length->sign <= 0) return false;
    big_mul(k, &u, ticks, &k->num_grid);
    big_mul(k, &v, length, &k->den_inch);
    big_add(k, &t, &v, &k->eps);
    if (big_cmp(&u, &t) > 0) return false;
    big_add(k, &t, &u, &k->eps);
    return big_cmp(&v, &t) <= 0;
}

/* One chain line. Stations are the running sums of the part lengths. */
static bool check_chain(Checker *k, Arena *arena, Fields line, char label, Big **stations, int *count) {
    if (!expect(&line, label)) return false;
    int fields = 0;
    for (const char *p = line.p; p && p < line.end; p++) fields += *p == ' ';
    if (!line.p || !(fields & 1) || fields < 3) return false; /* pairs, outside plus a part */
    int parts = (fields + 1) / 2 - 1;
    Big *at = arena_alloc(arena, ((size_t)parts + 1) * sizeof *at);
    if (!at) return false;
    Big ticks, outside, length;
    if (!next_nat(k, &line, &ticks) || !next_nat(k, &line, &outside) || !agrees(k, &ticks, &outside)) return false;
    big_small(&at[0], 0);
    for (int i = 1; i <= parts; i++) {
        if (!next_nat(k, &line, &ticks) || !next_nat(k, &line, &length) || !agrees(k, &ticks, &length)) return false;
        big_add(k, &at[i], &at[i - 1], &length);
    }
    if (line.p || big_cmp(&at[parts], &outside)) return false;
    if (stations) {
        *stations = at;
        *count = parts + 1;
    }
    return true;
}

/* Stations rise strictly because every part length is positive. */
static bool on_station(const Big *at, int n, const Big *v) {
    int lo = 0, hi = n;
    while (lo < hi) {
        int mid = (lo + hi) / 2;
        if (big_cmp(&at[mid], v) < 0) lo = mid + 1;
        else hi = mid;
    }
    return lo < n && !big_cmp(&at[lo], v);
}

/* One face line: a closed rectilinear walk with its doubled area and
 * perimeter, every corner on measured stations. */
static bool check_room(Checker *k, Fields line, Big *area, Big *perimeter) {
    Big start[2], prev[2], cur[2], wedge, distance, t, u;
    if (!expect(&line, 'F') || !next_int(k, &line, area) || !next_int(k, &line, perimeter)) return false;
    if (!next_int(k, &line, &start[0]) || !next_int(k, &line, &start[1])) return false;
    if (area->sign <= 0 || perimeter->sign <= 0) return false;
    if (!on_station(k->xs, k->nxs, &start[0]) || !on_station(k->ys, k->nys, &start[1])) return false;
    prev[0] = start[0];
    prev[1] = start[1];
    big_small(&wedge, 0);
    big_small(&distance, 0);
    int steps = 0;
    while (line.p) {
        if (!next_int(k, &line, &cur[0]) || !next_int(k, &line, &cur[1])) return false;
        bool same_x = !big_cmp(&prev[0], &cur[0]), same_y = !big_cmp(&prev[1], &cur[1]);
        if (same_x == same_y) return false; /* a step moves along exactly one axis */
        if (!on_station(k->xs, k->nxs, &cur[0]) || !on_station(k->ys, k->nys, &cur[1])) return false;
        big_mul(k, &t, &prev[0], &cur[1]);
        big_mul(k, &u, &cur[0], &prev[1]);
        big_sub(k, &t, &t, &u);
        big_add(k, &wedge, &wedge, &t);
        big_abs_diff(k, &t, &prev[0], &cur[0]);
        big_abs_diff(k, &u, &prev[1], &cur[1]);
        big_add(k, &distance, &distance, &t);
        big_add(k, &distance, &distance, &u);
        prev[0] = cur[0];
        prev[1] = cur[1];
        steps++;
    }
    return steps >= 4 && !big_cmp(&prev[0], &start[0]) && !big_cmp(&prev[1], &start[1]) &&
           !big_cmp(&wedge, area) && !big_cmp(&distance, perimeter);
}

/* True only when the whole certificate is accepted. */
static bool certificate_check(Arena *arena, const char *payload, size_t len) {
    Checker *k = arena_zalloc(arena, sizeof *k);
    if (!k) return false;
    Fields lines = {payload, payload + len}, line;
    const char *s;
    size_t n;
    Big num, den, grid, wall, t;

    if (!next_field(&lines, '\n', &s, &n)) return false;
    line = (Fields){s, s + n};
    if (!next_nat(k, &line, &num) || !next_nat(k, &line, &den) || !next_nat(k, &line, &grid) ||
        !next_nat(k, &line, &wall) || line.p)
        return false;
    if (!num.sign || !den.sign || !grid.sign) return false;
    big_mul(k, &k->num_grid, &num, &grid);
    big_small(&t, 80);
    big_mul(k, &k->eps, &t, &k->num_grid);
    big_small(&t, 720000);
    big_mul(k, &k->den_inch, &t, &den);

    for (int i = 0; i < 3; i++) {
        if (!next_field(&lines, '\n', &s, &n)) return false;
        line = (Fields){s, s + n};
        if (!check_chain(k, arena, line, "XYB"[i], i == 0 ? &k->xs : i == 1 ? &k->ys : NULL,
                         i == 0 ? &k->nxs : &k->nys))
            return false;
    }

    Big outside_area, outside_rim, area, rim, total_area, total_rim;
    if (!next_field(&lines, '\n', &s, &n)) return false;
    line = (Fields){s, s + n};
    if (!check_room(k, line, &outside_area, &outside_rim)) return false;
    big_small(&total_area, 0);
    total_rim = outside_rim;
    int rooms = 0;
    while (next_field(&lines, '\n', &s, &n)) {
        line = (Fields){s, s + n};
        if (!check_room(k, line, &area, &rim)) return false;
        big_add(k, &total_area, &total_area, &area);
        big_add(k, &total_rim, &total_rim, &rim);
        rooms++;
    }
    big_add(k, &t, &wall, &wall);
    return rooms > 0 && !k->bad && !big_cmp(&total_area, &outside_area) && !big_cmp(&total_rim, &t);
}
