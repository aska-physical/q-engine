/* content.c: page content streams to stroke centerlines.
 *
 * This is a geometry reader, not a rasterizer. Strict mode accepts a vector
 * subset and never returns a partial list: text, images, transparency,
 * nonrectangular clips and unknown operators reject the whole page. Path
 * coordinates are transformed when constructed, width uses the graphics state
 * at paint time, and unpainted or fill-only paths roll back.
 *
 * Preview mode reads the same stream leniently so that a refused sheet can
 * still be shown. It skips what it cannot interpret and outlines fills. Its
 * output is never measured. */

enum {
    MAX_LINES = 2000000,
    MAX_BYTES = 128 * 1024 * 1024,
    MAX_DEPTH = 16,
    MAX_STACK = 128,
    MAX_STREAMS = 65536,
    MAX_DASH = 16
};

typedef struct { double x, y; } Pt;
typedef struct { Pt p, q; double width; } Line;
_Static_assert(sizeof(Line) == 5 * sizeof(double), "line ABI");
typedef struct { double a, b, c, d, e, f; } Matrix;
typedef struct { double x1, y1, x2, y2; } Rect;
typedef struct { double lengths[MAX_DASH], phase; size_t count; } Dash;
typedef struct { Matrix m; Rect clip; double width; Dash dash; } GState;

typedef struct {
    Pdf *pdf;
    Arena *out, *tmp;
    Line *lines;
    size_t size, capacity, decoded, streams, dash_steps;
    size_t texts, images; /* what preview mode stepped over */
    const PDict *layers;
    const char *error;
    bool lenient, fatal;
} Reader;

typedef struct {
    Reader *doc;
    GState state;
    Pt current, start;
    bool active, clipping, new_subpath;
    size_t path_start;
} Path;

/* An unsupported construct. Preview mode carries on without recording it. */
static bool fail(Reader *doc, const char *message) {
    if (!doc->lenient && !doc->error) doc->error = message;
    return false;
}

/* A resource limit. Both modes stop. */
static bool fatal(Reader *doc, const char *message) {
    doc->fatal = true;
    if (!doc->error) doc->error = message;
    return false;
}

static Pt transform(Matrix m, double x, double y) {
    return (Pt){m.a * x + m.c * y + m.e, m.b * x + m.d * y + m.f};
}

static bool concat(GState *state, const double m[6]) {
    Matrix t = state->m;
    Pt offset = transform(t, m[4], m[5]);
    Matrix r = {t.a * m[0] + t.c * m[1], t.b * m[0] + t.d * m[1],
                t.a * m[2] + t.c * m[3], t.b * m[2] + t.d * m[3], offset.x, offset.y};
    if (!(f_abs(r.a * r.d - r.b * r.c) > 1e-16 && f_abs(r.a) <= 1e9 && f_abs(r.b) <= 1e9 &&
          f_abs(r.c) <= 1e9 && f_abs(r.d) <= 1e9 && f_abs(r.e) <= 1e12 && f_abs(r.f) <= 1e12))
        return false;
    state->m = r;
    return true;
}

static bool good_point(Pt p) { return f_abs(p.x) <= 1e9 && f_abs(p.y) <= 1e9; }

static bool move_to(Path *path, Pt p) {
    path->active = path->new_subpath = true;
    path->current = path->start = p;
    return good_point(p);
}

static bool append(Reader *doc, Line line) {
    if (doc->size == doc->capacity) {
        if (doc->capacity == MAX_LINES) return fatal(doc, "PDF segment limit exceeded");
        size_t cap = doc->capacity ? 2 * doc->capacity : 4096;
        if (cap > MAX_LINES) cap = MAX_LINES;
        Line *lines = arena_grow(doc->out, doc->lines, doc->capacity * sizeof *lines, cap * sizeof *lines);
        if (!lines) return fatal(doc, "PDF segment allocation failed");
        doc->lines = lines;
        doc->capacity = cap;
    }
    doc->lines[doc->size++] = line;
    return true;
}

static bool line_to(Path *path, Pt q) {
    if (!path->active || !good_point(q) || path->clipping) return false;
    Pt p = path->current;
    if (p.x == q.x && p.y == q.y) return true;
    /* A negative pending width marks where the dash phase resets. */
    if (!append(path->doc, (Line){p, q, path->new_subpath ? -1 : 0})) return false;
    path->current = q;
    path->new_subpath = false;
    return true;
}

static Pt mid(Pt a, Pt b) { return (Pt){(a.x + b.x) * .5, (a.y + b.y) * .5}; }

