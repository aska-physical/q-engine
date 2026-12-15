/* cert.c: encode the takeoff on one integer lattice.
 *
 * The certificate is plain text: a header, three measured chains and one
 * closed walk per face. It is everything an independent checker needs to
 * re-derive the totals without trusting this engine, and its SHA-256 is the
 * identity of the result.
 *
 *   num den grid wall          scale num/den, lattice 1/grid inch
 *   X ticks len ticks len ...  overall span first, then each part
 *   Y ...
 *   B ...                      the graphic scale bar
 *   F 2*area perimeter x y ... exterior first, then every room, each walk
 *                              counterclockwise and closed on its start */

typedef struct { const SpanQ *spans; int n; } SpanList;

static void put_wide(Buf *b, const Wide *v) {
    buf_putc(b, ' ');
    buf_wide(b, v);
}

static bool certificate(Ctx *c, const Rat *scale, const SpanList chains[3], const Takeoff *m, Buf *out) {
    Wide grid, k, rem, t;
    w_set_u64(&grid, 1);
    for (int i = 0; i < 3; i++)
        for (int j = 0; j < chains[i].n; j++) {
            w_lcm(&grid, &grid, &chains[i].spans[j].value.den);
            if (wide_overflow) return reject(c, "incompatible measurement grids");
        }
    if (w_bits(&grid) > 100) return reject(c, "incompatible measurement grids");
    w_divmod(&k, &rem, &grid, &m->unit);
    if (!w_zero(&rem)) return reject(c, "off-grid model measurement");

    buf_wide(out, &scale->num);
    put_wide(out, &scale->den);
    put_wide(out, &grid);
    w_mul(&t, &m->length, &k);
    put_wide(out, &t);
    for (int i = 0; i < 3; i++) {
        buf_putc(out, '\n');
        buf_putc(out, "XYB"[i]);
        for (int j = 0; j < chains[i].n; j++) {
            const SpanQ *s = &chains[i].spans[j];
            buf_putc(out, ' ');
            buf_i64(out, s->ticks);
            w_divmod(&t, NULL, &grid, &s->value.den);
            w_mul(&t, &t, &s->value.num);
            put_wide(out, &t);
        }
    }

    /* Each level is printed many times. Render its lattice position once. */
    int nx = m->nx, ny = m->ny;
    Buf digits = {.arena = &c->tmp};
    size_t *at = arena_alloc(&c->tmp, ((size_t)nx + ny + 1) * sizeof *at);
    if (!at) return reject(c, "out of memory");
    for (int i = 0; i < nx + ny; i++) {
        at[i] = digits.size;
        w_mul(&t, i < nx ? &m->sx[i] : &m->sy[i - nx], &k);
        put_wide(&digits, &t);
    }
    at[nx + ny] = digits.size;
    if (digits.failed) return reject(c, "out of memory");
#define PUT_POINT(v)                                                          \
    do {                                                                      \
        int px = (v) % nx, py = nx + (v) / nx;                                \
        buf_put(out, digits.data + at[px], at[px + 1] - at[px]);              \
        buf_put(out, digits.data + at[py], at[py + 1] - at[py]);              \
    } while (0)

    Wide k2, area;
    w_mul(&k2, &k, &k);
    w_set_u64(&area, 0);
    for (int i = 0; i < m->nfaces; i++)
        if (i != m->exterior) w_add(&area, &area, &m->faces[i].area2);
    const Face *ext = &m->faces[m->exterior];
    buf_puts(out, "\nF");
    w_mul(&t, &area, &k2);
    put_wide(out, &t);
    w_mul(&t, &ext->perimeter, &k);
    put_wide(out, &t);
    for (int i = ext->n - 1; i >= 0; i--) PUT_POINT(ext->points[i]);
    PUT_POINT(ext->points[ext->n - 1]);
    for (int i = 0; i < m->nfaces; i++) {
        const Face *f = &m->faces[i];
        if (i == m->exterior) continue;
        buf_puts(out, "\nF");
        w_mul(&t, &f->area2, &k2);
        put_wide(out, &t);
        w_mul(&t, &f->perimeter, &k);
        put_wide(out, &t);
        for (int j = 0; j < f->n; j++) PUT_POINT(f->points[j]);
        PUT_POINT(f->points[0]);
    }
#undef PUT_POINT
    if (out->failed) return reject(c, "out of memory");
    return true;
}
