/* pdf.c: the PDF container, read in place from the caller's bytes.
 *
 * Classic and stream cross-reference sections, incremental updates, object
 * streams, Flate, ASCII and run-length filters with PNG and TIFF predictors,
 * and the page tree. Encrypted files and damaged cross-references are
 * refused. Accessors mirror the direct-versus-indirect distinctions that the
 * content interpreter relies on. */

typedef enum { P_NONE, P_NULL, P_BOOL, P_NUM, P_NAME, P_STR, P_ARRAY, P_DICT, P_REF } PType;

typedef struct PObj PObj;
typedef struct PDict PDict;

struct PObj {
    u8 type;
    bool flag; /* boolean value, or the number was written as an integer */
    u16 gen;
    u32 len; /* bytes of a name or string, items of an array */
    union {
        double num;
        const char *s;
        PObj *items;
        PDict *dict;
        u32 ref;
    } u;
};

typedef struct {
    const char *key;
    PObj val;
} PPair;

struct PDict {
    u32 n;
    PPair *pairs; /* sorted by key, unique */
};

typedef struct {
    const u8 *data;
    size_t len;
    u32 n, first;
    u32 *nums, *offs;
} ObjStm;

typedef struct {
    u8 kind;  /* 0 free, 1 at a file offset, 2 inside an object stream */
    u8 state; /* 0 unread, 1 reading, 2 ready, 3 unusable */
    bool seen;
    u16 gen;
    u32 index;
    u64 offset; /* file offset, or the number of the containing stream */
    PObj value;
    const u8 *stream;
    size_t stream_len;
    ObjStm *members;
} XRef;

enum { PDF_MAX_OBJECTS = 1 << 23, PDF_MAX_PAGES = 100000, PDF_MAX_NEST = 64, PDF_TREE_DEPTH = 32 };

typedef struct {
    Arena arena, table, scratch_arena;
    const u8 *data;
    size_t size;
    XRef *xref;
    u32 xref_count, xref_cap;
    PObj *scratch;
    u32 scratch_top, scratch_cap;
    const PDict *trailer, *catalog;
    u32 *pages;
    u32 page_count, page_cap;
    const char *error;
} Pdf;

typedef struct {
    Pdf *pdf;
    const u8 *p, *end;
    int depth;
} Lex;

static const PObj pdf_null = {.type = P_NULL};

static bool pdf_fail(Pdf *pdf, const char *message) {
    if (!pdf->error) pdf->error = message;
    return false;
}

static inline bool is_space(u8 c) {
    return c == 0 || c == ' ' || c == '\n' || c == '\r' || c == '\t' || c == '\f';
}

static inline bool is_delim(u8 c) {
    return is_space(c) || c == '%' || c == '/' || c == '[' || c == ']' || c == '(' || c == ')' ||
           c == '<' || c == '>' || c == '{' || c == '}';
}

static void lex_space(Lex *lx) {
    while (lx->p < lx->end) {
        u8 c = *lx->p;
        if (is_space(c)) lx->p++;
        else if (c == '%')
            while (lx->p < lx->end && *lx->p != '\n' && *lx->p != '\r') lx->p++;
        else break;
    }
}

static bool lex_keyword(Lex *lx, const char *word) {
    lex_space(lx);
    size_t n = str_len(word);
    if ((size_t)(lx->end - lx->p) < n || !mem_eq(lx->p, word, n)) return false;
    if (lx->p + n < lx->end && !is_delim(lx->p[n])) return false;
    lx->p += n;
    return true;
}

/* Unsigned decimal integer below 2^53. */
static bool lex_uint(Lex *lx, u64 *value) {
    lex_space(lx);
    const u8 *s = lx->p;
    u64 v = 0;
    while (s < lx->end && (unsigned)(*s - '0') < 10) {
        if (v > ((u64)1 << 53) / 10) return false;
        v = v * 10 + (u64)(*s++ - '0');
    }
    if (s == lx->p || (s < lx->end && !is_delim(*s))) return false;
    lx->p = s;
    *value = v;
    return true;
}