/* The deviation of a Bezier from its linear interpolant is bounded by the
 * largest displacement of an interior control point. */
static bool cubic(Path *path, Pt b, Pt c, Pt d, int depth) {
    if (!path->active || !good_point(b) || !good_point(c) || !good_point(d)) return false;
    Pt a = path->current;
    if (f_hypot(3 * b.x - 2 * a.x - d.x, 3 * b.y - 2 * a.y - d.y) <= .12 &&
        f_hypot(3 * c.x - 2 * d.x - a.x, 3 * c.y - 2 * d.y - a.y) <= .12)
        return line_to(path, d);
    if (depth >= 16) return fail(path->doc, "PDF curve subdivision limit exceeded");
    Pt ab = mid(a, b), bc = mid(b, c), cd = mid(c, d);
    Pt x = mid(ab, bc), y = mid(bc, cd), z = mid(x, y);
    return cubic(path, ab, x, z, depth + 1) && cubic(path, y, cd, d, depth + 1);
}

static Rect intersect(Rect a, Rect b) {
    return (Rect){f_max(a.x1, b.x1), f_max(a.y1, b.y1), f_min(a.x2, b.x2), f_min(a.y2, b.y2)};
}

/* Clip the segment centerline by intersecting its parameter interval with
 * both axis slabs. Never change an endpoint that lies in the rectangle. */
static bool slab(double origin, double delta, double lo, double hi, double *t0, double *t1) {
    if (delta == 0) return lo <= origin && origin <= hi;
    double a = (lo - origin) / delta, b = (hi - origin) / delta;
    *t0 = f_max(*t0, f_min(a, b));
    *t1 = f_min(*t1, f_max(a, b));
    return *t0 < *t1;
}

static bool clip_line(Line *l, Rect r) {
    if (r.x1 >= r.x2 || r.y1 >= r.y2) return false;
    Pt p = l->p, q = l->q;
    if (r.x1 <= p.x && p.x <= r.x2 && r.y1 <= p.y && p.y <= r.y2 && r.x1 <= q.x && q.x <= r.x2 &&
        r.y1 <= q.y && q.y <= r.y2)
        return true;
    double t0 = 0, t1 = 1, dx = q.x - p.x, dy = q.y - p.y;
    if (!slab(p.x, dx, r.x1, r.x2, &t0, &t1) || !slab(p.y, dy, r.y1, r.y2, &t0, &t1)) return false;
    if (t0 != 0) l->p = (Pt){p.x + t0 * dx, p.y + t0 * dy};
    if (t1 != 1) l->q = (Pt){p.x + t1 * dx, p.y + t1 * dy};
    return true;
}

static bool rectangle(Path *path, Rect *box) {
    Reader *doc = path->doc;
    size_t n = doc->size - path->path_start;
    if (n != 3 && n != 4) return false;
    Line *s = doc->lines + path->path_start;
    Pt a = s[0].p, c = s[2].p;
    if (a.x == c.x || a.y == c.y) return false;
    for (size_t i = 0; i < n; i++) {
        if (i && s[i].width < 0) return false;
        Pt q = s[i].q, next = i + 1 == n ? a : s[i + 1].p;
        if (i < n - 1 || n == 4) {
            if (q.x != next.x || q.y != next.y) return false;
        }
        if (q.x != s[i].p.x && q.y != s[i].p.y) return false;
    }
    Pt b = s[0].q, d = s[2].q;
    if (!((b.x == c.x && b.y == a.y && d.x == a.x && d.y == c.y) ||
          (b.x == a.x && b.y == c.y && d.x == c.x && d.y == a.y)))
        return false;
    *box = (Rect){f_min(a.x, c.x), f_min(a.y, c.y), f_max(a.x, c.x), f_max(a.y, c.y)};
    return true;
}

static bool set_dash(GState *state, Dash pattern, double phase) {
    if (!(phase >= 0 && phase <= 1e12)) return false;
    if (pattern.count) {
        double total = 0;
        for (size_t i = 0; i < pattern.count; i++) {
            double n = pattern.lengths[i];
            if (!(n >= 0 && n <= 1e12)) return false;
            total += n;
        }
        if (total <= 0) return false;
        pattern.phase = f_fmod(phase, (pattern.count % 2 ? 2 : 1) * total);
    }
    state->dash = pattern;
    return true;
}

typedef struct { size_t index; double remaining; } DashCursor;

/* Advance the pattern by the entire user-space segment, even if clipped.
 * Odd-sized arrays alternate polarity as they wrap. Zero-length dots have
 * no centerline, just as for an ordinary zero-length stroke. */
