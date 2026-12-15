/* engine.c: the fail-closed takeoff pipeline and its JSON report.
 *
 *   pdf          strict vector reader: page content to stroke centerlines
 *   geometry     stroke partition, double-wall pairing, doors and windows
 *   scale        lettering, title scale and the graphic scale bar
 *   x_chain      overall and subdivision dimensions across the plan
 *   y_chain      the same along the other axis
 *   rooms        exact wall arrangement, rooms, independent chamber flood
 *   certificate  lattice encoding and the independent acceptance check
 *
 * A sheet is ACCEPTED only when every stage agrees. Otherwise the report
 * names the stage, the reason and the region that needs a person's eyes,
 * and no measurement is returned at all. */

#define QE_VERSION "1.0.0"

typedef struct {
    int page;
    bool has_box, has_region, has_stats, preview;
    BBox pagebox, region;
    int strokes, hatch, runs, rotate;
    size_t texts, images; /* skipped by the preview reader */
    Plan plan;
    Lettering text;
    Graphic bar;
    Chain x, y;
    Takeoff model;
    Buf cert;
    char sha[65];
} Sheet;

typedef struct {
    Pdf pdf;
    bool open, ready;
    const char *open_error;
    Ctx ctx;
    Sheet sheet;
    Arena report;
    Buf json;
    const Line *lines;
    size_t nlines;
} Engine;

static Engine engine;

static bool valid_box(const double b[4]) { return b[0] < b[2] && b[1] < b[3]; }

/* The page's display rotation, clockwise in degrees. Measurement ignores it:
 * the engine works in unrotated page axes. Viewers need it to show the
 * sheet the right way up. */
static int page_rotation(Pdf *pdf, size_t number) {
    if (number >= pdf->page_count) return 0;
    const PDict *dict = obj_dict(pdf, pdf->pages[number]);
    for (int depth = 0; dict && depth <= MAX_DEPTH; depth++) {
        if (dict_type(dict, "Rotate") == P_NUM) {
            double r = dict_number(dict, "Rotate");
            if (!(r >= -3600 && r <= 3600) || f_fmod(r, 90) != 0) return 0;
            return (((int)r % 360) + 360) % 360;
        }
        dict = get_dict(pdf, dict, "Parent");
    }
    return 0;
}

/* Exact arithmetic outgrew its fixed width. Nothing sane does this. */
static bool precise(Ctx *c) {
    return wide_overflow ? reject(c, "numeric precision limit exceeded") : true;
}

static bool measure_sheet(Engine *e, Sheet *s, int page, double weight) {
    Ctx *c = &e->ctx;
    c->stage = "pdf";
    if (!e->open) return reject(c, e->open_error ? e->open_error : "Invalid or unreadable PDF");
    if (page < 0) return reject(c, "Invalid PDF page number");
    s->rotate = page_rotation(&e->pdf, (size_t)page);
    Reader reader = {.pdf = &e->pdf, .out = &c->page, .tmp = &c->tmp};
    double box[4] = {0, 0, 0, 0};
    bool ok = read_page(&reader, (size_t)page, box);
    if (valid_box(box)) {
        s->has_box = s->has_region = true;
        s->pagebox = s->region = (BBox){box[0], box[1], box[2], box[3]};
    }
    if (!ok || reader.error) return reject(c, reader.error ? reader.error : "Invalid or unreadable PDF");
    e->lines = reader.lines;
    e->nlines = reader.size;
    arena_release(&c->tmp);

    c->stage = "geometry";
    if (!f_finite(weight) || weight <= 0) return reject(c, "invalid wall lineweight threshold");
    size_t n = reader.size;
    if (!n || n > 1000000) return reject(c, "empty or excessive page geometry");
    double *ink = arena_alloc(&c->page, n * 4 * sizeof(double));
    Segment *aux = arena_alloc(&c->page, n * sizeof(Segment));
    Run *groups = arena_alloc(&c->tmp, n * sizeof(Run));
    if (!ink || !aux || !groups) return reject(c, "out of memory");
    int counts[3];
    if (!cluster(&c->tmp, (const Segment *)reader.lines, (int)n, weight, ink, groups, aux, counts))
        return reject(c, "invalid stroke stream");
    TextRun *runs = arena_alloc(&c->tmp, ((size_t)counts[0] + 1) * sizeof(TextRun));
    if (!runs) return reject(c, "out of memory");
    int nruns = 0;
    for (int i = 0; i < counts[0]; i++) {
        Run g = groups[i];
        double least = f_min(g.box.r - g.box.l, g.box.t - g.box.b);
        if (g.count < 6 || g.count > 16384 || !(3 <= least && least <= 20)) continue;
        runs[nruns++] = (TextRun){{g.box.l, g.box.b, g.box.r, g.box.t}, ink + 4 * g.start, g.count};
    }
    if (!sort_stable(&c->tmp, runs, (size_t)nruns, sizeof *runs, run_cmp)) return reject(c, "out of memory");
    s->has_stats = true;
    s->strokes = (int)n;
    s->hatch = counts[2];
    s->runs = nruns;
    if (!plan_build(c, &s->plan, aux, counts[1], weight)) return false;

    c->stage = "scale";
    if (!lettering(c, runs, nruns, s->pagebox, &s->text)) return false;
    if (!graphic(c, &s->plan, &s->text, &s->bar) || !precise(c)) return false;
    c->stage = "x_chain";
    if (!chain(c, &s->plan, 0, &s->text, &s->x) || !precise(c)) return false;
    c->stage = "y_chain";
    if (!chain(c, &s->plan, 1, &s->text, &s->y) || !precise(c)) return false;
    for (int i = 0; i < s->text.ndims; i++)
        if (s->text.dims[i].live) return review(c, "unassociated dimension", s->text.dims[i].bbox);

    s->region = s->plan.bbox;
    c->stage = "rooms";
    if (!analyze(c, &s->plan, s->x.coords, s->y.coords, &s->model) || !precise(c)) return false;

    c->stage = "certificate";
    s->cert = (Buf){.arena = &c->page};
    SpanList chains[3] = {{s->x.spans, s->x.nspans}, {s->y.spans, s->y.nspans}, {s->bar.spans, s->bar.n}};
    if (!certificate(c, &s->text.scale, chains, &s->model, &s->cert) || !precise(c)) return false;
    if (s->cert.size > (size_t)1 << 21 || !certificate_check(&c->tmp, s->cert.data, s->cert.size))
        return reject(c, "independent circuit or measurement check failed");
    sha256((const u8 *)s->cert.data, s->cert.size, s->sha);
    return true;
}