static bool lex_number(Lex *lx, PObj *out) {
    const u8 *s = lx->p;
    bool neg = false, exact = true, any = false, integer = true;
    if (s < lx->end && (*s == '-' || *s == '+')) neg = *s++ == '-';
    u64 mant = 0;
    int frac = 0, dropped = 0;
    for (; s < lx->end && (unsigned)(*s - '0') < 10; s++, any = true) {
        if (mant < 1000000000000000000u) mant = mant * 10 + (u64)(*s - '0');
        else dropped++, exact = exact && *s == '0';
    }
    if (s < lx->end && *s == '.') {
        integer = false;
        for (s++; s < lx->end && (unsigned)(*s - '0') < 10; s++, any = true) {
            if (mant < 1000000000000000000u) mant = mant * 10 + (u64)(*s - '0'), frac++;
            else exact = exact && *s == '0';
        }
    }
    if (!any || (s < lx->end && !is_delim(*s)) || dropped > 20) return false;
    double v = f_decimal(mant, frac, exact);
    while (dropped--) v *= 10;
    lx->p = s;
    *out = (PObj){.type = P_NUM, .flag = integer && !neg && exact && v < 9007199254740992.0,
                  .u.num = neg ? -v : v};
    return true;
}

static int hex_digit(u8 c) {
    if ((unsigned)(c - '0') < 10) return c - '0';
    c |= 32;
    return c >= 'a' && c <= 'f' ? c - 'a' + 10 : -1;
}

static bool lex_name(Lex *lx, PObj *out) {
    const u8 *s = ++lx->p;
    while (s < lx->end && !is_delim(*s)) s++;
    size_t n = (size_t)(s - lx->p);
    char *name = arena_alloc(&lx->pdf->arena, n + 1);
    if (!name) return false;
    size_t k = 0;
    for (const u8 *q = lx->p; q < s; q++) {
        u8 c = *q;
        if (c == '#' && s - q > 2 && hex_digit(q[1]) >= 0 && hex_digit(q[2]) >= 0) {
            c = (u8)(hex_digit(q[1]) << 4 | hex_digit(q[2]));
            q += 2;
        }
        if (!c) return false;
        name[k++] = (char)c;
    }
    name[k] = 0;
    lx->p = s;
    *out = (PObj){.type = P_NAME, .len = (u32)k, .u.s = name};
    return true;
}

/* Strings are skipped, not decoded. Nothing downstream reads their bytes. */
static bool lex_string(Lex *lx, PObj *out) {
    const u8 *s = lx->p;
    if (*s == '(') {
        int depth = 1;
        for (s++; s < lx->end && depth; s++) {
            if (*s == '\\') s++;
            else if (*s == '(') depth++;
            else if (*s == ')') depth--;
        }
        if (depth || s > lx->end) return false;
    } else {
        for (s++; s < lx->end && *s != '>'; s++)
            if (hex_digit(*s) < 0 && !is_space(*s)) return false;
        if (s++ >= lx->end) return false;
    }
    *out = (PObj){.type = P_STR, .len = (u32)(s - lx->p), .u.s = (const char *)lx->p};
    lx->p = s;
    return true;
}

static bool scratch_push(Pdf *pdf, PObj item) {
    if (pdf->scratch_top == pdf->scratch_cap) {
        u32 cap = pdf->scratch_cap ? pdf->scratch_cap * 2 : 256;
        PObj *p = arena_grow(&pdf->scratch_arena, pdf->scratch, pdf->scratch_cap * sizeof(PObj),
                             cap * sizeof(PObj));
        if (!p) return false;
        pdf->scratch = p;
        pdf->scratch_cap = cap;
    }
    pdf->scratch[pdf->scratch_top++] = item;
    return true;
}

static int key_cmp(const char *a, const char *b) {
    while (*a && *a == *b) a++, b++;
    return (int)(u8)*a - (int)(u8)*b;
}

static int pair_cmp(const void *a, const void *b) {
    return key_cmp(((const PPair *)a)->key, ((const PPair *)b)->key);
}

static bool parse_value(Lex *lx, PObj *out);