static bool dashed_line(Reader *doc, GState *g, DashCursor *cursor, Line l, double length) {
    Dash *d = &g->dash;
    if (l.width < 0) *cursor = (DashCursor){0, d->lengths[0] - d->phase};
    double dx = l.q.x - l.p.x, dy = l.q.y - l.p.y;
    double width = g->width * length * f_abs(g->m.a * g->m.d - g->m.b * g->m.c) / f_hypot(dx, dy);
    if (!(width >= 0 && width <= 1e9) || !(length > 0)) return false;
    double pos = 0;
    while (pos < length) {
        if (++doc->dash_steps > 4 * (size_t)MAX_LINES) return fatal(doc, "PDF dash expansion limit exceeded");
        if (cursor->remaining <= 0) {
            cursor->remaining += d->lengths[++cursor->index % d->count];
            continue;
        }
        double next = f_min(length, pos + cursor->remaining);
        if (next <= pos) return false;
        if (cursor->index % 2 == 0) {
            double t = pos / length, u = next / length;
            Line part = {{l.p.x + dx * t, l.p.y + dy * t}, {l.p.x + dx * u, l.p.y + dy * u}, width};
            if (clip_line(&part, g->clip) && !append(doc, part)) return false;
        }
        cursor->remaining = next == length ? cursor->remaining - (length - pos) : 0;
        pos = next;
    }
    return true;
}

/* hair: preview only, outline a filled path with zero width. */
static bool paint(Path *path, bool stroke, bool hair) {
    Reader *doc = path->doc;
    GState *g = &path->state;
    Rect new_clip = g->clip;
    if (path->clipping) {
        Rect box;
        if (rectangle(path, &box)) new_clip = intersect(box, g->clip);
        else if (!doc->lenient) return fail(doc, "Unsupported nonrectangular PDF clip");
    }
    size_t end = doc->size;
    doc->size = path->path_start;
    if (stroke && g->dash.count && !hair) {
        /* Append after the source path while expanding, then compact. */
        Matrix m = g->m;
        DashCursor cursor = {0};
        doc->size = end;
        for (size_t i = path->path_start; i < end; i++) {
            Line l = doc->lines[i];
            double dx = l.q.x - l.p.x, dy = l.q.y - l.p.y;
            double length = f_hypot(m.d * dx - m.c * dy, m.a * dy - m.b * dx) / f_abs(m.a * m.d - m.b * m.c);
            if (!dashed_line(doc, g, &cursor, l, length)) {
                doc->size = path->path_start;
                return false;
            }
        }
        size_t count = doc->size - end;
        if (count) memmove(doc->lines + path->path_start, doc->lines + end, count * sizeof(Line));
        doc->size = path->path_start + count;
    } else if (stroke) {
        Matrix m = g->m;
        bool uniform = (m.a == m.d && m.b == -m.c) || (m.a == -m.d && m.b == m.c);
        double w = g->width * (m.b == 0 ? f_abs(m.a) : f_hypot(m.a, m.b));
        for (size_t i = path->path_start; i < end; i++) {
            Line l = doc->lines[i];
            if (!uniform) {
                /* Effective thickness normal to the transformed tangent. */
                double dx = l.q.x - l.p.x, dy = l.q.y - l.p.y;
                w = g->width * f_hypot(m.d * dx - m.c * dy, m.a * dy - m.b * dx) / f_hypot(dx, dy);
            }
            if (hair) w = 0;
            if (!(w >= 0 && w <= 1e9)) return false;
            l.width = w;
            if (clip_line(&l, g->clip)) doc->lines[doc->size++] = l;
        }
    }
    g->clip = new_clip;
    path->clipping = path->active = false;
    path->path_start = doc->size;
    return true;
}

static bool valid_rect(Rect r) {
    return r.x1 < r.x2 && r.y1 < r.y2 && good_point((Pt){r.x1, r.y1}) && good_point((Pt){r.x2, r.y2});
}