/* ---- JSON ------------------------------------------------------------------ */

static void js_text(Buf *b, const char *s, size_t n) {
    static const char hex[] = "0123456789abcdef";
    buf_putc(b, '"');
    for (size_t i = 0; i < n; i++) {
        u8 ch = (u8)s[i];
        if (ch == '"' || ch == '\\') {
            buf_putc(b, '\\');
            buf_putc(b, (char)ch);
        } else if (ch == '\n') buf_puts(b, "\\n");
        else if (ch < 0x20 || ch > 0x7e) {
            buf_puts(b, "\\u00");
            buf_putc(b, hex[ch >> 4]);
            buf_putc(b, hex[ch & 15]);
        } else
            buf_putc(b, (char)ch);
    }
    buf_putc(b, '"');
}

static void js_str(Buf *b, const char *s) { js_text(b, s, str_len(s)); }

static void js_box(Buf *b, BBox box) {
    buf_putc(b, '[');
    buf_f64(b, box.x0);
    buf_putc(b, ',');
    buf_f64(b, box.y0);
    buf_putc(b, ',');
    buf_f64(b, box.x1);
    buf_putc(b, ',');
    buf_f64(b, box.y1);
    buf_putc(b, ']');
}

static void js_pair(Buf *b, int axis, double along, double across) {
    buf_putc(b, '[');
    buf_f64(b, axis ? across : along);
    buf_putc(b, ',');
    buf_f64(b, axis ? along : across);
    buf_putc(b, ']');
}

static void js_rat(Buf *b, const Rat *q) {
    buf_putc(b, '"');
    buf_rat(b, q);
    buf_putc(b, '"');
}

/* value / (scale * unit^power) as a reduced fraction string. */
static void js_lattice(Buf *b, const Wide *value, const Wide *unit, int power, int scale) {
    Rat q;
    q.num = *value;
    w_set_u64(&q.den, (u64)scale);
    for (int i = 0; i < power; i++) w_mul(&q.den, &q.den, unit);
    q_norm(&q);
    js_rat(b, &q);
}