static bool parse_dict(Lex *lx, PObj *out) {
    Pdf *pdf = lx->pdf;
    u32 mark = pdf->scratch_top;
    lx->p += 2;
    for (;;) {
        lex_space(lx);
        if (lx->end - lx->p >= 2 && lx->p[0] == '>' && lx->p[1] == '>') break;
        PObj key, val;
        if (lx->p >= lx->end || *lx->p != '/' || !lex_name(lx, &key) || !parse_value(lx, &val) ||
            !scratch_push(pdf, key) || !scratch_push(pdf, val))
            return false;
    }
    lx->p += 2;
    u32 n = (pdf->scratch_top - mark) / 2;
    PDict *dict = arena_alloc(&pdf->arena, sizeof *dict);
    PPair *pairs = arena_alloc(&pdf->arena, (n + 1) * sizeof *pairs);
    if (!dict || !pairs) return false;
    for (u32 i = 0; i < n; i++)
        pairs[i] = (PPair){pdf->scratch[mark + 2 * i].u.s, pdf->scratch[mark + 2 * i + 1]};
    pdf->scratch_top = mark;
    if (n <= 64) {
        PPair tmp[64];
        sort_merge((u8 *)pairs, n, sizeof *pairs, pair_cmp, (u8 *)tmp);
    } else if (!sort_stable(&pdf->arena, pairs, n, sizeof *pairs, pair_cmp)) return false;
    u32 k = 0;
    for (u32 i = 0; i < n; i++) { /* the last duplicate wins */
        if (i + 1 < n && !key_cmp(pairs[i].key, pairs[i + 1].key)) continue;
        pairs[k++] = pairs[i];
    }
    dict->n = k;
    dict->pairs = pairs;
    *out = (PObj){.type = P_DICT, .u.dict = dict};
    return true;
}

static bool parse_array(Lex *lx, PObj *out) {
    Pdf *pdf = lx->pdf;
    u32 mark = pdf->scratch_top;
    lx->p++;
    for (;;) {
        lex_space(lx);
        if (lx->p >= lx->end) return false;
        if (*lx->p == ']') break;
        PObj item;
        if (!parse_value(lx, &item) || !scratch_push(pdf, item)) return false;
    }
    lx->p++;
    u32 n = pdf->scratch_top - mark;
    PObj *items = arena_alloc(&pdf->arena, (n + 1) * sizeof *items);
    if (!items) return false;
    memcpy(items, pdf->scratch + mark, n * sizeof *items);
    pdf->scratch_top = mark;
    *out = (PObj){.type = P_ARRAY, .len = n, .u.items = items};
    return true;
}

static bool parse_value(Lex *lx, PObj *out) {
    lex_space(lx);
    if (lx->p >= lx->end || lx->depth >= PDF_MAX_NEST) return false;
    u8 c = *lx->p;
    bool ok;
    lx->depth++;
    if (c == '/') ok = lex_name(lx, out);
    else if (c == '(') ok = lex_string(lx, out);
    else if (c == '[') ok = parse_array(lx, out);
    else if (c == '<') ok = lx->end - lx->p >= 2 && lx->p[1] == '<' ? parse_dict(lx, out) : lex_string(lx, out);
    else if ((unsigned)(c - '0') < 10 || c == '-' || c == '+' || c == '.') {
        ok = lex_number(lx, out);
        if (ok && out->flag) { /* possibly "num gen R" */
            Lex look = *lx;
            u64 gen;
            if (lex_uint(&look, &gen) && gen <= 65535 && lex_keyword(&look, "R") &&
                out->u.num < PDF_MAX_OBJECTS) {
                *out = (PObj){.type = P_REF, .gen = (u16)gen, .u.ref = (u32)out->u.num};
                lx->p = look.p;
            }
        }
    } else if (lex_keyword(lx, "true")) *out = (PObj){.type = P_BOOL, .flag = true}, ok = true;
    else if (lex_keyword(lx, "false")) *out = (PObj){.type = P_BOOL}, ok = true;
    else if (lex_keyword(lx, "null")) *out = pdf_null, ok = true;
    else ok = false;
    lx->depth--;
    return ok;
}

/* ---- Dictionary and array accessors -------------------------------------- */

static const PObj *dict_get(const PDict *d, const char *key) {
    if (!d) return NULL;
    u32 lo = 0, hi = d->n;
    while (lo < hi) {
        u32 mid = (lo + hi) / 2;
        int c = key_cmp(d->pairs[mid].key, key);
        if (!c) return &d->pairs[mid].val;
        if (c < 0) lo = mid + 1;
        else hi = mid;
    }
    return NULL;
}

static int dict_type(const PDict *d, const char *key) {
    const PObj *o = dict_get(d, key);
    return o ? o->type : P_NONE;
}

static double dict_number(const PDict *d, const char *key) {
    const PObj *o = dict_get(d, key);
    return o && o->type == P_NUM ? o->u.num : 0;
}

static const char *dict_name(const PDict *d, const char *key) {
    const PObj *o = dict_get(d, key);
    return o && o->type == P_NAME ? o->u.s : NULL;
}

static const PObj *dict_array(const PDict *d, const char *key) {
    const PObj *o = dict_get(d, key);
    return o && o->type == P_ARRAY ? o : NULL;
}