static bool graphics_state(Reader *doc, GState *state, const PDict *resources, const char *name) {
    const PDict *dict = get_dict(doc->pdf, get_dict(doc->pdf, resources, "ExtGState"), name);
    if (!dict) return false;
    for (u32 i = 0; i < dict->n; i++) {
        const char *key = dict->pairs[i].key;
        const PObj *val = &dict->pairs[i].val;
        if (str_eq(key, "LW")) {
            if (val->type != P_NUM || !(val->u.num >= 0)) return false;
            state->width = val->u.num;
        } else if (str_eq(key, "D")) {
            if (val->type != P_ARRAY || val->len != 2 || val->u.items[1].type != P_NUM) return false;
            const PObj *array = &val->u.items[0];
            if (array->type != P_ARRAY || array->len > MAX_DASH) return false;
            Dash pattern = {.count = array->len};
            for (u32 j = 0; j < array->len; j++) {
                if (array->u.items[j].type != P_NUM) return false;
                pattern.lengths[j] = array->u.items[j].u.num;
            }
            if (!set_dash(state, pattern, val->u.items[1].u.num)) return false;
        } else if (str_eq(key, "CA") || str_eq(key, "ca")) {
            if (val->type != P_NUM || val->u.num != 1) return false;
        } else if (str_eq(key, "BM")) {
            if (!dict_named(dict, key, "Normal") && !dict_named(dict, key, "Compatible")) return false;
        } else if (str_eq(key, "SMask")) {
            if (!dict_named(dict, key, "None")) return false;
        } else if (!str_eq(key, "Type") && !str_eq(key, "LC") && !str_eq(key, "LJ") && !str_eq(key, "ML") &&
                   !str_eq(key, "SA") && !str_eq(key, "RI") && !str_eq(key, "FL"))
            return false;
    }
    return true;
}

static bool contains(Reader *doc, const PDict *config, const char *key, u32 group, bool *found) {
    *found = false;
    if (!dict_type(config, key)) return true;
    const PObj *array = dict_array(config, key);
    if (!array) return false;
    for (u32 i = 0; i < array->len; i++) {
        u32 item = obj_ref(doc->pdf, &array->u.items[i]);
        if (!item) return false;
        if (item == group) *found = true;
    }
    return true;
}

/* Only static OCGs in the catalog's default configuration. Dynamic usage
 * policies and membership expressions cannot be resolved without a viewer. */
static bool layer_visibility(Reader *doc, u32 group, bool *visible) {
    const PDict *config = get_dict(doc->pdf, doc->layers, "D");
    const PDict *dict = group ? obj_dict(doc->pdf, group) : NULL;
    if (!config || !dict || !dict_named(dict, "Type", "OCG") || dict_type(config, "AS")) return false;
    bool known, on, off;
    if (!contains(doc, doc->layers, "OCGs", group, &known) || !known ||
        !contains(doc, config, "ON", group, &on) || !contains(doc, config, "OFF", group, &off) || (on && off))
        return false;
    bool base = !dict_type(config, "BaseState") || dict_named(config, "BaseState", "ON");
    if (!base && !dict_named(config, "BaseState", "OFF")) return false;
    *visible = on || (base && !off);
    return true;
}

static bool run(Reader *doc, u32 obj, const PDict *resources, GState initial, int depth);

static bool form(Reader *doc, GState state, const PDict *resources, const char *name, int depth) {
    const PDict *objects = get_dict(doc->pdf, resources, "XObject");
    u32 obj = objects ? dict_ref(doc->pdf, objects, name) : 0;
    const PDict *dict = obj_dict(doc->pdf, obj);
    if (!dict_named(dict, "Subtype", "Form")) {
        if (doc->lenient && dict_named(dict, "Subtype", "Image")) doc->images++;
        return fail(doc, "Unsupported PDF image or XObject");
    }
    if (dict_type(dict, "OC")) {
        bool visible;
        if (!layer_visibility(doc, dict_ref(doc->pdf, dict, "OC"), &visible))
            return fail(doc, "Unsupported PDF Form layer");
        if (!visible) return true;
    }
    if (dict_type(dict, "Group") && !doc->lenient) return fail(doc, "Unsupported PDF transparency group");
    if (dict_type(dict, "Matrix")) {
        double m[6];
        if (!array_numbers(dict_array(dict, "Matrix"), 6, m) || !concat(&state, m)) return false;
    }
    double b[4];
    if (!dict_rect(dict, "BBox", b)) return false;
    Rect box = {b[0], b[1], b[2], b[3]};
    if (!valid_rect(box)) return false;
    Matrix m = state.m;
    if ((m.a == 0 && m.d == 0) || (m.b == 0 && m.c == 0)) {
        Pt p = transform(m, box.x1, box.y1), q = transform(m, box.x2, box.y2);
        Rect clip = {f_min(p.x, q.x), f_min(p.y, q.y), f_max(p.x, q.x), f_max(p.y, q.y)};
        state.clip = intersect(state.clip, clip);
    } else if (!doc->lenient) return fail(doc, "Unsupported rotated PDF Form clip");
    if (dict_type(dict, "Resources")) {
        resources = get_dict(doc->pdf, dict, "Resources");
        if (!resources) return false;
    }
    return run(doc, obj, resources, state, depth + 1);
}