static void js_dimensions(Buf *b, const Chain *chain, int axis) {
    buf_putc(b, '[');
    for (int k = 0; k < chain->nspans; k++) {
        const Record *r = &chain->records[k];
        if (k) buf_putc(b, ',');
        buf_puts(b, "{\"bbox\":");
        js_box(b, r->label->bbox);
        buf_puts(b, ",\"text\":");
        js_text(b, r->label->text, (size_t)r->label->len);
        buf_puts(b, ",\"angle\":");
        buf_i64(b, r->label->angle);
        buf_puts(b, ",\"anchors\":[");
        js_pair(b, axis, r->a, r->row);
        buf_putc(b, ',');
        js_pair(b, axis, r->b, r->row);
        buf_puts(b, "],\"wall_anchors\":[");
        js_pair(b, axis, r->a, r->wall);
        buf_putc(b, ',');
        js_pair(b, axis, r->b, r->wall);
        buf_puts(b, "],\"inches\":");
        js_rat(b, &chain->spans[k].value);
        buf_puts(b, r->overall ? ",\"overall\":true}" : ",\"overall\":false}");
    }
    buf_putc(b, ']');
}

typedef struct {
    Buf text;
    size_t *at;
    int nx;
} Stations;

static void js_station(Buf *b, const Stations *st, int index) {
    buf_put(b, st->text.data + st->at[index], st->at[index + 1] - st->at[index]);
}

static void js_walk(Buf *b, const Stations *st, const Face *f, bool exact) {
    buf_putc(b, '[');
    for (int i = 0; i < f->n; i++) {
        int x = f->points[i] % st->nx, y = f->points[i] / st->nx;
        if (i) buf_putc(b, ',');
        buf_putc(b, '[');
        if (exact) {
            js_station(b, st, x);
            buf_putc(b, ',');
            js_station(b, st, st->nx + y);
        } else {
            buf_i64(b, x);
            buf_putc(b, ',');
            buf_i64(b, y);
        }
        buf_putc(b, ']');
    }
    buf_putc(b, ']');
}

static void js_accepted(Engine *e, Buf *b) {
    Sheet *s = &e->sheet;
    const Plan *plan = &s->plan;
    const Takeoff *m = &s->model;
    int nx = m->nx, ny = m->ny;

    buf_puts(b, ",\"scale\":");
    js_rat(b, &s->text.scale);
    buf_puts(b, ",\"title\":{\"text\":");
    js_text(b, s->text.title.text, (size_t)s->text.title.len);
    buf_puts(b, ",\"bbox\":");
    js_box(b, s->text.title.bbox);
    buf_puts(b, "},\"graphic_scale\":{\"bbox\":");
    js_box(b, s->bar.bbox);
    buf_puts(b, ",\"points\":[");
    for (int i = 0; i < s->bar.n; i++) {
        if (i) buf_putc(b, ',');
        buf_f64(b, s->bar.points[i]);
    }
    buf_puts(b, "],\"values\":[");
    for (int i = 0; i < s->bar.n; i++) {
        if (i) buf_putc(b, ',');
        js_rat(b, &s->bar.values[i]);
    }
    buf_puts(b, "]},\"dimensions\":{\"x\":");
    js_dimensions(b, &s->x, 0);
    buf_puts(b, ",\"y\":");
    js_dimensions(b, &s->y, 1);
    buf_puts(b, "},\"model_origin_pt\":[");
    buf_f64(b, plan->levels[0][0]);
    buf_putc(b, ',');
    buf_f64(b, plan->levels[1][0]);
    buf_putc(b, ']');

    /* Each station is quoted many times. Render its exact position once. */
    Stations st = {.text = {.arena = &e->ctx.tmp}, .nx = nx};
    st.at = arena_alloc(&e->ctx.tmp, ((size_t)nx + ny + 1) * sizeof *st.at);
    if (!st.at) {
        b->failed = true;
        return;
    }
    for (int i = 0; i < nx + ny; i++) {
        st.at[i] = st.text.size;
        js_rat(&st.text, i < nx ? &s->x.coords[i] : &s->y.coords[i - nx]);
    }
    st.at[nx + ny] = st.text.size;
    if (st.text.failed) {
        b->failed = true;
        return;
    }

    /* The level grid ties exact model inches back to paper for display. */
    buf_puts(b, ",\"grid\":{");
    for (int axis = 0; axis < 2; axis++) {
        buf_puts(b, axis ? ",\"y\":{\"pt\":[" : "\"x\":{\"pt\":[");
        for (int i = 0; i < plan->nlevels[axis]; i++) {
            if (i) buf_putc(b, ',');
            buf_f64(b, plan->levels[axis][i]);
        }
        buf_puts(b, "],\"inches\":[");
        for (int i = 0; i < plan->nlevels[axis]; i++) {
            if (i) buf_putc(b, ',');
            js_station(b, &st, axis ? nx + i : i);
        }
        buf_puts(b, "]}");
    }
    buf_putc(b, '}');

    Wide area;
    w_set_u64(&area, 0);
    buf_puts(b, ",\"takeoff\":{\"rooms\":[");
    for (int i = 0, first = 1; i < m->nfaces; i++) {
        const Face *f = &m->faces[i];
        if (i == m->exterior) continue;
        if (!first) buf_putc(b, ',');
        first = 0;
        buf_puts(b, "{\"vertices\":");
        js_walk(b, &st, f, true);
        buf_puts(b, ",\"area\":");
        js_lattice(b, &f->area2, &m->unit, 2, 2);
        buf_puts(b, ",\"perimeter\":");
        js_lattice(b, &f->perimeter, &m->unit, 1, 1);
        buf_puts(b, ",\"corners\":");
        js_walk(b, &st, f, false);
        buf_putc(b, '}');
        w_add(&area, &area, &f->area2);
    }
    buf_puts(b, "],\"wall_length\":");
    js_lattice(b, &m->length, &m->unit, 1, 1);
    buf_puts(b, ",\"edges\":[");
    for (int i = 0; i < m->nedges; i++) {
        GridEdge g = m->edges[i];
        if (i) buf_putc(b, ',');
        buf_putc(b, '[');
        js_station(b, &st, g.x);
        buf_putc(b, ',');
        js_station(b, &st, nx + g.y);
        buf_putc(b, ',');
        js_station(b, &st, g.s);
        buf_putc(b, ',');
        js_station(b, &st, nx + g.t);
        buf_putc(b, ']');
    }
    buf_puts(b, "],\"exterior\":");
    js_walk(b, &st, &m->faces[m->exterior], true);
    buf_puts(b, ",\"exterior_corners\":");
    js_walk(b, &st, &m->faces[m->exterior], false);
    buf_puts(b, ",\"area\":");
    js_lattice(b, &area, &m->unit, 2, 2);
    int doors = 0;
    for (int i = 0; i < plan->nopenings; i++) doors += plan->openings[i].door;
    buf_puts(b, ",\"doors\":");
    buf_i64(b, doors);
    buf_puts(b, ",\"windows\":");
    buf_i64(b, plan->nopenings - doors);
    buf_puts(b, ",\"openings\":[");
    for (int i = 0; i < plan->nopenings; i++) {
        if (i) buf_putc(b, ',');
        buf_puts(b, plan->openings[i].door ? "{\"kind\":\"door\",\"bbox\":" : "{\"kind\":\"window\",\"bbox\":");
        js_box(b, plan->openings[i].bbox);
        buf_putc(b, '}');
    }
    buf_puts(b, "]},\"notes\":[");
    for (int i = 0; i < s->text.nnotes; i++) {
        const Note *note = &s->text.notes[i];
        if (i) buf_putc(b, ',');
        buf_puts(b, "{\"bbox\":");
        js_box(b, note->bbox);
        buf_puts(b, ",\"text\":");
        js_text(b, note->text, (size_t)note->len);
        buf_puts(b, ",\"angle\":");
        buf_i64(b, note->angle);
        buf_putc(b, '}');
    }
    buf_puts(b, "],\"certificate_sha256\":");
    js_str(b, s->sha);
    buf_puts(b, ",\"certificate\":");
    js_text(b, s->cert.data, s->cert.size);
}