static bool dict_named(const PDict *d, const char *key, const char *expected) {
    const char *value = dict_name(d, key);
    return value && str_eq(value, expected);
}

static bool array_numbers(const PObj *a, u32 n, double *out) {
    if (!a || a->type != P_ARRAY || a->len != n) return false;
    for (u32 i = 0; i < n; i++) {
        if (a->u.items[i].type != P_NUM) return false;
        out[i] = a->u.items[i].u.num;
    }
    return true;
}

static bool dict_rect(const PDict *d, const char *key, double r[4]) {
    return array_numbers(dict_array(d, key), 4, r);
}

/* ---- Indirect objects ----------------------------------------------------- */

static XRef *pdf_load(Pdf *pdf, u32 num);

static bool xref_reserve(Pdf *pdf, u64 count) {
    if (count > PDF_MAX_OBJECTS) return false;
    if (count > pdf->xref_cap) {
        u32 cap = pdf->xref_cap ? pdf->xref_cap : 1024;
        while (cap < count) cap *= 2;
        XRef *p = arena_grow(&pdf->table, pdf->xref, pdf->xref_cap * sizeof(XRef), cap * sizeof(XRef));
        if (!p) return false;
        memset(p + pdf->xref_cap, 0, (cap - pdf->xref_cap) * sizeof(XRef));
        pdf->xref = p;
        pdf->xref_cap = cap;
    }
    if (count > pdf->xref_count) pdf->xref_count = (u32)count;
    return true;
}

/* The object number of an indirect reference to an object in use, else 0. */
static u32 obj_ref(Pdf *pdf, const PObj *o) {
    if (!o || o->type != P_REF || o->u.ref >= pdf->xref_count) return 0;
    return pdf->xref[o->u.ref].kind ? o->u.ref : 0;
}

static u32 dict_ref(Pdf *pdf, const PDict *d, const char *key) {
    return obj_ref(pdf, dict_get(d, key));
}

static const PObj *pdf_resolve(Pdf *pdf, const PObj *o) {
    for (int hops = 0; o && o->type == P_REF && hops < 8; hops++) {
        XRef *x = pdf_load(pdf, o->u.ref);
        o = x ? &x->value : &pdf_null;
    }
    return o && o->type != P_REF ? o : &pdf_null;
}

static const PDict *obj_dict(Pdf *pdf, u32 num) {
    XRef *x = num ? pdf_load(pdf, num) : NULL;
    return x && x->value.type == P_DICT ? x->value.u.dict : NULL;
}

/* A dictionary value, direct or through one reference. */
static const PDict *get_dict(Pdf *pdf, const PDict *d, const char *key) {
    const PObj *o = dict_get(d, key);
    if (!o) return NULL;
    if (o->type == P_REF) return obj_dict(pdf, obj_ref(pdf, o));
    return o->type == P_DICT ? o->u.dict : NULL;
}

static const u8 *find_bytes(const u8 *p, const u8 *end, const char *word) {
    size_t n = str_len(word);
    for (; (size_t)(end - p) >= n; p++)
        if (*p == (u8)word[0] && mem_eq(p, word, n)) return p;
    return NULL;
}

static bool stream_bounds(Pdf *pdf, Lex *lx, XRef *x) {
    const u8 *s = lx->p, *end = lx->end;
    if (s < end && *s == '\r') s++;
    if (s < end && *s == '\n') s++;
    const PObj *length = pdf_resolve(pdf, dict_get(x->value.u.dict, "Length"));
    if (length->type == P_NUM && length->flag && length->u.num <= (double)(end - s)) {
        Lex after = {pdf, s + (size_t)length->u.num, end, 0};
        if (lex_keyword(&after, "endstream")) {
            x->stream = s;
            x->stream_len = (size_t)length->u.num;
            return true;
        }
    }
    const u8 *stop = find_bytes(s, end, "endstream");
    if (!stop) return false;
    if (stop > s && stop[-1] == '\n') stop--;
    if (stop > s && stop[-1] == '\r') stop--;
    x->stream = s;
    x->stream_len = (size_t)(stop - s);
    return true;
}

static const u8 *pdf_stream(Pdf *pdf, XRef *x, Arena *out, size_t limit, size_t *len);