/* PDF character classes: 1 for white space, 2 for the other delimiters. */
static const u8 c_class[256] = {
    [0] = 1,   [' '] = 1, ['\n'] = 1, ['\r'] = 1, ['\t'] = 1, ['\f'] = 1, ['%'] = 2,
    ['/'] = 2, ['['] = 2, [']'] = 2,  ['('] = 2,  [')'] = 2,  ['<'] = 2,  ['>'] = 2,
};

static inline bool c_space(char c) {
    return c_class[(u8)c] & 1;
}

static inline bool c_delim(char c) {
    return c_class[(u8)c] != 0;
}

/* Single-pass, locale-independent PDF decimals. No exponent notation, NaN
 * or Inf. Count fractional digits separately for common CAD decimals. */
static bool number(const char **cursor, const char *end, double *value) {
    const char *s = *cursor;
    bool neg = *s == '-';
    if (neg || *s == '+') s++;
    const char *start = s;
    double v = 0;
    while (s < end && (unsigned)(*s - '0') < 10) v = v * 10 + (*s++ - '0');
    if (s < end && *s == '.') {
        const char *decimal = ++s;
        while (s < end && (unsigned)(*s - '0') < 10) v = v * 10 + (*s++ - '0');
        if (s == start + 1 || s - start > 32) return false;
        static const double scale[] = {1,    1e1,  1e2,  1e3,  1e4,  1e5,  1e6,  1e7,  1e8,  1e9,  1e10,
                                       1e11, 1e12, 1e13, 1e14, 1e15, 1e16, 1e17, 1e18, 1e19, 1e20, 1e21,
                                       1e22, 1e23, 1e24, 1e25, 1e26, 1e27, 1e28, 1e29, 1e30, 1e31};
        v /= scale[s - decimal];
    }
    if (s == start || s - start > 32 || (s < end && !c_delim(*s)) || v > 1e12) return false;
    *cursor = s;
    *value = neg ? -v : v;
    return true;
}

/* ---- Preview-mode token skipping -------------------------------------------- */

static const char *skip_literal(const char *s, const char *end) {
    int depth = 1;
    for (s++; s < end && depth; s++) {
        if (*s == '\\') s++;
        else if (*s == '(') depth++;
        else if (*s == ')') depth--;
    }
    return s < end ? s : end;
}

static const char *skip_angle(const char *s, const char *end) {
    if (end - s < 2 || s[1] != '<') {
        while (s < end && *s != '>') s++;
        return s < end ? s + 1 : end;
    }
    int depth = 0;
    while (s < end) {
        if (*s == '(') s = skip_literal(s, end);
        else if (end - s >= 2 && s[0] == '<' && s[1] == '<') depth++, s += 2;
        else if (end - s >= 2 && s[0] == '>' && s[1] == '>') {
            s += 2;
            if (!--depth) break;
        } else if (*s == '<') s = skip_angle(s, end);
        else s++;
    }
    return s;
}

static const char *skip_word(const char *s, const char *end) {
    if (s < end) s++;
    while (s < end && !c_delim(*s)) s++;
    return s;
}

/* Skip to just past the given operator, honoring strings. */
static const char *skip_past(const char *s, const char *end, const char *op) {
    size_t n = str_len(op);
    while (s < end) {
        if (c_space(*s)) s++;
        else if (*s == '(') s = skip_literal(s, end);
        else if (*s == '<') s = skip_angle(s, end);
        else if (*s == '%') while (s < end && *s != '\n' && *s != '\r') s++;
        else {
            const char *t = *s == '[' || *s == ']' || *s == '>' || *s == ')' ? s + 1 : skip_word(s, end);
            bool hit = (size_t)(t - s) == n && mem_eq(s, op, n);
            s = t;
            if (hit) break;
        }
    }
    return s;
}

static const char *skip_inline_image(const char *s, const char *end) {
    s = skip_past(s, end, "ID");
    for (; end - s >= 3; s++)
        if (c_space(s[0]) && s[1] == 'E' && s[2] == 'I' && (end - s == 3 || c_delim(s[3]))) return s + 3;
    return end;
}