static void js_report(Engine *e, bool accepted) {
    Sheet *s = &e->sheet;
    Ctx *c = &e->ctx;
    Buf *b = &e->json;
    buf_puts(b, "{\"engine\":\"q-engine " QE_VERSION "\",\"status\":");
    js_str(b, accepted ? "ACCEPTED" : "ABSTAIN_NEEDS_REVIEW");
    buf_puts(b, ",\"page\":");
    buf_i64(b, s->page);
    buf_puts(b, ",\"pages\":");
    buf_i64(b, e->open ? (i64)e->pdf.page_count : 0);
    buf_puts(b, ",\"rotate\":");
    buf_i64(b, s->rotate);
    buf_puts(b, ",\"page_bbox\":");
    if (s->has_box) js_box(b, s->pagebox);
    else buf_puts(b, "null");
    buf_puts(b, ",\"stats\":{");
    if (s->has_stats) {
        buf_puts(b, "\"strokes\":");
        buf_i64(b, s->strokes);
        buf_puts(b, ",\"hatch\":");
        buf_i64(b, s->hatch);
        buf_puts(b, ",\"runs\":");
        buf_i64(b, s->runs);
    }
    buf_putc(b, '}');
    if (accepted) js_accepted(e, b);
    else {
        /* What the lenient reader stepped over, so a refusal can be explained. */
        buf_puts(b, ",\"preview\":");
        buf_puts(b, s->preview ? "true" : "false");
        buf_puts(b, ",\"found\":{\"text\":");
        buf_u64(b, s->texts);
        buf_puts(b, ",\"images\":");
        buf_u64(b, s->images);
        buf_puts(b, ",\"strokes\":");
        buf_u64(b, e->nlines);
        buf_putc(b, '}');
        buf_puts(b, ",\"review\":[{\"stage\":");
        js_str(b, c->stage);
        buf_puts(b, ",\"reason\":");
        js_str(b, c->reason ? c->reason : "unexplained refusal");
        buf_puts(b, ",\"bbox\":");
        if (c->boxed) js_box(b, c->box);
        else if (s->has_region) js_box(b, s->region);
        else buf_puts(b, "null");
        buf_puts(b, "}]");
    }
    buf_putc(b, '}');
    buf_putc(b, '\0');
}