static ObjStm *objstm_open(Pdf *pdf, XRef *holder) {
    if (holder->members) return holder->members;
    if (!holder->stream || holder->value.type != P_DICT) return NULL;
    const PDict *d = holder->value.u.dict;
    double n = dict_number(d, "N"), first = dict_number(d, "First");
    if (!(n >= 0 && n <= PDF_MAX_OBJECTS && first >= 0 && first <= 1e9)) return NULL;
    ObjStm *m = arena_zalloc(&pdf->arena, sizeof *m);
    if (!m) return NULL;
    m->data = pdf_stream(pdf, holder, &pdf->arena, (size_t)256 << 20, &m->len);
    m->n = (u32)n;
    m->first = (u32)first;
    m->nums = arena_alloc(&pdf->arena, (m->n + 1) * sizeof(u32));
    m->offs = arena_alloc(&pdf->arena, (m->n + 1) * sizeof(u32));
    if (!m->data || !m->nums || !m->offs || m->first > m->len) return NULL;
    Lex lx = {pdf, m->data, m->data + m->first, 0};
    for (u32 i = 0; i < m->n; i++) {
        u64 num, off;
        if (!lex_uint(&lx, &num) || !lex_uint(&lx, &off) || off > m->len - m->first) return NULL;
        m->nums[i] = num < PDF_MAX_OBJECTS ? (u32)num : 0;
        m->offs[i] = (u32)off;
    }
    holder->members = m;
    return m;
}

static XRef *pdf_load(Pdf *pdf, u32 num) {
    if (num >= pdf->xref_count) return NULL;
    XRef *x = &pdf->xref[num];
    if (x->state == 2) return x;
    if (x->state || !x->kind) return NULL;
    x->state = 1;
    bool ok = false;
    if (x->kind == 1) {
        Lex lx = {pdf, pdf->data + x->offset, pdf->data + pdf->size, 0};
        u64 id, gen;
        if (x->offset < pdf->size && lex_uint(&lx, &id) && lex_uint(&lx, &gen) && id == num &&
            lex_keyword(&lx, "obj") && parse_value(&lx, &x->value)) {
            ok = true;
            if (x->value.type == P_DICT && lex_keyword(&lx, "stream")) ok = stream_bounds(pdf, &lx, x);
        }
    } else if (x->offset < pdf->xref_count && x->offset != num) {
        XRef *holder = pdf_load(pdf, (u32)x->offset);
        ObjStm *m = holder ? objstm_open(pdf, holder) : NULL;
        if (m) {
            u32 i = x->index;
            if (i >= m->n || m->nums[i] != num)
                for (i = 0; i < m->n && m->nums[i] != num; i++) {}
            if (i < m->n) {
                Lex lx = {pdf, m->data + m->first + m->offs[i], m->data + m->len, 0};
                ok = parse_value(&lx, &x->value);
            }
        }
    }
    x = &pdf->xref[num];
    x->state = ok ? 2 : 3;
    return ok ? x : NULL;
}

/* ---- Stream filters --------------------------------------------------------- */

static u8 *unpredict(Arena *arena, u8 *data, size_t *len, const PDict *parms) {
    double predictor = dict_number(parms, "Predictor");
    if (!parms || predictor <= 1) return data;
    double colors = dict_type(parms, "Colors") ? dict_number(parms, "Colors") : 1;
    double depth = dict_type(parms, "BitsPerComponent") ? dict_number(parms, "BitsPerComponent") : 8;
    double columns = dict_type(parms, "Columns") ? dict_number(parms, "Columns") : 1;
    if (!(colors >= 1 && colors <= 32 && columns >= 1 && columns <= 1 << 24) || depth != 8) return NULL;
    size_t bpp = (size_t)colors, row = bpp * (size_t)columns, n = *len;
    if (predictor == 2) {
        for (size_t start = 0; start + row <= n; start += row)
            for (size_t i = bpp; i < row; i++) data[start + i] += data[start + i - bpp];
        return data;
    }
    if (predictor < 10 || predictor > 15) return NULL;
    size_t rows = n / (row + 1);
    u8 *out = arena_alloc(arena, rows * row + 1), *prev = NULL;
    if (!out) return NULL;
    for (size_t r = 0; r < rows; r++) {
        const u8 *src = data + r * (row + 1);
        u8 *dst = out + r * row;
        u8 type = *src++;
        for (size_t i = 0; i < row; i++) {
            int a = i >= bpp ? dst[i - bpp] : 0, b = prev ? prev[i] : 0;
            int c = prev && i >= bpp ? prev[i - bpp] : 0, pred;
            if (type == 0) pred = 0;
            else if (type == 1) pred = a;
            else if (type == 2) pred = b;
            else if (type == 3) pred = (a + b) / 2;
            else if (type == 4) {
                int p = a + b - c, pa = p > a ? p - a : a - p, pb = p > b ? p - b : b - p;
                int pc = p > c ? p - c : c - p;
                pred = pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
            } else return NULL;
            dst[i] = (u8)(src[i] + pred);
        }
        prev = dst;
    }
    *len = rows * row;
    return out;
}