static bool interpret(Reader *doc, const char *s, const char *end, GState initial, const PDict *resources,
                      int depth) {
    Path p = {.doc = doc, .state = initial, .path_start = doc->size};
    GState *stack = arena_alloc(doc->tmp, MAX_STACK * sizeof *stack), *g = &p.state;
    if (!stack) return fatal(doc, "PDF segment allocation failed");
    size_t sp = 0, n = 0, marks = 0;
    bool visible[MAX_STACK + 1] = {true};
    double a[6] = {0};
    char name[128] = {0}, property[128] = {0};
    int dash = 0;
    Dash pattern = {0};
    const bool lenient = doc->lenient;
    while (s < end) {
        if (c_space(*s)) {
            s++;
            continue;
        }
        if (*s == '%') {
            while (s < end && *s != '\n' && *s != '\r') s++;
            continue;
        }
        if (lenient) {
            if (*s == '(') {
                s = skip_literal(s, end);
                continue;
            }
            if (*s == '<') {
                s = skip_angle(s, end);
                continue;
            }
            if (*s == '>' || *s == ')' || *s == ']') {
                s++;
                continue;
            }
            if (*s == '[') {
                Dash list = {0};
                bool numeric = true;
                for (s++; s < end && *s != ']';) {
                    if (c_space(*s)) s++;
                    else if (*s == '(') s = skip_literal(s, end), numeric = false;
                    else if (*s == '<') s = skip_angle(s, end), numeric = false;
                    else if (numeric && list.count < MAX_DASH && number(&s, end, &list.lengths[list.count]))
                        list.count++;
                    else s = skip_word(s, end), numeric = false;
                }
                if (s < end) s++;
                if (numeric && !n && !name[0]) pattern = list, dash = 2;
                continue;
            }
        }
        if ((unsigned)(*s - '0') < 10 || *s == '.' || *s == '+' || *s == '-') {
            if (lenient) {
                double v;
                if (!number(&s, end, &v)) {
                    s = skip_word(s, end);
                    continue;
                }
                if (n == 6) memmove(a, a + 1, 5 * sizeof *a), n = 5;
                a[n++] = v;
                name[0] = property[0] = 0;
                continue;
            }
            if (dash == 1) {
                if (pattern.count == MAX_DASH || !number(&s, end, &pattern.lengths[pattern.count])) return false;
                pattern.count++;
                continue;
            }
            if (n >= 6 || name[0] || !number(&s, end, &a[n])) return false;
            n++;
            continue;
        }
        const char *start = s++;
        if (*start != '[' && *start != ']')
            while (s < end && !c_delim(*s)) s++;
        size_t len = (size_t)(s - start);
        bool painting = false;
        #define OP(k) (len == sizeof(k) - 1 && mem_eq(start, (k), sizeof(k) - 1))
        #define REQUIRE(cond) do { if (!(cond)) goto bad; } while (0)
        if (*start == '/' && !n && !property[0] && !dash) {
            bool escaped = false;
            for (size_t i = 0; i < len; i++) escaped = escaped || start[i] == '#';
            REQUIRE(len >= 2 && len <= sizeof(name) && !escaped);
            char *target = name[0] ? property : name;
            memcpy(target, start + 1, len - 1);
            target[len - 1] = 0;
            continue;
        }
        if (*start == '[' && !n && !name[0] && !dash) {
            dash = 1;
            pattern.count = 0;
            continue;
        }
        if (dash == 1) {
            if (*start != ']') return fail(doc, "Unsupported PDF dash pattern");
            dash = 2;
            continue;
        }
        if (lenient && OP("BT")) {
            doc->texts++;
            s = skip_past(s, end, "ET");
            goto reset;
        }
        if (lenient && OP("BI")) {
            doc->images++;
            s = skip_inline_image(s, end);
            goto reset;
        }
        if (name[0]) {
            if (property[0]) {
                REQUIRE(OP("BDC") && str_eq(name, "OC") && marks != MAX_STACK && !p.active);
                const PDict *props = get_dict(doc->pdf, resources, "Properties");
                bool show;
                if (!props || !layer_visibility(doc, dict_ref(doc->pdf, props, property), &show)) {
                    fail(doc, "Unsupported PDF layer configuration");
                    goto bad;
                }
                visible[marks + 1] = visible[marks] && show;
                marks++;
                property[0] = 0;
            } else if (OP("Do") && !p.active) {
                if (visible[marks] && !form(doc, *g, resources, name, depth)) goto bad;
                p.path_start = doc->size;
            } else if (OP("BMC") && !str_eq(name, "OC") && marks < MAX_STACK) {
                visible[marks + 1] = visible[marks];
                marks++;
            } else if (OP("gs")) {
                if (!graphics_state(doc, g, resources, name)) {
                    fail(doc, "Unsupported PDF graphics state");
                    goto bad;
                }
            } else if (!OP("ri") && !OP("CS") && !OP("cs")) {
                fail(doc, "Unsupported named PDF operator or graphics state");
                goto bad;
            }
            name[0] = 0;
        } else if (dash) {
            REQUIRE(OP("d") && n == 1 && set_dash(g, pattern, a[0]));
            dash = 0;
        } else if (OP("m") && n == 2 && !p.clipping) {
            REQUIRE(move_to(&p, transform(g->m, a[0], a[1])));
        } else if (OP("l") && n == 2) {
            REQUIRE(line_to(&p, transform(g->m, a[0], a[1])));
        } else if (OP("h") && !n) {
            REQUIRE(line_to(&p, p.start));
            p.new_subpath = true;
        } else if (OP("re") && n == 4 && !p.clipping) {
            REQUIRE(move_to(&p, transform(g->m, a[0], a[1])) &&
                    line_to(&p, transform(g->m, a[0] + a[2], a[1])) &&
                    line_to(&p, transform(g->m, a[0] + a[2], a[1] + a[3])) &&
                    line_to(&p, transform(g->m, a[0], a[1] + a[3])) && line_to(&p, p.start));
            p.new_subpath = true;
        } else if ((OP("c") && n == 6) || ((OP("v") || OP("y")) && n == 4)) {
            Pt b = OP("v") ? p.current : transform(g->m, a[0], a[1]);
            Pt c = OP("v") ? transform(g->m, a[0], a[1]) : transform(g->m, a[2], a[3]);
            REQUIRE(cubic(&p, b, c, transform(g->m, a[n - 2], a[n - 1]), 0));
        } else if (!n && (OP("W") || OP("W*")) && p.active && !p.clipping) {
            p.clipping = true;
        } else if (!n && (OP("S") || OP("B") || OP("B*") || OP("s") || OP("b") || OP("b*"))) {
            painting = true;
            REQUIRE(!((*start == 's' || *start == 'b') && !line_to(&p, p.start)));
            REQUIRE(paint(&p, visible[marks], false));
        } else if (!n && (OP("n") || OP("f") || OP("F") || OP("f*"))) {
            painting = true;
            bool outline = lenient && *start != 'n' && visible[marks] && !p.clipping;
            REQUIRE(paint(&p, outline, outline));
        } else if (OP("cm") && n == 6) {
            REQUIRE(concat(g, a));
        } else if (OP("w") && n == 1 && a[0] >= 0) {
            g->width = a[0];
        } else if (OP("q") && !n && sp < MAX_STACK) {
            stack[sp++] = *g;
        } else if (OP("Q") && !n && sp) {
            *g = stack[--sp];
        } else if (OP("EMC") && !n && marks && !p.active) {
            marks--;
        } else if ((n == 1 && (OP("g") || OP("G") || OP("J") || OP("j") || OP("M") || OP("i"))) ||
                   (n == 3 && (OP("rg") || OP("RG"))) || (n == 4 && (OP("k") || OP("K"))) ||
                   (n && (OP("SC") || OP("sc") || OP("SCN") || OP("scn")))) {
            /* Colors, joins and caps do not alter the centerline. */
        } else {
            fail(doc, "Malformed or unsupported PDF content operator");
            goto bad;
        }
        n = 0;
        continue;
    bad:
        if (!lenient || doc->fatal) return false;
        if (painting || OP("n") || OP("S") || OP("f")) {
            doc->size = p.path_start;
            p.active = p.clipping = false;
        }
        if ((OP("BDC") || OP("BMC")) && marks < MAX_STACK) {
            visible[marks + 1] = visible[marks];
            marks++;
        }
    reset:
        n = 0;
        dash = 0;
        name[0] = property[0] = 0;
        #undef OP
        #undef REQUIRE
    }
    if (lenient) {
        doc->size = p.path_start;
        return !doc->fatal;
    }
    return !(n || sp || marks || name[0] || dash || p.active);
}