/* ---- Public interface ------------------------------------------------------ */

#define QE_API __attribute__((visibility("default")))

QE_API const char *qe_version(void) { return QE_VERSION; }

QE_API void qe_close(void) {
    Engine *e = &engine;
    if (e->open) pdf_close(&e->pdf);
    arena_release(&e->ctx.page);
    arena_release(&e->ctx.tmp);
    arena_release(&e->report);
    bool ready = e->ready;
    *e = (Engine){.ready = ready};
}

/* Parse a PDF held by the caller until qe_close. Returns its page count, or
 * zero when it cannot be opened: qe_error then says why. */
QE_API int qe_open(const unsigned char *data, size_t len) {
    Engine *e = &engine;
    qe_close();
    if (!e->ready) e->ready = bank_init();
    if (!e->ready) {
        e->open_error = "out of memory";
        return 0;
    }
    if (!data || !pdf_open(&e->pdf, data, len)) {
        e->open_error = e->pdf.error ? e->pdf.error : "Invalid or unreadable PDF";
        pdf_close(&e->pdf);
        return 0;
    }
    e->open = true;
    return (int)e->pdf.page_count;
}

QE_API const char *qe_error(void) { return engine.open_error ? engine.open_error : ""; }

/* Measure one zero-based page. Returns 1 when the sheet is accepted and 0
 * when it needs review. Either way qe_result holds the JSON report. */
QE_API int qe_takeoff(int page, double wall_weight) {
    Engine *e = &engine;
    Ctx *c = &e->ctx;
    arena_release(&c->page);
    arena_release(&c->tmp);
    arena_release(&e->report);
    *c = (Ctx){0};
    e->sheet = (Sheet){.page = page};
    e->lines = NULL;
    e->nlines = 0;
    e->json = (Buf){.arena = &e->report};
    wide_overflow = false;
    bool accepted = measure_sheet(e, &e->sheet, page, wall_weight);
    if (accepted && wide_overflow) accepted = reject(c, "numeric precision limit exceeded");
    if (!accepted && str_eq(c->stage, "pdf")) {
        /* Nothing was measured. Read again leniently so the sheet can be shown. */
        e->lines = NULL;
        e->nlines = 0;
        arena_release(&c->page);
        arena_release(&c->tmp);
        if (e->open && page >= 0 && (size_t)page < e->pdf.page_count) {
            Reader reader = {.pdf = &e->pdf, .out = &c->page, .tmp = &c->tmp, .lenient = true};
            double box[4] = {0, 0, 0, 0};
            read_page(&reader, (size_t)page, box);
            e->lines = reader.lines;
            e->nlines = reader.size;
            e->sheet.preview = true;
            e->sheet.texts = reader.texts;
            e->sheet.images = reader.images;
        }
    }
    js_report(e, accepted);
    arena_release(&c->tmp);
    if (e->json.failed) {
        static const char oom[] = "{\"status\":\"ABSTAIN_NEEDS_REVIEW\",\"page\":0,\"pages\":0,\"page_bbox\":null,"
                                  "\"stats\":{},\"preview\":false,\"found\":{\"text\":0,\"images\":0,\"strokes\":0},\"review\":[{\"stage\":\"pdf\","
                                  "\"reason\":\"out of memory\",\"bbox\":null}]}";
        e->json = (Buf){.data = (char *)oom, .size = sizeof oom};
        return 0;
    }
    return accepted;
}

QE_API const char *qe_result(void) { return engine.json.data ? engine.json.data : ""; }
QE_API size_t qe_result_len(void) { return engine.json.size ? engine.json.size - 1 : 0; }

/* The page's strokes for display: x0 y0 x1 y1 width, five doubles each, in
 * unrotated page points. After a strict-read refusal these come from the
 * lenient reader and are a preview only. */
QE_API const double *qe_strokes(void) { return (const double *)engine.lines; }
QE_API size_t qe_stroke_count(void) { return engine.nlines; }