static u8 *ascii_hex(Arena *arena, const u8 *src, size_t len, size_t *out_len) {
    u8 *out = arena_alloc(arena, len / 2 + 2);
    if (!out) return NULL;
    size_t n = 0;
    int high = -1;
    for (size_t i = 0; i < len && src[i] != '>'; i++) {
        int d = hex_digit(src[i]);
        if (d < 0) {
            if (is_space(src[i])) continue;
            return NULL;
        }
        if (high < 0) high = d;
        else out[n++] = (u8)(high << 4 | d), high = -1;
    }
    if (high >= 0) out[n++] = (u8)(high << 4);
    *out_len = n;
    return out;
}

static u8 *ascii85(Arena *arena, const u8 *src, size_t len, size_t *out_len) {
    u8 *out = arena_alloc(arena, len / 5 * 4 + len + 8);
    if (!out) return NULL;
    size_t n = 0;
    u32 group[5];
    int count = 0;
    for (size_t i = 0; i < len; i++) {
        u8 c = src[i];
        if (is_space(c)) continue;
        if (c == '~') break;
        if (c == 'z' && !count) {
            memset(out + n, 0, 4);
            n += 4;
            continue;
        }
        if (c < '!' || c > 'u') return NULL;
        group[count++] = (u32)(c - '!');
        if (count == 5) {
            u64 v = 0;
            for (int k = 0; k < 5; k++) v = v * 85 + group[k];
            if (v >> 32) return NULL;
            for (int k = 0; k < 4; k++) out[n++] = (u8)(v >> (24 - 8 * k));
            count = 0;
        }
    }
    if (count == 1) return NULL;
    if (count) {
        u64 v = 0;
        for (int k = 0; k < 5; k++) v = v * 85 + (k < count ? group[k] : 84);
        for (int k = 0; k < count - 1; k++) out[n++] = (u8)(v >> (24 - 8 * k));
    }
    *out_len = n;
    return out;
}

static u8 *run_length(Arena *arena, const u8 *src, size_t len, size_t limit, size_t *out_len) {
    size_t n = 0;
    for (size_t i = 0; i < len && src[i] != 128;) {
        size_t run = src[i] < 128 ? (size_t)src[i] + 1 : 257 - (size_t)src[i];
        n += run;
        i += src[i] < 128 ? run + 1 : 2;
    }
    if (n > limit) return NULL;
    u8 *out = arena_alloc(arena, n + 1);
    if (!out) return NULL;
    n = 0;
    for (size_t i = 0; i < len && src[i] != 128;) {
        if (src[i] < 128) {
            size_t run = (size_t)src[i] + 1;
            if (i + 1 + run > len) return NULL;
            memcpy(out + n, src + i + 1, run);
            n += run;
            i += run + 1;
        } else {
            size_t run = 257 - (size_t)src[i];
            if (i + 1 >= len) return NULL;
            memset(out + n, src[i + 1], run);
            n += run;
            i += 2;
        }
    }
    *out_len = n;
    return out;
}