/* Decoded bytes of one content stream, charged against the page budget. */
static const u8 *content_bytes(Reader *doc, u32 obj, size_t *len) {
    XRef *x = obj ? pdf_load(doc->pdf, obj) : NULL;
    if (!x || !x->stream) return NULL;
    size_t limit = MAX_BYTES - doc->decoded;
    const u8 *data = pdf_stream(doc->pdf, x, doc->tmp, limit, len);
    if (!data || *len > limit) return NULL;
    doc->decoded += *len;
    return data;
}

static bool run(Reader *doc, u32 obj, const PDict *resources, GState initial, int depth) {
    if (depth > MAX_DEPTH) return fail(doc, "PDF Form nesting limit exceeded");
    const PDict *dict = obj_dict(doc->pdf, obj);
    const PObj *contents = NULL;
    size_t count = 1;
    if (!depth) {
        contents = dict_array(dict, "Contents");
        u32 single = dict_ref(doc->pdf, dict, "Contents");
        if (!contents && single) {
            XRef *x = pdf_load(doc->pdf, single);
            if (x && x->value.type == P_ARRAY) contents = &x->value;
        }
        count = contents ? contents->len : single ? 1 : 0;
    }
    if (count > MAX_STREAMS - doc->streams) return fatal(doc, "PDF stream limit exceeded");
    doc->streams += count;
    const u8 *data = NULL;
    size_t size = 0;
    bool ok = true;
    if (count == 1) {
        u32 stream = depth ? obj : contents ? obj_ref(doc->pdf, &contents->u.items[0])
                                            : dict_ref(doc->pdf, dict, "Contents");
        data = content_bytes(doc, stream, &size);
        ok = data != NULL;
    } else if (count) {
        /* Streams of one page join with white space between them. */
        u8 *buf = NULL;
        size_t capacity = 0;
        for (size_t i = 0; ok && i < count; i++) {
            size_t n = 0;
            const u8 *part = content_bytes(doc, obj_ref(doc->pdf, &contents->u.items[i]), &n);
            if (!part) {
                ok = false;
                break;
            }
            if (size + n + 1 > capacity) {
                size_t cap = capacity ? capacity : 16384;
                while (cap < size + n + 1) cap *= 2;
                u8 *grown = arena_alloc(doc->tmp, cap);
                if (!grown) {
                    ok = false;
                    break;
                }
                if (size) memcpy(grown, buf, size);
                buf = grown;
                capacity = cap;
            }
            memcpy(buf + size, part, n);
            size += n;
            buf[size++] = '\n';
        }
        data = buf;
    }
    if (ok && size) ok = interpret(doc, (const char *)data, (const char *)data + size, initial, resources, depth);
    if (!ok && doc->lenient && !doc->fatal) return depth > 0 ? false : true;
    return ok || fail(doc, "Malformed PDF page or stream limit exceeded");
}