/* Decoded stream bytes. Unfiltered streams are returned in place. */
static const u8 *pdf_stream(Pdf *pdf, XRef *x, Arena *out, size_t limit, size_t *len) {
    if (!x->stream || x->value.type != P_DICT) return NULL;
    const PDict *d = x->value.u.dict;
    const PObj *filter = pdf_resolve(pdf, dict_get(d, "Filter"));
    const PObj *parms = pdf_resolve(pdf, dict_get(d, "DecodeParms"));
    u32 count = filter->type == P_ARRAY ? filter->len : filter->type == P_NAME ? 1 : 0;
    if (filter->type != P_ARRAY && filter->type != P_NAME && filter->type != P_NULL) return NULL;
    const u8 *cur = x->stream;
    size_t n = x->stream_len;
    if (count > 8) return NULL;
    for (u32 i = 0; i < count; i++) {
        const PObj *f = filter->type == P_ARRAY ? pdf_resolve(pdf, &filter->u.items[i]) : filter;
        const PObj *p = parms->type == P_ARRAY
                            ? (i < parms->len ? pdf_resolve(pdf, &parms->u.items[i]) : &pdf_null)
                            : (i == 0 ? parms : &pdf_null);
        const PDict *pd = p->type == P_DICT ? p->u.dict : NULL;
        if (f->type != P_NAME) return NULL;
        const char *name = f->u.s;
        u8 *next;
        size_t m = 0;
        if (str_eq(name, "FlateDecode") || str_eq(name, "Fl")) {
            next = inflate_zlib(out, cur, n, limit, &m);
            if (next) next = unpredict(out, next, &m, pd);
        } else if (str_eq(name, "ASCIIHexDecode") || str_eq(name, "AHx")) next = ascii_hex(out, cur, n, &m);
        else if (str_eq(name, "ASCII85Decode") || str_eq(name, "A85")) next = ascii85(out, cur, n, &m);
        else if (str_eq(name, "RunLengthDecode") || str_eq(name, "RL")) next = run_length(out, cur, n, limit, &m);
        else return NULL;
        if (!next || m > limit) return NULL;
        cur = next;
        n = m;
    }
    *len = n;
    return cur;
}

/* ---- Cross-reference sections ------------------------------------------------ */

static bool xref_set(Pdf *pdf, u64 num, u8 kind, u64 offset, u32 gen_or_index) {
    if (num >= PDF_MAX_OBJECTS) return true;
    if (!xref_reserve(pdf, num + 1)) return false;
    XRef *x = &pdf->xref[num];
    if (x->seen) return true;
    x->seen = true;
    x->kind = kind;
    x->offset = offset;
    if (kind == 2) x->index = gen_or_index;
    else x->gen = (u16)gen_or_index;
    return true;
}

static const PDict *xref_table(Pdf *pdf, Lex *lx) {
    for (;;) {
        if (lex_keyword(lx, "trailer")) break;
        u64 start, count;
        if (!lex_uint(lx, &start) || !lex_uint(lx, &count) || count > PDF_MAX_OBJECTS) return NULL;
        for (u64 i = 0; i < count; i++) {
            u64 offset, gen;
            if (!lex_uint(lx, &offset) || !lex_uint(lx, &gen)) return NULL;
            lex_space(lx);
            if (lx->p >= lx->end || (*lx->p != 'n' && *lx->p != 'f')) return NULL;
            bool used = *lx->p++ == 'n';
            if (!xref_set(pdf, start + i, used && offset ? 1 : 0, offset, (u32)(gen & 0xffff))) return NULL;
        }
    }
    PObj trailer;
    if (!parse_value(lx, &trailer) || trailer.type != P_DICT) return NULL;
    return trailer.u.dict;
}

static const PDict *xref_stream(Pdf *pdf, Lex *lx) {
    u64 id, gen;
    PObj value;
    XRef holder = {0};
    if (!lex_uint(lx, &id) || !lex_uint(lx, &gen) || !lex_keyword(lx, "obj") ||
        !parse_value(lx, &value) || value.type != P_DICT || !lex_keyword(lx, "stream"))
        return NULL;
    holder.value = value;
    const PDict *d = value.u.dict;
    double w[3], size = dict_number(d, "Size");
    if (!stream_bounds(pdf, lx, &holder) || !dict_named(d, "Type", "XRef") ||
        !array_numbers(dict_array(d, "W"), 3, w) || !(size >= 1 && size <= PDF_MAX_OBJECTS))
        return NULL;
    for (int i = 0; i < 3; i++)
        if (!(w[i] >= 0 && w[i] <= 8)) return NULL;
    size_t len = 0, width = (size_t)(w[0] + w[1] + w[2]);
    const u8 *data = pdf_stream(pdf, &holder, &pdf->arena, (size_t)256 << 20, &len);
    const PObj *index = dict_array(d, "Index");
    if (!data || !width || (index && index->len % 2)) return NULL;
    u32 sections = index ? index->len / 2 : 1;
    const u8 *p = data, *end = data + len;
    for (u32 s = 0; s < sections; s++) {
        double first = 0, count = size;
        if (index) {
            const PObj *a = &index->u.items[2 * s], *b = a + 1;
            if (a->type != P_NUM || b->type != P_NUM) return NULL;
            first = a->u.num;
            count = b->u.num;
        }
        if (!(first >= 0 && count >= 0 && first + count <= PDF_MAX_OBJECTS)) return NULL;
        for (u64 i = 0; i < (u64)count; i++) {
            if ((size_t)(end - p) < width) return NULL;
            u64 field[3] = {w[0] ? 0 : 1, 0, 0};
            for (int k = 0; k < 3; k++)
                for (int b = 0; b < (int)w[k]; b++) field[k] = field[k] << 8 | *p++;
            u8 kind = field[0] == 1 ? (field[1] ? 1 : 0) : field[0] == 2 ? 2 : 0;
            if (!xref_set(pdf, (u64)first + i, kind, field[1], (u32)field[2])) return NULL;
        }
    }
    return d;
}

static const PDict *xref_section(Pdf *pdf, u64 offset) {
    if (offset >= pdf->size) return NULL;
    Lex lx = {pdf, pdf->data + offset, pdf->data + pdf->size, 0};
    return lex_keyword(&lx, "xref") ? xref_table(pdf, &lx) : xref_stream(pdf, &lx);
}

static bool load_pages(Pdf *pdf, u32 num, int depth) {
    if (depth >= PDF_TREE_DEPTH || !num) return false;
    const PDict *d = obj_dict(pdf, num);
    const char *type = dict_name(d, "Type");
    if (!type || (!str_eq(type, "Pages") && !str_eq(type, "Page"))) return false;
    const PObj *kids = dict_array(d, "Kids");
    if (kids) {
        for (u32 i = 0; i < kids->len; i++)
            if (!load_pages(pdf, obj_ref(pdf, &kids->u.items[i]), depth + 1)) return false;
        return true;
    }
    if (pdf->page_count == pdf->page_cap) {
        u32 cap = pdf->page_cap ? pdf->page_cap * 2 : 64;
        if (cap > PDF_MAX_PAGES * 2) return false;
        u32 *p = arena_alloc(&pdf->arena, cap * sizeof *p);
        if (!p) return false;
        if (pdf->pages) memcpy(p, pdf->pages, pdf->page_count * sizeof *p);
        pdf->pages = p;
        pdf->page_cap = cap;
    }
    pdf->pages[pdf->page_count++] = num;
    return pdf->page_count <= PDF_MAX_PAGES;
}

static void pdf_close(Pdf *pdf) {
    arena_release(&pdf->arena);
    arena_release(&pdf->table);
    arena_release(&pdf->scratch_arena);
    *pdf = (Pdf){0};
}

static bool pdf_open(Pdf *pdf, const u8 *data, size_t size) {
    *pdf = (Pdf){.data = data, .size = size};
    const u8 *head = find_bytes(data, data + (size < 1024 ? size : 1024), "%PDF-");
    if (!head) return pdf_fail(pdf, "Not a PDF file");
    pdf->data = head;
    pdf->size = size -= (size_t)(head - data);
    data = head;
    size_t tail = size < 2048 ? size : 2048;
    const u8 *mark = NULL;
    for (const u8 *p = data + size - tail; (p = find_bytes(p, data + size, "startxref")); p++) mark = p;
    if (!mark) return pdf_fail(pdf, "Invalid or unreadable PDF");
    Lex lx = {pdf, mark + 9, data + size, 0};
    u64 offset;
    if (!lex_uint(&lx, &offset)) return pdf_fail(pdf, "Invalid or unreadable PDF");
    for (int sections = 0; sections < 4096; sections++) {
        const PDict *trailer = xref_section(pdf, offset);
        if (!trailer) return pdf_fail(pdf, "Invalid or unreadable PDF");
        if (!pdf->trailer) pdf->trailer = trailer;
        const PObj *hybrid = dict_get(trailer, "XRefStm");
        if (hybrid && hybrid->type == P_NUM && hybrid->flag && !xref_section(pdf, (u64)hybrid->u.num))
            return pdf_fail(pdf, "Invalid or unreadable PDF");
        const PObj *prev = dict_get(trailer, "Prev");
        if (!prev) break;
        if (prev->type != P_NUM || !prev->flag) return pdf_fail(pdf, "Invalid or unreadable PDF");
        offset = (u64)prev->u.num;
    }
    if (dict_type(pdf->trailer, "Encrypt") > P_NULL)
        return pdf_fail(pdf, "Encrypted PDF is not supported");
    pdf->catalog = obj_dict(pdf, dict_ref(pdf, pdf->trailer, "Root"));
    if (!pdf->catalog || !load_pages(pdf, dict_ref(pdf, pdf->catalog, "Pages"), 0) || !pdf->page_count)
        return pdf_fail(pdf, "Invalid or unreadable PDF");
    return true;
}