/* Read one page. On success the reader holds its stroke list. box receives
 * the crop region whenever the page geometry was found, even on failure. */
static bool read_page(Reader *doc, size_t number, double box[4]) {
    Pdf *pdf = doc->pdf;
    if (number >= pdf->page_count) return fail(doc, "PDF page index out of range");
    doc->layers = get_dict(pdf, pdf->catalog, "OCProperties");
    u32 page = pdf->pages[number];
    const PDict *dict = obj_dict(pdf, page);
    if (!dict) return false;
    double unit = dict_type(dict, "UserUnit") ? dict_number(dict, "UserUnit") : 1;
    if (!(unit > 0 && unit <= 75000)) return fail(doc, "Invalid PDF UserUnit");
    Rect media = {0}, crop = {0};
    const PDict *resources = NULL;
    for (int depth = 0; dict; depth++) {
        if (depth > MAX_DEPTH) return fail(doc, "PDF page tree limit exceeded");
        double r[4];
        if (!valid_rect(media) && dict_type(dict, "MediaBox")) {
            if (!dict_rect(dict, "MediaBox", r)) return false;
            media = (Rect){r[0], r[1], r[2], r[3]};
            if (!valid_rect(media)) return false;
        }
        if (!valid_rect(crop) && dict_type(dict, "CropBox")) {
            if (!dict_rect(dict, "CropBox", r)) return false;
            crop = (Rect){r[0], r[1], r[2], r[3]};
            if (!valid_rect(crop)) return false;
        }
        if (!resources && dict_type(dict, "Resources")) {
            resources = get_dict(pdf, dict, "Resources");
            if (!resources) return false;
        }
        dict = get_dict(pdf, dict, "Parent");
    }
    if (!valid_rect(media)) return fail(doc, "Invalid PDF MediaBox");
    Rect clip = valid_rect(crop) ? intersect(media, crop) : media;
    clip.x1 *= unit;
    clip.x2 *= unit;
    clip.y1 *= unit;
    clip.y2 *= unit;
    if (!valid_rect(clip)) return fail(doc, "Invalid PDF CropBox");
    box[0] = clip.x1;
    box[1] = clip.y1;
    box[2] = clip.x2;
    box[3] = clip.y2;
    GState state = {.m = {unit, 0, 0, unit, 0, 0}, .clip = clip, .width = 1};
    return run(doc, page, resources, state, 0);
}
